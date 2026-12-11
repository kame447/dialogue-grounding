import { jevChoiceAnswersValid } from "../decision/jev-choice-response.ts";
import type { JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import type { PublicTurn } from "../v26/contract.ts";
import { resolvePublicQuote } from "./evidence.ts";
import type { EvidenceTable, QuoteId, QuoteRef } from "./evidence.ts";
import { assertJevLimits, jevLimitEvent } from "./jev-limit-guard.ts";
import type { TrialAttempt, TrialMemory } from "./memory.ts";
import type { PlanRoot, PlanSubject } from "./plan.ts";
import type { RecognizedPrestage } from "./prestage.ts";
import type { projectProgressInput } from "./progress.ts";

type Questions = JevChoiceInput["questions"];
type FullProgress = ReturnType<typeof projectProgressInput>["progress"];
type Assessment = { status: string; assessed?: RecognizedPrestage["relations"]["assessed"] };
type Departure = Extract<TrialAttempt, { kind: "carry" | "hold" }>;
type WaitingEvidence = Readonly<{ anchor?: QuoteRef; departure?: Departure; departureQuote?: QuoteRef }>;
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
};
const readState = (request: JevChoiceInput) => JSON.parse(request.state) as WireState;
const toRequest = (state: object, questions: Questions): JevChoiceInput => ({ state: JSON.stringify(state), questions });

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

function trimQuoteTable<State extends { evidence: { quotes: EvidenceTable["quotes"] } }>(state: State, unscoped: ReadonlySet<string>): State {
  const { quotes, ...evidence } = state.evidence;
  const referenced = planQuoteReferences({ ...state, evidence });
  return { ...state, evidence: { ...evidence,
    quotes: Object.fromEntries(Object.entries(quotes).filter(([id]) => referenced.has(id) || unscoped.has(id))),
  } };
}

export function waitingPlanEvidence(
  waitingIds: readonly string[], memory: TrialMemory, publicTurns: readonly PublicTurn[], evidence: EvidenceTable,
): WaitingPlanEvidence {
  const waiting = new Set(waitingIds);
  const turns = new Map(publicTurns.filter(turn => turn.turn <= evidence.throughTurn).map(turn => [turn.turn, turn]));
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
    return [issue.id, { anchor, departure, departureQuote }];
  }));
}

/** The adopted wire view keeps all current issues and the public anchor, last departure and counts of every waiting issue. */
export function compactPlanWithEvidence(request: JevChoiceInput, retained: WaitingPlanEvidence): JevChoiceInput {
  const state = readState(request);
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
    const { anchor, departure, departureQuote } = item;
    // The transcript of the actual departure can differ from the evidence for deciding to leave.
    const addAnchor = anchor && !subject.evidence.includes(anchor.id);
    const addDeparture = departureQuote && (!Object.hasOwn(quotes, departureQuote.id) || !departure?.evidence.includes(departureQuote.id));
    if (anchor) quotes[anchor.id] = anchor;
    if (departureQuote) quotes[departureQuote.id] = departureQuote;
    return addAnchor || addDeparture ? [[subject.id, {
      ...(addAnchor && { anchor: anchor.id }), ...(addDeparture && { departure: departureQuote.id }),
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
  const issueByLabel = Object.assign({}, ...Object.values(destinations)) as Record<string, string>;
  const filter = (criteria: Record<string, string>) => Object.fromEntries(Object.entries(criteria)
    .filter(([label]) => !Object.hasOwn(issueByLabel, label) || !omit.has(issueByLabel[label])));
  const rootDestinations = state.rootDestinations && Object.fromEntries(Object.entries(state.rootDestinations).map(([field, kinds]) =>
    [field, Object.fromEntries(Object.entries(kinds).map(([kind, criteria]) => [kind, filter(criteria)]))]));
  const questions = Object.fromEntries(Object.entries(base.questions).map(([field, question]) => [
    field, Object.hasOwn(destinations, field) ? { ...question, criteria: filter(question.criteria) } : question,
  ]));
  return toRequest({ ...withPageEvidence(scopedState(state, omit, shared), retained), rootDestinations }, questions);
}

function paginate<T>(ids: readonly string[], build: (page: readonly string[]) => T, request: (page: T) => JevChoiceInput) {
  const pages: T[] = [];
  for (let first = 0; first < ids.length;) {
    let next = first + 1;
    let current = build(ids.slice(first, next));
    assertJevLimits(request(current));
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

export async function pagePlanRoute(base: JevChoiceInput, destinations: RouteIssueChoices, send: PagePort, retained: WaitingPlanEvidence) {
  const state = readState(base);
  const shared = sharedQuotes(state);
  const waiting = state.onIssues.filter(row => !row.involvedNow).map(row => row.id);
  const field = Object.keys(destinations).find(key => key.endsWith("revisit_destination")) ??
    Object.keys(destinations).find(key => key.endsWith("advance_destination")) ??
    Object.keys(destinations).find(key => key.endsWith("human_destination"));
  const offered = field ? destinations[field] : {};
  const eligible = new Set(Object.values(offered));
  const reviewOnly = waiting.filter(id => !eligible.has(id));
  const evaluated = new Set<string>();
  const project = (ids: readonly string[]) => projectedRoute(base, state, shared, destinations, ids, waiting, retained);
  let pageCount = 0;
  const sendRoutePage = async (request: JevChoiceInput, ids: readonly string[]) => {
    const answers = await sendPage(request, "route_page", ids, send);
    pageCount++;
    ids.forEach(id => evaluated.add(id));
    return answers;
  };

  // A waiting issue may be protected by a human request and have no automatic destination label.
  // Its facts are still sent and reviewed without adding a destination the native planner did not offer.
  const reviewPages = paginate(reviewOnly, ids => {
    const view = project(ids);
    const questions = Object.fromEntries(ids.map((id, index) => [`waiting_review_${index}`, {
      type: "choice" as const, instructions: `待機論点 ${id} の公開根拠と離脱の経緯を確認してください。`,
      criteria: { stay_waiting: "進行の候補には追加せず、待機中の背景として確認した。" },
    }]));
    return { ids, request: { ...view, questions } };
  }, page => page.request);
  for (const page of reviewPages) await sendRoutePage(page.request, page.ids);

  async function nominate(candidates: readonly string[]) {
    const pages = paginate(candidates, ids => {
      const projected = project(ids);
      const native = projected.questions[field!];
      const criteria = Object.fromEntries(Object.entries(native.criteria).filter(([label]) => ids.includes(offered[label])));
      if (Object.keys(criteria).length !== ids.length) throw new TypeError("unoffered_waiting_issue");
      return { ids, request: { ...projected, questions: { [field!]: { ...native, criteria } } } };
    }, page => page.request);
    const winners: string[] = [];
    for (const { ids, request } of pages) {
      const answers = await sendRoutePage(request, ids);
      const id = offered[answers[field!].choice];
      if (!ids.includes(id)) throw new TypeError("invalid_runtime_nomination");
      winners.push(id);
    }
    return winners;
  }

  let nominees = await nominate(waiting.filter(id => eligible.has(id)));
  if (waiting.some(id => !evaluated.has(id))) throw new TypeError("unassessed_runtime_waiting_issue");
  let final = project(nominees);
  while (jevLimitEvent(final) && nominees.length > 1) {
    const narrowed = await nominate(nominees);
    if (narrowed.length === nominees.length) break;
    nominees = narrowed;
    final = project(nominees);
  }
  // Full rows have already been assessed. If they cannot be combined in the final comparison,
  // keep the same finalists and their anchored summaries for that request.
  if (jevLimitEvent(final)) final = compactPlanWithEvidence(final, retained);
  const answers = await sendPage(final, "route_final", nominees, send);
  // The native decoder expects the original label set, including eliminated candidates.
  const restored = Object.fromEntries(Object.entries(base.questions).map(([name, { criteria }]) => {
    const answer = answers[name];
    const probabilities = Object.fromEntries(Object.keys(criteria).map(label => [label, answer.probabilities[label] ?? 0]));
    return [name, { ...answer, probabilities }];
  }));
  return { answers: readPlanAnswers(base, restored), pageCount };
}

export async function pagePlanDetails(base: JevChoiceInput, referenced: DetailIssueChoices, send: PagePort, retained: WaitingPlanEvidence) {
  const state = readState(base);
  const shared = sharedQuotes(state);
  const chosen = state.selectedPlan?.root;
  const pinned = chosen?.kind !== "stay" && chosen?.destination?.kind === "issue" ? chosen.destination.issueId : null;
  const ids = state.onIssues.map(row => row.id);
  const select = (fields: readonly string[]) => {
    const questions = Object.fromEntries(fields.map(field => [field, base.questions[field]]));
    const included = new Set([...fields.flatMap(field => referenced[field] ?? []), pinned]);
    const pageIds = ids.filter(id => included.has(id));
    const omit = new Set(ids.filter(id => !included.has(id)));
    return { ids: pageIds, request: toRequest(withPageEvidence(scopedState(state, omit, shared), retained), questions) };
  };
  const answers: ChoiceAnswers = {};
  const pages = paginate(Object.keys(base.questions), select, page => page.request);
  for (const page of pages) {
    const answered = await sendPage(page.request, "details_page", page.ids, send);
    for (const field of Object.keys(answered)) if (Object.hasOwn(answers, field)) throw new TypeError("duplicate_runtime_details_answer");
    Object.assign(answers, answered);
  }
  return { answers: readPlanAnswers(base, answers), pageCount: pages.length };
}
