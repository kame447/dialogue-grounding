import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { createV41TurnRuntime } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import type { CandidateState } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { resolveV41 } from '../dialogue-model/runtime/jev-strategy-trial/v41-profile.ts';
import { V41_RECOGNITION_INSTRUCTIONS, V41_EVALUATION_INSTRUCTIONS, V41_SELECTION_INSTRUCTIONS,
  V41_PARTICIPANT_INSTRUCTIONS, V41_RECOGNITION_SHAPE } from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { normalizeIssuePoint, prepareVisualDecision, visualDecisionRepairHint }
  from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { VisualDecision } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import { anchors, observationMemo, ownImage, slots } from './support/v26-scenarios/fixtures.ts';
import { stagedDecision } from './support/v41-staged-decision.ts';

type Row = Record<string, any>;
const [a] = slots;
const own = { ownAnchors: anchors, ownImage };
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const quoteOf = (turn: number, text: string) => `q_${turn}_0_${text.length}` as const;
function response(quoteId: string, gap: Row) {
  return { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [], replies: [],
    naming: [], proposeNamesFor: [], parentCoverage: [], movement: stay, close: 'continue',
    initiative: { lead: 'human', quoteIds: [quoteId] }, figurePass: { figures: [], quoteId: null }, work: { figureId: a, quoteId },
    gaps: [{ existingIssueId: null, point: '双方は同じ図形を指しているか', quoteId, figures: [a], correctReferent: false,
      aspect: 'whole', gap: 'undetermined', ownView: '角が二つ', partnerView: '鳥に見える', discrepancy: '同じ図形かまだ判断できない',
      evidence: [quoteId], status: 'open', humanLed: 'none', humanLedQuoteId: null, action: 'hold', ...gap }] };
}
/** A top-level material field, also when the fixed material was packed as {path: [], entries}. */
function field(messages: readonly { content: unknown }[], key: string): any {
  for (const { content } of messages) {
    if (typeof content !== 'string' || !content.startsWith('{')) continue;
    const part = JSON.parse(content);
    if (Object.hasOwn(part, key)) return part[key];
    if (part.path?.length === 0 && part.entries && Object.hasOwn(part.entries, key)) return part.entries[key];
  }
  return undefined;
}

test('the A contract states point for every gap row and the recognition instructions carry the revised definitions', () => {
  assert.equal(Object.keys(V41_RECOGNITION_SHAPE.gaps[0])[1], 'point');
  for (const text of ['判定対象', '具体的な手がかりがあるだけでは suspected としない', '一致の証明は要らない', '原因の解明は要らない',
    '状態や結論を含まない短い中立的な問いを必ず書く', 'point=null を指定して', '既存の論点の point は書き換えない',
    '同じ図形を指しているかというずれそのものではない', '別の判定対象に移さない']) assert.ok(V41_RECOGNITION_INSTRUCTIONS.includes(text), text);
  // Not adopted: a fixed number of issues, a reorientation test for every gap, or a final rule on understanding difficulty.
  assert.doesNotMatch(V41_RECOGNITION_INSTRUCTIONS, /常に論点を二つ|二つの論点を立て|向き.{0,20}再解釈で説明できない|理解困難.{0,10}explicit/u);
});

test('a new point is normalized; a missing, non-string or blank point fails with a repair hint that keeps the judgment', () => {
  assert.equal(normalizeIssuePoint(' 双方は\n 同じ図形を　指しているか '), '双方は 同じ図形を 指しているか');
  assert.equal(normalizeIssuePoint('ずれがある'), 'ずれがある');
  for (const value of [undefined, null, 3, ['問い'], { point: '問い' }, '', '   ', '\n\t　']) assert.equal(normalizeIssuePoint(value), null);

  const texts = ['鳥に見えるけど、どう？'];
  const turns = texts.map((text, i) => ({ turn: i + 1, speaker: 'human' as const, text }));
  const q = quoteOf(1, texts[0]);
  const prepared = () => prepareVisualDecision({ task: '共同命名', publicTurns: turns, own, observationMemo,
    prior: createTrialMemory(), previousAttention: null, participantV41: true });
  for (const point of [undefined, null, 3, ['問い'], '', '  \n ']) {
    const row = response(q, { point }).gaps[0]!;
    if (point === undefined) delete (row as Row).point;
    const fixture = { ...response(q, {}), gaps: [row] };
    const error = (() => { try { prepared().decode(JSON.stringify(fixture)); } catch (e) { return e; } return assert.fail(String(point)); })();
    assert.equal((error as Error).message, 'invalid_v41_recognition:new_issue_point_required', String(point));
    assert.match(visualDecisionRepairHint(error)!, /短い中立的な問い.*認定の内容は変えない/u);
  }
  const decision = prepared().decode(JSON.stringify(response(q, { point: ' 双方は\n同じ図形を  指しているか ' }))).decision;
  const subject = decision.selected.plan.issues[0]!.subject;
  assert.equal(subject.point, '双方は 同じ図形を 指しているか');
  assert.equal(decision.trace.gaps[0]!.point, '双方は 同じ図形を 指しているか');
  assert.equal(decision.trace.gaps[0]!.discrepancy, '同じ図形かまだ判断できない');
  assert.equal(decision.recognition.status === 'ok' && decision.recognition.newIssues[0]!.point, '双方は 同じ図形を 指しているか');
});

test('an existing issue takes its saved point only from point=null; any other value is rejected, even the same text', () => {
  const texts = ['鳥に見えるけど、どう？', '鳥かあ、どうだろう。', '下の角は一つだけだよ。'];
  const turns = texts.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text }));
  const q1 = quoteOf(1, texts[0]), q3 = quoteOf(3, texts[2]);
  const prior = createTrialMemory({ newIssues: [{ id: 'same', figures: [a], point: '双方は同じ図形を指しているか', evidence: [q1],
    gap: { origin: 'suspected', gapLabel: 'undetermined', quoteId: q1, aspect: 'whole' } }] });
  const prepared = () => prepareVisualDecision({ task: '共同命名', publicTurns: turns, own, observationMemo, prior,
    previousAttention: null, participantV41: true });
  for (const point of ['角の数は同じか', '双方は同じ図形を指しているか', '', 0, undefined]) {
    const row = response(q3, { existingIssueId: 'same', point }).gaps[0]!;
    if (point === undefined) delete (row as Row).point;
    const error = (() => { try { prepared().decode(JSON.stringify({ ...response(q3, {}), gaps: [row] })); } catch (e) { return e; }
      return assert.fail(String(point)); })();
    assert.equal((error as Error).message, 'invalid_v41_recognition:existing_issue_point_must_be_null', String(point));
    assert.match(visualDecisionRepairHint(error)!, /既存論点では gaps\[\]\.point=null.*existingIssueId=null の新規論点/u);
  }
  const decision = prepared().decode(JSON.stringify(response(q3, { existingIssueId: 'same', point: null, gap: 'explicit' }))).decision;
  assert.equal(decision.selected.plan.issues[0]!.subject.point, '双方は同じ図形を指しているか');
  assert.deepEqual(decision.trace.gaps.map(g => [g.issueId, g.point, g.gap]), [['same', '双方は同じ図形を指しているか', 'explicit']]);
});

test('v40 decoding is unchanged: no point field, and a new issue keeps its discrepancy as the point', () => {
  const texts = ['鳥に見えるけど、どう？'];
  const turns = texts.map((text, i) => ({ turn: i + 1, speaker: 'human' as const, text }));
  const q = quoteOf(1, texts[0]);
  const prepared = prepareVisualDecision({ task: '共同命名', publicTurns: turns, own, observationMemo,
    prior: createTrialMemory(), previousAttention: null });
  assert.doesNotMatch(String(prepared.request.messages[0].content), /"point"/u);
  const row: Row = { ...response(q, { gap: 'suspected' }).gaps[0], action: 'in_progress', origin: 'ai',
    originQuoteId: null, actual: 'unknown', continueHere: 'unknown', benefitElsewhere: 'unknown' };
  delete row.point;
  const { initiative, figurePass, work, ...v40 } = response(q, {});
  const decision = prepared.decode(JSON.stringify({ ...v40, gaps: [row] }));
  assert.equal(decision.selected.plan.issues[0]!.subject.point, '同じ図形かまだ判断できない');
  assert.equal(Object.hasOwn(decision.trace.gaps[0]!, 'point'), false);
});

const profile = profileFor(own);
const resolved = resolveV41({ profile, rotationMode: 'relative_0',
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } });
const stages = new Map<string, string>([
  [V41_RECOGNITION_INSTRUCTIONS, 'recognition'], [V41_EVALUATION_INSTRUCTIONS, 'evaluation'],
  [V41_SELECTION_INSTRUCTIONS, 'selection'], [V41_PARTICIPANT_INSTRUCTIONS, 'generation'],
]);
type Call = { stage: string; messages: { role: string; content: unknown }[] };
function runtimeFor(answer: (call: Call, attempt: number) => Row) {
  const calls: Call[] = [];
  const traces: { research: { visualDecision: VisualDecision['trace'] } }[] = [];
  const runtime = createV41TurnRuntime({
    strategy: 'bypass-enabled', own, resolved, timeouts: profile.timeouts,
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail(); } },
    async onPersistInFlight() {},
    onJevTurnTrace(trace) { traces.push(trace as typeof traces[number]); },
    client: { async complete(messages, { phase }) {
      const stage = stages.get(String(messages[0].content));
      if (!stage) throw Error('unexpected stage ' + phase);
      const call = { stage, messages: structuredClone(messages) as Call['messages'] };
      calls.push(call);
      if (stage === 'generation') return { text: 'こちらでは角が二つに見えるよ。' };
      return { text: JSON.stringify(answer(call, calls.filter(c => c.stage === stage).length)) };
    } },
  });
  return { runtime, calls, traces };
}

test('a new point is saved, survives a snapshot restore, reaches the next A input and B/C, and an existing ID keeps it', async () => {
  const human1 = '鳥に見えるけどどうかな？', human2 = '下の角は一つだけだよ。';
  const events1 = [{ seq: 1, id: 'event-1', speaker: 'ai', text: 'どれから話そう？', nonReferential: true },
    { seq: 2, id: 'event-2', speaker: 'human', text: human1 }] as const;
  const q2 = quoteOf(2, human1);
  const messy = ' 双方は\n同じ図形を  指しているか ', saved = '双方は 同じ図形を 指しているか';
  const first = runtimeFor(call => stagedDecision(call as never, response(q2, { point: messy })));
  const output = await first.runtime.runAiTurn({ events: events1, lastEventId: 'event-2', requestSeq: 1,
    privateState: await first.runtime.initializePrivateState() });
  assert.deepEqual(first.calls.map(c => c.stage), ['recognition', 'evaluation', 'selection', 'generation']);
  const trace1 = first.traces[0]!.research.visualDecision;
  assert.ok(trace1.selection);
  const id = trace1.gaps[0]!.issueId;
  assert.equal(trace1.gaps[0]!.point, saved);
  assert.deepEqual(trace1.initiative, { lead: 'human', quoteIds: [q2] });
  assert.deepEqual(trace1.work, { figureId: a, quoteId: q2 });
  assert.equal(trace1.selection.status, 'ok');
  for (const call of first.calls.slice(1, 3)) {
    assert.deepEqual(field(call.messages, 'recognized').gaps.map((g: Row) => [g.id, g.point]), [[id, saved]], call.stage);
  }

  // Save and reload through the durable snapshot, then continue on the same issue ID.
  const events2 = [...events1, { seq: 3, id: 'event-3', speaker: 'ai', text: output.text },
    { seq: 4, id: 'event-4', speaker: 'human', text: human2 }] as const;
  const snapshot = JSON.parse(JSON.stringify(first.runtime.snapshot(output.privateState as CandidateState)));
  const q4 = quoteOf(4, human2);
  const second = runtimeFor((call, attempt) => stagedDecision(call as never, response(q4, { existingIssueId: id,
    // The first answer tries to restate the point; the repair keeps the saved one.
    point: attempt === 1 && call.stage === 'recognition' ? '角の数は同じか' : null, gap: 'explicit', discrepancy: '角の数が違う', action: 'repair_now' })));
  const privateState = second.runtime.restorePrivateState(snapshot, events2.slice(0, 3), researchHash(observationMemo));
  assert.deepEqual(privateState.trialState!.memory.issues.map(i => [i.id, i.point]), [[id, saved]]);
  assert.deepEqual(privateState.trialState!.workHistory, [{ turn: 3, figureId: a }]);
  await second.runtime.runAiTurn({ events: events2, lastEventId: 'event-4', requestSeq: 2, privateState });
  assert.deepEqual(second.calls.map(c => c.stage), ['recognition', 'recognition', 'evaluation', 'selection', 'generation']);
  const [rejected, repaired] = second.calls.filter(c => c.stage === 'recognition');
  assert.ok(rejected && repaired, 'one A repair');
  assert.deepEqual(field(rejected.messages, 'issues').map((i: Row) => [i.id, i.point]), [[id, saved]]);
  assert.match(String(repaired.messages.at(-1)!.content), /既存論点では gaps\[\]\.point=null/u);
  const trace2 = second.traces.at(-1)!.research.visualDecision;
  assert.ok(trace2.selection);
  assert.deepEqual(trace2.gaps.map(g => [g.issueId, g.point, g.gap]), [[id, saved, 'explicit']]);
  assert.deepEqual(trace2.work, { figureId: a, quoteId: q4 });
  assert.equal(trace2.selection.status, 'ok');
  for (const call of second.calls.filter(c => c.stage === 'evaluation' || c.stage === 'selection')) {
    assert.deepEqual(field(call.messages, 'recognized').gaps.map((g: Row) => [g.id, g.point]), [[id, saved]], call.stage);
    assert.deepEqual(field(call.messages, 'issues').map((i: Row) => [i.id, i.point]), [[id, saved]], call.stage);
  }
});

test('cold restore keeps a pre-point discrepancy, evaluations and attempts, with or without a saved recognition', async () => {
  const events = [{ seq: 1, id: 'event-1', speaker: 'ai', text: 'どれから話そう？', nonReferential: true },
    { seq: 2, id: 'event-2', speaker: 'human', text: '鳥に見えるけどどうかな？' }] as const;
  const q2 = quoteOf(2, events[1].text);
  const first = runtimeFor(call => stagedDecision(call as never, response(q2, {})));
  const output = await first.runtime.runAiTurn({ events, lastEventId: 'event-2', requestSeq: 1,
    privateState: await first.runtime.initializePrivateState() });
  const next = [...events, { seq: 3, id: 'event-3', speaker: 'ai', text: output.text },
    { seq: 4, id: 'event-4', speaker: 'human', text: 'やっぱり同じ鳥かな？' }] as const;
  const q4 = quoteOf(4, next[3].text);
  for (const recorded of [true, false]) {
    // Keep the current profile pin. Only the durable issue and work history have their earlier shapes.
    const snapshot = JSON.parse(JSON.stringify(first.runtime.snapshot(output.privateState as CandidateState)));
    const trial = snapshot.state.trialState;
    delete trial.workHistory;
    const old = trial.memory.issues[0];
    old.point = old.latestRecognition.discrepancy;
    if (!recorded) delete old.latestRecognition;
    assert.equal(old.point, '同じ図形かまだ判断できない');
    assert.equal(old.evaluations.length, 1);
    assert.equal(old.attempts[0].kind, 'hold');
    const second = runtimeFor(call => stagedDecision(call as never, response(q4,
      { existingIssueId: old.id, point: null, evidence: [q4, q2], discrepancy: '鳥の対応を確認中', action: 'gather' })));
    const privateState = second.runtime.restorePrivateState(snapshot, next.slice(0, 3), researchHash(observationMemo));
    assert.deepEqual(privateState.trialState!.memory.issues, [old]);
    const result = await second.runtime.runAiTurn({ events: next, lastEventId: 'event-4', requestSeq: 2, privateState });
    assert.deepEqual(second.calls.map(c => c.stage), ['recognition', 'evaluation', 'selection', 'generation']);
    const [A, B, C] = second.calls;
    assert.equal(field(A.messages, 'issues')[0].point, old.point);
    assert.deepEqual(field(B.messages, 'priorRecognitions')[0].previous, old.latestRecognition ?? null);
    assert.equal(field(B.messages, 'priorRecognitions')[0].basis, recorded ? 'undetermined' : 'unrecorded');
    for (const call of [B, C]) {
      const [issue] = field(call.messages, 'issues');
      assert.deepEqual([issue.point, issue.evaluations, issue.attempts], [old.point, old.evaluations, old.attempts]);
      const [gap] = field(call.messages, 'recognized').gaps;
      assert.deepEqual([gap.id, gap.point, gap.evidence], [old.id, old.point, [q4, q2]]);
      assert.equal(field(call.messages, 'evidence').quotes[q2].text, events[1].text);
    }
    const saved = (result.privateState as CandidateState).trialState!.memory.issues;
    assert.deepEqual(saved.map(i => [i.id, i.point]), [[old.id, old.point]]);
    assert.deepEqual(saved[0].attempts.slice(0, 1), old.attempts);
    assert.equal(saved[0].attempts[1].kind, 'gather');
    assert.deepEqual(saved[0].evaluations, [...old.evaluations,
      { ...field(C.messages, 'evaluations')[0], turn: 4, attempt: { kind: 'hold', turn: 3 } }]);
  }
});

test('when B fails, the neutral fallback still saves the same normalized point for the new issue', async () => {
  const human = '鳥に見えるけどどうかな？';
  const events = [{ seq: 1, id: 'event-1', speaker: 'ai', text: 'どれから話そう？', nonReferential: true },
    { seq: 2, id: 'event-2', speaker: 'human', text: human }] as const;
  const q = quoteOf(2, human);
  const run = runtimeFor(call => call.stage === 'evaluation' ? { evaluations: 'invalid' }
    : stagedDecision(call as never, response(q, { point: '双方は　同じ図形を指しているか' })));
  const output = await run.runtime.runAiTurn({ events, lastEventId: 'event-2', requestSeq: 1,
    privateState: await run.runtime.initializePrivateState() });
  assert.deepEqual(run.calls.map(c => c.stage), ['recognition', 'evaluation', 'evaluation', 'generation']);
  const trace = run.traces[0]!.research.visualDecision;
  assert.equal(trace.evaluation?.status, 'unavailable');
  const snapshot = JSON.parse(JSON.stringify(run.runtime.snapshot(output.privateState as CandidateState)));
  const restored = runtimeFor(() => assert.fail()).runtime.restorePrivateState(snapshot,
    [...events, { seq: 3, id: 'event-3', speaker: 'ai', text: output.text }], researchHash(observationMemo));
  assert.deepEqual(restored.trialState!.memory.issues.map(i => [i.id, i.point]),
    [[trace.gaps[0]!.issueId, '双方は 同じ図形を指しているか']]);
});
