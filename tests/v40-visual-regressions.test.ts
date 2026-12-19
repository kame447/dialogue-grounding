import assert from 'node:assert/strict';
import test from 'node:test';
import { stagedDecision } from './support/v40-staged-decision.ts';
import { prepareVisualDecision, visualDecisionRepairHint, VISUAL_DECISION_SHAPE } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { VisualDecisionInput, VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import type { QuoteId } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { createTrialMemory, issueStatus } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { applyNamingChoices, currentNamingAgreement, emptyNamingLedger } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns, type TrialTurnState } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import type { PublicTurn } from '../dialogue-model/runtime/v26/contract.ts';
import { resolveWorkerV39 } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';

const [a, b, c] = slots;
const human = (turn: number, text: string): PublicTurn => ({ turn, speaker: 'human', text });
const ai = (turn: number, text: string): PublicTurn => ({ turn, speaker: 'ai', text });
const quoteId = (turn: PublicTurn): QuoteId => `q_${turn.turn}_0_${turn.text.length}`;
const base = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  target: { figures: [], center: null, comparisonFigures: [] }, references: [], observations: [], replies: [],
  naming: [], proposeNamesFor: [], gaps: [],
  movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null },
  close: 'continue', ...overrides,
});
const gap = (turn: PublicTurn, overrides: Record<string, unknown> = {}) => ({
  existingIssueId: null, quoteId: quoteId(turn), figures: [a], correctReferent: false,
  aspect: 'whole', gap: 'explicit', ownView: '細い部分が二本見える', partnerView: '細い部分が一本だと述べている',
  discrepancy: '細い部分の数が違う', evidence: [quoteId(turn)], action: 'repair_now',
  origin: 'ai', originQuoteId: null, actual: 'no_gain', continueHere: 'low', benefitElsewhere: 'yes', ...overrides,
});
function prepare(publicTurns: readonly PublicTurn[], changes: Partial<VisualDecisionInput> = {}) {
  return prepareVisualDecision({ task: '見え方をすり合わせて呼び名を決めよう。', publicTurns,
    own: { ownImage, ownAnchors: anchors }, observationMemo, prior: createTrialMemory(), previousAttention: null, ...changes });
}
function decode(prepared: ReturnType<typeof prepare>, value: ReturnType<typeof base>) {
  const first = prepared.decode(JSON.stringify(stagedDecision(prepared.request, value)));
  // Unit tests for destination validation exercise composition independently of the runtime call gate.
  return first.request || (value.movement as { kind: string }).kind === 'revisit'
    ? first.decode(JSON.stringify(stagedDecision(first.request ?? { stage: 'selection', messages: [] }, value))) : first.decision;
}
function material(request: VisualDecisionRequest) {
  const messages = request.messages.filter(message => message.role === 'user' && typeof message.content === 'string');
  assert.equal(messages.length, 1, 'the requested <20k material should be one independent JSON message');
  return JSON.parse(messages[0].content as string);
}

test('visual input pressure retains current public evidence and the relevant issue without editing durable history', () => {
  const history: PublicTurn[] = Array.from({ length: 100 }, (_, i) => ({ turn: i + 1,
    speaker: i % 2 ? 'ai' : 'human', text: `以前の説明${i}。` + '長い輪郭の説明。'.repeat(90) }));
  const current = human(101, 'その図形の細い部分は、二つあるの？');
  const publicTurns = [...history, current];
  const prior = createTrialMemory({ newIssues: [
    { id: 'active_shape_difference', figures: [b], point: '細い部分の数が違う', evidence: [quoteId(history[0])] },
    ...Array.from({ length: 90 }, (_, i) => ({ id: `unrelated_${i}`, figures: [c],
      point: '前の別の輪郭。'.repeat(45), evidence: [quoteId(history[i])] })),
  ] });
  const before = structuredClone({ publicTurns, prior });
  const prepared = prepare(publicTurns, { prior, previousAttention: { mode: 'single', figures: [b], center: b }, maxChars: 18_000 });
  const sent = material(prepared.request), report = prepared.request.inputBudget;
  assert.ok(report && report.originalChars > 40_000 && report.sentChars <= 18_000);
  assert.equal(report.judgmentIncomplete, true);
  assert.equal(sent.currentHuman.find((quote: { id: string }) => quote.id === quoteId(current))?.text, current.text);
  assert.equal(sent.evidence.quotes[quoteId(current)].text, current.text);
  assert.equal(sent.evidence.quotes[quoteId(current)].unavailable, undefined);
  assert.equal(sent.latestAi.text, history.at(-1)!.text);
  assert.deepEqual(sent.issues.map((issue: { id: string }) => issue.id), ['active_shape_difference']);
  assert.ok(sent.evidence.quotes[quoteId(history[0])], 'retained issue evidence must still resolve');
  assert.deepEqual({ publicTurns, prior }, before);

  const answered = decode(prepared, base({ target: { figures: [b], center: b, comparisonFigures: [] },
    replies: [{ quoteId: quoteId(current), kind: 'answer' }] }));
  assert.equal(answered.selected.branch, 'ordinary');
  assert.deepEqual(answered.selected.plan.replies, [{ quoteId: quoteId(current), kind: 'answer' }]);
  assert.equal(answered.summary.omittedEvidence, true);
  const unavailable = prepared.unavailable('request_failed');
  assert.equal(unavailable.selected.branch, 'unassessed');
  assert.equal(unavailable.summary.assessmentStatus, 'unavailable');
  assert.equal(unavailable.trace.inputBudget?.judgmentIncomplete, true);
});

test('repeated target references to one public quote are unioned while comparison figures stay separate', () => {
  const current = human(1, 'この二つは、さっきの図形より細いね。');
  const selected = decode(prepare([current]), base({
    target: { figures: [a, b], center: b, comparisonFigures: [c] },
    references: [
      { quoteId: quoteId(current), role: 'target', figures: [a] },
      { quoteId: quoteId(current), role: 'target', figures: [b] },
      { quoteId: quoteId(current), role: 'target', figures: [a] },
      { quoteId: quoteId(current), role: 'comparison', figures: [c] },
    ],
  }));
  assert.equal(selected.recognition.status, 'ok');
  if (selected.recognition.status !== 'ok') return;
  const mention = `m_${quoteId(current).slice(2)}`;
  assert.deepEqual(selected.recognition.referents.values[mention], [a, b]);
  assert.deepEqual(selected.summary.target, { figures: [a, b], center: b, comparisonFigures: [c] });
  assert.deepEqual(selected.recognition.naming, []);
});

test('a human-selected target replaces previous global attention while a real comparison may retain multiple targets', () => {
  const current = human(1, '船と同じくらいの大きさの、別の図形を見よう。');
  const previousAttention = { mode: 'global' as const, figures: [a, b, c], center: null };
  const prepared = prepare([current], { previousAttention });
  const instructions = String(prepared.request.messages[0].content);
  assert.match(instructions, /今回の相手発話を読んで参照先を理解した時点/);
  assert.match(instructions, /previousAttention をそのままコピーしない/);
  assert.match(instructions, /相手が今回新しい図形を選んだなら、その新しい対象へ target を更新/);
  const selected = decode(prepared, base({ target: { figures: [b], center: b, comparisonFigures: [a] },
    references: [{ quoteId: quoteId(current), role: 'target', figures: [b] },
      { quoteId: quoteId(current), role: 'comparison', figures: [a] }],
    movement: { kind: 'human', figureId: b, issueId: null, aspect: null, choose: 'none', quoteId: quoteId(current) },
  }));
  assert.deepEqual(selected.summary.target, { figures: [b], center: b, comparisonFigures: [a] });
  assert.equal(selected.selected.plan.root.kind, 'human');
  assert.deepEqual(selected.selected.plan.root.destination, { kind: 'figure', figureId: b });
  assert.equal(selected.recognition.status, 'ok');
  if (selected.recognition.status !== 'ok') return;
  assert.deepEqual(selected.recognition.referents.values[`m_${quoteId(current).slice(2)}`], [b]);
  assert.deepEqual(previousAttention.figures, [a, b, c]);

  const comparison = human(1, '船と隣の図形を比べてから、隣の図形へ進もう。');
  const compared = decode(prepare([comparison], { previousAttention }), base({
    target: { figures: [a, b], center: null, comparisonFigures: [a] },
    references: [{ quoteId: quoteId(comparison), role: 'target', figures: [a, b] },
      { quoteId: quoteId(comparison), role: 'comparison', figures: [a] }],
    replies: [{ quoteId: quoteId(comparison), kind: 'answer' }],
    movement: { kind: 'human', figureId: b, issueId: null, aspect: null, choose: 'none', quoteId: quoteId(comparison) },
  }));
  assert.deepEqual(compared.summary.target, { figures: [a, b], center: null, comparisonFigures: [a] });
  assert.equal(compared.recognition.status, 'ok');
  if (compared.recognition.status === 'ok') {
    assert.deepEqual(compared.recognition.referents.values[`m_${quoteId(comparison).slice(2)}`], [a, b]);
  }
});

test('carrying a gap requires genuinely different work and delegated selection excludes every carried figure', () => {
  const current = human(1, 'まだこちらには一本だけに見える。');
  const prepared = prepare([current]);
  const carrying = gap(current, { action: 'carry' });
  const movement = { kind: 'advance', figureId: a, issueId: null, aspect: null, choose: 'none', quoteId: null };
  assert.throws(() => decode(prepared, base({ gaps: [carrying], movement })), /invalid_v40_visual_decision/);
  assert.throws(() => decode(prepared, base({ gaps: [carrying], movement: { ...movement, aspect: 'whole' } })), /invalid_v40_visual_decision/);
  assert.doesNotThrow(() => decode(prepared, base({ gaps: [carrying], movement: { ...movement, aspect: 'orientation' } })));
  const delegated = decode(prepared, base({ gaps: [carrying], movement: { ...movement, figureId: null, choose: 'ai' } }));
  assert.deepEqual(delegated.selected.plan.root, { kind: 'advance', destination: { kind: 'ai_choice', figures: [b, c] } });
  assert.deepEqual(delegated.selected.plan.issues[0].subject.figures, [a]);
  assert.throws(() => decode(prepared, base({ gaps: [gap(current, { action: 'carry', figures: [a, b, c] })],
    movement: { ...movement, figureId: null, choose: 'ai' } })), /invalid_v40_visual_decision/);
});

test('an existing issue cannot be carried back to itself or rebound without the original and current evidence', () => {
  const earlier = human(1, '細い部分は一本だと思う。');
  const current = human(3, '前に言ったのは、もう一つの図形のほうだよ。');
  const prior = createTrialMemory({ newIssues: [{ id: 'parts', figures: [a], point: earlier.text, evidence: [quoteId(earlier)] }] });
  const prepared = prepare([earlier, ai(2, 'こちらでは二本に見える。'), current], { prior });
  const correction = gap(current, { existingIssueId: 'parts', figures: [b], correctReferent: true,
    evidence: [quoteId(earlier), quoteId(current)] });
  assert.throws(() => decode(prepared, base({ gaps: [{ ...correction, correctReferent: false }] })), /invalid_v40_visual_decision/);
  assert.throws(() => decode(prepared, base({ gaps: [{ ...correction, evidence: [quoteId(current)] }] })), /invalid_v40_visual_decision/);
  const valid = decode(prepared, base({ gaps: [correction] }));
  assert.deepEqual(valid.targetCorrections, [{ issueId: 'parts', figures: [b], evidence: [quoteId(current), quoteId(earlier)] }]);
  assert.deepEqual(valid.selected.plan.issues[0].subject.figures, [b]);
  assert.deepEqual(prior.issues[0].figures, [a]);
  assert.throws(() => decode(prepared, base({ gaps: [gap(current, { existingIssueId: 'parts', action: 'carry', evidence: [quoteId(earlier)] })],
    movement: { kind: 'advance', figureId: null, issueId: 'parts', aspect: null, choose: 'none', quoteId: null } })), /invalid_v40_visual_decision/);
});

test('a short confirmation and explicit target correction reuse the full pending name and original proposal identity', () => {
  const name = '首下げた馬';
  const offer = human(1, `「${name}」でどう？`);
  const source = { quoteId: quoteId(offer), proposedBy: 'human' as const, figureId: a,
    span: { start: offer.text.indexOf(name), end: offer.text.indexOf(name) + name.length, name } };
  const prior = { ...createTrialMemory(), naming: { ...emptyNamingLedger(), humanSources: [source], unadoptedHumanProposalQuoteIds: [source.quoteId] } };
  const current = human(3, '別の図形のほう。その呼び名でいい？');
  const prepared = prepare([offer, ai(2, '今の図形のことかな。'), current], { prior });
  const act = { kind: 'reconfirm', quoteId: quoteId(current), name: null, figureId: a,
    priorQuoteId: source.quoteId, handling: 'adopt', mode: 'full', correctReferent: false };
  const confirmed = decode(prepared, base({ naming: [act] }));
  assert.deepEqual(confirmed.trace.rejectedNaming, []);
  assert.deepEqual(confirmed.selected.plan.naming, [{ kind: 'adopt_human_proposal', quoteId: source.quoteId, source, mode: 'full' }]);
  const corrected = decode(prepared, base({ naming: [{ ...act, kind: 'correct', figureId: b, correctReferent: true }] }));
  assert.deepEqual(corrected.trace.rejectedNaming, []);
  const choice = corrected.selected.plan.naming[0];
  assert.equal(choice.kind, 'adopt_human_proposal');
  if (choice.kind !== 'adopt_human_proposal') return;
  assert.equal(choice.quoteId, source.quoteId);
  assert.deepEqual(choice.source?.span, source.span);
  assert.equal(choice.source?.figureId, b);
  assert.deepEqual(choice.source?.corrections, [{ quoteId: quoteId(current), figureId: a, span: source.span }]);
  assert.throws(() => decode(prepared, base({ naming: [{ ...act, figureId: b }] })),
    /invalid_v40_visual_decision:naming_referent_correction_required/);
});

test('current decisions cannot borrow an earlier human quote as their present trigger or use an invented reference', () => {
  const earlier = human(1, 'こちらは一本。');
  const current = human(3, '今はもう一方の図形の話ね。');
  const prepared = prepare([earlier, ai(2, 'こちらは二本。'), current]);
  assert.throws(() => decode(prepared, base({ replies: [{ quoteId: quoteId(earlier), kind: 'answer' }] })), /invalid_v40_visual_decision/);
  assert.throws(() => decode(prepared, base({ gaps: [gap(earlier)] })), /invalid_v40_visual_decision/);
  assert.throws(() => decode(prepared, base({ references: [{ quoteId: 'q_999_0_2', role: 'target', figures: [a] }] })), /invalid_v40_visual_decision/);
  assert.doesNotThrow(() => decode(prepared, base({ references: [{ quoteId: quoteId(earlier), role: 'target', figures: [b] }] })));
});

const resolved = resolveWorkerV39({
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' },
  rotationMode: 'relative_0',
});
const { manifest, binding } = resolved;
const trial = {
  approval: { sha256: resolved.pin.profileSha256, progressMode: 'facts_and_judgment',
    planStateMode: 'compact_with_evidence', timeouts: manifest.transport },
  own: { ownAnchors: anchors, ownImage }, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
} as const;
function runtime(output: ReturnType<typeof base> | ((request: VisualDecisionRequest) => ReturnType<typeof base>), response: string, onGenerate = () => {}) {
  return createTrialTurns(trial, {
    async jev() { assert.fail('a visual turn must not invoke legacy JEV'); },
    async decideVisual(request) { return JSON.stringify(stagedDecision(request, typeof output === 'function' ? output(request) : output)); },
    async generate() { onGenerate(); return response; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
}

test('explicit issue target correction survives publication and a fresh runtime loaded from serialized state', async () => {
  const first = human(1, 'こちらは細い部分が一本だけに見える。');
  const firstResult = await runtime(base({ target: { figures: [a], center: a, comparisonFigures: [] },
    gaps: [gap(first)] }), 'こちらでは細い部分が二本に見える。').runTurn({ task: '呼び名を決めよう。', publicTurns: [first] }, 'bypass-enabled');
  assert.equal(firstResult.status, 'published');
  if (firstResult.status !== 'published') return;
  assert.equal(firstResult.state.memory.issues.length, 1);
  const issueId = firstResult.state.memory.issues[0].id;
  const savedFirst: TrialTurnState = JSON.parse(JSON.stringify(firstResult.state));
  const before = structuredClone(savedFirst);
  const correction = human(3, '今の一本と言ったのは別の図形のことだよ。');
  const correctedResult = await runtime(base({ target: { figures: [b], center: b, comparisonFigures: [] }, gaps: [gap(correction, {
    existingIssueId: issueId, figures: [b], correctReferent: true, evidence: [quoteId(first), quoteId(correction)],
  })] }), 'そちらの図形だね。細い部分を見直す。').runTurn({ task: '呼び名を決めよう。',
    publicTurns: [first, firstResult.published, correction], priorState: savedFirst }, 'bypass-enabled');
  assert.equal(correctedResult.status, 'published');
  if (correctedResult.status !== 'published') return;
  const corrected = correctedResult.state.memory.issues.find(issue => issue.id === issueId)!;
  assert.deepEqual(corrected.figures, [b]);
  assert.deepEqual(corrected.targetCorrections, [{ turn: 4, before: [a], after: [b], evidence: [quoteId(correction), quoteId(first)] }]);
  assert.ok(corrected.evidence.includes(quoteId(first)) && corrected.evidence.includes(quoteId(correction)));
  assert.deepEqual(savedFirst, before, 'publication must not mutate the previous checkpoint');

  const ordinary = human(5, 'その図形の先はとがっている？');
  const restarted = await runtime(base({ target: { figures: [b], center: b, comparisonFigures: [] },
    replies: [{ quoteId: quoteId(ordinary), kind: 'answer' }] }), '先端は三角にとがっているよ。').runTurn({ task: '呼び名を決めよう。',
    publicTurns: [first, firstResult.published, correction, correctedResult.published, ordinary],
    priorState: JSON.parse(JSON.stringify(correctedResult.state)) }, 'bypass-enabled');
  assert.equal(restarted.status, 'published');
  if (restarted.status !== 'published') return;
  assert.equal(restarted.selected.branch, 'ordinary');
  assert.equal(restarted.state.memory.issues.length, 1);
  const retained = restarted.state.memory.issues[0];
  assert.deepEqual(retained.figures, [b]);
  assert.deepEqual(retained.targetCorrections, corrected.targetCorrections);
  assert.deepEqual(retained.attempts, corrected.attempts, 'an unrelated question must not operate the old issue');
  assert.equal(retained.resolution, null);
});

function pendingCorrectionScene() {
  const name = '首下げた馬';
  const proposal = human(1, `この図形は「${name}」でどう？`);
  const question = human(3, '別の図形のほう。その呼び名でいい？');
  const source = { quoteId: quoteId(proposal), proposedBy: 'human' as const, figureId: a,
    span: { start: proposal.text.indexOf(name), end: proposal.text.indexOf(name) + name.length, name } };
  const prior = { ...createTrialMemory(), naming: { ...emptyNamingLedger(), humanSources: [source], unadoptedHumanProposalQuoteIds: [source.quoteId] } };
  const input = { task: '見え方をすり合わせて呼び名を決めよう。', prior,
    publicTurns: [proposal, ai(2, '今の図形のことかな。'), question] };
  const output = base({ target: { figures: [b], center: b, comparisonFigures: [a] },
    replies: [{ quoteId: quoteId(question), kind: 'answer' }],
    naming: [{ kind: 'correct', quoteId: quoteId(question), name: null, figureId: b,
      priorQuoteId: source.quoteId, handling: 'adopt', mode: 'full', correctReferent: true }] });
  const stale = { ...output, replies: [{ quoteId: source.quoteId, kind: 'answer' }] };
  return { input, output, stale, source, question, name };
}

test('a correct target correction with a stale reply quote receives one specific contract repair without remapping evidence', async () => {
  const { input, output, stale, source, question, name } = pendingCorrectionScene();
  assert.equal(VISUAL_DECISION_SHAPE.replies[0].quoteId, 'currentHuman quote ID');
  const prepared = prepare(input.publicTurns, { prior: input.prior });
  let hint: string | null = null;
  assert.throws(() => decode(prepared, stale), (error: unknown) => {
    hint = visualDecisionRepairHint(error);
    return error instanceof TypeError && error.message === 'invalid_v40_visual_decision:replies_quote_not_current_human';
  });
  assert.ok(hint);
  const sent: VisualDecisionRequest[] = [];
  const result = await runtime(request => {
    sent.push(request);
    return sent.length === 1 ? stale : output;
  }, `うん、「${name}」にしよう。\n##採用 ${source.quoteId} ${b} ${name}`).runTurn(input, 'bypass-enabled');
  assert.equal(sent.length, 2, 'a stale reply cannot be silently converted to the current question');
  assert.equal(sent[1].messages.length, sent[0].messages.length + 1);
  assert.ok(String(sent[1].messages.at(-1)!.content).includes(hint!));
  assert.equal(result.status, 'published');
  if (result.status !== 'published') return;
  assert.deepEqual(result.selected.plan.replies, [{ quoteId: quoteId(question), kind: 'answer' }]);
  assert.equal(currentNamingAgreement(result.state.memory.naming, a), undefined);
  assert.equal(currentNamingAgreement(result.state.memory.naming, b)?.proposal.name, name);
  assert.equal(result.state.memory.naming.humanSources?.[0].quoteId, source.quoteId);
  assert.equal(result.state.memory.naming.humanSources?.[0].figureId, b);
});

test('repeated stale reply quotes remain unassessed after the single retry and arbitrary errors never become repair hints', async () => {
  const { input, stale } = pendingCorrectionScene();
  let attempts = 0;
  const result = await runtime(() => { attempts++; return stale; }, '別の図形の方だね。').runTurn(input, 'bypass-enabled');
  assert.equal(attempts, 2);
  assert.equal(result.status, 'published');
  if (result.status !== 'published') return;
  assert.equal(result.selected.branch, 'unassessed');
  assert.equal(result.prepared.visualDecision?.trace.fallbackReason, 'invalid_response');
  assert.equal(currentNamingAgreement(result.state.memory.naming, a), undefined);
  assert.equal(currentNamingAgreement(result.state.memory.naming, b), undefined);
  assert.deepEqual(result.state.memory.naming.humanSources, input.prior.naming.humanSources);
  for (const error of [new Error('provider private diagnostic'), new TypeError('invalid_v40_visual_decision'),
    new SyntaxError('unexpected token with private response'), 'invalid_v40_visual_decision:replies_quote_not_current_human']) {
    assert.equal(visualDecisionRepairHint(error), null);
  }
});

function clippedProposalScene() {
  const name = '首下げた馬';
  const proposal = human(1, `この輪郭は「${name}」にしようか。`);
  const question = human(3, `同じ形の話だね。名前は「${name}」でいい？`);
  const end = proposal.text.indexOf(name) + name.length;
  const source = { quoteId: quoteId(proposal), proposedBy: 'human' as const, figureId: a,
    span: { start: end - 1, end, name: '馬' } };
  const prior = { ...createTrialMemory(), naming: { ...emptyNamingLedger(), humanSources: [source], unadoptedHumanProposalQuoteIds: [source.quoteId] } };
  const input = { task: '共通の呼び名を決めよう。', prior, publicTurns: [proposal, ai(2, '細い部分が見えるね。'), question] };
  const prepared = prepare(input.publicTurns, { prior });
  const part = Object.values(prepared.evidence.quotes).find(q => q !== undefined && q.turn === question.turn && q.start > 0 && q.text.includes(name));
  assert.ok(part, 'the reproduced act uses a current subquote, not only the whole-utterance guard');
  const act = { kind: 'propose', quoteId: part.id, name, figureId: b,
    priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false };
  const output = base({ target: { figures: [b], center: b, comparisonFigures: [a] },
    references: [{ quoteId: source.quoteId, role: 'target', figures: [b] }, { quoteId: part.id, role: 'target', figures: [b] }],
    replies: [{ quoteId: part.id, kind: 'answer' }], naming: [act] });
  return { input, prepared, source, part, name, act, output };
}

test('a new propose cannot duplicate a pending source that the model itself rebound to the current target', async () => {
  const { input, prepared, source, part, name, act, output } = clippedProposalScene();
  const before = structuredClone(input.prior);
  let hint: string | null = null;
  assert.throws(() => decode(prepared, output), (error: unknown) => {
    hint = visualDecisionRepairHint(error);
    return error instanceof TypeError && error.message === 'invalid_v40_visual_decision:referenced_pending_proposal_requires_reuse';
  });
  assert.ok(hint);
  assert.match(String(hint), /priorQuoteId/);
  const corrected = { ...output, naming: [{ ...act, kind: 'correct', priorQuoteId: source.quoteId, correctReferent: true }] };
  const sent: VisualDecisionRequest[] = [];
  const result = await runtime(request => {
    sent.push(request);
    return sent.length === 1 ? output : corrected;
  }, `うん、「${name}」にしよう。\n##採用 ${source.quoteId} ${b} ${name}`).runTurn(input, 'bypass-enabled');
  assert.equal(result.status, 'published');
  assert.equal(sent.length, 2);
  assert.ok(String(sent[1].messages.at(-1)!.content).includes(hint!));
  assert.deepEqual(input.prior, before);
  if (result.status !== 'published') return;
  const sources = result.state.memory.naming.humanSources!;
  assert.equal(sources.length, 1);
  assert.equal(sources[0].quoteId, source.quoteId);
  assert.equal(sources[0].figureId, b);
  assert.equal(sources[0].span?.name, name);
  assert.deepEqual(sources[0].corrections, [{ quoteId: part.id, figureId: a, span: source.span }]);
  assert.equal(currentNamingAgreement(result.state.memory.naming, b)?.proposal.quoteId, source.quoteId);
  assert.equal(currentNamingAgreement(result.state.memory.naming, b)?.proposal.name, name);
  assert.equal(currentNamingAgreement(result.state.memory.naming, a), undefined);
  assert.deepEqual(result.state.memory.naming.unadoptedHumanProposalQuoteIds, []);
});

test('the pending-source check does not infer continuity from matching words or a comparison-only reference', () => {
  const { prepared, source, part, act, output } = clippedProposalScene();
  for (const references of [
    [{ quoteId: source.quoteId, role: 'target', figures: [a] }, { quoteId: part.id, role: 'target', figures: [b] }],
    [{ quoteId: source.quoteId, role: 'comparison', figures: [b] }],
    [],
  ]) {
    const selected = decode(prepared, { ...output, references });
    assert.deepEqual(selected.trace.rejectedNaming, []);
    assert.equal(selected.selected.plan.naming[0]?.kind, 'adopt_human_proposal');
    assert.equal('quoteId' in selected.selected.plan.naming[0] && selected.selected.plan.naming[0].quoteId, act.quoteId);
  }
  // A different old proposal elsewhere in the same quoted utterance is not a clipped version of this name.
  const name = '首下げた馬';
  const proposal = human(1, `「${name}」に見えるけど、名前は「馬」でどう？`);
  const current = human(3, `別の案として「${name}」もどうかな？`);
  const at = proposal.text.lastIndexOf('馬');
  const old = { quoteId: quoteId(proposal), proposedBy: 'human' as const, figureId: b, span: { start: at, end: at + 1, name: '馬' } };
  const prior = { ...createTrialMemory(), naming: { ...emptyNamingLedger(), humanSources: [old], unadoptedHumanProposalQuoteIds: [old.quoteId] } };
  const selected = decode(prepare([proposal, ai(2, '候補にしておこう。'), current], { prior }), base({
    target: { figures: [b], center: b, comparisonFigures: [] },
    references: [{ quoteId: old.quoteId, role: 'target', figures: [b] }],
    naming: [{ ...act, quoteId: quoteId(current) }],
  }));
  assert.deepEqual(selected.trace.rejectedNaming, []);
  assert.equal('quoteId' in selected.selected.plan.naming[0] && selected.selected.plan.naming[0].quoteId, quoteId(current));
});

test('a contradictory movement destination is rejected with a fixed hint instead of prioritizing the source issue ID', async () => {
  const earlier = human(1, '細い部分は一本だと思う。');
  const current = human(3, 'まだ二本には見えていないよ。');
  const prior = createTrialMemory({ newIssues: [{ id: 'source_parts', figures: [a], point: earlier.text, evidence: [quoteId(earlier)] }],
    attempts: [{ issueId: 'source_parts', attempt: { id: 'previous_repair', kind: 'repair_now', turn: 2, evidence: [quoteId(earlier)] } }] });
  const input = { task: '共通の呼び名を決めよう。', prior, publicTurns: [earlier, ai(2, 'こちらは二本に見える。'), current] };
  const prepared = prepare(input.publicTurns, { prior });
  const movement = { kind: 'advance', figureId: b, issueId: 'source_parts', aspect: 'whole', choose: 'ai', quoteId: null };
  const output = base({ target: { figures: [a], center: a, comparisonFigures: [] },
    gaps: [gap(current, { existingIssueId: 'source_parts', action: 'carry', evidence: [quoteId(earlier)] })], movement });
  let hint: string | null = null;
  assert.throws(() => decode(prepared, output), (error: unknown) => {
    hint = visualDecisionRepairHint(error);
    return error instanceof TypeError && error.message === 'invalid_v40_visual_decision:movement_destination_not_exclusive';
  });
  assert.ok(hint);
  const corrected = { ...output, movement: { ...movement, issueId: null, aspect: null, choose: 'none' } };
  const sent: VisualDecisionRequest[] = [];
  const result = await runtime(request => {
    sent.push(request);
    return sent.length <= 2 ? output : corrected;
  }, 'そこはあとで見直して、次はもう一つの図形を見よう。').runTurn(input, 'bypass-enabled');
  assert.equal(result.status, 'published');
  assert.deepEqual(sent.map(r => r.stage), ['recognition', 'selection', 'selection']);
  assert.ok(String(sent[2].messages.at(-1)!.content).includes(hint!));
  if (result.status !== 'published') return;
  assert.deepEqual(result.selected.plan.root, { kind: 'advance', destination: { kind: 'ai_choice', figures: [b, c] } });
  assert.equal(result.selected.plan.issues[0].subject.id, 'source_parts');
  assert.equal(result.selected.plan.issues[0].action.kind, 'carry');
  assert.deepEqual(result.prepared.visualDecision?.summary.target.figures, [a]);
});

test('valid stay, unspecified human movement and each exclusive destination form remain available', () => {
  const earlier = human(1, '別の図形は向きが違うみたい。');
  const current = human(3, '次の作業を考えよう。');
  const prior = createTrialMemory({ newIssues: [{ id: 'old', figures: [b], point: earlier.text, evidence: [quoteId(earlier)] }] });
  const prepared = prepare([earlier, ai(2, 'その点は後で見直そう。'), current], { prior });
  assert.deepEqual(decode(prepared, base()).selected.plan.root, { kind: 'stay' });
  const none = { kind: 'human', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: quoteId(current) };
  const humanMove = decode(prepared, base({ movement: none }));
  assert.equal(humanMove.selected.plan.root.kind, 'human');
  assert.equal(humanMove.selected.plan.root.destination, null);
  for (const destination of [{ figureId: b }, { figureId: b, aspect: 'orientation' }, { issueId: 'old' }, { choose: 'ai' }, { choose: 'human' }]) {
    assert.doesNotThrow(() => decode(prepared, base({ movement: { ...none, ...destination } })));
  }
  for (const invalid of [{ figureId: b, choose: 'ai' }, { issueId: 'old', choose: 'human' }, { aspect: 'whole' }]) {
    assert.throws(() => decode(prepared, base({ movement: { ...none, ...invalid } })), /movement_destination_not_exclusive/);
  }
});

test('a human destination and unique current referent cannot silently keep the previous global center', async () => {
  const current = human(1, '船と同じくらい大きい別の図形を見よう。');
  const previousAttention = { mode: 'global' as const, figures: [a, b, c], center: null };
  const input = { task: '共通の呼び名を決めよう。', publicTurns: [current], previousAttention };
  const prepared = prepare([current], { previousAttention });
  const output = base({ target: { figures: [a, b, c], center: null, comparisonFigures: [a] },
    references: [{ quoteId: quoteId(current), role: 'target', figures: [b] },
      { quoteId: quoteId(current), role: 'comparison', figures: [a] }],
    movement: { kind: 'human', figureId: b, issueId: null, aspect: null, choose: 'none', quoteId: quoteId(current) },
  });
  let hint: string | null = null;
  assert.throws(() => decode(prepared, output), (error: unknown) => {
    hint = visualDecisionRepairHint(error);
    return error instanceof TypeError && error.message === 'invalid_v40_visual_decision:human_destination_target_conflict';
  });
  assert.ok(hint);
  assert.throws(() => decode(prepared, { ...output, target: { figures: [a, b], center: a, comparisonFigures: [a] } }), /human_destination_target_conflict/);
  const corrected = { ...output, target: { figures: [b], center: b, comparisonFigures: [a] } };
  const sent: VisualDecisionRequest[] = [];
  const result = await runtime(request => {
    sent.push(request);
    return sent.length === 1 ? output : corrected;
  }, 'その船くらい大きい方だね。こちらにも見えているよ。').runTurn(input, 'bypass-enabled');
  assert.equal(result.status, 'published');
  assert.equal(sent.length, 2, 'a conflicting center must be repaired by the model, not silently rewritten');
  assert.ok(String(sent[1].messages.at(-1)!.content).includes(hint!));
  if (result.status !== 'published') return;
  assert.deepEqual(result.prepared.visualDecision?.summary.target, { figures: [b], center: b, comparisonFigures: [a] });
  assert.equal(result.selected.plan.root.kind, 'human');
  assert.deepEqual(result.selected.plan.root.destination, { kind: 'figure', figureId: b });
  assert.deepEqual(previousAttention, { mode: 'global', figures: [a, b, c], center: null });
});

function pendingRenameCorrectionScene(currentText?: string) {
  const name = '首下げた馬', oldName = 'ナイト';
  const oldOffer = ai(1, `先端が二つある図形を「${oldName}」と呼ぶのはどう？`);
  const accepted = human(2, `その図形は${oldName}にしよう。`);
  const proposal = human(4, `ほかの図形を「${name}」と呼ぶのはどう？`);
  const current = human(6, currentText ??
    `前の「${name}」は、先端が二つある${oldName}と呼んだ図形を指していたよ。${oldName}からその呼び名に変えよう。`);
  const source = { quoteId: quoteId(proposal), proposedBy: 'human' as const, figureId: a,
    span: { start: proposal.text.indexOf(name), end: proposal.text.indexOf(name) + name.length, name } };
  const named = applyNamingChoices(emptyNamingLedger(), [{ kind: 'agree', figureId: b, mode: 'full',
    evidenceQuoteId: quoteId(accepted), proposal: { figureId: b, name: oldName,
      quoteId: quoteId(oldOffer), turn: oldOffer.turn, proposedBy: 'ai' } }], 3);
  const prior = { ...createTrialMemory(), naming: { ...named,
    humanSources: [source], unadoptedHumanProposalQuoteIds: [source.quoteId] } };
  const input = { task: '共通の呼び名を決めよう。', prior, publicTurns: [
    oldOffer, accepted, ai(3, `うん、${oldName}だね。`), proposal,
    ai(5, '細く伸びた部分のある形のことかな。'), current,
  ] };
  const act = { kind: 'correct', quoteId: quoteId(current), name: null, figureId: b,
    priorQuoteId: source.quoteId, handling: 'adopt', mode: 'full', correctReferent: true };
  const output = base({ target: { figures: [b], center: b, comparisonFigures: [a] },
    references: [{ quoteId: source.quoteId, role: 'target', figures: [b] },
      { quoteId: quoteId(current), role: 'target', figures: [b] }],
    observations: [{ figureId: b, shapeFacts: ['先端が二つある'], uncertain: [] }],
    replies: [{ quoteId: quoteId(current), kind: 'answer' }], naming: [act] });
  return { input, current, source, name, oldName, act, output };
}

test('a pending target correction and explicit rename receive one contract repair and publish together in both conditions', async () => {
  const { input, current, source, name, oldName, act, output } = pendingRenameCorrectionScene();
  const before = structuredClone(input.prior);
  const repaired = { ...output, naming: [{ ...act, kind: 'rename' }] };
  const requests: VisualDecisionRequest[][] = [];
  for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
    const sent: VisualDecisionRequest[] = [];
    requests.push(sent);
    const result = await runtime(request => {
      sent.push(request);
      return sent.length === 1 ? output : repaired;
    }, `うん、${oldName}と呼んでいた形を「${name}」に変えよう。
##撤回 ${quoteId(current)} ${b} ${oldName}
##採用 ${source.quoteId} ${b} ${name}`).runTurn(input, strategy);
    assert.equal(sent.length, 2);
    assert.match(String(sent[1].messages.at(-1)!.content), /rename.*correctReferent=true/);
    assert.match(String(sent[1].messages.at(-1)!.content), /元の.*quoteId.*priorQuoteId/);
    assert.match(String(sent[1].messages.at(-1)!.content), /keep/);
    assert.equal(result.status, 'published');
    if (result.status !== 'published') continue;
    assert.deepEqual(result.selected.plan.naming.map(choice => choice.kind), ['retract', 'adopt_human_proposal']);
    assert.deepEqual(result.prepared.visualDecision?.trace.rejectedNaming, []);
    assert.equal(currentNamingAgreement(result.state.memory.naming, b)?.proposal.name, name);
    assert.equal(currentNamingAgreement(result.state.memory.naming, b)?.proposal.quoteId, source.quoteId);
    assert.equal(currentNamingAgreement(result.state.memory.naming, a), undefined);
    assert.equal(result.state.memory.naming.withdrawals[0]?.agreement.proposal.name, oldName);
    assert.deepEqual(result.state.memory.naming.humanSources?.[0].corrections,
      [{ quoteId: quoteId(current), figureId: a, span: source.span }]);
    assert.deepEqual(result.state.memory.naming.unadoptedHumanProposalQuoteIds, []);
    assert.deepEqual(input.prior, before);
    assert.equal(result.state.memory.issues.length, 0, 'an operation mismatch must not invent a perceptual discrepancy');
    assert.doesNotMatch(result.published.text, /invalid_v40|rename_required|##|q_[0-9]/);
    assert.doesNotMatch(JSON.stringify(result.generationRequest.messages), /invalid_v40|rename_required/);
  }
  assert.deepEqual(requests[0], requests[1], 'the condition cannot affect either visual attempt');
});

test('contract repair can keep an unconfirmed rename and later reuse the corrected source without replacing its identity', async () => {
  const { input, current, source, name, oldName, act, output } = pendingRenameCorrectionScene(
    '前の「首下げた馬」は、先端が二つあるナイトと呼んだ図形を指していたよ。呼び名を変えるかはまだ考えたい。');
  const kept = { ...output, naming: [{ ...act, handling: 'keep' }] };
  let attempts = 0;
  const first = await runtime(() => ++attempts === 1 ? output : kept,
    'そちらの図形だったんだね。呼び名はナイトのままにしておこう。').runTurn(input, 'bypass-enabled');
  assert.equal(attempts, 2);
  assert.equal(first.status, 'published');
  if (first.status !== 'published') return;
  assert.equal(currentNamingAgreement(first.state.memory.naming, b)?.proposal.name, oldName);
  assert.equal(first.state.memory.naming.withdrawals.length, 0);
  assert.equal(first.state.memory.naming.humanSources?.[0].figureId, b);
  assert.deepEqual(first.state.memory.naming.unadoptedHumanProposalQuoteIds, [source.quoteId]);
  const saved: TrialTurnState = JSON.parse(JSON.stringify(first.state));
  const before = structuredClone(saved);
  const question = human(8, `呼び名はやっぱり「${name}」に変えていい？`);
  const confirmation = { ...act, kind: 'reconfirm', quoteId: quoteId(question), correctReferent: false };
  const next = base({ target: { figures: [b], center: b, comparisonFigures: [] },
    replies: [{ quoteId: quoteId(question), kind: 'answer' }], naming: [confirmation] });
  attempts = 0;
  const second = await runtime(() => ++attempts === 1 ? next : { ...next, naming: [{ ...confirmation, kind: 'rename' }] },
    `うん、その呼び名に変えよう。
##撤回 ${quoteId(question)} ${b} ${oldName}
##採用 ${source.quoteId} ${b} ${name}`).runTurn({ task: input.task,
      publicTurns: [...input.publicTurns, first.published, question], priorState: saved }, 'bypass-enabled');
  assert.equal(attempts, 2);
  assert.equal(second.status, 'published');
  if (second.status !== 'published') return;
  const ledger = second.state.memory.naming;
  assert.equal(currentNamingAgreement(ledger, b)?.proposal.name, name);
  assert.equal(currentNamingAgreement(ledger, b)?.proposal.quoteId, source.quoteId);
  assert.equal(ledger.humanSources?.length, 1);
  assert.deepEqual(ledger.humanSources?.[0].corrections, [{ quoteId: quoteId(current), figureId: a, span: source.span }]);
  assert.deepEqual(ledger.unadoptedHumanProposalQuoteIds, []);
  assert.deepEqual(saved, before);
});

test('unrepaired naming operation mismatches retain prior agreements and publish after exactly one retry', async () => {
  const { input, current, act, output, oldName } = pendingRenameCorrectionScene();
  const prepared = prepare(input.publicTurns, { prior: input.prior });
  const invalidActs = [
    { reason: 'rename_required', act },
    { reason: 'referent_correction_required', act: { ...act, kind: 'rename', correctReferent: false } },
    { reason: 'unknown_pending_proposal', act: { ...act, priorQuoteId: quoteId(current) } },
    { reason: 'ambiguous_ai_proposal', act: { ...act, kind: 'rename', priorQuoteId: quoteId(current) } },
  ];
  for (const { reason, act: invalidAct } of invalidActs) {
    const invalid = { ...output, naming: [invalidAct] };
    assert.throws(() => decode(prepared, invalid), (error: unknown) => {
      const hint = visualDecisionRepairHint(error);
      assert.match(String(hint), /keep/);
      assert.match(String(hint), /既存合意を維持/);
      return error instanceof TypeError && error.message === 'invalid_v40_visual_decision:naming_' + reason;
    });
    let attempts = 0;
    const result = await runtime(() => { attempts++; return invalid; },
      '呼び名の案は保留しておこう。').runTurn(input, 'bypass-enabled');
    assert.equal(attempts, 2, reason);
    assert.equal(result.status, 'published', reason);
    if (result.status !== 'published') continue;
    assert.equal(result.selected.branch, 'unassessed');
    assert.equal(result.prepared.visualDecision?.trace.fallbackReason, 'invalid_response');
    assert.equal(result.prepared.visualDecision?.summary.assessmentStatus, 'unavailable');
    assert.deepEqual(result.state.memory.naming, input.prior.naming);
    assert.equal(currentNamingAgreement(result.state.memory.naming, b)?.proposal.name, oldName);
    assert.equal(result.state.memory.issues.length, 0);
    const instructions = result.generationRequest.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
    assert.match(instructions, /今回は新規提案の指定なし/);
    assert.doesNotMatch(instructions, /対象共有の成立が確認されていないため不可|invalid_v40|rename_required/);
  }
});

test('an unregistered misunderstanding already settled by the current correction cannot become a new resolved issue', () => {
  const { input, current, source, act, output } = pendingRenameCorrectionScene();
  const prepared = prepare(input.publicTurns, { prior: input.prior });
  const corrected = { ...output, naming: [{ ...act, kind: 'rename' }] };
  const settled = gap(current, { figures: [b], aspect: 'naming', action: 'resolve',
    ownView: '元の命名案を別の図形に結び付けていた',
    partnerView: '以前ナイトと呼んだ図形への案だったと説明している',
    discrepancy: '以前の命名案の対象の取り違え', evidence: [source.quoteId, quoteId(current)],
    origin: 'human', originQuoteId: quoteId(current), actual: 'shared' });
  assert.throws(() => decode(prepared, { ...corrected, gaps: [settled] }), /invalid_v40_visual_decision/);

  const allowed = decode(prepared, corrected);
  assert.equal(allowed.recognition.status, 'ok');
  if (allowed.recognition.status !== 'ok') return;
  assert.deepEqual(allowed.recognition.newIssues, []);
  assert.deepEqual(allowed.selected.plan.issues, []);
  assert.deepEqual(allowed.selected.plan.naming.map(choice => choice.kind), ['retract', 'adopt_human_proposal']);
  const adoption = allowed.selected.plan.naming.find(choice => choice.kind === 'adopt_human_proposal');
  assert.ok(adoption?.kind === 'adopt_human_proposal');
  assert.equal(adoption.quoteId, source.quoteId);
  assert.equal(adoption.source?.figureId, b);
  assert.deepEqual(adoption.source?.corrections, [{ quoteId: quoteId(current), figureId: a, span: source.span }]);
});

test('a new discrepancy that still exists can request repair with its current public source alone', () => {
  const earlier = human(1, '細い部分は一本に見える。');
  const current = human(3, '見直しても、こちらは細い部分が一本しか見えないよ。');
  const prepared = prepare([earlier, ai(2, 'こちらは細い部分が二本あるよ。'), current]);
  const selected = decode(prepared, base({ target: { figures: [a], center: a, comparisonFigures: [] },
    gaps: [gap(current, { action: 'repair_now', evidence: [quoteId(current)] })] }));
  assert.equal(selected.recognition.status, 'ok');
  if (selected.recognition.status !== 'ok') return;
  assert.equal(selected.recognition.newIssues.length, 1);
  assert.equal(selected.recognition.newIssues[0].quoteId, quoteId(current));
  assert.equal(selected.selected.plan.issues[0].action.kind, 'repair_now');
  assert.deepEqual(selected.selected.plan.issues[0].subject.evidence, [quoteId(current)]);
});

test('resolving an offered existing issue requires two distinct public quote IDs rather than duplicate citations', () => {
  const earlier = human(1, '細い部分は一本に見える。');
  const current = human(3, '見直したら、こちらにも細い部分が二本あったよ。');
  const prior = createTrialMemory({ newIssues: [
    { id: 'parts', figures: [a], point: '細い部分の数が違う', evidence: [quoteId(earlier)] },
  ] });
  assert.equal(prior.issues[0].resolution, null);
  const prepared = prepare([earlier, ai(2, 'こちらは細い部分が二本あるよ。'), current], { prior });
  const resolution = gap(current, { existingIssueId: 'parts', action: 'resolve',
    partnerView: '見直して二本あると述べている', discrepancy: '以前の細い部分の数の食い違い',
    evidence: [quoteId(earlier), quoteId(current)], actual: 'shared' });
  const selected = decode(prepared, base({ gaps: [resolution] }));
  assert.equal(selected.recognition.status, 'ok');
  if (selected.recognition.status !== 'ok') return;
  assert.deepEqual(selected.recognition.newIssues, []);
  assert.equal(selected.recognition.resolutions.length, 1);
  assert.equal(selected.selected.plan.issues[0].action.kind, 'resolve');
  assert.equal(new Set(selected.selected.plan.issues[0].subject.evidence).size, 2);
  assert.throws(() => decode(prepared, base({ gaps: [{ ...resolution,
    evidence: [quoteId(current), quoteId(current)] }] })), /invalid_v40_visual_decision/);
});
test('partial rename declarations preserve the old agreement without repeating generation', async () => {
  const { input, current, act, output, oldName, name, source } = pendingRenameCorrectionScene();
  for (const line of ['', `##撤回 ${quoteId(current)} ${b} ${oldName}`, `##採用 ${source.quoteId} ${b} ${name}`,
    `##撤回 ${quoteId(current)} ${b} ${oldName}\n##採用 ${source.quoteId} ${a} ${name}`]) {
    let calls = 0;
    const result = await runtime({ ...output, naming: [{ ...act, kind: 'rename' }] },
      '次は鳥みたいな形が見えるよ。\n' + line, () => { calls++; }).runTurn(input, 'repair-first');
    assert.equal(calls, 1);
    assert.equal(result.status, 'published');
    if (result.status !== 'published') continue;
    assert.equal(result.published.text.trim(), '次は鳥みたいな形が見えるよ。');
    assert.equal(currentNamingAgreement(result.state.memory.naming, b)?.proposal.name, oldName);
    assert.deepEqual(result.state.memory.naming.withdrawals, input.prior.naming.withdrawals);
  }
});

test('coverage requires a published upper agreement and an individual decision', async () => {
  const first = human(1, '足は一本かな。'), offer = human(3, '名前は「鳥」でどう？');
  const prior = createTrialMemory({ newIssues: ['legs', 'wings'].map(id =>
    ({ id, figures: [a], point: id, evidence: [quoteId(first)] })) });
  const input = { task: '共同命名', prior, publicTurns: [first, ai(2, '二本に見えるな。'), offer] };
  const output = base({ naming: [{ kind: 'propose', name: '鳥', figureId: a, quoteId: quoteId(offer),
    priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false }],
    parentCoverage: [{ issueId: 'legs', decision: 'covered' }] });
  for (const accepted of [true, false]) {
    const response = accepted ? `鳥にしよう。\n##採用 ${quoteId(offer)} ${a} 鳥` : '翼も見えるね。';
    const result = await runtime(output, response).runTurn(input, 'bypass-enabled');
    assert.equal(result.status, 'published');
    if (result.status !== 'published') continue;
    const { memory } = JSON.parse(JSON.stringify(result.state)) as TrialTurnState;
    assert.deepEqual(memory.issues.map(i => issueStatus(i, memory.naming)), [accepted ? 'covered' : 'open', 'open']);
    assert.equal(memory.issues[0].resolution, null);
    assert.equal(issueStatus(memory.issues[0], emptyNamingLedger()), 'open');
  }
});
test('v40 sends common instructions before projection and keeps the P3 examples and optional P5 naming', async () => {
  const current = human(1, 'この白鳥は首が長いよ。');
  const input = { task: '共同命名', publicTurns: [current] };
  const common = ['全体の見立てがある程度共有できたときや、見立てが相手に伝わらなかったときには、必要に応じて部分の形や大きさ、数、どのあたりにどのような形があるかを伝え合ってください。',
    '境界線の有無は、それ自体が話題でない限り説明する必要はありません。'];
  const sent: VisualDecisionRequest[] = [];
  for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
    for (const action of ['hold', 'practical']) {
      const result = await runtime(request => {
        sent.push(request);
        return base({ gaps: [gap(current, { action })] });
      }, '白鳥に見えるんだね。').runTurn(input, strategy);
      assert.equal(result.status, 'published');
      if (result.status !== 'published') continue;
      const prompt = JSON.stringify(result.generationRequest.messages);
      for (const sentence of common) assert.ok(prompt.includes(sentence));
      // Round 6 (K5) changed the v41 naming message only: v40 keeps both sentences, byte for byte.
      assert.ok(prompt.includes('見送る場合は理由の説明は不要です。私用行「##見送り 引用ID」を付けても構いません。その引用の採用・合意・撤回を同時に申告しないでください。'));
      if (action === 'practical') {
        assert.match(prompt, /この手番で名前を決める必要はありません/);
        assert.deepEqual(result.generationRequest.requiredNameFigures, []);
      } else if (strategy === 'repair-first') {
        assert.match(prompt, /今の疑問や食い違いを解消/);
        assert.doesNotMatch(prompt, /白鳥かぁ どうだろうな/);
      } else {
        for (const example of ['白鳥かぁ どうだろうな', 'あーなんとなく方向性は分かるんだけど', 'くちばしか なるほど？',
          '鳥かぁ うーん', 'それっぽいの探してみるわ']) assert.ok(prompt.includes(example));
      }
    }
  }
  assert.equal(sent.length, 8);
  for (const stage of ['recognition', 'selection'] as const) {
    const requests = sent.filter(r => r.stage === stage);
    assert.equal(requests.length, 4);
    for (const request of requests) assert.deepEqual(request, requests[0]);
    const judgment = String(requests[0].messages[0].content);
    for (const sentence of common) assert.ok(judgment.includes(sentence));
    if (stage === 'selection') assert.match(judgment, /未解決で、一度離れ、今の対象共有や命名に必要/);
    assert.match(judgment, /通常の新図形は発話生成側のTerraが選ぶ/);
  }
});

test('human-led hold and carry do not add AI attempts in either condition', async () => {
  const current = human(1, 'そこは置いて次を見よう。');
  for (const action of ['hold', 'carry']) for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
    const output = base({ gaps: [gap(current, { action, origin: 'human', originQuoteId: quoteId(current) })],
      ...(action === 'carry' && { movement: { kind: 'human', figureId: b, issueId: null, choose: 'none',
        aspect: null, quoteId: quoteId(current) } }) });
    const result = await runtime(output, 'うん。').runTurn({ task: '共同命名', publicTurns: [current] }, strategy);
    assert.equal(result.status, 'published');
    if (result.status !== 'published') continue;
    assert.deepEqual(result.state.memory.issues[0].attempts, []);
    assert.equal(result.selected.plan.issues[0].action.kind, action);
  }
});
test('an offer predating the current agreement cannot leave only its withdrawal in the ledger', async () => {
  const { input, current, act, output, oldName, name, source } = pendingRenameCorrectionScene();
  const naming = input.prior.naming;
  const prior = { ...input.prior, naming: { ...naming, agreements: naming.agreements.map(x => ({ ...x, turn: 5 })) } };
  const result = await runtime({ ...output, naming: [{ ...act, kind: 'rename' }] },
    `そうだね。\n##撤回 ${quoteId(current)} ${b} ${oldName}\n##採用 ${source.quoteId} ${b} ${name}`)
    .runTurn({ ...input, prior }, 'repair-first');
  assert.equal(result.status, 'published');
  if (result.status !== 'published') return;
  assert.deepEqual(result.selected.plan.naming.map(n => n.kind), ['retract', 'adopt_human_proposal']);
  assert.equal(currentNamingAgreement(result.state.memory.naming, b)?.proposal.name, oldName);
  assert.deepEqual(result.generation.recordedNaming, []);
});

test('an existing agreement can cover one issue while another remains available for a needed revisit', async () => {
  const { input } = pendingRenameCorrectionScene('翼の長さをもう一度確認しよう。');
  const prior = { ...createTrialMemory({ newIssues: ['legs', 'wings'].map(id => ({
    id, figures: [b], point: id, evidence: [quoteId(input.publicTurns[1])] })) }), naming: input.prior.naming };
  const result = await runtime(base({ parentCoverage: [{ issueId: 'legs', decision: 'covered' },
    { issueId: 'wings', decision: 'keep_open' }] }), '翼は短めに見える。').runTurn({ ...input, prior }, 'repair-first');
  assert.equal(result.status, 'published');
  if (result.status !== 'published') return;
  const memory = result.state.memory;
  assert.deepEqual(memory.issues.map(i => issueStatus(i, memory.naming)), ['covered', 'open']);
  const next = prepare([...input.publicTurns, result.published, human(8, '前の翼は？')], { prior: memory });
  for (const issueId of ['legs', 'wings']) {
    const decision = decode(next, base({ movement: { kind: 'revisit', issueId, figureId: null, aspect: null,
      choose: 'none', quoteId: null } }));
    assert.equal(decision.selected.plan.root.kind, issueId === 'legs' ? 'stay' : 'revisit');
  }
});
