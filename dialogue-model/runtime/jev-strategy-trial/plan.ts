import { jevChoiceAnswersValid } from "../decision/jev-choice-response.ts";
import type { JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import type { FigureId, PublicTurn } from "../v26/contract.ts";
import type { WorkTarget } from "./attention.ts";
import { narrowComparisonForIssue } from "./comparison.ts";
import type { ComparisonProjection } from "./comparison.ts";
import type { EvidenceIssue, IssueRef, QuoteId } from "./evidence.ts";
import { buildUnavailableRequestChoices, issuePlanId, ORIGINAL_NEXT_TEXT, sameIssue, targetLabel } from "./human-requests.ts";
import type { RecognizedRequests, TrialWorkTarget } from "./human-requests.ts";
import { aiHoldUsed, buildParentCoverageBasis, issueStatus } from "./memory.ts";
import type { IssueAspect, ParentCoverage, TrialAttempt, TrialIssue, TrialMemory, TrialOrigin } from "./memory.ts";
import { buildHumanProposalMenu, buildNamingMenu, currentNamingAgreement } from "./naming.ts";
import type { JudgmentRight, NamingAuthority, NamingChoice } from "./naming.ts";
import { canLeaveBackgroundIssue, choiceSet } from "./options.ts";
import { compactPlanWithEvidence, waitingPlanEvidence } from "./plan-paged.ts";
import type { DetailIssueChoices, RouteIssueChoices, WaitingPlanEvidence } from "./plan-paged.ts";
import { replyQuestions } from "./prestage.ts";
import type { PrestageResult, ReplyDuty } from "./prestage.ts";
import { projectProgressInput } from "./progress.ts";
import type { ProgressFacts } from "./progress.ts";
import type { V38Context } from "./v38-variant.ts";
import type { V42Handover } from "./visual-contract.ts";
import type { ObserveV39Opportunities, V39Opportunities, V39OpportunityRow } from "./v39-contract.ts";
import type { GapLabel } from "./memory.ts";
import { projectV38Judgment } from "./transition-v38.ts";
import { v38AdvanceCriterion } from "./transition-v38.ts";
import type { V38Selection } from "./v38-variant.ts";
import { buildSeverityQuestions } from "./severity-v38.ts";
import type { V38IssueSeverity } from "./severity-v38.ts";

export type PlanStateMode = "legacy" | "compact_with_evidence";

export type PlanInput = Readonly<{
  task: string;
  figures: readonly FigureId[];
  recognition: PrestageResult;
  namingAuthority?: NamingAuthority;
  agreedFixes?: boolean;
  /** Next-version (v38) behaviour only. Absent for v34–v37, whose requests stay byte-identical. */
  v38?: V38Context;
  planStateMode?: PlanStateMode;
  memory: TrialMemory;
  comparison: ComparisonProjection;
  progress: ProgressFacts;
  publicTurns?: readonly PublicTurn[];
  priorPublicTopics?: readonly Extract<TrialWorkTarget, { kind: "public_topic" }>[];
  previousFocus?: FigureId | null;
}>;

export type PlanSubject = EvidenceIssue & Readonly<{
  ref: IssueRef;
  targetUncertain?: true;
  /** Why this issue is open: a gap stated in the conversation, or one the AI noticed and has not said. */
  gap?: Readonly<{ origin: "explicit" | "suspected"; quoteId: QuoteId; aspect: IssueAspect; gapLabel?: GapLabel }>;
}>;
/**
 * The trial removes consulting as a fallback. A refused hold or carry is repaired on the spot. v42 only: a refused AI
 * hold, or a refused AI carry of an issue A recognizes as undetermined, becomes active information gathering instead.
 */
export type Alternative = "repair_now" | "gather";
type AiOrigin = Extract<TrialOrigin, { kind: "ai" }>;
type HumanOrigin = Extract<TrialOrigin, { kind: "human" }>;
type Hold =
  | Readonly<{ kind: "hold"; origin: AiOrigin; ifRefused: Alternative }>
  | Readonly<{ kind: "hold"; origin: HumanOrigin }>;
type Carry = Readonly<{ kind: "carry"; correctBefore?: QuoteId }> & (
  | Readonly<{ origin: AiOrigin; ifRefused: Alternative }>
  | Readonly<{ origin: AiOrigin; ifRefused: "keep_requested_hold"; requestedHold: HumanOrigin }>
  | Readonly<{ origin: HumanOrigin }>
);
export type IssueAction =
  | Readonly<{ kind: "in_progress" | "no_issue" | "unrelated_this_turn" | "repair_now" | "repair_before_revisit" | "consult" }>
  // v42: information gathering on an undetermined issue. It is not a repair and does not disclose a gap.
  | Readonly<{ kind: "gather" }>
  // judgmentRight: v43 only, on a partner-led P5.
  | Readonly<{ kind: "practical"; origin: TrialOrigin; judgmentRight?: JudgmentRight }>
  | Readonly<{ kind: "confirm_request"; quoteId: QuoteId }>
  | Readonly<{ kind: "resolve"; evidence: readonly [QuoteId, ...QuoteId[]] }>
  | Hold | Carry;
type IssueSelection = Readonly<{ subject: PlanSubject; action: IssueAction }>;
export type PlanRoot =
  | Readonly<{ kind: "stay" }>
  | Readonly<{ kind: "advance" | "revisit"; destination: WorkTarget }>
  | Readonly<{ kind: "human"; destination: TrialWorkTarget | null; origin: HumanOrigin }>;
export type Arrival =
  | Readonly<{ kind: "work" }>
  | Readonly<{ kind: "hold"; dependency: "arrival" | "independent"; subject: PlanSubject; action: Hold }>;
export type CloseChoice = "continue" | "consult" | "acknowledge_human";

type RevisitFacts = Readonly<{
  waitingIssueCount: number;
  /** True when the route sent to Jev actually offered an independent return. */
  revisitOpportunity: boolean;
}>;
export type TrialPlan = RevisitFacts & Readonly<{
  root: PlanRoot;
  /** v42: the partner handed the next step to the AI (kept apart from the root and the requests for D). */
  handover?: V42Handover;
  severity?: Readonly<Record<string, V38IssueSeverity>>;
  destinationSubject?: PlanSubject;
  requests: RecognizedRequests;
  issues: readonly IssueSelection[];
  arrival: Arrival | null;
  confirmDirection: boolean;
  replies: readonly ReplyDuty[];
  naming: readonly NamingChoice[];
  parentCoverage: readonly Readonly<{ issueId: string; coverage: ParentCoverage }>[];
  close: CloseChoice;
}>;
export type DecodedPlan = Readonly<{ plan: TrialPlan; frame: string; branch: string; inactive: readonly string[] }>;
type PlanDetails = Readonly<{
  request: JevChoiceInput;
  fullRequest?: JevChoiceInput;
  issueChoices?: DetailIssueChoices;
  waitingEvidence?: WaitingPlanEvidence;
  decode(raw: unknown, observe?: ObserveV39Opportunities): DecodedPlan;
}>;
export type PreparedPlan = PlanDetails & RevisitFacts & Readonly<{
  routeRequest: JevChoiceInput;
  routePaging?: Readonly<{ fullRequest: JevChoiceInput; issueChoices: RouteIssueChoices; waitingEvidence: WaitingPlanEvidence }>;
  prepareDetails(raw: unknown): PlanDetails;
  /**
   * Set when no open gap concerns the current utterance, the partner made no explicit request and no waiting issue is
   * due for a return. Jev is not asked; the turn stays with the replies and the naming decided in the first stage.
   */
  ordinary: DecodedPlan | null;
}>;

function choiceLabels(raw: unknown, questions: JevChoiceInput["questions"]): Record<string, string> {
  const allowed = Object.fromEntries(Object.entries(questions).map(([key, question]) => [key, Object.keys(question.criteria)]));
  if (!jevChoiceAnswersValid(raw, allowed)) throw new TypeError("invalid_v34_plan_response");
  return Object.fromEntries(Object.entries(raw as Record<string, { choice: string }>).map(([key, value]) => [key, value.choice]));
}

const AI = { kind: "ai" } as const;
const STAY = { kind: "stay" } as const;
const ROOT_CRITERIA: Readonly<Record<PlanRoot["kind"], string>> = {
  stay: "今の作業先（または相手が今触れている候補・話題）にとどまり、通常の質問・回答・説明、そろえようとしている問いが同じならその場での修復、または応答が必要な具体の点の判断保留を選ぶ。対象を一図形に絞って共有できているときの実用上の合意（practical）の提案も含む。別の図形を比較の物差しに使う場合や、まだ一度も応答していない相手の説明を受け止めて見比べる場合も含む。",
  advance: "すでに取り組んだ未決が行き詰まったときなどに（試した回数ではなく、state の progressJudgments の actual・continueHere・benefitElsewhere を照らし、実際の共有理解が進んでおらず（no_gain 等）、ここを続ける見込みも薄く、別の対象に進む利益がある、という総合判断で選ぶ。一つの no_gain だけでは選ばない）、一つ以上の未決を持ち越して別の作業へ実際に進む。他の未命名図形へ移る場合と、同じ図形の中で問いや観点が変わる場合がある。まだ一度も応答していない相手の今の手番の話題からいきなり別図形へ移る場合は通常選ばない。",
  revisit: "以前に扱い、いったん離れた論点に戻って作業する。",
  human: "相手の現在の進行の求めに応じる。",
};
const ALTERNATIVES: readonly [Alternative, string][] = [["repair_now", "修復する"]];
const ASPECTS = ["whole", "contrast", "orientation", "naming"] as const;
const REVISIT_GUIDE = "再訪は、以前に扱った同じ論点からいったん離れ、今その論点に戻って作業すること。" +
  "今の作業先を維持するなら stay。今の点で通常どおり進めるか、その場で修復するか、応答したうえで具体の判断の確定を保留するかは別に選ぶ。判断保留は停滞していなくても選べる。相づち、明示的な修復の求め、作業に使う理解への合意、人が求めた保留は、それぞれに沿って扱う。" +
  "別の図形を比較の物差しに使うだけでは作業先は変わらない。同じ図形でも別の論点に取り組むなら別の作業として判断する。未決の点を置き、別の作業を優先して実際に進むのは advance。相手への直接の返答は、どの進め方でも別に維持する。" +
  "直近の公開発話、evidence.quotes の引用、evidence.links と referents の前段判断、progress.issueFacts の trial にある保留・持ち越し・再訪や他の論点での作業を時系列で照らし合わせる。" +
  "保留だけでは離れたかどうかは決まらない。continues は引用と論点の関係で、人が離れていた論点を今取り上げ直した場合にも成立し得る。";

const proposalGuide = "partner_choice は処理上の行き先です。「ほかにする？」と移行を提案しただけでは、公開の場で別の作業に着手したとは確認できません。";

function v38HoldCriterion(selection: V38Selection) {
  const when = selection === "v37"
    ? "対象を一図形に絞れていないか、上位の呼び名に進む確信がまだ持てないときで、相手が新しい見え方や説明を一区切りで出した直後に限ります。食い違いが明示された場合や一致の確認を求められた場合は除きます。"
    : "相手が新しい説明や見立てを一区切りで示した直後で、対象・理解・呼び名について判断が求められているとき、相手が自分から説明を続ければ同じ点の判断がつきそうかを考えます。そう見込める場合に保留を検討します。全く見当がつかない、特定の情報を尋ねる必要がある、食い違いや一致確認が明示された場合は必要な回答や修復を行います。人の求めと実用的な合意はそれぞれの基準で扱います。";
  return when + "同じ論点で AI 主導の保留が未使用（onIssues の aiHoldUsed が false）の場合に限ります。すでに実行していれば、新しい説明があっても同じ論点で再び選びません。";
}

function revisitContext(publicTurns: readonly PublicTurn[], throughTurn: number, v38?: V38Context) {
  const prefix = publicTurns.filter(({ turn }) => turn <= throughTurn);
  const turns = prefix.slice(-8).map(({ turn, speaker, text }) => ({
    turn, speaker, text: text.slice(0, 320), ...(text.length > 320 && { clipped: true }),
  }));
  return { guide: REVISIT_GUIDE + (v38 ? proposalGuide : "") + (v38?.participantV39
    ? "未解決であることに加え、公開のやり取りでその問題から一度離れていることと、今の対象共有や共同命名を進めるためにその点を解消する必要があることを確かめて再訪を選ぶ。離れたかどうかは進行優先や保留の記録の有無では決めず、相手が話題を移した場合や同じ図形の別の論点へ移った場合も公開履歴から判断する。未解決という理由だけで今のやり取りを中断しない。次の図形や論点を選ぶ区切りで、必要な点だけを再び扱う。他の特徴で対象共有ができ、残る違いが妨げにならなければ追及しない。waitingEvidence の context は離れたか判断するための周辺発話であり、すべてが当該論点の発話とは限らない。戻ることを宣言するための操作ではない。" : ""),
    earlierTurnsOmitted: prefix.length - turns.length, turns };
}

function humanOrigin(quoteId: QuoteId, suffix: string): HumanOrigin {
  return { kind: "human", requestId: `${quoteId}:${suffix}`, evidence: [quoteId] };
}

function holdOrigin(requests: RecognizedRequests, subject: PlanSubject): HumanOrigin | null {
  const held = requests.holds.find(hold => hold.kind === "hold" && sameIssue(hold.issue, subject.ref));
  if (held) return humanOrigin(held.quoteId, `hold:${subject.id}`);
  if (requests.direction.kind === "advance" && requests.affectedScope.some(issue => sameIssue(issue, subject.ref))) {
    return humanOrigin(requests.direction.quoteId, "advance");
  }
  return null;
}

function practicalOrigin(requests: RecognizedRequests, subject: PlanSubject): HumanOrigin | null {
  const request = requests.practical?.find(item => sameIssue(item.issue, subject.ref));
  return request ? humanOrigin(request.quoteId, `practical:${subject.id}`) : null;
}

function carryOrigins(
  root: PlanRoot, requests: RecognizedRequests, subject: PlanSubject,
): readonly Readonly<{ label: string; description: string; action: Carry }>[] {
  const hold = holdOrigin(requests, subject);
  if (root.kind === "human" && requests.affectedScope.some(issue => sameIssue(issue, subject.ref))) {
    return [{ label: "requested", description: "人が求めた範囲で未決のまま持ち越す。", action: { kind: "carry", origin: hold ?? root.origin } }];
  }
  if (hold) {
    return [{
      label: "keep_requested_hold", description: "人が求めた保留に沿い、AIがこの移行を加える。移行できない場合も求められた保留は維持する。",
      action: { kind: "carry", origin: AI, ifRefused: "keep_requested_hold", requestedHold: hold },
    }];
  }
  return ALTERNATIVES.map(([ifRefused, description]) => ({
    label: `else_${ifRefused}`, description: `未決のまま持ち越す。置いて進めない場合は同じ論点で${description}。`,
    action: { kind: "carry", origin: AI, ifRefused },
  }));
}

function isDestination(subject: PlanSubject, destination: TrialWorkTarget): boolean {
  switch (destination.kind) {
    case "issue": return subject.id === destination.issueId;
    case "public_topic": return subject.id === destination.topicId;
    case "figure": return subject.figures[0] === destination.figureId &&
      subject.figures.every(figure => figure === destination.figureId);
    case "aspect":
    case "ai_choice":
    case "partner_choice": return false;
  }
}

function advanceTargetLabel(destination: WorkTarget, comparison: ComparisonProjection): string {
  const label = targetLabel(destination);
  if (destination.kind !== "figure") return label;
  const aspects = comparison.figures[destination.figureId] ?? {};
  const observations = Object.values(aspects).flatMap(notes => {
    const observed = notes.find(([, text, status]) => status === undefined && text.length <= 100);
    return observed ? [observed[1]] : [];
  }).slice(0, 2);
  return observations.length ? `${label}（自側の観察 ${observations.join(" ")}）` : label;
}

type ConfiguredAction = Readonly<{
  subject: PlanSubject;
  action: IssueAction;
  basis?: "correction";
}>;
type Row = ReturnType<typeof choiceSet<ConfiguredAction>>;
type BasisFields = { correction: string };
type Branch = Readonly<{
  root: PlanRoot;
  destinationSubject?: PlanSubject;
  source?: string;
  rows: readonly Readonly<{ subject: PlanSubject; field: string }>[];
  arrival?: Readonly<{ field: string; menu: ReturnType<typeof choiceSet<Arrival | null>> }>;
}>;

// The route pages collectively present the eligible destinations, including candidates
// eliminated before the final comparison. Only the chosen branch's details are active.
function opportunities(branches: ReadonlyMap<string, Branch>, chosen: Branch, source: ConfiguredAction | null,
  rows: ReadonlyMap<string, Row>, memory: TrialMemory): V39Opportunities {
  const destinations = new Set<string>();
  let noDestinationOffered = false, routeCarryOffered = false;
  for (const { root, source, rows: ordinary } of branches.values()) {
    if (root.kind === "stay") continue;
    if (!root.destination) { noDestinationOffered = true; continue; }
    destinations.add(JSON.stringify(root.destination));
    if (source || ordinary.some(({ field }) =>
      Object.values(rows.get(field)!.byLabel).some(({ action }) => action.kind === "carry"))) routeCarryOffered = true;
  }

  const offered = new Map<string, V39OpportunityRow>();
  const seen = new Set<string>();
  function add(row: V39OpportunityRow["row"], dependency: V39OpportunityRow["dependency"],
    { subject, action }: ConfiguredAction) {
    if (action.kind !== "hold" && action.kind !== "carry") return;
    const origin = action.origin.kind;
    if (origin === "ai" && !("ifRefused" in action)) return;
    const id = subject.id;
    // The same carry can be offered both as a mandatory source and in an ordinary
    // row, with or without a correction. Count it once, retaining the source row.
    const choice = JSON.stringify([id, dependency, origin, action.kind]);
    if (seen.has(choice)) return;
    seen.add(choice);
    const key = JSON.stringify([id, dependency, origin, row]);
    const prior = offered.get(key);
    const issue = memory.issues.find(issue => issue.id === id);
    offered.set(key, {
      issueId: id, dependency, row, origin, aiHoldUsed: issue ? aiHoldUsed(issue) : false,
      holdOffered: action.kind === "hold" || !!prior?.holdOffered,
      carryOffered: action.kind === "carry" || !!prior?.carryOffered,
    });
  }
  if (chosen.source) {
    for (const option of Object.values(rows.get(chosen.source)!.byLabel)) add("source", "issue", option);
  }
  for (const { field, subject } of chosen.rows) {
    if (subject === source?.subject) continue;
    for (const option of Object.values(rows.get(field)!.byLabel)) add("ordinary", "issue", option);
  }
  if (chosen.arrival) {
    for (const option of Object.values(chosen.arrival.menu.byLabel)) {
      if (option?.kind === "hold") add("arrival", option.dependency, option);
    }
  }
  return { routeCarryOffered, destinationCount: destinations.size, noDestinationOffered, rows: [...offered.values()] };
}

const ATTEMPT_LABELS = {
  in_progress: "継続", repair_now: "修復", consult: "相談", practical: "実用上の合意提案", revisit: "再訪", gather: "情報収集",
} as const;

function attemptLabel(attempt: TrialAttempt): string {
  if (attempt.kind === "observation") return "";
  if (attempt.kind === "hold") return attempt.origin.kind === "ai" ? "AI主導の保留" : "相手が求めた保留";
  if (attempt.kind === "carry") return attempt.origin.kind === "ai" ? "AIの持ち越し" : "相手が求めた持ち越し";
  return ATTEMPT_LABELS[attempt.kind];
}

/** What was tried on an open issue and how far it went, in one line, with the facts a hold choice depends on. */
function onIssueFact(subject: PlanSubject, issue: TrialIssue | undefined, involvedNow: boolean) {
  const byLabel = new Map<string, number[]>();
  for (const attempt of issue?.attempts ?? []) {
    const label = attemptLabel(attempt);
    if (label) byLabel.set(label, [...(byLabel.get(label) ?? []), attempt.turn]);
  }
  const tried = [...byLabel].map(([label, turns]) => `${label}${turns.length}回（手番${turns.join("・")}）`);
  return {
    id: subject.id,
    figures: subject.figures,
    ...(subject.gap && { gap: { origin: subject.gap.origin, quoteId: subject.gap.quoteId } }),
    ...(issue?.gap?.publiclyDisclosedTurn !== undefined && { publiclyRaisedTurn: issue.gap.publiclyDisclosedTurn }),
    involvedNow,
    progress: tried.length ? `これまでに${tried.join("、")}。` : "まだ何も試していない。",
    aiHoldUsed: issue ? aiHoldUsed(issue) : false,
  };
}

const COMPACT_ABOVE = 32_000;

type FactRow = Readonly<{ issue: Readonly<{ kind: string; id: string }>; trial: Readonly<Record<string, unknown>> | null }>;

/**
 * The milestone summary of a waiting issue: how much was tried and where, without each attempt's evidence and questions,
 * and without the fields that are empty. Absent means empty or null.
 */
function lightRow(row: FactRow) {
  const { issue, trial, ...rest } = row as FactRow & Record<string, unknown>;
  const kept = Object.fromEntries(Object.entries(rest).filter(([, value]) => !(Array.isArray(value) && value.length === 0)));
  const { attempts: _attempts, recentAttemptIds, otherWorkSinceLast, ...milestones } = (trial ?? {}) as Record<string, unknown>;
  const present = Object.fromEntries(Object.entries(milestones).filter(([key, value]) => value !== null && key !== "issueId"));
  const other = otherWorkSinceLast as { count: number } | undefined;
  return {
    issue, ...kept,
    trial: { ...present, ...(Array.isArray(recentAttemptIds) && recentAttemptIds.length && { recentAttemptIds }), ...(other && other.count > 0 && { otherWorkSinceLast }) },
  };
}

/**
 * A long record can pass the wire limit on the state. This writes the same facts more compactly, in two steps, only as far
 * as needed: closed issues leave the progress facts, the per-issue assessed list is grouped by the quotes it covers, and
 * waiting issues keep their counts and milestones without the attempts. The caller's failure on a state that is still over
 * the limit is unchanged.
 */
function compactState<State extends { relationAssessment: unknown; progress: { issueFacts: readonly FactRow[] } }>(
  state: State, subjects: readonly PlanSubject[], resolved: readonly PlanSubject[], waiting: readonly PlanSubject[],
) {
  const unchanged = { state, compacted: false, detailProgress: (_: readonly string[]) => state.progress };
  if (JSON.stringify(state).length <= COMPACT_ABOVE) return unchanged;
  const open = new Set([...subjects, ...resolved].map(subject => subject.id));
  const waitingIds = new Set(waiting.map(subject => subject.id));
  const assessment = state.relationAssessment as { status: string; assessed?: readonly { issue: { kind: string; id: string }; quoteId: string }[] };
  const grouped = assessment.status === "ok" && assessment.assessed ? (() => {
    const byIssue = new Map<string, string[]>();
    for (const { issue, quoteId } of assessment.assessed) byIssue.set(`${issue.kind}:${issue.id}`, [...(byIssue.get(`${issue.kind}:${issue.id}`) ?? []), quoteId]);
    const byQuotes = new Map<string, { quoteIds: string[]; issues: string[] }>();
    for (const [issue, quoteIds] of byIssue) {
      const key = JSON.stringify(quoteIds);
      byQuotes.set(key, { quoteIds, issues: [...(byQuotes.get(key)?.issues ?? []), issue] });
    }
    return { status: "ok", assessedGroups: [...byQuotes.values()] };
  })() : assessment;
  const facts = (light: boolean) => state.progress.issueFacts.filter(row => row.issue.kind !== "existing" || open.has(row.issue.id))
    .map(row => light && row.issue.kind === "existing" && waitingIds.has(row.issue.id) ? lightRow(row) : row);
  const step = (light: boolean): State => ({ ...state, relationAssessment: grouped, progress: { ...state.progress, issueFacts: facts(light) } });
  const first = step(false);
  const compact = JSON.stringify(first).length <= COMPACT_ABOVE ? first : step(true);
  return {
    state: compact, compacted: true,
    // The detail stage works the issues in front of it: the route's assessment is not needed there, and the facts of issues
    // that are only waiting stay in `onIssues`.
    detailProgress: (worked: readonly string[]) => ({
      ...compact.progress,
      issueFacts: compact.progress.issueFacts.filter(row => row.issue.kind !== "existing" || worked.includes(row.issue.id) || resolved.some(subject => subject.id === row.issue.id)),
    }),
  };
}

export function preparePlan(input: PlanInput): PreparedPlan {
  const { recognition, memory, figures } = input;
  const participantV39 = input.v38?.participantV39 === true;
  const { evidence } = recognition;
  const normal = recognition.status === "ok" ? recognition : null;
  const ledger = normal?.namingLedger ?? memory.naming;
  const resolvedNow = new Map((normal?.resolutions ?? []).map(row => [row.issueId, row.resolution]));
  const coveredNow = new Set((normal?.parentCoverage ?? []).map(row => row.issueId));
  const memoryIssue = (id: string) => memory.issues.find(row => row.id === id);
  // Closing by public evidence and by an agreed upper-level name are separate reasons; neither leaves an open gap.
  const closedExisting = (id: string) => resolvedNow.has(id) || coveredNow.has(id) || (() => {
    const issue = memoryIssue(id);
    return !!issue && issueStatus(issue, ledger) !== "open";
  })();
  const resolvedSubjects: PlanSubject[] = evidence.existingIssues.filter(issue => resolvedNow.has(issue.id))
    .map(issue => ({ ...issue, ref: { kind: "existing", id: issue.id } as const }));
  const subjects: PlanSubject[] = [
    ...evidence.existingIssues.filter(issue => !closedExisting(issue.id)).map((issue): PlanSubject => {
      const gap = memoryIssue(issue.id)?.gap;
      return {
        ...issue, ref: { kind: "existing", id: issue.id } as const,
        ...(input.v38 && gap?.targetUncertain && { targetUncertain: true }),
        ...(gap && { gap: { origin: gap.origin, quoteId: gap.quoteId, aspect: gap.aspect,
          ...(input.v38 && gap.gapLabel && { gapLabel: gap.gapLabel }) } }),
      };
    }),
    ...(normal?.newIssues ?? []).map((local): PlanSubject => {
      const ref = { kind: "local", id: local.id } as const;
      return {
        id: issuePlanId(ref, evidence.throughTurn),
        point: evidence.quotes[local.quoteId]!.text,
        evidence: local.evidence,
        figures: local.figures ?? [],
        ...(local.figures === null && { targetUncertain: true } as const),
        ref,
        gap: { origin: local.gap, quoteId: local.quoteId, aspect: local.aspect,
          ...(input.v38 && local.gapLabel && { gapLabel: local.gapLabel }) },
      };
    }),
  ];
  // An existing open issue the current utterance does not touch is waiting in the background.
  const involvedSubjects = subjects.filter(subject => !normal || subject.ref.kind === "local" ||
    (input.v38 && (normal.requests.holds.some(item => sameIssue(item.issue, subject.ref)) ||
      normal.requests.affectedScope.some(issue => sameIssue(issue, subject.ref)))) ||
    normal.requests.practical?.some(item => sameIssue(item.issue, subject.ref)) ||
    !canLeaveBackgroundIssue(normal.relations, subject.id, evidence.currentHuman));
  const involvedSet = new Set(involvedSubjects);
  const involved = (subject: PlanSubject) => involvedSet.has(subject);
  const waiting = subjects.filter(subject => subject.ref.kind === "existing" && !involved(subject));
  const latestAiTurn = evidence.latestAi ? evidence.quotes[evidence.latestAi]?.turn ?? 0 : 0;
  const settledNow = !!normal && (normal.resolutions.length > 0 || normal.parentCoverage.length > 0 ||
    normal.naming.some(choice => choice.kind === "agree"));
  const settledJustBefore = latestAiTurn > 0 && (
    memory.naming.agreements.some(agreement => agreement.turn === latestAiTurn) ||
    memory.issues.some(issue => issue.resolution?.turn === latestAiTurn));
  const requestedNext = participantV39 && normal?.requests.direction.kind === "advance" &&
    (normal.requests.direction.requestedWork.kind === "delegate_to_ai" || normal.requests.direction.requestedWork.kind === "unspecified");
  const atBoundary = !involvedSubjects.length && (settledNow || settledJustBefore || requestedNext);
  const named = new Set(figures.filter(id => currentNamingAgreement(ledger, id)));
  // Jev has already decided which human offers to adopt. They have not been
  // published yet, so the naming ledger alone cannot tell the planner about them.
  const pendingAdoptions = input.v38 ? normal?.naming.flatMap(choice =>
    choice.kind === "adopt_human_proposal" && choice.source?.figureId && choice.source.span
      ? [{ figureId: choice.source.figureId, quoteId: choice.quoteId, mode: choice.mode }] : []) ?? [] : [];
  // Moving within a figure needs a figure the issue is already about. An issue spread over candidates has none.
  const aspectTargets = [...new Map(subjects.filter(subject => subject.figures.length === 1 && subject.gap).flatMap(subject =>
    ASPECTS.filter(aspect => aspect !== subject.gap!.aspect).map(aspect => {
      const target = { kind: "aspect", figureId: subject.figures[0], aspect } as const;
      return [JSON.stringify(target), target] as const;
    }))).values()];
  const work: WorkTarget[] = [
    ...figures.filter(id => !named.has(id)).map(figureId => ({ kind: "figure", figureId } as const)),
    ...aspectTargets,
    ...subjects.map(({ id }) => ({ kind: "issue", issueId: id } as const)),
    { kind: "partner_choice" },
  ];
  const questions: JevChoiceInput["questions"] = {};
  const detailFields = new Set<string>();
  function addDetail(field: string, question: JevChoiceInput["questions"][string]) {
    questions[field] = question;
    detailFields.add(field);
  }
  const rows = new Map<string, Row>();
  const basisFields = new Map<string, BasisFields>();
  const corrections = Object.values(evidence.quotes).flatMap(quote => quote?.speaker === "ai" ? [quote.id] : []);
  const subjectsWithCorrection = new Set<PlanSubject>();
  const fallback = normal ? null : buildUnavailableRequestChoices(evidence);
  const replies = normal ? null : replyQuestions(evidence, input.v38);
  if (fallback) questions.request_frame = fallback.question;
  if (replies) Object.assign(questions, replies.questions);

  function carryOptions(subject: PlanSubject, root: PlanRoot, requests: RecognizedRequests): [string, string, ConfiguredAction][] {
    return carryOrigins(root, requests, subject).flatMap(({ label, description, action }) => {
      const prefix = `carry_${label}`;
      const options: [string, string, ConfiguredAction][] = [[prefix, description, { subject, action }]];
      if (corrections.length && !holdOrigin(requests, subject)) {
        subjectsWithCorrection.add(subject);
        options.push(
          [`${prefix}_correct`, `先に以前の公開説明を短く訂正し、その点を${description} 訂正箇所は correction_basis 欄で選ぶ。`, { subject, action, basis: "correction" }],
        );
      }
      return options;
    });
  }

  const rootCriteria = input.v38 ? {
    ...ROOT_CRITERIA,
    stay: ROOT_CRITERIA.stay + "今の同定のための比較は、何枚と見比べても stay に含みます。",
    advance: v38AdvanceCriterion(input.v38.variant),
    ...(participantV39 && { revisit: "未解決の問題から公開のやり取りで一度離れ、今の対象共有や共同命名のためにその点の解消が必要になった場合に、図形や論点を選ぶ区切りで戻る。進行優先の記録は前提にしない。" }),
  } : ROOT_CRITERIA;
  const P1 = input.v38
    ? "同じ点を解くために、必要な回答・説明・訂正・確認を使い分けて修復を続けます。説明を終えるたびに確認を足さず、伝わらなかった聞き方は変えます。一致の確認を求められたら答えます。食い違いが明示された場合も、対象を一図形に絞って共有し、残る細部の違いを許容して実用上の合意（practical）で進める場合を除き、ここを選びます。"
    : "この点のズレや迷いを解消するため、今ここで確認質問・訂正・言い換え・再説明を行う。そろえようとしている問いが同じならここにとどまる。食い違いが明示された場合も、双方で対象を一図形に絞って共有できており、残る細部の違いを許容して実用上の合意（practical）で進める場合を除き、ここを選ぶ。一致するかの確認を求められている場合もここを選ぶ。";
  const holdCriterion = input.v38 ? v38HoldCriterion(input.v38.variant.selection) : "";
  const P3 = input.v38
    ? holdCriterion + "具体的に聞かれたことには先に答えます。保留する点では相手の示した説明や見立てに短く反応し、同定・一致・採用の結論、確認の質問、補足の催促は避けます。"
    : "対象を一図形に絞れていないか、上位の呼び名に進む確信がまだ持てないとき。会話上で食い違いが明示された場合や一致の確認を求められた場合を除き、相手が示した説明・候補・見立てには反応し、見比べ中・考え中の様子を見せつつ、一致・不一致・採用の結論や確認質問・補足催促はせず、まだ決めきれない言いさしで話を続ける。同じ論点で AI 主導の保留が未使用（onIssues の aiHoldUsed が false）で、相手が新しい見え方や説明を一区切りで出した直後に限る。直接質問があるときは事実で短く答えたうえで全体の結論を保留する。";
  const P5 = participantV39
    ? "双方が対象を1図形に絞って共有できており、残る見え方や細部の違いをすべて解消しなくても呼び名を共有して進められるときに選ぶ。違いの修復より命名の達成を優先する。名前の提案・採用・合意は命名欄に従い、合意済みなら確認を求め直さない。先に判断保留を試す必要はない。"
    : "双方が対象を1図形に絞って共有できており、残る細部の違いが呼び名を決める妨げにならないとき、その違いを認めて作業に足りる呼び名を提案する。すでに呼び名がある場合は、その名で作業を進めてよいか確かめる。先に判断保留を試す必要はない。";

  function issueRow(subject: PlanSubject, root: PlanRoot, requests: RecognizedRequests, field: string, instruction: string) {
    const hold = holdOrigin(requests, subject);
    const canProposePractical = subject.figures.length === 1 && !subject.targetUncertain;
    const requestedPractical = canProposePractical ? practicalOrigin(requests, subject) : null;
    const alternatives: [string, string, ConfiguredAction][] = [];
    const add = (label: string, text: string, action: ConfiguredAction["action"], basis?: ConfiguredAction["basis"]) =>
      alternatives.push([label, text, { subject, action, basis }]);
    if (hold) {
      add("keep_requested_hold", "この点は相手が求めた範囲で未決のまま保つ。", { kind: "hold", origin: hold });
      if (requestedPractical) {
        add("practical", P5, { kind: "practical", origin: requestedPractical });
      }
    } else if (!involved(subject)) {
      add("unrelated_this_turn", "この手番と無関係の背景の論点。以前の状態を保つ。", { kind: "unrelated_this_turn" });
    } else {
      if (root.kind === "revisit" && !participantV39) {
        add("repair_before_revisit", "再訪の前に、この点のズレや迷いを短く解消する。" + (input.v38 ? P1 : ""), { kind: "repair_before_revisit" });
      } else {
        add("repair_now", P1, { kind: "repair_now" });
      }
      add("hold", P3, { kind: "hold", origin: AI, ifRefused: "repair_now" });
      if (canProposePractical) {
        add("practical", P5, { kind: "practical", origin: requestedPractical ?? AI });
      }
      const uncertain = requests.holds.find(item => item.kind === "uncertain" && sameIssue(item.issue, subject.ref));
      if (uncertain && !participantV39) {
        add("confirm_request", "この論点を置くよう求めているか、相手に範囲を短く確認する。", { kind: "confirm_request", quoteId: uncertain.quoteId });
      }
    }
    if (root.kind !== "stay" && root.destination && !isDestination(subject, root.destination) &&
        (involved(subject) || (root.kind === "human" && requests.affectedScope.some(issue => sameIssue(issue, subject.ref))))) {
      alternatives.push(...carryOptions(subject, root, requests));
    }
    const menu = choiceSet(instruction, alternatives);
    rows.set(field, menu);
    addDetail(field, menu.question);
  }

  function layout(prefix: string, requests: RecognizedRequests, premise: string) {
    const rootField = `${prefix}turn_plan`;
    const branches = new Map<string, Branch>();
    const byStrategy = new Map<PlanRoot["kind"], [string, string, Branch][]>();
    const destinationFields = new Map<string, string>();
    const destinationCriteria: Record<string, Readonly<Record<string, string>>> = {};
    const destinationField = (kind: Exclude<PlanRoot["kind"], "stay">) => `${prefix}${kind}_destination`;
    function branchCondition(root: PlanRoot, key: string, shared: boolean): string {
      const field = shared ? "request_frame に対応する turn_plan" : rootField;
      if (root.kind === "stay") return `${field} で stay を選んだ場合`;
      const destination = shared ? `${root.kind}_destination` : destinationField(root.kind);
      return `${field} で ${root.kind}、対応する ${destination} で ${key} を選んだ場合`;
    }
    function branch(key: string, description: string, root: PlanRoot, sources: readonly PlanSubject[] = []) {
      const name = `${prefix}${key}`;
      const conditional = `${premise}${branchCondition(root, key, false)}の欄です。`;
      const destination = root.kind === "stay" ? null : root.destination;
      const destinationSubject = destination?.kind === "issue" || destination?.kind === "public_topic"
        ? subjects.find(subject => isDestination(subject, destination)) : undefined;
      const source = sources.length ? `source_${name}` : undefined;
      if (source) {
        const menu = choiceSet(`${conditional} 少なくとも一つ、未決のまま同じ行き先へ持ち越す起点と代替を選んでください。`,
          sources.flatMap(subject => carryOptions(subject, root, requests).map(([label, text, action]) =>
            [`s${subjects.indexOf(subject)}_${label}`, `${subject.id}。 ${text}`, action] as const)));
        rows.set(source, menu);
        addDetail(source, menu.question);
      }
      const ordinaryRows = subjects.flatMap((subject, index) => {
        if ((source && sources.length === 1 && sources[0] === subject) || subject === destinationSubject) return [];
        const protectedRow = !!holdOrigin(requests, subject);
        const field = `row_${key}_${index}${fallback && protectedRow ? "_protected" : ""}`;
        const when = fallback
          ? `${branchCondition(root, key, true)}で、${subject.id} の保留の求めを${protectedRow ? "認めた" : "認めなかった"}とき。`
          : conditional;
        if (!rows.has(field)) {
          issueRow(subject, root, requests, field, `${when} ${subject.id} の扱いを選んでください。${source ? " この論点が必須起点なら、この欄の回答は実行に使われません。" : ""}`);
        }
        return [{ subject, field }];
      });
      let arrival: Branch["arrival"];
      if (destination && destination.kind !== "partner_choice" && destination.kind !== "ai_choice" &&
          !(participantV39 && root.kind === "revisit")) {
        const subject = destinationSubject;
        const field = `at_${key}`;
        const at: [string, string, Arrival | null][] = [
          ["no_extra_adjustment", "直接の回答や決めた作業以外に、着地の調整は追加しない。", null],
          ["on_arrival_work", "実際に着いた場合にだけ、その点を調べ始める。", { kind: "work" }],
        ];
        if (subject) {
          const origin = holdOrigin(requests, subject);
          if (origin) {
            at.splice(0, at.length, ["keep_requested_hold", "この点についても相手が求めた保留を維持する。移行の有無に依存しない。", { kind: "hold", dependency: "independent", subject, action: { kind: "hold", origin } }]);
          } else {
            for (const [dependency, label, text] of [
              ["arrival", "on_arrival", "この枝の着地が実行された場合だけ着地の論点を"],
              ["independent", "independent", "着地がなくてもこの手番で独立にこの論点を"],
            ] as const) {
              for (const [ifRefused, description] of ALTERNATIVES) {
                at.push([`${label}_hold_else_${ifRefused}`, `${text}保留する。保留できない場合は同じ点で${description}。${holdCriterion}`, {
                  kind: "hold", subject, dependency, action: { kind: "hold", origin: AI, ifRefused },
                }]);
              }
            }
          }
        }
        const when = fallback ? `${branchCondition(root, key, true)}。` : conditional;
        const menu = choiceSet(`${when} ${targetLabel(destination)} での追加の扱いを選んでください。`, at);
        addDetail(field, menu.question);
        arrival = { field, menu };
      }
      const value: Branch = { root, destinationSubject, source, rows: ordinaryRows, arrival };
      branches.set(key, value);
      const options = byStrategy.get(root.kind) ?? [];
      options.push([key, description, value]);
      byStrategy.set(root.kind, options);
    }
    const direction = requests.direction;
    const nextPlan = (input.v38?.combo?.next ?? ORIGINAL_NEXT_TEXT).plan;
    if (direction.kind === "advance") {
      const origin = humanOrigin(direction.quoteId, "advance");
      const requested = direction.requestedWork;
      // An explicit destination or revisit may still name a settled figure. Delegation
      // asks us to pick a different one, including when the preceding name was only pending.
      const focus = input.previousFocus ?? normal?.attention.center;
      const eligible = figures.filter(id => !named.has(id) && id !== focus && !pendingAdoptions.some(row => row.figureId === id));
      const delegated: (TrialWorkTarget | null)[] = input.v38?.participantV39
        ? eligible.length ? [{ kind: "ai_choice", figures: eligible }] : []
        : input.v38
        ? eligible.map(figureId => ({ kind: "figure", figureId }))
        : [
          ...figures.map(figureId => ({ kind: "figure", figureId } as const)),
          ...subjects.filter(subject => !holdOrigin(requests, subject)).map(({ id }) => ({ kind: "issue", issueId: id } as const)),
        ];
      const destinations = requested.kind === "specified" ? [requested.destination] :
        requested.kind === "delegate_to_ai" && delegated.length ? delegated :
        input.v38 && requested.kind === "unspecified" ? [null, ...delegated] : [null];
      destinations.forEach((destination, index) => branch(`human_${index}`,
        destination ? `相手の現在の求めに応じて ${targetLabel(destination)} へ。` :
          requested.kind === "human_selects_next" ? "相手が自分で次を選ぶという求めを受け止めて待つ。" :
          input.v38 && delegated.length ? input.v38.participantV39
            ? "選択を任されたか確認しないと進められない場合だけ確認する。"
            : nextPlan.noDestination :
          "移るという求めを受け止め、行き先を決めつけずに確認する。",
        { kind: "human", destination, origin }));
      if (participantV39 && atBoundary && (requested.kind === "delegate_to_ai" || requested.kind === "unspecified")) {
        work.forEach((destination, index) => {
          if (destination.kind === "issue" && waiting.some(subject => subject.id === destination.issueId)) {
            branch(`revisit_${index}`, `次の図形や論点を選ぶ場面で、今の対象共有や共同命名の妨げとして残った ${targetLabel(destination)} を再び扱う。`, { kind: "revisit", destination });
          }
        });
      }
    } else {
      branch("stay", rootCriteria.stay, STAY);
      // What this turn is already about is stay, not a place to move to: its own issues and the figures they concern.
      const involvedFigures = new Set(involvedSubjects.flatMap(subject => subject.figures));
      const newFigures = input.v38?.participantV39
        ? figures.filter(id => !named.has(id) && !involvedFigures.has(id) &&
          id !== (input.previousFocus ?? normal?.attention.center) && !pendingAdoptions.some(row => row.figureId === id))
        : [];
      if (direction.kind !== "close") work.forEach((candidate, index) => {
        // Collapse individual new figures to one self-selection option. Keep all other
        // branch indices and explicit issue/aspect destinations for repair/revisit.
        let destination = candidate;
        if (input.v38?.participantV39 && candidate.kind === "figure") {
          if (candidate.figureId !== newFigures[0]) return;
          destination = { kind: "ai_choice", figures: newFigures };
        }
        if (destination.kind === "figure" && involvedFigures.has(destination.figureId)) return;
        const involvedIssue = destination.kind === "issue" && involvedSubjects.some(subject => subject.id === destination.issueId);
        if (destination.kind === "issue" && subjects.some(subject =>
          subject.id === destination.issueId && holdOrigin(requests, subject))) return;
        // Leaving a question about the same figure carries over that figure's own issue, not unrelated ones.
        const sources = involvedSubjects.filter(subject => destination.kind === "aspect"
          ? subject.figures.length === 1 && subject.figures[0] === destination.figureId && !!subject.gap && subject.gap.aspect !== destination.aspect
          : !isDestination(subject, destination));
        if (sources.length && !involvedIssue) {
          const description = input.v38 && destination.kind === "partner_choice"
            ? "一つ以上の未決を残して次の作業を相手に選ぶよう促す場合も、移行として partner_choice を選ぶ。提案だけで別の作業に着手したとは扱わない。"
            : destination.kind === "ai_choice"
              ? "一つ以上の未決を残して別の未命名図形へ実際に進む。どの図形にするかはTerraが選ぶ。"
              : `一つ以上の未決を残し ${advanceTargetLabel(destination, input.comparison)} へ実際に進む。進行優先。`;
          branch(`advance_${index}`, description, { kind: "advance", destination }, sources);
        }
        if (atBoundary && destination.kind === "issue" && waiting.some(subject => subject.id === destination.issueId)) {
          branch(`revisit_${index}`, `以前に扱ってからいったん離れた ${targetLabel(destination)} に戻り、解消に取り組む。`, { kind: "revisit", destination });
        }
      });
    }
    const revisitInstruction = " 継続と再訪は state の revisitContext.guide と公開発話を参照して判断する。";
    questions[rootField] = choiceSet(
      `${premise} この手番の進め方を一つ選ぶ。方略ごとの行き先は state の rootDestinations.${rootField} を参照する。判断保留は未決の具体の点に応じつつ判断を置く場合。相手への直接の返答は別に維持する。行き先とその先の条件付き欄は、それぞれその仮定に沿って答える。${byStrategy.has("revisit") ? revisitInstruction : ""}${input.v38 ? proposalGuide : ""}`,
      [...byStrategy.keys()].map(kind => [kind, rootCriteria[kind], kind]),
    ).question;
    for (const [kind, options] of byStrategy) {
      if (kind === "stay") continue;
      const field = destinationField(kind);
      let guidance = kind === "revisit" ? revisitInstruction : "";
      if (input.v38 && kind === "human" && direction.kind === "advance" && direction.requestedWork.kind === "unspecified") {
        const hasCandidates = options.some(([, , branch]) => branch.root.kind === "human" && branch.root.destination);
        guidance = input.v38.participantV39
          ? hasCandidates
            ? "直近のやり取りから次の候補を求められているなら、Terraが選ぶ方を選ぶ。選択を任されたか本当に不明なら確認する。"
            : "次の未命名図形の候補がなければ、相手と今後の進め方を確認する。"
          : hasCandidates ? nextPlan.withCandidates : nextPlan.withoutCandidates;
      }
      questions[field] = choiceSet(
        `${premise}${rootField} で ${kind} を選んだ場合の行き先を一つ選ぶ。${guidance}`,
        options,
      ).question;
      destinationFields.set(kind, field);
      destinationCriteria[kind] = questions[field].criteria;
    }
    return { rootField, destinationFields, destinationCriteria, branches };
  }

  // Quotes with the same protected scope share a layout. The exact request citation is bound at decode time.
  const frames = new Map<string, ReturnType<typeof layout>>();
  const byScope = new Map<string, ReturnType<typeof layout>>();
  for (const [frame, requests] of Object.entries(fallback?.byLabel ?? { recognized: normal!.requests })) {
    const scope = requests.holds[0]?.issue.id ?? "";
    let table = byScope.get(scope);
    if (!table) {
      const prefix = normal ? "" : scope ? `frame_${byScope.size}_` : "frame_open_";
      const premise = normal ? "" : scope ?
        `request_frame が論点 ${scope} の保留の求めを指す場合。` :
        "request_frame が依頼なし、または判断できない場合。他の論点の独立の扱いは選べる。";
      table = layout(prefix, requests, premise);
      byScope.set(scope, table);
    }
    frames.set(frame, table);
  }
  const destinations = [...new Map([...byScope.values()].flatMap(({ branches }) => [...branches.values()].flatMap(({ root }) =>
    root.kind !== "stay" && root.destination ? [[JSON.stringify(root.destination), root.destination] as const] : [],
  ))).values()];

  for (const [index, subject] of subjects.entries()) {
    const correction = `correction_basis_${index}`;
    basisFields.set(subject.id, { correction });
    if (subjectsWithCorrection.has(subject)) {
      addDetail(correction, choiceSet(
        `${subject.id} を短い訂正の後で持ち越す場合、訂正する以前の自分の公開説明を選ぶ。`,
        corrections.map(id => [id, id, id]),
      ).question);
    }
  }

  // When the first stage failed, nobody has judged naming or coverage by an upper-level name yet. Keep both here so that
  // the chance to record an agreement ("はい、山でいいです") is not lost with the first stage.
  const namingRows = normal ? [] : buildNamingMenu({ evidence, figures, ledger: memory.naming, namingAuthority: input.namingAuthority,
    ...(input.agreedFixes && { agreedFixes: true, publicTurns: input.publicTurns }),
    ...(participantV39 && { participantV39: true }) });
  const humanProposals = !normal && input.agreedFixes ? buildHumanProposalMenu(evidence, memory.naming, participantV39) : null;
  namingRows.forEach(({ figureId, criteria }, index) => {
    questions[`naming_${index}`] = { type: "choice", instructions: `${figureId} の命名を論点の解消や移行から独立に判断する。` +
      (participantV39 ? "共同命名に十分な対象共有や、既存の案への受諾・撤回の公開根拠を判断する。名前を提案するタイミングや発話はTerraに委ねる。agree・retractもTerraが発話とともに申告するまで台帳には確定しない。" : ""), criteria };
  });
  Object.assign(questions, humanProposals?.questions);
  const coverageRows = normal ? [] : subjects.flatMap((subject, index) => {
    const parents = subject.ref.kind === "existing" && buildParentCoverageBasis(memory.naming, subject.figures);
    if (!parents) return [];
    const field = `parent_coverage_${index}`;
    questions[field] = {
      type: "choice",
      instructions: `${subject.id} は上位の名前の合意により、解消とは別に、今後この点を追及しなくても作業できますか。`,
      criteria: { keep_open: "この点を別に扱う余地を残す。", covered: "現在の上位の合意で作業できる。追及不要として記録する。" },
    };
    return [{ subject, parents, field }];
  });
  const close = choiceSet<CloseChoice>("論点の扱いとは独立して、終わり方を選ぶ。これは対話での相談・受け止めで、課題を閉じる操作ではない。",
    normal?.requests.direction.kind === "close" ?
      [["acknowledge_human", "相手が求めた終了を受け止める。独立の直接回答は先に答える。", "acknowledge_human"]] :
      [["continue", "終了の相談は加えない。", "continue"], ["consult", "必要な扱い・返答のあと、終えてよいかを相談する。", "consult"]]);
  if (!participantV39) questions.close = close.question;
  if (!participantV39 && (normal?.requests.direction.kind === "uncertain" || fallback)) {
    questions.confirm_direction = {
      type: "choice",
      instructions: "進行の求めがあるか判断できない場合にだけ、進行の確認を加えるか判断する。他の論点の扱いは独立です。",
      criteria: { no: "公開発話にそのまま応じる。", yes: "進行について何を求めているか短く確かめる。" },
    };
  }

  const revisitFacts: RevisitFacts = {
    waitingIssueCount: waiting.length,
    revisitOpportunity: [...byScope.values()].some(({ destinationFields }) => destinationFields.has("revisit")),
  };
  const referents = normal?.referents ?? { status: "unavailable" } as const;
  const projected = projectProgressInput(input.progress, evidence, input.publicTurns ?? [], referents, input.v38);
  const fullState = {
    task: input.task,
    figures,
    evidence: { ...evidence, quotes: projected.quotes },
    subjects,
    ...revisitFacts,
    onIssues: subjects.map(subject => onIssueFact(subject, memoryIssue(subject.id), involved(subject))),
    destinations,
    rootDestinations: Object.fromEntries([...byScope.values()].map(({ rootField, destinationCriteria }) => [rootField, destinationCriteria])),
    revisitContext: revisitContext(input.publicTurns ?? [], evidence.throughTurn, input.v38),
    ...(input.priorPublicTopics?.length && {
      priorPublicTopics: input.priorPublicTopics.filter(topic => evidence.quotes[topic.quoteId]),
    }),
    relationAssessment: normal ? { status: "ok", assessed: normal.relations.assessed } : { status: "unavailable" },
    requestRecognition: normal ? { status: "ok", ...normal.requests } : { status: "unavailable" },
    ...(pendingAdoptions.length && { pendingAdoptions,
      adoptionGuide: "今回採る予定の相手案。full は対象と名前の理解がそろった判断です。同じ対象の同定を再び保留する必要があるか、別に残る細部の論点と区別してください。採用はまだ記録前です。" }),
    attention: normal?.attention ?? null,
    referents,
    replies: normal?.replies ?? null,
    comparison: input.comparison,
    progress: projected.progress,
    progressJudgments: normal?.judgments.map(row => input.v38 && row.transition
      ? projectV38Judgment(row, input.v38.variant, id => !!projected.quotes[id]) : row) ?? [],
  };
  const retained = input.planStateMode === "compact_with_evidence"
    ? waitingPlanEvidence(waiting.map(subject => subject.id), memory, input.publicTurns ?? [], evidence, participantV39) : null;
  // The legacy threshold stays available for replay. v36 keeps one compact representation at any size.
  const compaction = retained ? null : compactState(fullState, subjects, resolvedSubjects, waiting);
  const state = compaction?.state ?? fullState;
  const wireView = (full: JevChoiceInput) => retained ? compactPlanWithEvidence(full, retained) : full;
  const request = wireView({ state: JSON.stringify(state), questions });
  const routeQuestions = Object.fromEntries(Object.entries(questions).filter(([field]) => !detailFields.has(field)));
  const routeRequest: JevChoiceInput = { state: request.state, questions: routeQuestions };
  const routeIssueChoices: RouteIssueChoices = Object.fromEntries([...byScope.values()].flatMap(layout =>
    [...layout.destinationFields].map(([kind, field]) => [
      field, Object.fromEntries([...layout.branches.entries()].flatMap(([label, { root }]) =>
        root.kind !== "stay" && root.kind === kind && root.destination?.kind === "issue" ? [[label, root.destination.issueId]] : [])),
    ])));
  const routePaging = retained ? { fullRequest: { state: JSON.stringify(fullState), questions: routeQuestions }, issueChoices: routeIssueChoices, waitingEvidence: retained } : undefined;

  function selectBranch(take: (field: string) => string) {
    const frame = fallback ? take("request_frame") : "recognized";
    const requests = fallback?.byLabel[frame] ?? normal!.requests;
    const layout = frames.get(frame)!;
    const strategy = take(layout.rootField);
    const branch = strategy === "stay" ? strategy : take(layout.destinationFields.get(strategy)!);
    const chosen = layout.branches.get(branch)!;
    return { frame, requests, branch, chosen };
  }

  function decodeLabels(labels: Readonly<Record<string, string>>, severity?: ReturnType<typeof buildSeverityQuestions>,
    observe?: ObserveV39Opportunities): DecodedPlan {
    const active = new Set<string>();
    const take = (field: string) => {
      active.add(field);
      return labels[field];
    };
    const { frame, requests, branch, chosen } = selectBranch(take);
    const source = chosen.source ? rows.get(chosen.source)!.byLabel[take(chosen.source)] : null;
    const actions = [
      ...(source ? [source] : []),
      ...chosen.rows.flatMap(({ subject, field }) => subject === source?.subject ? [] : [rows.get(field)!.byLabel[take(field)]]),
    ];
    const bindHold = (action: Hold, subject: PlanSubject): Hold =>
      fallback && action.origin.kind === "human" ? { kind: "hold", origin: holdOrigin(requests, subject)! } : action;
    const selections = actions.map(({ subject, action, basis }): IssueSelection => {
      const fields = basisFields.get(subject.id)!;
      if (action.kind === "carry") {
        const selected = basis === "correction" ? { ...action, correctBefore: take(fields.correction) as QuoteId } : action;
        if (fallback && selected.origin.kind === "ai" && "requestedHold" in selected) {
          return { subject, action: { ...selected, requestedHold: holdOrigin(requests, subject)! } };
        }
        return { subject, action: selected };
      }
      return { subject, action: action.kind === "hold" ? bindHold(action, subject) : action };
    });
    // Issues Jev closed by public evidence in the first stage are carried as resolved so that the record and Terra see them.
    const issues: readonly IssueSelection[] = [
      ...resolvedSubjects.map((subject): IssueSelection => ({ subject, action: { kind: "resolve", evidence: resolvedNow.get(subject.id)!.evidence } })),
      ...selections,
    ];
    const selectedArrival = chosen.arrival ? chosen.arrival.menu.byLabel[take(chosen.arrival.field)] : null;
    const arrival = selectedArrival?.kind === "hold"
      ? { ...selectedArrival, action: bindHold(selectedArrival.action, selectedArrival.subject) } : selectedArrival;
    const plan: TrialPlan = {
      root: chosen.root,
      ...(severity && { severity: severity.decode(take) }),
      ...revisitFacts,
      ...(chosen.destinationSubject && { destinationSubject: chosen.destinationSubject }),
      issues,
      arrival,
      requests,
      confirmDirection: !participantV39 && requests.direction.kind === "uncertain" && take("confirm_direction") === "yes",
      replies: replies ? replies.decode(Object.fromEntries(Object.keys(replies.questions).map(field => [field, take(field)]))) : normal!.replies,
      naming: normal?.naming ?? [...namingRows.map((entry, index) => entry.byLabel[take(`naming_${index}`)]),
        ...humanProposals?.decode(take) ?? []],
      parentCoverage: normal?.parentCoverage ?? coverageRows.map(({ subject, parents, field }) => ({
        issueId: subject.id,
        coverage: { turn: evidence.throughTurn, parents, decision: take(field) as ParentCoverage["decision"] },
      })),
      close: participantV39 ? "continue" : close.byLabel[take("close")],
    };
    if (observe) {
      try { observe(opportunities(frames.get(frame)!.branches, chosen, source, rows, memory)); }
      catch { /* A missing observation cannot invalidate the plan. */ }
    }
    return { plan, frame, branch, inactive: Object.keys(labels).filter(field => !active.has(field)) };
  }

  function ordinaryPlan(): DecodedPlan | null {
    if (!normal || subjects.some(involved)) return null;
    const { direction, holds } = normal.requests;
    if ((direction.kind !== "none" && direction.kind !== "assent") || holds.length) return null;
    if (revisitFacts.revisitOpportunity) return null;
    const plan: TrialPlan = {
      root: STAY,
      ...revisitFacts,
      issues: [
        ...resolvedSubjects.map((subject): IssueSelection => ({ subject, action: { kind: "resolve", evidence: resolvedNow.get(subject.id)!.evidence } })),
        ...waiting.map((subject): IssueSelection => ({ subject, action: { kind: "unrelated_this_turn" } })),
      ],
      arrival: null,
      requests: normal.requests,
      confirmDirection: false,
      replies: normal.replies,
      naming: normal.naming,
      parentCoverage: normal.parentCoverage,
      close: "continue",
    };
    return { plan, frame: "recognized", branch: "ordinary", inactive: [] };
  }

  return { request, routeRequest, ...(routePaging && { routePaging }), ...revisitFacts, ordinary: ordinaryPlan(),
    decode: (raw, observe) => decodeLabels(choiceLabels(raw, questions), undefined, observe), prepareDetails(raw) {
    const routeLabels = choiceLabels(raw, routeRequest.questions);
    const selections: Record<string, string> = {};
    const { branch, requests, chosen } = selectBranch(field => {
      selections[field] = routeLabels[field];
      return selections[field];
    });
    const fields = new Set(chosen.rows.map(row => row.field));
    if (chosen.source) fields.add(chosen.source);
    const worked = new Set<PlanSubject>();
    const issueChoices = new Map<string, Set<string>>();
    function addIssue(field: string, id: string) {
      const ids = issueChoices.get(field) ?? new Set<string>();
      ids.add(id);
      issueChoices.set(field, ids);
    }
    for (const field of [...fields]) {
      for (const { subject, basis } of Object.values(rows.get(field)!.byLabel)) {
        worked.add(subject);
        if (retained) addIssue(field, subject.id);
        if (basis) {
          const citation = basisFields.get(subject.id)![basis];
          fields.add(citation);
          if (retained) addIssue(citation, subject.id);
        }
      }
    }
    if (chosen.arrival) {
      fields.add(chosen.arrival.field);
      if (retained && chosen.destinationSubject) addIssue(chosen.arrival.field, chosen.destinationSubject.id);
    }
    const detailQuestions = Object.fromEntries(Object.entries(questions).filter(([field]) => fields.has(field)));
    const requestRecognition = normal ? state.requestRecognition : { status: "unavailable", selected: requests };
    // The detail stage works the issues in front of it. Destinations, return guidance, resolution bases and
    // comparisons of unrelated figures belong to the route stage or to the first stage.
    const { rootDestinations: _rootDestinations, destinations: _destinations, revisitContext: fullContext, ...detailState } = state;
    const detailProgress = compaction?.compacted ? compaction.detailProgress(subjects.filter(subject => worked.has(subject) && involved(subject)).map(subject => subject.id)) : detailState.progress;
    const { guide: _guide, ...revisitContext } = fullContext;
    const targets = subjects.filter(subject => worked.has(subject) && involved(subject));
    // Count an issue selected as the destination, but not the other issues waiting in the background.
    // A waiting issue's compact view retains its opening citation only.
    const severity = input.v38?.variant.severity === "reasons" && fields.size > 0
      ? buildSeverityQuestions(subjects.filter(subject => (worked.has(subject) && involved(subject)) || subject === chosen.destinationSubject)
        .map(subject => {
          const saved = retained?.get(subject.id);
          return saved ? { id: subject.id, evidence: saved.anchor ? [saved.anchor.id] : [] } : subject;
        }), evidence, addIssue)
      : undefined;
    if (severity) Object.assign(detailQuestions, severity.questions);
    const comparison = narrowComparisonForIssue(input.comparison, {
      candidates: targets.flatMap(subject => subject.figures),
      allFigures: figures,
      publicClues: targets.flatMap(subject => subject.evidence.flatMap(id => evidence.quotes[id]?.text ?? [])),
    });
    const fullRequest = {
      state: JSON.stringify({ ...detailState, ...(compaction?.compacted && { relationAssessment: undefined }), progress: detailProgress, comparison,
        revisitContext, requestRecognition, selectedPlan: { selections, branch, root: chosen.root } }),
      questions: detailQuestions,
    };
    return {
      request: wireView(fullRequest),
      ...(retained && { fullRequest, waitingEvidence: retained, issueChoices: Object.fromEntries([...issueChoices].map(([field, ids]) => [field, [...ids]])) }),
      decode: (detailRaw, observe) => decodeLabels({ ...routeLabels, ...choiceLabels(detailRaw, detailQuestions) }, severity, observe),
    };
  } };
}

export function decodePlan(prepared: PreparedPlan, raw: unknown): DecodedPlan {
  return prepared.decode(raw);
}
