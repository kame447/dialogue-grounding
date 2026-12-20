import assert from 'node:assert/strict';
import test from 'node:test';
import { cCases, cSelection, offeredOf } from '../dialogue-model/runtime/diagnostics/v41-validation/c-scenes.ts';
import { selectWithJev, type JevQuestion } from '../dialogue-model/runtime/diagnostics/v41-validation/jev-selection.ts';
import { projectExecution } from '../dialogue-model/runtime/jev-strategy-trial/intervention.ts';
import { V42_AGREED_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';

const scene = (id: string) => cCases().find(c => c.id === 'ccase-' + id)!;
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' };
const contrast = { ...stay, kind: 'advance', figureId: 's-1001', aspect: 'contrast' };
const answer = (movement: object, action = 'carry') => JSON.stringify({ handling: [{ id: 'tip', action }], movement });
const outside = { message: 'invalid_v42_selection:outside_candidates' };

// Change only the handover and the corresponding public evidence. No partner-led carry or figure pass.
function delegatedLastFigure() {
  const c = scene('last-figure');
  const publicTurns = structuredClone(c.publicTurns);
  const current = publicTurns.at(-1)!;
  current.text += '次に何を確かめるかは任せるよ。';
  const quoteId = 'q_7_0_' + current.text.length;
  const gaps = (c.response.gaps as object[]).map(gap => ({ ...gap, quoteId, evidence: [quoteId] }));
  const response = { ...c.response, gaps, work: { figureId: 's-1001', quoteId },
    movement: { ...stay, kind: 'human', choose: 'ai', quoteId } };
  return cSelection({ ...c, publicTurns, response });
}

test('A03: handing over the last figure keeps the same independent P4 aspects as an ordinary AI choice', () => {
  const last = scene('last-figure');
  assert.deepEqual(offeredOf(cSelection(last)), last.offered);
  assert.deepEqual(offeredOf(delegatedLastFigure()), last.offered);
});

test('A03: only the AI carry and the dependent aspect move are withdrawn, never the delegation', () => {
  const C = delegatedLastFigure();
  const { plan } = C.decode(answer(contrast)).selected;
  assert.deepEqual(plan.root, { kind: 'advance', destination: { kind: 'aspect', figureId: 's-1001', aspect: 'contrast' } });
  assert.equal(plan.handover?.leadAfter, 'ai');
  assert.equal(plan.handover?.destinationChooser, 'ai');
  assert.deepEqual(plan.handover?.moveRequest.leave, []);
  assert.deepEqual(plan.requests.direction, { kind: 'advance', quoteId: plan.handover?.quoteId,
    initiator: 'human', requestedWork: { kind: 'delegate_to_ai' } });
  for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
    const { execution, changes } = projectExecution(plan, strategy, { manipulation: 'p3_p4' });
    assert.deepEqual(execution.requestDirection, plan.requests.direction);
    assert.deepEqual(execution.handover, plan.handover);
    assert.deepEqual([execution.root, execution.arrival, execution.issues[0].action.kind, changes.length],
      strategy === 'bypass-enabled' ? [plan.root, { kind: 'work' }, 'carry', 0] : [{ kind: 'stay' }, null, 'repair_now', 1]);
  }
  assert.throws(() => C.decode(answer({ ...contrast, aspect: 'orientation' })), outside);
  assert.throws(() => C.decode(answer(stay)), /invalid_v42_selection:no_remaining_figure/);
});

test('A03: a delegated new figure still uses stay, and explicit departures offer no independent aspect', () => {
  const C = cSelection(scene('handover'));
  assert.throws(() => C.decode(answer({ ...stay, kind: 'advance', choose: 'ai' })), outside);
  for (const id of ['explicit-leave', 'figure-pass']) {
    const c = scene(id), kept = cSelection(c);
    assert.deepEqual(offeredOf(kept), c.offered);
    assert.throws(() => kept.decode(JSON.stringify({ handling: [], movement: contrast })), outside);
  }
});

test('A03: Jev can choose the delegated aspect and still distinguishes delegated and ordinary new figures', async () => {
  const model = 'typesafe/jev-1.14-20261014';
  const lines = V42_AGREED_INSTRUCTIONS.split('\n').concat(Array.from({ length: 62 }, (_, i) => 'excluded_line_' + (129 + i)));
  for (const [C, choice, expected, root] of [
    [delegatedLastFigure(), 'aspect_2', contrast, 'advance'],
    [cSelection(scene('handover')), 'stay', stay, 'human'],
    [cSelection(scene('p1-or-p4')), 'stay', { ...stay, kind: 'advance', choose: 'ai' }, 'advance'],
  ] as const) {
    const proxy = { async participantUsageChoices(payload: unknown) {
      const { questions } = payload as { questions: Record<string, JevQuestion> };
      const answers = Object.fromEntries(Object.entries(questions).map(([key, q]) => {
        const labels = Object.keys(q.criteria);
        return [key, { type: 'choice', choice: key === 'movement' ? choice : 'carry',
          probabilities: Object.fromEntries(labels.map(label => [label, 1 / labels.length])) }];
      }));
      return { status: 200, data: { id: 'gen-test', model, answers } };
    } };
    const result = await selectWithJev(proxy, model, C.request!.messages, { lines, check() {}, write() {} });
    assert.ok('text' in result, choice);
    assert.deepEqual(JSON.parse(result.text).movement, expected);
    assert.equal(C.decode(result.text).selected.plan.root.kind, root);
  }
});

test('A05: delegated stay rejects a second destination, including a real revisit target, a bogus ID or the source figure', () => {
  const C = cSelection(scene('handover'));
  const invalid = [{ issueId: 'legs', choose: 'ai' }, { issueId: 'absent', choose: 'ai' }, { issueId: 'legs' },
    { figureId: 's-1001' }, { figureId: 's-1002' }, { aspect: 'contrast' },
    { figureId: 's-1001', aspect: 'contrast' }, { choose: 'human' }];
  for (const move of invalid) assert.throws(() => C.decode(answer({ ...stay, ...move })), outside, JSON.stringify(move));
  assert.throws(() => C.decode(answer({ ...stay, choose: 'ai' }, 'repair_now')), outside);
});

test('A05: delegated stay with no IDs remains valid and revisit still requires an offered issue', () => {
  const C = cSelection(scene('handover'));
  const revisit = { ...stay, kind: 'revisit', issueId: 'legs' };
  assert.throws(() => C.decode(answer({ ...revisit, issueId: 'absent' })), outside);
  assert.equal(C.decode(answer(revisit)).selected.plan.root.kind, 'revisit');
  for (const choose of ['none', 'ai']) {
    const { root } = C.decode(answer({ ...stay, choose })).selected.plan;
    assert.deepEqual(root.kind === 'human' && root.destination, { kind: 'ai_choice', figures: ['s-1002', 's-1003'] });
  }
  assert.equal(C.decode(answer(stay, 'repair_now')).selected.plan.root.kind, 'stay');
});
