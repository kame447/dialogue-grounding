import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { applyTrialUpdates, createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { prepareVisualDecision } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import * as prompts from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { stagedDecision, stageRows, evaluation } from './support/v41-staged-decision.ts';
import { stagedDecision as splitV40 } from './support/v40-staged-decision.ts';

type Row = Record<string, any>;
const [a] = slots;
const own = { ownAnchors: anchors, ownImage };
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const texts = ['鳥に見えるけど、どう？', '鳥かあ、どうだろう。', 'あと、下の角が細くて、まだ続きがあるよ。'];
const publicTurns = texts.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text }));
const q1 = `q_1_0_${texts[0].length}` as const, q3 = `q_3_0_${texts[2].length}` as const;
// One undetermined issue with a saved B evaluation and a later AI hold.
const prior = applyTrialUpdates(applyTrialUpdates(createTrialMemory({ newIssues: [{ id: 'beak', figures: [a], point: '鳥の見立て',
  evidence: [q1], gap: { origin: 'suspected', gapLabel: 'undetermined', quoteId: q1, aspect: 'whole' } }] }),
{ evaluations: [{ id: 'beak', turn: 1, ...evaluation }] }),
{ attempts: [{ issueId: 'beak', attempt: { id: 'beak@2', turn: 2, kind: 'hold', origin: { kind: 'ai' }, evidence: [q1] } }] });
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const fixture = { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [], replies: [],
  naming: [], proposeNamesFor: [], parentCoverage: [], movement: stay, close: 'continue',
  gaps: [{ existingIssueId: 'beak', quoteId: q3, figures: [a], correctReferent: false, aspect: 'whole', gap: 'undetermined',
    ownView: '角が二つ', partnerView: '鳥に見える', discrepancy: '見立てをまだ判断できない', evidence: [q3],
    action: 'hold', origin: 'ai', originQuoteId: null, actual: 'unknown', continueHere: 'yes', benefitElsewhere: 'no' }] };
const input = { task: '共同命名', publicTurns, own, observationMemo, prior, previousAttention: null };
const recognitionKeys = ['id', 'point', 'figures', 'gap', 'status', 'evidence', 'resolution'];
const downstreamKeys = ['id', 'point', 'figures', 'gap', 'status', 'evidence', 'lastAiAttempt', 'evaluations', 'attempts', 'resolution'];
const history = (issue: Row) => JSON.parse(JSON.stringify({ lastAiAttempt: issue.lastAiAttempt, evaluations: issue.evaluations, attempts: issue.attempts }));
const expectedHistory = JSON.parse(JSON.stringify({ lastAiAttempt: { kind: 'hold', turn: 2 },
  evaluations: prior.issues[0].evaluations, attempts: prior.issues[0].attempts }));
function stages() {
  const A = prepareVisualDecision({ ...input, participantV41: true });
  const B = A.decode(JSON.stringify(stagedDecision(A.request, fixture))).evaluation!;
  const C = B.decode(JSON.stringify(stagedDecision(B.request, fixture))).request!;
  return { A: A.request, B: B.request, C };
}
const text = (request: VisualDecisionRequest) => JSON.stringify(request.messages);

test('A sends the current recognition material without strategy history or past B evaluations', () => {
  const before = JSON.stringify(prior);
  const { A } = stages();
  assert.equal(A.stage, 'recognition');
  assert.equal(A.messages[0].content, prompts.V41_RECOGNITION_INSTRUCTIONS);
  assert.equal(A.messages.filter(m => Array.isArray(m.content)).length, 1);
  assert.match(text(A), /data:image\/png;base64,U1lOVEhFVElDX09XTl9JTUFHRQ==/u);
  const [issue] = stageRows<Row>(A.messages, 'issues');
  assert.deepEqual(Object.keys(issue), recognitionKeys);
  assert.deepEqual({ id: issue.id, point: issue.point, figures: issue.figures, status: issue.status, evidence: issue.evidence,
    resolution: issue.resolution }, { id: 'beak', point: '鳥の見立て', figures: [a], status: 'open', evidence: [q1], resolution: null });
  assert.equal(issue.gap.gapLabel, 'undetermined');
  assert.doesNotMatch(text(A), /lastAiAttempt|\\"evaluations\\"|\\"attempts\\"|beak@2|partnerContinuation|namingImpact/u);
  // Everything else A needs is still offered.
  const body = text(A);
  for (const key of ['ownFigures', 'previousAttention', 'previousDestination', 'currentHuman', 'latestAi', 'publicTurns', 'naming',
    'unadoptedHumanProposalQuoteIds', 'evidence', 'quotes']) assert.ok(body.includes(`\\"${key}\\"`), key);
  for (const id of [q1, q3, ...slots]) assert.ok(body.includes(id), id);
  // Durable memory is untouched.
  assert.equal(JSON.stringify(prior), before);
});

test('B and C keep the full history in the original field order and stay byte-identical to ffed53b9', () => {
  const { A, B, C } = stages();
  for (const request of [B, C]) {
    const [issue] = stageRows<Row>(request.messages, 'issues');
    assert.deepEqual(Object.keys(issue), downstreamKeys, request.stage);
    assert.deepEqual(history(issue), expectedHistory, request.stage);
  }
  assert.deepEqual(stageRows<string>(B.messages, 'evaluate'), ['beak']);
  assert.deepEqual(stageRows<string>(C.messages, 'decide'), ['beak']);
  // Request digests captured from ffed53b9 with this fixture. Only A changes.
  assert.equal(sha(B), '4da82afe4b224052cf9156ba4d6ac5ddabb603963c2c06e11f995f1e77d10b67');
  assert.equal(sha(C), 'b441e5ca0950b8e7b3f5cc9f34f3e25fd482873d0d6aa68d4ce064d170c96469');
  assert.notEqual(sha(A), 'b974bf0471acac39d78ae32099528421f480cfe0ba74456327d41573587957c4');
  assert.equal(sha(A), 'f4f8ad76e49158081ccdc7b22c6b529d2c77b6847dc986bb599e7a5886734a3e');
});

test('v40 recognition and selection requests are unchanged', () => {
  const v40 = prepareVisualDecision(input);
  const [issue] = stageRows<Row>(v40.request.messages, 'issues');
  assert.ok('attempts' in issue && 'aiHoldUsed' in issue);
  const selection = v40.decode(JSON.stringify(splitV40(v40.request, { ...fixture, gaps: [{ ...fixture.gaps[0], gap: 'suspected' }] }))).request!;
  assert.equal(sha(v40.request), 'd1080fab00b4f90969ab78642030d514a27d318997735c80c94f4ecf93f5c30f');
  assert.equal(sha(selection), '9de5146814cc462b29f6473e176c5548dc2b2336884d2e8765d6b7d39cb9bf34');
});

test('under input pressure A still omits history and the quotes only history refers to', () => {
  const long = Array.from({ length: 7 }, (_, i) => (i % 2 ? 'そうかも。' : `人の説明${i}。`) + '細い角が続いている。'.repeat(45));
  const q = (turn: number) => `q_${turn}_0_${long[turn - 1].length}` as const;
  // q3 is referenced only by the AI attempt, so A's compressed projection no longer carries it.
  const memory = applyTrialUpdates(applyTrialUpdates(createTrialMemory({ newIssues: [{ id: 'beak', figures: [a], point: '鳥の見立て',
    evidence: [q(5)], gap: { origin: 'suspected', gapLabel: 'undetermined', quoteId: q(5), aspect: 'whole' } }] }),
  { evaluations: [{ id: 'beak', turn: 5, ...evaluation }] }),
  { attempts: [{ issueId: 'beak', attempt: { id: 'beak@6', turn: 6, kind: 'hold', origin: { kind: 'ai' }, evidence: [q(3)] } }] });
  const prepared = prepareVisualDecision({ ...input, participantV41: true, prior: memory, maxChars: 14_000,
    publicTurns: long.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text })),
    previousAttention: { mode: 'single', figures: [a], center: a } });
  const A = prepared.request;
  assert.equal(A.inputBudget?.mode, 'excerpts');
  assert.doesNotMatch(text(A), /lastAiAttempt|\\"evaluations\\"|\\"attempts\\"|beak@6/u);
  assert.deepEqual(stageRows<Row>(A.messages, 'issues').map(i => i.id), ['beak']);
  const quoted = (request: VisualDecisionRequest, id: string) =>
    new RegExp(`${id}\\\\":\\{[^}]*\\\\"(?:text|anchoredExcerpt)\\\\"`, 'u').test(text(request));
  assert.equal(quoted(A, q(3)), false);
});

// Three issues with saved B evaluations, several AI attempts and public disclosures, under long public turns.
function historyScene() {
  const [, b, c] = slots;
  const long = Array.from({ length: 9 }, (_, i) => (i % 2 ? `そうかも${i}。` : `人の説明${i}。`) + '細い角が続いている。'.repeat(45));
  const q = (turn: number) => `q_${turn}_0_${long[turn - 1].length}` as const;
  let memory = createTrialMemory({ newIssues: [
    { id: 'beak', figures: [a], point: '鳥の見立て', evidence: [q(1)], gap: { origin: 'suspected', gapLabel: 'undetermined', quoteId: q(1), aspect: 'whole' } },
    { id: 'tail', figures: [b], point: '尾の向き', evidence: [q(3)], gap: { origin: 'explicit', quoteId: q(3), aspect: 'orientation' } },
    { id: 'wing', figures: [c], point: '翼の形', evidence: [q(5)], gap: { origin: 'suspected', quoteId: q(5), aspect: 'contrast' } },
  ] });
  for (const [id, turn] of [['beak', 2], ['tail', 4], ['wing', 6], ['beak', 6], ['tail', 8]] as const)
    memory = applyTrialUpdates(memory, { evaluations: [{ id, turn, ...evaluation }] });
  let n = 0;
  for (const [id, turn, kind, ev] of [['beak', 2, 'hold', 1], ['beak', 4, 'repair_now', 3], ['beak', 6, 'in_progress', 5], ['beak', 8, 'hold', 7],
    ['beak', 8, 'practical', 3], ['tail', 4, 'hold', 3], ['tail', 6, 'repair_now', 5], ['wing', 8, 'hold', 7]] as const)
    memory = applyTrialUpdates(memory, { attempts: [{ issueId: id, attempt: { id: `${id}@${n++}`, turn, kind, origin: { kind: 'ai' }, evidence: [q(ev)] } as never }] });
  memory = applyTrialUpdates(memory, { disclosures: [{ issueId: 'beak', turn: 2 }, { issueId: 'wing', turn: 8 }] });
  const response = { ...fixture, gaps: [{ ...fixture.gaps[0], quoteId: q(9), evidence: [q(9)] }] };
  return { memory, response, publicTurns: long.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text })) };
}

test('B and C requests match ffed53b9 for the same memory and mock A and B responses at normal and compressed budgets', () => {
  const { memory, response, publicTurns: turns } = historyScene();
  // Captured from ffed53b9 with this scene, the stagedDecision mock A recognition and the fixed mock B evaluation.
  // At 12,000 and 14,000 the old shared projection fell to minimal; B/C keep exactly that projection.
  const base: Record<number, [string, string, string]> = {
    36_000: ['full', 'd80ee7bff156311179e025afe83009363f213ef425676b3cc8a56a43cd123142', 'f444db63f71620b852b81c7955150adf7c6e3cb9a0e740d26bc6ea030ad7cd81'],
    20_000: ['related', '4fa209a769303027bd7ea6974f5eb423d4f1c4d2a92213bb179aabc3d9c49b13', '1eda553ae5c76b99ad522a1e6e94123aade1f994bb64cee4da63651ea7c94436'],
    16_000: ['excerpts', 'aa641495e7862bc20d6a1280dea35bd329806731b9bd2838d5874bc4d278b700', '63c637d0fe45c011c226be4e98be38ab7dc73708f4d84d76badb0af01cfa6eb8'],
    14_000: ['minimal', 'a07954d5b10eb4ef4a2eb034a0b883c2bf362061f10c70f3fcd935873569b20a', 'c9b3ad40f87e1b06da8b55e72c725ddd78b08126b96bdbafc17ccb10206022ee'],
    12_000: ['minimal', 'a07954d5b10eb4ef4a2eb034a0b883c2bf362061f10c70f3fcd935873569b20a', 'c9b3ad40f87e1b06da8b55e72c725ddd78b08126b96bdbafc17ccb10206022ee'],
  };
  for (const [maxChars, [oldMode, bSha, cSha]] of Object.entries(base)) {
    const prepared = prepareVisualDecision({ ...input, participantV41: true, prior: memory, publicTurns: turns, maxChars: Number(maxChars),
      previousAttention: { mode: 'single', figures: [a], center: a } });
    const A = prepared.request;
    // A without history is never compressed more than the old shared projection.
    const rank = ['full', 'related', 'excerpts', 'minimal'];
    assert.ok(rank.indexOf(A.inputBudget?.mode ?? 'full') <= rank.indexOf(oldMode), maxChars);
    assert.doesNotMatch(text(A), /lastAiAttempt|\\"evaluations\\"|\\"attempts\\"|publiclyDisclosedTurn|beak@/u, maxChars);
    const B = prepared.decode(JSON.stringify(stagedDecision(A, response))).evaluation!;
    const C = B.decode(JSON.stringify(stagedDecision(B.request, response))).request!;
    assert.equal(sha(B.request), bSha, `B ${maxChars}`);
    assert.equal(sha(C), cSha, `C ${maxChars}`);
    if (Number(maxChars) === 36_000) for (const request of [B.request, C]) {
      const issues = stageRows<Row>(request.messages, 'issues');
      assert.deepEqual(issues.map(i => i.id), ['beak', 'tail', 'wing']);
      for (const issue of issues) assert.deepEqual(history(issue), JSON.parse(JSON.stringify({
        lastAiAttempt: issue.lastAiAttempt, evaluations: memory.issues.find(i => i.id === issue.id)!.evaluations,
        attempts: memory.issues.find(i => i.id === issue.id)!.attempts })));
      assert.ok(issues.some(i => i.gap.publiclyDisclosedTurn === 2));
    }
  }
});

test('A offers only the listed issue fields and is identical when only internal strategy execution differs', () => {
  const issue = { id: 'beak', figures: [a], point: '鳥の見立て', evidence: [q1],
    gap: { origin: 'suspected' as const, gapLabel: 'undetermined' as const, quoteId: q1, aspect: 'whole' as const } };
  // Same public dialogue. One run published an AI hold (recorded as a disclosure) and was evaluated by B; the other only kept it in progress.
  const held = applyTrialUpdates(applyTrialUpdates(createTrialMemory({ newIssues: [issue] }),
    { attempts: [{ issueId: 'beak', attempt: { id: 'beak@2', turn: 2, kind: 'hold', origin: { kind: 'ai' }, evidence: [q1] } }],
      disclosures: [{ issueId: 'beak', turn: 2 }] }), { evaluations: [{ id: 'beak', turn: 2, ...evaluation }] });
  const waiting = applyTrialUpdates(createTrialMemory({ newIssues: [issue] }),
    { attempts: [{ issueId: 'beak', attempt: { id: 'beak@2', turn: 2, kind: 'in_progress', evidence: [q1] } as never }] });
  assert.equal(held.issues[0].gap?.publiclyDisclosedTurn, 2);
  assert.equal(waiting.issues[0].gap?.publiclyDisclosedTurn, undefined);
  const scene = historyScene();
  for (const [maxChars, turns, memories] of [[36_000, publicTurns, [held, waiting]], [14_000, scene.publicTurns, [scene.memory,
    applyTrialUpdates(createTrialMemory({ newIssues: scene.memory.issues.map(({ id, figures, point, evidence, gap }) =>
      ({ id, figures, point, evidence, gap: gap && { origin: gap.origin, gapLabel: gap.gapLabel, quoteId: gap.quoteId, aspect: gap.aspect } })) }), {})]]] as const) {
    const [first, second] = memories.map(prior => prepareVisualDecision({ ...input, participantV41: true, prior, publicTurns: turns, maxChars,
      previousAttention: { mode: 'single', figures: [a], center: a } }).request);
    assert.equal(sha(first), sha(second), String(maxChars));
    for (const row of stageRows<Row>(first.messages, 'issues')) {
      assert.deepEqual(Object.keys(row), recognitionKeys);
      assert.ok(Object.keys(row.gap).every(key => ['origin', 'gapLabel', 'targetUncertain', 'quoteId', 'aspect'].includes(key)), JSON.stringify(row.gap));
    }
    assert.doesNotMatch(text(first), /publiclyDisclosedTurn|lastAiAttempt|\\"evaluations\\"|\\"attempts\\"|aiHoldUsed/u);
  }
  // B/C and durable memory keep what differs.
  const [heldB, waitingB] = [held, waiting].map(prior => {
    const A = prepareVisualDecision({ ...input, participantV41: true, prior });
    return A.decode(JSON.stringify(stagedDecision(A.request, fixture))).evaluation!.request;
  });
  assert.notEqual(sha(heldB), sha(waitingB));
  assert.equal(stageRows<Row>(heldB.messages, 'issues')[0].gap.publiclyDisclosedTurn, 2);
  assert.deepEqual(stageRows<Row>(heldB.messages, 'issues')[0].lastAiAttempt, { kind: 'hold', turn: 2 });
  assert.equal(stageRows<Row>(waitingB.messages, 'issues')[0].lastAiAttempt, null);
});
