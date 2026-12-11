import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EvidenceIssue, VerifiedQa } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import {
  applyTrialUpdates, buildParentCoverageBasis, createTrialMemory, currentParentCoverage, issueTrialFacts,
} from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { applyNamingChoices, emptyNamingLedger } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import type { NamingProposal } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';

const first = { id: 'i1', point: '胴の幅', figures: ['s1'], evidence: ['q_1_0_4'] } as const satisfies EvidenceIssue;
const second = { id: 'i2', point: '台の長さ', figures: ['s1'], evidence: [] } as const satisfies EvidenceIssue;
const start = createTrialMemory({ newIssues: [first, second] });

test('one reply status per exact question survives independent resolution with older public evidence', () => {
  const open = {
    id: 'question1', questionQuoteId: 'q_2_0_4', issueId: first.id, attemptId: 'a1', figures: ['s1'], status: 'open', answer: null,
  } as const satisfies VerifiedQa;
  const answered = {
    ...open, id: 'question2', questionQuoteId: 'q_2_4_9', status: 'answered', answer: { polarity: 'no', quoteId: 'q_3_0_3' },
  } as const satisfies VerifiedQa;
  const memory = applyTrialUpdates(start, {
    attempts: [{ issueId: first.id, attempt: { id: 'a1', kind: 'repair_now', turn: 2, evidence: ['q_2_0_4', 'q_2_4_9'] } }],
    qa: [open, answered],
    resolutions: [{ issueId: first.id, resolution: { turn: 4, evidence: ['q_1_0_4', 'q_2_0_4'] } }],
  });
  assert.deepEqual(memory.issues[0].resolution, { turn: 4, evidence: ['q_1_0_4', 'q_2_0_4'] });
  assert.deepEqual(issueTrialFacts(memory, first.id)?.attempts[0].questions, [
    { id: 'question1', status: 'open' }, { id: 'question2', status: 'answered' },
  ]);
  assert.equal(memory.issues[1].resolution, null);
});

test('ordinary work and observation preserve earlier initiative and destination in trial history', () => {
  const carried = applyTrialUpdates(start, {
    attempts: [{ issueId: first.id, attempt: {
      id: 'carry1', kind: 'carry', turn: 2, evidence: ['q_1_0_4'], origin: { kind: 'ai' }, destination: { kind: 'issue', issueId: second.id },
    } }],
  });
  const onOther = applyTrialUpdates(carried, {
    attempts: [
      { issueId: second.id, attempt: { id: 'observe2', kind: 'observation', turn: 3, evidence: [] } },
      { issueId: second.id, attempt: { id: 'work2', kind: 'in_progress', turn: 4, evidence: ['q_3_0_4'] } },
    ],
  });
  assert.deepEqual(issueTrialFacts(onOther, first.id)?.otherWorkSinceLast, [{ issueId: second.id, attemptId: 'work2', turn: 4 }]);
  const now = applyTrialUpdates(onOther, {
    attempts: [
      { issueId: first.id, attempt: {
        id: 'hold1', turn: 6, kind: 'hold', evidence: ['q_5_0_3'], origin: { kind: 'human', requestId: 'r1', evidence: ['q_5_0_3'] },
      } },
      { issueId: first.id, attempt: { id: 'continued', turn: 8, kind: 'in_progress', evidence: ['q_7_0_3'] } },
      { issueId: first.id, attempt: { id: 'observed', turn: 8, kind: 'observation', evidence: [] } },
    ],
  });
  assert.deepEqual(now.issues[0].attempts.map(row => row.kind), ['carry', 'hold', 'in_progress', 'observation']);
  assert.strictEqual(now.issues[0].attempts[0], carried.issues[0].attempts[0]);
  assert.deepEqual(now.issues[0].attempts[0], {
    id: 'carry1', kind: 'carry', turn: 2, evidence: ['q_1_0_4'], origin: { kind: 'ai' }, destination: { kind: 'issue', issueId: 'i2' },
  });
  assert.equal(issueTrialFacts(now, first.id)?.lastWork?.id, 'continued');
});

test('a changed upper-level name leaves earlier coverage available as history', () => {
  const proposal = { figureId: 's1', name: '舟', quoteId: 'q_1_0_4', turn: 1, proposedBy: 'human' } as const satisfies NamingProposal;
  const agreed = applyNamingChoices(emptyNamingLedger(), [
    { kind: 'agree', figureId: 's1', proposal, evidenceQuoteId: 'q_1_0_4', mode: 'full' },
  ], 2);
  const parents = buildParentCoverageBasis(agreed, ['s1']);
  assert.ok(parents);
  assert.equal(buildParentCoverageBasis(agreed, ['s1', 's2']), null);
  const covered = applyTrialUpdates(start, {
    naming: agreed, parentCoverage: [{ issueId: first.id, coverage: { turn: 4, decision: 'covered', parents } }],
  });
  assert.equal(covered.issues[0].resolution, null);
  assert.equal(currentParentCoverage(covered.issues[0], covered.naming)?.decision, 'covered');
  const withdrawn = applyNamingChoices(agreed, [
    { kind: 'retract', figureId: 's1', agreement: agreed.agreements[0], evidenceQuoteId: 'q_5_0_4' },
  ], 6);
  const replacement = { ...proposal, name: 'いかだ', quoteId: 'q_7_0_5', turn: 7 } as const;
  const renamed = applyNamingChoices(withdrawn, [
    { kind: 'agree', figureId: 's1', proposal: replacement, evidenceQuoteId: 'q_7_0_5', mode: 'full' },
  ], 8);
  const now = applyTrialUpdates(covered, { naming: renamed });
  assert.equal(currentParentCoverage(now.issues[0], now.naming), null);
  assert.equal(now.issues[0].resolution, null);
  assert.deepEqual(now.issues[0].parentCoverage[0], { turn: 4, decision: 'covered', parents });
  assert.deepEqual(buildParentCoverageBasis(now.naming, ['s1']), [{ figureId: 's1', name: 'いかだ', agreementTurn: 8 }]);
});
