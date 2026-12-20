import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { applyTrialUpdates, createTrialMemory, lastAiAttempt } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns, v38DecisionTrace, type TrialTurnState } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { resolveV39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import type { V41VisualDecisionRequest, VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import * as prompts from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { stagedDecision, evaluation, stageRows } from './support/v41-staged-decision.ts';

// v41 D stage 2: behaviour-specific instructions. The selection conditions stay with C; D realizes the executed action.
const [a, b] = slots;
const own = { ownAnchors: anchors, ownImage };
const { pin, manifest, binding } = resolveV39({ profile: profileFor(own), rotationMode: 'relative_0',
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } });
const trial = {
  approval: { sha256: pin.profileSha256, progressMode: 'facts_and_judgment',
    planStateMode: 'compact_with_evidence', timeouts: manifest.transport },
  own, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
} as const;
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const advance = { ...stay, kind: 'advance', choose: 'ai' };
const exchanges = ['鳥に見えるけど、どう？', 'あと、下の角が細くて、まだ続きがあるよ。', '足のことはどう思う？'];
const history = (index: number) => exchanges.slice(0, index + 1).flatMap((text, i) => [
  { turn: i * 2 + 1, speaker: 'human' as const, text },
  { turn: i * 2 + 2, speaker: 'ai' as const, text: '鳥かあ、どうだろう。' },
]).slice(0, -1);
const quote = (index: number) => `q_${index * 2 + 1}_0_${exchanges[index].length}` as const;
type Row = Record<string, unknown>;
const gap = (index = 0, kind = 'undetermined', action = 'hold', existingIssueId: string | null = null) => ({
  existingIssueId, point: existingIssueId === null ? 'この図形が鳥に見えるか' : null,
  quoteId: quote(index), figures: [a], correctReferent: false, aspect: 'whole', gap: kind,
  ownView: '角が二つ', partnerView: '鳥に見える', discrepancy: '見立てをまだ判断できない', evidence: [quote(index)],
  action, origin: 'ai', originQuoteId: null });
const base = { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [],
  replies: [], naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [gap()], movement: stay, close: 'continue' };
const waiting = createTrialMemory({ newIssues: [{ id: 'legs', figures: [b], point: '足の本数', evidence: [quote(0)] }] });
const waitingGap = applyTrialUpdates(waiting, { recognitions: [{ issueId: 'legs', turn: 1, gap: 'explicit', status: 'open',
  figures: [b], quoteId: quote(0), evidence: [quote(0)], ownView: '足が二本', partnerView: '足が三本', discrepancy: '足の本数' }] });
// P4 requires an existing issue. This one has an earlier AI response.
const answered = createTrialMemory({ newIssues: [{ id: 'ears', figures: [a], point: '耳の形', evidence: [quote(0)],
  gap: { origin: 'explicit', quoteId: quote(0), aspect: 'whole' } }],
  attempts: [{ issueId: 'ears', attempt: { id: 'ears@2', turn: 2, kind: 'repair_now', evidence: [quote(0)] } }] });

function material(request: Pick<VisualDecisionRequest, 'messages'>) {
  return JSON.parse(request.messages.find(m => typeof m.content === 'string' && m.content.startsWith('{'))!.content as string);
}
async function run(fixture: Row = {}, options: { index?: number; prior?: typeof waiting; strategy?: 'bypass-enabled' | 'repair-first';
  respond?: (stage: V41VisualDecisionRequest['stage'], response: Row) => Row; assess?: Parameters<typeof stagedDecision>[2];
  /** Go through a saved checkpoint (JSON round trip) before generating. */
  via?: 'checkpoint'; priorState?: TrialTurnState; onRequest?: (request: VisualDecisionRequest) => void } = {}) {
  const sent: Pick<VisualDecisionRequest, 'messages'>[] = [];
  const runtime = createTrialTurns(trial, {
    participantV41: true,
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) {
      assert.ok(request.stage);
      options.onRequest?.(request);
      const response = stagedDecision(request, { ...base, ...fixture }, options.assess);
      return JSON.stringify(options.respond ? options.respond(request.stage, response) : response);
    },
    async generate({ messages }) { sent.push({ messages }); return '鳥かあ、どうだろう。'; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const input = { task: '共同命名', publicTurns: history(options.index ?? 0), prior: options.prior, priorState: options.priorState };
  const strategy = options.strategy ?? 'bypass-enabled';
  if (options.via) {
    const prepared = await runtime.prepareTurn(input);
    const saved = JSON.parse(JSON.stringify(runtime.stages.checkpointTurn(prepared)));
    const staged = runtime.stages.restoreTurn(saved, input.task, input.publicTurns);
    const generated = await runtime.stages.generateStagedTurn(staged, staged.visualDecision!.selected, strategy);
    return { execution: generated.projection.execution, request: sent[0], payload: material(sent[0]), memory: generated.state.memory,
      state: generated.state, published: generated.published, trace: staged.visualDecision!.trace };
  }
  const result = await runtime.runTurn(input, strategy);
  assert.equal(result.status, 'published');
  const trace = result.prepared.visualDecision!.trace;
  assert.ok(trace.selection);
  assert.equal(trace.status, 'ok', 'the recognition fixture must be valid');
  assert.notEqual(trace.evaluation?.status, 'unavailable');
  assert.notEqual(trace.selection.status, 'unavailable');
  return { execution: result.projection.execution, request: result.generationRequest, payload: material(result.generationRequest),
    memory: result.state.memory, state: result.state, published: result.published, trace,
    record: v38DecisionTrace(result.selected, result.projection, result.prepared.generationContext) };
}

test('gather is the same instruction whether C chose it or a refused P3 became it, and acknowledgment alone does not realize it', async () => {
  const refused = await run({ gaps: [gap(0, 'undetermined', 'hold')] }, { strategy: 'repair-first' });
  const chosen = await run({ gaps: [gap(0, 'undetermined', 'gather')] }, { strategy: 'repair-first' });
  assert.equal(refused.execution.issues[0].action.kind, 'gather');
  assert.equal(chosen.execution.issues[0].action.kind, 'gather');
  assert.equal(refused.payload.論点への指示[0].指示, prompts.V41_GATHER_DIRECTIVE);
  assert.equal(chosen.payload.論点への指示[0].指示, prompts.V41_GATHER_DIRECTIVE);
  assert.deepEqual(refused.request.messages, chosen.request.messages);
  assert.doesNotMatch(prompts.V41_GATHER_DIRECTIVE, /相槌で続きを促すだけでも/);
  assert.match(prompts.V41_GATHER_DIRECTIVE, /相づちだけ、または判断を曖昧に保留するだけで終えないでください/);
});

test('the common instruction states the functions of ordinary information gathering, acknowledgment and the two kinds of leading', () => {
  const D = prompts.V41_PARTICIPANT_INSTRUCTIONS;
  for (const line of prompts.V41_D_FUNCTION_LINES) assert.ok(D.includes(line));
  assert.match(D, /普通の情報収集を、ずれの修復として扱わないでください/);
  assert.match(D, /相手がまだ明確に説明を続けようとしていて、こちらは回答や判断を求められておらず/);
  assert.match(D, /相づちの語自体は使って構いません/);
  assert.match(D, /話す番を譲ることと、作業を誰が進めるかは別/);
  // The selection conditions of C are not re-taught to D.
  assert.doesNotMatch(D, /previousAiHold|再度の hold|suspected も|稀な例外|candidates/u);
});

test('P1 repair uses the function text and keeps the agreed P1 lines; P3 keeps its examples', async () => {
  const repair = await run({ gaps: [gap(0, 'explicit', 'repair_now')] });
  const row = repair.payload.論点への指示[0].指示 as string;
  assert.ok(row.startsWith(prompts.V41_REPAIR_DIRECTIVE));
  assert.ok(row.endsWith(prompts.V41_GENERATION_LINES.repair_now));
  assert.match(row, /特徴の一部の差だけで別の図形と断定しない/);
  const hold = await run({ gaps: [gap(0, 'undetermined', 'hold')] });
  const holdRow = hold.payload.論点への指示[0].指示 as string;
  assert.equal(holdRow.match(/・人「/gu)?.length, 6);
  assert.match(holdRow, /保留する点には追加の特徴や質問を足さないでください/);
  assert.ok(holdRow.endsWith(prompts.V41_GENERATION_LINES.hold));
});

test('P4 is carried out whoever leads the work: the partner\'s lead no longer turns it into a proposal', async () => {
  const fixture = { gaps: [{ ...gap(1, 'explicit', 'carry', 'ears') }], movement: advance };
  const options = { prior: answered, index: 1 };
  for (const initiative of [undefined, { lead: 'unknown', quoteIds: [] }, { lead: 'ai', quoteIds: [quote(1)] }, { lead: 'joint', quoteIds: [quote(1)] },
    { lead: 'human', quoteIds: [quote(1)] }]) {
    const result = await run({ ...fixture, ...(initiative && { initiative }) }, options);
    assert.equal(result.execution.issues[0].action.kind, 'carry');
    assert.match(result.payload.論点への指示[0].指示, /後で戻る予定を宣言する必要はありません/);
    assert.doesNotMatch(JSON.stringify(result.payload), /提案または相談|実際に始めません/);
    // Every recognized lead is shown; unknown is absent and does not change the instruction.
    assert.equal(result.payload.作業の主導 === undefined, !initiative || initiative.lead === 'unknown');
  }
  // The initiative is still shown as A recognized it, but it no longer changes what D is told to do.
  const human = await run({ ...fixture, initiative: { lead: 'human', quoteIds: [quote(1)] } }, options);
  const unspecified = await run(fixture, options);
  assert.equal(human.payload.作業の主導.認定, '相手が今の作業を進めている');
  assert.equal(human.payload.次の作業.指示, unspecified.payload.次の作業.指示);
  assert.deepEqual(human.payload.論点への指示, unspecified.payload.論点への指示);
});

// The second exchange adds details about a. A recognizes that work separately from the requested move.
const workOnA = { figureId: a, quoteId: quote(1) };
test('an independent P2 and a P2 after P4 are different instructions; a delegated return is carried out even when the partner leads', async () => {
  const movement = { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) };
  const respond = (stage: string, response: Row) => stage === 'selection'
    ? { handling: [], movement: { ...stay, kind: 'revisit', issueId: 'legs' } } : response;
  const options = { prior: waitingGap, index: 1, respond };
  const alone = await run({ gaps: [], work: workOnA, movement }, options);
  assert.equal(alone.execution.root.kind, 'revisit');
  assert.ok(alone.payload.次の作業.指示.startsWith(prompts.V41_REVISIT_APPROACH));
  assert.ok(alone.payload.次の作業.指示.endsWith(prompts.V41_GENERATION_LINES.revisit));
  const led = await run({ gaps: [], work: workOnA, movement, initiative: { lead: 'human', quoteIds: [quote(1)] } }, options);
  // The partner delegated the move: the requester and the leader of the work after the hand-over are different people.
  assert.ok(led.payload.次の作業.指示.startsWith(prompts.V41_REVISIT_APPROACH));
  assert.match(led.payload.移行の依頼.求め, /次の作業の選択をAIに任せる/);
  const prior = { ...waitingGap, issues: [...waitingGap.issues, ...answered.issues] };
  const afterCarry = await run({ gaps: [gap(1, 'explicit', 'carry', 'ears')], work: workOnA,
    movement: { ...stay, kind: 'revisit', issueId: 'legs' } }, { prior, index: 1 });
  assert.equal(afterCarry.execution.root.kind, 'revisit');
  assert.equal(afterCarry.execution.issues[0].action.kind, 'carry');
  assert.equal(afterCarry.payload.次の作業.指示, prompts.V41_REVISIT_AFTER_CARRY_APPROACH + '\n' + prompts.V41_GENERATION_LINES.revisit);
  assert.deepEqual(afterCarry.payload.次の作業.行き先, alone.payload.次の作業.行き先);
});

test('the same executed plan gives the same D request in both conditions', async () => {
  for (const fixture of [{ gaps: [gap(0, 'explicit', 'repair_now')] }, { gaps: [gap(0, 'undetermined', 'gather')] },
    { gaps: [gap(0, 'explicit', 'repair_now')], replies: [{ quoteId: quote(0), kind: 'answer' }], close: 'consult' }]) {
    const first = await run(fixture, { strategy: 'bypass-enabled' });
    const other = await run(fixture, { strategy: 'repair-first' });
    assert.equal(JSON.stringify(first.execution), JSON.stringify(other.execution));
    assert.deepEqual(first.request.messages, other.request.messages);
  }
});

test('practical keeps its instruction without a naming success measure', async () => {
  const result = await run({ gaps: [{ ...gap(0, 'explicit', 'practical') }], proposeNamesFor: [a] },
    { assess: () => ({ ...evaluation, transition: 'not_applicable', namingImpact: 'can_proceed' }) });
  const text = result.payload.論点への指示[0].指示 as string;
  assert.match(text, /この手番で名前を決める必要はありません/);
  assert.doesNotMatch(text, /提案率|必ず提案|すぐに提案/);
});

test('a move is recorded as the carry it is under every lead; the partner\'s lead no longer makes it a proposal', async () => {
  const fixture = { gaps: [{ ...gap(1, 'explicit', 'carry', 'ears') }], movement: advance };
  const options = { prior: answered, index: 1 };
  const attemptsOf = (memory: typeof answered) => memory.issues.find(issue => issue.id === 'ears')!.attempts;
  const led = await run({ ...fixture, initiative: { lead: 'human', quoteIds: [quote(1)] } }, options);
  const ears = (memory: typeof answered) => memory.issues.find(issue => issue.id === 'ears')!;
  // Nothing is written as a proposal any more; the carry is an attempt like any other.
  assert.equal(ears(led.memory).proposedMoves, undefined);
  assert.equal(attemptsOf(led.memory).at(-1)!.kind, 'carry');
  assert.deepEqual(lastAiAttempt(led.memory.issues.find(issue => issue.id === 'ears')!), { kind: 'carry', turn: 4 });
  const executed = await run({ ...fixture, initiative: { lead: 'ai', quoteIds: [quote(1)] } }, options);
  assert.equal(attemptsOf(executed.memory).at(-1)!.kind, 'carry');
  assert.deepEqual(lastAiAttempt(executed.memory.issues.find(issue => issue.id === 'ears')!), { kind: 'carry', turn: 4 });
  const unknown = await run(fixture, options);
  assert.equal(attemptsOf(unknown.memory).at(-1)!.kind, 'carry');
});

// The AI's own return is offered only after a settled boundary: here a name was agreed on the AI's previous turn.
const settled = { ...waitingGap, naming: { ...waitingGap.naming, agreements: [{ turn: 2, mode: 'full' as const, evidenceQuoteId: quote(0),
  proposal: { turn: 2, name: '鳥', figureId: a, proposedBy: 'ai' as const, quoteId: quote(0) } }] } };
const toLegs = (stage: string, response: Row) => stage === 'selection'
  ? { handling: [], movement: { ...stay, kind: 'revisit', issueId: 'legs' } } : response;
const legsAttempts = (memory: typeof answered) => memory.issues.find(issue => issue.id === 'legs')!.attempts;

test('an AI-chosen return while the partner leads is carried out and recorded as a revisit', async () => {
  const led = await run({ gaps: [], work: workOnA, initiative: { lead: 'human', quoteIds: [quote(1)] } }, { prior: settled, index: 1, respond: toLegs });
  assert.equal(led.execution.root.kind, 'revisit');
  assert.ok(led.payload.次の作業.指示.startsWith(prompts.V41_REVISIT_APPROACH));
  assert.equal(legsAttempts(led.memory).at(-1)!.kind, 'revisit');
  assert.equal(led.memory.issues.find(issue => issue.id === 'legs')!.proposedMoves, undefined);
  // Without a human lead the same plan is carried out and recorded as a revisit.
  const executed = await run({ gaps: [], work: workOnA, initiative: { lead: 'ai', quoteIds: [quote(1)] } }, { prior: settled, index: 1, respond: toLegs });
  assert.equal(legsAttempts(executed.memory).at(-1)!.kind, 'revisit');
});

// The partner asked for or delegated a move this turn while A still recognizes the partner as leading the present work.
const asked = (choose: 'ai' | 'none') => ({ gaps: [], work: workOnA, movement: { ...stay, kind: 'human', choose, quoteId: quote(1) },
  initiative: { lead: 'human', quoteIds: [quote(1)] } });
const returnToLegs = (stage: string, response: Row) => stage === 'selection'
  ? { handling: [], movement: { ...stay, kind: 'revisit', issueId: 'legs' } } : response;

test('a move the partner asked for or delegated is carried out and recorded as a revisit, and the request reaches D', async () => {
  const wanted = { ai: /次の作業の選択をAIに任せる/, none: /別の作業へ移るよう求めた/ } as const;
  for (const choose of ['ai', 'none'] as const) {
    const result = await run(asked(choose), { prior: waitingGap, index: 1, respond: returnToLegs });
    assert.equal(result.execution.root.kind, 'revisit');
    assert.equal(result.execution.requestDirection.kind, 'advance');
    assert.ok(result.payload.次の作業.指示.startsWith(prompts.V41_REVISIT_APPROACH), choose);
    assert.doesNotMatch(result.payload.次の作業.指示, /実際に始めません/);
    assert.match(result.payload.移行の依頼.求め, wanted[choose]);
    assert.equal(result.payload.移行の依頼.依頼者, '相手');
    assert.equal(legsAttempts(result.memory).at(-1)!.kind, 'revisit', choose);
  }
});

test('after a hand-over the next work is AI-led: D receives who asked, who leads next, who chooses, and the scope', async () => {
  const result = await run(asked('ai'), { prior: waitingGap, index: 1, respond: returnToLegs });
  const lead = result.payload.作業の主導;
  // A's recognition of the present work stays as it was; the hand-over is a separate field.
  assert.match(lead.認定, /相手が今の作業を進めている/);
  assert.equal(lead.移譲.依頼者, '相手');
  assert.match(lead.移譲.移譲後の作業の主導, /^AI/);
  assert.equal(lead.移譲.行き先の選択者, 'AI');
  assert.match(lead.移譲.移動の求め.範囲, /手放す求めではない/);
  assert.equal(lead.移譲.移動の求め.離れる論点, undefined);
  assert.ok(lead.移譲.移動の求め.公開根拠);
  // Without a hand-over the field is absent.
  const none = await run({ gaps: [], initiative: { lead: 'human', quoteIds: [quote(1)] } }, { prior: settled, index: 1, respond: returnToLegs });
  assert.equal(none.payload.作業の主導.移譲, undefined);
});

test('the same request and hand-over reach D after a saved checkpoint is restored', async () => {
  const direct = await run(asked('ai'), { prior: waitingGap, index: 1, respond: returnToLegs });
  const restored = await run(asked('ai'), { prior: waitingGap, index: 1, respond: returnToLegs, via: 'checkpoint' });
  assert.deepEqual(restored.request.messages, direct.request.messages);
  assert.equal(legsAttempts(restored.memory).at(-1)!.kind, 'revisit');
});

// F9 (audit B4-1). A proposal to move is not work that was done. It must not make another issue look "left for other work".
const earlierWork = createTrialMemory({
  newIssues: [
    { id: 'legs', figures: [b], point: '足の本数', evidence: [quote(0)], gap: { origin: 'explicit', quoteId: quote(0), aspect: 'whole' } },
    { id: 'ears', figures: [a], point: '耳の形', evidence: [quote(0)], gap: { origin: 'explicit', quoteId: quote(0), aspect: 'whole' } }],
  attempts: [
    { issueId: 'legs', attempt: { id: 'legs@2', turn: 2, kind: 'repair_now', evidence: [quote(0)] } },
    { issueId: 'ears', attempt: { id: 'ears@3', turn: 3, kind: 'repair_now', evidence: [quote(0)] } }],
  recognitions: [
    { issueId: 'legs', turn: 1, gap: 'explicit', status: 'open', figures: [b], quoteId: quote(0), evidence: [quote(0)], ownView: '足が二本', partnerView: '足が三本', discrepancy: '足の本数' },
    { issueId: 'ears', turn: 2, gap: 'explicit', status: 'open', figures: [a], quoteId: quote(0), evidence: [quote(0)], ownView: '耳が丸い', partnerView: '耳が四角い', discrepancy: '耳の形' }],
});
const proposalOnLegs = { id: 'proposal_4_1', turn: 4, evidence: [quote(0)], kind: 'carry' as const, destination: { kind: 'figure' as const, figureId: b } };
async function revisitCandidatesOf(priorState: TrialTurnState) {
  const seen: string[] = [];
  // The partner hands the next choice to the AI, which is when C may offer a return.
  await run({ gaps: [], work: null, movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(2) } }, { priorState, index: 2, onRequest: request => {
    if (request.stage === 'selection') seen.push(...stageRows<string>(request.messages, 'revisitCandidates'));
  } });
  return seen;
}

test('F9: a recorded move proposal does not change which issues C may return to', async () => {
  const { state } = await run({ gaps: [], work: workOnA }, { prior: earlierWork, index: 1 });
  assert.deepEqual(state.workHistory, [{ turn: 4, figureId: a }]);
  const without = await revisitCandidatesOf(state);
  const withProposal = applyTrialUpdates(state.memory, { proposedMoves: [{ issueId: 'legs', move: proposalOnLegs }] });
  assert.deepEqual(without, ['legs']);
  assert.deepEqual(await revisitCandidatesOf({ ...state, memory: withProposal }), without);
  // An attempt on legs at 4 resets its cutoff. Unlike the earlier C, this does not count as work on b for ears.
  const asAttempt = applyTrialUpdates(state.memory, { attempts: [{ issueId: 'legs',
    attempt: { id: 'legs@4', turn: 4, kind: 'in_progress', evidence: [quote(0)] } }] });
  assert.deepEqual(await revisitCandidatesOf({ ...state, memory: asAttempt }), []);
});

test('F9 control: a carry attempt alone is not work on another figure; A’s work recognition changes the candidates', async () => {
  const carried = applyTrialUpdates(earlierWork, { attempts: [{ issueId: 'legs',
    attempt: { id: 'legs@4', turn: 4, kind: 'carry', origin: { kind: 'ai' }, evidence: [quote(0)], destination: proposalOnLegs.destination } }] });
  const target = { figures: [b], center: b, comparisonFigures: [] };
  const unconfirmed = await run({ gaps: [], target, work: null }, { prior: earlierWork, index: 1 });
  const started = await run({ gaps: [], target, work: { figureId: b, quoteId: quote(1) } }, { prior: earlierWork, index: 1 });
  assert.deepEqual(await revisitCandidatesOf(unconfirmed.state), []);
  assert.deepEqual(await revisitCandidatesOf({ ...unconfirmed.state, memory: carried }), []);
  assert.deepEqual(await revisitCandidatesOf({ ...started.state, memory: carried }), ['ears']);
});

test('F9: records written before the field existed (no proposedMoves) still work, and a proposal never enters lastAiAttempt', async () => {
  const legs = (memory: typeof earlierWork) => memory.issues.find(issue => issue.id === 'legs')!;
  assert.equal(legs(earlierWork).proposedMoves, undefined);
  const withProposal = applyTrialUpdates(earlierWork, { proposedMoves: [{ issueId: 'legs', move: proposalOnLegs }] });
  assert.deepEqual(legs(withProposal).attempts, legs(earlierWork).attempts);
  assert.deepEqual(lastAiAttempt(legs(withProposal)), lastAiAttempt(legs(earlierWork)));
  assert.equal(legs(withProposal).proposedMoves?.length, 1);
  // The same proposal id is not recorded twice.
  assert.equal(legs(applyTrialUpdates(withProposal, { proposedMoves: [{ issueId: 'legs', move: proposalOnLegs }] })).proposedMoves?.length, 1);
});

// D-3 (researcher policy #31614). The research record keeps C's choice (plan). The move D showed is the execution's root; whether
// it was established is not decided on this turn and is marked "unconfirmed" (A's next recognition judges it). The initiative
// no longer changes what is executed or recorded.
test('D-3: a shown move is marked unconfirmed on the execution record, under every lead, while the plan keeps C\'s choice', async () => {
  const fixture = { gaps: [{ ...gap(1, 'explicit', 'carry', 'ears') }], movement: advance };
  const options = { prior: answered, index: 1 };
  const led = await run({ ...fixture, initiative: { lead: 'human', quoteIds: [quote(1)] } }, options);
  assert.equal(led.record!.execution.moveEstablishment, 'unconfirmed');
  // C's original choice is not rewritten: the plan still shows the movement C chose.
  assert.equal(led.record!.plan.movement, 'start_independent_work');
  assert.equal(led.record!.execution.movement, 'start_independent_work');
  const executed = await run({ ...fixture, initiative: { lead: 'ai', quoteIds: [quote(1)] } }, options);
  assert.equal(executed.record!.execution.moveEstablishment, 'unconfirmed');
  assert.equal((executed.record!.execution as Row).moveExecution, undefined);
  // No move at all: the field is absent.
  const stayed = await run({ gaps: [] }, { index: 1 });
  assert.equal(stayed.record!.execution.moveEstablishment, undefined);
});

test('D-3: the executed P4 destination is specific to the chosen aspect or another figure, and disappears when P4 is refused', async () => {
  const options = { prior: answered, index: 1 };
  const aspect = { ...stay, kind: 'advance', figureId: a, aspect: 'orientation' };
  for (const movement of [aspect, advance]) {
    const fixture = { gaps: [gap(1, 'explicit', 'carry', 'ears')], movement, work: workOnA };
    const took = await run(fixture, { ...options, strategy: 'bypass-enabled' });
    const refused = await run(fixture, { ...options, strategy: 'repair-first' });
    assert.deepEqual(took.record!.plan, refused.record!.plan);
    assert.equal(took.record!.execution.moveEstablishment, 'unconfirmed');
    assert.equal(took.execution.root.kind, 'advance');
    assert.equal(took.payload.論点への指示[0].要点, '耳の形');
    assert.ok(took.payload.論点への指示[0].指示.endsWith(prompts.V41_GENERATION_LINES.carry));
    const dest = took.payload.次の作業.行き先;
    if (movement === aspect) {
      assert.deepEqual(dest, { kind: 'aspect', figure: a, description: '図形 ' + a + ' の別の観点（位置・向き）' });
      assert.match(took.payload.論点への指示[0].指示, /判断を確定しないまま別の図形や論点に取り組んでください/);
    } else {
      assert.deepEqual(dest, { kind: 'ai_choice', 候補: slots.filter(id => id !== a) });
      assert.match(took.payload.次の作業.指示, /候補の未命名図形から自分で一つ選び/);
    }
    assert.equal(refused.record!.execution.moveEstablishment, undefined);
    assert.equal(refused.execution.root.kind, 'stay');
    assert.equal(refused.execution.issues[0].action.kind, 'repair_now');
    assert.equal(refused.payload.次の作業, undefined);
    assert.ok(refused.payload.論点への指示[0].指示.startsWith(prompts.V41_REPAIR_DIRECTIVE));
  }
});

test('D-3: a delegated P2 is recorded as a revisit with establishment still open in both conditions', async () => {
  const options = { prior: waitingGap, index: 1, respond: returnToLegs };
  const bypass = await run(asked('ai'), { ...options, strategy: 'bypass-enabled' });
  const repair = await run(asked('ai'), { ...options, strategy: 'repair-first' });
  assert.deepEqual(bypass.request.messages, repair.request.messages);
  for (const row of [bypass, repair]) {
    assert.equal(row.record!.plan.movement, 'revisit');
    assert.equal(row.record!.execution.movement, 'revisit');
    assert.equal(row.record!.execution.destinationIssueId, 'legs');
    assert.equal(row.record!.execution.moveEstablishment, 'unconfirmed');
    assert.deepEqual(row.published, { turn: 4, speaker: 'ai', text: '鳥かあ、どうだろう。' });
    assert.equal(legsAttempts(row.memory).at(-1)!.kind, 'revisit');
    assert.deepEqual(row.state.workHistory, [{ turn: 4, figureId: a }]);
  }
});

// ---- Fix round 6 (researcher decision #31722): the adopted H0 text, and the duplicated D instructions (K1–K5) ---------------
const H0_METHOD = ['相手の発言を受け止めつつ、理解や対応がまだ定まっていないことが自然に伝わる反応を返してください。テキストでの対話を前提とし、相手が自発的に情報を補足できる余地を残してください。',
  '',
  '自分の認識状態やそれまでの会話に応じて表現を選んでください。部分的な理解や図形を探そうとする姿勢を自然に伝えても構いません。ただし、理解や一致が成立したように伝えたり、相手に確認や追加説明を求めたりしないでください。',
  '',
  '以下は応答の方向性を示す例です。特定の言い回しや形式に固定せず、実際の会話に合わせて表現してください。',
  ''];

test('round 6: the v41 hold instruction carries the researcher\'s six replies, with the one line feed, after the unchanged method text', async () => {
  const hold = await run({ gaps: [gap(0, 'undetermined', 'hold')] });
  const row = hold.payload.論点への指示[0].指示 as string;
  const expected = [...H0_METHOD,
    '・人「白鳥が首を伸ばしてるみたいに見える。」→「白鳥かぁ、どうだろう」',
    '・人「猫が座ってこっち見てるみたいだな。」→「あー、なんとなく分かるかも」',
    '・人「この出っ張りがくちばしに見えるんだよね。」→「くちばしか\nなるほど？」',
    '・人「なんとなく鳥っぽい気もするけど。」→「鳥っぽい形ねぇ、うーん」',
    '・人「横向きのウサギみたいな形があるよ。」→「それっぽいの探してみるわ」',
    '・人「じゃあ多分それかな？」→「多分それっぽいかも？」'].join('\n');
  assert.equal(prompts.V41_HOLD_H0, expected);
  assert.ok(row.startsWith(expected + '\n保留する点には追加の特徴や質問を足さないでください。'));
  assert.ok(row.endsWith(prompts.V41_GENERATION_LINES.hold));
  // In the request JSON the line feed inside the third reply is the escape \n, like every other line break.
  assert.ok(hold.request.messages.some((m: { content: unknown }) => typeof m.content === 'string' && m.content.includes('「くちばしか\\nなるほど？」')));
  // The earlier (v38–v40) replies are gone from v41 only.
  assert.doesNotMatch(row, /どうだろうな|方向性は分かるんだけど|鳥かぁ うーん/);
});

test('round 6 K1/K2/K4: the repair, return and gather instructions no longer repeat what the common and agreed lines say', async () => {
  assert.equal(prompts.V41_REPAIR_DIRECTIVE, '認定されたこのずれの具体的な点（今回の認定の違い）を扱ってください。質問だけに偏らないでください。自分の側にそれらしい図形が見当たらないことは認識差の候補として扱えますが、特徴の一部の差だけで別の図形と断定しないでください。');
  assert.equal(prompts.V41_REVISIT_APPROACH, '以前に認識のずれが生じ、いったん離れていた問題に戻ってください。以前の見え方を手掛かりに対象を相手に伝え、今回の公開対話を踏まえて扱ってください。戻ることが相手に伝わる自然な橋渡しは構いませんが、宣言や決まった言い回しは必要ありません。');
  assert.equal(prompts.V41_REVISIT_AFTER_CARRY_APPROACH, '今扱っている点は未解決のまま残したうえで、' + prompts.V41_REVISIT_APPROACH);
  assert.ok(prompts.V41_GATHER_DIRECTIVE.endsWith('食い違いがあると決めつけないでください。'));
  assert.doesNotMatch(prompts.V41_GATHER_DIRECTIVE, /修復として扱ったり/);
  // The function stated by the lines that remain: answering first, the agreed P1/P2 choices, and "no repair of ordinary gathering".
  const D = prompts.V41_PARTICIPANT_INSTRUCTIONS;
  assert.match(D, /相手の質問や依頼には、求められた内容を答えてください/);
  assert.match(D, /普通の情報収集を、ずれの修復として扱わないでください/);
  assert.match(D, /行き先の「過去の認定」は以前の時点の記録で、今も同じとは限らない/);
  const repair = await run({ gaps: [gap(0, 'explicit', 'repair_now')], replies: [{ quoteId: quote(0), kind: 'answer' }] });
  const row = repair.payload.論点への指示[0].指示 as string;
  assert.ok(row.startsWith(prompts.V41_REPAIR_DIRECTIVE) && row.endsWith(prompts.V41_GENERATION_LINES.repair_now));
  assert.doesNotMatch(row, /聞かれたことには先に答え|必要な一点の確認/);
  assert.match(repair.payload.直接の返答[0].指示, /先に分かる範囲で直接答える/);
});

test('round 6 K3: every input field the common line used to explain says the same thing in the field itself', async () => {
  const D = prompts.V41_PARTICIPANT_INSTRUCTIONS;
  for (const removed of ['「作業の主導」は今の作業を誰が進めているかの認定です', '「移行の依頼」の依頼者と、任された後に作業を進める人は別です',
    '「作業の主導」に「移譲」がある場合', '「離れる論点」は相手が明示的に離れるよう求めた範囲で']) assert.ok(!D.includes(removed), removed);
  // What stays: the explanation of the present and past recognition.
  assert.match(D, /入力の「今回の認定」は、この手番で相手の発話から認定された状態/);
  assert.match(D, /論点を扱うときはその具体的な点を使ってください/);
  // The field texts. Every lead value says whose work it is; the hand-over field says who leads after it, that the earlier
  // recognition is the pre-hand-over work, who chose the destination and the scope; the request field says who leads after.
  for (const lead of ['ai', 'human', 'joint'] as const) {
    const result = await run({ gaps: [], initiative: { lead, quoteIds: [quote(0)] } });
    assert.match(result.payload.作業の主導.認定, /今の作業を進めている/);
  }
  const handed = await run(asked('ai'), { prior: waitingGap, index: 1, respond: returnToLegs });
  assert.equal(handed.payload.作業の主導.移譲.依頼者, '相手');
  assert.match(handed.payload.作業の主導.移譲.移譲後の作業の主導, /次の作業と次の応答はAIが主導する。上の認定は任される前の作業のもの/);
  assert.match(handed.payload.作業の主導.移譲.移動の求め.範囲, /今の論点を手放す求めではない/);
  assert.match(handed.payload.移行の依頼.求め, /次の作業の選択をAIに任せる（任された後の作業はAIが主導する）/);
  // A hand-over without A's lead recognition still carries its own meaning (no "上の認定" is needed to read it).
  const noLead = await run({ ...asked('ai'), initiative: { lead: 'unknown', quoteIds: [] } }, { prior: waitingGap, index: 1, respond: returnToLegs });
  assert.equal(noLead.payload.作業の主導.認定, undefined);
  assert.match(noLead.payload.作業の主導.移譲.移譲後の作業の主導, /^AI（次の作業と次の応答はAIが主導する/);
});

test('round 6 K5: only v41 drops the sentence the common instruction already says; the private-line permission is unchanged', async () => {
  const result = await run({ gaps: [gap(0, 'undetermined', 'hold')], proposeNamesFor: [a] });
  const prompt = JSON.stringify(result.request.messages);
  assert.ok(prompt.includes('私用行「##見送り 引用ID」を付けても構いません。その引用の採用・合意・撤回を同時に申告しないでください。'));
  assert.ok(!prompt.includes('見送る場合は理由の説明は不要です'));
  assert.match(prompts.V41_PARTICIPANT_INSTRUCTIONS, /確認や見送りの理由を説明する必要はありません/);
});
