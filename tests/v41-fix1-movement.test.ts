import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { applyTrialUpdates, createTrialMemory, type TrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { resolveV39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { stagedDecision } from './support/v41-staged-decision.ts';

const [a, b, c] = slots;
const own = { ownAnchors: anchors, ownImage };
const { pin, manifest, binding } = resolveV39({ profile: profileFor(own), rotationMode: 'relative_0',
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } });
const trial = {
  approval: { sha256: pin.profileSha256, progressMode: 'facts_and_judgment', planStateMode: 'compact_with_evidence', timeouts: manifest.transport },
  own, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
} as const;
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const common = { references: [], observations: [], replies: [], proposeNamesFor: [], parentCoverage: [], close: 'continue' };
const quote = (lines: string[], turn: number) => `q_${turn}_0_${lines[turn - 1].length}` as const;
type Strategy = 'bypass-enabled' | 'repair-first';

async function run(strategy: Strategy, lines: string[], prior: TrialMemory, recognition: object, reply: string) {
  const calls: VisualDecisionRequest[] = [];
  const runtime = createTrialTurns(trial, {
    participantV41: true,
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) {
      calls.push(request);
      if (request.stage === 'recognition') return JSON.stringify({ ...common, ...recognition });
      if (request.stage === 'evaluation') return JSON.stringify(stagedDecision(request, {}));
      // Only the negative control asks C to carry an issue without choosing where to go.
      return JSON.stringify({ handling: [{ id: 'legs', action: 'carry' }], movement: stay });
    },
    async generate() { return reply; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const publicTurns = lines.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text }));
  const result = await runtime.runTurn({ task: '共同命名', publicTurns, prior }, strategy);
  assert.equal(result.status, 'published');
  const messages = result.generationRequest.messages;
  const payload = JSON.parse(messages.find(m => typeof m.content === 'string' && m.content.startsWith('{'))!.content as string);
  const trace = result.prepared.visualDecision!.trace;
  assert.ok(trace.selection);
  return { calls, trace, execution: result.projection.execution,
    changes: result.projection.changes, memory: result.state.memory, messages, payload };
}

function legs(strategy: Strategy, move: 'unspecified' | 'figure' | 'ai' | 'human' | 'held' | 'invalid-ai') {
  const last = {
    unspecified: '脚の本数は後にして、この図を飛ばして別の図へ進もう',
    figure: '脚の本数は後にして、この図を飛ばして真ん中の図へ進もう',
    ai: '脚の本数は後にして、この図を飛ばそう。次は任せるよ',
    human: '脚の本数は後にして、この図を飛ばそう。次は私が選ぶよ',
    held: 'この図を飛ばして別の図へ進もう',
    'invalid-ai': 'やっぱり脚は二本に見えるよ',
  }[move];
  const lines = ['左の図は脚が二本だね。', 'こちらでは一本に見えるよ。下は分かれてる？', last];
  const first = quote(lines, 1), now = quote(lines, 3);
  const views = { ownView: '脚は一本', partnerView: '脚は二本', discrepancy: '脚の本数が違う' };
  const prior = applyTrialUpdates(createTrialMemory({ newIssues: [{ id: 'legs', figures: [a], point: '脚は何本か',
    gap: { origin: 'explicit', quoteId: first, aspect: 'whole' }, evidence: [first] }],
    attempts: [{ issueId: 'legs', attempt: { id: 'legs@2', turn: 2, kind: 'repair_now', evidence: [first] } }] }),
  { recognitions: [{ issueId: 'legs', turn: 1, gap: 'explicit', status: 'open', figures: [a], quoteId: first, evidence: [first], ...views }] });
  const pass = move !== 'invalid-ai', carry = pass && move !== 'held';
  const target = move === 'figure' ? b : a;
  return run(strategy, lines, prior, {
    target: { figures: [target], center: target, comparisonFigures: [] }, naming: [],
    gaps: [{ existingIssueId: 'legs', point: null, figures: [a], quoteId: now, correctReferent: false, aspect: 'whole',
      gap: 'explicit', status: 'open', evidence: [now, first], ...views, humanLed: carry ? 'carry' : 'none', humanLedQuoteId: carry ? now : null }],
    movement: pass ? { ...stay, kind: 'human', figureId: move === 'figure' ? b : null,
      choose: move === 'ai' || move === 'human' ? move : 'none', quoteId: now } : stay,
    initiative: { lead: 'human', quoteIds: [now] }, figurePass: pass ? { figures: [a], quoteId: now } : { figures: [], quoteId: null },
    work: pass ? { figureId: null, quoteId: null } : { figureId: a, quoteId: now },
  }, 'うん。');
}

function acceptTree(strategy: Strategy, delegate: boolean, namedSecond: boolean) {
  const lines = ['左から決めよう。', '左は「鳥」にしようか。', '鳥でいいよ。', '真ん中は「船」にしようか。',
    namedSecond ? '船でいいよ。' : '船はあとで決めよう。', '右は「木」にしようか。', delegate ? '『木』でいいね。次は任せるよ' : '『木』でいいね。'];
  const now = quote(lines, 7);
  const proposals = slots.map((figureId, i) => ({ figureId, name: ['鳥', '船', '木'][i], quoteId: quote(lines, 2 * i + 2),
    turn: 2 * i + 2, proposedBy: 'ai' as const }));
  const agreements = proposals.slice(0, namedSecond ? 2 : 1).map(proposal => ({
    proposal, mode: 'full' as const, turn: proposal.turn + 1, evidenceQuoteId: quote(lines, proposal.turn + 1) }));
  const memory = createTrialMemory();
  return run(strategy, lines, { ...memory, naming: { ...memory.naming, proposals, agreements } }, {
    target: { figures: [c], center: c, comparisonFigures: [] }, gaps: [],
    naming: [{ kind: 'accept', name: null, figureId: c, handling: 'adopt', mode: 'full', quoteId: now, priorQuoteId: proposals[2].quoteId }],
    movement: delegate ? { ...stay, kind: 'human', choose: 'ai', quoteId: now } : stay,
    initiative: { lead: 'ai', quoteIds: [proposals[2].quoteId] }, figurePass: { figures: [], quoteId: null },
    work: { figureId: c, quoteId: now },
  }, `うん、決まりだね。\n##合意 ${now} ${c} 木`);
}

for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
  test(`A04: a human can leave both the figure and its issue without naming a destination or chooser (${strategy})`, async () => {
    const { calls, trace, execution, changes, payload, memory } = await legs(strategy, 'unspecified');
    assert.deepEqual([trace.status, trace.fallbackReason, calls.map(r => r.stage), execution.root.kind,
      payload.移行の依頼?.離れる図形?.対象], ['ok', undefined, ['recognition'], 'human', [a]]);
    assert.equal(execution.root.kind === 'human' && execution.root.destination, null);
    assert.equal(execution.requestDirection.kind === 'advance' && execution.requestDirection.requestedWork.kind, 'unspecified');
    const action = execution.issues[0].action;
    assert.equal(action.kind === 'carry' && action.origin.kind, 'human');
    assert.equal(memory.issues[0].resolution, null);
    assert.deepEqual(memory.issues[0].attempts.map(attempt => attempt.kind), ['repair_now']);
    assert.deepEqual(changes, []);
    assert.equal(trace.handover, undefined);
    assert.equal(payload.作業の主導.移譲, undefined);
    assert.match(payload.移行の依頼.求め, /行き先は未指定/u);
    assert.equal(payload.移行の依頼.公開根拠.id, trace.figurePass?.quoteId);
    assert.equal(payload.次の作業, undefined);
    assert.match(payload.論点への指示[0].指示, /相手の求めた範囲でこの点を未決/u);
  });

  test(`A08: delegating after the last naming agreement keeps the handover without asking D to choose from an empty list (${strategy})`, async () => {
    const { calls, trace, execution, payload, memory } = await acceptTree(strategy, true, true);
    assert.equal(trace.status, 'ok');
    assert.deepEqual(calls.map(r => r.stage), ['recognition']);
    assert.deepEqual(memory.naming.agreements.map(x => x.proposal.name), ['鳥', '船', '木']);
    assert.equal(execution.close, 'continue');
    assert.deepEqual(execution.root.kind === 'human' && execution.root.destination, { kind: 'ai_choice', figures: [] });
    assert.equal(execution.requestDirection.kind === 'advance' && execution.requestDirection.requestedWork.kind, 'delegate_to_ai');
    assert.match(payload.移行の依頼.求め, /次の作業の選択をAIに任せる/u);
    assert.equal(payload.作業の主導.移譲.行き先の選択者, 'AI');
    assert.equal(payload.移行の依頼.公開根拠.id, trace.handover?.quoteId);
    assert.deepEqual(payload.名前への指示.map((row: { name: string }) => row.name), ['木']);
    assert.equal(payload.次の作業?.指示, undefined);
    assert.equal(payload.次の作業, undefined);
  });
}

test('A04 controls: leaving the figure alone holds its issue, and a specified figure or chooser still applies', async () => {
  const held = await legs('bypass-enabled', 'held');
  assert.equal(held.execution.root.kind === 'human' && held.execution.root.destination, null);
  assert.equal(held.execution.issues[0].action.kind, 'in_progress');
  assert.deepEqual('held' in held.trace.selection && held.trace.selection.held, ['legs']);
  for (const [move, destination] of [['figure', { kind: 'figure', figureId: b }], ['ai', { kind: 'ai_choice', figures: [b, c] }],
    ['human', { kind: 'partner_choice' }]] as const) {
    const { trace, execution } = await legs('repair-first', move);
    assert.equal(trace.status, 'ok');
    assert.deepEqual(execution.root.kind === 'human' && execution.root.destination, destination);
    assert.equal(execution.issues[0].action.kind, 'carry');
    assert.equal(!!trace.handover, move === 'ai');
  }
});

test('A04 control: a carry chosen by the AI still requires a destination', async () => {
  const { trace, execution, calls } = await legs('bypass-enabled', 'invalid-ai');
  assert.equal(trace.status, 'ok');
  assert.ok('candidates' in trace.selection && trace.selection.candidates?.handling[0].actions.includes('carry'));
  assert.equal(trace.selection.status, 'unavailable');
  assert.deepEqual(calls.map(r => r.stage), ['recognition', 'evaluation', 'selection', 'selection']);
  assert.equal(execution.root.kind, 'stay');
  assert.equal(execution.issues[0].action.kind, 'in_progress');
});

test('A08 controls: accepting without a handover and delegating with one unnamed figure left', async () => {
  const stayed = await acceptTree('bypass-enabled', false, true);
  assert.equal(stayed.trace.status, 'ok');
  assert.equal(stayed.execution.root.kind, 'stay');
  assert.equal(stayed.payload.次の作業, undefined);
  assert.equal(stayed.payload.移行の依頼, undefined);
  const next = await acceptTree('bypass-enabled', true, false);
  assert.deepEqual(next.payload.次の作業.行き先, { kind: 'ai_choice', 候補: [b] });
  assert.match(next.payload.次の作業.指示, /候補の未命名図形から自分で一つ選び/u);
});
