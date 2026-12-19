import assert from 'node:assert/strict';
import test from 'node:test';
import { A_LIMITS, aCases, aRecognition, isARequest, prepareACases, runACases } from '../dialogue-model/runtime/diagnostics/v41-validation/a-live.ts';
import type { Send } from '../dialogue-model/runtime/diagnostics/v41-validation/b-live.ts';
import { cCases, cSelection } from '../dialogue-model/runtime/diagnostics/v41-validation/c-scenes.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';

type Messages = VisualDecisionRequest['messages'];
const counters = (calls: { n: number }) => ({ calls: () => calls.n, output: () => 0 });
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const last = (messages: Messages) => {
  const text = messages.find(m => typeof m.content === 'string' && m.content.includes('"publicTurns"'))!.content as string;
  // The whole current human utterance is the first currentHuman quote.
  return (JSON.parse(text) as { currentHuman: { id: string }[] }).currentHuman[0].id;
};
/** A minimal valid A answer with the given work figure. */
const answer = (messages: Messages, figureId: string | null, center = 's-1001') => JSON.stringify({
  target: { figures: [center], center, comparisonFigures: [] }, references: [], observations: [], replies: [], naming: [],
  proposeNamesFor: [], parentCoverage: [], gaps: [], movement: stay, initiative: { lead: 'unknown', quoteIds: [] },
  figurePass: { figures: [], quoteId: null }, work: { figureId, quoteId: figureId && last(messages) }, close: 'continue' });

test('the fixed A cases are checked before any call: A only, no oracle, within the budget', () => {
  const prepared = prepareACases();
  assert.equal(prepared.length, 11);
  assert.ok(prepared.reduce((n, p) => n + p.c.repeats * 2, 0) <= A_LIMITS.calls);
  for (const p of prepared) {
    assert.ok(isARequest(p.request.messages), p.c.id);
    const wire = p.request.messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n');
    assert.ok(wire.includes(JSON.stringify(p.c.publicTurns.at(-1)!.text)), p.c.id);
    assert.doesNotMatch(wire, /acase-|"expected"|"note"/u);
  }
  assert.deepEqual(aCases().map(c => c.expected), ['s-1001', null, null, null, null, 's-1001', null, 's-1001', 's-1003', 's-1002', 'open']);
  // C (and so B) requests are refused.
  assert.equal(isARequest(cSelection(cCases()[0]).request!.messages), false);
});

test('a rejected A answer gets the one production repair; the work figure is scored against the oracle', async () => {
  const prepared = prepareACases().filter(p => ['acase-proposal', 'acase-new-start', 'acase-question-other'].includes(p.c.id));
  const calls = { n: 0 }, sent: Messages[] = [];
  // The first answer to each case is not JSON; the repaired answer recognizes work on the left figure.
  const send: Send = async messages => {
    sent.push(messages);
    return { text: calls.n++ % 2 ? answer(messages, 's-1001') : 'not json', usage: { inputTokens: 100, outputTokens: 10 } };
  };
  const rows: any[] = [];
  const summary = await runACases(prepared, send, (_, row) => rows.push(row), counters(calls), { ...A_LIMITS, calls: 18 });
  assert.deepEqual([summary.calls, summary.accepted, summary.repaired, summary.failed, summary.met, summary.unmet, summary.open],
    [18, 9, 9, 0, 0, 6, 3]);
  assert.ok(sent.every(isARequest));
  assert.deepEqual(rows.slice(0, 3).map(r => [r.case, r.work.figureId, r.met]),
    [['acase-proposal', 's-1001', false], ['acase-new-start', 's-1001', false], ['acase-question-other', 's-1001', null]]);
  // A null work on the proposal case meets the oracle.
  const proposal = prepareACases().find(p => p.c.id === 'acase-proposal')!;
  const ok = await runACases([proposal], async m => ({ text: answer(m, null), usage: { inputTokens: 1, outputTokens: 1 } }), () => {},
    counters({ n: 0 }), { ...A_LIMITS, calls: 3 });
  assert.deepEqual([ok.met, ok.unmet], [3, 0]);
  await assert.rejects(runACases(prepared, send, () => {}, counters({ n: A_LIMITS.calls })), /call_budget/);
  assert.equal(typeof aRecognition, 'function');
});
