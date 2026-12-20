import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { createV41TurnRuntime, generationMessages } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import type { CandidateSnapshot, CandidateState } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { resolveV41 } from '../dialogue-model/runtime/jev-strategy-trial/v41-profile.ts';
import { V41_RECOGNITION_INSTRUCTIONS, V41_EVALUATION_INSTRUCTIONS, V41_SELECTION_INSTRUCTIONS,
  V41_PARTICIPANT_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { V41_RUNTIME_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import type { VisualDecision } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { readTrialGeneration } from '../dialogue-model/runtime/jev-strategy-trial/generation.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import { anchors, observationMemo, ownImage, slots } from './support/v26-scenarios/fixtures.ts';
import { evaluation, stagedDecision } from './support/v41-staged-decision.ts';

const own = { ownAnchors: anchors, ownImage };
const profile = profileFor(own);
const resolved = resolveV41({ profile, rotationMode: 'relative_0',
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } });
const events = [{ seq: 1, id: 'event-1', speaker: 'ai', text: 'どれから話そう？', nonReferential: true },
  { seq: 2, id: 'event-2', speaker: 'human', text: '鳥に見えるけどどうかな？' }] as const;
const quoteId = 'q_2_0_' + events[1].text.length;
const [a] = slots;
const fixture = { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [],
  replies: [], naming: [], proposeNamesFor: [], parentCoverage: [], close: 'continue',
  gaps: [{ existingIssueId: null, point: '双方は同じ見立てで図形を見ているか', quoteId, figures: [a], correctReferent: false, aspect: 'whole', gap: 'undetermined',
    ownView: '先端が二つ', partnerView: '鳥に見える', discrepancy: 'まだ判断できない', evidence: [quoteId],
    origin: 'ai', originQuoteId: null, action: 'hold' }],
  movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null } };
const stages = new Map([
  [V41_RECOGNITION_INSTRUCTIONS, 'recognition'], [V41_EVALUATION_INSTRUCTIONS, 'evaluation'],
  [V41_SELECTION_INSTRUCTIONS, 'selection'], [V41_PARTICIPANT_INSTRUCTIONS, 'generation'],
] as const);

test('v41 uses visual_decision for A/B/C, records timing and resumes after each persisted request hash', async () => {
  const checkpoints = new Map<number, CandidateSnapshot>();
  const calls: string[] = [];
  const traces: { timings: Record<string, number>; visualRuntimeVersion: string; research: { visualDecision: VisualDecision['trace'] } }[] = [];
  const make = () => createV41TurnRuntime({
    strategy: 'bypass-enabled', own, resolved, timeouts: profile.timeouts,
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail(); } },
    async onPersistInFlight(saved) {
      const count = Object.keys(saved.state.inFlightTurn?.visualCalls ?? {}).length;
      if (count && !checkpoints.has(count)) checkpoints.set(count, structuredClone(saved));
    },
    onJevTurnTrace(trace) { traces.push(trace as typeof traces[number]); },
    client: { async complete(messages, { phase }) {
      const stage = stages.get(String(messages[0].content));
      calls.push(phase + '/' + stage);
      if (!stage) throw Error('unexpected stage');
      return { text: stage === 'generation' ? '鳥かあ、どうだろう。' : JSON.stringify(stagedDecision({ stage, messages }, fixture)) };
    } },
  });
  const runtime = make();
  const input = { events, lastEventId: 'event-2', requestSeq: 1, privateState: await runtime.initializePrivateState() };
  const output = await runtime.runAiTurn(input);
  const expected = ['visual_decision/recognition', 'visual_decision/evaluation', 'visual_decision/selection', 'generation/generation'];
  assert.deepEqual(calls, expected);
  assert.deepEqual([...checkpoints.keys()], [1, 2, 3]);
  assert.equal(traces[0].visualRuntimeVersion, V41_RUNTIME_VERSION);
  for (const timing of ['visualDecision', 'visualEvaluation', 'visualSelection']) assert.ok(traces[0].timings[timing] >= 0);
  const decision = traces[0].research.visualDecision;
  assert.ok(decision.selection);
  assert.equal(decision.selection.status, 'ok');
  const id = decision.gaps[0].issueId;
  // The issue is new at this turn, so B has no earlier recognition to compare with.
  const assessed = { id, ...evaluation, transition: 'not_applicable' };
  assert.deepEqual(decision.evaluation?.evaluations, [assessed]);
  const memoHash = researchHash(observationMemo);
  for (const [count, saved] of checkpoints) {
    calls.length = 0;
    const resumed = make();
    const privateState = resumed.restorePrivateState(saved, events, memoHash);
    const replay = await resumed.runAiTurn({ ...input, requestSeq: 2, privateState });
    assert.deepEqual(calls, expected.slice(count));
    assert.equal(replay.text, output.text);
    assert.deepEqual(traces.at(-1)?.research.visualDecision, decision);
  }
  const published = [...events, { seq: 3, id: 'event-3', speaker: 'ai', text: output.text }];
  const snapshot = runtime.snapshot(output.privateState as CandidateState);
  const restored = make().restorePrivateState(snapshot, published, memoHash);
  const issue = restored.trialState!.memory.issues[0];
  assert.deepEqual(issue.evaluations, [{ ...assessed, turn: 2, attempt: null }]);
  assert.equal(issue.gap?.gapLabel, 'undetermined');
  assert.equal(issue.attempts[0].kind, 'hold');
  // A's recognition is saved at the turn it read, apart from B's evaluation and C's choice.
  assert.deepEqual(issue.latestRecognition, { turn: 2, gap: 'undetermined', status: 'open', figures: [a], quoteId,
    evidence: [quoteId], ownView: '先端が二つ', partnerView: '鳥に見える', discrepancy: 'まだ判断できない' });
  for (const change of [{ id: 'other' }, { progress: 'invalid' }, { turn: 4 }, { attempt: { kind: 'hold', turn: 3 } },
    { ownExplanationChange: 'medium' }]) {
    const corrupted = JSON.parse(JSON.stringify(snapshot));
    Object.assign(corrupted.state.trialState.memory.issues[0].evaluations[0], change);
    assert.throws(() => make().restorePrivateState(corrupted, published, memoHash));
  }
  for (const change of [{ turn: 3 }, { gap: 'none' }, { status: 'covered' }, { figures: ['absent'] }, { evidence: ['q_9_0_1'] },
    { ownView: ' ' }, { extra: true }]) {
    const corrupted = JSON.parse(JSON.stringify(snapshot));
    Object.assign(corrupted.state.trialState.memory.issues[0].latestRecognition, change);
    assert.throws(() => make().restorePrivateState(corrupted, published, memoHash), JSON.stringify(change));
  }
});

// F10 (audit B7-4). A saved move proposal is validated when the state is restored: kind and destination must exist.
test('v41 restore accepts a valid move proposal and rejects a broken kind or a destination that does not exist', async () => {
  const make = () => createV41TurnRuntime({
    strategy: 'bypass-enabled', own, resolved, timeouts: profile.timeouts,
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail(); } },
    async onPersistInFlight() {}, onJevTurnTrace() {},
    client: { async complete(messages) {
      const stage = stages.get(String(messages[0].content));
      if (!stage) throw Error('unexpected stage');
      return { text: stage === 'generation' ? '鳥かあ、どうだろう。' : JSON.stringify(stagedDecision({ stage, messages }, fixture)) };
    } },
  });
  const runtime = make();
  const output = await runtime.runAiTurn({ events, lastEventId: 'event-2', requestSeq: 1, privateState: await runtime.initializePrivateState() });
  const published = [...events, { seq: 3, id: 'event-3', speaker: 'ai', text: output.text }];
  const memoHash = researchHash(observationMemo);
  const snapshot = JSON.parse(JSON.stringify(runtime.snapshot(output.privateState as CandidateState)));
  const withMove = (move: Record<string, unknown>) => {
    const copy = JSON.parse(JSON.stringify(snapshot));
    copy.state.trialState.memory.issues[0].proposedMoves = [{ id: 'proposal_2_1', turn: 2, evidence: [quoteId], kind: 'carry',
      destination: { kind: 'figure', figureId: a }, ...move }];
    return copy;
  };
  // Records without the field, and a valid proposal, restore.
  make().restorePrivateState(snapshot, published, memoHash);
  const restored = make().restorePrivateState(withMove({}), published, memoHash);
  assert.equal(restored.trialState!.memory.issues[0].proposedMoves?.[0].kind, 'carry');
  const issueId = snapshot.state.trialState.memory.issues[0].id;
  make().restorePrivateState(withMove({ kind: 'revisit', destination: { kind: 'issue', issueId } }), published, memoHash);
  // The audit's counterexample: a nonexistent kind, and a destination issue or figure that does not exist.
  for (const bad of [{ kind: 'nonexistent' }, { destination: { kind: 'issue', issueId: 'no_such_issue' } },
    { destination: { kind: 'figure', figureId: 'absent' } }, { destination: { kind: 'ai_choice', figures: ['absent'] } },
    { kind: 'revisit', destination: { kind: 'figure', figureId: a } }, { turn: 9 }, { extra: true }]) {
    assert.throws(() => make().restorePrivateState(withMove(bad), published, memoHash), JSON.stringify(bad));
  }
});

// F12 (audit B7-3). A declared proposal that is not recorded keeps its mechanical reason in the research record.
test('v41 research record keeps why a declared name proposal was not recorded', async () => {
  const [, b] = slots;
  const permitted = { ...fixture, proposeNamesFor: [a] };
  async function proposed(reply: string, plan: Record<string, unknown> = permitted) {
    const traces: { research: Record<string, unknown> }[] = [];
    const runtime = createV41TurnRuntime({
      strategy: 'bypass-enabled', own, resolved, timeouts: profile.timeouts,
      observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail(); } },
      async onPersistInFlight() {}, onJevTurnTrace(trace) { traces.push(trace as typeof traces[number]); },
      client: { async complete(messages) {
        const stage = stages.get(String(messages[0].content));
        if (!stage) throw Error('unexpected stage');
        return { text: stage === 'generation' ? reply : JSON.stringify(stagedDecision({ stage, messages }, plan)) };
      } },
    });
    await runtime.runAiTurn({ events, lastEventId: 'event-2', requestSeq: 1, privateState: await runtime.initializePrivateState() });
    return traces.at(-1)!.research;
  }
  // A figure outside the permission, a name that is not in the public text, and both.
  assert.deepEqual((await proposed(`「鳥」にしよう。\n##提案 ${b} 鳥`)).namingProposalRejection,
    { proposalStatus: 'named', reasons: ['figure_not_permitted'] });
  assert.deepEqual((await proposed(`どうだろう。\n##提案 ${a} 鳥`)).namingProposalRejection,
    { proposalStatus: 'named', reasons: ['name_not_in_public_text'] });
  assert.deepEqual((await proposed(`どうだろう。\n##提案 ${b} 鳥`)).namingProposalRejection,
    { proposalStatus: 'named', reasons: ['figure_not_permitted', 'name_not_in_public_text'] });
  // Control: a correct declaration is recorded and leaves no rejection.
  assert.equal((await proposed(`「鳥」にしよう。\n##提案 ${a} 鳥`)).namingProposalRejection, undefined);
  // No declaration at all is not a rejection either.
  assert.equal((await proposed('鳥かあ、どうだろう。')).namingProposalRejection, undefined);
  // G5 (re-audit R2-8): a turn with no permitted figure keeps the reason too. The audit's counterexample left nothing here.
  const closed = { ...fixture, proposeNamesFor: [] };
  assert.deepEqual((await proposed(`「鳥」にしよう。\n##提案 ${a} 鳥`, closed)).namingProposalRejection,
    { proposalStatus: 'not_requested', reasons: ['figure_not_permitted'] });
  assert.deepEqual((await proposed(`どうだろう。\n##提案 ${b} 鳥`, closed)).namingProposalRejection,
    { proposalStatus: 'not_requested', reasons: ['figure_not_permitted', 'name_not_in_public_text'] });
  // Controls: no private line, or a declaration of "none", is not a violation.
  assert.equal((await proposed('どうだろう。', closed)).namingProposalRejection, undefined);
  assert.equal((await proposed('どうだろう。\n##提案 なし', closed)).namingProposalRejection, undefined);
});

test('G5: with no permitted figure, v41 reports the rejection and the ledger-facing result is otherwise unchanged; older versions are not touched', () => {
  const raw = '「鳥」にしよう。\n##提案 s1 鳥';
  const strip = ({ proposalRejection: _gone, ...rest }: ReturnType<typeof readTrialGeneration>) => rest;
  const v41 = readTrialGeneration(raw, [], [], true, true, true, true, true);
  assert.deepEqual(v41.proposalRejection, ['figure_not_permitted']);
  assert.deepEqual(strip(v41), readTrialGeneration(raw, [], [], true, true, true, true));
  for (const flags of [[false, false, false, false], [true, true, false, false], [true, true, true, false], [true, true, true, true]] as const)
    assert.equal('proposalRejection' in readTrialGeneration(raw, [], [], ...flags), false);
});

test('the naming rejection code is added to a generation result only for v41; v34 to v40 results keep their old shape', () => {
  const raw = '横の台形が気になるな。\n##提案 s2 横台';
  // The counterexample from the full run: a proposal on a figure that is not permitted.
  for (const flags of [[false, false, false, false], [true, true, false, false], [true, true, true, false], [true, true, true, true]] as const) {
    const old = readTrialGeneration(raw, ['s1' as never], [], ...flags);
    assert.equal('proposalRejection' in old, false, JSON.stringify(flags));
    assert.equal(old.recordedProposal, null);
  }
  const v41 = readTrialGeneration(raw, ['s1' as never], [], true, true, true, true, true);
  assert.deepEqual(v41.proposalRejection, ['figure_not_permitted', 'name_not_in_public_text']);
  // The v41 flag changes nothing else in the result.
  const { proposalRejection: _omitted, ...rest } = v41;
  assert.deepEqual(rest, readTrialGeneration(raw, ['s1' as never], [], true, true, true, true));
});

// D-1 (researcher policy #31614): the material is never shortened to fit. When the boundary refuses a generation request
// for its size, the failure is recorded under its own reason, apart from other generation failures; nothing is resent.
test('D-1: a generation request refused for its size is recorded as input_too_large, other failures keep their code', async () => {
  const record = async (generationFailure: Error & { status?: number }) => {
    const traces: { errorCode?: string; recoveryStage?: string }[] = [];
    let generationCalls = 0;
    const runtime = createV41TurnRuntime({
      strategy: 'bypass-enabled', own, resolved, timeouts: profile.timeouts,
      observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail(); } },
      async onPersistInFlight() {},
      onJevTurnTrace(trace) { traces.push(trace as typeof traces[number]); },
      client: { async complete(messages) {
        const stage = stages.get(String(messages[0].content));
        if (stage === 'generation') { generationCalls++; throw generationFailure; }
        return { text: JSON.stringify(stagedDecision({ stage: stage!, messages }, fixture)) };
      } },
    });
    const input = { events, lastEventId: 'event-2', requestSeq: 1, privateState: await runtime.initializePrivateState() };
    await runtime.runAiTurn(input).catch(() => undefined);
    return { traces, generationCalls };
  };
  const refused = await record(Object.assign(new Error('AI connection failed: http_error (HTTP 413)'), { status: 413 }));
  assert.equal(refused.generationCalls, 1, 'not resent in the same attempt');
  assert.equal(refused.traces.at(-1)?.errorCode, 'input_too_large');
  assert.equal(refused.traces.at(-1)?.recoveryStage, 'generation');
  const other = await record(Object.assign(new Error('AI connection failed: http_error (HTTP 502)'), { status: 502 }));
  assert.equal(other.traces.at(-1)?.errorCode, 'request_failed');
});

// E1 (audit R5-2): a request over the transport's 256 messages is refused before sending. For v41 it is a size refusal
// (input_too_large), apart from a broken saved state; earlier versions keep invalid_state.
test('E1: more than 256 messages is input_too_large for v41 and invalid_state for earlier versions; 256 pass whole', () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => ({ role: 'system' as const, content: `材料${i}` }));
  assert.equal(generationMessages(many(256), true).length, 256);
  assert.throws(() => generationMessages(many(257), true), (error: { code?: string }) => error.code === 'input_too_large');
  assert.throws(() => generationMessages(many(257)), (error: { code?: string }) => error.code === 'invalid_state');
  // A message over the per-message size is split without loss; the split can itself pass the count.
  const long = [{ role: 'system' as const, content: 'あ'.repeat(20_000 * 256 + 1) }];
  assert.throws(() => generationMessages(long, true), (error: { code?: string }) => error.code === 'input_too_large');
  assert.equal(generationMessages([{ role: 'system', content: 'あ'.repeat(45_000) }], true).map(m => m.content).join(''), 'あ'.repeat(45_000));
});
