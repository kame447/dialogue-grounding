import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { applyTrialUpdates, createTrialMemory, type TrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { projectExecution } from '../dialogue-model/runtime/jev-strategy-trial/intervention.ts';
import { createV41TurnRuntime } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { resolveV41 } from '../dialogue-model/runtime/jev-strategy-trial/v41-profile.ts';
import { prepareVisualDecision, visualDecisionRepairHint } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { V41Candidates, V41Evaluation, V41PriorRecognition, VisualDecision, VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { stageRows, evaluation } from './support/v41-staged-decision.ts';

// v41 C: the program builds the per-issue candidate sets and the movement targets; C (the LLM) only compares them.
type Row = Record<string, any>;
const [a, b, c] = slots;
const own = { ownAnchors: anchors, ownImage };
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const humans = ['先端が上向きの鳥に見える。', 'ところで二つ目はどう？', 'やっぱり先端は上向きで、くちばしは短いよ。', 'まだ違うかな？'];
function history(index: number) {
  return humans.slice(0, index + 1).flatMap((text, i) => [
    { turn: i * 2 + 1, speaker: 'human' as const, text }, { turn: i * 2 + 2, speaker: 'ai' as const, text: 'そうなんだ。' },
  ]).slice(0, -1);
}
const quote = (index: number) => `q_${index * 2 + 1}_0_${humans[index].length}` as const;
function gap(kind: string, existingIssueId: string | null = null, figures: readonly string[] = [a]) {
  return { existingIssueId, quoteId: quote(1), figures, correctReferent: false, aspect: 'whole', gap: kind,
    ownView: '先端が下向き', partnerView: '先端が上向き', discrepancy: '先端の向き', evidence: [quote(1)],
    status: 'open', humanLed: 'none', humanLedQuoteId: null };
}
const base = { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [],
  replies: [], naming: [], proposeNamesFor: [] as string[], parentCoverage: [], gaps: [] as Row[], movement: stay as Row,
  initiative: { lead: 'unknown', quoteIds: [] as string[] }, close: 'continue' };
const recognized = (issueId: string, figures: readonly string[], kind: 'explicit' | 'suspected' | 'undetermined' = 'explicit', turn = 1) => ({
  issueId, turn, gap: kind, status: 'open' as const, figures, quoteId: quote(0), evidence: [quote(0)],
  ownView: '下向き', partnerView: '上向き', discrepancy: '向き' });
const issue = (id: string, figures: readonly string[]) => ({ id, figures, point: id, evidence: [quote(0)],
  gap: { origin: 'explicit' as const, quoteId: quote(0), aspect: 'whole' as const } });
// 'tip' on a: A recognized a mismatch at turn 1 and the AI answered it at turn 2 (P4 is possible from now on).
const answered = applyTrialUpdates(createTrialMemory({ newIssues: [issue('tip', [a])],
  attempts: [{ issueId: 'tip', attempt: { id: 'tip@2', turn: 2, kind: 'repair_now', evidence: [quote(0)] } }] }),
{ recognitions: [recognized('tip', [a])] });
// 'legs' on b: an open mismatch the AI left when the work moved to a (an eligible P2 target).
const withLegs = applyTrialUpdates(createTrialMemory({ newIssues: [issue('tip', [a]), issue('legs', [b])],
  attempts: [{ issueId: 'tip', attempt: { id: 'tip@2', turn: 2, kind: 'repair_now', evidence: [quote(0)] } }] }),
{ recognitions: [recognized('legs', [b]), recognized('tip', [a])] });

function prepare(prior: TrialMemory, fixture: Row, index = 1) {
  return prepareVisualDecision({ participantV41: true, task: '共同命名', publicTurns: history(index), own, observationMemo,
    prior, previousAttention: null }).decode(JSON.stringify({ ...base, ...fixture }));
}
function stages(prior: TrialMemory, fixture: Row, assess: (id: string) => Partial<V41Evaluation> = () => ({})) {
  const B = prepare(prior, fixture).evaluation!;
  const allowed = new Map(stageRows<V41PriorRecognition>(B.request.messages, 'priorRecognitions').map(r => [r.id, r.allowed]));
  const evaluations = stageRows<string>(B.request.messages, 'evaluate').map(id => {
    const row = { id, ...evaluation, ...assess(id) };
    const options = allowed.get(id)!;
    return { ...row, progress: options.progress.includes(row.progress) ? row.progress : options.progress[0],
      transition: options.transition.includes(row.transition) ? row.transition : options.transition[0] };
  });
  const C = B.decode(JSON.stringify({ evaluations }));
  const material = (request: Pick<VisualDecisionRequest, 'messages'>) => Object.assign({},
    ...request.messages.filter(m => typeof m.content === 'string' && m.content.startsWith('{')).map(m => JSON.parse(m.content as string)));
  return { B, C, evaluations, candidates: material(C.request!).candidates as V41Candidates, material: material(C.request!) };
}
const select = (handling: Row[], movement: Row = stay) => JSON.stringify({ handling, movement });
function rejection(run: () => unknown) {
  try { run(); } catch (error) { return { message: (error as Error).message, hint: visualDecisionRepairHint(error) }; }
  assert.fail('accepted');
}

test('candidate sets follow the current recognition, P4 needs an earlier AI response, P5 needs can_proceed on a shared target', () => {
  // A new issue right after presentation: no P4.
  assert.deepEqual(stages(createTrialMemory(), { gaps: [gap('explicit')] }).candidates.handling.map(h => h.actions), [['repair_now']]);
  assert.deepEqual(stages(createTrialMemory(), { gaps: [gap('undetermined')] }).candidates.handling.map(h => h.actions), [['hold', 'gather']]);
  // The same issue after the AI answered it: P4 joins, with another unnamed figure as a destination.
  for (const [kind, actions] of [['explicit', ['repair_now', 'carry']], ['suspected', ['repair_now', 'carry']],
    ['undetermined', ['hold', 'gather', 'carry']]] as const) {
    const { candidates } = stages(answered, { gaps: [gap(kind, 'tip')] });
    assert.deepEqual(candidates.handling, [{ id: 'tip', gap: kind, actions, previousAiHold: false }], kind);
    assert.deepEqual(candidates.movement, { kinds: ['stay', 'advance'], revisit: [] });
  }
  // The current recognition decides, not the gap recorded when the issue was raised (here explicit).
  assert.equal(stages(answered, { gaps: [gap('undetermined', 'tip')] }).candidates.handling[0].gap, 'undetermined');
  // P5: only with B's can_proceed and a shared target (A's proposeNamesFor); unknown is never enough.
  const shared = { gaps: [gap('explicit')], proposeNamesFor: [a] };
  assert.deepEqual(stages(createTrialMemory(), shared, () => ({ namingImpact: 'can_proceed' })).candidates.handling[0].actions,
    ['repair_now', 'practical']);
  for (const namingImpact of ['unknown', 'partly_hindered', 'hindered'] as const)
    assert.deepEqual(stages(createTrialMemory(), shared, () => ({ namingImpact })).candidates.handling[0].actions, ['repair_now']);
  assert.deepEqual(stages(createTrialMemory(), { gaps: [gap('explicit')] }, () => ({ namingImpact: 'can_proceed' }))
    .candidates.handling[0].actions, ['repair_now']);
  // A partner-led current work does not remove P4; C receives A's initiative as material.
  const led = stages(answered, { gaps: [gap('explicit', 'tip')], references: [{ quoteId: quote(1), role: 'target', figures: [a] }],
    initiative: { lead: 'human', quoteIds: [quote(1)] } });
  assert.deepEqual(led.candidates.handling[0].actions, ['repair_now', 'carry']);
  assert.deepEqual(led.material.initiative, { lead: 'human', quoteIds: [quote(1)] });
  // A partner's own move: the AI does not choose a destination, so no AI carry.
  const moved = stages(answered, { gaps: [gap('explicit', 'tip')], movement: { ...stay, kind: 'human', figureId: b, quoteId: quote(1) } });
  assert.deepEqual(moved.candidates.handling[0].actions, ['repair_now']);
  assert.deepEqual(moved.candidates.movement.kinds, ['stay']);
});

test('only open mismatches on unnamed figures, left for other work, are P2 targets', () => {
  const boundary = { movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) } };
  const evaluated = (prior: TrialMemory, fixture: Row = boundary) => {
    const B = prepare(prior, fixture).evaluation;
    return B ? stageRows<string>(B.request.messages, 'evaluate') : [];
  };
  const issues = [issue('legs', [b]), issue('named', [c]), issue('resolved', [b]), issue('undetermined', [b]),
    issue('legacy', [b]), { ...issue('untargeted', []), gap: { ...issue('x', []).gap, targetUncertain: true as const } }];
  let prior = applyTrialUpdates(createTrialMemory({ newIssues: issues }), { recognitions: [recognized('legs', [b]),
    recognized('named', [c]), recognized('resolved', [b]), recognized('undetermined', [b], 'undetermined'), recognized('untargeted', [])],
  resolutions: [{ issueId: 'resolved', resolution: { turn: 2, evidence: [quote(0)] } }] });
  const proposal = { figureId: c, name: '魚', quoteId: quote(0), turn: 1, proposedBy: 'human' as const };
  prior = { ...prior, naming: { ...prior.naming, proposals: [...prior.naming.proposals, proposal],
    agreements: [...prior.naming.agreements, { proposal, evidenceQuoteId: quote(0), turn: 2, mode: 'full' as const }] } };
  // The current target (a) differs from b, so the work has left b: only 'legs' is eligible.
  assert.deepEqual(evaluated(prior), ['legs']);
  // The same issue while the work is still on its figure and nothing came between: not a revisit.
  const alone = applyTrialUpdates(createTrialMemory({ newIssues: [issue('legs', [b])] }), { recognitions: [recognized('legs', [b])] });
  const onB = { ...boundary, target: { figures: [b], center: b, comparisonFigures: [] } };
  assert.deepEqual(evaluated(alone, onB), []);
  // A naming agreement on another figure after the issue's last handling counts as other work (as in the prior above).
  const later = { ...proposal, figureId: a, turn: 3 };
  const named = { ...alone, naming: { ...alone.naming, proposals: [...alone.naming.proposals, later],
    agreements: [...alone.naming.agreements, { proposal: later, evidenceQuoteId: quote(1), turn: 3, mode: 'full' as const }] } };
  assert.deepEqual(evaluated(named, onB), ['legs']);
  // An issue of this turn is never its own P2 target.
  const { candidates } = stages(withLegs, { gaps: [gap('explicit', 'legs', [b])], target: { figures: [b], center: b, comparisonFigures: [] } });
  assert.deepEqual(candidates.movement.revisit, []);
});

test('with P4 possible and P2 targets, B evaluates both in the same call and C may carry to a revisit', () => {
  const { B, C, candidates, evaluations } = stages(withLegs, { gaps: [gap('explicit', 'tip')] });
  assert.deepEqual(stageRows<string>(B.request.messages, 'evaluate'), ['tip', 'legs']);
  const legs = stageRows<V41PriorRecognition>(B.request.messages, 'priorRecognitions').find(r => r.id === 'legs')!;
  assert.deepEqual([legs.now, legs.allowed], ['not_recognized', { progress: ['not_applicable'], transition: ['not_applicable'] }]);
  assert.deepEqual(evaluations.map(e => e.id), ['tip', 'legs']);
  assert.deepEqual(candidates.movement, { kinds: ['stay', 'advance', 'revisit'], revisit: ['legs'] });
  const decision = C.decode(select([{ id: 'tip', action: 'carry' }], { ...stay, kind: 'revisit', issueId: 'legs' }));
  assert.equal(decision.selected.plan.root.kind, 'revisit');
  const carried = decision.selected.plan.issues.find(i => i.subject.id === 'tip')!.action;
  assert.deepEqual([carried.kind, 'ifRefused' in carried && carried.ifRefused], ['carry', 'repair_now']);
});

test('C answers outside the candidates or starting contradictory work are contract violations with a repair hint', () => {
  const { C } = stages(withLegs, { gaps: [gap('explicit', 'tip')] });
  const cases: [Row[], Row, string][] = [
    [[{ id: 'tip', action: 'hold' }], stay, 'invalid_v41_selection:outside_candidates'],
    [[{ id: 'tip', action: 'practical' }], stay, 'invalid_v41_selection:outside_candidates'],
    [[{ id: 'tip', action: 'carry' }], { ...stay, kind: 'revisit', issueId: 'tip' }, 'invalid_v41_selection:outside_candidates'],
    [[{ id: 'tip', action: 'repair_now' }], { ...stay, kind: 'advance', choose: 'ai' }, 'invalid_v41_selection:carry_and_move_mismatch'],
    [[{ id: 'tip', action: 'carry' }], stay, 'invalid_v41_selection:carry_and_move_mismatch'],
  ];
  for (const [handling, movement, message] of cases) {
    const error = rejection(() => C.decode(select(handling, movement)));
    assert.equal(error.message, message, JSON.stringify(handling));
    assert.ok(error.hint && error.hint.length > 20);
  }
  // Two issues: an AI move while another issue waits for the partner's answer.
  const two = stages(withLegs, { gaps: [gap('explicit', 'tip'), gap('undetermined', null, [a])] });
  const fresh = two.candidates.handling[1].id;
  assert.deepEqual(two.candidates.handling[1].actions, ['hold', 'gather']);
  for (const action of ['gather', 'hold']) {
    const error = rejection(() => two.C.decode(select([{ id: 'tip', action: 'carry' }, { id: fresh, action }], { ...stay, kind: 'advance', choose: 'ai' })));
    assert.equal(error.message, 'invalid_v41_selection:move_while_waiting');
    assert.match(error.hint!, /repair_now・gather・hold/u);
  }
  // Per-issue handling without a move is allowed: repair one, gather on the other.
  const ok = two.C.decode(select([{ id: 'tip', action: 'repair_now' }, { id: fresh, action: 'gather' }]));
  assert.deepEqual(ok.selected.plan.issues.map(i => i.action.kind), ['repair_now', 'gather']);
});

test('a refused AI move is withdrawn with its carries; standalone P2 and partner moves stay; gather is never replaced', () => {
  const v41 = { manipulation: 'p3_p4' } as const;
  const { C } = stages(withLegs, { gaps: [gap('undetermined', 'tip')] });
  const decision: VisualDecision = C.decode(select([{ id: 'tip', action: 'carry' }], { ...stay, kind: 'revisit', issueId: 'legs' }));
  const plan = decision.selected.plan;
  const refused = projectExecution(plan, 'repair-first', v41);
  assert.equal(refused.execution.root.kind, 'stay');
  assert.deepEqual(refused.execution.issues.map(i => i.action.kind), ['gather']);
  assert.deepEqual(refused.changes, [{ issueId: 'tip', from: 'carry', to: 'gather', dependency: 'issue' }]);
  assert.equal(projectExecution(plan, 'bypass-enabled', v41).execution.root.kind, 'revisit');
  // A partner-led carry on another issue does not keep the refused AI move alive; it stays a partner-led carry.
  const origin = { kind: 'human' as const, requestId: 'r1', evidence: [quote(1)] };
  const mixed = { ...plan, issues: [...plan.issues, { subject: { ...plan.issues[0].subject, id: 'other' }, action: { kind: 'carry' as const, origin } }] };
  const withdrawn = projectExecution(mixed, 'repair-first', v41);
  assert.equal(withdrawn.execution.root.kind, 'stay');
  assert.deepEqual(withdrawn.execution.issues.map(i => i.action.kind), ['gather', 'carry']);
  // A partner's own move with a refused AI carry stays the partner's move.
  const partner = { ...plan, root: { kind: 'human' as const, destination: null, origin } };
  assert.equal(projectExecution(partner, 'repair-first', v41).execution.root.kind, 'human');
  // A standalone P2 (no carry) is not part of the manipulation.
  const standalone = { ...plan, issues: [] };
  assert.equal(projectExecution(standalone, 'repair-first', v41).execution.root.kind, 'revisit');
  // An AI move can never execute while an issue waits for the partner.
  const waiting = { ...plan, issues: [...plan.issues, { subject: { ...plan.issues[0].subject, id: 'w' }, action: { kind: 'gather' as const } }] };
  assert.throws(() => projectExecution(waiting, 'bypass-enabled', v41), /invalid_v41_execution/u);
  // gather itself is no AI strategy under manipulation.
  const gathered = { ...plan, root: { kind: 'stay' as const }, issues: [{ ...plan.issues[0], action: { kind: 'gather' as const } }] };
  assert.deepEqual(projectExecution(gathered, 'repair-first', v41).changes, []);
});

test('the P3/P4/P5 setting is recorded and has a hook, but no runtime can execute an unapproved P5 alternative', () => {
  const { C } = stages(createTrialMemory(), { gaps: [gap('explicit')], proposeNamesFor: [a] }, () => ({ namingImpact: 'can_proceed' }));
  const plan = C.decode(select([{ id: C.decision.trace.gaps[0].issueId, action: 'practical' }])).selected.plan;
  // Default (as before): P5 is not manipulated in either condition.
  for (const strategy of ['bypass-enabled', 'repair-first'] as const)
    assert.equal(projectExecution(plan, strategy, { manipulation: 'p3_p4' }).execution.issues[0].action.kind, 'practical');
  // Extended: only repair-first replaces an AI practical, and only through an explicitly supplied alternative.
  assert.equal(projectExecution(plan, 'bypass-enabled', { manipulation: 'p3_p4_p5' }).execution.issues[0].action.kind, 'practical');
  assert.throws(() => projectExecution(plan, 'repair-first', { manipulation: 'p3_p4_p5' }), /v41_p5_alternative_unapproved/u);
  const hooked = projectExecution(plan, 'repair-first', { manipulation: 'p3_p4_p5', p5Alternative: () => ({ kind: 'repair_now' }) });
  assert.equal(hooked.execution.issues[0].action.kind, 'repair_now');
  assert.deepEqual(hooked.changes.map(c => [c.from, c.to]), [['practical', 'p5_alternative']]);
  // The setting is part of the fixed record; the default stays p3_p4, and the extended setting cannot start a runtime.
  const own = { ownAnchors: anchors, ownImage };
  const input = { profile: profileFor(own), rotationMode: 'relative_0' as const,
    modelPin: { schemaVersion: 'participant_model_pin_v3' as const, terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } };
  const standard = resolveV41(input), extended = resolveV41({ ...input, manipulationScope: 'p3_p4_p5' });
  assert.equal(standard.manifest.manipulationScope, 'p3_p4');
  assert.equal(extended.manifest.manipulationScope, 'p3_p4_p5');
  assert.notEqual(standard.seed, extended.seed);
  // Both settings share the same A/B/C instructions and versions; only the record of the setting differs.
  const { manipulationScope: _s, ...rest } = standard.manifest, { manipulationScope: _e, ...other } = extended.manifest;
  assert.deepEqual(rest, other);
  assert.throws(() => resolveV41({ ...input, manipulationScope: 'p5' as never }), /invalid_v41_manipulation_scope/u);
  assert.throws(() => createV41TurnRuntime({ strategy: 'repair-first', own, resolved: extended, timeouts: profileFor(own).timeouts,
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail(); } },
    client: { async complete() { assert.fail('no call'); } } } as never), /v41_p5_alternative_unapproved/u);
});
