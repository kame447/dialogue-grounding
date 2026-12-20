import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { applyTrialUpdates, createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import type { TrialTurnState } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { resolveV39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import { prepareVisualDecision } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { V42Evaluation, V42VisualDecisionRequest, VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import * as prompts from '../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { stagedDecision, stageRows, evaluation } from './support/v42-staged-decision.ts';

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
const exchanges = ['鳥に見えるけど、どう？', 'あと、下の角が細くて、まだ続きがあるよ。', '足のことはどう思う？', 'まだ分からないかな？'];
function history(index: number) {
  return exchanges.slice(0, index + 1).flatMap((text, i) => [
    { turn: i * 2 + 1, speaker: 'human' as const, text },
    { turn: i * 2 + 2, speaker: 'ai' as const, text: '鳥かあ、どうだろう。' },
  ]).slice(0, -1);
}
function quote(index: number) {
  return `q_${index * 2 + 1}_0_${exchanges[index].length}` as const;
}
type Row = Record<string, unknown>;
function gap(index = 0, existingIssueId: string | null = null) {
  return { existingIssueId, point: existingIssueId === null ? '双方は同じ見立てで図形を見ているか' : null, quoteId: quote(index), figures: [a], correctReferent: false, aspect: 'whole', gap: 'undetermined',
    ownView: '角が二つ', partnerView: '鳥に見える', discrepancy: '見立てをまだ判断できない', evidence: [quote(index)],
    action: 'hold', origin: 'ai', originQuoteId: null };
}
const base = { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [],
  replies: [], naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [gap()], movement: stay, close: 'continue' };
const waiting = createTrialMemory({ newIssues: [{ id: 'legs', figures: [b], point: '足の本数', evidence: [quote(0)] }] });
// v42 C: P2 is offered only for an earlier issue whose latest A recognition is an open mismatch on an unnamed figure.
const waitingGap = applyTrialUpdates(waiting, { recognitions: [{ issueId: 'legs', turn: 1, gap: 'explicit', status: 'open',
  figures: [b], quoteId: quote(0), evidence: [quote(0)], ownView: '足が二本', partnerView: '足が三本', discrepancy: '足の本数' }] });
function material(request: Pick<VisualDecisionRequest, 'messages'>) {
  const first = request.messages.find(m => typeof m.content === 'string' && m.content.startsWith('{'))!;
  if (first.role !== 'system') return JSON.parse(first.content as string);
  // Over the single-message limit the material is split into path-addressed system messages: put them back together.
  const whole: Row = {};
  for (const m of request.messages) {
    if (m.role !== 'system' || typeof m.content !== 'string' || !m.content.startsWith('{"path"')) continue;
    const { path, material: part, startIndex, startOffset } = JSON.parse(m.content);
    let target: any = whole;
    for (const key of path.slice(0, -1)) target = target[key] ??= typeof path[path.indexOf(key) + 1] === 'number' ? [] : {};
    const last = path.at(-1);
    if (startOffset !== undefined) target[last] = (target[last] ?? '') + part;
    else if (startIndex !== undefined) target[last] = [...(target[last] ?? []), ...part];
    else target[last] = part;
  }
  return whole;
}
async function run(fixture: Row = {}, options: {
  index?: number; turns?: ReturnType<typeof history>; prior?: typeof waiting; strategy?: 'bypass-enabled' | 'repair-first';
  priorState?: TrialTurnState;
  assess?: Parameters<typeof stagedDecision>[2];
  respond?: (stage: VisualDecisionRequest['stage'], response: Row, attempt: number) => Row;
} = {}) {
  const calls: V42VisualDecisionRequest[] = [];
  const runtime = createTrialTurns(trial, {
    participantV42: true,
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) {
      assert.ok(request.stage);
      calls.push(request);
      // The partner talks about a in these exchanges: A recognizes the work on a unless the fixture says otherwise (#31653).
      const result = stagedDecision(request, { ...base, work: { figureId: a, quoteId: quote(options.index ?? 0) }, ...fixture }, options.assess);
      const attempt = calls.filter(c => c.stage === request.stage).length;
      return JSON.stringify(options.respond ? options.respond(request.stage, result, attempt) : result);
    },
    async generate() { return '鳥かあ、どうだろう。'; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const result = await runtime.runTurn({ task: '共同命名', publicTurns: options.turns ?? history(options.index ?? 0),
    ...options.priorState ? { priorState: options.priorState } : { prior: options.prior } }, options.strategy ?? 'bypass-enabled');
  assert.equal(result.status, 'published');
  const trace = result.prepared.visualDecision!.trace;
  assert.ok(trace.selection);
  return { calls, stages: calls.map(c => c.stage), trace, plan: result.selected.plan, execution: result.projection.execution,
    memory: result.state.memory, state: result.state, generation: result.generationRequest, payload: material(result.generationRequest) };
}

test('figure work elsewhere still counts for P2 after a turn without a target (audit #31641, researcher #31649)', async () => {
  // legs on b is open since turn 1; turn 2 an ordinary exchange on a; turn 4 no target; turn 5 "次の選択は任せるよ".
  const none = { figures: [], center: null, comparisonFigures: [] };
  type Target = { figures: string[]; center: string | null; comparisonFigures: string[] };
  const turns = async (target: Target, work: Row | null = target.center ? { figureId: target.center, quoteId: quote(0) } : null) => {
    const first = await run({ gaps: [], target, work }, { prior: waitingGap });
    const second = await run({ gaps: [], target: none, work: null }, { index: 1, priorState: first.state });
    const third = await run({ gaps: [], target: none, work: null, movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(2) } },
      { index: 2, priorState: second.state, assess: () => ({ ...evaluation, progress: 'not_applicable', transition: 'not_applicable' }),
        respond: (stage, response) => stage === 'selection' ? { handling: [], movement: { ...stay, kind: 'revisit', issueId: 'legs' } } : response });
    return { first, second, third };
  };
  const { first, second, third } = await turns({ figures: [a], center: a, comparisonFigures: [] });
  assert.deepEqual(first.state.workHistory, [{ turn: 2, figureId: a }]);
  assert.deepEqual(second.state.workHistory, [{ turn: 2, figureId: a }]);
  assert.deepEqual(third.trace.evaluation?.evaluate, ['legs']);
  assert.equal(third.plan.root.kind, 'revisit');
  // Without the exchange elsewhere, or with only a comparison without a center, no work came between and no B/C is called.
  assert.deepEqual((await turns(none)).third.stages, ['recognition']);
  const comparison = await turns({ figures: [a, b], center: null, comparisonFigures: [] });
  assert.deepEqual(comparison.first.state.workHistory, []);
  assert.deepEqual(comparison.third.stages, ['recognition']);
  // Audit #31651: "次は二つ目の図に移るのはどう？" refers to a but A recognizes no work on it; nothing is recorded.
  const proposal = await turns({ figures: [a], center: a, comparisonFigures: [] }, null);
  assert.deepEqual([proposal.first.state.workHistory, proposal.third.stages], [[], ['recognition']]);
});

test('ordinary questions, acknowledgment and naming alone do not trigger B or C', async () => {
  for (const extra of [{}, { replies: [{ quoteId: quote(0), kind: 'answer' }] },
    { naming: [{ kind: 'propose', name: '鳥', figureId: a, quoteId: quote(0), priorQuoteId: null, handling: 'keep', mode: 'full' }] }]) {
    const { stages, trace } = await run({ gaps: [], ...extra });
    assert.deepEqual(stages, ['recognition']);
    assert.equal(trace.status, 'ok');
    assert.equal(trace.evaluation?.status, 'not_called');
    assert.equal(trace.selection.status, 'not_called');
  }
});

test('A distinguishes an undetermined response from a gap, B evaluates only active IDs and C receives every field', async () => {
  const fixture = { gaps: [gap(1), { ...gap(1), gap: 'explicit', discrepancy: '角の数が違う', action: 'repair_now' }] };
  // Both issues are new at this turn, so there is no earlier recognition to compare with.
  const rows = [{ ...evaluation, transition: 'not_applicable' }, { ...evaluation, progress: 'none', transition: 'not_applicable',
    partnerContinuation: 'unknown', continuation: 'high', benefitElsewhere: 'medium', namingImpact: 'hindered' }] as const;
  const options = { prior: waitingGap, index: 1, assess: (_: string, i: number) => rows[i] };
  const first = await run(fixture, options);
  const other = await run(fixture, { ...options, strategy: 'repair-first' });
  assert.deepEqual(first.stages, ['recognition', 'evaluation', 'selection']);
  assert.deepEqual(first.calls, other.calls);
  assert.doesNotMatch(JSON.stringify(first.calls), /aiHoldUsed|repair-first|bypass-enabled|"(?:condition|strategy)"/u);
  const [A, B, C] = first.calls;
  assert.equal(A.messages.filter(m => Array.isArray(m.content)).length, 1);
  assert.ok([...B.messages, ...C.messages].every(m => typeof m.content === 'string'));
  assert.deepEqual([A, B, C, first.generation].map(r => r.messages[0].content),
    [prompts.V42_RECOGNITION_INSTRUCTIONS, prompts.V42_EVALUATION_INSTRUCTIONS,
      prompts.V42_SELECTION_INSTRUCTIONS, prompts.V42_PARTICIPANT_INSTRUCTIONS]);
  assert.deepEqual(first.trace.gaps.map(g => g.gap), ['undetermined', 'explicit']);
  assert.deepEqual(first.memory.issues.slice(1).map(i => i.gap?.gapLabel), ['undetermined', 'explicit']);
  const ids = first.trace.gaps.map(g => g.issueId);
  const expected = ids.map((id, i) => ({ id, ...rows[i] }));
  assert.deepEqual(material(B).evaluate, ids);
  assert.deepEqual(material(C).decide, ids);
  assert.deepEqual(material(C).revisitCandidates, ['legs']);
  // New issues have no earlier AI response, so P4 (and with it an AI move to the P2 target) is not offered.
  assert.deepEqual(material(C).candidates, { handling: [
    { id: ids[0], gap: 'undetermined', actions: ['hold', 'gather'], previousAiHold: false },
    { id: ids[1], gap: 'explicit', actions: ['repair_now'], previousAiHold: false }],
  movement: { kinds: ['stay'], revisit: [] } });
  assert.deepEqual(material(C).initiative, { lead: 'unknown', quoteIds: [] });
  assert.deepEqual(material(C).evaluations, expected);
  assert.deepEqual(first.trace.evaluation?.evaluations, expected);
  assert.equal(first.memory.issues[0].evaluations, undefined);
  assert.deepEqual(first.memory.issues.slice(1).map(i => i.evaluations?.[0]),
    expected.map(row => ({ ...row, turn: 3, attempt: null })));
});

test('only a boundary evaluates untouched work, with no mandatory handling for a revisit', async () => {
  const movement = { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) };
  const result = await run({ gaps: [], movement }, { prior: waitingGap, index: 1,
    assess: () => ({ ...evaluation, progress: 'not_applicable', transition: 'not_applicable' }),
    respond(stage, response) {
      return stage === 'selection' ? { handling: [], movement: { ...stay, kind: 'revisit', issueId: 'legs' } } : response;
    } });
  assert.deepEqual(result.trace.evaluation?.evaluate, ['legs']);
  assert.deepEqual(result.trace.selection.decide, []);
  assert.equal(result.plan.root.kind, 'revisit');
  assert.ok(result.payload.次の作業.指示.endsWith(prompts.V42_GENERATION_LINES.revisit));
  // The v39 approach ("戻ること自体の宣言は不要です") is replaced for v42 by one that separates the earlier recognition.
  assert.match(result.payload.次の作業.指示, /宣言や決まった言い回しは必要ありません/);
  // The reminder that the past recognition is only a record is said once, in the common instruction (round 6, K2/K3).
  assert.doesNotMatch(result.payload.次の作業.指示, /過去の認定/);
  assert.match(prompts.V42_PARTICIPANT_INSTRUCTIONS, /行き先の「過去の認定」は以前の時点の記録で、今も同じとは限らない/);
  assert.ok(result.payload.次の作業.行き先.過去の認定);
  assert.deepEqual((await run({ gaps: [], movement: { ...movement, choose: 'none', figureId: b } },
    { prior: waitingGap, index: 1 })).stages, ['recognition']);
  // Without an open mismatch in its latest recognition the untouched issue is not a P2 target, and no B/C is called.
  assert.deepEqual((await run({ gaps: [], movement }, { prior: waiting, index: 1 })).stages, ['recognition']);
});

test('B requires all six categorical values and exactly one row per offered ID, with nothing excerpted', () => {
  const prepared = prepareVisualDecision({ participantV42: true, task: '共同命名', publicTurns: history(0),
    own, observationMemo, prior: createTrialMemory(), previousAttention: null });
  const fixture = { ...base, gaps: Array.from({ length: 5 }, (_, i) => ({ ...gap(), discrepancy: '判断材料'.repeat(100) + i })) };
  const B = prepared.decode(JSON.stringify(stagedDecision(prepared.request, fixture))).evaluation!;
  const ids = stageRows<string>(B.request.messages, 'evaluate');
  assert.equal(ids.length, 5);
  const rows = ids.map((id, i) => ({ id, ...evaluation,
    progress: ['advanced', 'partial', 'none', 'unknown', 'unknown'][i],
    transition: 'not_applicable',
    namingImpact: ['can_proceed', 'partly_hindered', 'hindered', 'unknown', 'unknown'][i] }));
  for (const field of Object.keys(evaluation)) {
    for (const bad of ['invalid', undefined]) {
      assert.throws(() => B.decode(JSON.stringify({ evaluations: [{ ...rows[0], [field]: bad }, ...rows.slice(1)] })));
    }
  }
  for (const invalid of [rows.slice(1), [...rows, rows[0]], [{ ...rows[0], id: 'absent' }, ...rows.slice(1)]]) {
    assert.throws(() => B.decode(JSON.stringify({ evaluations: invalid })));
  }
  const C = B.decode(JSON.stringify({ evaluations: rows.reverse() })).request!;
  assert.equal(C.inputBudget, null);
  assert.ok(JSON.stringify(C.messages).includes('判断材料'.repeat(100) + 4));
  assert.deepEqual(stageRows<V42Evaluation>(C.messages, 'evaluations'), rows);
  assert.deepEqual(stageRows<string>(C.messages, 'decide'), ids);
});

test('a B request whose quote cannot be resolved is never sent and fails with that reason', async () => {
  // Only B/C see attempt history, so A is sent and B carries the recorded reason into the existing neutral fallback.
  const broken = applyTrialUpdates(waiting, { attempts: [{ issueId: 'legs',
    attempt: { id: 'legs@2', turn: 2, kind: 'hold', origin: { kind: 'ai' }, evidence: ['q_1_0_999'] } }] });
  const result = await run({ gaps: [gap(1)] }, { prior: broken, index: 1 });
  assert.deepEqual(result.stages, ['recognition']);
  assert.equal(result.trace.evaluation?.status, 'unavailable');
  assert.equal(result.trace.evaluation?.fallbackReason, 'unresolved_reference');
});

for (const stage of ['evaluation', 'selection'] as const) {
  test(stage + ' retries invalid output once, skips transport retries and remains neutral on failure', async () => {
    for (const failure of ['invalid_response', 'request_failed'] as const) {
      const result = await run({}, { respond(s, response) {
        if (s !== stage) return response;
        if (failure === 'request_failed') throw Error('unavailable');
        return {};
      } });
      assert.equal(result.stages.filter(s => s === stage).length, failure === 'request_failed' ? 1 : 2);
      assert.equal(result.trace[stage]?.status, 'unavailable');
      assert.equal(result.trace[stage]?.fallbackReason, failure);
      assert.equal(result.plan.issues[0].action.kind, 'in_progress');
      if (stage === 'evaluation') {
        assert.ok(!result.stages.includes('selection'));
        assert.equal(result.trace.selection.status, 'not_called');
        assert.equal(result.memory.issues[0].evaluations, undefined);
      } else {
        assert.equal(result.trace.evaluation?.status, 'ok');
        assert.equal(result.memory.issues[0].evaluations?.length, 1);
      }
    }
  });
}

test('initial and consecutive AI holds remain C choices, with intervention only at execution', async () => {
  let prior = createTrialMemory();
  for (let index = 0; index < 4; index++) {
    const fixture = { gaps: [gap(index, prior.issues[0]?.id)] };
    const first = await run(fixture, { index, prior });
    const repair = await run(fixture, { index, prior, strategy: 'repair-first' });
    assert.deepEqual(first.calls, repair.calls);
    assert.equal(first.plan.issues[0].action.kind, 'hold');
    assert.equal(repair.plan.issues[0].action.kind, 'hold');
    assert.equal(first.execution.issues[0].action.kind, 'hold');
    // v42 C: a refused AI hold on an undetermined issue becomes gathering information, never P1.
    assert.equal(repair.execution.issues[0].action.kind, 'gather');
    const item = first.trace.selection.handling[0];
    assert.ok('previousAiHold' in item && item.previousAiHold === (index > 0));
    const text = first.payload.論点への指示[0].指示;
    assert.ok(text.endsWith(prompts.V42_GENERATION_LINES.hold));
    assert.equal(text.match(/・人「/gu)?.length, 6);
    const replaced = repair.payload.論点への指示[0].指示;
    assert.ok(replaced.endsWith(prompts.V42_GATHER_DIRECTIVE));
    assert.ok(!replaced.includes(prompts.V42_GENERATION_LINES.hold));
    assert.ok(!replaced.includes(prompts.V42_GENERATION_LINES.repair_now));
    assert.doesNotMatch(replaced, /質問だけで修復しようとせず/);
    // Gathering is recorded as such: not a repair, not a public disclosure of a mismatch, no naming lock.
    const gathered = repair.memory.issues[0];
    assert.equal(gathered.attempts.at(-1)?.kind, 'gather');
    assert.equal(gathered.gap?.publiclyDisclosedTurn, prior.issues[0]?.gap?.publiclyDisclosedTurn);
    assert.deepEqual(repair.memory.naming, first.memory.naming);
    const attempt = index ? { kind: 'hold', turn: index * 2 } : null;
    if (index) for (const request of first.calls) {
      const issue = material(request).issues[0];
      assert.equal(issue.gap.origin, 'undetermined', request.stage);
      assert.equal('aiHoldUsed' in issue, false);
      if (request.stage === 'recognition') {
        // A judges the current state without strategy history or past B evaluations.
        for (const key of ['lastAiAttempt', 'evaluations', 'attempts']) assert.equal(key in issue, false, key);
        assert.equal(issue.id, prior.issues[0].id);
        assert.deepEqual(issue.evidence, prior.issues[0].evidence);
        continue;
      }
      assert.deepEqual(issue.lastAiAttempt, attempt);
      assert.deepEqual(issue.evaluations, prior.issues[0].evaluations);
      assert.deepEqual(issue.attempts, JSON.parse(JSON.stringify(prior.issues[0].attempts)));
    }
    if (index) assert.deepEqual(first.stages, ['recognition', 'evaluation', 'selection']);
    const saved = first.memory.issues[0].evaluations!;
    assert.deepEqual(saved.map(row => row.turn), index ? [index * 2 - 1, index * 2 + 1] : [1]);
    assert.deepEqual(saved.at(-1)?.attempt, attempt);
    prior = JSON.parse(JSON.stringify(first.memory));
  }
});

test('long material preserves D instructions and examples and is sent in full', async () => {
  const gaps = [1, 2, 3].map(i => ({ ...gap(), discrepancy: '判断材料'.repeat(800) + i }));
  const { generation, payload } = await run({ gaps });
  // v42 D sends its material in full (researcher policy #31614): no reduction, so there is no reduction record.
  assert.equal(generation.inputBudget, undefined);
  assert.equal(generation.historyWindow, undefined);
  assert.equal(payload.論点への指示.length, gaps.length);
  for (const [index, { 指示, 今回の認定 }] of payload.論点への指示.entries()) {
    assert.ok(指示.endsWith(prompts.V42_GENERATION_LINES.hold));
    assert.equal(指示.match(/・人「/gu)?.length, 6);
    assert.equal(今回の認定.違い, gaps[index].discrepancy);
  }
});

// D-1 (researcher policy #31614). The three recognitions alone are about 19,000 characters. v42 has no fixed character
// target any more: every field arrives in full, over what used to be the 16,000-character target, and nothing is recorded
// as reduced.
test('long material at its original size arrives in full with no character target and no reduction record', async () => {
  // Keep both sides of the merge: a long discrepancy alone, and A's equally long point (072e29a1).
  for (const longPoint of [false, true]) {
    const gaps = [1, 2, 3].map(i => {
      const discrepancy = '判断材料'.repeat(1600) + i;
      return { ...gap(), discrepancy, ...(longPoint && { point: discrepancy }) };
    });
    const { generation, payload } = await run({ gaps });
    assert.equal(generation.inputBudget, undefined);
    const sent = generation.messages.reduce((sum, m) => sum + (typeof m.content === 'string' ? m.content.length : 0), 0);
    assert.ok(sent > 16_000, 'above the former target');
    assert.equal(payload.論点への指示.length, gaps.length);
    for (const [index, row] of payload.論点への指示.entries()) {
      assert.equal(row.要点, gaps[index].point);
      assert.equal(row.今回の認定.違い, gaps[index].discrepancy);
      assert.ok(row.指示.endsWith(prompts.V42_GENERATION_LINES.hold));
      assert.equal(row.指示.match(/・人「/gu)?.length, 6);
      assert.ok(row.要点 && row.公開根拠.length > 0, 'point and public grounds travel with the row');
    }
  }
});

// F4 (audit B2-2): destination, point and grounds of a long input. The partner names figure b as the next work.
test('with long material, the destination, the point and the public grounds of each row, and the move field\'s target arrive in full', async () => {
  const wide = { ...gap(0), action: 'repair_now', gap: 'explicit', ownView: '自分の見え方'.repeat(900), partnerView: '相手の見え方'.repeat(900),
    discrepancy: '違い'.repeat(2650) };
  const movement = { ...stay, kind: 'human', choose: 'none', figureId: b, quoteId: quote(0) };
  const fixture = { gaps: [wide], movement, initiative: { lead: 'human', quoteIds: [quote(0)] }, replies: [{ quoteId: quote(0), kind: 'answer' }] };
  const { generation, payload } = await run(fixture);
  assert.equal(generation.inputBudget, undefined);
  assert.ok(JSON.stringify(payload).length > 16_000, 'the case is above the former target');
  // The move field refers to the next work, so the next work must carry the destination.
  assert.match(payload.移行の依頼.求め, /次の作業」を参照/);
  assert.equal(payload.次の作業.行き先.kind, 'figure');
  assert.equal(payload.次の作業.行き先.figure, b);
  const [row] = payload.論点への指示;
  assert.equal(row.今回の認定.違い, wide.discrepancy);
  assert.ok(row.要点 && row.公開根拠.length > 0);
  assert.equal(payload.直接の返答.length, 1);
  // Control: the same turn at ordinary length sends the same fields.
  const short = await run({ ...fixture, gaps: [{ ...wide, ownView: '角が二つ', partnerView: '鳥に見える', discrepancy: '見立てが違う' }] });
  assert.deepEqual(Object.keys(short.payload.次の作業.行き先), Object.keys(payload.次の作業.行き先));
  assert.deepEqual(Object.keys(short.payload.論点への指示[0]), Object.keys(row));
});

test('two repair pairs without progress never force a movement or override the next selection', async () => {
  let prior = createTrialMemory();
  for (let index = 0; index < 4; index++) {
    const result = await run({ gaps: [{ ...gap(index, prior.issues[0]?.id), gap: 'explicit', action: 'repair_now' }] }, {
      index, prior, assess: () => ({ ...evaluation, progress: 'none', transition: index ? 'unchanged' : 'not_applicable',
        benefitElsewhere: 'high' }) });
    assert.equal(result.execution.issues[0].action.kind, 'repair_now');
    assert.equal(result.execution.root.kind, 'stay');
    if (index === 3) assert.deepEqual(material(result.calls[2]).issues[0].evaluations.map((e: Row) => e.attempt),
      [{ kind: 'repair_now', turn: 2 }, { kind: 'repair_now', turn: 4 }]);
    prior = result.memory;
  }
});

// P4 requires an existing issue. This example also has an earlier repair.
const answered = createTrialMemory({ newIssues: [{ id: 'ears', figures: [a], point: '耳の形', evidence: [quote(0)],
  gap: { origin: 'explicit', quoteId: quote(0), aspect: 'whole' } }],
  attempts: [{ issueId: 'ears', attempt: { id: 'ears@2', turn: 2, kind: 'repair_now', evidence: [quote(0)] } }] });

test('AI carry is subject to intervention, human holds and moves are preserved, practical keeps its instruction', async () => {
  for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
    for (const kind of ['explicit', 'undetermined'] as const) {
      const result = await run({ gaps: [{ ...gap(1, 'ears'), gap: kind, action: 'carry' }], movement: advance },
        { strategy, prior: answered, index: 1 });
      // The refused P4 becomes P1 on a current mismatch and gathering information on an undetermined issue.
      const actual = strategy === 'bypass-enabled' ? 'carry' : kind === 'explicit' ? 'repair_now' : 'gather';
      assert.equal(result.plan.issues[0].action.kind, 'carry');
      assert.equal(result.execution.issues[0].action.kind, actual);
      assert.equal(result.execution.root.kind, actual === 'carry' ? 'advance' : 'stay');
      assert.ok(result.payload.論点への指示[0].指示.endsWith(actual === 'gather' ? prompts.V42_GATHER_DIRECTIVE
        : prompts.V42_GENERATION_LINES[actual]));
      if (actual === 'carry') assert.match(result.payload.論点への指示[0].指示, /後で戻る予定を宣言する必要はありません/);
    }
    // Right after presentation (a new issue without an AI response) P4 is not a candidate: C's carry is a contract
    // violation, corrected once, then neutral.
    const early = await run({ gaps: [{ ...gap(), action: 'carry' }], movement: advance }, { strategy });
    assert.deepEqual(early.stages, ['recognition', 'evaluation', 'selection', 'selection']);
    assert.equal(early.trace.selection.status, 'unavailable');
    assert.equal(early.execution.issues[0].action.kind, 'in_progress');
    for (const action of ['hold', 'carry'] as const) {
      const human = await run({ gaps: [{ ...gap(), action, origin: 'human', originQuoteId: quote(0) }],
        movement: action === 'carry' ? { ...stay, kind: 'human', figureId: b, quoteId: quote(0) } : stay }, { strategy });
      assert.deepEqual(human.stages, ['recognition']);
      assert.equal(human.execution.issues[0].action.kind, action);
      assert.deepEqual(human.memory.issues[0].attempts, []);
      // v42 D keeps the instruction row for a human-led hold/carry (the v39 branch dropped it).
      assert.equal(human.payload.論点への指示.length, 1);
      assert.match(human.payload.論点への指示[0].指示, action === 'hold' ? /判断を置きたいという相手の求め/ : /相手の求めた範囲でこの点を未決のまま残して/);
    }
    // P5 needs a current mismatch, B's can_proceed and a shared target (here A's proposeNamesFor).
    const practical = await run({ gaps: [{ ...gap(), gap: 'explicit', action: 'practical' }], proposeNamesFor: [a] },
      { strategy, assess: () => ({ ...evaluation, transition: 'not_applicable', namingImpact: 'can_proceed' }) });
    assert.equal(practical.execution.issues[0].action.kind, 'practical');
    assert.ok(practical.payload.論点への指示[0].指示.endsWith(prompts.V42_GENERATION_LINES.practical));
    assert.match(practical.payload.論点への指示[0].指示, /この手番で名前を決める必要はありません/);
  }
});

// G4 (re-audit R2-4): the AI's own observation of the target and the comparison figure is a required field too.
test('G4: with long material, the AI\'s own observation (target, comparison figure and features) arrives in full', async () => {
  const feature = '下端に小さな切り込み';
  const fixture = { target: { figures: [b], center: b, comparisonFigures: [a] },
    observations: [{ figureId: b, shapeFacts: [feature], uncertain: [] }, { figureId: a, shapeFacts: ['上に二つの角'], uncertain: [] }] };
  for (const repeat of [800, 1600]) {
    // A's short point is no longer a second copy of the discrepancy. Give A an independently long observation.
    const gaps = [1, 2, 3].map(i => ({ ...gap(), ownView: '輪郭の形'.repeat(repeat) + i, discrepancy: '判断材料'.repeat(repeat) + i }));
    const { generation, payload } = await run({ ...fixture, gaps, work: { figureId: b, quoteId: quote(0) } });
    assert.equal(generation.inputBudget, undefined);
    assert.ok(JSON.stringify(payload).length > 16_000, `above the former target at ${repeat}`);
    // The audit's counterexample: the field and its features were gone and the report said nothing was missing.
    assert.ok(payload.自側の観察, `自側の観察 is sent at ${repeat}`);
    assert.match(JSON.stringify(payload.自側の観察), new RegExp(feature));
    assert.match(JSON.stringify(payload.自側の観察), /上に二つの角/);
    assert.equal(payload.論点への指示.length, gaps.length);
    for (const [i, row] of payload.論点への指示.entries()) {
      assert.equal(row.要点, gaps[i].point);
      assert.equal(row.今回の認定.自分の見え方, gaps[i].ownView);
      assert.equal(row.今回の認定.違い, gaps[i].discrepancy);
    }
  }
  // Control: the same turn at ordinary length sends the same field.
  const short = await run({ ...fixture, gaps: [gap()] });
  assert.match(JSON.stringify(short.payload.自側の観察), new RegExp(feature));
});

// D-1: the public history is not windowed. Before #31614, a payload over 16,000 characters sent only the latest turns as
// messages plus excerpts (`historyWindow`); now every turn arrives in full and nothing is recorded as omitted.
test('D-1: a long public history arrives in full: no window, no omitted turn', async () => {
  const long = (i: number) => `長い発話${i}：` + '手がかりの説明'.repeat(1400);
  const turns = [
    { turn: 1, speaker: 'human' as const, text: exchanges[0] }, { turn: 2, speaker: 'ai' as const, text: long(2) },
    { turn: 3, speaker: 'human' as const, text: exchanges[1] }, { turn: 4, speaker: 'ai' as const, text: long(4) },
    { turn: 5, speaker: 'human' as const, text: exchanges[2] }, { turn: 6, speaker: 'ai' as const, text: long(6) },
    { turn: 7, speaker: 'human' as const, text: exchanges[3] }];
  const { generation, payload } = await run({ gaps: [gap(3)] }, { turns });
  assert.equal(generation.historyWindow, undefined);
  assert.equal(generation.inputBudget, undefined);
  assert.deepEqual(payload.公開履歴, turns);
  assert.ok(JSON.stringify(payload).length > 24_000, 'above the former history limit');
});
