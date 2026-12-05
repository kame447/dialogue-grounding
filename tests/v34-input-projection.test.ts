import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PublicTurn } from '../dialogue-model/runtime/v26/contract.ts';
import { buildEvidenceTable } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import type { QuoteId } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildProgressFacts, projectProgressInput } from '../dialogue-model/runtime/jev-strategy-trial/progress.ts';

test('the Jev projection retains distant departures, distinct repair and QA, and only resolvable public citations', () => {
  const turns: PublicTurn[] = [
    { turn: 1, speaker: 'human', text: '頭の幅は保留にして、縦長の台から見ましょう。' },
    { turn: 3, speaker: 'ai', text: '頭は台より広いですか？' },
    { turn: 4, speaker: 'human', text: 'いいえ、台より広くは見えません。' },
    { turn: 5, speaker: 'ai', text: '幅の比べ方を言い直します。' },
    { turn: 19, speaker: 'ai', text: '次は縦長の台の角を見ます。' },
    { turn: 20, speaker: 'human', text: 'さっき保留した頭の幅を、もう一度見てもらえますか？' },
  ];
  const quote = ({ turn, text }: PublicTurn): QuoteId => `q_${turn}_0_${text.length}`;
  const [departure, question, denial, repair] = turns.map(quote);
  const outsidePrefix: QuoteId = 'q_21_0_4';
  const memory = createTrialMemory({
    newIssues: [
      { id: 'i', point: '頭の幅', figures: ['s1'], evidence: [] },
      { id: 'j', point: '縦長の台の角', figures: ['s2'], evidence: [] },
    ],
    attempts: [
      { issueId: 'i', attempt: { id: 'old_carry', turn: 2, kind: 'carry', destination: { kind: 'issue', issueId: 'j' },
        origin: { kind: 'human', requestId: 'head-only', evidence: [departure] }, evidence: [departure] } },
      { issueId: 'i', attempt: { id: 'old_repair', turn: 5, kind: 'repair_now', evidence: [repair] } },
      ...[7, 9, 11, 13].map(turn => ({ issueId: 'i', attempt: {
        id: `work_${turn}`, turn, kind: 'in_progress' as const, evidence: turn === 13 ? [outsidePrefix] : [],
      } })),
      { issueId: 'i', attempt: { id: 'last_observation', turn: 15, kind: 'observation', evidence: [] } },
      ...[14, 16, 19].map(turn => ({ issueId: 'j', attempt: {
        id: `other_${turn}`, turn, kind: 'practical' as const, evidence: [],
      } })),
    ],
    qa: [{ id: 'width', issueId: 'i', attemptId: 'old_repair', questionQuoteId: question, figures: ['s1'],
      status: 'answered', answer: { polarity: 'no', quoteId: denial } }],
  });
  const evidence = buildEvidenceTable({ publicTurns: turns, throughTurn: 20, existingIssues: memory.issues, qa: memory.qa });
  const full = buildProgressFacts({ evidence, memory });
  const { progress, quotes } = projectProgressInput(full, evidence, turns);
  const trial = progress.issueFacts[0].trial!;
  assert.deepEqual(trial.recentAttemptIds, ['work_9', 'work_11', 'work_13']);
  assert.deepEqual(trial.attemptCounts, { total: 7, firstTurn: 2, byKind: { carry: 1, repair_now: 1, in_progress: 4, observation: 1 } });
  assert.deepEqual(trial.otherWorkSinceLast, { count: 3, issueIds: ['j'], latestTurn: 19 });
  assert.equal(trial.lastDepartureId, 'old_carry');
  assert.equal(trial.lastRepairOrConsultId, 'old_repair');
  const carried = trial.attempts.find(({ attempt }) => attempt.id === trial.lastDepartureId)?.attempt;
  assert.equal(carried?.kind, 'carry');
  assert.deepEqual(carried.origin, { kind: 'human', requestId: 'head-only', evidence: [departure] });
  assert.deepEqual(carried.destination, { kind: 'issue', issueId: 'j' });
  assert.equal(quotes[departure]?.text, turns[0].text);
  assert.equal(quotes[repair]?.text, turns[3].text);
  assert.equal(quotes[denial]?.text, turns[2].text);
  assert.deepEqual(progress.qa[0].answer, { polarity: 'no', quoteId: denial });
  assert.equal(evidence.quotes[departure], undefined);
  assert.equal(quotes[outsidePrefix], undefined);
  assert.deepEqual(trial.attempts.at(-1)?.attempt.evidence, []);
  assert.deepEqual(memory.issues[0].attempts.find(attempt => attempt.id === 'work_13')?.evidence, [outsidePrefix]);
  assert.equal(full.issueFacts[0].trial?.attempts.length, 7);
});

test('an older human hold keeps its request when a later AI hold becomes the departure milestone', () => {
  const text = '頭の幅の判断は保留にしてください。';
  const turns: PublicTurn[] = [
    { turn: 1, speaker: 'human', text },
    { turn: 11, speaker: 'human', text: '先ほど保留をお願いした点ですが。' },
  ];
  const requested: QuoteId = `q_1_0_${text.length}`;
  const memory = createTrialMemory({
    newIssues: [{ id: 'i', point: '頭の幅', figures: ['s1'], evidence: [] }],
    attempts: [
      { issueId: 'i', attempt: { id: 'human_hold', turn: 2, kind: 'hold', evidence: [requested],
        origin: { kind: 'human', requestId: 'hold-width', evidence: [requested] } } },
      { issueId: 'i', attempt: { id: 'ai_hold', turn: 4, kind: 'hold', evidence: [], origin: { kind: 'ai' } } },
      ...[6, 8, 10].map(turn => ({ issueId: 'i', attempt: {
        id: `work_${turn}`, turn, kind: 'in_progress' as const, evidence: [],
      } })),
    ],
  });
  const evidence = buildEvidenceTable({ publicTurns: turns, throughTurn: 11, existingIssues: memory.issues });
  const full = buildProgressFacts({ evidence, memory });
  const { progress, quotes } = projectProgressInput(full, evidence, turns);
  const projected = progress.issueFacts[0].trial!;
  assert.equal(projected.lastDepartureId, 'ai_hold');
  assert.equal(projected.lastHumanHoldId, 'human_hold');
  const held = projected.attempts.find(({ attempt }) => attempt.id === projected.lastHumanHoldId)?.attempt;
  assert.equal(held?.kind, 'hold');
  assert.deepEqual(held.origin, { kind: 'human', requestId: 'hold-width', evidence: [requested] });
  assert.equal(quotes[requested]?.text, text);
});
