import assert from 'node:assert/strict';
import test from 'node:test';
import { mechanismBoard, TASK, VALIDATION_SLOTS } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { offeredOf } from '../dialogue-model/runtime/diagnostics/v41-validation/c-scenes.ts';
import { harness } from '../dialogue-model/runtime/diagnostics/v41-validation/runtime.ts';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { prepareVisualDecision } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import { evaluation, stagedDecision, stageRows } from './support/v41-staged-decision.ts';

const board = mechanismBoard();
const [, middle, right] = VALIDATION_SLOTS;

// A08's acceptTree with a new disagreement, so the handover now goes through B and C.
function acceptTree(namedSecond: boolean) {
  const lines = ['左から決めよう。', '左は「鳥」にしようか。', '鳥でいいよ。', '真ん中は「船」にしようか。',
    namedSecond ? '船でいいよ。' : '船はあとで決めよう。', '右は枝が二本見えるね。「木」にしようか。',
    '枝は三本に見えるけど、「木」でいいね。次は任せるよ。'];
  const publicTurns = lines.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text }));
  const quote = (turn: number) => `q_${turn}_0_${lines[turn - 1].length}` as const;
  const proposals = VALIDATION_SLOTS.map((figureId, i) => ({ figureId, name: ['鳥', '船', '木'][i],
    quoteId: quote(2 * i + 2), turn: 2 * i + 2, proposedBy: 'ai' as const }));
  const agreements = proposals.slice(0, namedSecond ? 2 : 1).map(proposal => ({
    proposal, mode: 'full' as const, turn: proposal.turn + 1, evidenceQuoteId: quote(proposal.turn + 1) }));
  const memory = createTrialMemory(), now = quote(7);
  const input = { task: TASK, publicTurns, prior: { ...memory, naming: { ...memory.naming, proposals, agreements } } };
  const recognition = JSON.stringify({
    target: { figures: [right], center: right, comparisonFigures: [] }, references: [], observations: [], replies: [],
    proposeNamesFor: [], parentCoverage: [], close: 'continue',
    naming: [{ kind: 'accept', name: null, figureId: right, handling: 'adopt', mode: 'full', quoteId: now, priorQuoteId: quote(6) }],
    gaps: [{ existingIssueId: null, point: '枝は何本か', quoteId: now, figures: [right], correctReferent: false,
      aspect: 'contrast', gap: 'explicit', status: 'open', evidence: [quote(6), now], humanLed: 'none', humanLedQuoteId: null,
      ownView: '枝が二本', partnerView: '枝が三本', discrepancy: '枝の本数が違う' }],
    movement: { kind: 'human', figureId: null, issueId: null, aspect: null, choose: 'ai', quoteId: now },
    initiative: { lead: 'ai', quoteIds: [quote(6)] }, figurePass: { figures: [], quoteId: null }, work: { figureId: right, quoteId: now },
  });
  return { input, recognition, reply: `うん、決まりだね。\n##合意 ${now} ${right} 木` };
}

const evaluate = (request: VisualDecisionRequest) => JSON.stringify(stagedDecision(request, {}, () =>
  ({ ...evaluation, transition: 'not_applicable', namingImpact: 'can_proceed' })));
const select = (request: VisualDecisionRequest, choose: 'none' | 'ai', action = 'practical') => JSON.stringify({
  handling: stageRows<string>(request.messages, 'decide').map(id => ({ id, action })),
  movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose },
});

test('R2-1: a delegated stay cannot choose a new figure after the last agreement or while waiting for a reply', () => {
  for (const namedSecond of [false, true]) {
    const { input, recognition } = acceptTree(namedSecond);
    const A = prepareVisualDecision({ ...input, ...board, participantV41: true, previousAttention: null });
    const B = A.decode(recognition).evaluation!;
    const C = B.decode(evaluate(B.request));
    assert.deepEqual(offeredOf(C), { actions: [['repair_now', 'practical']], kinds: ['stay'], revisit: [] });
    const outside = { message: 'invalid_v41_selection:outside_candidates' };
    assert.throws(() => C.decode(select(C.request!, 'ai', 'repair_now')), outside);
    assert.equal(C.decode(select(C.request!, 'none', 'repair_now')).selected.plan.root.kind, 'stay');
    if (namedSecond) assert.throws(() => C.decode(select(C.request!, 'ai')), outside);
  }
});

async function run(strategy: 'bypass-enabled' | 'repair-first', namedSecond: boolean, choose: 'ai' | 'none') {
  const { input, recognition, reply } = acceptTree(namedSecond);
  const calls: VisualDecisionRequest[] = [];
  const turns = harness('v41', 'gpt-6.1-terra', board)({
    async decideVisual(request) {
      if (request.stage === 'recognition') return recognition;
      if (request.stage === 'evaluation') return evaluate(request);
      calls.push(request);
      return select(request, calls.length === 1 ? choose : 'none');
    },
    async generate() { return reply; },
  });
  const result = await turns.runTurn(input, strategy);
  assert.equal(result.status, 'published');
  const { execution } = result.projection;
  const trace = result.prepared.visualDecision!.trace;
  assert.ok(trace.selection);
  const messages = result.generationRequest.messages;
  const payload = JSON.parse(String(messages.find(m => typeof m.content === 'string' && m.content.startsWith('{'))!.content));
  assert.equal(trace.selection.status, 'ok');
  assert.deepEqual(execution.issues.map(i => i.action.kind), ['practical']);
  assert.deepEqual(execution.root.kind === 'human' && execution.root.destination, { kind: 'ai_choice', figures: namedSecond ? [] : [middle] });
  assert.equal(execution.requestDirection.kind === 'advance' && execution.requestDirection.requestedWork.kind, 'delegate_to_ai');
  assert.equal(payload.作業の主導.移譲.行き先の選択者, 'AI');
  assert.equal(payload.移行の依頼.公開根拠.id, trace.handover!.quoteId);
  assert.equal(execution.close, 'continue');
  assert.deepEqual(result.state.memory.naming.agreements.map(a => a.proposal.name), namedSecond ? ['鳥', '船', '木'] : ['鳥', '木']);
  assert.deepEqual(payload.次の作業?.行き先, namedSecond ? undefined : { kind: 'ai_choice', 候補: [middle] });
  if (namedSecond) assert.equal(payload.次の作業, undefined);
  return { calls, messages, execution };
}

for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
  test(`R2-1: C retries only for an empty delegated choice and preserves naming and handover (${strategy})`, async () => {
    for (const namedSecond of [false, true]) {
      const none = await run(strategy, namedSecond, 'none');
      const ai = await run(strategy, namedSecond, 'ai');
      assert.equal(none.calls.length, 1);
      assert.equal(ai.calls.length, namedSecond ? 2 : 1);
      assert.deepEqual(ai.execution, none.execution);
      assert.deepEqual(ai.messages, none.messages);
    }
  });
}
