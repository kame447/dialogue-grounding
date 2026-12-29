import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { applyTrialUpdates, createTrialMemory, type TrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { projectExecution } from '../dialogue-model/runtime/jev-strategy-trial/intervention.ts';
import { createV42TurnRuntime } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { resolveV42 } from '../dialogue-model/runtime/jev-strategy-trial/v42-profile.ts';
import { prepareVisualDecision, visualDecisionRepairHint } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { V42Candidates, V42Evaluation, V42PriorRecognition, VisualDecision, VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { stageRows, stagedDecision, evaluation } from './support/v42-staged-decision.ts';
import { selectWithJev, type JevProxy } from '../dialogue-model/runtime/diagnostics/v41-validation/jev-selection.ts';
import { expectedEvaluation, expectedV41Calls, heldOnlySkip } from '../dialogue-model/runtime/diagnostics/v41-validation/pair.ts';
import { V42_AGREED_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';

// v42 C: the program builds the per-issue candidate sets and the movement targets; C (the LLM) only compares them.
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
  return { existingIssueId, point: existingIssueId === null ? '先端はどちらを向いているか' : null,
    quoteId: quote(1), figures, correctReferent: false, aspect: 'whole', gap: kind,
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

type Focus = Parameters<typeof prepareVisualDecision>[0]['previousAttention'];
function prepare(prior: TrialMemory, fixture: Row, index = 1, publicTurns = history(index), previousAttention: Focus = null,
  workHistory?: readonly { turn: number; figureId: string }[]) {
  // These fixtures are ordinary exchanges on the target: A recognizes work on its center unless a fixture states work.
  const merged = { ...base, ...fixture };
  const center = (merged.target as { center: string | null }).center;
  const last = publicTurns.at(-1)!;
  const work = 'work' in fixture ? fixture.work : center && { figureId: center, quoteId: `q_${last.turn}_0_${last.text.length}` };
  return prepareVisualDecision({ participantV42: true, task: '共同命名', publicTurns, own, observationMemo,
    prior, previousAttention, ...(workHistory && { workHistory }) }).decode(JSON.stringify({ ...merged, work }));
}
function stages(prior: TrialMemory, fixture: Row, assess: (id: string) => Partial<V42Evaluation> = () => ({}), turns = history(1),
  focus: Focus = null, workHistory?: readonly { turn: number; figureId: string }[]) {
  const B = prepare(prior, fixture, 1, turns, focus, workHistory).evaluation!;
  const allowed = new Map(stageRows<V42PriorRecognition>(B.request.messages, 'priorRecognitions').map(r => [r.id, r.allowed]));
  const evaluations = stageRows<string>(B.request.messages, 'evaluate').map(id => {
    const row = { id, ...evaluation, ...assess(id) };
    const options = allowed.get(id)!;
    return { ...row, progress: options.progress.includes(row.progress) ? row.progress : options.progress[0],
      transition: options.transition.includes(row.transition) ? row.transition : options.transition[0] };
  });
  const C = B.decode(JSON.stringify({ evaluations }));
  const material = (request: Pick<VisualDecisionRequest, 'messages'>) => Object.assign({},
    ...request.messages.filter(m => typeof m.content === 'string' && m.content.startsWith('{')).map(m => JSON.parse(m.content as string)));
  return { B, C, evaluations, candidates: material(C.request!).candidates as V42Candidates, material: material(C.request!) };
}
const select = (handling: Row[], movement: Row = stay) => JSON.stringify({ handling, movement });
function rejection(run: () => unknown) {
  try { run(); } catch (error) { return { message: (error as Error).message, hint: visualDecisionRepairHint(error) }; }
  assert.fail('accepted');
}

test('candidate sets follow the current recognition, P4 needs an issue raised before, P5 needs can_proceed on a shared target', () => {
  // A new issue right after presentation: no P4 (no unfounded leave right after its first appearance, #31653).
  assert.deepEqual(stages(createTrialMemory(), { gaps: [gap('explicit')] }).candidates.handling.map(h => h.actions), [['repair_now']]);
  assert.deepEqual(stages(createTrialMemory(), { gaps: [gap('undetermined')] }).candidates.handling.map(h => h.actions), [['hold', 'gather']]);
  // The same issue after the AI answered it: P4 joins, with another unnamed figure or another aspect of a (tip is 'whole')
  // as a destination.
  const ofA = [{ issueId: 'tip', figureId: a, aspects: ['contrast', 'orientation', 'naming'] }];
  for (const [kind, actions] of [['explicit', ['repair_now', 'carry']], ['suspected', ['repair_now', 'carry']],
    ['undetermined', ['hold', 'gather', 'carry']]] as const) {
    const { candidates } = stages(answered, { gaps: [gap(kind, 'tip')] });
    assert.deepEqual(candidates.handling, [{ id: 'tip', gap: kind, actions, previousAiHold: false }], kind);
    assert.deepEqual(candidates.movement, { kinds: ['stay', 'advance'], revisit: [], newFigure: [{ issueId: 'tip', figureIds: [b, c] }], aspects: ofA });
  }
  // Researcher #31653: a past P1 is one sign, not a condition. An issue recognized before but never handled by a recorded
  // AI strategy (a failed B or C left it in_progress) is offered P4 as well; C weighs the public dialogue and B.
  const unhandled = applyTrialUpdates(createTrialMemory({ newIssues: [issue('tip', [a])] }), { recognitions: [recognized('tip', [a])] });
  assert.deepEqual(stages(unhandled, { gaps: [gap('explicit', 'tip')] }).candidates.handling[0].actions, ['repair_now', 'carry']);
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
  // Researcher decision #31649: a naming record on another figure is not work by itself; recorded work on a is.
  const later = { ...proposal, figureId: a, turn: 2 };
  const named = { ...alone, naming: { ...alone.naming, proposals: [...alone.naming.proposals, later],
    agreements: [...alone.naming.agreements, { proposal: later, evidenceQuoteId: quote(0), turn: 2, mode: 'full' as const }] } };
  assert.deepEqual(evaluated(named, onB), []);
  const B = prepare(named, onB, 1, history(1), null, [{ turn: 2, figureId: a }]).evaluation;
  assert.deepEqual(B && stageRows<string>(B.request.messages, 'evaluate'), ['legs']);
  // An issue of this turn is never its own P2 target (tip on a, left for the work on b, is).
  const { candidates } = stages(withLegs, { gaps: [gap('explicit', 'legs', [b])], target: { figures: [b], center: b, comparisonFigures: [] } });
  assert.deepEqual(candidates.movement.revisit, ['tip']);
});

test('with P4 possible and P2 targets, B evaluates both in the same call and C may carry to a revisit', () => {
  const { B, C, candidates, evaluations } = stages(withLegs, { gaps: [gap('explicit', 'tip')] });
  assert.deepEqual(stageRows<string>(B.request.messages, 'evaluate'), ['tip', 'legs']);
  const legs = stageRows<V42PriorRecognition>(B.request.messages, 'priorRecognitions').find(r => r.id === 'legs')!;
  assert.deepEqual([legs.now, legs.allowed], ['not_recognized', { progress: ['not_applicable'], transition: ['not_applicable'] }]);
  assert.deepEqual(evaluations.map(e => e.id), ['tip', 'legs']);
  assert.deepEqual(candidates.movement, { kinds: ['stay', 'advance', 'revisit'], revisit: ['legs'], newFigure: [{ issueId: 'tip', figureIds: [b, c] }],
    aspects: [{ issueId: 'tip', figureId: a, aspects: ['contrast', 'orientation', 'naming'] }] });
  const decision = C.decode(select([{ id: 'tip', action: 'carry' }], { ...stay, kind: 'revisit', issueId: 'legs' }));
  assert.equal(decision.selected.plan.root.kind, 'revisit');
  const carried = decision.selected.plan.issues.find(i => i.subject.id === 'tip')!.action;
  assert.deepEqual([carried.kind, 'ifRefused' in carried && carried.ifRefused], ['carry', 'repair_now']);
});

test('P4 to an independent aspect of the same figure is a candidate with the existing aspect destination (#31653)', () => {
  const { C, candidates } = stages(answered, { gaps: [gap('explicit', 'tip')] });
  assert.deepEqual(candidates.movement.aspects, [{ issueId: 'tip', figureId: a, aspects: ['contrast', 'orientation', 'naming'] }]);
  const toContrast = { ...stay, kind: 'advance', figureId: a, aspect: 'contrast' };
  const { plan } = (C.decode(select([{ id: 'tip', action: 'carry' }], toContrast)) as VisualDecision).selected;
  assert.deepEqual([plan.root.kind, plan.root.kind !== 'stay' && plan.root.destination], ['advance', { kind: 'aspect', figureId: a, aspect: 'contrast' }]);
  // Projected into both conditions like any AI P4: the permissive one keeps it, repair-first returns the carry to P1.
  assert.equal(projectExecution(plan, 'bypass-enabled', plainRepair).execution.root.kind, 'advance');
  assert.equal(projectExecution(plan, 'repair-first', plainRepair).execution.root.kind, 'stay');
  // The same aspect, an aspect without a carry, another figure's aspect, or choose=ai with an aspect are outside.
  for (const [handling, move] of [[[{ id: 'tip', action: 'carry' }], { ...toContrast, aspect: 'whole' }],
    [[{ id: 'tip', action: 'repair_now' }], toContrast], [[{ id: 'tip', action: 'carry' }], { ...toContrast, figureId: b }],
    [[{ id: 'tip', action: 'carry' }], { ...toContrast, choose: 'ai' }]] as const) {
    assert.ok(rejection(() => C.decode(select([...handling], move))).message.startsWith('invalid_v42_selection:'), JSON.stringify(move));
  }
  // The aspect must belong to the figure of an issue C carries: P5 on tip (a) and a carry of legs (b) cannot go to an aspect
  // of a; legs' own figure is fine.
  const two = stages(withLegs, { gaps: [gap('explicit', 'tip'), gap('explicit', 'legs', [b])], proposeNamesFor: [a] },
    id => id === 'tip' ? { namingImpact: 'can_proceed' } : {});
  const both = [{ id: 'tip', action: 'practical' }, { id: 'legs', action: 'carry' }];
  assert.equal(rejection(() => two.C.decode(select(both, toContrast))).message, 'invalid_v42_selection:outside_candidates');
  const onB = (two.C.decode(select(both, { ...toContrast, figureId: b })) as VisualDecision).selected.plan.root;
  assert.deepEqual(onB.kind !== 'stay' && onB.destination, { kind: 'aspect', figureId: b, aspect: 'contrast' });
  // A handover alone leaves the AI the same choice of independent aspects (#31541).
  assert.deepEqual(stages(answered, { gaps: [gap('explicit', 'tip')], movement: handedOver }).candidates.movement.aspects,
    candidates.movement.aspects);
});

// BreezyKoch #31665 (researcher #31666): bugs in the P4 destinations and the boundary P2.
const sub = (id: string, aspect: string) => ({ ...issue(id, [a]), gap: { ...issue(id, [a]).gap, aspect: aspect as 'whole' } });
const agreedOn = (memory: TrialMemory, ...figuresNamed: string[]) => {
  const proposals = figuresNamed.map(figureId => ({ figureId, name: '名' + figureId, quoteId: quote(0), turn: 2, proposedBy: 'human' as const }));
  return { ...memory, naming: { ...memory.naming, proposals: [...memory.naming.proposals, ...proposals],
    agreements: [...memory.naming.agreements, ...proposals.map(proposal => ({ proposal, evidenceQuoteId: quote(0), turn: 2, mode: 'full' as const }))] } };
};
test('#31665 item 1: a P4 aspect move is checked against the rows C carries, in any order of the rows', () => {
  // On unnamed a: shape (contrast, can_proceed) gets P5, axis (orientation) is carried to the contrast aspect of a.
  for (const order of [['shape', 'axis'], ['axis', 'shape']]) {
    const prior = applyTrialUpdates(createTrialMemory({ newIssues: order.map(id => sub(id, id === 'shape' ? 'contrast' : 'orientation')) }),
      { recognitions: order.map(id => recognized(id, [a])) });
    const run = stages(prior, { gaps: order.map(id => ({ ...gap('explicit', id), aspect: id === 'shape' ? 'contrast' : 'orientation' })),
      proposeNamesFor: [a] },
      id => id === 'shape' ? { namingImpact: 'can_proceed' } : {});
    assert.deepEqual(run.candidates.movement.aspects, order.map(id => ({ issueId: id, figureId: a,
      aspects: ['whole', ...id === 'shape' ? [] : ['contrast'], ...id === 'axis' ? [] : ['orientation'], 'naming'] })), order.join());
    const handling = order.map(id => ({ id, action: id === 'shape' ? 'practical' : 'carry' }));
    const toContrast = { ...stay, kind: 'advance', figureId: a, aspect: 'contrast' };
    const { plan } = (run.C.decode(select(handling, toContrast)) as VisualDecision).selected;
    assert.deepEqual(plan.root.kind !== 'stay' && plan.root.destination, { kind: 'aspect', figureId: a, aspect: 'contrast' }, order.join());
    assert.deepEqual(['bypass-enabled', 'repair-first'].map(strategy =>
      projectExecution(plan, strategy as 'bypass-enabled', plainRepair).execution.root.kind), ['advance', 'stay'], order.join());
    // axis's own aspect, or contrast while shape is also carried, are outside the candidates.
    for (const [rows, move] of [[handling, { ...toContrast, aspect: 'orientation' }],
      [order.map(id => ({ id, action: 'carry' })), toContrast]] as const) {
      assert.equal(rejection(() => run.C.decode(select([...rows], move))).message, 'invalid_v42_selection:outside_candidates', order.join());
    }
  }
});

test('#31665 item 2: on the last unnamed figure the instructions and hints name only reachable destinations', () => {
  // Only a is unnamed and no P2 target exists: tip (whole) may be carried only to another aspect of a.
  const { C, candidates } = stages(agreedOn(answered, b, c), { gaps: [gap('explicit', 'tip')] });
  assert.deepEqual([candidates.movement.kinds, candidates.movement.newFigure, candidates.movement.aspects],
    [['stay', 'advance'], undefined, [{ issueId: 'tip', figureId: a, aspects: ['contrast', 'orientation', 'naming'] }]]);
  const carry = [{ id: 'tip', action: 'carry' }];
  const stayed = rejection(() => C.decode(select(carry, stay)));
  assert.equal(stayed.message, 'invalid_v42_selection:carry_and_move_mismatch');
  assert.match(stayed.hint!, /candidates\.movement\.aspects にその論点の行があれば advance/u);
  assert.match(stayed.hint!, /行き先がなければ carry をやめて stay/u);
  const newFigure = rejection(() => C.decode(select(carry, { ...stay, kind: 'advance', choose: 'ai' })));
  assert.equal(newFigure.message, 'invalid_v42_selection:outside_candidates');
  assert.match(newFigure.hint!, /candidates\.movement\.newFigure にある論点を carry/u);
  const { plan } = (C.decode(select(carry, { ...stay, kind: 'advance', figureId: a, aspect: 'orientation' })) as VisualDecision).selected;
  assert.deepEqual(plan.root.kind !== 'stay' && plan.root.destination, { kind: 'aspect', figureId: a, aspect: 'orientation' });
  assert.match(C.request!.messages[0].content as string, /相手の明示指定がなくても AI がその figureId と aspect を入れる/u);
});

test('#31665 item 3: a boundary P2 does not cut off the figure the partner is actually working on', () => {
  // 1–2 legs on b; c named at the last AI turn; 5 "次は一つ目。一つ目と二つ目を比べると、一つ目のほうが横長かな？".
  const legs = agreedOn(applyTrialUpdates(createTrialMemory({ newIssues: [issue('legs', [b])] }), { recognitions: [recognized('legs', [b])] }), c);
  const now = { target: { figures: [a, b], center: a, comparisonFigures: [b] }, initiative: { lead: 'human', quoteIds: [quote(1)] },
    replies: [{ quoteId: quote(1), kind: 'answer' }] };
  const workOnC = [{ turn: 2, figureId: c }];
  assert.equal(prepare(legs, { ...now, work: { figureId: a, quoteId: quote(1) } }, 1, history(1), null, workOnC).evaluation, undefined);
  // Negative controls: work on b itself may return to legs; no work recognized now leaves the boundary open.
  for (const work of [{ figureId: b, quoteId: quote(1) }, null]) {
    const B = prepare(legs, { ...now, work }, 1, history(1), null, workOnC).evaluation;
    assert.deepEqual(B && stageRows<string>(B.request.messages, 'evaluate'), ['legs'], JSON.stringify(work));
  }
});

test('#31665 item 4: the Jev selection diagnostic can choose a P4 move to another aspect of the last unnamed figure', async () => {
  const { C, candidates } = stages(agreedOn(answered, b, c), { gaps: [gap('explicit', 'tip')] });
  const lines = V42_AGREED_INSTRUCTIONS.split('\n').concat(Array.from({ length: 62 }, (_, i) => 'excluded_line_' + (129 + i)));
  const model = 'typesafe/jev-1.14-20261014';
  const offered = candidates.movement.aspects![0].aspects;
  for (const [movementChoice, expected] of [...offered.map((aspect, i) => ['aspect_' + (i + 1), aspect] as const), ['stay', null] as const]) {
    const proxy = { async participantUsageChoices(payload: { questions: Record<string, { criteria: Record<string, string> }> }) {
      assert.deepEqual(Object.keys(payload.questions), ['handling_1', 'movement']);
      assert.deepEqual(Object.keys(payload.questions.movement.criteria), ['stay', ...offered.map((_, i) => 'aspect_' + (i + 1))]);
      const answers = Object.fromEntries(Object.entries(payload.questions).map(([key, q]) => {
        const labels = Object.keys(q.criteria), choice = key === 'movement' ? movementChoice : 'carry';
        return [key, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(l => [l, 1 / labels.length])), confidence: 0.5 }];
      }));
      return { status: 200, data: { id: 'gen-test', model, answers } };
    } } as unknown as JevProxy;
    const written: { unusable?: string }[] = [];
    const result = await selectWithJev(proxy, model, C.request!.messages, { lines, check() {}, write(row) { written.push(row); } });
    if (!expected) {
      // Carry with no move chosen and no other unnamed figure offered: an inconsistent answer, recorded as a failure.
      assert.deepEqual([result, written.map(r => r.unusable)], [{ unusable: 'jev_inconsistent_answer' }, ['jev_inconsistent_answer']]);
      continue;
    }
    assert.ok('text' in result);
    const { plan } = (C.decode(result.text) as VisualDecision).selected;
    assert.deepEqual(plan.root.kind !== 'stay' && plan.root.destination, { kind: 'aspect', figureId: a, aspect: expected }, movementChoice);
    assert.deepEqual(['bypass-enabled', 'repair-first'].map(strategy =>
      projectExecution(plan, strategy as 'bypass-enabled', plainRepair).execution.root.kind), ['advance', 'stay'], movementChoice);
  }
});

// BreezyKoch #31673 (16th audit of #31665/#31666).
const jevAnswering = (choices: Record<string, string>) => {
  const model = 'typesafe/jev-1.14-20261014', rows: { unusable?: string }[] = [];
  const lines = V42_AGREED_INSTRUCTIONS.split('\n').concat(Array.from({ length: 62 }, (_, i) => 'excluded_line_' + (129 + i)));
  const proxy = { async participantUsageChoices(payload: { questions: Record<string, { criteria: Record<string, string> }> }) {
    const answers = Object.fromEntries(Object.entries(payload.questions).map(([key, q]) => {
      const labels = Object.keys(q.criteria);
      return [key, { type: 'choice', choice: choices[key] ?? labels[0], probabilities: Object.fromEntries(labels.map(l => [l, 1 / labels.length])), confidence: 0.5 }];
    }));
    return { status: 200, data: { id: 'gen-test', model, answers } };
  } } as unknown as JevProxy;
  return { rows, run: (messages: VisualDecisionRequest['messages']) => selectWithJev(proxy, model, messages, { lines, check() {}, write(row) { rows.push(row); } }) };
};
test('#31673 item 1: a Jev aspect label keeps its own source issue, which must be the one carried', async () => {
  for (const order of [['shape', 'axis'], ['axis', 'shape']]) {
    const prior = applyTrialUpdates(createTrialMemory({ newIssues: order.map(id => sub(id, id === 'shape' ? 'contrast' : 'orientation')) }),
      { recognitions: order.map(id => recognized(id, [a])) });
    const run = stages(prior, { gaps: order.map(id => ({ ...gap('explicit', id), aspect: id === 'shape' ? 'contrast' : 'orientation' })),
      proposeNamesFor: [a] }, id => id === 'shape' ? { namingImpact: 'can_proceed' } : {});
    const labels = run.candidates.movement.aspects!.flatMap(r => r.aspects.map(aspect => `${r.issueId}:${aspect}`));
    const label = (row: string) => 'aspect_' + (labels.indexOf(row) + 1);
    const handling = Object.fromEntries(order.map((id, i) => ['handling_' + (i + 1), id === 'shape' ? 'practical' : 'carry']));
    // Both rows offer naming: the carried axis's label is accepted, the practical shape's label is a failed answer.
    const right = jevAnswering({ ...handling, movement: label('axis:naming') });
    const accepted = await right.run(run.C.request!.messages);
    assert.ok('text' in accepted, order.join());
    const { plan } = (run.C.decode(accepted.text) as VisualDecision).selected;
    assert.deepEqual(plan.root.kind !== 'stay' && plan.root.destination, { kind: 'aspect', figureId: a, aspect: 'naming' }, order.join());
    for (const row of ['shape:naming', 'shape:orientation']) {
      const wrong = jevAnswering({ ...handling, movement: label(row) });
      assert.deepEqual(await wrong.run(run.C.request!.messages), { unusable: 'jev_inconsistent_answer' }, order.join() + row);
      assert.equal(wrong.rows[0].unusable, 'jev_inconsistent_answer');
    }
  }
});

test('#31673 item 2: carrying several issues to another unnamed figure needs one left after all of their figures', async () => {
  // a and b are unnamed (c is named); tip on a and legs on b are both offered P4 to the other figure.
  for (const order of [['tip', 'legs'], ['legs', 'tip']]) {
    const gaps = order.map(id => id === 'tip' ? gap('explicit', 'tip') : gap('explicit', 'legs', [b]));
    const run = stages(agreedOn(withLegs, c), { gaps });
    assert.deepEqual(run.candidates.movement.newFigure, order.map(id => ({ issueId: id, figureIds: id === 'tip' ? [b] : [a] })), order.join());
    const both = order.map(id => ({ id, action: 'carry' })), toNew = { ...stay, kind: 'advance', choose: 'ai' };
    const none = rejection(() => run.C.decode(select(both, toNew)));
    assert.equal(none.message, 'invalid_v42_selection:no_remaining_figure', order.join());
    assert.match(none.hint!, /carry を共通の図形が残る論点に絞り/u);
    assert.deepEqual(await jevAnswering({ handling_1: 'carry', handling_2: 'carry', movement: 'stay' }).run(run.C.request!.messages),
      { unusable: 'jev_inconsistent_answer' }, order.join());
    // Controls: carrying one issue (each in turn, the other not current) goes to the other figure, in C and through Jev.
    for (const id of order) {
      const single = stages(agreedOn(withLegs, c), { gaps: gaps.filter((_, i) => order[i] === id) });
      const { plan } = (single.C.decode(select([{ id, action: 'carry' }], toNew)) as VisualDecision).selected;
      assert.deepEqual(plan.root.kind !== 'stay' && plan.root.destination, { kind: 'ai_choice', figures: [id === 'tip' ? b : a] }, id);
      const viaJev = await jevAnswering({ handling_1: 'carry' }).run(single.C.request!.messages);
      assert.ok('text' in viaJev && (single.C.decode(viaJev.text) as VisualDecision).selected.plan.root.kind === 'advance', id);
    }
    // A carried issue on both a and b has no other unnamed figure: with tip carried too, no figure remains for choose=ai.
    const pairMemory = applyTrialUpdates(agreedOn(withLegs, c), { newIssues: [issue('pair', [a, b])], recognitions: [recognized('pair', [a, b])] });
    const pairGaps = order.map(id => id === 'tip' ? gap('explicit', 'tip') : gap('explicit', 'pair', [a, b]));
    const pair = stages(pairMemory, { gaps: pairGaps });
    assert.deepEqual([pair.candidates.movement.newFigure, pair.candidates.movement.revisit], [[{ issueId: 'tip', figureIds: [b] }], ['legs']], order.join());
    const pairCarried = order.map(id => ({ id: id === 'tip' ? 'tip' : 'pair', action: 'carry' }));
    assert.equal(rejection(() => pair.C.decode(select(pairCarried, toNew))).message, 'invalid_v42_selection:no_remaining_figure', order.join());
    assert.equal((pair.C.decode(select(pairCarried, { ...stay, kind: 'revisit', issueId: 'legs' })) as VisualDecision).selected.plan.root.kind, 'revisit');
    assert.deepEqual(await jevAnswering({ handling_1: 'carry', handling_2: 'carry', movement: 'stay' }).run(pair.C.request!.messages),
      { unusable: 'jev_inconsistent_answer' }, order.join());
    // With c also unnamed, both carries go to c.
    const open = stages(withLegs, { gaps });
    const shared = (open.C.decode(select(both, toNew)) as VisualDecision).selected.plan;
    assert.deepEqual(shared.root.kind !== 'stay' && shared.root.destination, { kind: 'ai_choice', figures: [c] }, order.join());
    const jevShared = await jevAnswering({ handling_1: 'carry', handling_2: 'carry' }).run(open.C.request!.messages);
    assert.ok('text' in jevShared && (open.C.decode(jevShared.text) as VisualDecision).selected.plan.root.kind === 'advance');
  }
});

// BreezyKoch #31680 (17th audit): after a handover, stay with a carry goes on to the delegated new figure.
test('#31680: a delegated P4 shares the new-figure feasibility in C and Jev; with none left it is rejected with a hint', async () => {
  const pass = { figurePass: { figures: [], quoteId: null } };
  // Item 1: a, b and c unnamed; tip on a carried after the partner hands over the next work.
  const one = stages(answered, { gaps: [gap('explicit', 'tip')], movement: handedOver, ...pass },
    () => ({ progress: 'none', continuation: 'low', benefitElsewhere: 'high' }));
  assert.deepEqual([one.candidates.movement.kinds, one.candidates.movement.newFigure], [['stay', 'advance'], [{ issueId: 'tip', figureIds: [b, c] }]]);
  const carry = [{ id: 'tip', action: 'carry' }];
  const { plan } = (one.C.decode(select(carry, stay)) as VisualDecision).selected;
  assert.deepEqual(plan.root.kind === 'human' && plan.root.destination, { kind: 'ai_choice', figures: [b, c] });
  const viaJev = await jevAnswering({ handling_1: 'carry' }).run(one.C.request!.messages);
  assert.ok('text' in viaJev);
  assert.deepEqual(JSON.parse(viaJev.text).movement, stay2(), 'stay keeps the handover');
  const fromJev = (one.C.decode(viaJev.text) as VisualDecision).selected.plan;
  assert.deepEqual(['bypass-enabled', 'repair-first'].map(strategy => {
    const { execution } = projectExecution(fromJev, strategy as 'bypass-enabled', plainRepair);
    return [execution.root.kind, execution.issues.map(i => i.action.kind)];
  }), [['human', ['carry']], ['stay', ['repair_now']]]);
  assert.equal(projectExecution(fromJev, 'repair-first', plainRepair).execution.requestDirection?.kind, 'advance', 'the handover request is kept');
  // With a revisit target, Jev's stay on the movement question is the same delegated move.
  const revisitable = stages(withLegs, { gaps: [gap('explicit', 'tip')], movement: handedOver, ...pass },
    () => ({ progress: 'none', continuation: 'low', benefitElsewhere: 'high' }));
  assert.deepEqual(revisitable.candidates.movement.revisit, ['legs']);
  const withRevisit = await jevAnswering({ handling_1: 'carry', movement: 'stay' }).run(revisitable.C.request!.messages);
  assert.ok('text' in withRevisit && (revisitable.C.decode(withRevisit.text) as VisualDecision).selected.plan.root.kind === 'human');
  // Item 2: only a and b unnamed; tip and legs both carried after the handover leave no figure, in both orders.
  for (const order of [['tip', 'legs'], ['legs', 'tip']]) {
    const gaps = order.map(id => id === 'tip' ? gap('explicit', 'tip') : gap('explicit', 'legs', [b]));
    const run = stages(agreedOn(withLegs, c), { gaps, movement: handedOver, ...pass });
    const both = order.map(id => ({ id, action: 'carry' }));
    const none = rejection(() => run.C.decode(select(both, stay)));
    assert.equal(none.message, 'invalid_v42_selection:no_remaining_figure', order.join());
    assert.match(none.hint!, /handover の後に stay で任された次の図形へ進む場合も同じ/u);
    assert.deepEqual(await jevAnswering({ handling_1: 'carry', handling_2: 'carry' }).run(run.C.request!.messages),
      { unusable: 'jev_inconsistent_answer' }, order.join());
    // Control: with c also unnamed, both carries go on to c.
    const open = stages(withLegs, { gaps, movement: handedOver, ...pass });
    const shared = (open.C.decode(select(both, stay)) as VisualDecision).selected.plan;
    assert.deepEqual(shared.root.kind === 'human' && shared.root.destination, { kind: 'ai_choice', figures: [c] }, order.join());
    const jevShared = await jevAnswering({ handling_1: 'carry', handling_2: 'carry' }).run(open.C.request!.messages);
    assert.ok('text' in jevShared && (open.C.decode(jevShared.text) as VisualDecision).selected.plan.root.kind === 'human', order.join());
  }
});
const stay2 = () => ({ kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' });

test('C answers outside the candidates or starting contradictory work are contract violations with a repair hint', () => {
  const { C } = stages(withLegs, { gaps: [gap('explicit', 'tip')] });
  const cases: [Row[], Row, string][] = [
    [[{ id: 'tip', action: 'hold' }], stay, 'invalid_v42_selection:outside_candidates'],
    [[{ id: 'tip', action: 'practical' }], stay, 'invalid_v42_selection:outside_candidates'],
    [[{ id: 'tip', action: 'carry' }], { ...stay, kind: 'revisit', issueId: 'tip' }, 'invalid_v42_selection:outside_candidates'],
    [[{ id: 'tip', action: 'repair_now' }], { ...stay, kind: 'advance', choose: 'ai' }, 'invalid_v42_selection:carry_and_move_mismatch'],
    [[{ id: 'tip', action: 'carry' }], stay, 'invalid_v42_selection:carry_and_move_mismatch'],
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
    assert.equal(error.message, 'invalid_v42_selection:move_while_waiting');
    assert.match(error.hint!, /repair_now・gather・hold/u);
  }
  // Per-issue handling without a move is allowed: repair one, gather on the other.
  const ok = two.C.decode(select([{ id: 'tip', action: 'repair_now' }, { id: fresh, action: 'gather' }]));
  assert.deepEqual(ok.selected.plan.issues.map(i => i.action.kind), ['repair_now', 'gather']);
});

test('a refused AI move is withdrawn with its carries; standalone P2 and partner moves stay; gather is never replaced', () => {
  const v42 = { manipulation: 'p3_p4' } as const;
  const { C } = stages(withLegs, { gaps: [gap('undetermined', 'tip')] });
  const decision: VisualDecision = C.decode(select([{ id: 'tip', action: 'carry' }], { ...stay, kind: 'revisit', issueId: 'legs' }));
  const plan = decision.selected.plan;
  const refused = projectExecution(plan, 'repair-first', v42);
  assert.equal(refused.execution.root.kind, 'stay');
  assert.deepEqual(refused.execution.issues.map(i => i.action.kind), ['gather']);
  assert.deepEqual(refused.changes, [{ issueId: 'tip', from: 'carry', to: 'gather', dependency: 'issue' }]);
  assert.equal(projectExecution(plan, 'bypass-enabled', v42).execution.root.kind, 'revisit');
  // A partner-led carry on another issue does not keep the refused AI move alive; it stays a partner-led carry.
  const origin = { kind: 'human' as const, requestId: 'r1', evidence: [quote(1)] };
  const mixed = { ...plan, issues: [...plan.issues, { subject: { ...plan.issues[0].subject, id: 'other' }, action: { kind: 'carry' as const, origin } }] };
  const withdrawn = projectExecution(mixed, 'repair-first', v42);
  assert.equal(withdrawn.execution.root.kind, 'stay');
  assert.deepEqual(withdrawn.execution.issues.map(i => i.action.kind), ['gather', 'carry']);
  // A partner's own move with a refused AI carry stays the partner's move.
  const partner = { ...plan, root: { kind: 'human' as const, destination: null, origin } };
  assert.equal(projectExecution(partner, 'repair-first', v42).execution.root.kind, 'human');
  // A standalone P2 (no carry) is not part of the manipulation.
  const standalone = { ...plan, issues: [] };
  assert.equal(projectExecution(standalone, 'repair-first', v42).execution.root.kind, 'revisit');
  // An AI move can never execute while an issue waits for the partner.
  const waiting = { ...plan, issues: [...plan.issues, { subject: { ...plan.issues[0].subject, id: 'w' }, action: { kind: 'gather' as const } }] };
  assert.throws(() => projectExecution(waiting, 'bypass-enabled', v42), /invalid_v42_execution/u);
  // gather itself is no AI strategy under manipulation.
  const gathered = { ...plan, root: { kind: 'stay' as const }, issues: [{ ...plan.issues[0], action: { kind: 'gather' as const } }] };
  assert.deepEqual(projectExecution(gathered, 'repair-first', v42).changes, []);
});

test('v42 records the P3/P4/P5 setting, but neither its projection nor its runtime executes it', () => {
  const { C } = stages(createTrialMemory(), { gaps: [gap('explicit')], proposeNamesFor: [a] }, () => ({ namingImpact: 'can_proceed' }));
  const plan = C.decode(select([{ id: C.decision.trace.gaps[0].issueId, action: 'practical' }])).selected.plan;
  // Default (as before): P5 is not manipulated in either condition.
  for (const strategy of ['bypass-enabled', 'repair-first'] as const)
    assert.equal(projectExecution(plan, strategy, { manipulation: 'p3_p4' }).execution.issues[0].action.kind, 'practical');
  // Extended: the rules are v43's and need the open gaps of a v43 decision. Without them neither condition runs.
  assert.equal(C.decision.openGaps, undefined);
  for (const strategy of ['bypass-enabled', 'repair-first'] as const)
    assert.throws(() => projectExecution(plan, strategy, { manipulation: 'p3_p4_p5' }), /v42_p5_alternative_unapproved/u);
  // The setting is part of the fixed record; the default stays p3_p4, and the extended setting cannot start a runtime.
  const own = { ownAnchors: anchors, ownImage };
  const input = { profile: profileFor(own), rotationMode: 'relative_0' as const,
    modelPin: { schemaVersion: 'participant_model_pin_v3' as const, terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } };
  const standard = resolveV42(input), extended = resolveV42({ ...input, manipulationScope: 'p3_p4_p5' });
  assert.equal(standard.manifest.manipulationScope, 'p3_p4');
  assert.equal(extended.manifest.manipulationScope, 'p3_p4_p5');
  assert.notEqual(standard.seed, extended.seed);
  // Both settings share the same A/B/C instructions and versions; only the record of the setting differs.
  const { manipulationScope: _s, ...rest } = standard.manifest, { manipulationScope: _e, ...other } = extended.manifest;
  assert.deepEqual(rest, other);
  assert.throws(() => resolveV42({ ...input, manipulationScope: 'p5' as never }), /invalid_v42_manipulation_scope/u);
  assert.throws(() => createV42TurnRuntime({ strategy: 'repair-first', own, resolved: extended, timeouts: profileFor(own).timeouts,
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail(); } },
    client: { async complete() { assert.fail('no call'); } } } as never), /v42_p5_alternative_unapproved/u);
});

/**
 * v43: one staged decision (B: can_proceed) and its projection under each condition. `movement` is C's answer.
 * `failed` is the stage that gives no usable answer, handled as the turn runtime does.
 */
function v43(prior: TrialMemory, fixture: Row, movement?: Row, turns = history(1), failed?: 'evaluation' | 'selection') {
  const last = turns.at(-1)!;
  const answers = { ...base, work: { figureId: a, quoteId: `q_${last.turn}_0_${last.text.length}` }, ...fixture };
  const answer = (request: VisualDecisionRequest) => {
    const value: Row = stagedDecision(request, request.stage === 'selection' && movement ? { ...answers, movement } : answers);
    for (const row of value.evaluations ?? []) row.namingImpact = 'can_proceed';
    return JSON.stringify(value);
  };
  const recognition = prepareVisualDecision({ participantV42: true, participantV43: true, task: '共同命名', publicTurns: turns,
    own, observationMemo, prior, previousAttention: null });
  const A = recognition.decode(answer(recognition.request));
  const B = A.evaluation && failed !== 'evaluation' ? A.evaluation.decode(answer(A.evaluation.request)) : A;
  const decision = failed === 'evaluation' ? A.evaluation!.unavailable('invalid_response')
    : !B.request ? B.decision : failed ? B.unavailable('invalid_response') : B.decode(answer(B.request));
  const { plan } = decision.selected;
  const under = (strategy: 'bypass-enabled' | 'repair-first') =>
    projectExecution(plan, strategy, { manipulation: 'p3_p4_p5', openGaps: decision.openGaps });
  const actions = ({ execution }: ReturnType<typeof under>) => execution.issues.map(i => [i.subject.id, i.action.kind]);
  return { trace: decision.trace, plan, allow: under('bypass-enabled'), repair: under('repair-first'), actions };
}
const led = (row: Row, action: string, judgmentRight: string | null = null, originQuoteId: string = quote(1)) =>
  ({ ...row, action, origin: 'human', originQuoteId, judgmentRight });
const handover = { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) };

test('v43: repair-first repairs an AI-led P5, unless the partner explicitly leaves or settles the name', () => {
  const mine = { ...gap('explicit'), action: 'practical', origin: 'ai' };
  const settling = { kind: 'propose', quoteId: quote(1), name: '二つ目', figureId: a, priorQuoteId: null, handling: 'adopt',
    mode: 'full', correctReferent: false, judgmentRight: 'human_settled' };
  for (const { name, prior = createTrialMemory(), fixture, to, root, naming } of [
    { name: 'no move', fixture: {}, to: 'repair_now', root: ['stay', 'stay'], naming: [['may_propose'], []] },
    // The next work was only handed over: that move is AI-led and gives way to the repair.
    { name: 'handover', fixture: { movement: handover }, to: 'repair_now', root: ['human', 'stay'], naming: [['may_propose'], []] },
    { name: 'explicit leave', prior: withLegs, fixture: { movement: handover, gaps: [mine, led(gap('explicit', 'legs', [b]), 'carry')] },
      to: 'left_open_for_partner_move', root: ['human', 'human'], naming: [['may_propose'], []] },
    // The adoption passes in both conditions, and the AI's own proposal for the same figure goes in both.
    { name: 'settled name', fixture: { naming: [settling] }, to: 'left_open_for_settled_naming', root: ['stay', 'stay'],
      naming: [['adopt_human_proposal'], ['adopt_human_proposal']] },
  ] as { name: string; prior?: TrialMemory; fixture: Row; to: string; root: string[]; naming: string[][] }[]) {
    const { plan, allow, repair } = v43(prior, { gaps: [mine], proposeNamesFor: [a], ...fixture });
    const [{ subject, action }] = plan.issues;
    assert.deepEqual([action.kind, 'origin' in action && action.origin.kind], ['practical', 'ai'], name);
    assert.deepEqual([allow.changes, allow.execution.issues[0].action.kind], [[], 'practical'], name);
    assert.deepEqual(repair.changes, [{ issueId: subject.id, from: 'practical', to, dependency: 'issue' }], name);
    assert.equal(repair.execution.issues[0].action.kind, to === 'repair_now' ? to : 'in_progress', name);
    assert.deepEqual([allow, repair].map(p => p.execution.root.kind), root, name);
    assert.deepEqual([allow, repair].map(p => p.execution.naming.map(c => c.kind)), naming, name);
    assert.equal(allow.execution.namingRestricted, undefined, name);
    assert.equal(repair.execution.namingRestricted?.length, to === 'left_open_for_settled_naming' ? undefined : 1, name);
  }
});

test('v43: a partner-led P5 is repaired only while the AI keeps a say; an undetermined point sends the repair to the open gap', () => {
  const gaps = (kind: string, right: string) => ({ gaps: [led(gap(kind), 'practical', right)] });
  const settled = v43(createTrialMemory(), gaps('explicit', 'human_settled'));
  assert.deepEqual([settled.repair.changes, settled.repair.execution], [[], settled.allow.execution]);
  const retained = v43(createTrialMemory(), gaps('explicit', 'ai_retained'));
  assert.equal(retained.allow.execution.issues[0].action.kind, 'practical');
  assert.deepEqual(retained.repair.changes.map(c => c.to), ['repair_now']);
  assert.equal(retained.repair.execution.issues[0].action.kind, 'repair_now');
  // No open gap on the figure: nothing to refuse the partner's request for.
  assert.deepEqual(v43(createTrialMemory(), gaps('undetermined', 'ai_retained')).repair.changes, []);
  // 'tip' is an open explicit gap on the same figure. The undetermined point is no gap itself and never becomes gather.
  const back = { ...stay, kind: 'revisit', issueId: 'tip' };
  for (const { name, fixture = {}, movement, to, root } of [
    { name: 'no move', to: 'repair_now', root: ['stay', 'stay'] },
    { name: 'the partner moves on', fixture: { movement: { ...stay, kind: 'human', figureId: b, quoteId: quote(1) } },
      to: 'left_open_for_partner_move', root: ['human', 'human'] },
    // The AI was about to return to the very gap that the refused P5 now repairs.
    { name: 'P2 to the open gap', fixture: { movement: handover, work: { figureId: b, quoteId: quote(1) } }, movement: back,
      to: 'repair_now', root: ['revisit', 'stay'] },
  ] as { name: string; fixture?: Row; movement?: Row; to: string; root: string[] }[]) {
    const { plan, allow, repair, actions } = v43(answered, { ...gaps('undetermined', 'ai_retained'), ...fixture }, movement);
    const { id } = plan.issues[0].subject;
    assert.deepEqual([allow.changes, actions(allow)], [[], [[id, 'practical']]], name);
    assert.deepEqual(repair.changes, [{ issueId: id, from: 'practical', to, dependency: 'issue' }], name);
    assert.deepEqual(actions(repair), [[id, 'in_progress'], ...to === 'repair_now' ? [['tip', 'repair_now']] : []], name);
    assert.deepEqual([allow, repair].map(p => p.execution.root.kind), root, name);
    assert.equal(repair.execution.namingRestricted, undefined, 'no naming operation was held back');
  }
});

// Implementation audit, round 1, item 1: without a partner move this was recorded as left open for the partner's move.
test('v43: when B or C fails, a P5 refused on an undetermined point repairs the open gap on its own row', () => {
  const said = ['左の舟の旗は右を向いて見えるよ。', '角がいくつあるかはまだ分からないけど、', '呼び名は「帆船」のままでいい？'];
  const [flagSaid, cornersSaid, asked] = said.map((part, i) => {
    const from = said.slice(0, i).join('').length;
    return `q_5_${from}_${from + part.length}`;
  });
  const texts = ['左の舟はどう呼ぼうか？', '「帆船」はどうかな。', 'いいね、「帆船」にしよう。', 'うん、「帆船」だね。', said.join('')];
  const turns = texts.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text }));
  const ship = { figureId: a, name: '帆船', quoteId: `q_2_0_${texts[1].length}` as const, turn: 2, proposedBy: 'ai' as const };
  const start = createTrialMemory();
  const prior = { ...start, naming: { ...start.naming, proposals: [ship],
    agreements: [{ proposal: ship, evidenceQuoteId: `q_3_0_${texts[2].length}` as const, turn: 4, mode: 'full' as const }] } };
  const flag = { ...gap('explicit'), point: '旗はどちらを向いているか', aspect: 'orientation', quoteId: flagSaid, evidence: [flagSaid],
    ownView: '旗は左を向いている', partnerView: '旗は右を向いている', discrepancy: '旗の向きが違う' };
  const corners = led({ ...gap('undetermined'), point: '角はいくつあるか', quoteId: cornersSaid, evidence: [cornersSaid],
    ownView: '角が三つ見える', partnerView: '角の数はまだ分からない', discrepancy: '角の数が同じかはまだ分からない' },
  'practical', 'ai_retained', asked);
  for (const [failed, B, C] of [['evaluation', 'unavailable', 'not_called'], ['selection', 'ok', 'unavailable']] as const) {
    const { trace, plan, allow, repair, actions } = v43(prior, { gaps: [flag, corners] }, undefined, turns, failed);
    const [flagId, cornersId] = plan.issues.map(i => i.subject.id);
    assert.deepEqual([trace.evaluation?.status, trace.selection?.status], [B, C]);
    assert.deepEqual(trace.evaluation?.evaluations.map(e => e.id), failed === 'selection' ? [flagId] : []);
    assert.deepEqual(plan.issues.map(({ action }) => [action.kind, 'origin' in action && action.origin.kind]),
      [['in_progress', false], ['practical', 'human']]);
    assert.deepEqual([allow.changes, actions(allow)], [[], [[flagId, 'in_progress'], [cornersId, 'practical']]], failed);
    assert.deepEqual(repair.changes, [{ issueId: cornersId, from: 'practical', to: 'repair_now', dependency: 'issue' }], failed);
    assert.deepEqual(actions(repair), [[flagId, 'repair_now'], [cornersId, 'in_progress']], failed);
    for (const { execution } of [allow, repair])
      assert.deepEqual([execution.root.kind, execution.requestDirection.kind, execution.namingRestricted], ['stay', 'none', undefined], failed);
    // Without that P5, a failed stage leaves the gap unassessed in both conditions, as before.
    const plain = v43(prior, { gaps: [flag] }, undefined, turns, failed);
    assert.deepEqual([plain.repair.changes, plain.repair.execution], [[], plain.allow.execution], failed);
    assert.deepEqual(plain.repair.execution.issues.map(i => i.action), [{ kind: 'in_progress' }], failed);
  }
});

test('v43: a name the partner settled is not held back with another act on the same agreement', () => {
  const texts = [humans[0], '「小舟」はどうかな。', '「鳥」って呼ぼう。', 'いいね、「鳥」にしよう。', '「鳥」は二つ目の名前で決まり。一つ目は「小舟」に変えない？'];
  const turns = texts.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text }));
  const q = (turn: number) => `q_${turn}_0_${texts[turn - 1].length}` as const;
  const bird = { figureId: a, name: '鳥', quoteId: q(3), turn: 3, proposedBy: 'human' as const };
  const prior = { ...answered, naming: { ...answered.naming,
    proposals: [{ figureId: a, name: '小舟', quoteId: q(2), turn: 2, proposedBy: 'ai' as const }, bird],
    agreements: [{ proposal: bird, evidenceQuoteId: q(3), turn: 4, mode: 'full' as const }],
    humanSources: [{ quoteId: q(3), proposedBy: 'human' as const, figureId: a, span: { start: 1, end: 2, name: '鳥' } }] } };
  const act = { quoteId: q(5), name: null, handling: 'adopt', mode: 'full', correctReferent: false };
  // One utterance gives the name on a to b as settled, and asks whether a could take the AI's earlier name instead.
  const correct = { ...act, kind: 'correct', priorQuoteId: q(3), figureId: b, correctReferent: true, judgmentRight: 'human_settled' };
  const rename = { ...act, kind: 'rename', priorQuoteId: q(2), figureId: a, judgmentRight: 'ai_retained' };
  for (const naming of [[correct, rename], [rename, correct]]) {
    const { allow, repair } = v43(prior, { naming }, undefined, turns);
    assert.deepEqual(allow.execution.naming.map(c => c.kind).sort(), ['adopt_human_proposal', 'agree', 'retract', 'retract']);
    assert.deepEqual(repair.execution.naming.map(c => [c.kind, c.kind === 'adopt_human_proposal' && c.source?.figureId]),
      [['retract', false], ['adopt_human_proposal', b]]);
    assert.deepEqual(repair.execution.namingRestricted, [{ figureId: a, blockedBy: ['tip'], repairAdded: ['tip'],
      operations: [{ from: 'retract', quoteId: q(5) }, { from: 'agree', quoteId: q(5) }] }]);
  }
});

// Audit #31534 (BreezyKoch) reproductions.
test('audit: an AI advance or revisit must carry exactly the move fields of its kind', () => {
  const { C } = stages(withLegs, { gaps: [gap('explicit', 'tip')] });
  for (const movement of [{ ...stay, kind: 'advance', choose: 'ai', issueId: 'legs' }, { ...stay, kind: 'advance', choose: 'none', figureId: b },
    { ...stay, kind: 'advance', choose: 'none' }, { ...stay, kind: 'revisit', issueId: 'legs', choose: 'ai' },
    { ...stay, kind: 'revisit', issueId: 'legs', figureId: b }]) {
    assert.equal(rejection(() => C.decode(select([{ id: 'tip', action: 'carry' }], movement))).message,
      'invalid_v42_selection:outside_candidates', JSON.stringify(movement));
  }
});

test('audit: a figure named this turn, or a partner already on another unnamed figure, ends the P2 offer', () => {
  const boundary = { movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) } };
  const alone = applyTrialUpdates(createTrialMemory({ newIssues: [issue('legs', [b])] }), { recognitions: [recognized('legs', [b])] });
  const evaluated = (prior: TrialMemory, fixture: Row, turns = history(1), work?: { turn: number; figureId: string }[]) => {
    const B = prepare(prior, fixture, 1, turns, null, work).evaluation;
    return B ? stageRows<string>(B.request.messages, 'evaluate') : [];
  };
  assert.deepEqual(evaluated(alone, boundary), ['legs']);
  // The partner accepts the AI's earlier name for b now: the issue on b is no longer on an unnamed figure.
  const aiText = '二つ目って呼ぼうか。';
  const turns = history(1).map(t => t.turn === 2 ? { ...t, text: aiText } : t);
  const aiQuote = `q_2_0_${aiText.length}` as const;
  const offer = { figureId: b, name: '二つ目', quoteId: aiQuote, turn: 2, proposedBy: 'ai' as const };
  const offered = { ...alone, naming: { ...alone.naming, proposals: [...alone.naming.proposals, offer] } };
  assert.deepEqual(evaluated(offered, boundary, turns), ['legs']);
  const accept = { kind: 'accept', quoteId: quote(1), figureId: b, name: null, priorQuoteId: aiQuote, handling: 'adopt', mode: 'full', correctReferent: false };
  assert.deepEqual(evaluated(offered, { ...boundary, naming: [accept] }, turns), []);
  // Right after an agreement (on c, at the last AI turn, where the work was), a stay boundary offers P2 unless the partner
  // already began on a.
  const proposal = { figureId: c, name: '魚', quoteId: quote(0), turn: 2, proposedBy: 'human' as const };
  const settled = { ...alone, naming: { ...alone.naming, proposals: [...alone.naming.proposals, proposal],
    agreements: [...alone.naming.agreements, { proposal, evidenceQuoteId: quote(0), turn: 2, mode: 'full' as const }] } };
  const on = (f: string) => ({ target: { figures: [f], center: f, comparisonFigures: [] } });
  const onC = [{ turn: 2, figureId: c }];
  assert.deepEqual(evaluated(settled, on(a), history(1), onC), []);
  assert.deepEqual(evaluated(settled, on(b), history(1), onC), ['legs']);
  assert.deepEqual(evaluated(settled, on(c), history(1), onC), ['legs']);
});

test('audit: a revisit is offered only to targets B evaluated, also when the partner hands over the next step', () => {
  const handover = { gaps: [gap('explicit')], proposeNamesFor: [a], movement: { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) } };
  const { B, candidates } = stages(withLegs, handover, () => ({ namingImpact: 'can_proceed' }));
  const evaluated = stageRows<string>(B.request.messages, 'evaluate');
  assert.ok(evaluated.includes('legs'));
  // 'tip' (on a, answered at turn 2) is not left: the work is still on a (researcher decision #31649).
  assert.deepEqual(candidates.movement, { kinds: ['stay', 'revisit'], revisit: ['legs'] });
  // Without a handover or a possible P4 the P2 target is neither evaluated nor offered.
  const plain = stages(withLegs, { gaps: [gap('explicit')] });
  assert.deepEqual(stageRows<string>(plain.B.request.messages, 'evaluate').includes('legs'), false);
  assert.deepEqual(plain.candidates.movement.revisit, []);
});

test('audit: P5 needs every target figure shared; a repeated P3 needs progress and a partner not low/unknown to continue', () => {
  const both = { gaps: [gap('explicit', null, [a, b])], target: { figures: [a, b], center: a, comparisonFigures: [] } };
  const can = () => ({ namingImpact: 'can_proceed' as const });
  assert.deepEqual(stages(createTrialMemory(), { ...both, proposeNamesFor: [a] }, can).candidates.handling[0].actions, ['repair_now']);
  assert.deepEqual(stages(createTrialMemory(), { ...both, proposeNamesFor: [a, b] }, can).candidates.handling[0].actions, ['repair_now', 'practical']);
  // 'tip' was held by the AI at the last AI turn.
  const held = applyTrialUpdates(createTrialMemory({ newIssues: [issue('tip', [a])],
    attempts: [{ issueId: 'tip', attempt: { id: 'tip@2', turn: 2, kind: 'hold', origin: { kind: 'ai' }, evidence: [quote(0)] } }] }),
  { recognitions: [recognized('tip', [a], 'undetermined')] });
  const actions = (progress: string, partnerContinuation: string) => stages(held, { gaps: [gap('undetermined', 'tip')] },
    () => ({ progress, partnerContinuation } as Partial<V42Evaluation>)).candidates.handling[0];
  for (const [progress, partner, offered] of [['partial', 'high', true], ['advanced', 'medium', true], ['none', 'high', false],
    ['unknown', 'high', false], ['partial', 'low', false], ['partial', 'unknown', false]] as const) {
    const row = actions(progress, partner);
    assert.equal(row.previousAiHold, true);
    assert.equal(row.actions.includes('hold'), offered, progress + '/' + partner);
    assert.ok(row.actions.includes('gather'));
  }
});

// #31541: a handover ("次お願い") makes the next work AI-led; A's request and the partner's explicit moves stay.
const handedOver = { ...stay, kind: 'human', choose: 'ai', quoteId: quote(1) };
const plainRepair = { manipulation: 'p3_p4' as const };
const delegated = { kind: 'advance', quoteId: quote(1), initiator: 'human', requestedWork: { kind: 'delegate_to_ai' } };

test('handover: an explicit leave keeps the partner move; issues without a consistent candidate are held, not sent to C (re-audits)', () => {
  const leave = { ...gap('explicit', 'tip'), humanLed: 'carry', humanLedQuoteId: quote(1) };
  // A new undetermined issue outside the leave has no candidate consistent with the kept move (hold/gather wait, P5 is
  // not for undetermined issues). It is held; an ordinary gap with can_proceed on a shared target keeps P5, and the
  // eligible P2 stays selectable.
  const mixed = stages(withLegs, { gaps: [leave, gap('explicit', null, [c]), gap('undetermined', null, [b])], proposeNamesFor: [c],
    movement: handedOver }, () => ({ namingImpact: 'can_proceed' }));
  assert.deepEqual(mixed.material.handover, { requestedBy: 'human', quoteId: quote(1), leadAfter: 'ai', destinationChooser: 'ai',
    moveRequest: { by: 'human', quoteId: quote(1), leave: ['tip'] } });
  assert.deepEqual(mixed.material.initiative, { lead: 'unknown', quoteIds: [] });
  const [practicalId, heldId] = stageRows<string>(mixed.B.request.messages, 'evaluate').filter(id => id.includes('local'));
  assert.deepEqual(mixed.material.decide, [practicalId]);
  assert.deepEqual(mixed.candidates, { handling: [{ id: practicalId, gap: 'explicit', actions: ['practical'], previousAiHold: false }],
    movement: { kinds: ['stay', 'revisit'], revisit: ['legs'] } });
  // A row for the held issue is not part of the answer.
  assert.equal(rejection(() => mixed.C.decode(select([{ id: practicalId, action: 'practical' }, { id: heldId, action: 'gather' }]))).message,
    'invalid_v40_visual_decision');
  const partnerHold = { ...gap('explicit', null, [b]), humanLed: 'hold', humanLedQuoteId: quote(1) };
  for (const movement of [stay, { ...stay, kind: 'revisit', issueId: 'legs' }]) {
    const decision = mixed.C.decode(select([{ id: practicalId, action: 'practical' }], movement)) as VisualDecision;
    assert.deepEqual((decision.trace.selection as { held?: readonly string[] }).held, [heldId]);
    const { plan } = decision.selected;
    assert.deepEqual(plan.issues.map(i => [i.action.kind, 'origin' in i.action ? i.action.origin.kind : null]),
      [['carry', 'human'], ['practical', 'ai'], ['in_progress', null]]);
    for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
      const { execution, changes } = projectExecution(plan, strategy, plainRepair);
      assert.deepEqual([execution.root.kind, changes.length, execution.requestDirection, execution.handover?.leadAfter],
        [movement.kind === 'stay' ? 'human' : 'revisit', 0, delegated, 'ai'], strategy + movement.kind);
    }
    // A partner-led hold with P5 is a valid plan in both conditions as well.
    const withHold = stages(withLegs, { gaps: [leave, partnerHold, gap('explicit', null, [c])], proposeNamesFor: [c], movement: handedOver },
      () => ({ namingImpact: 'can_proceed' }));
    const row = withHold.candidates.handling[0];
    const held = (withHold.C.decode(select([{ id: row.id, action: 'practical' }], movement)) as VisualDecision).selected.plan;
    for (const strategy of ['bypass-enabled', 'repair-first'] as const) assert.equal(projectExecution(held, strategy, plainRepair).changes.length, 0);
  }
  // Only held issues and nothing to choose: C is not called and the held issue is recorded as held.
  const only = prepare(answered, { gaps: [leave, gap('undetermined', null, [c])], movement: handedOver }).evaluation!;
  const ids = stageRows<string>(only.request.messages, 'evaluate');
  const allowed = new Map(stageRows<V42PriorRecognition>(only.request.messages, 'priorRecognitions').map(r => [r.id, r.allowed]));
  const none = only.decode(JSON.stringify({ evaluations: ids.map(id => ({ id, ...evaluation,
    progress: allowed.get(id)!.progress[0], transition: allowed.get(id)!.transition[0] })) }));
  assert.equal(none.request, null);
  const selection = none.decision.trace.selection as { status: string; decide: readonly string[]; held?: readonly string[] };
  assert.deepEqual([selection.status, selection.decide, selection.held, none.decision.selected.plan.root.kind],
    ['not_called', [], [ids[0]], 'human']);
  // Diagnostics (audit #31572): B succeeded and C was legitimately skipped. B's and C's expectations are scored apart.
  const heldOnly = { selection: 'not_called' as const, evaluation: 'ok' as const };
  assert.deepEqual([heldOnlySkip(none.decision.trace.selection, false), heldOnlySkip(none.decision.trace.selection, true)], [true, false]);
  assert.deepEqual([expectedEvaluation(heldOnly), expectedV41Calls(heldOnly)], ['ok', 4]);
  assert.deepEqual([expectedEvaluation({ selection: 'not_called' }), expectedV41Calls({ selection: 'not_called' })], ['not_called', 3]);
  assert.deepEqual([expectedEvaluation({ selection: 'gap' }), expectedV41Calls({ selection: 'gap' })], ['ok', 5]);
  // A C skip without held issues, or with something left for C to choose, is not legitimate.
  const trace = none.decision.trace.selection as Record<string, unknown>;
  for (const broken of [{ ...trace, held: undefined }, { ...trace, decide: ['x'] }, { ...trace, status: 'ok' },
    { ...trace, candidates: { handling: [], movement: { kinds: ['stay', 'revisit'], revisit: ['legs'] } } }]) {
    assert.equal(heldOnlySkip(broken, false), false);
  }
});

// Researcher #31613: a partner who passes the figure under work for another figure leaves all its undecided sub-issues.
test('figure pass (#31613): every undecided sub-issue of the passed figure is held; a handover alone or a leave within the figure is not a pass', () => {
  const onA: Focus = { mode: 'single', figures: [a], center: a };
  const toC = { ...stay, kind: 'human', figureId: c, quoteId: quote(1) };
  // A destination the partner named on another figure: no per-issue leave is needed. Both sub-issues of a are held, C
  // has nothing to choose, and the plan keeps the partner's move with the sub-issues still undecided in both conditions.
  const passGaps = [gap('explicit', 'tip'), gap('undetermined', null, [a])];
  const B = prepare(answered, { gaps: passGaps, movement: toC }, 1, history(1), onA).evaluation!;
  const ids = stageRows<string>(B.request.messages, 'evaluate');
  const allowed = new Map(stageRows<V42PriorRecognition>(B.request.messages, 'priorRecognitions').map(r => [r.id, r.allowed]));
  const skipped = B.decode(JSON.stringify({ evaluations: ids.map(id => ({ id, ...evaluation,
    progress: allowed.get(id)!.progress[0], transition: allowed.get(id)!.transition[0] })) }));
  assert.equal(skipped.request, null);
  const trace = skipped.decision.trace.selection as { status: string; decide: readonly string[]; held?: readonly string[] };
  assert.deepEqual([trace.status, trace.decide, trace.held], ['not_called', [], ids]);
  const { plan } = skipped.decision.selected;
  assert.deepEqual([plan.root.kind, plan.issues.map(i => i.action.kind)], ['human', ['in_progress', 'in_progress']]);
  for (const strategy of ['bypass-enabled', 'repair-first'] as const) assert.equal(projectExecution(plan, strategy, plainRepair).changes.length, 0);
  // An issue on the destination figure is not passed and keeps its normal candidates.
  const there = stages(answered, { gaps: [...passGaps, gap('explicit', null, [c])], movement: toC }, () => ({}), history(1), onA);
  assert.deepEqual([there.material.decide.length, there.candidates.handling.map(h => h.actions)], [1, [['repair_now']]]);
  // Leaving one sub-issue for another aspect of the same figure passes no figure: the other sub-issue stays with C.
  const leave = { ...gap('explicit', 'tip'), humanLed: 'carry', humanLedQuoteId: quote(1) };
  const within = stages(answered, { gaps: [leave, gap('undetermined', null, [a])],
    movement: { ...toC, figureId: a, aspect: 'orientation' } }, () => ({}), history(1), onA);
  assert.deepEqual(within.candidates.handling.map(h => h.actions), [['hold', 'gather']]);
  // A handover with an explicit leave of a sub-issue of a passes a: its other sub-issues are held (no P5 either), and
  // a's old open issue is not offered as a revisit; another figure's issue is still a P2 target.
  const withEars = applyTrialUpdates(createTrialMemory({ newIssues: [issue('tip', [a]), issue('ears', [a]), issue('legs', [b])],
    attempts: [{ issueId: 'tip', attempt: { id: 'tip@2', turn: 2, kind: 'repair_now', evidence: [quote(0)] } }] }),
  { recognitions: [recognized('ears', [a]), recognized('legs', [b]), recognized('tip', [a])] });
  const handed = stages(withEars, { gaps: [leave, gap('explicit', null, [a])], proposeNamesFor: [a], movement: handedOver },
    () => ({ namingImpact: 'can_proceed' }));
  assert.deepEqual([handed.material.decide, handed.candidates], [[], { handling: [], movement: { kinds: ['stay', 'revisit'], revisit: ['legs'] } }]);
  const moved = (handed.C.decode(select([], { ...stay, kind: 'revisit', issueId: 'legs' })) as VisualDecision);
  assert.equal((moved.trace.selection as { held?: readonly string[] }).held?.length, 1);
  assert.deepEqual(moved.selected.plan.issues.map(i => i.action.kind), ['carry', 'in_progress']);
  // The same figure's old issue is a P2 target again once nothing passes it (handover alone, after work on b).
  const alone = stages(withEars, { gaps: [gap('explicit', 'tip')], movement: handedOver }, () => ({}), history(1),
    { mode: 'single', figures: [b], center: b });
  assert.deepEqual(alone.candidates.movement.revisit, ['ears', 'legs']);
});

test('figure pass recognized by A (audit #31618): held rows, no P2 or next figure on the passed figure, kept on failure', () => {
  const onA: Focus = { mode: 'single', figures: [a], center: a };
  const withEars = applyTrialUpdates(createTrialMemory({ newIssues: [issue('tip', [a]), issue('ears', [a]), issue('legs', [b])],
    attempts: [{ issueId: 'tip', attempt: { id: 'tip@2', turn: 2, kind: 'repair_now', evidence: [quote(0)] } }] }),
  { recognitions: [recognized('ears', [a]), recognized('legs', [b]), recognized('tip', [a])] });
  const pass = { figures: [a], quoteId: quote(1) };
  const choice = (decision: VisualDecision) => {
    const { root } = decision.selected.plan;
    return root.kind === 'human' && root.destination?.kind === 'ai_choice' ? root.destination.figures : null;
  };
  // "この図は一旦飛ばして、別の図をそちらで選んで。": a handover with no sub-issue exchange now. The pass is recorded in
  // the handover, a's old issue is no P2 target, and a is not among the next figures; the move survives a failed B.
  const skip = prepare(withEars, { gaps: [], movement: handedOver, figurePass: pass }, 1, history(1), onA);
  assert.deepEqual(skip.decision.trace.handover?.moveRequest, { by: 'human', quoteId: quote(1), leave: [], figures: [a] });
  assert.deepEqual(skip.decision.trace.figurePass, pass);
  assert.deepEqual(stageRows<string>(skip.evaluation!.request.messages, 'evaluate'), ['legs']);
  assert.deepEqual([choice(skip.decision), choice(skip.evaluation!.unavailable('request_failed'))], [[b, c], [b, c]]);
  // "次の作業は任せるよ。": a handover alone passes nothing; a's old issue stays a P2 target and a a next figure.
  const handed = prepare(withEars, { gaps: [], movement: handedOver }, 1, history(1), onA, [{ turn: 2, figureId: b }]);
  assert.ok(stageRows<string>(handed.evaluation!.request.messages, 'evaluate').includes('ears'));
  assert.deepEqual(choice(handed.decision), [a, b, c]);
  // The partner choosing the next work, two sub-issues of a and no per-issue carry: both are held and C is skipped.
  const partnerChooses = { ...handedOver, choose: 'human' };
  const both = prepare(withEars, { gaps: [gap('explicit', 'tip'), gap('undetermined', null, [a])], movement: partnerChooses,
    figurePass: pass }, 1, history(1), onA).evaluation!;
  const ids = stageRows<string>(both.request.messages, 'evaluate').filter(id => id === 'tip' || id.includes('local'));
  const allowed = new Map(stageRows<V42PriorRecognition>(both.request.messages, 'priorRecognitions').map(r => [r.id, r.allowed]));
  const skipped = both.decode(JSON.stringify({ evaluations: stageRows<string>(both.request.messages, 'evaluate').map(id => ({ id,
    ...evaluation, progress: allowed.get(id)!.progress[0], transition: allowed.get(id)!.transition[0] })) }));
  assert.deepEqual([skipped.request, (skipped.decision.trace.selection as { held?: readonly string[] }).held], [null, ids]);
  for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
    assert.equal(projectExecution(skipped.decision.selected.plan, strategy, plainRepair).changes.length, 0);
  }
  // A pass without a partner move, or one that includes the destination, is not a valid recognition.
  for (const fixture of [{ movement: stay, figurePass: pass }, { movement: { ...stay, kind: 'human', figureId: a, quoteId: quote(1) }, figurePass: pass }]) {
    assert.throws(() => prepare(withEars, { gaps: [], ...fixture }, 1, history(1), onA), /invalid_v40_visual_decision/);
  }
});

test('a stated empty figurePass keeps the figure: leaving one sub-issue and delegating the next one within it (audit #31621)', () => {
  const onA: Focus = { mode: 'single', figures: [a], center: a };
  const prior = applyTrialUpdates(createTrialMemory({ newIssues: [issue('ears', [a]), issue('tip', [a]), issue('wing', [a])] }),
    { recognitions: [recognized('ears', [a]), recognized('tip', [a]), recognized('wing', [a])] });
  const choice = (decision: VisualDecision) => {
    const { root } = decision.selected.plan;
    return root.kind === 'human' && root.destination?.kind === 'ai_choice' ? root.destination.figures : null;
  };
  // "耳だけ後にして、この図の先端と羽のどちらに戻るか任せるよ。": A states no figure pass and a partner-led carry of ears.
  const ears = { ...gap('explicit', 'ears'), humanLed: 'carry', humanLedQuoteId: quote(1) };
  const none = { figures: [], quoteId: null };
  // The figure stays open to the AI's choice and the partner's leave of ears stays. tip and wing were never left for work
  // on another figure, so they are no P2 targets (researcher decision #31649) and no B or C is called.
  const within = prepare(prior, { gaps: [ears], movement: handedOver, figurePass: none }, 1, history(1), onA);
  assert.deepEqual([within.evaluation, within.decision.trace.handover?.moveRequest], [undefined, { by: 'human', quoteId: quote(1), leave: ['ears'] }]);
  assert.deepEqual(choice(within.decision), [a, b, c]);
  assert.deepEqual(within.decision.selected.plan.issues.map(i => i.action.kind), ['carry']);
  // tip discussed now with a shared target and can_proceed: P5 stays (the partner's move is kept), not held.
  const now = stages(prior, { gaps: [ears, gap('explicit', 'tip')], proposeNamesFor: [a], movement: handedOver, figurePass: none },
    () => ({ namingImpact: 'can_proceed' }), history(1), onA);
  assert.deepEqual(now.candidates.handling.map(h => [h.id, h.actions]), [['tip', ['practical']]]);
  // A response without figurePass keeps the earlier reading: the partner-led carry leaves its whole figure.
  const legacy = prepare(prior, { gaps: [ears], movement: handedOver }, 1, history(1), onA);
  assert.deepEqual([legacy.evaluation, choice(legacy.decision)], [undefined, [b, c]]);
});

// RoyalArrhenius past-implementation comparison (#31636) §2 and §3.
test('an ordinary exchange on another figure leaves the issue for P2; a figure pass never extends to a compared figure (#31636)', () => {
  const onB: Focus = { mode: 'single', figures: [b], center: b };
  // §2: turns 1–2 a mismatch on a and the AI's repair; turns 3–4 an ordinary exchange on b; turn 5 "次の選択は任せるよ".
  const prior = applyTrialUpdates(createTrialMemory({ newIssues: [issue('tip', [a])],
    attempts: [{ issueId: 'tip', attempt: { id: 'tip@2', turn: 2, kind: 'repair_now', evidence: [quote(0)] } }] }),
  { recognitions: [recognized('tip', [a])] });
  const noTarget = { target: { figures: [], center: null, comparisonFigures: [] }, movement: { ...handedOver, quoteId: quote(2) } };
  const turns = history(2);
  const delegated = prepare(prior, noTarget, 2, turns, onB).evaluation!;
  assert.deepEqual(stageRows<string>(delegated.request.messages, 'evaluate'), ['tip']);
  // The same turn right after the AI's repair on a (attention still on a) offers no P2.
  assert.equal(prepare(prior, noTarget, 2, turns, { mode: 'single', figures: [a], center: a }).evaluation, undefined);
  // Audit #31641 / researcher decision #31649: turns 5–6 "少し待って、紙を直すね" / "うん、待つよ" (no target) come between
  // the exchange on b and the handover at turn 7. The work on b (recognized at turn 4) still counts; work on a itself, a
  // turn no later than the repair, or no recorded work elsewhere does not.
  type Work = { turn: number; figureId: string }[];
  const later = (entries: Work) =>
    prepare(prior, { ...noTarget, movement: { ...handedOver, quoteId: quote(3) } }, 3, history(3), null, entries).evaluation;
  assert.deepEqual(stageRows<string>(later([{ turn: 4, figureId: b }])!.request.messages, 'evaluate'), ['tip']);
  for (const entries of [[{ turn: 4, figureId: a }], [{ turn: 2, figureId: b }], []]) {
    assert.equal(later(entries), undefined, JSON.stringify(entries));
  }
  // #31649: neither sub-issue records nor the AI's own carry are work; without figure work elsewhere they offer no P2.
  const carried = applyTrialUpdates(prior, { newIssues: [issue('ear', [b])], attempts: [
    { issueId: 'tip', attempt: { id: 'tip@4', turn: 4, kind: 'carry', evidence: [quote(1)], origin: { kind: 'ai' },
      destination: { kind: 'figure', figureId: b } } },
    { issueId: 'ear', attempt: { id: 'ear@6', turn: 6, kind: 'repair_now', evidence: [quote(2)] } }] });
  assert.equal(prepare(carried, { ...noTarget, movement: { ...handedOver, quoteId: quote(3) } }, 3, history(3), null, [])
    .evaluation, undefined);
  // Audit #31651 / researcher #31653: the work is A's work recognition, not the referred target. "次は二つ目にしようか？
  // どれにするかは任せるよ。" refers to b with no work on it: no P2. The same turn with real work on b offers it.
  const proposal = { ...noTarget, target: { figures: [b], center: b, comparisonFigures: [] }, work: null };
  assert.equal(prepare(prior, proposal, 2, turns, null, []).evaluation, undefined);
  // A can still refer to b while declining a move there or comparing it with a. Neither starts work on b.
  for (const [text, comparisonFigures] of [['二つ目にはまだ移らず、次は任せるよ。', []],
    ['二つ目も一つ目と同じ向きだね。次は任せるよ。', [a]]] as const) {
    const current = [...turns.slice(0, -1), { ...turns.at(-1)!, text }];
    const target = { ...proposal.target, comparisonFigures };
    const movement = { ...handedOver, quoteId: `q_5_0_${text.length}` };
    assert.equal(prepare(prior, { ...proposal, target, movement }, 2, current, onB, []).evaluation, undefined);
  }
  const worked = prepare(prior, { ...proposal, work: { figureId: b, quoteId: quote(2) } }, 2, turns, null, []).evaluation;
  assert.deepEqual(worked && stageRows<string>(worked.request.messages, 'evaluate'), ['tip']);
  // Audit #31644: after a failed A the previous attention (b) is only carried over. With a history, only its recorded
  // turns count: no work elsewhere after the AI's revisit at 4 offers no P2, later recorded work on b does.
  const revisited = applyTrialUpdates(prior, { attempts: [{ issueId: 'tip',
    attempt: { id: 'tip@4', turn: 4, kind: 'revisit', evidence: [quote(0)] } }] });
  const afterFailure = (entries: Work) => prepare(revisited,
    { ...noTarget, movement: { ...handedOver, quoteId: quote(3) } }, 3, history(3), onB, entries).evaluation;
  assert.equal(afterFailure([{ turn: 2, figureId: a }, { turn: 4, figureId: b }]), undefined);
  assert.deepEqual(stageRows<string>(afterFailure([{ turn: 4, figureId: b }, { turn: 6, figureId: b }])!.request.messages,
    'evaluate'), ['tip']);
  // §3: centre a, b compared; "aは置いてcに移ろう。比較したbは向きが違っても同じ図形だね". A passes a only.
  const compared: Focus = { mode: 'compare', figures: [a, b], center: a };
  const toC = { ...stay, kind: 'human', figureId: c, quoteId: quote(1) };
  const onBGap = gap('explicit', null, [b]);
  const fixture = { gaps: [onBGap], proposeNamesFor: [b], movement: toC };
  const can = () => ({ namingImpact: 'can_proceed' as const });
  for (const extra of [{ figurePass: { figures: [a], quoteId: quote(1) } }, {}]) {
    const run = stages(answered, { ...fixture, ...extra }, can, history(1), compared);
    assert.deepEqual(run.candidates.handling.map(h => h.actions), [['repair_now', 'practical']], JSON.stringify(extra));
  }
});

test('a destination issue corrected to another figure this turn is judged on the corrected figure (audit #31618 item 2)', () => {
  const onA: Focus = { mode: 'single', figures: [a], center: a };
  const prior = applyTrialUpdates(createTrialMemory({ newIssues: [issue('tip', [a]), issue('ears', [a])],
    attempts: [{ issueId: 'tip', attempt: { id: 'tip@2', turn: 2, kind: 'repair_now', evidence: [quote(0)] } }] }),
  { recognitions: [recognized('ears', [a]), recognized('tip', [a])] });
  // "この図は飛ばそう。前の耳は二つ目の図のことだよ。その耳の話に戻ろう。"
  const ears = { ...gap('explicit', 'ears', [b]), correctReferent: true, evidence: [quote(0), quote(1)] };
  const toEars = { ...stay, kind: 'human', issueId: 'ears', quoteId: quote(1) };
  const run = stages(prior, { gaps: [ears, gap('explicit', 'tip'), gap('undetermined', null, [a])], movement: toEars },
    () => ({}), history(1), onA);
  assert.deepEqual(run.material.decide, ['ears']);
  const decision = run.C.decode(select([{ id: 'ears', action: 'repair_now' }])) as VisualDecision;
  assert.equal((decision.trace.selection as { held?: readonly string[] }).held?.length, 2);
  assert.deepEqual(decision.selected.plan.destinationSubject?.figures, [b]);
  // The earlier recognition stays in memory.
  assert.deepEqual(prior.issues.find(i => i.id === 'ears')?.figures, [a]);
});

test('re-audit 3 (#31565 item 1): after a partner-led carry and a handover, the AI still chooses the destination', () => {
  const leave = { ...gap('explicit', 'tip'), humanLed: 'carry', humanLedQuoteId: quote(1) };
  const { B, C, candidates } = stages(withLegs, { gaps: [leave], movement: handedOver });
  assert.deepEqual(stageRows<string>(B.request.messages, 'evaluate'), ['legs']);
  assert.deepEqual(candidates, { handling: [], movement: { kinds: ['stay', 'revisit'], revisit: ['legs'] } });
  const { plan } = (C.decode(select([], { ...stay, kind: 'revisit', issueId: 'legs' })) as VisualDecision).selected;
  assert.deepEqual([plan.root.kind, plan.requests.direction, plan.issues[0].action.kind], ['revisit', delegated, 'carry']);
  // A destination the partner named directly leaves nothing for the AI to choose.
  const named = { ...stay, kind: 'human', figureId: c, quoteId: quote(1) };
  assert.equal(prepare(withLegs, { gaps: [leave], movement: named }).evaluation, undefined);
});

test('handover alone is not a leave: AI-led choices follow the condition and a refused P4 cancels only its move (audit F2)', () => {
  const both = { gaps: [gap('explicit', 'tip'), gap('undetermined', null, [c])], movement: handedOver };
  const { C, candidates, material } = stages(withLegs, both);
  assert.deepEqual(material.handover.moveRequest.leave, []);
  assert.deepEqual(candidates.handling.map(h => h.actions), [['repair_now', 'carry'], ['hold', 'gather']]);
  const local = candidates.handling[1].id;
  // Carrying one issue to the next work while gathering on another is contradictory in one turn.
  for (const movement of [stay, { ...stay, kind: 'revisit', issueId: 'legs' }]) {
    assert.equal(rejection(() => C.decode(select([{ id: 'tip', action: 'carry' }, { id: local, action: 'gather' }], movement))).message,
      'invalid_v42_selection:move_while_waiting', movement.kind);
  }
  // Waiting on a current issue keeps the AI on the current work; the handover stays recorded.
  const waiting = (C.decode(select([{ id: 'tip', action: 'repair_now' }, { id: local, action: 'gather' }])) as VisualDecision).selected.plan;
  assert.deepEqual([waiting.root.kind, waiting.requests.direction], ['stay', delegated]);
  // The AI's own P4 to the delegated next work: refused under repair-first, only the move it needed disappears.
  const single = stages(withLegs, { gaps: [gap('explicit', 'tip')], movement: handedOver }).C;
  for (const movement of [stay, { ...stay, kind: 'revisit', issueId: 'legs' }]) {
    const carried = (single.decode(select([{ id: 'tip', action: 'carry' }], movement)) as VisualDecision).selected.plan;
    const bypass = projectExecution(carried, 'bypass-enabled', plainRepair).execution;
    const refused = projectExecution(carried, 'repair-first', plainRepair);
    assert.deepEqual([bypass.root.kind, bypass.issues[0].action.kind], [movement.kind === 'stay' ? 'human' : 'revisit', 'carry']);
    assert.deepEqual([refused.execution.root.kind, refused.execution.issues[0].action.kind, refused.execution.requestDirection],
      ['stay', 'repair_now', delegated], movement.kind);
  }
});

test('handover: a standalone P2 or the delegated new figure is AI-led work that no refusal removes', () => {
  const { C, candidates } = stages(withLegs, { movement: handedOver });
  assert.deepEqual(candidates, { handling: [], movement: { kinds: ['stay', 'revisit'], revisit: ['legs'] } });
  for (const movement of [stay, { ...stay, kind: 'revisit', issueId: 'legs' }]) {
    const { plan } = (C.decode(select([], movement)) as VisualDecision).selected;
    const { execution, changes } = projectExecution(plan, 'repair-first', plainRepair);
    assert.deepEqual([execution.root.kind, changes.length, execution.requestDirection],
      [movement.kind === 'stay' ? 'human' : 'revisit', 0, delegated], movement.kind);
  }
});

test('re-audit 2: with a handover, a failed B or C keeps the delegation and the handover but does not leave AI-led issues', () => {
  const fixture = { gaps: [gap('undetermined')], movement: handedOver };
  const { candidates, C } = stages(createTrialMemory(), fixture);
  assert.deepEqual(candidates.handling.map(h => h.actions), [['hold', 'gather']]);
  const B = prepare(createTrialMemory(), fixture).evaluation!;
  for (const failed of [B.unavailable('invalid_response'), C.unavailable('invalid_response')]) {
    const { plan } = failed.selected;
    assert.deepEqual([plan.root.kind, plan.arrival, plan.requests.direction, plan.handover?.leadAfter, failed.trace.handover?.quoteId],
      ['stay', null, delegated, 'ai', quote(1)]);
    assert.deepEqual(projectExecution(plan, 'repair-first', plainRepair).execution.handover, plan.handover);
  }
});

test('re-audit 3: the move to new work excludes figures named this turn; a boundary P2 follows a partner already on a figure', () => {
  const aiText = '二つ目って呼ぼうか。';
  const turns = history(1).map(t => t.turn === 2 ? { ...t, text: aiText } : t);
  const aiQuote = `q_2_0_${aiText.length}` as const;
  const offer = { figureId: b, name: '二つ目', quoteId: aiQuote, turn: 2, proposedBy: 'ai' as const };
  const named = { ...answered, naming: { ...answered.naming, proposals: [...answered.naming.proposals, offer] } };
  const accept = { kind: 'accept', quoteId: quote(1), figureId: b, name: null, priorQuoteId: aiQuote, handling: 'adopt', mode: 'full', correctReferent: false };
  const { C } = stages(named, { gaps: [gap('explicit', 'tip')], naming: [accept] }, () => ({}), turns);
  const { plan } = (C.decode(select([{ id: 'tip', action: 'carry' }], { ...stay, kind: 'advance', choose: 'ai' })) as VisualDecision).selected;
  assert.deepEqual(plan.root.kind !== 'stay' && plan.root.destination, { kind: 'ai_choice', figures: [c] });
  const handed = stages(named, { gaps: [gap('explicit', 'tip')], naming: [accept], movement: handedOver }, () => ({}), turns);
  const kept = (handed.C.decode(select([{ id: 'tip', action: 'repair_now' }], stay)) as VisualDecision).selected.plan;
  assert.equal(kept.root.kind, 'stay');
  const delegatedOnly = prepare(named, { naming: [accept], movement: handedOver }, 1, turns).decision.selected.plan;
  assert.deepEqual(delegatedOnly.root.kind === 'human' && delegatedOnly.root.destination, { kind: 'ai_choice', figures: [a, c] });
  // Past mismatches on a and b, an agreement on c at the last AI turn, and the partner now asks about another part of a.
  const proposal = { figureId: c, name: '魚', quoteId: quote(0), turn: 2, proposedBy: 'human' as const };
  const base2 = applyTrialUpdates(createTrialMemory({ newIssues: [issue('tip', [a]), issue('legs', [b])] }),
    { recognitions: [recognized('tip', [a]), recognized('legs', [b])] });
  const settled = { ...base2, naming: { ...base2.naming, proposals: [proposal],
    agreements: [{ proposal, evidenceQuoteId: quote(0), turn: 2, mode: 'full' as const }] } };
  const onA = { target: { figures: [a], center: a, comparisonFigures: [] }, initiative: { lead: 'human', quoteIds: [quote(1)] } };
  const boundary = stages(settled, onA, () => ({}), history(1), { mode: 'single', figures: [c], center: c });
  assert.deepEqual(stageRows<string>(boundary.B.request.messages, 'evaluate'), ['tip']);
  assert.deepEqual(boundary.candidates.movement, { kinds: ['stay', 'revisit'], revisit: ['tip'] });
  assert.equal(rejection(() => boundary.C.decode(select([], { ...stay, kind: 'revisit', issueId: 'legs' }))).message,
    'invalid_v42_selection:outside_candidates');
});

test('re-audit 4: a neutral turn after an AI hold does not reset the repeated-P3 conditions', () => {
  const prior = applyTrialUpdates(createTrialMemory({ newIssues: [issue('tip', [a])], attempts: [
    { issueId: 'tip', attempt: { id: 'tip@2', turn: 2, kind: 'hold', origin: { kind: 'ai' }, evidence: [quote(0)] } },
    { issueId: 'tip', attempt: { id: 'tip@4', turn: 4, kind: 'in_progress', evidence: [quote(1)] } }] }),
  { recognitions: [recognized('tip', [a], 'undetermined')] });
  const repeat = { ...gap('undetermined', 'tip'), quoteId: quote(2), evidence: [quote(2)] };
  const { candidates } = stages(prior, { gaps: [repeat] }, () => ({ progress: 'none', partnerContinuation: 'low' } as Partial<V42Evaluation>),
    history(2));
  assert.deepEqual(candidates.handling.map(h => [h.previousAiHold, h.actions]), [[true, ['gather', 'carry']]]);
});

test('#31685: a held existing issue is not a P4 source; the figure pass, handover and P2 still reach C and Jev', async () => {
  // A has recorded work on a after the open legs issue on b. A pass is not further work.
  const text = 'この図は飛ばして、次は任せるよ。';
  const turns = [...history(1).slice(0, -1), { turn: 3, speaker: 'human' as const, text }];
  const quoteId = `q_3_0_${text.length}`;
  const pass = { figurePass: { figures: [a], quoteId }, movement: { ...handedOver, quoteId }, work: null };
  const existing = { ...gap('explicit', 'tip'), quoteId, evidence: [quoteId] };
  const fresh = { ...gap('explicit'), quoteId, evidence: [quoteId] };
  for (const gaps of [[existing], [fresh], [existing, fresh]]) {
    const { B, C, candidates, material } = stages(withLegs, { gaps, ...pass }, undefined, turns, null, [{ turn: 2, figureId: a }]);
    const evaluated = stageRows<string>(B.request.messages, 'evaluate');
    const held = evaluated.filter(id => id !== 'legs');
    assert.ok(evaluated.includes('legs'));
    assert.equal(held.length, gaps.length);
    assert.deepEqual([material.decide, candidates.handling, candidates.movement],
      [[], [], { kinds: ['stay', 'revisit'], revisit: ['legs'] }]);
    for (const id of held) assert.throws(() => C.decode(select([{ id, action: 'carry' }])), /invalid_v40_visual_decision/);
    const viaJev = await jevAnswering({ movement: 'revisit_1' }).run(C.request!.messages);
    assert.ok('text' in viaJev);
    const decision = C.decode(viaJev.text) as VisualDecision;
    assert.deepEqual((decision.trace.selection as { held?: readonly string[] }).held, held);
    const { plan } = decision.selected;
    for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
      const { execution } = projectExecution(plan, strategy, plainRepair);
      assert.deepEqual([execution.root.kind, execution.root.kind !== 'stay' && execution.root.destination, execution.issues.map(i => i.action.kind),
        execution.requestDirection?.kind], ['revisit', { kind: 'issue', issueId: 'legs' }, held.map(() => 'in_progress'), 'advance'], strategy);
    }
  }
});

test('audit #31569: the selection trace records the issues C answers; the Jev arm accepts C requests with held issues', async () => {
  const leave = { ...gap('explicit', 'tip'), humanLed: 'carry', humanLedQuoteId: quote(1) };
  const can = () => ({ namingImpact: 'can_proceed' as const });
  const cases = [
    { gaps: [leave, gap('explicit', null, [c]), gap('undetermined', null, [b])], proposeNamesFor: [c], movement: handedOver },
    { gaps: [leave, gap('undetermined', null, [b]), gap('explicit', null, [c])], proposeNamesFor: [c], movement: handedOver },
    { gaps: [leave, gap('undetermined', null, [c])], movement: handedOver },
  ];
  // CI has only the model-facing agreed sections (as in tests/v42-jev-selection.test.ts).
  const lines = V42_AGREED_INSTRUCTIONS.split('\n').concat(Array.from({ length: 62 }, (_, i) => 'excluded_line_' + (129 + i)));
  const model = 'typesafe/jev-1.14-20261014';
  for (const fixture of cases) {
    const { B, C, material } = stages(withLegs, fixture, can);
    const evaluated = stageRows<string>(B.request.messages, 'evaluate');
    const held = evaluated.filter(id => id !== 'legs' && !material.decide.includes(id));
    assert.equal(held.length, 1);
    let sent = 0;
    const proxy: JevProxy = { async participantUsageChoices(payload: { questions: Record<string, { criteria: Record<string, string> }> }) {
      sent++;
      const answers = Object.fromEntries(Object.entries(payload.questions).map(([key, q]) => {
        const labels = Object.keys(q.criteria);
        return [key, { type: 'choice', choice: labels.at(-1), probabilities: Object.fromEntries(labels.map(l => [l, 1 / labels.length])), confidence: 0.5 }];
      }));
      return { status: 200, data: { id: 'gen-test', model, answers } };
    } } as JevProxy;
    const result = await selectWithJev(proxy, model, C.request!.messages, { lines, check() {}, write() {} });
    assert.equal(sent, 1);
    assert.ok('text' in result);
    const decision = C.decode(result.text) as VisualDecision;
    const trace = decision.trace.selection as { decide: readonly string[]; held?: readonly string[] };
    assert.deepEqual([trace.decide, trace.held], [material.decide, held]);
    const failed = C.unavailable('invalid_response').trace.selection as { decide: readonly string[]; held?: readonly string[] };
    assert.deepEqual([failed.decide, failed.held], [material.decide, held]);
  }
});
