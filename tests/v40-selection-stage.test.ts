import assert from 'node:assert/strict';
import test from 'node:test';
import { aiHoldUsed, createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { resolveWorkerV39 } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';

const [a, b, c] = slots;
const resolved = resolveWorkerV39({
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' },
  rotationMode: 'relative_0',
});
const { manifest, binding } = resolved;
const trial = {
  approval: { sha256: resolved.pin.profileSha256, progressMode: 'facts_and_judgment',
    planStateMode: 'compact_with_evidence', timeouts: manifest.transport },
  own: { ownAnchors: anchors, ownImage }, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
} as const;
const publicTurns = [
  { turn: 1, speaker: 'human', text: '足は一本かな。' },
  { turn: 2, speaker: 'ai', text: 'こちらは二本だよ。' },
  { turn: 3, speaker: 'human', text: '一本に見えるね。鳥と呼ぼうか。' },
] as const;
const earlier = `q_1_0_${publicTurns[0].text.length}` as const;
const quoteId = `q_3_0_${publicTurns[2].text.length}` as const;
const waiting = createTrialMemory({ newIssues: [{ id: 'legs', figures: [a], point: '足の本数', evidence: [earlier] }] });
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' };
const gap = { existingIssueId: null, quoteId, figures: [a], correctReferent: false, aspect: 'whole', gap: 'explicit',
  ownView: '足が二本', partnerView: '一本と述べる', discrepancy: '足の本数が違う', evidence: [quoteId],
  action: 'hold', origin: 'ai', originQuoteId: null, actual: 'no_gain',
  continueHere: 'partner_detail', benefitElsewhere: 'unknown' };
const human = { ...stay, kind: 'human', quoteId };
const led = { ...gap, origin: 'human', originQuoteId: quoteId };

async function run(decision: Record<string, unknown>, options: {
  prior?: typeof waiting;
  strategy?: 'bypass-enabled' | 'repair-first';
  failure?: 'request_failed' | 'invalid_then_failed';
} = {}) {
  const calls: VisualDecisionRequest[] = [];
  const runtime = createTrialTurns(trial, {
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) {
      calls.push(request);
      if (options.failure === 'invalid_then_failed' && calls.length === 1) return '{}';
      if (options.failure) throw new Error('transport');
      return JSON.stringify({ target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [],
        replies: [], naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [], movement: { ...stay, quoteId: null },
        close: 'continue', ...decision });
    },
    async generate() { return 'こちらは二本に見えるよ。'; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const result = await runtime.runTurn({ task: '共同命名', publicTurns, prior: options.prior }, options.strategy ?? 'bypass-enabled');
  assert.equal(result.status, 'published');
  const visual = result.prepared.visualDecision!;
  assert.equal(visual.trace.status, options.failure ? 'unavailable' : 'ok');
  assert.equal(visual.trace.version, 'terra_visual_decision_v1');
  assert.equal(Object.hasOwn(visual.trace, 'selection'), false);
  assert.equal(Object.hasOwn(visual.trace, 'evaluation'), false);
  assert.equal(calls.length, options.failure === 'invalid_then_failed' ? 2 : 1);
  for (const request of calls) {
    assert.equal(request.version, visual.trace.version);
    assert.equal(Object.hasOwn(request, 'stage'), false);
    assert.equal(request.messages.filter(m => Array.isArray(m.content)).length, 1);
  }
  return { result, calls, trace: visual.trace, plan: result.selected.plan };
}

test('v40 handles ordinary turns, naming, resolution and human-led movement in the image decision', async () => {
  for (const decision of [
    { replies: [{ quoteId, kind: 'answer' }] },
    { naming: [{ kind: 'propose', name: '鳥', figureId: a, quoteId, priorQuoteId: null, handling: 'keep', mode: 'full' }] },
    { gaps: [{ ...gap, action: 'resolve', existingIssueId: 'legs', evidence: [earlier] }] },
    { gaps: [led] }, { movement: { ...human, figureId: b } },
  ]) await run(decision, { prior: waiting });
});

test('v40 combines the gap and handling in the same image request in both conditions', async () => {
  const first = await run({ gaps: [gap] });
  const second = await run({ gaps: [gap] }, { strategy: 'repair-first' });
  assert.deepEqual(first.calls, second.calls);
  assert.doesNotMatch(JSON.stringify(first.calls), /"(?:condition|strategy)"|bypass-enabled|repair-first/u);
  const assessed = first.result.prepared.recognition;
  assert.equal(assessed.status, 'ok');
  assert.equal(assessed.judgments[0].actual, 'no_gain');
  assert.equal(Object.hasOwn(assessed.judgments[0], 'transition'), false);
  assert.equal(first.result.projection.execution.issues[0].action.kind, 'hold');
  assert.equal(second.result.projection.execution.issues[0].action.kind, 'repair_now');
});

test('v40 can revisit an open issue directly in the image decision', async () => {
  const result = await run({ movement: { ...stay, kind: 'revisit', issueId: 'legs', quoteId: null } }, { prior: waiting });
  assert.deepEqual(result.plan.root, { kind: 'revisit', destination: { kind: 'issue', issueId: 'legs' } });
});

test('v40 records transport failure before a response and preserves the rejection if repair fails', async () => {
  for (const failure of ['request_failed', 'invalid_then_failed'] as const) {
    const { trace } = await run({}, { failure });
    assert.equal(trace.fallbackReason, failure === 'request_failed' ? failure : 'invalid_response');
  }
});

test('v40 preserves human-led handling and a separate AI decision with an explicit move', async () => {
  const { plan, result } = await run({ gaps: [led, { ...gap, figures: [c] }], movement: { ...human, figureId: b } });
  assert.equal(plan.root.kind, 'human');
  assert.deepEqual(plan.root.destination, { kind: 'figure', figureId: b });
  assert.deepEqual(result.state.memory.issues[0].attempts, []);
  assert.equal(aiHoldUsed(result.state.memory.issues[1]), true);
});

test('v40 practical keeps naming permissions and never requires a name', async () => {
  for (const proposeNamesFor of [[], [a]]) {
    const { plan, result } = await run({ gaps: [{ ...gap, action: 'practical' }], proposeNamesFor });
    assert.equal(plan.issues[0].action.kind, 'practical');
    assert.deepEqual(plan.naming, proposeNamesFor.map(figureId => ({ kind: 'may_propose', figureId })));
    assert.deepEqual(result.generationRequest.requiredNameFigures, []);
  }
});
