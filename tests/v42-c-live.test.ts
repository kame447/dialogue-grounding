import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { C_LIMITS, cPlanSha256, isCRequest, outcome, prepareCCases, runCCases, selectedCCases } from '../dialogue-model/runtime/diagnostics/v41-validation/c-live.ts';
import type { Send } from '../dialogue-model/runtime/diagnostics/v41-validation/b-live.ts';
import { cCases, cSelection } from '../dialogue-model/runtime/diagnostics/v41-validation/c-scenes.ts';
import { prepareVisualDecision } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { V42Candidates, VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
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

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Restore only the changed handover guidance and the newly offered aspect move in the one affected case.
function beforeFix1(id: string, messages: Messages) {
  const [system, payload] = messages;
  const now = '今の作業を続けるときも、任された新しい未命名図形へ進むときも movement は stay（figureId・issueId・aspect は null、choose は none。新しい図形へ進むときだけ ai でもよい）。advance は carry する論点と同じ図形の独立した別の側面へ移ること、';
  const before = 'movement の stay は任された次の作業（新しい未命名図形）へ進むこと、';
  assert.equal(String(system.content).split(now).length, 2, id);
  const oldSystem = { ...system, content: String(system.content).replace(now, before) };
  if (id !== 'ccase-handover') return [oldSystem, payload];
  const state = JSON.parse(String(payload.content));
  const { movement } = state.candidates;
  assert.deepEqual(movement.kinds, ['stay', 'advance', 'revisit']);
  assert.deepEqual(movement.aspects, [{ issueId: 'tip', figureId: 's-1001', aspects: ['contrast', 'orientation', 'naming'] }]);
  movement.kinds = ['stay', 'revisit'];
  delete movement.aspects;
  return [oldSystem, { ...payload, content: JSON.stringify(state) }];
}

const planBeforeFix1 = (prepared: ReturnType<typeof prepareCCases>) => sha(prepared.map(({ c, request }) =>
  ({ id: c.id, repeats: c.repeats, messages: beforeFix1(c.id, request.messages) })));

test('each C choice resolves to the right point and reversing the handover and point changes restores the frozen requests', () => {
  const prepared = prepareCCases(selectedCCases());
  assert.equal(cPlanSha256(prepared), '738e9a2fa11945f46916ff72bf75c2fefe4665d58972da6e3d15e6c3e1eabe86');
  assert.equal(planBeforeFix1(prepared), '1b99a3c01b91088e63c5e19d7c7c60109a67f66697fcd568cbabbcd87032e1f9');
  const unchanged: string[] = [];
  const restored = prepared.map(({ c, request, messagesSha256, requestSha256 }) => {
    const { messages } = request;
    assert.equal(messagesSha256, sha(messages));
    assert.equal(requestSha256, sha({ purpose: 'dialogue_turn', messages }));
    assert.equal(messages.length, 2);
    const [system, payload] = messages;
    const state = JSON.parse(String(payload.content));
    const saved = new Map(c.prior.issues.map(issue => [issue.id, issue.point]));
    const current = new Map<string, string>();
    const gaps = c.response.gaps as { existingIssueId: string | null; point: string | null }[];
    assert.equal(state.recognized.gaps.length, gaps.length, c.id);
    gaps.forEach(({ existingIssueId, point }, i) => {
      const recognized = state.recognized.gaps[i];
      if (existingIssueId !== null) {
        assert.equal(point, null);
        assert.equal(recognized.id, existingIssueId);
      }
      const expected = existingIssueId === null ? point : saved.get(existingIssueId);
      assert.ok(expected);
      assert.equal(recognized.point, expected, c.id);
      current.set(recognized.id, expected);
      delete recognized.point;
    });
    const { handling, movement } = state.candidates as V42Candidates;
    assert.deepEqual(handling.map(h => h.id), state.decide);
    for (const id of state.decide) assert.ok(current.has(id), c.id);
    for (const row of [...movement.newFigure ?? [], ...movement.aspects ?? []]) {
      assert.ok(state.decide.includes(row.issueId) && current.has(row.issueId), c.id);
    }
    for (const id of state.revisitCandidates) {
      assert.ok(saved.has(id), c.id);
      assert.equal(state.issues.find((issue: { id: string }) => issue.id === id)?.point, saved.get(id), c.id);
    }
    for (const id of movement.revisit) assert.ok(state.revisitCandidates.includes(id) && state.evaluate.includes(id), c.id);
    if (!gaps.length) unchanged.push(c.id);
    return { id: c.id, repeats: c.repeats, messages: beforeFix1(c.id, [system, { ...payload, content: JSON.stringify(state) }]) };
  });
  assert.deepEqual(unchanged, ['ccase-figure-pass', 'ccase-boundary-p2']);
  // Original C-only run at 1152f90f, in case order. Keep the plan and initial RPC digests independent of private logs.
  assert.equal(sha(restored), '84854132cdcf6f077571331e073e4282bca9b6f8b0b7685d0ad424038e35c590');
  assert.equal(sha(restored.map(({ messages }) => sha({ purpose: 'dialogue_turn', messages }))),
    '7caa174045b16200741836b92f58c4f9e6e1a5d4610bce6c08cb2fd044286df7');
});

test('P3 contrasts are opt-in and keep both hold and gather available on the first and repeated decision', () => {
  const ids = ['ccase-p3-new-high', 'ccase-p3-new-cue', 'ccase-p3-new-cue-high', 'ccase-p3-repeat-cue'];
  const contrasts = prepareCCases(selectedCCases([...ids].reverse().join(',')));
  assert.deepEqual(contrasts.map(p => p.c.id), ids);
  assert.equal(cPlanSha256(contrasts), '9bfcebb7c2b48bf4dd4181f3f906fcaeb0a4418bcf4c94d47590f7acc9edecdb');
  assert.equal(planBeforeFix1(contrasts), 'fbc71ce6963cee5d9e08adc7caf8b9a12de4b06ce7b3fcdf9c90b3a97306cec0');
  for (const list of ['', 'unknown', [ids[0], ids[0]].join(',')]) {
    assert.throws(() => selectedCCases(list), /unknown_or_duplicate_case/);
  }
  const controls = prepareCCases(selectedCCases('ccase-p3-new,ccase-p3-repeat'));
  for (const { c, selection, request } of [...controls, ...contrasts]) {
    const repeat = c.id.startsWith('ccase-p3-repeat');
    const control = controls[Number(repeat)].c;
    const state = JSON.parse(String(request.messages[1].content));
    const [id] = state.decide;
    assert.equal(c.repeats, 3);
    assert.deepEqual(c.publicTurns.slice(0, -1), control.publicTurns.slice(0, -1));
    assert.equal(c.publicTurns.at(-1)!.text, control.publicTurns.at(-1)!.text +
      (c.id.includes('-cue') ? 'あ、もう一つ分かりやすい特徴を見つけた！' : ''));
    assert.deepEqual(c.offered, control.offered);
    assert.equal(state.candidates.handling[0].previousAiHold, repeat);
    assert.equal(state.evaluations[0].partnerContinuation, repeat || c.id.endsWith('-high') ? 'high' : 'medium');
    assert.equal(state.evaluations[0].progress, repeat ? 'partial' : 'none');
    for (const action of ['hold', 'gather']) {
      const decision = selection.decode(JSON.stringify({ handling: [{ id, action }], movement: stay }));
      const { projection } = outcome(decision);
      assert.deepEqual(projection['bypass-enabled'].issues, [[id, action]]);
      assert.deepEqual(projection['repair-first'].issues, [[id, 'gather']]);
      assert.equal(projection['repair-first'].changes, Number(action === 'hold'));
    }
  }
});

test('A and B requests are refused; only the C instruction with text material is sent', () => {
  const c = cCases()[0];
  const { own, observationMemo } = mechanismBoard();
  const A = prepareVisualDecision({ participantV42: true, task: TASK, publicTurns: c.publicTurns, own, observationMemo, prior: c.prior,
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
