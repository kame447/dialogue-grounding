import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildEvidenceTable, buildQaMenu, decodeQaAnswer, withQaAnswers } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildNamingMenu, recordNamingGrounds } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import { buildProgressFacts } from '../dialogue-model/runtime/jev-strategy-trial/progress.ts';
import type { QuoteId, VerifiedQa } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import type { PublicTurn } from '../dialogue-model/runtime/v26/contract.ts';

const events = [
  { turn: 1, speaker: 'human', text: 'この胴です。' },
  { turn: 2, speaker: 'ai', text: '幅は広いですか？' },
  { turn: 3, speaker: 'human', text: 'はい。こちらは？' },
] as const satisfies readonly PublicTurn[];
const question: VerifiedQa = {
  id: 'width', questionQuoteId: 'q_2_0_8', answer: null, status: 'open', issueId: 'i1', attemptId: 'a1', figures: ['s1'],
};
const memory = createTrialMemory({
  newIssues: [{ id: 'i1', point: '胴の幅', evidence: ['q_2_0_8'], figures: ['s1'] }],
  qa: [question],
  attempts: [{ issueId: 'i1', attempt: { kind: 'repair_now', turn: 2, id: 'a1', evidence: ['q_2_0_8'] } }],
});

test('a QA link reaches this hand’s facts with its literal polarity and exact attempt', () => {
  const evidence = buildEvidenceTable({ publicTurns: events, existingIssues: memory.issues, qa: memory.qa });
  const yesQuoteId: QuoteId = 'q_3_0_3';
  const before = buildProgressFacts({ evidence, memory });
  const linked = decodeQaAnswer(buildQaMenu(evidence), 'width', `yes_${yesQuoteId}`);
  assert.ok(linked);
  const facts = buildProgressFacts({ evidence: withQaAnswers(evidence, [linked]), memory });
  assert.equal(before.qa[0].change, 'unchanged');
  assert.equal(before.qa[0].status, 'open');
  assert.deepEqual(facts.qa[0], {
    ...question, status: 'answered', answer: { polarity: 'yes', quoteId: yesQuoteId }, change: 'updated',
  });
  assert.equal(facts.latestAi, 'q_2_0_8');
  assert.deepEqual(facts.issueFacts[0].latestAiQuoteIds, ['q_2_0_8']);
  assert.deepEqual(facts.issueFacts[0].questionIds, ['width']);
  assert.deepEqual(facts.issueFacts[0].trial?.attempts[0].questions, [{ id: 'width', status: 'answered' }]);
  assert.equal(memory.issues[0].resolution, null);
});

test('missing, inapplicable, undecided and unchanged are distinct per mention', () => {
  const evidence = buildEvidenceTable({
    publicTurns: events, existingIssues: memory.issues, mentions: ['q_1_0_2', 'q_1_2_4', 'q_1_2_3'],
  });
  const facts = buildProgressFacts({
    evidence, memory, ownObservation: { status: 'unchanged' },
    referents: {
      before: { status: 'recorded', throughTurn: 2, values: { m_1_0_2: ['s1', 's2'], m_1_2_4: ['s1'] }, unknown: [] },
      after: { status: 'recorded', throughTurn: 3, values: { m_1_0_2: ['s2', 's1'], m_3_0_3: ['s1'] }, unknown: ['m_1_2_4'] },
    },
  });
  const byId = Object.fromEntries(facts.referents.map(row => [row.id, row]));
  assert.equal(byId.m_1_0_2.change, 'unchanged');
  assert.deepEqual(byId.m_1_0_2.after, { status: 'recorded', throughTurn: 3, figures: ['s2', 's1'] });
  assert.equal(byId.m_1_2_4.change, 'unknown');
  assert.equal(byId.m_1_2_3.change, 'unavailable');
  assert.equal(byId.m_3_0_3.change, 'not_applicable');
  assert.equal(facts.ownObservation.status, 'unchanged');
  assert.equal(buildProgressFacts({ evidence, memory }).ownObservation.status, 'unavailable');
  assert.equal(buildProgressFacts({ evidence, memory, ownObservation: { status: 'not_applicable' } }).ownObservation.status, 'not_applicable');
});

test('repeated questions and changing candidate counts remain descriptive facts', () => {
  const repeated = { ...question, id: 'width-again' };
  const evidence = buildEvidenceTable({ publicTurns: events, existingIssues: memory.issues, qa: [question, repeated], mentions: ['q_1_0_2'] });
  const facts = buildProgressFacts({
    evidence, memory,
    referents: {
      before: { status: 'recorded', throughTurn: 2, values: { m_1_0_2: ['s1', 's2'] }, unknown: [] },
      after: { status: 'recorded', throughTurn: 3, values: { m_1_0_2: ['s1'] }, unknown: [] },
    },
  });
  assert.deepEqual(facts.qa.map(({ id, change, status }) => [id, change, status]), [
    ['width', 'unchanged', 'open'], ['width-again', 'new', 'open'],
  ]);
  assert.equal(facts.referents.find(row => row.id === 'm_1_0_2')?.change, 'changed');
  assert.deepEqual(facts.issueFacts[0].questionIds, ['width', 'width-again']);
  assert.ok(!Object.hasOwn(facts.issueFacts[0], 'jointProgress'));
  assert.equal(memory.issues[0].resolution, null);
});

test('each new QA association is visible as a fact update on the same open question', () => {
  const unlinked: VerifiedQa = { ...question, figures: [], issueId: null, attemptId: undefined };
  const previous = createTrialMemory({ newIssues: memory.issues, qa: [unlinked] });
  for (const updated of [
    { ...unlinked, figures: ['s1', 's2'] },
    { ...unlinked, issueId: 'i1' },
    { ...unlinked, issueId: 'i1', attemptId: 'a1' },
  ]) {
    const evidence = buildEvidenceTable({ publicTurns: events.slice(0, 2), qa: [updated] });
    const facts = buildProgressFacts({ evidence, memory: previous });
    assert.equal(facts.qa[0].change, 'updated');
    assert.equal(facts.qa[0].status, 'open');
    assert.equal(facts.qa[0].answer, null);
    assert.equal(buildProgressFacts({
      evidence, memory: previous, previousQa: [{ ...updated, figures: [...updated.figures].reverse() }],
    }).qa[0].change, 'unchanged');
  }
  const issueLinked = { ...unlinked, issueId: 'i1' };
  const withAttempt = buildEvidenceTable({ publicTurns: events.slice(0, 2), qa: [{ ...issueLinked, attemptId: 'a1' }] });
  assert.equal(buildProgressFacts({ evidence: withAttempt, memory: previous, previousQa: [issueLinked] }).qa[0].change, 'updated');
});

test('a proposal from current public evidence appears in facts before agreement or recording', () => {
  const turn = { turn: 1, speaker: 'human', text: '帆と呼ぶのはどうでしょう。' } as const;
  const quoteId: QuoteId = `q_${turn.turn}_0_${turn.text.length}`;
  const evidence = buildEvidenceTable({
    publicTurns: [turn], namingGrounds: [{ figureId: 's1', name: '帆', source: quoteId }],
  });
  const previous = createTrialMemory();
  const menu = buildNamingMenu({ evidence, ledger: previous.naming, figures: ['s1'] });
  assert.ok(Object.values(menu[0].byLabel).some(choice => choice.kind === 'agree' && choice.evidenceQuoteId === quoteId));
  const facts = buildProgressFacts({ evidence, memory: previous });
  assert.deepEqual(facts.naming[0].proposals, [{ figureId: 's1', name: '帆', quoteId, proposedBy: 'human', turn: 1 }]);
  assert.equal(facts.naming[0].agreement, null);
  assert.deepEqual(previous.naming.proposals, []);
  const recorded = { ...previous, naming: recordNamingGrounds(previous.naming, evidence, evidence.namingGrounds) };
  assert.deepEqual(buildProgressFacts({ evidence, memory: recorded }).naming, facts.naming);
});
