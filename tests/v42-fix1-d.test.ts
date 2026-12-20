import assert from 'node:assert/strict';
import test from 'node:test';
import { mechanismBoard, TASK, VALIDATION_SLOTS } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { cCases, cSelection } from '../dialogue-model/runtime/diagnostics/v41-validation/c-scenes.ts';
import { harness, v41SceneState } from '../dialogue-model/runtime/diagnostics/v41-validation/runtime.ts';
import { captureGeneration } from '../dialogue-model/runtime/jev-strategy-trial/generation.ts';
import { v38DecisionTrace, type TrialTurnState } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import type { PublicTurn, Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import { stagedDecision } from './support/v42-staged-decision.ts';

const board = mechanismBoard();
const model = 'gpt-6.1-terra';
const runtime = harness('v41', model, board);
const [a, b] = VALIDATION_SLOTS;
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' };
function material({ messages }: Pick<VisualDecisionRequest, 'messages'>) {
  return JSON.parse(messages.find(m => typeof m.content === 'string' && m.content.startsWith('{'))!.content as string);
}

// A01: the first sentence at turn 2 is evidence for the second recognition. It is no longer in the latest AI turn at 7.
async function chooseNext(choice: 'revisit' | 'specified' | 'stay') {
  const publicTurns: PublicTurn[] = [];
  let priorState: TrialTurnState | undefined;
  async function exchange(text: string, answer: string, figureId: string | null, legs = false) {
    const turn = publicTurns.length + 1;
    publicTurns.push({ turn, speaker: 'human', text });
    const quoteId = 'q_' + turn + '_0_' + text.length;
    const id = priorState?.memory.issues[0]?.id ?? null;
    const fixture = { target: { figures: figureId ? [figureId] : [], center: figureId, comparisonFigures: [] },
      work: { figureId, quoteId: figureId ? quoteId : null }, figurePass: { figures: [], quoteId: null },
      references: [], observations: [], replies: [], naming: [], proposeNamesFor: [], parentCoverage: [], close: 'continue',
      gaps: legs ? [{ existingIssueId: id, point: id ? null : '脚は何本か', quoteId, figures: [a], correctReferent: false,
        aspect: 'whole', gap: 'explicit', ownView: '脚が二本', partnerView: '脚が三本', discrepancy: '脚の数が違う',
        evidence: id ? [quoteId, 'q_2_0_5'] : [quoteId], action: 'repair_now', origin: 'ai' }] : [],
      movement: turn === 7 ? { ...stay, kind: 'human', quoteId, ...(choice === 'specified' ? { issueId: id } : { choose: 'ai' }) }
        : { ...stay, quoteId: null } };
    const calls: VisualDecisionRequest[] = [];
    const result = await runtime({
      async decideVisual(request) {
        calls.push(request);
        if (choice === 'revisit' && turn === 7 && request.stage === 'selection')
          return JSON.stringify({ handling: [], movement: { ...stay, kind: 'revisit', issueId: id } });
        return JSON.stringify(stagedDecision(request, fixture));
      },
      async generate() { return answer; },
    }).runTurn({ task: TASK, publicTurns: [...publicTurns], priorState }, 'bypass-enabled');
    assert.equal(result.status, 'published');
    assert.equal(result.prepared.visualDecision!.trace.status, 'ok');
    if (legs) assert.equal(result.projection.execution.issues[0].action.kind, 'repair_now');
    priorState = JSON.parse(JSON.stringify(result.state));
    publicTurns.push(result.published);
    return { result, calls };
  }
  await exchange('左の図の脚は三本だね。', '二本だよ。真ん中は隙間に見える。', a, true);
  await exchange('私には三本見えるよ。', '中央の細いところも脚に数えてる？', a, true);
  await exchange('真ん中の図の上は丸い？', '上は角ばってるよ。', b);
  return exchange(choice === 'specified' ? '左の図の脚に戻ろう。' : '次は任せるよ。',
    choice === 'stay' ? '右の図は魚に見えるね。' : '左の図の脚だけど、両端に一本ずつかな？', null);
}

for (const delegated of [true, false]) {
  test('A01: saved partial evidence reaches D on ' + (delegated ? 'a delegated P2' : 'an issue specified by the partner'), async () => {
    const { result, calls } = await chooseNext(delegated ? 'revisit' : 'specified');
    const { prepared, projection, generationRequest } = result;
    assert.deepEqual(calls.map(c => c.stage), delegated ? ['recognition', 'evaluation', 'selection'] : ['recognition']);
    assert.equal(projection.execution.root.kind, delegated ? 'revisit' : 'human');
    const saved = prepared.prior.issues[0].latestRecognition!;
    assert.deepEqual(saved.evidence, ['q_3_0_10', 'q_2_0_5']);
    const expected = [
      { id: 'q_3_0_10', turn: 3, speaker: 'human', start: 0, end: 10, text: '私には三本見えるよ。' },
      { id: 'q_2_0_5', turn: 2, speaker: 'ai', start: 0, end: 5, text: '二本だよ。' },
    ];
    for (const request of calls.slice(1)) {
      const { quotes } = material(request).evidence;
      assert.deepEqual(saved.evidence.map(id => quotes[id]), expected);
    }
    const payload = material(generationRequest);
    assert.deepEqual(payload.公開履歴, prepared.generationContext.publicTurns);
    assert.equal(payload.次の作業.行き先.過去の認定.手番, 3);
    assert.deepEqual(payload.次の作業.行き先.過去の認定.根拠, expected);
  });
}

test('A01: a known whole turn is preserved and a missing recognition stays absent', async () => {
  const { result: { prepared, projection } } = await chooseNext('specified');
  const context = prepared.generationContext;
  const input = context.v42Input!;
  const id = prepared.prior.issues[0].id;
  const past = { [id]: { ...input.past[id], evidence: ['q_3_0_10'] as const } };
  const known = captureGeneration({ ...context, v42Input: { ...input, past } }, projection.execution);
  assert.deepEqual(material(known).次の作業.行き先.過去の認定.根拠, [context.recognition.evidence.quotes.q_3_0_10]);
  const missing = captureGeneration({ ...context, v42Input: { ...input, past: {} } }, projection.execution);
  assert.equal(material(missing).次の作業.行き先.過去の認定, undefined);
});

test('A01: D rejects a saved quote outside the public history instead of dropping it', async () => {
  const { result: { prepared, projection } } = await chooseNext('specified');
  const context = prepared.generationContext;
  const input = context.v42Input!;
  const id = prepared.prior.issues[0].id;
  const past = { [id]: { ...input.past[id], evidence: ['q_3_0_10', 'q_8_0_1'] as const } };
  assert.throws(() => captureGeneration({ ...context, v42Input: { ...input, past } }, projection.execution),
    { name: 'TypeError', message: 'unresolved_v42_past_recognition_quote' });
});

// A02: replay the synthetic C case with the carry + stay selection common to all three saved responses.
async function handover(sceneId: string, strategy: Strategy) {
  const scene = cCases().find(c => c.id === sceneId)!;
  const selection = cSelection(scene);
  const priorState = v41SceneState(model, board.observationMemo, { turn: scene.publicTurns.at(-2)!.turn, memory: scene.prior,
    attention: scene.focus, workHistory: scene.history });
  const handling = sceneId === 'ccase-handover' ? [{ id: 'tip', action: 'carry' }] : [];
  const result = await runtime({
    async decideVisual({ stage }) {
      return JSON.stringify(stage === 'recognition' ? scene.response : stage === 'evaluation'
        ? { evaluations: selection.decision.trace.evaluation!.evaluations } : { handling, movement: stay });
    },
    async generate() {
      return handling.length && strategy === 'repair-first' ? 'こちらだと先端は左向きに見えるよ。' : '次は右の図形を見てみよう。';
    },
  }).runTurn({ task: TASK, publicTurns: scene.publicTurns, priorState }, strategy);
  assert.equal(result.status, 'published');
  assert.ok(result.prepared.visualDecision?.trace.selection);
  assert.equal(result.prepared.visualDecision.trace.selection.status, 'ok');
  const { execution } = result.projection;
  assert.deepEqual(execution.handover, result.prepared.visualDecision!.trace.handover);
  assert.equal(execution.handover?.leadAfter, 'ai');
  assert.equal(execution.requestDirection.kind, 'advance');
  assert.equal(execution.requestDirection.requestedWork.kind, 'delegate_to_ai');
  return { record: v38DecisionTrace(result.selected, result.projection, result.prepared.generationContext),
    payload: material(result.generationRequest) };
}

test('A02: only an executed AI carry after delegation gets an unconfirmed move', async () => {
  const allowed = await handover('ccase-handover', 'bypass-enabled');
  const refused = await handover('ccase-handover', 'repair-first');
  assert.deepEqual(allowed.record.plan, refused.record.plan);
  assert.equal(allowed.record.plan.root.kind, 'human');
  assert.equal(refused.record.execution.root.kind, 'stay');
  assert.equal(refused.record.execution.issues[0].action.kind, 'repair_now');
  assert.equal(refused.payload.次の作業, undefined);
  assert.equal(refused.record.execution.moveEstablishment, undefined);
  const { execution } = allowed.record;
  assert.equal(execution.root.kind, 'human');
  assert.equal(execution.movement, 'human');
  const { action } = execution.issues[0];
  assert.equal(action.kind, 'carry');
  assert.equal(action.origin.kind, 'ai');
  assert.equal(allowed.payload.次の作業.行き先.kind, 'ai_choice');
  assert.equal(execution.moveEstablishment, 'unconfirmed');
});

test('A02: a handover without a carry or revisit has no independent move to confirm', async () => {
  const { result } = await chooseNext('stay');
  const { execution } = v38DecisionTrace(result.selected, result.projection, result.prepared.generationContext);
  assert.equal(result.projection.execution.handover?.leadAfter, 'ai');
  assert.ok(result.prepared.visualDecision?.trace.selection);
  assert.equal(result.prepared.visualDecision.trace.selection.status, 'ok');
  assert.equal(execution.root.kind, 'human');
  assert.deepEqual(execution.issues, []);
  assert.equal(execution.moveEstablishment, undefined);
});

test('A02: an explicit issue leave or figure pass stays a partner move under either condition', async () => {
  for (const id of ['ccase-explicit-leave', 'ccase-figure-pass']) {
    for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
      const { record, payload } = await handover(id, strategy);
      assert.equal(record.execution.root.kind, 'human');
      assert.equal(payload.次の作業.行き先.kind, 'ai_choice');
      assert.equal(record.execution.moveEstablishment, undefined);
    }
  }
});
