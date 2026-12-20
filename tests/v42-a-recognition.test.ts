import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { applyTrialUpdates, createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { prepareVisualDecision } from '../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import type { QuoteId } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import * as prompts from '../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { historicalRequest, stagedDecision, stageRows, evaluation, withoutV42CCandidates } from './support/v42-staged-decision.ts';

type Row = Record<string, any>;
const [a] = slots;
const own = { ownAnchors: anchors, ownImage };
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// B/C now also receive the saved point of an existing issue in recognized.gaps (A sends point=null for it).
// Removing exactly that field must give back the earlier bytes, so nothing else in B/C changed.
const gapPoint = /,"point":"(?:[^"\\]|\\.)*"(?=,"quoteId")/gu;
function withoutGapPoint(request: VisualDecisionRequest, point: string): VisualDecisionRequest {
  const body = request.messages.map(m => typeof m.content === 'string' ? m.content : '').join('');
  assert.ok(body.includes(`"existingIssueId":"beak","point":${JSON.stringify(point)},"quoteId"`));
  return { ...request, messages: request.messages.map(m =>
    typeof m.content === 'string' ? { ...m, content: m.content.replace(gapPoint, '') } : m) };
}
const texts = ['鳥に見えるけど、どう？', '鳥かあ、どうだろう。', 'あと、下の角が細くて、まだ続きがあるよ。'];
const publicTurns = texts.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text }));
const q1 = `q_1_0_${texts[0].length}` as const, q3 = `q_3_0_${texts[2].length}` as const;
// One undetermined issue with a saved B evaluation and a later AI hold.
const prior = applyTrialUpdates(applyTrialUpdates(createTrialMemory({ newIssues: [{ id: 'beak', figures: [a], point: '鳥の見立て',
  evidence: [q1], gap: { origin: 'suspected', gapLabel: 'undetermined', quoteId: q1, aspect: 'whole' } }] }),
{ evaluations: [{ id: 'beak', turn: 1, ...evaluation }] }),
{ attempts: [{ issueId: 'beak', attempt: { id: 'beak@2', turn: 2, kind: 'hold', origin: { kind: 'ai' }, evidence: [q1] } }] });
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const fixture = { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [], replies: [],
  naming: [], proposeNamesFor: [], parentCoverage: [], movement: stay, close: 'continue',
  gaps: [{ existingIssueId: 'beak', point: null, quoteId: q3, figures: [a], correctReferent: false, aspect: 'whole', gap: 'undetermined',
    ownView: '角が二つ', partnerView: '鳥に見える', discrepancy: '見立てをまだ判断できない', evidence: [q3],
    action: 'hold', origin: 'ai', originQuoteId: null, actual: 'unknown', continueHere: 'yes', benefitElsewhere: 'no' }] };
const input = { task: '共同命名', publicTurns, own, observationMemo, prior, previousAttention: null };
const recognitionKeys = ['id', 'point', 'figures', 'gap', 'status', 'evidence', 'resolution'];
const downstreamKeys = ['id', 'point', 'figures', 'gap', 'status', 'evidence', 'lastAiAttempt', 'evaluations', 'attempts', 'resolution'];
const history = (issue: Row) => JSON.parse(JSON.stringify({ lastAiAttempt: issue.lastAiAttempt, evaluations: issue.evaluations, attempts: issue.attempts }));
const expectedHistory = JSON.parse(JSON.stringify({ lastAiAttempt: { kind: 'hold', turn: 2 },
  evaluations: prior.issues[0].evaluations, attempts: prior.issues[0].attempts }));
function stages() {
  const A = prepareVisualDecision({ ...input, participantV42: true });
  const B = A.decode(JSON.stringify(stagedDecision(A.request, fixture))).evaluation!;
  const C = B.decode(JSON.stringify(stagedDecision(B.request, fixture))).request!;
  return { A: A.request, B: B.request, C };
}
const text = (request: VisualDecisionRequest) => JSON.stringify(request.messages);

test('A sends the current recognition material without strategy history or past B evaluations', () => {
  const before = JSON.stringify(prior);
  const { A } = stages();
  assert.equal(A.stage, 'recognition');
  assert.equal(sent(A).version, 'terra_v41_recognition_v1');
  assert.equal(A.messages[0].content, prompts.V42_RECOGNITION_INSTRUCTIONS);
  assert.equal(A.messages.filter(m => Array.isArray(m.content)).length, 1);
  assert.match(text(A), /data:image\/png;base64,U1lOVEhFVElDX09XTl9JTUFHRQ==/u);
  const [issue] = stageRows<Row>(A.messages, 'issues');
  assert.deepEqual(Object.keys(issue), recognitionKeys);
  assert.deepEqual({ id: issue.id, point: issue.point, figures: issue.figures, status: issue.status, evidence: issue.evidence,
    resolution: issue.resolution }, { id: 'beak', point: '鳥の見立て', figures: [a], status: 'open', evidence: [q1], resolution: null });
  assert.equal(issue.gap.gapLabel, 'undetermined');
  assert.doesNotMatch(text(A), /lastAiAttempt|\\"evaluations\\"|\\"attempts\\"|beak@2|partnerContinuation|namingImpact/u);
  // Everything else A needs is still offered.
  const body = text(A);
  for (const key of ['ownFigures', 'previousAttention', 'previousDestination', 'currentHuman', 'latestAi', 'publicTurns', 'naming',
    'unadoptedHumanProposalQuoteIds', 'evidence', 'quotes']) assert.ok(body.includes(`\\"${key}\\"`), key);
  for (const id of [q1, q3, ...slots]) assert.ok(body.includes(id), id);
  // Durable memory is untouched.
  assert.equal(JSON.stringify(prior), before);
});

test('B and C keep the full history in the original field order; only the B six-item change alters their bytes', () => {
  const { A, B, C } = stages();
  for (const request of [B, C]) {
    const [issue] = stageRows<Row>(request.messages, 'issues');
    assert.deepEqual(Object.keys(issue), downstreamKeys, request.stage);
    assert.deepEqual(history(issue), expectedHistory, request.stage);
  }
  assert.deepEqual(stageRows<string>(B.messages, 'evaluate'), ['beak']);
  assert.deepEqual(stageRows<string>(C.messages, 'decide'), ['beak']);
  // ffed53b9/1218996a gave B 4da82afe… and C b441e5ca… with this fixture. The B change (six items, priorRecognitions)
  // alters both; tests/v42-b-evaluation.test.ts proves the old digests return when only those parts are put back.
  // A point (072e29a1) adds only the saved point to recognized.gaps of B and C; removing it gives back the 8c9c1508 bytes.
  assert.equal(sha(historicalRequest(withoutGapPoint(B, '鳥の見立て'))), '908d2ae616ded372238bc617e8ed573ec4aeae8941737770cd87534bed701161');
  // The C commit adds candidates/gather/initiative to C; removing exactly those restores the 71c6f32b C bytes.
  assert.equal(sha(historicalRequest(withoutGapPoint(C, '鳥の見立て'))), '993b10f2a67fff90ee6865ca7ef6f5619cd9668559b663ee8295ff1132f7b87a');
  assert.equal(sha(historicalRequest(withoutC(withoutGapPoint(C, '鳥の見立て')))), '2a2873981e40c916a6d92e45fe101f579d7c3368c9afa7dab6f09bd8801b5cae');
  assert.equal(sha(historicalRequest(B)), '7e0199897df113cec76f11a54752759fc7733505126cf8727adad986f27dcc0b');
  assert.equal(sha(historicalRequest(C)), '9b88c855e959eae84157da0e32ef965dbbe3229beda9d957cd0a23b51f46d879');
  assert.notEqual(sha(historicalRequest(A)), 'b974bf0471acac39d78ae32099528421f480cfe0ba74456327d41573587957c4');
  // The point contract (072e29a1) changes only A's instructions (messages[0]); the rest still matches dea46729 and 8c9c1508.
  assert.equal(A.messages[0]!.content, prompts.V42_RECOGNITION_INSTRUCTIONS);
  assert.equal(sha(historicalRequest({ ...A, messages: A.messages.slice(1) })), '8da26bdd89a5140aec8a33b29e65c59dfe8933b71d0c3c7288ef51edaa85b5cc');
  // The C commit adds A's initiative and figure-pass lines and shape fields, and the A contract change (#31653) the work line
  // and field; removing exactly those restores the 072e29a1 A bytes (113482f2…). 8c9c1508 sent 3c2c3a52… and
  // 71c6f32b/dea46729 sent f4f8ad76….
  assert.equal(sha(historicalRequest(withoutInitiative(A))), '113482f2a0168bc8d298aeaa96ba984337edd80abd0a62527243fc0646feebf7');
  assert.equal(sha(historicalRequest(A)), 'f91c1167d05e483d531d7e10ae9ada557519e37de069005e59d0affdbe0d0809');
});

const withoutC = (request: VisualDecisionRequest, previous?: readonly string[]) => withoutV42CCandidates(request,
  prompts.V42_SELECTION_CANDIDATE_LINES, JSON.stringify(prompts.V42_SELECTION_SHAPE), previous);

/**
 * The A request as 71c6f32b built it: without the initiative, figure-pass (#31613) and work (#31653) instruction lines and
 * shape fields.
 */
function withoutInitiative(request: Pick<VisualDecisionRequest, 'messages'>) {
  const [system, ...rest] = request.messages;
  let content = system.content as string;
  for (const [key, line] of [['initiative', prompts.V42_INITIATIVE_RECOGNITION], ['figurePass', prompts.V42_FIGURE_PASS_RECOGNITION],
    ['work', prompts.V42_WORK_RECOGNITION]] as const) {
    const added = '\n' + line, field = `"${key}":` + JSON.stringify(prompts.V42_RECOGNITION_SHAPE[key]) + ',';
    assert.equal(content.split(added).length, 2);
    assert.equal(content.split(field).length, 2);
    content = content.replace(added, '').replace(field, '');
  }
  return { ...request, messages: [{ ...system, content }, ...rest] };
}

test('A recognizes the current initiative with public evidence; only unknown may omit it', () => {
  const A = prepareVisualDecision({ ...input, participantV42: true });
  const answer = (initiative: unknown) => JSON.stringify({ ...stagedDecision(A.request, fixture), initiative });
  const decoded = A.decode(answer({ lead: 'human', quoteIds: [q3, q3] }));
  assert.deepEqual(decoded.decision.trace.initiative, { lead: 'human', quoteIds: [q3] });
  assert.deepEqual(A.decode(answer({ lead: 'unknown', quoteIds: [] })).decision.trace.initiative, { lead: 'unknown', quoteIds: [] });
  for (const bad of [undefined, { lead: 'ai', quoteIds: [] }, { lead: 'speaker', quoteIds: [q3] }, { lead: 'joint', quoteIds: ['q_9_0_1'] }]) {
    assert.throws(() => A.decode(answer(bad)), TypeError);
  }
  const error = (() => { try { A.decode(answer({ lead: 'ai', quoteIds: [] })); } catch (e) { return e; } })();
  assert.equal((error as Error).message, 'invalid_v42_recognition:initiative_evidence_required');
  // The initiative is A's recognition only: B gets no initiative, and it is not a movement or a turn-taking field.
  assert.doesNotMatch(JSON.stringify(decoded.evaluation!.request.messages.slice(1)), /initiative/u);
  assert.equal(decoded.decision.selected.plan.root.kind, 'stay');
});

test('A recognizes the figure actually under work apart from the referred target (#31653)', () => {
  const A = prepareVisualDecision({ ...input, participantV42: true });
  const answer = (work: unknown) => JSON.stringify({ ...stagedDecision(A.request, fixture), ...(work !== undefined && { work }) });
  assert.match(A.request.messages[0].content as string, /移行の提案を断ったり先送りしたりしただけ/u);
  assert.deepEqual(A.decode(answer({ figureId: a, quoteId: q3 })).decision.trace.work, { figureId: a, quoteId: q3 });
  // No work (a proposal, a comparison, an acknowledgment) and a response without the field record none.
  for (const none of [{ figureId: null, quoteId: null }, null, undefined]) {
    assert.equal(A.decode(answer(none)).decision.trace.work, undefined, JSON.stringify(none));
  }
  // The evidence is this turn's quote of a real figure; a quote without a figure is invalid.
  for (const bad of [{ figureId: a, quoteId: q1 }, { figureId: 'f_none', quoteId: q3 }, { figureId: null, quoteId: q3 }, { figureId: a, quoteId: null }]) {
    assert.throws(() => A.decode(answer(bad)), TypeError, JSON.stringify(bad));
  }
});

test('v40 keeps the combined decision and prior hold rule from main (5bda3399)', () => {
  const v40 = prepareVisualDecision(input);
  const [issue] = stageRows<Row>(v40.request.messages, 'issues');
  assert.ok('attempts' in issue && 'aiHoldUsed' in issue);
  const decision = v40.decode(JSON.stringify({ ...fixture,
    gaps: [{ ...fixture.gaps[0], gap: 'suspected', continueHere: 'unknown' }] }));
  assert.equal(sha(v40.request), 'cb8da50f14fdfdfef8027b0f1ea1159653523d87c81ac4839efb971e89ef5f05');
  assert.equal(sha(decision), '519bfc214f3dcf78fea0399e09073581e48e7d9c3ea37a9a6299b22d563e9d90');
  assert.equal(decision.selected.plan.issues[0].action.kind, 'repair_now');
  assert.equal(Object.hasOwn(decision.trace, 'selection'), false);
});

/** Rebuild the material from the JSON messages, inverting splitTerraFixedMaterial's path/startIndex/startOffset parts. */
function sent(request: VisualDecisionRequest): Row {
  const parts = request.messages.filter(m => typeof m.content === 'string' && m.content.startsWith('{')).map(m => JSON.parse(m.content as string));
  if (parts.length === 1 && !parts[0].path) return parts[0];
  const state: Row = {};
  for (const { path, material, startIndex, startOffset, entries } of parts) {
    let node: Row = state;
    path.slice(0, entries ? undefined : -1).forEach((key: string | number, i: number) => {
      node[key] ??= typeof path[i + 1] === 'number' ? [] : {};
      node = node[key];
    });
    if (entries) { for (const [k, v] of Object.entries(entries)) { assert.equal(Object.hasOwn(node, k), false); node[k] = v; } continue; }
    const key = path.at(-1);
    if (startIndex !== undefined) { assert.equal((node[key] ?? []).length, startIndex); node[key] = [...node[key] ?? [], ...material]; }
    else if (startOffset !== undefined) { assert.equal((node[key] ?? '').length, startOffset); node[key] = (node[key] ?? '') + material; }
    else node[key] = material;
  }
  return state;
}
/** Every public turn is present in order, with its speaker and its complete original text under its quote ID. */
function assertFullDialogue(material: Row, turns: readonly { turn: number; speaker: string; text: string }[]) {
  assert.deepEqual(material.publicTurns, turns.map(({ turn, speaker, text }) => ({ turn, speaker, quoteId: `q_${turn}_0_${text.length}` })));
  for (const { turn, speaker, text } of turns) {
    const row = material.evidence.quotes[`q_${turn}_0_${text.length}`];
    assert.deepEqual({ turn: row.turn, speaker: row.speaker, text: row.text }, { turn, speaker, text });
  }
  for (const [id, row] of Object.entries<Row>(material.evidence.quotes)) {
    const [turn, start, end] = id.slice(2).split('_').map(Number);
    assert.equal(row.text, turns.find(t => t.turn === turn)!.text.slice(start, end), id);
  }
}

test('a dialogue over 36,000 characters reaches A in full, without history and without a text budget', () => {
  const { memory, response, publicTurns: turns } = historyScene(400);
  const prepared = prepareVisualDecision({ ...input, participantV42: true, prior: memory, publicTurns: turns,
    previousAttention: { mode: 'single', figures: [a], center: a } });
  const A = prepared.request;
  const material = sent(A);
  assert.ok(turns.reduce((n, t) => n + t.text.length, 0) > 36_000 && JSON.stringify(material).length > 36_000);
  assert.ok(A.messages.length > 3, 'split into several messages');
  assert.equal(A.inputBudget, null);
  assert.equal(A.inputFailure, undefined);
  assertFullDialogue(material, turns);
  assert.deepEqual(material.issues.map((i: Row) => i.id), ['beak', 'tail', 'wing']);
  for (const issue of material.issues) assert.deepEqual(Object.keys(issue), recognitionKeys);
  assert.doesNotMatch(text(A), /lastAiAttempt|\\"evaluations\\"|\\"attempts\\"|publiclyDisclosedTurn|beak@|inputBudget|anchoredExcerpt|…\[省略\]…/u);
  // B and C get the same public dialogue in full plus each issue's history.
  const B = prepared.decode(JSON.stringify(stagedDecision(A, response))).evaluation!;
  const C = B.decode(JSON.stringify(stagedDecision(B.request, response))).request!;
  for (const request of [B.request, C]) {
    assert.equal(request.inputBudget, null);
    assert.equal(request.inputFailure, undefined);
    const downstream = sent(request);
    assertFullDialogue(downstream, turns);
    assert.deepEqual(downstream.issues.map((i: Row) => i.id), ['beak', 'tail', 'wing']);
    for (const issue of downstream.issues) {
      const full = memory.issues.find(i => i.id === issue.id)!;
      assert.deepEqual(Object.keys(issue), downstreamKeys);
      assert.deepEqual(history(issue).attempts, JSON.parse(JSON.stringify(full.attempts)));
      assert.deepEqual(history(issue).evaluations, JSON.parse(JSON.stringify(full.evaluations)));
      // v42 shows an undetermined gap with origin 'undetermined' (unchanged); B/C keep the disclosure turn.
      assert.deepEqual(issue.gap, JSON.parse(JSON.stringify({ ...full.gap,
        ...(full.gap?.gapLabel === 'undetermined' && { origin: 'undetermined' }) })));
    }
    assert.doesNotMatch(text(request), /inputBudget|anchoredExcerpt|…\[省略\]…/u);
  }
});

test('requests within the old budget match 3839ea57 except for the B six-item change', () => {
  const { memory, response, publicTurns: turns } = historyScene();
  const prepared = prepareVisualDecision({ ...input, participantV42: true, prior: memory, publicTurns: turns,
    previousAttention: { mode: 'single', figures: [a], center: a } });
  const B = prepared.decode(JSON.stringify(stagedDecision(prepared.request, response))).evaluation!;
  const C = B.decode(JSON.stringify(stagedDecision(B.request, response))).request!;
  // 3839ea57 (and ffed53b9) gave B d80ee7bf… and C f444db63… for this scene, where it fit the 36,000-character budget.
  // Only the B change (six items, priorRecognitions; exp/v41-b-evaluation-r2) alters them, as the substitution test in
  // tests/v42-b-evaluation.test.ts shows for the same request builder. A point (072e29a1) adds only the saved point to
  // recognized.gaps; removing it gives back the 8c9c1508 bytes.
  const point = memory.issues[0]!.point;
  assert.equal(sha(historicalRequest(withoutGapPoint(B.request, point))), '82c5120cff89fb74a2f0c6452ba479bbc8e079b716fed7c8cceccd65ec858259');
  assert.equal(sha(historicalRequest(withoutGapPoint(C, point))), '8984c05338637fa159f65f01b4f23bdf435770a2aa29cff2324720026de3690f');
  // tail and wing have no saved recognition, so they are no longer P2 targets; 71c6f32b listed them as open and untouched.
  assert.deepEqual(stageRows<string>(C.messages, 'revisitCandidates'), []);
  assert.equal(sha(historicalRequest(withoutC(withoutGapPoint(C, point), ['tail', 'wing']))), '3299e47c2f650c1dabfbfb092192369379e688ed43c889726b6b8b70a583ea5a');
  assert.equal(sha(historicalRequest(B.request)), 'd6cba486023bb537ba6233ce0641f258fc62acdb37b543ac99c36f5805bbd849');
  assert.equal(sha(historicalRequest(C)), '2060eae2bde2a5b9e0625acfa025dc0179bc79773fd0a40a438f997c5e3c0e15');
});

test('F4: a quote A used from turn 3 of 91 resolves to its public text in A, B and C', () => {
  // The audit's in-memory reproduction of 3839ea57: 90 turns of 233 characters, then turn 91.
  const turns = Array.from({ length: 90 }, (_, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const,
    text: ('右の角と羽の形について' + i + '。').padEnd(233, 'あ') }));
  turns.push({ turn: 91, speaker: 'human', text: '前に話した鳥の形のことだけど、やっぱり右の角が違うと思う。' });
  const id = 'issue_1_local_4';
  const memory = applyTrialUpdates(applyTrialUpdates(createTrialMemory({ newIssues: [{ id, figures: [a], point: '鳥の見立て',
    evidence: ['q_1_0_233'], gap: { origin: 'suspected', quoteId: 'q_1_0_233', aspect: 'whole', gapLabel: 'undetermined', publiclyDisclosedTurn: 2 } }] }),
  { evaluations: [{ id, turn: 1, ...evaluation }] }),
  { attempts: [{ issueId: id, attempt: { id: 'attempt_2_1', turn: 2, kind: 'hold', origin: { kind: 'ai' }, evidence: ['q_1_0_233'] } }] });
  const prepared = prepareVisualDecision({ ...input, participantV42: true, prior: memory, publicTurns: turns,
    previousAttention: { mode: 'single', figures: [a], center: a } });
  const A = prepared.request;
  const gaps = [{ ...fixture.gaps[0], existingIssueId: id, quoteId: 'q_91_0_29', evidence: ['q_91_0_29', 'q_3_0_233'] }];
  const B = prepared.decode(JSON.stringify(stagedDecision(A, { ...fixture, gaps }))).evaluation!;
  const C = B.decode(JSON.stringify(stagedDecision(B.request, { ...fixture, gaps }))).request!;
  for (const request of [A, B.request, C]) {
    const material = sent(request);
    assertFullDialogue(material, turns);
    assert.equal(material.evidence.quotes.q_3_0_233.text, turns[2].text, request.stage);
    assert.equal(request.inputBudget, null);
    // 3839ea57 cut B/C to 36,000 characters here and lost this quote's row.
    if (request !== A) {
      assert.ok(JSON.stringify(material).length > 36_000, request.stage);
      assert.deepEqual(material.recognized.gaps[0].evidence, ['q_91_0_29', 'q_3_0_233']);
    }
  }
});

test('v42 has no text budget; material the transport cannot carry or an unresolvable quote fails with a recorded reason', () => {
  assert.throws(() => prepareVisualDecision({ ...input, participantV42: true, maxChars: 36_000 }), /invalid_v42_text_budget/u);
  // Over 256 messages of 20,000 characters: nothing is dropped, the request records why it cannot be sent.
  const huge = [{ turn: 1, speaker: 'human' as const, text: ('長い説明'.repeat(1_250) + '。').repeat(1_100) }];
  const capacity = prepareVisualDecision({ ...input, participantV42: true, publicTurns: huge, prior: createTrialMemory() }).request;
  assert.equal(capacity.inputFailure?.reason, 'input_capacity_exceeded');
  assert.ok(capacity.inputFailure!.messages + 1 > 256);
  assert.deepEqual(capacity.inputFailure!.unresolved, []);
  assert.equal(sent(capacity).evidence.quotes[`q_1_0_${huge[0].text.length}`].text, huge[0].text);
  // A partial quote that is not in the table is resolved from its turn; one beyond the public text is not.
  const partial = applyTrialUpdates(prior, { attempts: [{ issueId: 'beak', attempt: { id: 'beak@3', turn: 3, kind: 'hold', origin: { kind: 'ai' }, evidence: ['q_1_2_5'] } }] });
  const okA = prepareVisualDecision({ ...input, participantV42: true, prior: partial });
  const okB = okA.decode(JSON.stringify(stagedDecision(okA.request, fixture))).evaluation!.request;
  assert.equal(okA.request.inputFailure, undefined);
  assert.equal(Object.hasOwn(sent(okA.request).evidence.quotes, 'q_1_2_5'), false, 'history-only quotes stay out of A');
  assert.deepEqual(sent(okB).evidence.quotes.q_1_2_5, { id: 'q_1_2_5', turn: 1, speaker: 'human', start: 2, end: 5, text: texts[0].slice(2, 5) });
  const broken = applyTrialUpdates(prior, { attempts: [{ issueId: 'beak', attempt: { id: 'beak@3', turn: 3, kind: 'hold', origin: { kind: 'ai' }, evidence: ['q_3_0_999'] } }] });
  const brokenA = prepareVisualDecision({ ...input, participantV42: true, prior: broken });
  assert.equal(brokenA.request.inputFailure, undefined);
  const brokenB = brokenA.decode(JSON.stringify(stagedDecision(brokenA.request, fixture))).evaluation!.request;
  assert.deepEqual(brokenB.inputFailure && { reason: brokenB.inputFailure.reason, unresolved: brokenB.inputFailure.unresolved },
    { reason: 'unresolved_reference', unresolved: ['q_3_0_999'] });
});

test('F5: quote-shaped public text, numbers, points and names are ordinary text, not references', () => {
  const turns = [{ turn: 1, speaker: 'human' as const, text: 'q_999_0_3' }, { turn: 2, speaker: 'ai' as const, text: '123' },
    { turn: 3, speaker: 'human' as const, text: '名前は「q_2_0_1」にしよう。' }];
  const cited = `q_1_0_${turns[0].text.length}` as const, current = `q_3_0_${turns[2].text.length}` as const;
  const memory = createTrialMemory({ newIssues: [{ id: 'beak', figures: [a], point: 'q_888_1_2の見立て', evidence: [cited],
    gap: { origin: 'suspected', gapLabel: 'undetermined', quoteId: cited, aspect: 'whole' } }] });
  const response = { ...fixture, gaps: [{ ...fixture.gaps[0], quoteId: current, evidence: [current],
    ownView: 'q_777_0_1', partnerView: '7', discrepancy: 'q_3_0_999' }] };
  const prepared = prepareVisualDecision({ ...input, participantV42: true, prior: memory, publicTurns: turns });
  const B = prepared.decode(JSON.stringify(stagedDecision(prepared.request, response))).evaluation!;
  const C = B.decode(JSON.stringify(stagedDecision(B.request, response))).request!;
  for (const request of [prepared.request, B.request, C]) {
    assert.equal(request.inputFailure, undefined, request.stage);
    const material = sent(request);
    assertFullDialogue(material, turns);
    for (const id of ['q_999_0_3', 'q_888_1_2', 'q_2_0_1', 'q_777_0_1', 'q_3_0_999'])
      assert.equal(Object.hasOwn(material.evidence.quotes, id), false, `${request.stage} ${id}`);
  }
});

test('F6: an explicit reference with an empty, blank, out-of-range or malformed span fails; a valid partial quote resolves', () => {
  const turns = [{ ...publicTurns[0], text: '鳥に見える  けど、どう？' }, ...publicTurns.slice(1)];
  const first = `q_1_0_${turns[0].text.length}` as const;
  // Malformed IDs are deliberate here: memory accepts them, the request must not.
  const run = (text: string, where: 'issue' | 'attempt') => {
    const ref = text as QuoteId;
    const base = createTrialMemory({ newIssues: [{ id: 'beak', figures: [a], point: '鳥の見立て',
      evidence: where === 'issue' ? [first, ref] : [first], gap: { origin: 'suspected', gapLabel: 'undetermined', quoteId: first, aspect: 'whole' } }] });
    const memory = where === 'attempt' ? applyTrialUpdates(base, { attempts: [{ issueId: 'beak',
      attempt: { id: 'beak@2', turn: 2, kind: 'hold', origin: { kind: 'ai' }, evidence: [ref] } }] }) : base;
    const prepared = prepareVisualDecision({ ...input, participantV42: true, prior: memory, publicTurns: turns });
    if (prepared.request.inputFailure) return prepared.request;
    return prepared.decode(JSON.stringify(stagedDecision(prepared.request, fixture))).evaluation!.request;
  };
  for (const ref of ['q_1_2_2', 'q_1_5_7', 'q_1_0_999', 'q_9_0_1', 'q_01_0_2', 'q_1_3_1', 'quote_1']) {
    for (const where of ['issue', 'attempt'] as const) {
      const request = run(ref, where);
      assert.equal(request.stage, where === 'issue' ? 'recognition' : 'evaluation', `${ref} ${where}`);
      assert.deepEqual(request.inputFailure && { reason: request.inputFailure.reason, unresolved: request.inputFailure.unresolved },
        { reason: 'unresolved_reference', unresolved: [ref] }, `${ref} ${where}`);
    }
  }
  const valid = run('q_1_0_2', 'issue');
  assert.equal(valid.inputFailure, undefined);
  assert.deepEqual(sent(valid).evidence.quotes.q_1_0_2, { id: 'q_1_0_2', turn: 1, speaker: 'human', start: 0, end: 2, text: '鳥に' });
});

// Three issues with saved B evaluations, several AI attempts and public disclosures, under long public turns.
function historyScene(repeat = 45) {
  const [, b, c] = slots;
  const long = Array.from({ length: 9 }, (_, i) => (i % 2 ? `そうかも${i}。` : `人の説明${i}。`) + '細い角が続いている。'.repeat(repeat));
  const q = (turn: number) => `q_${turn}_0_${long[turn - 1].length}` as const;
  let memory = createTrialMemory({ newIssues: [
    { id: 'beak', figures: [a], point: '鳥の見立て', evidence: [q(1)], gap: { origin: 'suspected', gapLabel: 'undetermined', quoteId: q(1), aspect: 'whole' } },
    { id: 'tail', figures: [b], point: '尾の向き', evidence: [q(3)], gap: { origin: 'explicit', quoteId: q(3), aspect: 'orientation' } },
    { id: 'wing', figures: [c], point: '翼の形', evidence: [q(5)], gap: { origin: 'suspected', quoteId: q(5), aspect: 'contrast' } },
  ] });
  for (const [id, turn] of [['beak', 2], ['tail', 4], ['wing', 6], ['beak', 6], ['tail', 8]] as const)
    memory = applyTrialUpdates(memory, { evaluations: [{ id, turn, ...evaluation }] });
  let n = 0;
  for (const [id, turn, kind, ev] of [['beak', 2, 'hold', 1], ['beak', 4, 'repair_now', 3], ['beak', 6, 'in_progress', 5], ['beak', 8, 'hold', 7],
    ['beak', 8, 'practical', 3], ['tail', 4, 'hold', 3], ['tail', 6, 'repair_now', 5], ['wing', 8, 'hold', 7]] as const)
    memory = applyTrialUpdates(memory, { attempts: [{ issueId: id, attempt: { id: `${id}@${n++}`, turn, kind, origin: { kind: 'ai' }, evidence: [q(ev)] } as never }] });
  memory = applyTrialUpdates(memory, { disclosures: [{ issueId: 'beak', turn: 2 }, { issueId: 'wing', turn: 8 }] });
  const response = { ...fixture, gaps: [{ ...fixture.gaps[0], quoteId: q(9), evidence: [q(9)] }] };
  return { memory, response, publicTurns: long.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' as const : 'human' as const, text })) };
}

test('A offers only the listed issue fields and is identical when only internal strategy execution differs', () => {
  const issue = { id: 'beak', figures: [a], point: '鳥の見立て', evidence: [q1],
    gap: { origin: 'suspected' as const, gapLabel: 'undetermined' as const, quoteId: q1, aspect: 'whole' as const } };
  // Same public dialogue. One run published an AI hold (recorded as a disclosure) and was evaluated by B; the other only kept it in progress.
  const held = applyTrialUpdates(applyTrialUpdates(createTrialMemory({ newIssues: [issue] }),
    { attempts: [{ issueId: 'beak', attempt: { id: 'beak@2', turn: 2, kind: 'hold', origin: { kind: 'ai' }, evidence: [q1] } }],
      disclosures: [{ issueId: 'beak', turn: 2 }] }), { evaluations: [{ id: 'beak', turn: 2, ...evaluation }] });
  const waiting = applyTrialUpdates(createTrialMemory({ newIssues: [issue] }),
    { attempts: [{ issueId: 'beak', attempt: { id: 'beak@2', turn: 2, kind: 'in_progress', evidence: [q1] } as never }] });
  assert.equal(held.issues[0].gap?.publiclyDisclosedTurn, 2);
  assert.equal(waiting.issues[0].gap?.publiclyDisclosedTurn, undefined);
  const scene = historyScene(400);
  for (const [label, turns, memories] of [['short', publicTurns, [held, waiting]], ['over 36,000', scene.publicTurns, [scene.memory,
    applyTrialUpdates(createTrialMemory({ newIssues: scene.memory.issues.map(({ id, figures, point, evidence, gap }) =>
      ({ id, figures, point, evidence, gap: gap && { origin: gap.origin, gapLabel: gap.gapLabel, quoteId: gap.quoteId, aspect: gap.aspect } })) }), {})]]] as const) {
    const [first, second] = memories.map(prior => prepareVisualDecision({ ...input, participantV42: true, prior, publicTurns: turns,
      previousAttention: { mode: 'single', figures: [a], center: a } }).request);
    assert.equal(sha(first), sha(second), label);
    for (const row of sent(first).issues as Row[]) {
      assert.deepEqual(Object.keys(row), recognitionKeys);
      assert.ok(Object.keys(row.gap).every(key => ['origin', 'gapLabel', 'targetUncertain', 'quoteId', 'aspect'].includes(key)), JSON.stringify(row.gap));
    }
    assert.doesNotMatch(text(first), /publiclyDisclosedTurn|lastAiAttempt|\\"evaluations\\"|\\"attempts\\"|aiHoldUsed/u);
  }
  // B/C and durable memory keep what differs.
  const [heldB, waitingB] = [held, waiting].map(prior => {
    const A = prepareVisualDecision({ ...input, participantV42: true, prior });
    return A.decode(JSON.stringify(stagedDecision(A.request, fixture))).evaluation!.request;
  });
  assert.notEqual(sha(heldB), sha(waitingB));
  assert.equal(stageRows<Row>(heldB.messages, 'issues')[0].gap.publiclyDisclosedTurn, 2);
  assert.deepEqual(stageRows<Row>(heldB.messages, 'issues')[0].lastAiAttempt, { kind: 'hold', turn: 2 });
  assert.equal(stageRows<Row>(waitingB.messages, 'issues')[0].lastAiAttempt, null);
});
