import assert from 'node:assert/strict';
import test from 'node:test';
import { C_LIMITS, isCRequest, outcome, prepareCCases, runCCases } from '../dialogue-model/runtime/diagnostics/v41-validation/c-live.ts';
import type { Send } from '../dialogue-model/runtime/diagnostics/v41-validation/b-live.ts';
import { cCases, cSelection } from '../dialogue-model/runtime/diagnostics/v41-validation/c-scenes.ts';
import { prepareVisualDecision } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { mechanismBoard, TASK } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';

type Messages = VisualDecisionRequest['messages'];
const counters = (calls: { n: number }) => ({ calls: () => calls.n, output: () => 0 });
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };

test('the fixed C cases are checked before any call: C only, the intended candidates, no oracle, within the budget', () => {
  const prepared = prepareCCases();
  assert.equal(prepared.length, 12);
  assert.ok(prepared.reduce((n, p) => n + p.c.repeats, 0) <= C_LIMITS.calls);
  for (const p of prepared) {
    assert.ok(isCRequest(p.request.messages), p.c.id);
    const wire = p.request.messages.map(m => m.content as string).join('\n');
    for (const { text } of p.c.publicTurns) assert.ok(wire.includes(JSON.stringify(text)), p.c.id);
    assert.doesNotMatch(wire, /ccase-|"offered"|"note"/u);
  }
  // A case whose program-built candidates differ from the agreed ones stops before any call.
  const [first] = cCases();
  assert.throws(() => prepareCCases([{ ...first, offered: { ...first.offered, kinds: ['stay'] } }]), /case_mismatch/);
});

test('A and B requests are refused; only the C instruction with text material is sent', () => {
  const c = cCases()[0];
  const { own, observationMemo } = mechanismBoard();
  const A = prepareVisualDecision({ participantV41: true, task: TASK, publicTurns: c.publicTurns, own, observationMemo, prior: c.prior,
    previousAttention: c.focus });
  assert.equal(isCRequest(A.request.messages), false);
  assert.equal(isCRequest(A.decode(JSON.stringify(c.response)).evaluation!.request.messages), false);
  assert.equal(isCRequest(cSelection(c).request!.messages), true);
});

test('a rejected answer gets the one production repair; accepted choices are projected into both conditions', async () => {
  const prepared = prepareCCases().filter(p => p.c.id === 'ccase-p1-or-p4');
  const sent: Messages[] = [];
  const calls = { n: 0 };
  // The first answer picks hold, which is not offered for an ordinary gap; the repair answers P4 to another figure.
  const answers = [{ handling: [{ id: 'tip', action: 'hold' }], movement: stay },
    { handling: [{ id: 'tip', action: 'carry' }], movement: { ...stay, kind: 'advance', choose: 'ai' } }];
  const send: Send = async messages => {
    sent.push(messages);
    return { text: JSON.stringify(answers[calls.n++ % 2]), usage: { inputTokens: 100, outputTokens: 10 } };
  };
  const rows: any[] = [];
  const summary = await runCCases(prepared, send, (_, row) => rows.push(row), counters(calls), { ...C_LIMITS, calls: 6 });
  assert.equal(sent.length, 6);
  assert.deepEqual([summary.calls, summary.accepted, summary.repaired, summary.failed], [6, 3, 3, 0]);
  assert.match(String(sent[1].at(-1)!.content), /candidates/u);
  const [row] = rows;
  assert.deepEqual(row.choice, { handling: [['tip', 'carry']], movement: 'advance', to: 'ai_choice:s-1002,s-1003' });
  // The AI's P4 is refused under repair-first: only the move it needed disappears.
  assert.deepEqual([row.projection['bypass-enabled'].root, row.projection['repair-first'].root, row.projection['repair-first'].changes],
    ['advance', 'stay', 1]);
  // The call budget stops the run instead of sending an extra call.
  await assert.rejects(runCCases(prepared, send, () => {}, counters({ n: C_LIMITS.calls })), /call_budget/);
  assert.equal(typeof outcome, 'function');
});
