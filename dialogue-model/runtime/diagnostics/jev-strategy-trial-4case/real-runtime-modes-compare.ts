import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { JevChoiceInput } from "../../local-grounding/jev-local-test.ts";
import type { PublicTurn } from "../../v26/contract.ts";
import { jevChoiceAnswersValid } from "../../decision/jev-choice-response.ts";
import { buildEvidenceTable, resolvePublicQuote, withIssueEvidenceLinks } from "../../jev-strategy-trial/evidence.ts";
import type { EvidenceTable, IssueEvidenceLink, QuoteId, QuoteRef } from "../../jev-strategy-trial/evidence.ts";
import { assertJevLimits, JevLimitError, jevLimitEvent, jevRequestSize } from "../../jev-strategy-trial/jev-limit-guard.ts";
import type { JevLimitEvent } from "../../jev-strategy-trial/jev-limit-guard.ts";
import { JEV_COMPARISON_MODEL } from "../../jev-strategy-trial/jev-input-modes.ts";
import { noRequests } from "../../jev-strategy-trial/human-requests.ts";
import { createTrialMemory } from "../../jev-strategy-trial/memory.ts";
import type { TrialAttempt, TrialMemory, TrialUpdates } from "../../jev-strategy-trial/memory.ts";
import { applyNamingChoices, emptyNamingLedger, namingSourceIds } from "../../jev-strategy-trial/naming.ts";
import { preparePlan } from "../../jev-strategy-trial/plan.ts";
import type { DecodedPlan, PlanInput, PlanSubject } from "../../jev-strategy-trial/plan.ts";
import { prepareJevRecognition } from "../../jev-strategy-trial/prestage.ts";
import type { RecognizedPrestage } from "../../jev-strategy-trial/prestage.ts";
import { buildProgressFacts, projectProgressInput } from "../../jev-strategy-trial/progress.ts";
import { MULTI_TURN_SCENES } from "./multi-turn-scenes.ts";
import { quoteOf, S1, S2, S3, S4 } from "./scenes.ts";
import type { Choices, Stage } from "./scenes.ts";

export const REAL_RUNTIME_MODES = ["full", "compact_with_evidence", "paged_full"] as const;
type Mode = typeof REAL_RUNTIME_MODES[number];
type RequestStage = "route" | "route_page" | "route_final" | "details" | "details_page";
type Questions = JevChoiceInput["questions"];
type ChoiceAnswer = { type: "choice"; choice: string; probabilities: Record<string, number>; confidence?: number | null };
type Answers = Record<string, ChoiceAnswer>;
export type RuntimeComparisonPort = (request: JevChoiceInput, stage: RequestStage) => Promise<{ answers: unknown; costUsd: number | null }>;
type Expected = Readonly<{ root: "stay" | "revisit"; destination?: string; action?: "hold" | "practical" | "repair_now" }>;
export type RuntimeScene = Readonly<{
  id: string; publicTurns: readonly PublicTurn[]; memory: TrialMemory; expected: Expected; exceedsFull: boolean;
  prestage?: (request: JevChoiceInput) => Choices;
  involved?: string;
}>;
const FIGURES = [S1, S2, S3, S4];
const TASK = "二人で図形を照合し、同じ図形には同じ名前を付けます。";
const comparison = { guide: "自側の輪郭の資料。", figures: {}, differenceTexts: [], pairDifferences: [], relations: [] };

function crowdedScene(count: 20 | 50): RuntimeScene {
  const seed = MULTI_TURN_SCENES.find(scene => scene.id === "P20")!;
  const points = seed.prior.issues.map(issue => issue.point);
  const publicTurns: PublicTurn[] = [];
  const issues: NonNullable<TrialUpdates["newIssues"]>[number][] = [];
  const attempts: NonNullable<TrialUpdates["attempts"]>[number][] = [];
  const publish = (speaker: PublicTurn["speaker"], text: string) => {
    const turn = publicTurns.length + 1;
    publicTurns.push({ turn, speaker, text });
    return { id: quoteOf(turn, text), turn };
  };
  const revisit = count === 50;
  for (let index = 0; index < count; index++) {
    const id = `o${index}`;
    const point = index === 0 && revisit ? "鳥のくちばしの角度"
      : `${points[index % points.length].replace(/[。？]+$/u, "")}（${index + 1}件目）`;
    const start = publish("human", `${point}をまだそろえられていません。長い辺を下にして、同じ向きで見比べたいです。`);
    const samples = [
      publish("ai", `${point}は、隣の長い辺から順にたどって確かめましょう。私の図形では短い斜めの辺が続きます。`),
      publish("human", `${point}の隣は短い辺ではなく長く見えます。比較の起点が同じか確認したいです。`),
      publish("ai", `${point}の起点は下の角です。そこから時計回りにたどっても、こちらでは短い辺が続きます。`),
      publish("ai", index === 0
        ? `${point}は未決のまま置き、別の図形の呼び名を先に決めましょう。`
        : `${point}はまだ一致しません。さっきの長い辺と手元の向きをもう一度照合しました。`),
    ];
    issues.push({
      id, point, figures: [revisit ? S1 : index % 2 ? S3 : S1],
      evidence: [start.id, ...samples.map(sample => sample.id)],
      gap: { origin: "explicit", quoteId: start.id, aspect: "contrast", publiclyDisclosedTurn: samples[0].turn },
    });
    for (const [offset, sample] of samples.entries()) {
      const record = { id: `${id}_${offset}`, turn: sample.turn, evidence: [sample.id] };
      const attempt: TrialAttempt = index === 0 && offset === 3
        ? { ...record, kind: "carry", origin: { kind: "ai" }, destination: { kind: "figure", figureId: S2 } }
        : { ...record, kind: "repair_now" };
      attempts.push({ issueId: id, attempt });
    }
  }
  let naming = emptyNamingLedger();
  if (revisit) {
    const names = [[S2, "座るラクダ"], [S3, "歩くハト"], [S4, "帆船"]] as const;
    const proposed = publish("ai", "残りの三つは「座るラクダ」「歩くハト」「帆船」と呼びませんか。");
    const assent = publish("human", "はい、座るラクダ、歩くハト、帆船でお願いします。");
    const accepted = publish("ai", "ではその三つは、その呼び名で決まりですね。");
    naming = applyNamingChoices(naming, names.map(([figureId, name]) => ({
      kind: "agree", figureId, proposal: { figureId, name, quoteId: proposed.id, proposedBy: "ai", turn: proposed.turn },
      evidenceQuoteId: assent.id, mode: "full",
    })), accepted.turn);
    publish("human", "はい、三つともその呼び名で決まりましたね。");
  } else {
    publish("human", "今の右下の縁は、こちらでは上に向いて見えます。同じ向きになっていますか？");
  }
  return {
    id: revisit ? "P50_old_revisit" : "P20", publicTurns, memory: createTrialMemory({ newIssues: issues, attempts, naming }),
    expected: revisit ? { root: "revisit", destination: "o0" } : { root: "stay", action: "repair_now" },
    exceedsFull: true, ...(revisit ? {} : { involved: `o${count - 1}` }),
  };
}

export function runtimeComparisonScenes(): RuntimeScene[] {
  const controls: Record<string, Expected> = {
    M2: { root: "revisit", destination: "wait_1" },
    M3a_ai: { root: "stay", action: "practical" },
    M4a: { root: "stay", action: "hold" },
  };
  return [...Object.entries(controls).map(([id, expected]): RuntimeScene => {
    const fixture = MULTI_TURN_SCENES.find(scene => scene.id === id)!;
    return {
      id, publicTurns: fixture.seed, memory: fixture.prior, expected, exceedsFull: false,
      prestage: request => fixture.offline.choose(1, "prestage", request),
    };
  }), crowdedScene(20), crowdedScene(50)];
}

function scriptedAnswers(request: JevChoiceInput, choices: Choices): Answers {
  return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
    const options = Object.keys(question.criteria);
    const choice = choices[field] ?? options[0];
    if (!options.includes(choice)) throw new TypeError(`invalid_runtime_fixture_choice:${field}`);
    return [field, { type: "choice", choice, probabilities: Object.fromEntries(options.map(option => [option, Number(option === choice)])) }];
  }));
}

export function prepareRuntimeScene(scene: RuntimeScene) {
  const { memory, publicTurns } = scene;
  const initial = buildEvidenceTable({
    publicTurns, existingIssues: memory.issues.filter(issue => !issue.resolution)
      .map(({ id, point, figures, evidence, unlocatedEvidence }) => ({ id, point, figures, evidence, unlocatedEvidence })),
    quotes: namingSourceIds(memory.naming), qa: memory.qa,
  });
  let recognition: RecognizedPrestage;
  if (scene.prestage) {
    const front = prepareJevRecognition({
      task: TASK, figures: FIGURES, evidence: initial, memory, publicTurns, previousAttention: null,
      comparison, progressMode: "facts_and_judgment",
      progress: buildProgressFacts({ evidence: initial, memory, figures: FIGURES }),
    });
    recognition = front.decode(scriptedAnswers(front.request, scene.prestage(front.request)));
  } else {
    // Fix the recognized public relations so all three modes start from identical plan input.
    const assessed = initial.existingIssues.flatMap(({ id }) => initial.currentHuman.map(quoteId => ({
      issue: { kind: "existing" as const, id }, quoteId,
    })));
    const quoteLinks: IssueEvidenceLink[] = assessed.filter(row => row.issue.id === scene.involved)
      .map(row => ({ ...row, relation: "continues" }));
    recognition = {
      status: "ok", evidence: withIssueEvidenceLinks(initial, quoteLinks),
      relations: { status: "ok", assessed, quoteLinks }, attention: { mode: "global", figures: FIGURES, center: null },
      referents: { status: "recorded", throughTurn: initial.throughTurn, values: {}, unknown: [] },
      requests: noRequests, newIssues: [], replies: [], judgments: [], reobserve: null, resolutions: [], naming: [],
      namingLedger: memory.naming, parentCoverage: [],
    };
  }
  const progress = buildProgressFacts({ evidence: recognition.evidence, memory, figures: FIGURES });
  const input: PlanInput = { task: TASK, figures: FIGURES, recognition, comparison, progress, memory, publicTurns };
  const prepared = preparePlan(input);
  const projected = projectProgressInput(progress, recognition.evidence, publicTurns, recognition.referents);
  const assessment = { status: "ok", assessed: recognition.relations.assessed };
  const restore = (request: JevChoiceInput): JevChoiceInput => {
    const state = readState(request);
    return { ...request, state: JSON.stringify({ ...state, relationAssessment: assessment, progress: projected.progress }) };
  };
  // preparePlan's existing threshold is private. Recover the two fields it compacts from the same native projection.
  // Keep the exact native request when compaction was inactive.
  const compacted = readState(prepared.routeRequest).relationAssessment?.assessedGroups !== undefined;
  const route = compacted ? restore(prepared.routeRequest) : prepared.routeRequest;
  const details = (answers: Answers) => {
    const next = prepared.prepareDetails(answers);
    return { ...next, request: compacted ? restore(next.request) : next.request };
  };
  return { prepared, route, details, memory, publicTurns };
}

type FullProgress = ReturnType<typeof projectProgressInput>["progress"];
type Assessment = { status: string; assessed?: RecognizedPrestage["relations"]["assessed"]; assessedGroups?: unknown };
type RuntimeState = {
  evidence: EvidenceTable; subjects: readonly PlanSubject[];
  onIssues: readonly { id: string; involvedNow: boolean; aiHoldUsed: boolean }[];
  destinations?: readonly { kind: string; issueId?: string }[];
  rootDestinations?: Record<string, Record<string, Record<string, string>>>;
  relationAssessment?: Assessment;
  progress: FullProgress;
  progressJudgments: RecognizedPrestage["judgments"];
  waitingIssueCount: number;
  selectedPlan?: { branch: string; root: DecodedPlan["plan"]["root"] };
};
type PreparedScene = ReturnType<typeof prepareRuntimeScene>;
const readState = (request: JevChoiceInput) => JSON.parse(request.state) as RuntimeState;
const toRequest = (state: object, questions: Questions): JevChoiceInput => ({ state: JSON.stringify(state), questions });
const waitingIds = (state: RuntimeState) => state.onIssues.filter(row => !row.involvedNow).map(row => row.id);
const quoteKey = /^q_[0-9]+_[0-9]+_[0-9]+$/u;

function quoteReferences(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === "string" && quoteKey.test(value)) found.add(value);
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (quoteKey.test(key)) found.add(key);
      quoteReferences(child, found);
    }
  }
  return found;
}

function trimQuoteTable(state: RuntimeState, unscoped: ReadonlySet<string> = new Set()): RuntimeState {
  const { quotes, ...evidence } = state.evidence;
  const referenced = quoteReferences({ ...state, evidence });
  return { ...state, evidence: { ...evidence,
    quotes: Object.fromEntries(Object.entries(quotes).filter(([id]) => referenced.has(id) || unscoped.has(id))),
  } };
}

type WaitingEvidence = { anchor: QuoteRef | undefined; departure: TrialAttempt | undefined; departureQuote: QuoteRef | undefined };
function waitingEvidence(prepared: PreparedScene) {
  const waiting = new Set(waitingIds(readState(prepared.route)));
  const turns = new Map(prepared.publicTurns.map(turn => [turn.turn, turn]));
  return new Map(prepared.memory.issues.filter(issue => waiting.has(issue.id)).map(issue => {
    const departure = [...issue.attempts].reverse().find(attempt => attempt.kind === "carry" || attempt.kind === "hold");
    const anchor = [issue.gap?.quoteId, ...issue.evidence].flatMap(id => id ? resolvePublicQuote(turns, id) ?? [] : [])[0];
    const publication = departure && turns.get(departure.turn);
    const departureQuote = (publication?.speaker === "ai" && resolvePublicQuote(turns, quoteOf(publication.turn, publication.text))) ||
      departure?.evidence.flatMap(id => resolvePublicQuote(turns, id) ?? [])[0] || undefined;
    return [issue.id, { anchor, departure, departureQuote } satisfies WaitingEvidence];
  }));
}

function compactWithEvidence(request: JevChoiceInput, retained: ReadonlyMap<string, WaitingEvidence>): JevChoiceInput {
  for (const { anchor, departure, departureQuote } of retained.values()) {
    if (!anchor || (departure && !departureQuote)) throw new TypeError("missing_runtime_waiting_evidence");
  }
  const state = readState(request);
  const open = new Set(state.subjects.map(subject => subject.id));
  const quoteTable = { ...state.evidence.quotes };
  const restored = [...retained.values()].flatMap(({ anchor, departureQuote }) => [anchor, departureQuote]);
  for (const quote of restored) if (quote) quoteTable[quote.id] = quote;
  const openingOnly = <T extends { id: string; evidence: readonly QuoteId[]; unlocatedEvidence?: unknown }>(row: T) => {
    const saved = retained.get(row.id);
    if (!saved) return row;
    const { unlocatedEvidence: _unlocated, ...rest } = row;
    return { ...rest, evidence: saved.anchor ? [saved.anchor.id] : [] };
  };
  const fact = (row: FullProgress["issueFacts"][number]) => {
    const saved = retained.get(row.issue.id);
    if (!saved || !row.trial) return row;
    const trial = row.trial;
    const departure = saved.departure;
    return {
      issue: row.issue, quoteIds: saved.anchor ? [saved.anchor.id] : [],
      trial: {
        attemptCounts: trial.attemptCounts,
        ...(departure && { lastDeparture: {
          id: departure.id, action: departure.kind, turn: departure.turn, source: row.issue.id,
          ...(departure.kind === "carry" && { destination: departure.destination }),
          ...("origin" in departure && { origin: departure.origin?.kind }),
          quoteId: saved.departureQuote?.id ?? null,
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
    relationAssessment: { status: "ok", assessedGroups: [...group].map(([quoteId, issues]) => ({ quoteId, issues })) },
    progress: { ...state.progress, issueFacts: state.progress.issueFacts.filter(row => open.has(row.issue.id)).map(fact) },
  };
  // The diagnostic changes only the wire view; it never changes the source ledger or the native decoder.
  const { quotes, ...evidence } = compact.evidence;
  const needed = quoteReferences({ ...compact, evidence });
  return toRequest({ ...compact, evidence: { ...evidence, quotes: Object.fromEntries(Object.entries(quotes).filter(([id]) => needed.has(id))) } }, request.questions);
}

const destinationIssueId = (criterion: string) => /論点 ([^\s]+) /u.exec(criterion)?.[1];
function scopedState(state: RuntimeState, omit: ReadonlySet<string>, unscoped: ReadonlySet<string>) {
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
    waitingIssueCount: waitingIds(state).filter(retained).length,
    destinations: state.destinations?.filter(row => row.kind !== "issue" || !row.issueId || retained(row.issueId)),
    relationAssessment: state.relationAssessment?.assessed ? {
      ...state.relationAssessment,
      assessed: state.relationAssessment.assessed.filter(row => row.issue.kind !== "existing" || retained(row.issue.id)),
    } : state.relationAssessment,
    progress: { ...state.progress, issueFacts: state.progress.issueFacts.filter(row => row.issue.kind !== "existing" || retained(row.issue.id)) },
    progressJudgments: state.progressJudgments.filter(row => retained(row.issueId)),
  }, unscoped);
}

function sharedQuotes(state: RuntimeState) {
  const { quotes, ...evidence } = state.evidence;
  const referenced = quoteReferences({ ...state, evidence });
  return new Set(Object.keys(quotes).filter(id => !referenced.has(id)));
}

function projectedRoute(base: JevChoiceInput, page: readonly string[], all: readonly string[]) {
  const state = readState(base);
  const omit = new Set(all.filter(id => !page.includes(id)));
  const filter = (criteria: Record<string, string>) => Object.fromEntries(Object.entries(criteria).filter(([, criterion]) => {
    const id = destinationIssueId(criterion);
    return !id || !omit.has(id);
  }));
  const rootDestinations = state.rootDestinations && Object.fromEntries(Object.entries(state.rootDestinations).map(([field, kinds]) =>
    [field, Object.fromEntries(Object.entries(kinds).map(([kind, criteria]) => [kind, filter(criteria)]))]));
  const questions = Object.fromEntries(Object.entries(base.questions).map(([field, question]) => [
    field, field.endsWith("_destination") ? { ...question, criteria: filter(question.criteria) } : question,
  ]));
  if (Object.values(questions).some(({ criteria }) => !Object.keys(criteria).length)) throw new TypeError("empty_runtime_route_page");
  return toRequest({ ...scopedState(state, omit, sharedQuotes(state)), rootDestinations }, questions);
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

function readAnswers(request: JevChoiceInput, answers: unknown): Answers {
  const labels = Object.fromEntries(Object.entries(request.questions).map(([field, question]) => [field, Object.keys(question.criteria)]));
  if (!jevChoiceAnswersValid(answers, labels)) throw new TypeError("incomplete_runtime_comparison_answers");
  return answers as Answers;
}

function restoreRouteAnswers(base: JevChoiceInput, answers: Answers): Answers {
  // The native decoder requires all original labels, including eliminated candidates.
  return Object.fromEntries(Object.entries(base.questions).map(([field, { criteria }]) => {
    const answer = answers[field];
    const probabilities = Object.fromEntries(Object.keys(criteria).map(label => [label, answer.probabilities[label] ?? 0]));
    return [field, { ...answer, probabilities }];
  }));
}

function targetId(root: DecodedPlan["plan"]["root"]): string | null {
  if (root.kind === "stay" || root.destination === null) return null;
  const { destination } = root;
  if (destination.kind === "issue") return destination.issueId;
  if (destination.kind === "public_topic") return destination.quoteId;
  if (destination.kind === "figure" || destination.kind === "aspect") return destination.figureId;
  return destination.kind;
}

function scriptFor(scene: RuntimeScene): RuntimeComparisonPort {
  return async (request, stage) => {
    const choices: Record<string, string> = {};
    for (const [field, { criteria }] of Object.entries(request.questions)) {
      if (field === "turn_plan") choices[field] = scene.expected.root;
      else if (field.endsWith("_destination") && scene.expected.destination) {
        const chosen = Object.entries(criteria).find(([, criterion]) => destinationIssueId(criterion) === scene.expected.destination)?.[0];
        if (chosen) choices[field] = chosen;
      } else if (field.startsWith("at_") && Object.hasOwn(criteria, "on_arrival_work")) {
        choices[field] = "on_arrival_work";
      } else if (field.startsWith("row_")) {
        const action = scene.expected.action;
        if (Object.hasOwn(criteria, "unrelated_this_turn")) choices[field] = "unrelated_this_turn";
        else if (action && Object.hasOwn(criteria, action)) choices[field] = action;
      }
    }
    if (stage !== "route_page" && stage !== "details_page") {
      // Assert that each main stage still exercises the real runtime layout.
      if (stage !== "details" && !Object.hasOwn(request.questions, "turn_plan")) throw new TypeError("missing_runtime_turn_plan");
    }
    return { answers: scriptedAnswers(request, choices), costUsd: 0 };
  };
}

type RequestMetrics = ReturnType<typeof jevRequestSize> & { stage: RequestStage; issueIds: readonly string[] };
function isLiveStop(error: unknown) {
  return error instanceof Error && error.name === "Stop" && error.message.startsWith("live_run_stopped:");
}

export async function runRuntimeMode(scene: RuntimeScene, plan: PreparedScene, mode: Mode, port: RuntimeComparisonPort = scriptFor(scene)) {
  const retained = waitingEvidence(plan);
  const waiting = [...retained.keys()];
  const route = plan.route;
  let selection: DecodedPlan | null = null;
  let error: string | null = null;
  let limitEvent: JevLimitEvent | null = null;
  const requestMetrics: RequestMetrics[] = [];
  const evaluatedWaiting = new Set<string>();
  const linkedRouteQuotes = new Set<string>();
  let costUsd: number | null = 0;
  let requestCount = 0;
  const started = performance.now();
  async function send(request: JevChoiceInput, stage: RequestStage, issueIds: readonly string[] = []) {
    requestMetrics.push({ stage, issueIds, ...jevRequestSize(request) });
    assertJevLimits(request);
    requestCount++;
    let result: Awaited<ReturnType<RuntimeComparisonPort>>;
    try {
      result = await port(structuredClone(request), stage);
    } catch (failure) {
      costUsd = null;
      throw failure;
    }
    costUsd = costUsd === null || result.costUsd === null ? null : costUsd + result.costUsd;
    const answers = readAnswers(request, result.answers);
    if (stage === "route" || stage === "route_page" || stage === "route_final") {
      const state = readState(request);
      for (const { id, evidence } of state.subjects) {
        for (const quote of evidence) if (state.evidence.quotes[quote]) linkedRouteQuotes.add(`${id}:${quote}`);
      }
      const offered = Object.entries(request.questions).filter(([field]) => field.endsWith("_destination"))
        .flatMap(([, question]) => Object.values(question.criteria).map(destinationIssueId));
      for (const id of stage === "route" ? waiting : issueIds) {
        if (stage === "route" || offered.includes(id)) evaluatedWaiting.add(id);
      }
    }
    return answers;
  }

  async function pageRoute() {
    const field = route.questions.revisit_destination ? "revisit_destination" : "advance_destination";
    if (!route.questions[field] || !waiting.length) assertJevLimits(route);
    const pages = paginate(waiting, ids => {
      const projected = projectedRoute(route, ids, waiting);
      const native = projected.questions[field];
      const criteria = Object.fromEntries(Object.entries(native.criteria).filter(([, criterion]) =>
        ids.includes(destinationIssueId(criterion) ?? "")));
      if (Object.keys(criteria).length !== ids.length) throw new TypeError("unoffered_waiting_issue");
      return { ids, request: { ...projected, questions: { [field]: { ...native, criteria } } } };
    }, page => page.request);
    const nominees: string[] = [];
    for (const { ids, request } of pages) {
      const answers = await send(request, "route_page", ids);
      const id = destinationIssueId(request.questions[field].criteria[answers[field].choice]);
      if (!id || !ids.includes(id)) throw new TypeError("invalid_runtime_nomination");
      nominees.push(id);
    }
    if (waiting.some(id => !evaluatedWaiting.has(id))) throw new TypeError("unassessed_runtime_waiting_issue");
    const final = projectedRoute(route, nominees, waiting);
    return restoreRouteAnswers(route, await send(final, "route_final", nominees));
  }

  async function pageDetails(request: JevChoiceInput) {
    const state = readState(request);
    const chosen = state.selectedPlan?.root;
    const pinned = chosen && targetId(chosen);
    const select = (fields: readonly string[]) => {
      const questions = Object.fromEntries(fields.map(field => [field, request.questions[field]]));
      const ids = fields.flatMap(field => {
        const match = /^row_.+_([0-9]+)(?:_protected)?$|^correction_basis_([0-9]+)$/u.exec(field);
        const subject = match && state.subjects[Number(match[1] ?? match[2])];
        return subject ? [subject.id] : [];
      });
      const included = new Set([...ids, pinned]);
      const omit = new Set(waiting.filter(id => !included.has(id)));
      return { ids, request: toRequest(scopedState(state, omit, sharedQuotes(state)), questions) };
    };
    const out: Answers = {};
    for (const page of paginate(Object.keys(request.questions), select, page => page.request)) {
      const answer = await send(page.request, "details_page", page.ids);
      for (const field of Object.keys(answer)) if (Object.hasOwn(out, field)) throw new TypeError("duplicate_runtime_details_answer");
      Object.assign(out, answer);
    }
    return readAnswers(request, out);
  }

  try {
    if (plan.prepared.ordinary) {
      selection = plan.prepared.ordinary;
    } else {
      const routeAnswers = mode === "paged_full" && jevLimitEvent(route)
        ? await pageRoute()
        : await send(mode === "compact_with_evidence" ? compactWithEvidence(route, retained) : route, "route");
      const details = plan.details(routeAnswers);
      const request = mode === "compact_with_evidence" ? compactWithEvidence(details.request, retained) : details.request;
      const detailAnswers = !Object.keys(request.questions).length ? {} : mode === "paged_full" && jevLimitEvent(request)
        ? await pageDetails(request) : await send(request, "details");
      selection = details.decode(detailAnswers);
    }
  } catch (failure) {
    if (isLiveStop(failure)) throw failure;
    if (failure instanceof JevLimitError) limitEvent = failure.event;
    else error = failure instanceof TypeError && failure.message === "missing_runtime_waiting_evidence"
      ? failure.message : "runtime_comparison_failed";
  }

  const root = selection?.plan.root;
  const selectedDestination = root ? targetId(root) : null;
  const required = [...retained].flatMap(([id, item]) => item.anchor ? [`${id}:${item.anchor.id}`] : []);
  return {
    mode, selectedRoot: root?.kind ?? null, selectedDestination,
    selectedActions: selection?.plan.issues.map(({ subject, action }) => ({ issueId: subject.id, action: action.kind })) ?? [],
    planRoot: root ?? null, requestMetrics, error, limitEvent, limitGuardPassed: !limitEvent,
    stateChars: Math.max(0, limitEvent?.size.stateChars ?? 0, ...requestMetrics.map(item => item.stateChars)),
    questions: Math.max(0, limitEvent?.size.questions ?? 0, ...requestMetrics.map(item => item.questions)),
    maxChoices: Math.max(0, limitEvent?.size.maxChoices ?? 0, ...requestMetrics.map(item => item.maxChoices)),
    requestCount, latencyMs: performance.now() - started, costUsd,
    missingEvidenceCount: selection ? required.filter(id => !linkedRouteQuotes.has(id)).length : null,
    unassessedWaitingIssueIds: waiting.filter(id => !evaluatedWaiting.has(id)),
    revisitTargetCorrect: scene.expected.destination && selection
      ? root?.kind === "revisit" && selectedDestination === scene.expected.destination : null,
  };
}

type Row = Awaited<ReturnType<typeof runRuntimeMode>> & {
  scene: string; agreesWithFull: boolean | null; expectedBlocked: boolean; ok: boolean;
};
export async function compareRuntimeModes(
  scenes: readonly RuntimeScene[], port?: RuntimeComparisonPort, rows: Row[] = [],
) {
  for (const scene of scenes) {
    const planned = prepareRuntimeScene(scene);
    const full = await runRuntimeMode(scene, planned, "full", port);
    for (const mode of REAL_RUNTIME_MODES) {
      const result = mode === "full" ? full : await runRuntimeMode(scene, planned, mode, port);
      const comparable = full.planRoot !== null && result.planRoot !== null;
      const agreesWithFull = comparable
        ? isDeepStrictEqual(full.planRoot, result.planRoot) && isDeepStrictEqual(full.selectedActions, result.selectedActions)
        : null;
      const expectedBlocked = mode === "full" && scene.exceedsFull;
      const selectedExpected = result.selectedRoot === scene.expected.root &&
        (!scene.expected.destination || result.revisitTargetCorrect) &&
        (!scene.expected.action || result.selectedActions.some(row => row.action === scene.expected.action));
      const ok = expectedBlocked ? result.limitEvent?.exceeded.includes("stateChars") === true && result.requestCount === 0
        : result.limitGuardPassed && !result.error && result.selectedRoot !== null &&
          result.missingEvidenceCount === 0 && !result.unassessedWaitingIssueIds.length &&
          (port !== undefined || (!!selectedExpected && agreesWithFull !== false));
      rows.push({ scene: scene.id, ...result, agreesWithFull, expectedBlocked, ok });
    }
  }
  return rows;
}

type Report = { model: string; partial: boolean; failure: string | null; externalRequests: number; failures: number; rows: readonly Row[] };
function reportFor(rows: readonly Row[], externalRequests: number, failure: string | null = null): Report {
  return { model: JEV_COMPARISON_MODEL, partial: failure !== null, failure, externalRequests, failures: rows.filter(row => !row.ok).length, rows };
}
function reportMarkdown(report: Report) {
  return [
    "# 実ランタイムの Jev 入力方式比較", "",
    `外部リクエスト ${report.externalRequests} 件 / ${report.failures} FAIL`,
    ...(report.partial ? [`途中結果（${report.failure}）`] : []), "",
    "| 場面 | 方式 | stateChars | 設問 | 最大選択肢 | 送信 | 上限内 | ms | USD | 進め方 | 行き先 | full と一致 | 根拠欠落 | 未評価 | 再訪先一致 | 結果 |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- | --- | --- | ---: | ---: | --- | --- |",
    ...report.rows.map(row => `| ${[row.scene, row.mode, row.stateChars, row.questions, row.maxChoices, row.requestCount, row.limitGuardPassed,
      row.latencyMs.toFixed(1), row.costUsd, row.selectedRoot, row.selectedDestination, row.agreesWithFull, row.missingEvidenceCount,
      row.expectedBlocked ? null : row.unassessedWaitingIssueIds.length, row.revisitTargetCorrect,
      row.ok ? row.expectedBlocked ? "上限超過（想定内）" : "OK" : "FAIL"].map(value => value ?? "—").join(" | ")} |`),
    "",
  ].join("\n");
}

async function main(args: string[]) {
  if (args.length === 1 && args[0] === "--offline") {
    const result = reportFor(await compareRuntimeModes(runtimeComparisonScenes()), 0);
    process.stdout.write(`${JSON.stringify(result)}\n\n${reportMarkdown(result)}`);
    return result.failures ? 1 : 0;
  }
  if (args.length !== 3 || args[0] !== "--execute-live" || args[1] !== "--out" || !args[2] || args[2].startsWith("--")) {
    process.stderr.write("Usage: real-runtime-modes-compare.ts --offline | --execute-live --out <dir>\n");
    return 2;
  }
  const outDir = args[2];
  const { openLive, LiveStop } = await import("./live-core.ts");
  const rows: Row[] = [];
  let live: Awaited<ReturnType<typeof openLive>> | undefined;
  function save(failure: string | null = null) {
    const result = reportFor(rows, live?.state.jevPosts ?? 0, failure);
    writeFileSync(join(outDir, "real-runtime-modes.json"), JSON.stringify(result, null, 2), { mode: 0o600 });
    writeFileSync(join(outDir, "real-runtime-modes.md"), reportMarkdown(result), { mode: 0o600 });
    return result.failures;
  }
  try {
    const client = live = await openLive(outDir, { MAX_JEV_POSTS: 48, MAX_JEV_USD: 0.5, MAX_TERRA_POSTS: 0, MAX_TERRA_USD: 0 });
    await compareRuntimeModes(runtimeComparisonScenes(), async (request, stage) => {
      const records: Parameters<typeof client.realJev>[2] = [];
      const nativeStage: Stage = stage.startsWith("details") ? "plan_details" : "plan";
      const answers = await client.realJev(request, nativeStage, records);
      return { answers, costUsd: records[0]?.costUsd ?? null };
    }, rows);
    return save() ? 1 : 0;
  } catch (error) {
    if (!(error instanceof LiveStop)) throw error;
    save(error.message);
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => {
    process.stderr.write("real_runtime_modes_comparison_failed\n");
    process.exitCode = 1;
  });
}
