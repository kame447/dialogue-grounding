import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { applyTrialUpdates, createTrialMemory, lastAiAttempt } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns, v38DecisionTrace } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { resolveV39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import * as prompts from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { stagedDecision, evaluation } from './support/v41-staged-decision.ts';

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
  existingIssueId, quoteId: quote(index), figures: [a], correctReferent: false, aspect: 'whole', gap: kind,
  ownView: '角が二つ', partnerView: '鳥に見える', discrepancy: '見立てをまだ判断できない', evidence: [quote(index)],
  action, origin: 'ai', originQuoteId: null });
const base = { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [],
  replies: [], naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [gap()], movement: stay, close: 'continue' };
const waiting = createTrialMemory({ newIssues: [{ id: 'legs', figures: [b], point: '足の本数', evidence: [quote(0)] }] });
const waitingGap = applyTrialUpdates(waiting, { recognitions: [{ issueId: 'legs', turn: 1, gap: 'explicit', status: 'open',
  figures: [b], quoteId: quote(0), evidence: [quote(0)], ownView: '足が二本', partnerView: '足が三本', discrepancy: '足の本数' }] });
// P4 needs an earlier AI response on the issue.
const answered = createTrialMemory({ newIssues: [{ id: 'ears', figures: [a], point: '耳の形', evidence: [quote(0)],
  gap: { origin: 'explicit', quoteId: quote(0), aspect: 'whole' } }],
  attempts: [{ issueId: 'ears', attempt: { id: 'ears@2', turn: 2, kind: 'repair_now', evidence: [quote(0)] } }] });

function material(request: Pick<VisualDecisionRequest, 'messages'>) {
  return JSON.parse(request.messages.find(m => typeof m.content === 'string' && m.content.startsWith('{'))!.content as string);
}
async function run(fixture: Row = {}, options: { index?: number; prior?: typeof waiting; strategy?: 'bypass-enabled' | 'repair-first';
  respond?: (stage: VisualDecisionRequest['stage'], response: Row) => Row; assess?: Parameters<typeof stagedDecision>[2];
  /** Go through a saved checkpoint (JSON round trip) before generating. */
  via?: 'checkpoint'; onRequest?: (request: VisualDecisionRequest) => void } = {}) {
  const sent: Pick<VisualDecisionRequest, 'messages'>[] = [];
  const runtime = createTrialTurns(trial, {
    participantV41: true,
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) {
      options.onRequest?.(request);
      const response = stagedDecision(request, { ...base, ...fixture }, options.assess);
      return JSON.stringify(options.respond ? options.respond(request.stage, response) : response);
    },
    async generate({ messages }) { sent.push({ messages }); return '鳥かあ、どうだろう。'; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const input = { task: '共同命名', publicTurns: history(options.index ?? 0), prior: options.prior };
  const strategy = options.strategy ?? 'bypass-enabled';
  if (options.via) {
    const prepared = await runtime.prepareTurn(input);
    const saved = JSON.parse(JSON.stringify(runtime.stages.checkpointTurn(prepared)));
    const staged = runtime.stages.restoreTurn(saved, input.task, input.publicTurns);
    const generated = await runtime.stages.generateStagedTurn(staged, staged.visualDecision!.selected, strategy);
    return { execution: generated.projection.execution, request: sent[0], payload: material(sent[0]), memory: generated.state.memory };
  }
  const result = await runtime.runTurn(input, strategy);
  assert.equal(result.status, 'published');
  return { execution: result.projection.execution, request: result.generationRequest, payload: material(result.generationRequest),
    memory: result.state.memory,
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
  assert.equal(holdRow.match(/・人「/gu)?.length, 5);
  assert.match(holdRow, /保留する点には追加の特徴や質問を足さないでください/);
  assert.ok(holdRow.endsWith(prompts.V41_GENERATION_LINES.hold));
});

test('P4 is executed unless the partner leads the work; a human-led P4 is a proposal and unknown initiative is not read as AI-led', async () => {
  const fixture = { gaps: [{ ...gap(1, 'explicit', 'carry', 'ears') }], movement: advance };
  const options = { prior: answered, index: 1 };
  for (const initiative of [undefined, { lead: 'unknown', quoteIds: [] }, { lead: 'ai', quoteIds: [quote(1)] }, { lead: 'joint', quoteIds: [quote(1)] }]) {
    const result = await run({ ...fixture, ...(initiative && { initiative }) }, options);
    assert.equal(result.execution.issues[0].action.kind, 'carry');
    assert.match(result.payload.論点への指示[0].指示, /後で戻る予定を宣言する必要はありません/);
    assert.doesNotMatch(JSON.stringify(result.payload), /提案または相談|実際に始めません/);
    // Only a recognized AI or joint lead is shown; unknown is absent and does not change the instruction.
    assert.equal(result.payload.作業の主導 === undefined, !initiative || initiative.lead === 'unknown');
  }
  const proposal = await run({ ...fixture, initiative: { lead: 'human', quoteIds: [quote(1)] } }, options);
  assert.equal(proposal.execution.issues[0].action.kind, 'carry');
  assert.ok(proposal.payload.論点への指示[0].指示.startsWith(prompts.V41_CARRY_PROPOSAL));
  assert.ok(proposal.payload.論点への指示[0].指示.endsWith(prompts.V41_GENERATION_LINES.carry));
  assert.equal(proposal.payload.次の作業.指示, prompts.V41_MOVE_PROPOSAL_APPROACH);
  assert.equal(proposal.payload.作業の主導.認定, '相手が今の作業を進めている');
});

test('an independent P2 and a P2 after P4 are different instructions; a delegated return is carried out even when the partner leads', async () => {
  const movement = { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) };
  const respond = (stage: string, response: Row) => stage === 'selection'
    ? { handling: [], movement: { ...stay, kind: 'revisit', issueId: 'legs' } } : response;
  const options = { prior: waitingGap, index: 1, respond };
  const alone = await run({ gaps: [], movement }, options);
  assert.equal(alone.execution.root.kind, 'revisit');
  assert.ok(alone.payload.次の作業.指示.startsWith(prompts.V41_REVISIT_APPROACH));
  assert.ok(alone.payload.次の作業.指示.endsWith(prompts.V41_GENERATION_LINES.revisit));
  const led = await run({ gaps: [], movement, initiative: { lead: 'human', quoteIds: [quote(1)] } }, options);
  // The partner delegated the move: the requester and the leader of the work after the hand-over are different people.
  assert.ok(led.payload.次の作業.指示.startsWith(prompts.V41_REVISIT_APPROACH));
  assert.match(led.payload.移行の依頼.求め, /次の作業の選択をAIに任せる/);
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

test('a human-led move is recorded as a proposal, not as a carry that took place; an AI-led one is a carry', async () => {
  const fixture = { gaps: [{ ...gap(1, 'explicit', 'carry', 'ears') }], movement: advance };
  const options = { prior: answered, index: 1 };
  const attemptsOf = (memory: typeof answered) => memory.issues.find(issue => issue.id === 'ears')!.attempts;
  const led = await run({ ...fixture, initiative: { lead: 'human', quoteIds: [quote(1)] } }, options);
  const ears = (memory: typeof answered) => memory.issues.find(issue => issue.id === 'ears')!;
  // The proposal is kept outside the attempts (the work C counts as done): no attempt is added for this turn.
  assert.equal(ears(led.memory).proposedMoves?.at(-1)?.kind, 'carry');
  assert.equal(ears(led.memory).proposedMoves?.at(-1)?.turn, 4);
  assert.deepEqual(attemptsOf(led.memory), attemptsOf(answered));
  assert.equal(attemptsOf(led.memory).some(attempt => attempt.kind === 'carry'), false);
  // The proposal is neutral: the issue's last AI action is still the earlier repair, so no carry was counted.
  assert.deepEqual(lastAiAttempt(led.memory.issues.find(issue => issue.id === 'ears')!), { kind: 'repair_now', turn: 2 });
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

test('an AI-chosen return while the partner leads is a proposal and records no revisit', async () => {
  const led = await run({ gaps: [], initiative: { lead: 'human', quoteIds: [quote(1)] } }, { prior: settled, index: 1, respond: toLegs });
  assert.equal(led.execution.root.kind, 'revisit');
  assert.equal(led.payload.次の作業.指示, prompts.V41_MOVE_PROPOSAL_APPROACH);
  assert.equal(legsAttempts(led.memory).some(attempt => attempt.kind === 'revisit'), false);
  assert.equal(led.memory.issues.find(issue => issue.id === 'legs')!.proposedMoves?.at(-1)?.kind, 'revisit');
  assert.deepEqual(legsAttempts(led.memory), legsAttempts(settled));
  // Without a human lead the same plan is carried out and recorded as a revisit.
  const executed = await run({ gaps: [], initiative: { lead: 'ai', quoteIds: [quote(1)] } }, { prior: settled, index: 1, respond: toLegs });
  assert.equal(legsAttempts(executed.memory).at(-1)!.kind, 'revisit');
});

// The partner asked for or delegated a move this turn while A still recognizes the partner as leading the present work.
const asked = (choose: 'ai' | 'none') => ({ gaps: [], movement: { ...stay, kind: 'human', choose, quoteId: quote(1) },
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
async function revisitCandidatesOf(prior: typeof earlierWork) {
  const seen: string[][] = [];
  // The partner hands the next choice to the AI, which is when C may offer a return.
  await run({ gaps: [], movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(2) } }, { prior, index: 2, onRequest: request => {
    for (const m of request.messages) {
      if (typeof m.content !== 'string' || !m.content.startsWith('{')) continue;
      const part = JSON.parse(m.content);
      if (request.stage === 'selection' && part.revisitCandidates) seen.push(part.revisitCandidates);
    }
  } });
  return JSON.stringify(seen);
}

test('F9: a recorded move proposal does not change which issues C may return to', async () => {
  const without = await revisitCandidatesOf(earlierWork);
  const withProposal = await revisitCandidatesOf(applyTrialUpdates(earlierWork, { proposedMoves: [{ issueId: 'legs', move: proposalOnLegs }] }));
  assert.match(without, /legs/);
  assert.doesNotMatch(without, /ears/);
  assert.equal(withProposal, without, 'the candidates are the same with and without the proposal');
  // The audit's counterexample: stored as an attempt, the same proposal makes C offer ears instead of legs.
  const asAttempt = applyTrialUpdates(earlierWork, { attempts: [{ issueId: 'legs',
    attempt: { id: 'legs@4', turn: 4, kind: 'in_progress', evidence: [quote(0)] } }] });
  const swapped = await revisitCandidatesOf(asAttempt);
  assert.match(swapped, /ears/);
  assert.notEqual(swapped, without);
});

test('F9 control: the same turn recorded as a carry that took place does change the candidates', async () => {
  const carried = applyTrialUpdates(earlierWork, { attempts: [{ issueId: 'legs',
    attempt: { id: 'legs@4', turn: 4, kind: 'carry', origin: { kind: 'ai' }, evidence: [quote(0)], destination: proposalOnLegs.destination } }] });
  assert.notEqual(await revisitCandidatesOf(carried), await revisitCandidatesOf(earlierWork));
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

// F11 (audit B7-2). The research record keeps C's choice (plan) and says on the execution whether D was told to move or only to
// propose or consult about moving.
test('F11: a proposal-only turn is marked on the execution record while the plan keeps C\'s choice', async () => {
  const fixture = { gaps: [{ ...gap(1, 'explicit', 'carry', 'ears') }], movement: advance };
  const options = { prior: answered, index: 1 };
  const led = await run({ ...fixture, initiative: { lead: 'human', quoteIds: [quote(1)] } }, options);
  assert.equal(led.record!.execution.moveExecution, 'proposed_not_executed');
  // C's original choice is not rewritten: the plan still shows the movement C chose.
  assert.equal(led.record!.plan.movement, 'start_independent_work');
  assert.equal(led.record!.execution.movement, 'start_independent_work');
  const executed = await run({ ...fixture, initiative: { lead: 'ai', quoteIds: [quote(1)] } }, options);
  assert.equal(executed.record!.execution.moveExecution, 'executed');
  // No move at all: the field is absent.
  const stayed = await run({ gaps: [] }, { index: 1 });
  assert.equal(stayed.record!.execution.moveExecution, undefined);
});
