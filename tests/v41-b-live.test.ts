import assert from 'node:assert/strict';
import test from 'node:test';
import { B_LIMITS, isBRequest, materialRows, prepareBCases, runBCases, type Send } from '../dialogue-model/runtime/diagnostics/v41-validation/b-live.ts';
import { bCases } from '../dialogue-model/runtime/diagnostics/v41-validation/b-scenes.ts';
import { prepareVisualDecision } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { V41PriorRecognition, VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { mechanismBoard, TASK, VALIDATION_SLOTS } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';

type Messages = VisualDecisionRequest['messages'];
const six = { partnerContinuation: 'medium', continuation: 'medium', benefitElsewhere: 'low', namingImpact: 'partly_hindered' };
/** A mock B that answers each case with its fixed expectation (no network). */
function answer(messages: Messages, override: Record<string, string> = {}) {
  const [row] = materialRows<V41PriorRecognition>(messages, 'priorRecognitions');
  const c = bCases().find(c => c.expected.basis === row.basis && JSON.stringify(c.expected.allowedTransition) === JSON.stringify(row.allowed.transition))!;
  return JSON.stringify({ evaluations: [{ id: row.id, progress: c.expected.progress?.[0] ?? 'partial', transition: c.expected.transition, ...six, ...override }] });
}
const counters = (calls: { n: number }, output = 0) => ({ calls: () => calls.n, output: () => output });

test('the fixed cases are checked before any call: B only, offered cases as agreed, full history, no oracle', () => {
  const prepared = prepareBCases();
  assert.equal(prepared.length, 11);
  assert.equal(prepared.reduce((n, p) => n + p.c.repeats, 0), 22);
  assert.ok(22 <= B_LIMITS.calls);
  assert.deepEqual(new Set(prepared.map(p => p.c.expected.basis)), new Set(['gap', 'now_undetermined', 'undetermined', 'new_issue',
    'target_unconfirmed', 'different_target', 'unrecorded']));
  for (const p of prepared) {
    assert.ok(isBRequest(p.request.messages), p.c.id);
    assert.equal(p.request.inputFailure, undefined);
    const wire = p.request.messages.map(m => m.content as string).join('\n');
    for (const { text } of p.c.publicTurns) assert.ok(wire.includes(JSON.stringify(text)), p.c.id);
    assert.doesNotMatch(wire, /bcase-|"expected"/u);
    const [left, middle] = VALIDATION_SLOTS;
    const center = p.c.id === 'bcase-target-unconfirmed' ? null :
      ['bcase-new-issue', 'bcase-different-target'].includes(p.c.id) ? middle : left;
    const target = { figures: center ? [center] : [], center, comparisonFigures: [] };
    assert.deepEqual(p.c.response.target, target, p.c.id);
    assert.ok(wire.includes(JSON.stringify(target)), p.c.id);
    const [gap] = p.c.response.gaps as { existingIssueId: string | null; point: string | null; quoteId: string }[];
    assert.deepEqual(p.c.response.work, { figureId: center, quoteId: center ? gap.quoteId : null }, p.c.id);
    const fresh = p.c.id === 'bcase-new-issue';
    const point = fresh ? '真ん中の図形の下辺は平らか' : '上の先端の向き';
    assert.deepEqual([gap.existingIssueId, gap.point], fresh ? [null, point] : ['tip', null], p.c.id);
    assert.ok(wire.includes(`"existingIssueId":${JSON.stringify(gap.existingIssueId)},"point":${JSON.stringify(point)},"quoteId"`), p.c.id);
  }
  assert.ok(prepared.find(p => p.c.id === 'bcase-long-history-narrowed')!.publicTurnsChars > 36_000);
});

test('A and C requests are refused; only the B instruction with text material is sent', () => {
  const c = bCases()[0];
  const { own, observationMemo } = mechanismBoard();
  const A = prepareVisualDecision({ participantV41: true, task: TASK, publicTurns: c.publicTurns, own, observationMemo, prior: c.prior, previousAttention: null });
  assert.equal(isBRequest(A.request.messages), false);
  const B = A.decode(JSON.stringify(c.response)).evaluation!;
  assert.equal(isBRequest(B.request.messages), true);
  const C = B.decode(answer(B.request.messages)).request!;
  assert.equal(isBRequest(C.messages), false);
});

test('a rejected answer gets the one production repair with its hint; matches are counted against the fixed expectation', async () => {
  const prepared = prepareBCases();
  const sent: Messages[] = [];
  const calls = { n: 0 };
  let first = true;
  const send: Send = async messages => {
    sent.push(messages); calls.n++;
    // The first answer uses a value outside allowed; the repair must say so.
    const text = first ? answer(messages, { transition: 'widened', progress: 'advanced' }) : answer(messages);
    first = false;
    return { text, usage: { inputTokens: 100, outputTokens: 10 } };
  };
  const rows: any[] = [];
  const summary = await runBCases(prepared.filter(p => p.c.id === 'bcase-gap-to-undetermined'), send, (_, row) => rows.push(row), counters(calls));
  assert.equal(summary.calls, 3);
  assert.equal(sent.length, 3);
  assert.match(String(sent[1].at(-1)!.content), /6項目すべてを指定の選択肢で作り直してください。\n.*allowed/u);
  // This row allows only unknown; the repair must not point it to not_applicable.
  assert.doesNotMatch(String(sent[1].at(-1)!.content), /not_applicable/u);
  assert.equal(sent[2].length, sent[0].length);
  assert.deepEqual(rows.map(r => [r.repeat, r.attempts.length, r.transitionMatch]), [[1, 2, true], [2, 1, true]]);
});

test('the runner stops before a call that would exceed the call or output budget', async () => {
  const prepared = prepareBCases().slice(0, 1);
  const send: Send = async messages => ({ text: answer(messages), usage: { inputTokens: 1, outputTokens: 1 } });
  await assert.rejects(runBCases(prepared, send, () => {}, counters({ n: B_LIMITS.calls })), /call_budget/u);
  await assert.rejects(runBCases(prepared, send, () => {}, counters({ n: 0 }, B_LIMITS.output - B_LIMITS.outputReserve + 1)), /output_budget_next/u);
});
