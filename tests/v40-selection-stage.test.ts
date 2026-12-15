import assert from 'node:assert/strict';
import test from 'node:test';
import { aiHoldUsed, createTrialMemory, issueStatus } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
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
  status: 'open', humanLed: 'none', humanLedQuoteId: null };
const handling = { action: 'hold', actual: 'no_gain', transition: 'unchanged',
  continueHere: 'partner_detail', benefitElsewhere: 'unknown' };
const human = { ...stay, kind: 'human', quoteId };
const led = { ...gap, humanLed: 'hold', humanLedQuoteId: quoteId };
type Row = Record<string, unknown>;

async function run(recognized: Row, options: {
  prior?: typeof waiting;
  strategy?: 'bypass-enabled' | 'repair-first';
  select?: (attempt: number, choice: typeof handling & { id: string }) => Row;
} = {}) {
  const calls: VisualDecisionRequest[] = [];
  let selections = 0;
  const runtime = createTrialTurns(trial, {
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) {
      calls.push(request);
      if (request.stage === 'selection') {
        const choice = { ...handling, id: material(request).decide[0] };
        return JSON.stringify(options.select ? options.select(++selections, choice) : { handling: [choice], movement: stay });
      }
      return JSON.stringify({ target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [],
        replies: [], naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [], movement: { ...stay, quoteId: null },
        close: 'continue', ...recognized });
    },
    async generate() { return 'こちらは二本に見えるよ。'; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const result = await runtime.runTurn({ task: '共同命名', publicTurns, prior: options.prior }, options.strategy ?? 'bypass-enabled');
  assert.equal(result.status, 'published');
  const visual = result.prepared.visualDecision!;
  assert.equal(visual.trace.status, 'ok');
  return { result, calls, stages: calls.map(c => c.stage), trace: visual.trace.selection, plan: result.selected.plan };
}
function material(request: VisualDecisionRequest) {
  const message = request.messages.find(m => m.role === 'user' && typeof m.content === 'string');
  return JSON.parse(message!.content as string);
}

test('ordinary replies, naming, resolution and human-led turns only need recognition', async () => {
  for (const recognized of [
    { replies: [{ quoteId, kind: 'answer' }] },
    { naming: [{ kind: 'propose', name: '鳥', figureId: a, quoteId, priorQuoteId: null, handling: 'keep', mode: 'full' }] },
    { gaps: [{ ...gap, status: 'resolved', existingIssueId: 'legs', evidence: [earlier] }] },
    { gaps: [led] }, { movement: { ...human, figureId: b } },
  ]) {
    const { stages, trace } = await run(recognized, { prior: waiting });
    assert.deepEqual(stages, ['recognition']);
    assert.equal(trace.status, 'not_called');
  }
});

test('a gap gets one text-only selection and identical judgment requests in both conditions', async () => {
  const first = await run({ gaps: [gap] });
  const second = await run({ gaps: [gap] }, { strategy: 'repair-first' });
  assert.deepEqual(first.stages, ['recognition', 'selection']);
  assert.deepEqual(first.calls, second.calls);
  const [recognition, selection] = first.calls;
  assert.equal(recognition.messages.filter(m => Array.isArray(m.content)).length, 1);
  assert.ok(selection.messages.every(m => typeof m.content === 'string'));
  assert.doesNotMatch(JSON.stringify(first.calls), /"(?:condition|strategy)"|bypass-enabled|repair-first/u);
  const input = material(selection);
  assert.equal(input.ownFigures, undefined);
  assert.deepEqual(Object.keys(input.naming), ['agreements']);
  const id = first.plan.issues[0].subject.id;
  assert.deepEqual(input.decide, [id]);
  assert.deepEqual(input.recognized.gaps, [{ ...gap, id }]);
  assert.deepEqual(first.trace.reasons, ['gap']);
  assert.deepEqual(first.trace.handling, [{ ...handling, id }]);
  const assessed = first.result.prepared.recognition;
  assert.equal(assessed.status, 'ok');
  assert.equal(Object.hasOwn(assessed.judgments[0], 'transition'), false);
  assert.equal(first.result.projection.execution.issues[0].action.kind, 'hold');
  assert.equal(second.result.projection.execution.issues[0].action.kind, 'repair_now');
});

test('a boundary with untouched open work offers a revisit, unless the human specified a destination', async () => {
  const select = () => ({ handling: [], movement: { ...stay, kind: 'revisit', issueId: 'legs' } });
  const next = { movement: { ...human, choose: 'ai' } };
  const result = await run(next, { prior: waiting, select });
  assert.deepEqual(result.stages, ['recognition', 'selection']);
  assert.deepEqual(result.trace.reasons, ['revisit']);
  assert.deepEqual(material(result.calls[1]).revisitCandidates, ['legs']);
  assert.deepEqual(result.plan.root, { kind: 'revisit', destination: { kind: 'issue', issueId: 'legs' } });
  assert.deepEqual((await run({}, { prior: waiting, select })).stages, ['recognition']);
  assert.deepEqual((await run(next, { select })).stages, ['recognition']);
  assert.deepEqual((await run({ movement: { ...human, figureId: b } }, { prior: waiting, select })).stages, ['recognition']);
});

test('failed selection keeps the open issue without spending a hold, repairing only contract errors', async () => {
  for (const failure of ['invalid_response', 'request_failed'] as const) {
    const { stages, result, trace, plan } = await run({ gaps: [gap] }, { select(attempt, choice) {
      if (failure === 'request_failed') throw new Error('transport');
      return { handling: attempt === 1 ? [choice, choice] : [{ ...choice, action: 'carry' }], movement: stay };
    } });
    assert.deepEqual(stages, failure === 'request_failed' ? ['recognition', 'selection'] : ['recognition', 'selection', 'selection']);
    assert.equal(trace.status, 'unavailable');
    assert.equal(trace.fallbackReason, failure);
    assert.deepEqual(trace.handling, []);
    assert.equal(plan.issues[0].action.kind, 'in_progress');
    const [issue] = result.state.memory.issues;
    assert.equal(issueStatus(issue, result.state.memory.naming), 'open');
    assert.deepEqual(issue.attempts.map(a => a.kind), ['in_progress']);
    assert.equal(aiHoldUsed(issue), false);
  }
});

test('human-led handling and an explicit move are preserved alongside a separate AI decision', async () => {
  const { plan, calls, result, trace } = await run({ gaps: [led, { ...gap, figures: [c] }], movement: { ...human, figureId: b } },
    { select: (_, choice) => ({ handling: [choice], movement: { ...stay, kind: 'advance', choose: 'ai' } }) });
  assert.deepEqual(material(calls[1]).decide, [plan.issues[1].subject.id]);
  assert.equal(trace.movement, 'advance');
  assert.equal(plan.root.kind, 'human');
  assert.deepEqual(plan.root.destination, { kind: 'figure', figureId: b });
  assert.deepEqual(result.state.memory.issues[0].attempts, []);
  assert.equal(aiHoldUsed(result.state.memory.issues[1]), true);
});

test('practical leaves recognition naming permissions intact and never requires a name', async () => {
  for (const proposeNamesFor of [[], [a]]) {
    const { plan, result, calls } = await run({ gaps: [gap], proposeNamesFor }, {
      select: (_, choice) => ({ handling: [{ ...choice, action: 'practical' }], movement: stay, proposeNamesFor: [b] }),
    });
    assert.deepEqual(material(calls[1]).recognized.proposeNamesFor, proposeNamesFor);
    assert.equal(plan.issues[0].action.kind, 'practical');
    assert.deepEqual(plan.naming, proposeNamesFor.map(figureId => ({ kind: 'may_propose', figureId })));
    assert.deepEqual(result.generationRequest.requiredNameFigures, []);
  }
});
