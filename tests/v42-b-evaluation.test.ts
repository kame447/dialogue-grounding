import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { applyTrialUpdates, createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import type { TrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { resolveV39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import { prepareVisualDecision, priorRecognitionFor, visualDecisionRepairHint } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { V42Evaluation, V42PriorRecognition, V42SavedRecognition, VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import * as prompts from '../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { historicalRequest, stagedDecision, stageRows, evaluation, withoutV42CCandidates } from './support/v42-staged-decision.ts';

type Row = Record<string, any>;
const [a, b] = slots;
const own = { ownAnchors: anchors, ownImage };
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const comparable = ['narrowed', 'unchanged', 'widened', 'unknown'];
const withExchange = ['advanced', 'partial', 'none', 'unknown'];

// Public history: human turns are odd, AI turns even.
const humans = ['先端が上向きの鳥に見える。', 'ところで二つ目はどう？', 'やっぱり先端は上向きで、くちばしは短いよ。', 'まだ違うかな？'];
function history(index: number) {
  return humans.slice(0, index + 1).flatMap((text, i) => [
    { turn: i * 2 + 1, speaker: 'human' as const, text }, { turn: i * 2 + 2, speaker: 'ai' as const, text: 'そうなんだ。' },
  ]).slice(0, -1);
}
const quote = (index: number) => `q_${index * 2 + 1}_0_${humans[index].length}` as const;
function gap(index: number, kind: string, existingIssueId: string | null = null, discrepancy = '先端の向きが違う', figures = [a]) {
  return { existingIssueId, point: existingIssueId === null ? '鳥の先端はどちらを向いているか' : null,
    quoteId: quote(index), figures, correctReferent: false, aspect: 'whole', gap: kind,
    ownView: '先端が下向き', partnerView: '先端が上向き', discrepancy, evidence: [quote(index)],
    status: 'open', humanLed: 'none', humanLedQuoteId: null };
}
const base = { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [],
  replies: [], naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [], movement: stay,
  initiative: { lead: 'unknown', quoteIds: [] }, figurePass: { figures: [], quoteId: null },
  work: { figureId: null, quoteId: null }, close: 'continue' };
const material = (request: Pick<VisualDecisionRequest, 'messages'>) =>
  Object.assign({}, ...request.messages.filter(m => typeof m.content === 'string' && m.content.startsWith('{'))
    .map(m => JSON.parse(m.content as string)));

const { pin, manifest, binding } = resolveV39({ profile: profileFor(own), rotationMode: 'relative_0',
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } });
const trial = {
  approval: { sha256: pin.profileSha256, progressMode: 'facts_and_judgment', planStateMode: 'compact_with_evidence', timeouts: manifest.transport },
  own, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
} as const;

async function run(fixture: Row, index: number, prior: TrialMemory, options: {
  assess?: (id: string, index: number) => Omit<V42Evaluation, 'id'>;
  fail?: 'evaluation' | 'selection';
} = {}) {
  const calls: VisualDecisionRequest[] = [];
  const runtime = createTrialTurns(trial, {
    participantV42: true,
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) {
      calls.push(request);
      if (request.stage === options.fail) throw Error('unavailable');
      const gaps = (fixture.gaps ?? []).map((g: Row) => ({ ...g, action: g.gap === 'undetermined' ? 'gather' : 'repair_now' }));
      return JSON.stringify(stagedDecision(request, { ...base, work: { figureId: a, quoteId: quote(index) }, ...fixture, gaps }, options.assess));
    },
    async generate() { return 'そうなんだ。'; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const result = await runtime.runTurn({ task: '共同命名', publicTurns: history(index), prior }, 'bypass-enabled');
  assert.equal(result.status, 'published');
  return { calls, stages: calls.map(c => c.stage), memory: result.state.memory, trace: result.prepared.visualDecision!.trace,
    B: calls.find(c => c.stage === 'evaluation'), C: calls.find(c => c.stage === 'selection') };
}

test('first gap, first undetermined and a later gap on the same issue: only a prior gap is compared', async () => {
  // Turn 1: A first finds an undetermined point. There is nothing earlier to compare.
  const first = await run({ gaps: [gap(0, 'undetermined', null, '鳥かどうかまだ判断できない')] }, 0, createTrialMemory());
  assert.deepEqual(first.stages, ['recognition', 'evaluation', 'selection']);
  assert.ok(first.trace.selection);
  assert.equal(first.trace.selection.status, 'ok');
  const [row] = material(first.B!).priorRecognitions as V42PriorRecognition[];
  assert.deepEqual(row, { id: first.trace.gaps[0].issueId, basis: 'new_issue', previous: null, now: 'undetermined',
    allowed: { progress: withExchange, transition: ['not_applicable'] } });
  const id = first.memory.issues[0].id;
  assert.deepEqual(first.memory.issues[0].latestRecognition, { turn: 1, gap: 'undetermined', status: 'open', figures: [a],
    quoteId: quote(0), evidence: [quote(0)], ownView: '先端が下向き', partnerView: '先端が上向き', discrepancy: '鳥かどうかまだ判断できない' });

  // Turn 3: the undetermined point turns out to be a gap. Finding it is not a widening.
  const second = await run({ gaps: [gap(1, 'explicit', id)] }, 1, first.memory);
  const [prior] = material(second.B!).priorRecognitions as V42PriorRecognition[];
  assert.equal(prior.basis, 'undetermined');
  assert.equal(prior.previous?.turn, 1);
  assert.deepEqual(prior.allowed.transition, ['not_applicable']);
  // The current recognition is sent separately in recognized.gaps.
  assert.equal(material(second.B!).recognized.gaps[0].gap, 'explicit');
  assert.equal(second.memory.issues[0].latestRecognition?.gap, 'explicit');
  assert.equal(second.memory.issues[0].latestRecognition?.turn, 3);

  // Turn 5: the same issue on the same figure was a gap before, so narrowed/unchanged/widened/unknown are possible.
  for (const transition of comparable) {
    const third = await run({ gaps: [gap(2, 'explicit', id, '先端の向きだけが違う')] }, 2, second.memory,
      { assess: () => ({ ...evaluation, transition: transition as V42Evaluation['transition'] }) });
    const [same] = material(third.B!).priorRecognitions as V42PriorRecognition[];
    assert.equal(same.basis, 'gap');
    // B sees the record from before this partner utterance; the update is stored for the next turn.
    assert.deepEqual(same.previous, second.memory.issues[0].latestRecognition);
    assert.equal(same.previous?.discrepancy, '先端の向きが違う');
    assert.equal(material(third.B!).recognized.gaps[0].discrepancy, '先端の向きだけが違う');
    assert.deepEqual(same.allowed.transition, comparable);
    assert.equal(third.trace.evaluation?.evaluations[0].transition, transition);
    assert.equal(third.memory.issues[0].latestRecognition?.turn, 5);
    assert.equal(third.memory.issues[0].latestRecognition?.discrepancy, '先端の向きだけが違う');
    assert.deepEqual(material(third.C!).evaluations, third.trace.evaluation?.evaluations);
  }
});

test('unrelated turns, B failure and C failure keep A records apart from B evaluations and C choices', async () => {
  const first = await run({ gaps: [gap(0, 'explicit')] }, 0, createTrialMemory());
  const id = first.memory.issues[0].id;
  const recorded = first.memory.issues[0].latestRecognition;
  // An unrelated turn (an ordinary question about another figure) leaves the record and B untouched.
  const unrelated = await run({ target: { figures: [b], center: b, comparisonFigures: [] },
    work: { figureId: b, quoteId: quote(1) }, replies: [{ quoteId: quote(1), kind: 'answer' }] }, 1, first.memory);
  assert.deepEqual(unrelated.stages, ['recognition']);
  assert.deepEqual(unrelated.trace.work, { figureId: b, quoteId: quote(1) });
  assert.deepEqual(unrelated.memory.issues[0].latestRecognition, recorded);
  // Turn 5 compares with the turn-1 record, not with anything inferred from turn 3.
  const again = await run({ gaps: [gap(2, 'suspected', id)] }, 2, unrelated.memory);
  const [row] = material(again.B!).priorRecognitions as V42PriorRecognition[];
  assert.equal(row.basis, 'gap');
  assert.equal(row.previous?.turn, 1);
  for (const fail of ['evaluation', 'selection'] as const) {
    const failed = await run({ gaps: [gap(2, 'suspected', id, '先端の長さが違う')] }, 2, unrelated.memory, { fail });
    assert.equal(failed.trace[fail]?.status, 'unavailable');
    // A's recognition is saved even when B or C failed; B's evaluation is saved only when B succeeded.
    assert.deepEqual(failed.memory.issues[0].latestRecognition, { ...recorded, turn: 5, gap: 'suspected', quoteId: quote(2),
      evidence: [quote(2)], discrepancy: '先端の長さが違う' });
    assert.equal(failed.memory.issues[0].evaluations?.length, fail === 'evaluation' ? 1 : 2);
    assert.equal(failed.memory.issues[0].attempts.at(-1)?.kind, 'in_progress');
  }
});

test('a resolved, re-targeted, legacy or untouched issue is never compared as a prior gap', () => {
  const recognition = (changes: Partial<V42SavedRecognition> = {}): V42SavedRecognition => ({ turn: 1, gap: 'explicit', status: 'open',
    figures: [a], quoteId: quote(0), evidence: [quote(0)], ownView: '下向き', partnerView: '上向き', discrepancy: '向きが違う', ...changes });
  const issue = (changes: Row = {}) => ({ ...createTrialMemory({ newIssues: [{ id: 'tip', figures: [a], point: '先端', evidence: [quote(0)],
    gap: { origin: 'explicit', quoteId: quote(0), aspect: 'whole' } }] }).issues[0], ...changes });
  const now = { gap: 'explicit', figures: [a] } as const;
  const suspectedNow = { gap: 'suspected', figures: [a] } as const;
  const undeterminedNow = { gap: 'undetermined', figures: [a] } as const;
  const cases: [string, ReturnType<typeof priorRecognitionFor>, string, string[]][] = [
    ['new', priorRecognitionFor(undefined, 'local', now), 'new_issue', ['not_applicable']],
    ['explicit → explicit', priorRecognitionFor(issue({ latestRecognition: recognition() }), 'tip', now), 'gap', comparable],
    ['suspected → suspected', priorRecognitionFor(issue({ latestRecognition: recognition({ gap: 'suspected' }) }), 'tip', suspectedNow), 'gap', comparable],
    ['undetermined → explicit', priorRecognitionFor(issue({ latestRecognition: recognition({ gap: 'undetermined' }) }), 'tip', now), 'undetermined', ['not_applicable']],
    ['undetermined → undetermined', priorRecognitionFor(issue({ latestRecognition: recognition({ gap: 'undetermined' }) }), 'tip', undeterminedNow), 'undetermined', ['not_applicable']],
    // A's original undetermined is used, not the internal suspected it becomes in the plan.
    ['explicit → undetermined', priorRecognitionFor(issue({ latestRecognition: recognition() }), 'tip', undeterminedNow), 'now_undetermined', ['unknown']],
    ['resolved by A', priorRecognitionFor(issue({ latestRecognition: recognition({ status: 'resolved' }) }), 'tip', now), 'resolved', ['not_applicable']],
    ['resolved after the record', priorRecognitionFor(issue({ latestRecognition: recognition(),
      resolution: { turn: 2, evidence: [quote(0), quote(1)] } }), 'tip', now), 'resolved', ['not_applicable']],
    ['re-opened after a resolution', priorRecognitionFor(issue({ latestRecognition: recognition({ turn: 3 }),
      resolution: { turn: 2, evidence: [quote(0), quote(1)] } }), 'tip', now), 'gap', comparable],
    ['target corrected now', priorRecognitionFor(issue({ latestRecognition: recognition() }), 'tip', { gap: 'explicit', figures: [b] }), 'different_target', ['not_applicable']],
    ['target corrected earlier', priorRecognitionFor(issue({ figures: [b], latestRecognition: recognition() }), 'tip', { gap: 'explicit', figures: [b] }), 'different_target', ['not_applicable']],
    // An empty figure set is no evidence of the same target, before or now; the issue's own figures do not fill it in.
    ['no target now', priorRecognitionFor(issue({ latestRecognition: recognition() }), 'tip', { gap: 'explicit', figures: [] }), 'target_unconfirmed', ['unknown']],
    ['no target before', priorRecognitionFor(issue({ latestRecognition: recognition({ figures: [] }) }), 'tip', now), 'target_unconfirmed', ['unknown']],
    ['no target either', priorRecognitionFor(issue({ figures: [], latestRecognition: recognition({ figures: [] }) }), 'tip', { gap: 'explicit', figures: [] }), 'target_unconfirmed', ['unknown']],
    // A legacy issue keeps its creation gap and past B evaluations, but neither stands in for the latest recognition.
    ['legacy', priorRecognitionFor(issue({ evaluations: [{ id: 'tip', turn: 1, attempt: null, ...evaluation }] }), 'tip', now), 'unrecorded', ['unknown']],
    // Coverage by an agreed name is not evidence that the gap disappeared.
    ['covered by naming', priorRecognitionFor(issue({ latestRecognition: recognition(),
      parentCoverage: [{ turn: 2, decision: 'covered', parents: [{ figureId: a, name: '鳥', agreementTurn: 2 }] }] }), 'tip', now), 'gap', comparable],
  ];
  for (const [label, row, basis, transition] of cases) {
    assert.equal(row.basis, basis, label);
    assert.deepEqual(row.allowed.transition, transition, label);
    // progress does not depend on the transition case: any recognized exchange can show progress in understanding.
    assert.deepEqual(row.allowed.progress, withExchange, label);
    assert.notEqual(row.now, 'not_recognized', label);
  }
  assert.equal(cases.find(([label]) => label === 'explicit → undetermined')![1].now, 'undetermined');
  // No exchange on the issue in this turn: neither progress nor transition applies, whatever was before.
  for (const prior of [issue({ latestRecognition: recognition() }), issue({ latestRecognition: recognition({ figures: [] }) }), issue()]) {
    const row = priorRecognitionFor(prior, 'tip', null);
    assert.equal(row.now, 'not_recognized');
    assert.deepEqual(row.allowed, { progress: ['not_applicable'], transition: ['not_applicable'] });
  }
});

test('the B decoder enforces the offered cases with a repair hint, and a boundary evaluation stays not_applicable', async () => {
  const memory = applyTrialUpdates(createTrialMemory({ newIssues: [{ id: 'tip', figures: [a], point: '先端', evidence: [quote(0)],
    gap: { origin: 'explicit', quoteId: quote(0), aspect: 'whole' } }] }),
  { recognitions: [{ issueId: 'tip', turn: 1, gap: 'explicit', status: 'open', figures: [a], quoteId: quote(0), evidence: [quote(0)],
    ownView: '下向き', partnerView: '上向き', discrepancy: '向きが違う' }] });
  const prepared = prepareVisualDecision({ participantV42: true, task: '共同命名', publicTurns: history(1), own, observationMemo,
    prior: memory, previousAttention: null });
  const B = prepared.decode(JSON.stringify({ ...base, gaps: [gap(1, 'undetermined'), gap(1, 'explicit', 'tip')] })).evaluation!;
  const [fresh, tip] = stageRows<V42PriorRecognition>(B.request.messages, 'priorRecognitions');
  assert.deepEqual([fresh.basis, tip.basis], ['new_issue', 'gap']);
  const ok = [{ id: fresh.id, ...evaluation, transition: 'not_applicable' }, { id: 'tip', ...evaluation, transition: 'widened' }];
  assert.ok(B.decode(JSON.stringify({ evaluations: ok })).request);
  for (const bad of [{ transition: 'widened' }, { transition: 'unknown' }, { progress: 'not_applicable' }]) {
    const error = (() => { try { B.decode(JSON.stringify({ evaluations: [{ ...ok[0], ...bad }, ok[1]] })); } catch (e) { return e; } })();
    assert.ok(error instanceof TypeError, JSON.stringify(bad));
    assert.match(visualDecisionRepairHint(error) ?? '', /priorRecognitions の同じ論点 ID の行にある allowed/u);
  }
  assert.throws(() => B.decode(JSON.stringify({ evaluations: [ok[0], { ...ok[1], transition: 'not_applicable' }] })));
  // The removed seventh item is not part of the contract; an extra copy is ignored and never forwarded.
  const extra = B.decode(JSON.stringify({ evaluations: ok.map(row => ({ ...row, ownExplanationChange: 'high' })) })).request!;
  assert.doesNotMatch(JSON.stringify(extra.messages), /ownExplanationChange/u);

  // At a boundary (human hands over the next step, no issue recognized now) untouched issues are evaluated as not_applicable.
  // v42 C: an untouched issue is a P2 target only after the work moved elsewhere, here to figure b (A's work, #31653).
  const elsewhere = { ...base, target: { figures: [b], center: b, comparisonFigures: [] }, work: { figureId: b, quoteId: quote(1) } };
  const boundary = prepareVisualDecision({ participantV42: true, task: '共同命名', publicTurns: history(1), own, observationMemo,
    prior: memory, previousAttention: null }).decode(JSON.stringify({ ...elsewhere, movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) } }));
  const [untouched] = stageRows<V42PriorRecognition>(boundary.evaluation!.request.messages, 'priorRecognitions');
  assert.deepEqual([untouched.id, untouched.basis, untouched.now], ['tip', 'gap', 'not_recognized']);
  assert.deepEqual(untouched.allowed, { progress: ['not_applicable'], transition: ['not_applicable'] });
  // Work still on figure a and a turn without work both leave this issue off the revisit route.
  for (const work of [{ figureId: a, quoteId: quote(1) }, base.work]) {
    assert.equal(prepareVisualDecision({ participantV42: true, task: '共同命名', publicTurns: history(1), own, observationMemo,
      prior: memory, previousAttention: null }).decode(JSON.stringify({ ...base, work,
      movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) } })).evaluation, undefined);
  }
  // v42 C: a legacy issue without a saved recognition cannot show a current mismatch, so it is never a P2 target and the
  // boundary calls no B (the B rule "no exchange now takes priority over unrecorded" stays in the instruction below).
  const legacy = createTrialMemory({ newIssues: [{ id: 'tip', figures: [a], point: '先端', evidence: [quote(0)],
    gap: { origin: 'explicit', quoteId: quote(0), aspect: 'whole' } }] });
  const legacyBoundary = prepareVisualDecision({ participantV42: true, task: '共同命名', publicTurns: history(1), own, observationMemo,
    prior: legacy, previousAttention: null }).decode(JSON.stringify({ ...elsewhere, movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) } }));
  assert.equal(legacyBoundary.evaluation, undefined);
  // The B instruction states the same priority, so a gap or unrecorded basis without exchange is not read as comparable.
  const instruction = String(boundary.evaluation!.request.messages[0].content);
  assert.ok(instruction.includes('今回その論点のやり取りがない（now=not_recognized）場合は、basis が gap や unrecorded でも not_applicable とする。'));
});

test('A input is unchanged by saved recognitions; B alone gets them; C gets six items and the B/C history', async () => {
  const first = await run({ gaps: [gap(0, 'explicit')] }, 0, createTrialMemory());
  const id = first.memory.issues[0].id;
  const second = await run({ gaps: [gap(2, 'explicit', id, '先端の向きだけが違う')] }, 2, first.memory);
  const withoutRecord = JSON.parse(JSON.stringify(first.memory));
  delete withoutRecord.issues[0].latestRecognition;
  const control = await run({ gaps: [gap(2, 'explicit', id, '先端の向きだけが違う')] }, 2, withoutRecord);
  const [A, B, C] = second.calls;
  // A: byte-identical with or without the saved recognition, and never sees history, past B rows or prior records.
  assert.equal(sha(A), sha(control.calls[0]));
  assert.doesNotMatch(JSON.stringify(A.messages), /latestRecognition|priorRecognitions|lastAiAttempt|"evaluations"|"attempts"/u);
  assert.equal(A.messages[0].content, prompts.V42_RECOGNITION_INSTRUCTIONS);
  // B: system text, six rows, previous recognition and the full history of the issue.
  assert.equal(B.messages[0].content, prompts.V42_EVALUATION_INSTRUCTIONS);
  assert.deepEqual(material(control.B!).priorRecognitions[0].basis, 'unrecorded');
  const issue = material(B).issues[0];
  assert.deepEqual(Object.keys(issue), ['id', 'point', 'figures', 'gap', 'status', 'evidence', 'lastAiAttempt', 'evaluations', 'attempts', 'resolution']);
  assert.deepEqual(issue.lastAiAttempt, { kind: 'repair_now', turn: 2 });
  assert.equal(issue.evaluations.length, 1);
  assert.equal('latestRecognition' in issue, false);
  // C: six items per row, no previous recognitions, the same history fields.
  assert.equal(C.messages[0].content, prompts.V42_SELECTION_INSTRUCTIONS);
  const rows = material(C).evaluations as Row[];
  assert.deepEqual(Object.keys(rows[0]), ['id', 'progress', 'transition', 'partnerContinuation', 'continuation', 'benefitElsewhere', 'namingImpact']);
  assert.equal('priorRecognitions' in material(C), false);
  assert.deepEqual(Object.keys(material(C).issues[0]), Object.keys(issue));
  // Past B evaluations stay at most two and are paired with the AI action they followed.
  // Only B's six items and their pairing belong on the wire, even when an in-memory row carries other fields.
  const annotated = structuredClone(second.memory);
  const latest = annotated.issues[0].evaluations![1];
  Object.assign(latest, { privateNote: 'row-only' });
  Object.assign(latest.attempt!, { privateNote: 'attempt-only' });
  const third = await run({ gaps: [gap(3, 'explicit', id)] }, 3, annotated);
  for (const request of [third.B!, third.C!]) {
    assert.deepEqual(material(request).issues[0].evaluations, second.memory.issues[0].evaluations);
    assert.doesNotMatch(JSON.stringify(request.messages), /privateNote|row-only|attempt-only/u);
  }
  assert.deepEqual(material(third.B!).issues[0].evaluations.map((e: Row) => [e.turn, e.attempt]),
    [[1, null], [5, { kind: 'repair_now', turn: 2 }]]);
  assert.deepEqual(third.memory.issues[0].evaluations?.map(e => e.turn), [5, 7]);
});

// Restore the two blocks of definitions and the gap shape from 8c9c1508. Leave initiative, figurePass and work intact.
function beforePoint(request: VisualDecisionRequest) {
  const [system, ...rest] = request.messages;
  const field = '"point":' + JSON.stringify(prompts.V42_RECOGNITION_SHAPE.gaps[0].point) + ',';
  const content = String(system.content);
  assert.equal(content.split(field).length, 2);
  const lines = content.replace(field, '').split('\n');
  const definitions = lines.findIndex(line => line.startsWith('まず、相手の今回の発話と文脈、入力の issues から'));
  assert.ok(definitions >= 0 && lines[definitions + 4].startsWith('説明や見え方の違いは、'));
  lines.splice(definitions, 5,
    '認識の状態は次の三つに区分します。ずれなし：現在の相互理解に問題が認められない。まだ共同作業に必要な情報を得ていない通常の情報交換も含む。判断未確定：相手が提示した対象・特徴・見立てと自分の認識が一致するか食い違うか、現時点では判断できない。ずれあり：対象・特徴・見立て・呼び名について、相手の発話系列と自分の見え方や理解の食い違いが確認できる、または具体的な根拠から疑われる。',
    '食い違いを確認できないことだけを理由にずれなしとしない。通常の情報不足と判断未確定を区別する。普通の情報質問、名前の採否の質問、単にまだ聞いていない情報だけでは、ずれありや判断未確定としません。直接答えればよい問いと、相手との理解のずれを区別してください。',
    '明示的な否定がなくても、同じ対象と思っている候補や特徴の対応に具体的な食い違いがあれば、ずれの可能性として扱えます。自分側の画像と公開の根拠を挙げ、材料が省略されたことを不一致や解消の根拠にしないでください。');
  const gaps = lines.findIndex(line => line.startsWith('gaps には判断未確定とずれありの判定対象を記し'));
  assert.ok(gaps >= 0 && lines[gaps + 1].includes('point=null'));
  lines.splice(gaps, 2,
    'gaps には判断未確定とずれありの論点を記し、ずれなしは記さない。gaps[].gap は、ずれありのうち食い違いが確認できるものを explicit、具体的な根拠から疑われるものを suspected、判断未確定を undetermined とする。undetermined は認識のずれを認定したことを意味しない。discrepancy には差を推測で補わず、ずれありなら具体的な差を、判断未確定なら何の一致・食い違いが判断できないかを記す。普通の質問、まだ尋ねていない情報、相手の提示に基づかない自分だけの迷い、説明の途中の一言や相槌だけでは、新しい論点を起こさない。',
    '入力の issues にある未解決の論点について、今回の相手の発話が新しい情報を加えたり、説明を続けたりした場合は、existingIssueId にその論点の ID を指定して gaps に記し、gap の種類は公開対話の根拠から今回の時点の状態に更新する。論点の解消は下の status=resolved の条件に従う。待つか、答えるか、修復するかは後の段階で選ぶ。');
  return { ...request, messages: [{ ...system, content: lines.join('\n') }, ...rest] };
}

test('reversing the point change restores 8c9c1508 A, then reversing the B and C changes restores 1218996a', () => {
  // Same fixture as tests/v42-a-recognition.test.ts, with the seventh field in the saved B row as 1218996a wrote it.
  const texts = ['鳥に見えるけど、どう？', '鳥かあ、どうだろう。', 'あと、下の角が細くて、まだ続きがあるよ。'];
  const publicTurns = texts.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text }));
  const q1 = `q_1_0_${texts[0].length}` as const, q3 = `q_3_0_${texts[2].length}` as const;
  const oldRow = { progress: 'partial', transition: 'narrowed', partnerContinuation: 'high', ownExplanationChange: 'medium',
    continuation: 'unknown', benefitElsewhere: 'low', namingImpact: 'partly_hindered' };
  const prior = applyTrialUpdates(applyTrialUpdates(createTrialMemory({ newIssues: [{ id: 'beak', figures: [a], point: '鳥の見立て',
    evidence: [q1], gap: { origin: 'suspected', gapLabel: 'undetermined', quoteId: q1, aspect: 'whole' } }] }),
  { evaluations: [{ id: 'beak', turn: 1, ...oldRow } as unknown as V42Evaluation & { turn: number }] }),
  { attempts: [{ issueId: 'beak', attempt: { id: 'beak@2', turn: 2, kind: 'hold', origin: { kind: 'ai' }, evidence: [q1] } }] });
  const fixture = { ...base, gaps: [{ existingIssueId: 'beak', point: null, quoteId: q3, figures: [a], correctReferent: false, aspect: 'whole',
    gap: 'undetermined', ownView: '角が二つ', partnerView: '鳥に見える', discrepancy: '見立てをまだ判断できない', evidence: [q3],
    action: 'hold', origin: 'ai', originQuoteId: null, actual: 'unknown', continueHere: 'yes', benefitElsewhere: 'no' }] };
  const A = prepareVisualDecision({ task: '共同命名', publicTurns, own, observationMemo, prior, previousAttention: null, participantV42: true });
  assert.equal(sha(historicalRequest(A.request)), 'f91c1167d05e483d531d7e10ae9ada557519e37de069005e59d0affdbe0d0809');
  assert.equal(sha(historicalRequest(beforePoint(A.request))), '3c2c3a52028f7ebddf411018a1da3a1380e3659409113475d8eafab0bc843bd7');
  const evaluated = A.decode(JSON.stringify(stagedDecision(A.request, fixture))).evaluation!;
  const B = structuredClone(evaluated.request) as Row;
  const C = structuredClone(evaluated.decode(JSON.stringify({ evaluations: [{ id: 'beak', ...evaluation, transition: 'unknown' }] })).request) as Row;
  const edit = (request: Row, key: string, change: (part: Row) => void) => {
    request.messages = request.messages.map((m: Row) => {
      if (typeof m.content !== 'string' || !m.content.startsWith('{')) return m;
      const part = JSON.parse(m.content);
      if (!(key in part)) return m;
      change(part);
      return { ...m, content: JSON.stringify(part) };
    });
  };
  // The saved 1218996a row still holds the seventh field in memory; neither B nor C receives it.
  for (const request of [B, C]) {
    assert.doesNotMatch(JSON.stringify(request), /ownExplanationChange/u);
    edit(request, 'recognized', ({ recognized }) => {
      assert.deepEqual(recognized.gaps.map((g: Row) => [g.id, g.point]), [['beak', '鳥の見立て']]);
      delete recognized.gaps[0].point;
    });
  }
  assert.equal(sha(historicalRequest(B)), '908d2ae616ded372238bc617e8ed573ec4aeae8941737770cd87534bed701161');
  assert.equal(sha(historicalRequest(C)), '993b10f2a67fff90ee6865ca7ef6f5619cd9668559b663ee8295ff1132f7b87a');
  const restoreSaved = (part: Row) => { part.issues = part.issues.map((issue: Row) => issue.id !== 'beak' ? issue
    : { ...issue, evaluations: [{ id: 'beak', turn: 1, ...oldRow, attempt: issue.evaluations[0].attempt }] }); };
  const fieldsNow = 'partnerContinuation（相手の補足）、continuation（継続）';
  const fieldsBefore = 'partnerContinuation（相手の補足）、ownExplanationChange（自分の説明変更）、continuation（継続）';
  // B: the 1218996a instruction (rebuilt and pinned in v42-instructions.test.ts) and no priorRecognitions.
  const lines = B.messages[0].content.split('\n') as string[];
  const added = lines.findIndex(line => line.startsWith('progress は今回のやり取りで相互理解が進んだか'));
  lines[lines.findIndex(line => line.startsWith('あなたは同じ参加者の進展状況と見込みを評価する段階です。'))] =
    'あなたは同じ参加者の進展状況と見込みを評価する段階です。公開対話と認定済みの内容（recognized）から evaluate の各論点について以下の7項目に独立に答えてください。各 ID に一行ずつ出し、方略選択や発話生成は行いません。';
  lines.splice(added, 3, 'issues の lastAiAttempt はその論点で最後に実行した AI の対応と手番です。その対応と今回の返答を対にして実際の進展とずれの推移を評価してください。過去の evaluations はその時点の評価です。undetermined は認識のずれを認定していない論点です。');
  B.messages[0].content = lines.join('\n').replace(prompts.V42_EVALUATION_QUESTIONS, () => prompts.V42_QUESTIONS).replace(fieldsNow, fieldsBefore)
    .replace('"partnerContinuation":"high|medium|low|unknown",', '"partnerContinuation":"high|medium|low|unknown","ownExplanationChange":"high|medium|low|unknown",');
  edit(B, 'priorRecognitions', part => { delete part.priorRecognitions; });
  edit(B, 'issues', restoreSaved);
  assert.equal(sha(historicalRequest(B)), '4da82afe4b224052cf9156ba4d6ac5ddabb603963c2c06e11f995f1e77d10b67');
  // C: without the v42 C candidate parts (tests/support/v42-staged-decision.ts), then the 1218996a field list and the
  // seven-item row 1218996a's fixture would have produced.
  Object.assign(C, withoutV42CCandidates(C as VisualDecisionRequest, prompts.V42_SELECTION_CANDIDATE_LINES,
    JSON.stringify(prompts.V42_SELECTION_SHAPE)));
  C.messages[0].content = C.messages[0].content.replace(fieldsNow, fieldsBefore);
  edit(C, 'evaluations', part => { part.evaluations = [{ id: 'beak', ...oldRow }]; });
  edit(C, 'issues', restoreSaved);
  assert.equal(sha(historicalRequest(C)), 'b441e5ca0950b8e7b3f5cc9f34f3e25fd482873d0d6aa68d4ce064d170c96469');
});

test("B's allowed values come from A's original gap kind and target; an empty target or a new undetermined allows only unknown", () => {
  const saved = (figures: readonly string[]) => ({ issueId: 'tip', turn: 1, gap: 'explicit' as const, status: 'open' as const, figures,
    quoteId: quote(0), evidence: [quote(0)], ownView: '下向き', partnerView: '上向き', discrepancy: '向きが違う' });
  const memory = (figures: readonly string[]) => applyTrialUpdates(createTrialMemory({ newIssues: [{ id: 'tip', figures, point: '先端',
    evidence: [quote(0)], gap: { origin: 'explicit', quoteId: quote(0), aspect: 'whole', ...(!figures.length && { targetUncertain: true as const }) } }] }),
  { recognitions: [saved(figures)] });
  const evaluate = (prior: TrialMemory, row: Row) => prepareVisualDecision({ participantV42: true, task: '共同命名', publicTurns: history(1),
    own, observationMemo, prior, previousAttention: null }).decode(JSON.stringify({ ...base, gaps: [row] })).evaluation!;
  // A now leaves the same issue undetermined. The plan turns it into suspected; B still sees A's undetermined.
  const undetermined = evaluate(memory([a]), gap(1, 'undetermined', 'tip'));
  const [u] = stageRows<V42PriorRecognition>(undetermined.request.messages, 'priorRecognitions');
  assert.deepEqual([u.basis, u.now, u.allowed.transition], ['now_undetermined', 'undetermined', ['unknown']]);
  // The issue never had a target, and A still names none: the empty sets are not the same target.
  const untargeted = evaluate(memory([]), gap(1, 'explicit', 'tip', '向きが違う', []));
  const [t] = stageRows<V42PriorRecognition>(untargeted.request.messages, 'priorRecognitions');
  assert.deepEqual([t.basis, t.now, t.allowed.transition], ['target_unconfirmed', 'explicit', ['unknown']]);
  for (const B of [undetermined, untargeted]) {
    const row = { id: 'tip', ...evaluation, progress: 'advanced', transition: 'unknown' };
    assert.ok(B.decode(JSON.stringify({ evaluations: [row] })).request);
    for (const transition of ['narrowed', 'unchanged', 'widened', 'not_applicable']) {
      const error = (() => { try { B.decode(JSON.stringify({ evaluations: [{ ...row, transition }] })); } catch (e) { return e; } })();
      // The repair names only allowed; it never steers an unknown-only row to not_applicable.
      const hint = visualDecisionRepairHint(error) ?? '';
      assert.match(hint, /allowed の値だけから選んでください。allowed に値が一つしかなければ、その値を使ってください。/u, transition);
      assert.doesNotMatch(hint, /not_applicable|unknown/u, transition);
    }
  }
});

test('a public history over 36,000 characters reaches B in full with every previous recognition and its quotes', () => {
  const long = Array.from({ length: 160 }, (_, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const,
    text: (i % 2 ? 'そうかも。' : `先端の向きの話${i}。`).padEnd(240, '細い角が続いている。') }));
  long.push({ turn: 161, speaker: 'human', text: '最初に言った先端は、やっぱり下じゃなくて上向きだと思う。' });
  const q = (turn: number) => `q_${turn}_0_${long[turn - 1].text.length}` as const;
  const prior = applyTrialUpdates(createTrialMemory({ newIssues: [{ id: 'tip', figures: [a], point: '先端', evidence: [q(1)],
    gap: { origin: 'explicit', quoteId: q(1), aspect: 'whole' } }] }),
  { recognitions: [{ issueId: 'tip', turn: 3, gap: 'explicit', status: 'open', figures: [a], quoteId: q(3), evidence: [q(1), q(3)],
    ownView: '下向き', partnerView: '上向き', discrepancy: '先端の向きが違う' }] });
  const A = prepareVisualDecision({ participantV42: true, task: '共同命名', publicTurns: long, own, observationMemo, prior, previousAttention: null });
  const now = { ...gap(0, 'explicit', 'tip'), quoteId: q(161), evidence: [q(161)] };
  const B = A.decode(JSON.stringify(stagedDecision(A.request, { ...base, gaps: [now] }))).evaluation!.request;
  assert.equal(B.inputBudget, null);
  assert.equal(B.inputFailure, undefined);
  const wire = B.messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n');
  assert.ok(wire.length > 36_000);
  for (const { text } of long) assert.ok(wire.includes(JSON.stringify(text)), text.slice(0, 12));
  const [row] = stageRows<V42PriorRecognition>(B.messages, 'priorRecognitions');
  assert.deepEqual([row.basis, row.previous?.turn, row.allowed.transition], ['gap', 3, comparable]);
  assert.ok(wire.includes(JSON.stringify(q(161))));
  for (const id of [q(1), q(3), q(161)]) assert.ok(wire.includes(JSON.stringify(long[Number(id.split('_')[1]) - 1].text)), id);
});
