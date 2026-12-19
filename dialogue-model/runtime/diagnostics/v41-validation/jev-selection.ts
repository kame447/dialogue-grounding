import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { MODEL_CONTRACT_V2 } from '../../model-identity-contract.ts';
import { readV41Evaluations, splitV41Material } from '../../jev-strategy-trial/visual-decision.ts';
import { V41_P1, V41_P2, V41_P3, V41_P4, V41_P5, V41_SELECTION_INSTRUCTIONS } from '../../jev-strategy-trial/v41-instructions.ts';
import type { V41Candidates, V41HandlingAction } from '../../jev-strategy-trial/visual-contract.ts';
import { audit, messageTexts, type Capture } from './audit.ts';

export type JevProxy = {
  participantUsageChoices(payload: unknown, expectedModel: string): Promise<{ status: number; data?: unknown; verifiedUsage?: unknown }>;
};
export type JevQuestion = { type: 'choice'; instructions: string; criteria: Record<string, string> };
export type JevAnswer = { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence?: number | null };
type Usage = { cost: number | null; prompt_tokens: number | null; completion_tokens: number | null };
export type JevRecord = {
  request: { model: string; state: string; questions: Record<string, JevQuestion> };
  requestSha256: string; elapsedMs: number; status: number | null; model: string | null; id: string | null;
  usage: Usage | null; answers: Record<string, JevAnswer> | null; unusable?: string;
};
export type JevRecorder = {
  lines: readonly string[];
  check: (messages: Capture['messages']) => void;
  write: (row: JevRecord) => void | Promise<void>;
};
export type JevResult = { text: string; inputTokens: number | null; outputTokens: number | null } | { unusable: string };

type Row = Record<string, unknown>;
function object(value: unknown): value is Row {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function verify(ok: unknown): asserts ok {
  if (!ok) throw Error('jev_selection_audit');
}

// Invert the ordinary fragments and packed object entries emitted by splitV41Material.
// Re-splitting below also checks offsets, order, roles and exact JSON bytes.
function reassemble(parts: Capture['messages']): Row {
  const state: Row = Object.create(null);
  for (const { role, content } of parts) {
    verify(typeof content === 'string');
    let part: unknown;
    try { part = JSON.parse(content); } catch { throw Error('jev_material_json'); }
    verify(object(part));
    if (role === 'user' && parts.length === 1) return part;
    const { path, material, startIndex, startOffset, entries } = part;
    verify(role === 'system' && Array.isArray(path) && (path.length || object(entries)));
    let node = state;
    for (const [i, key] of path.entries()) {
      verify(typeof key === 'string' || Number.isSafeInteger(key));
      if (i < path.length - 1 || entries !== undefined) {
        if (!Object.hasOwn(node, key)) node[key] = typeof path[i + 1] === 'number' ? [] : Object.create(null);
        verify(object(node[key]) || Array.isArray(node[key]));
        node = node[key] as Row;
      } else if (startIndex !== undefined) {
        const items = node[key] ?? [];
        verify(Array.isArray(items) && items.length === startIndex && Array.isArray(material));
        node[key] = items.concat(material);
      } else if (startOffset !== undefined) {
        const text = node[key] ?? '';
        verify(typeof text === 'string' && text.length === startOffset && typeof material === 'string');
        node[key] = text + material;
      } else node[key] = material;
    }
    if (entries !== undefined) {
      verify(object(entries) && object(node));
      for (const [key, value] of Object.entries(entries)) {
        verify(!Object.hasOwn(node, key));
        node[key] = value;
      }
    }
  }
  return state;
}

function ids(value: unknown): string[] {
  verify(Array.isArray(value) && value.every(id => typeof id === 'string' && id.length) && new Set(value).size === value.length);
  return value;
}

// v41 C: each question offers only the actions in Terra's own candidates for that issue (the same code-built sets).
const handling: Record<V41HandlingAction, string> = { repair_now: V41_P1, hold: V41_P3, carry: V41_P4, practical: V41_P5,
  gather: '判断が未確定の論点を通常の対話として確かめ、判断に必要な情報を能動的に集める。修復ではなく、ずれを認定したことも意味しない。' };
const questionFor = (id: string) => 'この質問では、decide の論点 ' + id + ' への対応を一つ選んでください。';
const revisit = 'この質問では、revisitCandidates の論点へ再訪するかどうかを選んでください。';
// P4 to another aspect of the carried issue's own figure (#31665/#31666): one label per offered row and aspect.
const aspectQuestion = (withRevisit: boolean) => 'この質問では、' + (withRevisit ? 'revisitCandidates の論点への再訪か、' : '') +
  'candidates.movement.aspects にある、carry する論点と同じ図形の独立した別の側面への移行をするかどうかを選んでください。';
const aspectStay = (withRevisit: boolean) => (withRevisit ? '再訪も、' : '') + '同じ図形の別の側面への移行もしない。';
const aspectCriterion = (issueId: string, figureId: string, aspect: string) =>
  V41_P4 + '持ち越す論点：' + issueId + '、移る先：同じ図形 ' + figureId + ' の側面 ' + aspect;
type AspectMove = { issueId: string; figureId: string; aspect: string };
const handlingKey = (i: number) => 'handling_' + (i + 1);
const revisitKey = (i: number) => 'revisit_' + (i + 1);
const aspectKey = (i: number) => 'aspect_' + (i + 1);

function prepare(messages: Capture['messages'], record: JevRecorder) {
  const [system, ...parts] = messages;
  verify(system?.role === 'system' && system.content === V41_SELECTION_INSTRUCTIONS);
  const prefix = system.content.split('\n').slice(0, -2).join('\n') + '\n';
  const state = reassemble(parts);
  verify(isDeepStrictEqual(splitV41Material(state, 1), parts));
  const decide = ids(state.decide), evaluate = ids(state.evaluate);
  verify(object(state.candidates));
  const offered = state.candidates as V41Candidates;
  verify(Array.isArray(offered.handling) && isDeepStrictEqual(offered.handling.map(h => h.id), decide) &&
    object(offered.movement) && Array.isArray(offered.movement.revisit));
  const candidates = ids(offered.movement.revisit);
  const newFigureRows: unknown = offered.movement.newFigure ?? [];
  verify(Array.isArray(newFigureRows));
  const newFigure = new Map(newFigureRows.map((r: unknown) => {
    verify(object(r) && typeof r.issueId === 'string' && decide.includes(r.issueId));
    return [r.issueId, ids(r.figureIds)] as const;
  }));
  verify(newFigure.size === newFigureRows.length);
  const rows: unknown = offered.movement.aspects ?? [];
  verify(Array.isArray(rows));
  const aspects: AspectMove[] = rows.flatMap((r: unknown) => {
    verify(object(r) && typeof r.issueId === 'string' && decide.includes(r.issueId) && typeof r.figureId === 'string');
    const { issueId, figureId } = r, list = ids(r.aspects);
    verify(list.length > 0);
    return list.map(aspect => ({ issueId, figureId, aspect }));
  });
  verify(isDeepStrictEqual(ids(state.revisitCandidates), candidates.length ? candidates : ids(state.revisitCandidates)));
  // B evaluates this turn's issues, then P2 targets. C answers only the issues it is asked about: issues held for the
  // researcher's decision are this turn's recognized gaps that B evaluated and C does not answer.
  const revisitIds = ids(state.revisitCandidates), split = evaluate.findIndex(id => revisitIds.includes(id));
  const current = split < 0 ? evaluate : evaluate.slice(0, split), later = split < 0 ? [] : evaluate.slice(split);
  const gapIds = object(state.recognized) && Array.isArray(state.recognized.gaps)
    ? state.recognized.gaps.map(g => object(g) ? g.id : null) : [];
  verify(evaluate.length && later.every(id => revisitIds.includes(id)) &&
    isDeepStrictEqual(current.filter(id => decide.includes(id)), decide) &&
    current.filter(id => !decide.includes(id)).every(id => gapIds.includes(id)));
  readV41Evaluations(state.evaluations, evaluate);
  const questions: Record<string, JevQuestion> = {};
  decide.forEach((id, i) => {
    const actions = offered.handling[i].actions;
    verify(actions.length && actions.every(a => Object.hasOwn(handling, a)));
    questions[handlingKey(i)] = { type: 'choice', instructions: prefix + questionFor(id),
      criteria: Object.fromEntries(actions.map(a => [a, handling[a]])) };
  });
  const movementInstructions = aspects.length ? aspectQuestion(candidates.length > 0) : revisit;
  if (candidates.length || aspects.length) {
    const criteria: Record<string, string> = { stay: aspects.length ? aspectStay(candidates.length > 0) : '再訪しない。' };
    candidates.forEach((id, i) => { criteria[revisitKey(i)] = V41_P2 + '再訪する論点：' + id; });
    aspects.forEach((m, i) => { criteria[aspectKey(i)] = aspectCriterion(m.issueId, m.figureId, m.aspect); });
    questions.movement = { type: 'choice', instructions: prefix + movementInstructions, criteria };
  }
  const request = { model: MODEL_CONTRACT_V2.requested, state: JSON.stringify(state), questions };
  const expected = V41_SELECTION_INSTRUCTIONS.split('\n').slice(0, -2).join('\n') + '\n';
  verify(Object.keys(questions).length === decide.length + Number(!!(candidates.length || aspects.length)));
  decide.forEach((id, i) => {
    const q = questions[handlingKey(i)];
    verify(q.instructions === expected + questionFor(id) && isDeepStrictEqual(Object.keys(q.criteria), offered.handling[i].actions));
  });
  if (candidates.length || aspects.length) {
    const q = questions.movement;
    verify(q.instructions === expected + movementInstructions && Object.keys(q.criteria).length === candidates.length + aspects.length + 1);
    candidates.forEach((id, i) => verify(q.criteria[revisitKey(i)] === V41_P2 + '再訪する論点：' + id));
    aspects.forEach((m, i) => verify(q.criteria[aspectKey(i)] === aspectCriterion(m.issueId, m.figureId, m.aspect)));
  }
  const wire: Capture['messages'] = [
    ...Object.values(questions).flatMap(q => [q.instructions, ...Object.values(q.criteria)]
      .map(content => ({ role: 'system' as const, content }))),
    { role: 'user', content: request.state },
  ];
  const text = messageTexts(wire).map(f => f.value).join('\n');
  verify(!/bypass-enabled|repair-first|修復優先条件|やり過ごし許可条件|synthetic_mechanism|private_log_prefix|no_repeat_hold|no_carry|no_revisit|gapRequired|optionalName|noNewGap|manualReview|mockAction|"(?:aiHold|condition|strategy|expected|naturalness|caseId|image_url)"\s*:|data\s*:\s*image\//u.test(text));
  verify(!/\b(?:jevTraces|jevLedger|routeChoices|detailChoices|jevPermittedNames|v39Snapshot|v39Research|queueState|privateState|trialState|ownLedger|reobservations?|initialObservation|rotationMemory|questionnaire|scoring|humanSubmission|aiSubmission|participantRole|probabilities|turn_plan|planIssues|prestage|strategyPolicy)\b/u.test(text));
  verify(audit(record.lines, { stage: 'selection', actions: [], messages: wire }).pass);
  // Only the caller knows the scene ID or the withheld historical events.
  record.check(wire);
  const advanceToFigure = !state.handover && offered.movement.kinds.includes('advance');
  return { request, decide, candidates, newFigure, aspects, advanceToFigure };
}

const probability = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1;
function validAnswers(raw: unknown, questions: Record<string, JevQuestion>): raw is Record<string, JevAnswer> {
  if (!object(raw) || Object.keys(raw).length !== Object.keys(questions).length) return false;
  return Object.entries(questions).every(([key, { criteria }]) => {
    const a = raw[key];
    if (!object(a) || a.type !== 'choice' || typeof a.choice !== 'string' || !Object.hasOwn(criteria, a.choice)) return false;
    const p = a.probabilities;
    return object(p) && Object.keys(p).length === Object.keys(criteria).length &&
      Object.keys(criteria).every(label => probability(p[label])) && (a.confidence == null || probability(a.confidence));
  });
}

function usageOf(value: unknown): Usage | null {
  if (!object(value)) return null;
  const tokens = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
  const cost = value.cost ?? value.costUsd;
  return { cost: typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null,
    prompt_tokens: tokens(value.prompt_tokens ?? value.inputTokens), completion_tokens: tokens(value.completion_tokens ?? value.outputTokens) };
}

export async function selectWithJev(proxy: JevProxy, expectedModel: string, messages: Capture['messages'],
  record: JevRecorder): Promise<JevResult> {
  const { request, decide, candidates, newFigure, aspects, advanceToFigure } = prepare(messages, record);
  const body = JSON.stringify(request);
  if (request.state.length > 40_000 || Object.keys(request.questions).length > 128 || candidates.length > 255 ||
      Buffer.byteLength(body) > 1024 * 1024) return { unusable: 'jev_request_limit' };
  const requestSha256 = createHash('sha256').update(body).digest('hex');
  const start = performance.now();
  let reply: Awaited<ReturnType<JevProxy['participantUsageChoices']>> | undefined;
  try { reply = await proxy.participantUsageChoices(request, expectedModel); }
  catch { /* No retries and no raw proxy errors in records. */ }
  const elapsedMs = performance.now() - start;
  const data = object(reply?.data) ? reply.data : {};
  const row: JevRecord = { request, requestSha256, elapsedMs, status: reply?.status ?? null,
    model: typeof data.model === 'string' ? data.model : null, id: typeof data.id === 'string' ? data.id : null,
    usage: usageOf(reply?.verifiedUsage ?? data.usage), answers: null };
  if (reply?.status !== 200 || data.model !== expectedModel || !validAnswers(data.answers, request.questions)) {
    const unusable = !reply ? 'jev_transport' : reply.status !== 200 ? 'jev_http_' + reply.status : 'jev_invalid_response';
    await record.write({ ...row, unusable });
    return { unusable };
  }
  const answers = data.answers;
  const selected = decide.map((id, i) => ({ id, action: answers[handlingKey(i)].choice }));
  const carried = selected.filter(h => h.action === 'carry').map(h => h.id);
  const issueId = candidates.find((_, i) => answers.movement?.choice === revisitKey(i)) ?? null;
  const toAspect = aspects.find((_, i) => answers.movement?.choice === aspectKey(i)) ?? null;
  // A carry without a chosen move goes to another unnamed figure only where a figure common to the newFigure rows of all
  // the carried issues remains: as an advance with choose=ai, or as stay after a handover even when an aspect advance
  // is offered. An aspect label belongs to its own source issue, which must be carried. Any
  // other combination is an inconsistent answer: recorded as a diagnostic failure, never converted into a C answer.
  const rows = carried.map(id => newFigure.get(id) ?? []);
  const remains = !issueId && !toAspect && carried.length > 0 && rows[0].some(f => rows.every(r => r.includes(f)));
  const advance = remains && advanceToFigure;
  if (toAspect && !carried.includes(toAspect.issueId) || !issueId && !toAspect && carried.length && !remains) {
    await record.write({ ...row, answers, unusable: 'jev_inconsistent_answer' });
    return { unusable: 'jev_inconsistent_answer' };
  }
  await record.write({ ...row, answers });
  const movement = issueId ? { kind: 'revisit', figureId: null, issueId, aspect: null, choose: 'none' }
    : toAspect ? { kind: 'advance', figureId: toAspect.figureId, issueId: null, aspect: toAspect.aspect, choose: 'none' }
    : { kind: advance ? 'advance' : 'stay', figureId: null, issueId: null, aspect: null, choose: advance ? 'ai' : 'none' };
  return { text: JSON.stringify({ handling: selected, movement }),
    inputTokens: row.usage?.prompt_tokens ?? null, outputTokens: row.usage?.completion_tokens ?? null };
}
