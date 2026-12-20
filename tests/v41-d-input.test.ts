import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { applyTrialUpdates, createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns, v38DecisionTrace } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { resolveV39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { stagedDecision, evaluation } from './support/v41-staged-decision.ts';

// v41 D stage 1: A's recognition, the partner's direct questions, the close, the task premise, initiative and the
// requested direction reach D as separate fields. B's evaluation, C's candidates and the condition never do.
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
const exchanges = ['鳥に見えるけど、どう？', 'あと、下の角が細くて、まだ続きがあるよ。'];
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

function material(request: Pick<VisualDecisionRequest, 'messages'>) {
  return JSON.parse(request.messages.find(m => typeof m.content === 'string' && m.content.startsWith('{'))!.content as string);
}
async function run(fixture: Row = {}, options: { index?: number; prior?: typeof waiting; strategy?: 'bypass-enabled' | 'repair-first';
  turns?: ReturnType<typeof history>;
  assess?: Parameters<typeof stagedDecision>[2]; respond?: (stage: VisualDecisionRequest['stage'], response: Row) => Row } = {}) {
  const runtime = createTrialTurns(trial, {
    participantV41: true,
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) {
      const response = stagedDecision(request, { ...base, ...fixture }, options.assess);
      return JSON.stringify(options.respond ? options.respond(request.stage, response) : response);
    },
    async generate() { return '鳥かあ、どうだろう。'; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const result = await runtime.runTurn({ task: '共同命名', publicTurns: options.turns ?? history(options.index ?? 0), prior: options.prior },
    options.strategy ?? 'bypass-enabled');
  assert.equal(result.status, 'published');
  assert.equal(result.prepared.visualDecision!.trace.status, 'ok', 'A must recognize the fixture even when B or C fails');
  const trace = result.prepared.visualDecision!.trace;
  assert.ok(trace.selection);
  return { result, execution: result.projection.execution, request: result.generationRequest, payload: material(result.generationRequest), trace };
}

test('D receives this turn\'s recognition as its own field, apart from the point and the instruction', async () => {
  const { payload, trace } = await run({ gaps: [gap(0, 'undetermined'), { ...gap(0, 'explicit', 'repair_now'),
    point: '角はいくつあるか', ownView: '角が三つ', partnerView: '角が二つ', discrepancy: '角の数が違う' }] });
  assert.equal(payload.論点への指示.length, 2);
  const [first, second] = payload.論点への指示;
  assert.deepEqual([first.要点, second.要点], ['この図形が鳥に見えるか', '角はいくつあるか']);
  assert.deepEqual(first.今回の認定, { 状態: '判断未確定（一致か食い違いかをまだ判断できない。ずれの認定ではない）',
    自分の見え方: '角が二つ', 相手の見え方: '鳥に見える', 違い: '見立てをまだ判断できない', 根拠の引用: quote(0) });
  assert.equal(second.今回の認定.状態, 'ずれあり（食い違いを確認できている）');
  assert.deepEqual([second.今回の認定.自分の見え方, second.今回の認定.相手の見え方, second.今回の認定.違い],
    ['角が三つ', '角が二つ', '角の数が違う']);
  assert.deepEqual(trace.gaps.map(g => g.gap), ['undetermined', 'explicit']);
});

test('the partner\'s direct questions, the close, the task premise and the requested direction are restored for v41 only', async () => {
  const { payload } = await run({ replies: [{ quoteId: quote(0), kind: 'answer' }], close: 'consult', gaps: [] });
  assert.equal(payload.課題, '共同命名');
  assert.equal(payload.直接の返答.length, 1);
  assert.equal(payload.直接の返答[0].公開の問い.id, quote(0));
  assert.match(payload.直接の返答[0].指示, /直接答える/);
  assert.match(payload.終わり方, /ここで終えてよいか相手と相談/);
  const delegated = await run({ gaps: [], movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(0) } });
  assert.equal(delegated.payload.移行の依頼.依頼者, '相手');
  assert.equal(delegated.payload.移行の依頼.求め, '次の作業の選択をAIに任せる（任された後の作業はAIが主導する）');
  assert.equal(delegated.payload.移行の依頼.公開根拠.id, quote(0));
  const selects = await run({ gaps: [], movement: { ...stay, kind: 'human', choose: 'human', quoteId: quote(0) } });
  assert.match(selects.payload.移行の依頼.求め, /相手が自分で選ぶ/);
  assert.equal((await run({ gaps: [] })).payload.移行の依頼, undefined);
});

test('initiative is passed as A recognized it and is absent when unknown', async () => {
  const none = await run({ gaps: [] });
  assert.equal(none.payload.作業の主導, undefined);
  const led = await run({ gaps: [], initiative: { lead: 'human', quoteIds: [quote(0)] } });
  assert.equal(led.payload.作業の主導.認定, '相手が今の作業を進めている');
  assert.deepEqual(led.payload.作業の主導.公開根拠.map((row: Row) => row.id), [quote(0)]);
});

// #31613: the request to pass a figure may have a different public source from the request to choose the next one.
const leave = 'この図形はいったん飛ばそう。';
const delegate = '次はそっちで選んでね。';
const moveTurns = [...history(0), { turn: 2, speaker: 'ai' as const, text: '角は二つに見えるよ。' },
  { turn: 3, speaker: 'human' as const, text: leave }, { turn: 4, speaker: 'human' as const, text: delegate }];
const passQuote = `q_3_0_${leave.length}`, moveQuote = `q_4_0_${delegate.length}`;
const pass = { figures: [a], quoteId: passQuote };
const handedOver = { ...stay, kind: 'human', choose: 'ai', quoteId: moveQuote };
const undecided = { ...gap(1), quoteId: passQuote, evidence: [quote(0), passQuote] };

test('passing a figure with a hand-over keeps the whole-figure scope, the held point and the two distinct public grounds', async () => {
  const fixture = { gaps: [undecided], movement: handedOver, figurePass: pass, work: null };
  const first = await run(fixture, { turns: moveTurns, strategy: 'bypass-enabled' });
  const other = await run(fixture, { turns: moveTurns, strategy: 'repair-first' });
  assert.deepEqual(first.request.messages, other.request.messages);
  for (const { payload, trace, execution, result } of [first, other]) {
    assert.deepEqual(trace.handover?.moveRequest, { by: 'human', quoteId: moveQuote, leave: [], figures: [a] });
    assert.deepEqual('held' in trace.selection && trace.selection.held, [trace.gaps[0].issueId]);
    assert.equal(execution.root.kind, 'human');
    const record = v38DecisionTrace(result.selected, result.projection, result.prepared.generationContext);
    assert.equal(record.execution.movement, 'human');
    assert.equal(record.execution.moveEstablishment, undefined);
    assert.equal(execution.issues[0].action.kind, 'in_progress');
    assert.deepEqual(payload.次の作業.行き先, { kind: 'ai_choice', 候補: slots.filter(id => id !== a) });
    const scope = payload.作業の主導.移譲.移動の求め;
    assert.equal(scope.公開根拠.id, moveQuote);
    assert.equal(scope.離れる論点, undefined);
    assert.equal(scope.範囲, undefined, 'a figure pass is not a bare hand-over');
    assert.deepEqual(payload.移行の依頼.離れる図形.対象, [a]);
    assert.equal(payload.移行の依頼.離れる図形.公開根拠.id, passQuote);
    assert.equal(payload.移行の依頼.離れる図形.公開根拠.text, leave);
    const [row] = payload.論点への指示;
    assert.equal(row.指示, undefined);
    assert.match(row.対応, /方略の指示はありません/);
    assert.equal(row.要点, undecided.point);
    assert.equal(row.今回の認定.違い, undecided.discrepancy);
    assert.doesNotMatch(JSON.stringify(payload), /主導権を任されただけ|previousAiHold|candidates|partnerContinuation|held/u);
  }
});

test('a whole-figure pass and a separate issue leave both reach D without restricting the move to just the listed issue', async () => {
  const also = '隣の図形の端の話もあとにしよう。次はそっちで選んでね。';
  const quoteId = 'q_4_0_' + also.length;
  const turns = [...moveTurns.slice(0, -1), { turn: 4, speaker: 'human' as const, text: also }];
  const carry = { ...undecided, figures: [b], point: '隣の図形の端はどんな形か', quoteId, evidence: [quoteId],
    action: 'carry', origin: 'human', originQuoteId: quoteId };
  const { payload, trace } = await run({ gaps: [undecided, carry], movement: { ...handedOver, quoteId }, figurePass: pass }, { turns });
  assert.deepEqual(trace.handover?.moveRequest.leave, [trace.gaps[1].issueId]);
  assert.deepEqual(payload.移行の依頼.離れる図形.対象, [a]);
  assert.deepEqual(payload.作業の主導.移譲.移動の求め.離れる論点, [{ 対象: [b], 要点: carry.point }]);
  assert.doesNotMatch(JSON.stringify(payload), /主導権を任されただけ|それ以外の論点を手放す求めではない/);
});

test('the partner choosing the next work does not identify the passed figure or its quote by itself', async () => {
  const partner = '次はこっちで選ぶね。';
  const turns = [...moveTurns.slice(0, -1), { turn: 4, speaker: 'human' as const, text: partner }];
  const movement = { ...handedOver, choose: 'human', quoteId: `q_4_0_${partner.length}` };
  const first = await run({ gaps: [], movement, figurePass: pass }, { turns });
  const second = await run({ gaps: [], movement, figurePass: { ...pass, figures: [b] } }, { turns });
  assert.deepEqual(first.payload.次の作業, second.payload.次の作業);
  assert.equal(first.payload.作業の主導, undefined);
  assert.notDeepEqual(first.payload.移行の依頼, second.payload.移行の依頼);
  assert.deepEqual(first.payload.移行の依頼.離れる図形.対象, [a]);
  assert.deepEqual(second.payload.移行の依頼.離れる図形.対象, [b]);
});

test('bare delegation and a per-issue leave remain distinct with no figure pass', async () => {
  const one = '鳥に見えるかはあとで考えよう。';
  const quoteId = 'q_3_0_' + one.length;
  const carry = { ...undecided, quoteId, evidence: [quote(0), quoteId], action: 'carry', origin: 'human', originQuoteId: quoteId };
  for (const figurePass of [undefined, { figures: [], quoteId: null }]) {
    for (const gaps of [[], [carry]]) {
      const turns = moveTurns.map(t => t.turn === 3 ? { ...t, text: gaps.length ? one : 'なるほどね。' } : t);
      const { payload } = await run({ gaps, movement: handedOver, figurePass }, { turns });
      const scope = payload.作業の主導.移譲.移動の求め;
      assert.equal(payload.移行の依頼.離れる図形, undefined);
      if (gaps.length) {
        assert.match(scope.範囲, /相手が明示的に離れるよう求めた論点/);
        assert.deepEqual(scope.離れる論点, [{ 対象: [a], 要点: carry.point }]);
      } else {
        assert.match(scope.範囲, /主導権を任されただけ/);
        assert.equal(scope.離れる論点, undefined);
      }
    }
  }
});

test('a revisit separates the earlier recognition from this turn\'s recognition', async () => {
  const movement = { ...stay, kind: 'revisit', issueId: 'legs' };
  const { payload, execution } = await run({ gaps: [], work: { figureId: a, quoteId: quote(1) },
    movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) } },
    { prior: waitingGap, index: 1, assess: () => ({ ...evaluation, progress: 'not_applicable', transition: 'not_applicable' }),
      respond: (stage, response) => stage === 'selection' ? { handling: [], movement } : response });
  assert.equal(execution.root.kind, 'revisit');
  const destination = payload.次の作業.行き先;
  assert.equal(destination.point, '足の本数');
  assert.equal(destination.過去の認定.手番, 1);
  assert.equal(destination.過去の認定.自分の見え方, '足が二本');
  assert.equal(destination.今回の認定, undefined);
});

test('condition names, B/C material and the refused choice never reach D; the request is identical across conditions', async () => {
  const fixture = { gaps: [gap(0, 'undetermined', 'hold')], initiative: { lead: 'ai', quoteIds: [quote(0)] } };
  const first = await run(fixture, { strategy: 'bypass-enabled' });
  const other = await run(fixture, { strategy: 'repair-first' });
  assert.deepEqual([first.execution.issues[0].action.kind, other.execution.issues[0].action.kind], ['hold', 'gather']);
  assert.deepEqual([first.payload.論点への指示[0].要点, other.payload.論点への指示[0].要点], [fixture.gaps[0].point, fixture.gaps[0].point]);
  const gathered = await run({ ...fixture, gaps: [gap(0, 'undetermined', 'gather')] }, { strategy: 'bypass-enabled' });
  assert.deepEqual(gathered.execution, other.execution);
  assert.deepEqual(gathered.request.messages, other.request.messages);
  for (const { request } of [first, other]) {
    const text = JSON.stringify(request.messages);
    assert.doesNotMatch(text, /repair-first|bypass-enabled|manipulation|strategy|ifRefused|candidates|partnerContinuation|benefitElsewhere|namingImpact|previousAiHold|p3_p4/u);
  }
});

// F3 (audit B2-1). An issue A recognized but no strategy was evaluated for (B or C failed, or C held it) still reaches D:
// A's recognition and the public grounds, labelled as unevaluated, with no strategy instruction. The hand-over survives too.
const delegation = { ...stay, kind: 'human', choose: 'ai', quoteId: quote(0) };
const earsFixture = { gaps: [gap(0, 'explicit', 'repair_now')], initiative: { lead: 'human', quoteIds: [quote(0)] },
  movement: delegation, replies: [{ quoteId: quote(0), kind: 'answer' }] };
const failing = (stage: 'evaluation' | 'selection') => ({ respond: (at: VisualDecisionRequest['stage'], response: Row) => at === stage ? {} : response });

test('F3: when B or C does not complete, A\'s recognized issue still reaches D without a strategy instruction', async () => {
  for (const stage of ['evaluation', 'selection'] as const) {
    const { execution, payload, trace } = await run(earsFixture, failing(stage));
    assert.equal(trace[stage]?.status, 'unavailable', stage);
    assert.equal(execution.root.kind, 'stay', 'delegation alone does not leave undecided issues');
    assert.equal(execution.issues[0].action.kind, 'in_progress', stage);
    assert.equal(payload.論点への指示.length, 1, stage);
    const [row] = payload.論点への指示;
    assert.equal(row.指示, undefined);
    assert.match(row.対応, /未評価/);
    assert.equal(row.要点, earsFixture.gaps[0].point);
    assert.equal(row.今回の認定.状態, 'ずれあり（食い違いを確認できている）');
    assert.equal(row.今回の認定.自分の見え方, '角が二つ');
    assert.deepEqual(row.公開根拠.map((quoteRow: Row) => quoteRow.id), [quote(0)]);
    // C preserves the hand-over on the fallback path whether B or C failed.
    assert.equal(payload.移行の依頼.求め, '次の作業の選択をAIに任せる（任された後の作業はAIが主導する）');
    assert.equal(payload.作業の主導.認定, '相手が今の作業を進めている');
    assert.equal(trace.handover?.requestedBy, 'human');
    assert.equal(payload.作業の主導.移譲.依頼者, '相手');
    assert.equal(payload.直接の返答.length, 1);
    // Neither B nor C material is mentioned.
    assert.doesNotMatch(JSON.stringify(payload), /ifRefused|candidates|partnerContinuation|previousAiHold|held/u);
  }
});

test('F3 controls: a completed turn keeps its strategy instruction, and the unevaluated request is identical across conditions', async () => {
  const done = await run({ ...earsFixture, gaps: [gap(0, 'explicit', 'repair_now')] });
  assert.equal(done.execution.issues[0].action.kind, 'repair_now');
  assert.ok(done.payload.論点への指示[0].指示);
  assert.equal(done.payload.論点への指示[0].対応, undefined);
  for (const stage of ['evaluation', 'selection'] as const) {
    const first = await run(earsFixture, { ...failing(stage), strategy: 'bypass-enabled' });
    const other = await run(earsFixture, { ...failing(stage), strategy: 'repair-first' });
    assert.deepEqual(first.request.messages, other.request.messages);
  }
  // An issue A did not recognize this turn gets no row even though it is in progress.
  const none = await run({ ...earsFixture, gaps: [] }, failing('selection'));
  assert.equal(none.payload.論点への指示.length, 0);
});

// F7 (audit B3-1). The partner corrects which figure an earlier issue was about and asks to go back to it. The destination
// shows the current recognition's figures; the earlier recognition keeps the figures as they were recorded.
test('F7: after a target correction the destination uses the corrected figures and the past recognition keeps the old ones', async () => {
  const corrected = { ...gap(1, 'explicit', 'repair_now', 'legs'), figures: [a], correctReferent: true, evidence: [quote(0), quote(1)] };
  const movement = { ...stay, kind: 'human', choose: 'none', issueId: 'legs', quoteId: quote(1) };
  const { execution, payload } = await run({ gaps: [corrected], movement }, { prior: waitingGap, index: 1 });
  assert.equal(execution.root.kind, 'human');
  const destination = payload.次の作業.行き先;
  assert.equal(destination.kind, 'issue');
  assert.deepEqual(destination.figures, [a], 'the current figures, after the correction');
  assert.deepEqual(destination.過去の認定.対象, [b], 'the recording-time figures');
  assert.equal(destination.今回の認定.自分の見え方, '角が二つ');
  // The issue row and the destination agree.
  assert.deepEqual(payload.論点への指示[0].対象, [a]);
  assert.equal(payload.論点への指示[0].要点, '足の本数', 'the saved point survives a correction and A’s null');
});

test('F7 control: without a correction the destination keeps the issue\'s figures', async () => {
  const same = { ...gap(1, 'explicit', 'repair_now', 'legs'), figures: [b], evidence: [quote(0), quote(1)] };
  const movement = { ...stay, kind: 'human', choose: 'none', issueId: 'legs', quoteId: quote(1) };
  const { payload } = await run({ gaps: [same], movement }, { prior: waitingGap, index: 1 });
  assert.deepEqual(payload.次の作業.行き先.figures, [b]);
  assert.deepEqual(payload.次の作業.行き先.過去の認定.対象, [b]);
});

test('F3: a partner-led carry row still arrives with its instruction when B or C does not complete', async () => {
  // The carry itself is decided by the partner. The independent P2 candidate makes B and C reachable.
  const carried = { ...gap(1, 'explicit', 'carry'), origin: 'human', originQuoteId: quote(1) };
  const fixture = { gaps: [carried], work: { figureId: a, quoteId: quote(1) }, movement: { ...delegation, quoteId: quote(1) } };
  for (const stage of ['evaluation', 'selection'] as const) {
    const { payload, trace } = await run(fixture, { index: 1, prior: waitingGap, ...failing(stage) });
    assert.equal(trace[stage]?.status, 'unavailable', stage);
    assert.match(payload.論点への指示[0].指示, /相手の求めた範囲でこの点を未決のまま残してください/, stage);
    assert.equal(payload.移行の依頼.依頼者, '相手');
  }
});

// F8 (audit B3-2). A resolved issue must not be shown as "ずれあり" beside the instruction to take the resolution in.
test('F8: a resolved issue states that it was resolved and what it was before; an open issue keeps its plain state', async () => {
  const resolved = { ...gap(1, 'explicit', 'resolve', 'legs'), figures: [b], evidence: [quote(0), quote(1)] };
  const { execution, payload } = await run({ gaps: [resolved] }, { prior: waitingGap, index: 1 });
  assert.equal(execution.issues[0].action.kind, 'resolve');
  const [row] = payload.論点への指示;
  assert.match(row.指示, /解消した/);
  assert.equal(row.今回の認定.状態, '解消（公開の根拠で解消した。解消前の認定: ずれあり（食い違いを確認できている））');
  assert.doesNotMatch(row.今回の認定.状態, /^ずれあり/);
  const open = await run({ gaps: [{ ...resolved, action: 'repair_now' }] }, { prior: waitingGap, index: 1 });
  assert.equal(open.payload.論点への指示[0].今回の認定.状態, 'ずれあり（食い違いを確認できている）');
});

// G3 (re-audit R2-3): the destination of the move shows the same state as the issue row.
test('G3: a destination issue that this turn resolves is shown as resolved in the destination too, with or without a correction', async () => {
  const movement = { ...stay, kind: 'human', choose: 'none', issueId: 'legs', quoteId: quote(1) };
  const label = '解消（公開の根拠で解消した。解消前の認定: ずれあり（食い違いを確認できている））';
  for (const figures of [[b], [a]]) {
    const resolved = { ...gap(1, 'explicit', 'resolve', 'legs'), figures, correctReferent: figures[0] === a, evidence: [quote(0), quote(1)] };
    const { payload } = await run({ gaps: [resolved], movement }, { prior: waitingGap, index: 1 });
    // The audit's counterexample: the row said resolved and the destination still said "ずれあり".
    assert.equal(payload.論点への指示[0].今回の認定.状態, label);
    assert.equal(payload.次の作業.行き先.今回の認定.状態, label);
  }
  // Control: an issue that is not resolved keeps the plain state in both places.
  const open = { ...gap(1, 'explicit', 'repair_now', 'legs'), figures: [b], evidence: [quote(0), quote(1)] };
  const { payload } = await run({ gaps: [open], movement }, { prior: waitingGap, index: 1 });
  assert.equal(payload.論点への指示[0].今回の認定.状態, 'ずれあり（食い違いを確認できている）');
  assert.equal(payload.次の作業.行き先.今回の認定.状態, 'ずれあり（食い違いを確認できている）');
});
