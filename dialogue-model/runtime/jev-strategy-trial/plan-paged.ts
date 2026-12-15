import { jevChoiceAnswersValid } from "../decision/jev-choice-response.ts";
import type { JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import type { PublicTurn } from "../v26/contract.ts";
import { resolvePublicQuote } from "./evidence.ts";
import type { EvidenceTable, QuoteId, QuoteRef } from "./evidence.ts";
import { assertJevLimits, jevLimitEvent } from "./jev-limit-guard.ts";
import { boundedJevAnswers, selectBoundedJevChoice } from "./jev-limit-guard.ts";
import type { JevInputDegradation } from "./jev-limit-guard.ts";
import type { TrialAttempt, TrialMemory } from "./memory.ts";
import type { PlanRoot, PlanSubject } from "./plan.ts";
import type { RecognizedPrestage } from "./prestage.ts";
import type { projectProgressInput } from "./progress.ts";

type Questions = JevChoiceInput["questions"];
type FullProgress = ReturnType<typeof projectProgressInput>["progress"];
type Assessment = { status: string; assessed?: RecognizedPrestage["relations"]["assessed"] };
type Departure = Extract<TrialAttempt, { kind: "carry" | "hold" }>;
type WaitingEvidence = Readonly<{ anchor?: QuoteRef; departure?: Departure; departureQuote?: QuoteRef; context?: readonly QuoteRef[] }>;
export type WaitingPlanEvidence = ReadonlyMap<string, WaitingEvidence>;
export type RouteIssueChoices = Readonly<Record<string, Readonly<Record<string, string>>>>;
export type DetailIssueChoices = Readonly<Record<string, readonly string[]>>;
export type PlanPageStage = "route_page" | "route_final" | "details_page";
export type ChoiceAnswers = Record<string, {
  type: "choice"; choice: string; probabilities: Record<string, number>; confidence?: number | null;
}>;
type PagePort = (request: JevChoiceInput, stage: PlanPageStage, issueIds: readonly string[]) => Promise<unknown>;

type WireState = {
  evidence: EvidenceTable;
  subjects: readonly PlanSubject[];
  onIssues: readonly { id: string; involvedNow: boolean; aiHoldUsed: boolean }[];
  destinations?: readonly { kind: string; issueId?: string }[];
  rootDestinations?: Record<string, Record<string, Record<string, string>>>;
  relationAssessment?: Assessment;
  progress: FullProgress;
  progressJudgments: RecognizedPrestage["judgments"];
  waitingIssueCount: number;
  selectedPlan?: { branch: string; root: PlanRoot };
  waitingEvidence?: Record<string, { anchor?: string; departure?: string; context?: readonly QuoteId[] }>;
};
const readState = (request: JevChoiceInput) => JSON.parse(request.state) as WireState;
const toRequest = (state: object, questions: Questions): JevChoiceInput => ({ state: JSON.stringify(state), questions });
const destinationField = (root: string, kind: string) => `${root.replace(/turn_plan$/u, "")}${kind}_destination`;

const quoteKey = /^q_[0-9]+_[0-9]+_[0-9]+$/u;
export function planQuoteReferences(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === "string" && quoteKey.test(value)) found.add(value);
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (quoteKey.test(key)) found.add(key);
      planQuoteReferences(child, found);
    }
  }
  return found;
}

/** The legacy compact wire only scans structured references. Scoped pages also inspect the native criteria and instructions. */
export function questionQuoteReferences(questions: Questions) {
  return new Set(Object.values(questions).flatMap(({ instructions, criteria }) =>
    [instructions, ...Object.keys(criteria), ...Object.values(criteria)].flatMap(text => text.match(/q_\d+_\d+_\d+/gu) ?? [])));
}

export function anchorIssueProgress(rows: FullProgress["issueFacts"]) {
  return rows.map(row => {
    const { trial } = row;
    if (!trial) return row;
    const { attempts, lastDepartureId, attemptCounts, parentCoverage, otherWorkSinceLast, issueId } = trial;
    const latest = attempts.at(-1);
    return { ...row, quoteIds: row.quoteIds.slice(0, 1), trial: { issueId, attemptCounts, parentCoverage, otherWorkSinceLast, lastDepartureId,
      ...(trial.gap && { gap: trial.gap }), ...(trial.adjustments && { adjustments: trial.adjustments }),
      attempts: attempts.filter(item => item === latest || item.attempt.id === lastDepartureId).map(item => ({ ...item,
        attempt: { ...item.attempt, evidence: item.attempt.evidence.slice(-1) },
      })),
    } };
  });
}

/** Keep source quotes on assessment pages. Archived adjustments and finalist comparisons may use marked excerpts. */
export function quoteTableForScope(quotes: EvidenceTable["quotes"], projected: object, questions: Questions,
  summary = false, current = new Set<string>(), compact = false,
) {
  const required = questionQuoteReferences(questions);
  const cited = planQuoteReferences(projected, new Set(required));
  // Two archived AI publications can add 24k characters to a single field, which cannot be paged any further.
  // On an oversized v38 page retain their IDs and mark excerpts. Keep direct evidence and the current exchange verbatim.
  const archived = new Set<string>();
  if (compact && "progress" in projected) {
    const progress = projected.progress as Pick<FullProgress, "issueFacts">;
    for (const row of progress.issueFacts) for (const pair of row.trial?.adjustments ?? []) {
      if (pair.attempt && !required.has(pair.attempt.aiQuoteId)) archived.add(pair.attempt.aiQuoteId);
    }
  }
  return Object.fromEntries(Object.entries(quotes).filter(([id]) => cited.has(id)).map(([id, quote]) => {
    if (!quote) return [id, quote];
    if ((!summary && !archived.has(id)) || current.has(id) || quote.text.length <= 1024) {
      return [id, compact ? { speaker: quote.speaker, text: quote.text } : quote];
    }
    const characters = Array.from(quote.text);
    const { text: _text, ...source } = quote;
    return [id, { ...source, anchoredExcerpt: `${characters.slice(0, 480).join("")} … ${characters.slice(-480).join("")}` }];
  }));
}

function trimQuoteTable<State extends { evidence: { quotes: EvidenceTable["quotes"] } }>(state: State, unscoped: ReadonlySet<string>): State {
  const { quotes, ...evidence } = state.evidence;
  const referenced = planQuoteReferences({ ...state, evidence });
  return { ...state, evidence: { ...evidence,
    quotes: Object.fromEntries(Object.entries(quotes).filter(([id]) => referenced.has(id) || unscoped.has(id))),
  } };
}

export function waitingPlanEvidence(
  waitingIds: readonly string[], memory: TrialMemory, publicTurns: readonly PublicTurn[], evidence: EvidenceTable, participantV39 = false,
): WaitingPlanEvidence {
  const waiting = new Set(waitingIds);
  const prefix = publicTurns.filter(turn => turn.turn <= evidence.throughTurn);
  if (participantV39) prefix.sort((a, b) => a.turn - b.turn);
  const turns = new Map(prefix.map(turn => [turn.turn, turn]));
  const read = (id: QuoteId) => evidence.quotes[id] ?? resolvePublicQuote(turns, id);
  const firstQuote = (ids: readonly QuoteId[]) => ids.flatMap(id => read(id) ?? [])[0];
  return new Map(memory.issues.filter(issue => waiting.has(issue.id)).map(issue => {
    const departure = [...issue.attempts].reverse().find((attempt): attempt is Departure => attempt.kind === "carry" || attempt.kind === "hold");
    const opening = [...(issue.gap ? [issue.gap.quoteId] : []), ...issue.evidence];
    const anchor = firstQuote(opening) ?? firstQuote(issue.attempts.flatMap(attempt => attempt.evidence));
    const publication = departure && turns.get(departure.turn);
    const publishedQuote = publication?.speaker === "ai"
      ? read(`q_${publication.turn}_0_${publication.text.length}`) : undefined;
    const departureQuote = publishedQuote ?? (departure && firstQuote(departure.evidence));
    if ((opening.length && !anchor) || (departure && !departureQuote)) throw new TypeError("missing_runtime_waiting_evidence");
    // v39 keeps nearby public evidence without inventing a human strategy record.
    // These are context, not new links to the issue and not proof that it was left.
    const context = participantV39 ? (() => {
      const related = evidence.links.filter(link => link.issue.kind === "existing" && link.issue.id === issue.id &&
        (link.relation === "continues" || link.relation === "raises_issue" || link.relation === "possible_resolution"));
      const latest = Math.max(0, ...[...issue.evidence, ...related.map(link => link.quoteId)].flatMap(id => read(id)?.turn ?? []),
        ...issue.attempts.filter(attempt => attempt.kind !== "observation").map(attempt => attempt.turn));
      if (!latest) return [];
      const following = prefix.filter(turn => turn.turn > latest);
      return [turns.get(latest), following.find(turn => turn.speaker === "human"), following.find(turn => turn.speaker === "ai")]
        .flatMap(turn => turn ? read(`q_${turn.turn}_0_${turn.text.length}`) ?? [] : []).sort((a, b) => a.turn - b.turn);
    })() : undefined;
    return [issue.id, { anchor, departure, departureQuote, ...(context && { context }) }];
  }));
}

/** The adopted wire view keeps all current issues and the public anchor, last departure and counts of every waiting issue. */
export function compactPlanWithEvidence(request: JevChoiceInput, retained: WaitingPlanEvidence): JevChoiceInput {
  const original = readState(request);
  const state = [...retained.values()].some(saved => saved.context) ? withPageEvidence(original, retained) : original;
  const open = new Set(state.subjects.map(subject => subject.id));
  const quoteTable = { ...state.evidence.quotes };
  for (const { anchor, departureQuote } of retained.values()) {
    if (anchor) quoteTable[anchor.id] = anchor;
    if (departureQuote) quoteTable[departureQuote.id] = departureQuote;
  }
  const openingOnly = <T extends { id: string; evidence: readonly QuoteId[]; unlocatedEvidence?: unknown }>(row: T) => {
    const saved = retained.get(row.id);
    if (!saved) return row;
    const { unlocatedEvidence: _unlocated, ...rest } = row;
    return { ...rest, evidence: saved.anchor ? [saved.anchor.id] : [] };
  };
  const fact = (row: FullProgress["issueFacts"][number]) => {
    const saved = retained.get(row.issue.id);
    if (!saved || !row.trial) return row;
    const departure = saved.departure;
    return {
      issue: row.issue, quoteIds: saved.anchor ? [saved.anchor.id] : [],
      trial: {
        attemptCounts: row.trial.attemptCounts,
        ...(saved.context && { otherWorkSinceLast: row.trial.otherWorkSinceLast }),
        ...(row.trial.gap && { gap: row.trial.gap }),
        ...(row.trial.adjustments && { adjustments: row.trial.adjustments }),
        ...(departure && { lastDeparture: {
          id: departure.id, action: departure.kind, turn: departure.turn, source: row.issue.id,
          ...(departure.kind === "carry" && { destination: departure.destination }),
          origin: departure.origin.kind,
          quoteId: saved.departureQuote!.id,
        } }),
      },
    };
  };
  const group = new Map<QuoteId, string[]>();
  for (const { issue, quoteId } of state.relationAssessment?.assessed ?? []) {
    if (issue.kind !== "existing" || open.has(issue.id)) {
      const ids = group.get(quoteId) ?? [];
      ids.push(`${issue.kind}:${issue.id}`);
      group.set(quoteId, ids);
    }
  }
  const compact = {
    ...state, subjects: state.subjects.map(openingOnly),
    onIssues: state.onIssues.map(row => retained.has(row.id)
      ? { id: row.id, involvedNow: false, aiHoldUsed: row.aiHoldUsed } : row),
    evidence: { ...state.evidence, quotes: quoteTable, existingIssues: state.evidence.existingIssues.filter(row => open.has(row.id)).map(row =>
      retained.has(row.id) ? { id: row.id, evidence: openingOnly(row).evidence } : row) },
    relationAssessment: state.relationAssessment?.status === "ok"
      ? { status: "ok", assessedGroups: [...group].map(([quoteId, issues]) => ({ quoteId, issues })) } : state.relationAssessment,
    progress: { ...state.progress, issueFacts: state.progress.issueFacts.filter(row => open.has(row.issue.id)).map(fact) },
  };
  return toRequest(trimQuoteTable(compact, new Set()), request.questions);
}

function sharedQuotes(state: WireState) {
  const { quotes, ...evidence } = state.evidence;
  const referenced = planQuoteReferences({ ...state, evidence });
  return new Set(Object.keys(quotes).filter(id => !referenced.has(id)));
}

function withPageEvidence(state: WireState, retained: WaitingPlanEvidence) {
  const quotes = { ...state.evidence.quotes };
  const waitingEvidence = Object.fromEntries(state.subjects.flatMap(subject => {
    const item = retained.get(subject.id);
    if (!item) return [];
    const { anchor, departure, departureQuote, context } = item;
    // The transcript of the actual departure can differ from the evidence for deciding to leave.
    const addAnchor = anchor && !subject.evidence.includes(anchor.id);
    const addDeparture = departureQuote && (!Object.hasOwn(quotes, departureQuote.id) || !departure?.evidence.includes(departureQuote.id));
    if (anchor) quotes[anchor.id] = anchor;
    if (departureQuote) quotes[departureQuote.id] = departureQuote;
    for (const quote of context ?? []) quotes[quote.id] = quote;
    return addAnchor || addDeparture || context?.length ? [[subject.id, {
      ...(addAnchor && { anchor: anchor.id }), ...(addDeparture && { departure: departureQuote.id }),
      ...(context?.length && { context: context.map(quote => quote.id) }),
    }]] : [];
  }));
  return {
    ...state, evidence: { ...state.evidence, quotes },
    ...(Object.keys(waitingEvidence).length && { waitingEvidence }),
  };
}

function scopedState(state: WireState, omit: ReadonlySet<string>, unscoped: ReadonlySet<string>) {
  const retained = (id: string) => !omit.has(id);
  const evidence = {
    ...state.evidence,
    existingIssues: state.evidence.existingIssues.filter(row => retained(row.id)),
    links: state.evidence.links.filter(row => row.issue.kind !== "existing" || retained(row.issue.id)),
  };
  return trimQuoteTable({
    ...state, evidence,
    subjects: state.subjects.filter(row => retained(row.id)),
    onIssues: state.onIssues.filter(row => retained(row.id)),
    waitingIssueCount: state.waitingIssueCount,
    destinations: state.destinations?.filter(row => row.kind !== "issue" || !row.issueId || retained(row.issueId)),
    relationAssessment: state.relationAssessment?.assessed ? {
      ...state.relationAssessment,
      assessed: state.relationAssessment.assessed.filter(row => row.issue.kind !== "existing" || retained(row.issue.id)),
    } : state.relationAssessment,
    progress: { ...state.progress, issueFacts: state.progress.issueFacts.filter(row => row.issue.kind !== "existing" || retained(row.issue.id)) },
    progressJudgments: state.progressJudgments.filter(row => retained(row.issueId)),
  }, unscoped);
}

function projectedRoute(base: JevChoiceInput, state: WireState, shared: ReadonlySet<string>,
  destinations: RouteIssueChoices, page: readonly string[], all: readonly string[], retained: WaitingPlanEvidence,
) {
  const omit = new Set(all.filter(id => !page.includes(id)));
  // Branches retain the stable labels generated by the native plan.
  const filter = (field: string, criteria: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(criteria)
    .filter(([label]) => !omit.has(destinations[field]?.[label])));
  const rootDestinations = state.rootDestinations && Object.fromEntries(Object.entries(state.rootDestinations).map(([field, kinds]) =>
    [field, Object.fromEntries(Object.entries(kinds).map(([kind, criteria]) =>
      [kind, filter(destinationField(field, kind), criteria)]))]));
  const questions = Object.fromEntries(Object.entries(base.questions).map(([field, question]) => [
    field, Object.hasOwn(destinations, field) ? { ...question, criteria: filter(field, question.criteria) } : question,
  ]));
  return toRequest({ ...withPageEvidence(scopedState(state, omit, shared), retained), rootDestinations }, questions);
}

function paginate<T>(ids: readonly string[], build: (page: readonly string[]) => T, request: (page: T) => JevChoiceInput) {
  const pages: T[] = [];
  for (let first = 0; first < ids.length;) {
    let next = first + 1;
    let current = build(ids.slice(first, next));
    while (next < ids.length) {
      const expanded = build(ids.slice(first, next + 1));
      if (jevLimitEvent(request(expanded))) break;
      current = expanded;
      next++;
    }
    pages.push(current);
    first = next;
  }
  return pages;
}

export function readPlanAnswers(request: JevChoiceInput, answers: unknown): ChoiceAnswers {
  const labels = Object.fromEntries(Object.entries(request.questions).map(([field, question]) => [field, Object.keys(question.criteria)]));
  if (!jevChoiceAnswersValid(answers, labels)) throw new TypeError("incomplete_trial_plan_answers");
  return answers as ChoiceAnswers;
}

async function sendPage(request: JevChoiceInput, stage: PlanPageStage, ids: readonly string[], send: PagePort) {
  assertJevLimits(request);
  return readPlanAnswers(request, await send(request, stage, ids));
}

export function planTargetId(root: PlanRoot): string | null {
  if (root.kind === "stay" || root.destination === null) return null;
  const { destination } = root;
  if (destination.kind === "issue") return destination.issueId;
  if (destination.kind === "public_topic") return destination.quoteId;
  if (destination.kind === "figure" || destination.kind === "aspect") return destination.figureId;
  return destination.kind;
}

function materializePage(view: WireState, original: WireState, questions: Questions, summary = false, allowCompaction = true) {
  const { evidence: { quotes, ...evidence }, ...rest } = view;
  const availableQuotes = { ...original.evidence.quotes, ...quotes };
  const required = questionQuoteReferences(questions);
  const current = new Set<string>([...evidence.currentHuman, ...(evidence.latestAi ? [evidence.latestAi] : [])]);
  const compact = (row: PlanSubject) => {
    const sources = new Set([...row.evidence.slice(0, 1), ...row.evidence.slice(-1), ...required, ...current]);
    const point = row.evidence.find(id => availableQuotes[id]?.text === row.point) ?? row.point;
    return { ...row, point, evidence: row.evidence.filter(id => sources.has(id)) };
  };
  const make = (reduce: boolean, excerpts: boolean) => {
    const rootDestinations = rest.rootDestinations && Object.fromEntries(Object.entries(rest.rootDestinations).map(([root, kinds]) => [root,
      Object.fromEntries(Object.entries(kinds).map(([kind, options]) => {
        const field = destinationField(root, kind);
        const question = questions[field];
        const filtered = question ? Object.fromEntries(Object.entries(options).filter(([label]) => Object.hasOwn(question.criteria, label))) : options;
        // The route criterion itself already supplies the wording for this exact destination field.
        return [kind, reduce && question ? Object.keys(filtered) : filtered];
      })),
    ]));
    const state = reduce ? {
      ...rest,
      subjects: rest.subjects.map(compact),
      progress: { ...rest.progress, issueFacts: anchorIssueProgress(rest.progress.issueFacts) },
      rootDestinations,
    } : { ...rest, ...(rootDestinations && { rootDestinations }) };
    const context = { ...state, evidence: reduce ? { ...evidence, quoteGuide: "引用IDは q_手番_開始位置_終了位置。本文と話者を示す。", existingIssues: evidence.existingIssues.map(row => {
      const projected = state.subjects.find(subject => subject.id === row.id);
      return projected ? { ...row, point: projected.point, evidence: projected.evidence } : row;
    }) } : evidence };
    return JSON.stringify({ ...context, evidence: { ...context.evidence,
      quotes: quoteTableForScope(availableQuotes, context, questions, excerpts, current, reduce),
    } });
  };
  const full = make(false, false);
  return !summary && (!allowCompaction || full.length <= 40_000) ? full : make(true, summary);
}

export async function pagePlanRoute(base: JevChoiceInput, destinations: RouteIssueChoices, send: PagePort, retained: WaitingPlanEvidence) {
  const state = readState(base);
  const shared = sharedQuotes(state);
  const waiting = state.onIssues.filter(row => !row.involvedNow).map(row => row.id);
  const waitingIds = new Set(waiting);
  const involved = state.onIssues.filter(row => row.involvedNow).map(row => row.id);
  const all = [...waiting, ...involved];
  const eligible = new Set(Object.values(destinations).flatMap(row => Object.values(row)));
  const excludedWaitingIssues = waiting.filter(id => !eligible.has(id)).map(id => ({ id, reason: "protected_or_non_destination" as const }));
  const pagedEliminatedLabels: Record<string, string[]> = {};
  const shortlisted: RouteIssueChoices = Object.fromEntries(Object.entries(destinations).map(([field, entries]) =>
    [field, Object.fromEntries(Object.entries(entries).filter(([, id]) => !waitingIds.has(id)))]));
  let pageCount = 0;
  let summaryFinalistComparison = false;
  const inputDegradations: JevInputDegradation[] = [];

  for (const [field, offered] of Object.entries(destinations)) {
    const question = base.questions[field];
    if (!question) throw new TypeError("incomplete_jev_scope");
    const labels = Object.keys(question.criteria).filter(label => waitingIds.has(offered[label]));
    if (!labels.length) continue;
    const evaluated = new Set<string>();
    const make = (labels: readonly string[], summary = false) => {
      const ids = labels.map(label => offered[label]);
      const fields = { [field]: { ...question, criteria: Object.fromEntries(labels.map(label => [label, question.criteria[label]])) } };
      const projected = readState(projectedRoute(base, state, shared, destinations, ids, all, retained));
      return { ids, request: { state: materializePage(projected, state, fields, summary, labels.length === 1), questions: fields } };
    };
    const pages = paginate(labels, make, page => page.request);
    const nominees: string[] = [];
    for (const page of pages) {
      const answer = await selectBoundedJevChoice(page.request.state, field, page.request.questions[field], async request => {
        const evaluatedLabels = Object.keys(request.questions[field].criteria);
        const ids = evaluatedLabels.map(label => offered[label]);
        const response = await sendPage(request, "route_page", ids, send);
        pageCount++;
        evaluatedLabels.forEach(label => evaluated.add(label));
        return response;
      }, { scope: (fields, summary) => make(Object.keys(fields[field].criteria), summary).request.state });
      nominees.push(answer.choice);
      inputDegradations.push(...answer.inputDegradations ?? []);
      summaryFinalistComparison ||= answer.summaryFinalistComparison;
    }
    if (labels.some(label => !evaluated.has(label))) throw new TypeError("unassessed_runtime_waiting_issue");
    pagedEliminatedLabels[field] = labels.filter(label => !nominees.includes(label));
    Object.assign(shortlisted[field], Object.fromEntries(nominees.map(label => [label, offered[label]])));
  }

  const finalists = new Set(Object.values(shortlisted).flatMap(row => Object.values(row)));
  const preliminary = projectedRoute(base, state, shared, destinations, [...involved, ...finalists], waiting, retained);
  // Keep each field's shortlist even where another destination field uses the same issue or label.
  let final: JevChoiceInput = {
    ...preliminary,
    questions: Object.fromEntries(Object.entries(preliminary.questions).map(([field, question]) => [field, Object.hasOwn(destinations, field)
      ? { ...question, criteria: Object.fromEntries(Object.entries(question.criteria).filter(([label]) =>
        !Object.hasOwn(destinations[field], label) || Object.hasOwn(shortlisted[field], label))) } : question])),
  };
  const projected = readState(final);
  if (projected.rootDestinations) {
    const rootDestinations = Object.fromEntries(Object.entries(projected.rootDestinations).map(([root, kinds]) => [root,
      Object.fromEntries(Object.entries(kinds).map(([kind, options]) => {
        const field = destinationField(root, kind);
        return [kind, Object.hasOwn(destinations, field) ? Object.fromEntries(Object.entries(options).filter(([label]) =>
          Object.hasOwn(final.questions[field].criteria, label))) : options];
      })),
    ]));
    final = toRequest({ ...projected, rootDestinations }, final.questions);
  }
  if (jevLimitEvent(final)) final = compactPlanWithEvidence(final, retained);
  const result = await boundedJevAnswers(final, request => sendPage(request, "route_final", [...finalists], send), (fields, summary) => {
    const focusedDestinations = Object.entries(fields).filter(([field]) => Object.hasOwn(destinations, field));
    const focused = new Set(focusedDestinations.flatMap(([field, question]) => Object.keys(question.criteria).map(label => destinations[field][label])));
    const ids = focusedDestinations.length === Object.keys(fields).length ? [...involved, ...focused] : [...involved, ...finalists];
    const view = readState(projectedRoute(base, state, shared, destinations, ids, waiting, retained));
    return materializePage(view, state, fields, summary);
  });
  pageCount += Math.max(0, result.pageCount - 1); // The original route's final decision is not a page.
  for (const [field, labels] of Object.entries(result.eliminatedLabels)) (pagedEliminatedLabels[field] ??= []).push(...labels);
  const restored = Object.fromEntries(Object.entries(base.questions).map(([field, { criteria }]) => [field, {
    ...result.answers[field], probabilities: Object.fromEntries(Object.keys(criteria).map(label => [label, result.answers[field].probabilities[label] ?? 0])),
  }]));
  return { answers: readPlanAnswers(base, restored), pageCount, excludedWaitingIssues, pagedEliminatedLabels,
    summaryFinalistComparison: summaryFinalistComparison || result.summaryFinalistComparison,
    ...((inputDegradations.length || result.inputDegradations?.length) && {
      inputDegradations: [...inputDegradations, ...result.inputDegradations ?? []],
    }) };
}

export async function pagePlanDetails(base: JevChoiceInput, referenced: DetailIssueChoices, send: PagePort, retained: WaitingPlanEvidence) {
  const state = readState(base);
  const shared = sharedQuotes(state);
  const chosen = state.selectedPlan?.root;
  const pinned = chosen?.kind !== "stay" && chosen?.destination?.kind === "issue" ? chosen.destination.issueId : null;
  const ids = state.onIssues.map(row => row.id);
  const included = (fields: Questions) => new Set([...Object.keys(fields).flatMap(field => referenced[field] ?? []), pinned]);
  const page = (fields: Questions, summary = false) => {
    const selected = included(fields);
    const omit = new Set(ids.filter(id => !selected.has(id)));
    const view = withPageEvidence(scopedState(state, omit, shared), retained);
    return materializePage(view, state, fields, summary, Object.keys(fields).length === 1);
  };
  // The full detail wire still needs to carry the anchored evidence added by the paged route.
  const initial = { ...base, state: page(base.questions) };
  const result = await boundedJevAnswers(initial, request => {
    const selected = included(request.questions);
    return sendPage(request, "details_page", ids.filter(id => selected.has(id)), send);
  }, page);
  return { answers: readPlanAnswers(base, result.answers), pageCount: result.pageCount,
    pagedEliminatedLabels: result.eliminatedLabels, summaryFinalistComparison: result.summaryFinalistComparison,
    ...(result.inputDegradations?.length && { inputDegradations: result.inputDegradations }) };
}
