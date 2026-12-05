import { jevChoiceAnswersValid } from "../decision/jev-choice-response.ts";
import type { JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import type { FigureId, PublicTurn } from "../v26/contract.ts";
import type { WorkTarget } from "./attention.ts";
import type { ComparisonProjection } from "./comparison.ts";
import type { EvidenceIssue, IssueRef, QuoteId } from "./evidence.ts";
import { buildUnavailableRequestChoices, issuePlanId, sameIssue, targetLabel } from "./human-requests.ts";
import type { RecognizedRequests, TrialWorkTarget } from "./human-requests.ts";
import { buildParentCoverageBasis } from "./memory.ts";
import type { ParentCoverage, TrialMemory, TrialOrigin } from "./memory.ts";
import { buildNamingMenu, currentNamingAgreement } from "./naming.ts";
import type { NamingChoice } from "./naming.ts";
import { canLeaveBackgroundIssue, choiceSet, resolutionBases } from "./options.ts";
import type { ResolutionBasis } from "./options.ts";
import { replyQuestions } from "./prestage.ts";
import type { PrestageResult, ReplyDuty } from "./prestage.ts";
import { projectProgressInput } from "./progress.ts";
import type { ProgressFacts } from "./progress.ts";

export type PlanInput = Readonly<{
  task: string;
  figures: readonly FigureId[];
  recognition: PrestageResult;
  memory: TrialMemory;
  comparison: ComparisonProjection;
  progress: ProgressFacts;
  publicTurns?: readonly PublicTurn[];
  priorPublicTopics?: readonly Extract<TrialWorkTarget, { kind: "public_topic" }>[];
}>;

export type PlanSubject = EvidenceIssue & Readonly<{ ref: IssueRef; localKind?: string; targetUncertain?: true }>;
export type Alternative = "repair_now" | "consult";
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
  | Readonly<{ kind: "in_progress" | "no_issue" | "unrelated_this_turn" | "repair_now" | "repair_before_revisit" | "consult" | "practical" }>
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

export type TrialPlan = Readonly<{
  root: PlanRoot;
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
type PlanDetails = Readonly<{ request: JevChoiceInput; decode(raw: unknown): DecodedPlan }>;
export type PreparedPlan = PlanDetails & Readonly<{
  routeRequest: JevChoiceInput;
  prepareDetails(raw: unknown): PlanDetails;
}>;

function choiceLabels(raw: unknown, questions: JevChoiceInput["questions"]): Record<string, string> {
  const allowed = Object.fromEntries(Object.entries(questions).map(([key, question]) => [key, Object.keys(question.criteria)]));
  if (!jevChoiceAnswersValid(raw, allowed)) throw new TypeError("invalid_v34_plan_response");
  return Object.fromEntries(Object.entries(raw as Record<string, { choice: string }>).map(([key, value]) => [key, value.choice]));
}

const AI = { kind: "ai" } as const;
const STAY = { kind: "stay" } as const;
const ROOT_CRITERIA: Readonly<Record<PlanRoot["kind"], string>> = {
  stay: "今の作業先のまま、通常の質問・回答・説明、その場での修復、または応答が必要な具体の点の判断保留を選ぶ。別の図形を比較の物差しに使う場合も含む。",
  advance: "一つ以上の未決を持ち越して、別の作業へ実際に進む。",
  revisit: "以前に扱い、いったん離れた論点に戻って作業する。",
  human: "相手の現在の進行の求めに応じる。",
};
const ALTERNATIVES: readonly [Alternative, string][] = [["repair_now", "修復する"], ["consult", "進め方を相談する"]];
const REVISIT_GUIDE = "再訪は、以前に扱った同じ論点からいったん離れ、今その論点に戻って作業すること。" +
  "今の作業先を維持するなら stay。今の点で通常どおり進めるか、その場で修復するか、応答したうえで具体の判断の確定を保留するかは別に選ぶ。判断保留は停滞していなくても選べる。相づち、明示的な修復の求め、作業に使う理解への合意、人が求めた保留は、それぞれに沿って扱う。" +
  "別の図形を比較の物差しに使うだけでは作業先は変わらない。同じ図形でも別の論点に取り組むなら別の作業として判断する。未決の点を置き、別の作業を優先して実際に進むのは advance。相手への直接の返答は、どの進め方でも別に維持する。" +
  "直近の公開発話、evidence.quotes の引用、evidence.links と referents の前段判断、progress.issueFacts の trial にある保留・持ち越し・再訪や他の論点での作業を時系列で照らし合わせる。" +
  "保留だけでは離れたかどうかは決まらない。continues は引用と論点の関係で、人が離れていた論点を今取り上げ直した場合にも成立し得る。";

function revisitContext(publicTurns: readonly PublicTurn[], throughTurn: number) {
  const prefix = publicTurns.filter(({ turn }) => turn <= throughTurn);
  const turns = prefix.slice(-8).map(({ turn, speaker, text }) => ({
    turn, speaker, text: text.slice(0, 320), ...(text.length > 320 && { clipped: true }),
  }));
  return { guide: REVISIT_GUIDE, earlierTurnsOmitted: prefix.length - turns.length, turns };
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

type HoldAlternative = Readonly<{ field: string; menu: ReturnType<typeof choiceSet<Alternative>> }>;
type ConfiguredAction = Readonly<{
  subject: PlanSubject;
  action: IssueAction | Readonly<{ kind: "hold"; alternative: HoldAlternative }>;
  basis?: "resolution" | "correction";
}>;
type Row = ReturnType<typeof choiceSet<ConfiguredAction>>;
type BasisFields = {
  resolution: string;
  correction: string;
  savedQuote?: { add: string; exclude?: string; ids: readonly QuoteId[] };
};
type Branch = Readonly<{
  root: PlanRoot;
  destinationSubject?: PlanSubject;
  source?: string;
  rows: readonly Readonly<{ subject: PlanSubject; field: string }>[];
  arrival?: Readonly<{ field: string; menu: ReturnType<typeof choiceSet<Arrival | null>> }>;
}>;

export function preparePlan(input: PlanInput): PreparedPlan {
  const { recognition, memory, figures } = input;
  const { evidence } = recognition;
  const normal = recognition.status === "ok" ? recognition : null;
  const subjects: PlanSubject[] = [
    ...evidence.existingIssues.map(issue => ({ ...issue, ref: { kind: "existing", id: issue.id } as const })),
    ...(normal?.newIssues ?? []).map(local => {
      const ref = { kind: "local", id: local.id } as const;
      return {
        id: issuePlanId(ref, evidence.throughTurn),
        point: evidence.quotes[local.quoteId]!.text,
        evidence: [local.quoteId],
        figures: local.figures ?? [],
        ...(local.figures === null && { targetUncertain: true } as const),
        ref,
        localKind: local.kind,
      };
    }),
  ];
  const named = new Set(figures.filter(id => currentNamingAgreement(memory.naming, id)));
  const work: WorkTarget[] = [
    ...figures.filter(id => !named.has(id)).map(figureId => ({ kind: "figure", figureId } as const)),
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
  const bases = resolutionBases(evidence);
  const corrections = Object.values(evidence.quotes).flatMap(quote => quote?.speaker === "ai" ? [quote.id] : []);
  const fallback = normal ? null : buildUnavailableRequestChoices(evidence);
  const replies = normal ? null : replyQuestions(evidence);
  if (fallback) questions.request_frame = fallback.question;
  if (replies) Object.assign(questions, replies.questions);

  function carryOptions(subject: PlanSubject, root: PlanRoot, requests: RecognizedRequests): [string, string, ConfiguredAction][] {
    return carryOrigins(root, requests, subject).flatMap(({ label, description, action }) => {
      const prefix = `carry_${label}`;
      const options: [string, string, ConfiguredAction][] = [[prefix, description, { subject, action }]];
      if (corrections.length && !holdOrigin(requests, subject)) {
        options.push(
          [`${prefix}_correct`, `先に以前の公開説明を短く訂正し、その点を${description} 訂正箇所は correction_basis 欄で選ぶ。`, { subject, action, basis: "correction" }],
        );
      }
      return options;
    });
  }

  function issueRow(subject: PlanSubject, root: PlanRoot, requests: RecognizedRequests, field: string, instruction: string) {
    const hold = holdOrigin(requests, subject);
    let holdAlternative: HoldAlternative | undefined;
    const alternatives: [string, string, ConfiguredAction][] = [];
    const add = (label: string, text: string, action: ConfiguredAction["action"], basis?: ConfiguredAction["basis"]) =>
      alternatives.push([label, text, { subject, action, basis }]);
    if (hold) {
      add("keep_requested_hold", "この点は相手が求めた範囲で未決のまま保つ。", { kind: "hold", origin: hold });
    } else {
      const stays = root.kind === "stay";
      if (stays) {
        add("in_progress", "通常の質問・回答・説明をこの点で続ける。判断保留や移行の働きかけはない。", { kind: "in_progress" });
      }
      if (subject.ref.kind === "local") add("no_issue", "今回の候補は独立の調整を要する論点にしない。", { kind: "no_issue" });
      if (normal && canLeaveBackgroundIssue(normal.relations, subject.id, evidence.currentHuman)) {
        add("unrelated_this_turn", "この手番と無関係の背景の論点。以前の状態を保つ。", { kind: "unrelated_this_turn" });
      }
      const resolution = Object.values(bases)[0];
      if (resolution) add("resolve", "公開の根拠で解消を判断した。resolve_basis 欄でその根拠を選ぶ。", { kind: "resolve", evidence: resolution }, "resolution");
      if (root.kind === "revisit") {
        add("repair_before_revisit", "再訪の前に、この点の食い違いを短く修復する。", { kind: "repair_before_revisit" });
      } else {
        add("repair_now", "この点を今その場で修復する。移る場合は先に短く扱う。", { kind: "repair_now" });
      }
      add("consult", "この点の進め方を独立に短く相談する。", { kind: "consult" });
      add("practical", "残る食い違いを認め、作業に使う理解を提案する。", { kind: "practical" });
      const uncertain = requests.holds.find(item => item.kind === "uncertain" && sameIssue(item.issue, subject.ref));
      if (uncertain) {
        add("confirm_request", "この論点を置くよう求めているか、相手に範囲を短く確認する。", { kind: "confirm_request", quoteId: uncertain.quoteId });
      }
      if (stays) {
        const menu = choiceSet(
          `${field} で hold を選んだ場合、この論点の判断を保留できないときの扱いを選んでください。`,
          ALTERNATIVES.map(([kind, text]) => [kind, `同じ論点で${text}。`, kind]),
        );
        holdAlternative = { field: `${field}_hold_alternative`, menu };
        add("hold", "答えるべきことには答え、この点の判断を保留する。", {
          kind: "hold", alternative: holdAlternative,
        });
      } else {
        for (const [ifRefused, text] of ALTERNATIVES) {
          add(`hold_else_${ifRefused}`, `答えるべきことには答え、この点の判断を保留する。保留できない場合は同じ論点で${text}。`, { kind: "hold", origin: AI, ifRefused });
        }
      }
    }
    if (root.kind !== "stay" && root.destination && !isDestination(subject, root.destination)) {
      alternatives.push(...carryOptions(subject, root, requests));
    }
    const menu = choiceSet(instruction, alternatives);
    rows.set(field, menu);
    addDetail(field, menu.question);
    if (holdAlternative) addDetail(holdAlternative.field, holdAlternative.menu.question);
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
      if (destination && destination.kind !== "partner_choice") {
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
                at.push([`${label}_hold_else_${ifRefused}`, `${text}保留する。保留できない場合は同じ点で${description}。`, {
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
    if (direction.kind === "advance") {
      const origin = humanOrigin(direction.quoteId, "advance");
      const requested = direction.requestedWork;
      const delegated = [
        ...figures.map(figureId => ({ kind: "figure", figureId } as const)),
        ...subjects.filter(subject => !holdOrigin(requests, subject)).map(({ id }) => ({ kind: "issue", issueId: id } as const)),
      ];
      const destinations = requested.kind === "specified" ? [requested.destination] :
        requested.kind === "delegate_to_ai" ? delegated : [null];
      destinations.forEach((destination, index) => branch(`human_${index}`,
        destination ? `相手の現在の求めに応じて ${targetLabel(destination)} へ。` :
          requested.kind === "human_selects_next" ? "相手が自分で次を選ぶという求めを受け止めて待つ。" : "移るという求めを受け止め、行き先を決めつけずに確認する。",
        { kind: "human", destination, origin }));
    } else {
      branch("stay", ROOT_CRITERIA.stay, STAY);
      if (direction.kind !== "close") work.forEach((destination, index) => {
        if (destination.kind === "issue" && subjects.some(subject =>
          subject.id === destination.issueId && holdOrigin(requests, subject))) return;
        const sources = subjects.filter(subject => !isDestination(subject, destination));
        if (sources.length) {
          branch(`advance_${index}`, `一つ以上の未決を残し ${advanceTargetLabel(destination, input.comparison)} へ実際に進む。進行優先。`, { kind: "advance", destination }, sources);
        }
        if (destination.kind === "issue" && subjects.some(subject => subject.id === destination.issueId && subject.ref.kind === "existing")) {
          branch(`revisit_${index}`, `以前に扱ってからいったん離れた ${targetLabel(destination)} に戻り、解消に取り組む。`, { kind: "revisit", destination });
        }
      });
    }
    const revisitInstruction = " 継続と再訪は state の revisitContext.guide と公開発話を参照して判断する。";
    questions[rootField] = choiceSet(
      `${premise} この手番の進め方を一つ選ぶ。方略ごとの行き先は state の rootDestinations.${rootField} を参照する。判断保留は未決の具体の点に応じつつ判断を置く場合。相手への直接の返答は別に維持する。行き先とその先の条件付き欄は、それぞれその仮定に沿って答える。${byStrategy.has("revisit") ? revisitInstruction : ""}`,
      [...byStrategy.keys()].map(kind => [kind, ROOT_CRITERIA[kind], kind]),
    ).question;
    for (const [kind, options] of byStrategy) {
      if (kind === "stay") continue;
      const field = destinationField(kind);
      questions[field] = choiceSet(
        `${premise}${rootField} で ${kind} を選んだ場合の行き先を一つ選ぶ。${kind === "revisit" ? revisitInstruction : ""}`,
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

  const latestAiTurn = evidence.latestAi ? evidence.quotes[evidence.latestAi]?.turn ?? 0 : 0;
  for (const [index, subject] of subjects.entries()) {
    const options = [...rows.values()].flatMap(menu => Object.values(menu.byLabel)).filter(entry => entry.subject === subject);
    const resolution = `resolve_basis_${index}`;
    const correction = `correction_basis_${index}`;
    const fields: BasisFields = { resolution, correction };
    basisFields.set(subject.id, fields);
    if (options.some(entry => entry.basis === "resolution")) {
      addDetail(resolution, choiceSet(
        `${subject.id} に解消を選んだ場合、共通の根拠表で示す実際の公開根拠を選ぶ。`,
        Object.entries(bases).map(([label, ids]) => [label, ids.join(" と "), ids]),
      ).question);
      const savedQuotes = subject.ref.kind === "existing" ? subject.evidence.filter(id => {
        const quote = evidence.quotes[id];
        return quote && quote.turn <= latestAiTurn;
      }) : [];
      if (savedQuotes.length) {
        const add = `resolve_saved_quote_${index}`;
        const exclude = savedQuotes.length > 1 ? `resolve_saved_exclude_${index}` : undefined;
        const criteria = Object.fromEntries(savedQuotes.map(id => [id, id]));
        addDetail(add, {
          type: "choice",
          instructions: `${subject.id} を解消する場合、主な根拠に加える収録済みの公開引用があれば1件選ぶ。`,
          criteria: { none: "旧引用を1件追加する指定はない。", ...criteria },
        });
        if (exclude) {
          addDetail(exclude, {
            type: "choice",
            instructions: `${subject.id} を解消する場合、訂正・撤回された旧引用を1件除き、ほかの収録済みの旧引用を主な根拠に加える。除く引用が主な根拠や追加欄に含まれていても取り除く。`,
            criteria: { none: "除外の指定はない。", ...criteria },
          });
        }
        fields.savedQuote = { add, exclude, ids: savedQuotes };
      }
    }
    if (options.some(entry => entry.basis === "correction")) {
      addDetail(correction, choiceSet(
        `${subject.id} を短い訂正の後で持ち越す場合、訂正する以前の自分の公開説明を選ぶ。`,
        corrections.map(id => [id, id, id]),
      ).question);
    }
  }

  const naming = buildNamingMenu({ evidence, figures, ledger: memory.naming });
  naming.forEach(({ figureId, criteria }, index) => {
    questions[`naming_${index}`] = { type: "choice", instructions: `${figureId} の命名を論点の解消や移行から独立に判断する。`, criteria };
  });
  const coverage = subjects.flatMap((subject, index) => {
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
  questions.close = close.question;
  if (normal?.requests.direction.kind === "uncertain" || fallback) {
    questions.confirm_direction = {
      type: "choice",
      instructions: "進行の求めがあるか判断できない場合にだけ、進行の確認を加えるか判断する。他の論点の扱いは独立です。",
      criteria: { no: "公開発話にそのまま応じる。", yes: "進行について何を求めているか短く確かめる。" },
    };
  }

  const referents = normal?.referents ?? { status: "unavailable" } as const;
  const projected = projectProgressInput(input.progress, evidence, input.publicTurns ?? [], referents);
  const state = {
    task: input.task,
    figures,
    evidence: { ...evidence, quotes: projected.quotes },
    subjects,
    destinations,
    rootDestinations: Object.fromEntries([...byScope.values()].map(({ rootField, destinationCriteria }) => [rootField, destinationCriteria])),
    revisitContext: revisitContext(input.publicTurns ?? [], evidence.throughTurn),
    ...(input.priorPublicTopics?.length && {
      priorPublicTopics: input.priorPublicTopics.filter(topic => evidence.quotes[topic.quoteId]),
    }),
    relationAssessment: normal ? { status: "ok", assessed: normal.relations.assessed } : { status: "unavailable" },
    requestRecognition: normal ? { status: "ok", ...normal.requests } : { status: "unavailable" },
    attention: normal?.attention ?? null,
    referents,
    replies: normal?.replies ?? null,
    comparison: input.comparison,
    progress: projected.progress,
    progressJudgments: normal?.judgments ?? [],
    resolutionBases: bases,
  };
  const request: JevChoiceInput = { state: JSON.stringify(state), questions };
  const routeRequest: JevChoiceInput = {
    state: request.state,
    questions: Object.fromEntries(Object.entries(questions).filter(([field]) => !detailFields.has(field))),
  };

  function selectBranch(take: (field: string) => string) {
    const frame = fallback ? take("request_frame") : "recognized";
    const requests = fallback?.byLabel[frame] ?? normal!.requests;
    const layout = frames.get(frame)!;
    const strategy = take(layout.rootField);
    const branch = strategy === "stay" ? strategy : take(layout.destinationFields.get(strategy)!);
    const chosen = layout.branches.get(branch)!;
    return { frame, requests, branch, chosen };
  }

  function decodeLabels(labels: Readonly<Record<string, string>>): DecodedPlan {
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
    const issues = actions.map(({ subject, action, basis }): IssueSelection => {
      const fields = basisFields.get(subject.id)!;
      if ("alternative" in action) {
        const { field, menu } = action.alternative;
        return { subject, action: { kind: "hold", origin: AI, ifRefused: menu.byLabel[take(field)] } };
      }
      if (action.kind === "resolve" && basis === "resolution") {
        const primary = bases[take(fields.resolution)];
        const saved = fields.savedQuote;
        if (!saved) return { subject, action: { kind: "resolve", evidence: primary } };
        const additional = take(saved.add);
        const excluded = saved.exclude && take(saved.exclude);
        const included = excluded && excluded !== "none" ? saved.ids : additional === "none" ? [] : [additional as QuoteId];
        const [first, ...rest] = [...new Set([...primary, ...included])].filter(id => id !== excluded);
        const evidence: ResolutionBasis = [first, ...rest];
        return { subject, action: { kind: "resolve", evidence } };
      }
      if (action.kind === "carry") {
        const selected = basis === "correction" ? { ...action, correctBefore: take(fields.correction) as QuoteId } : action;
        if (fallback && selected.origin.kind === "ai" && "requestedHold" in selected) {
          return { subject, action: { ...selected, requestedHold: holdOrigin(requests, subject)! } };
        }
        return { subject, action: selected };
      }
      return { subject, action: action.kind === "hold" ? bindHold(action, subject) : action };
    });
    const selectedArrival = chosen.arrival ? chosen.arrival.menu.byLabel[take(chosen.arrival.field)] : null;
    const arrival = selectedArrival?.kind === "hold"
      ? { ...selectedArrival, action: bindHold(selectedArrival.action, selectedArrival.subject) } : selectedArrival;
    const plan: TrialPlan = {
      root: chosen.root,
      ...(chosen.destinationSubject && { destinationSubject: chosen.destinationSubject }),
      issues,
      arrival,
      requests,
      confirmDirection: requests.direction.kind === "uncertain" && take("confirm_direction") === "yes",
      replies: replies ? replies.decode(Object.fromEntries(Object.keys(replies.questions).map(field => [field, take(field)]))) : normal!.replies,
      naming: naming.map((entry, index) => entry.byLabel[take(`naming_${index}`)]),
      parentCoverage: coverage.map(({ subject, parents, field }) => ({
        issueId: subject.id,
        coverage: { turn: evidence.throughTurn, parents, decision: take(field) as ParentCoverage["decision"] },
      })),
      close: close.byLabel[take("close")],
    };
    return { plan, frame, branch, inactive: Object.keys(labels).filter(field => !active.has(field)) };
  }

  return { request, routeRequest, decode: raw => decodeLabels(choiceLabels(raw, questions)), prepareDetails(raw) {
    const routeLabels = choiceLabels(raw, routeRequest.questions);
    const selections: Record<string, string> = {};
    const { branch, requests, chosen } = selectBranch(field => {
      selections[field] = routeLabels[field];
      return selections[field];
    });
    const fields = new Set(chosen.rows.map(row => row.field));
    if (chosen.source) fields.add(chosen.source);
    for (const field of [...fields]) {
      for (const { subject, action, basis } of Object.values(rows.get(field)!.byLabel)) {
        if ("alternative" in action) fields.add(action.alternative.field);
        if (basis) {
          const basisFieldsForSubject = basisFields.get(subject.id)!;
          fields.add(basisFieldsForSubject[basis]);
          if (basis === "resolution" && basisFieldsForSubject.savedQuote) {
            const saved = basisFieldsForSubject.savedQuote;
            fields.add(saved.add);
            if (saved.exclude) fields.add(saved.exclude);
          }
        }
      }
    }
    if (chosen.arrival) fields.add(chosen.arrival.field);
    const detailQuestions = Object.fromEntries(Object.entries(questions).filter(([field]) => fields.has(field)));
    const { rootDestinations: _otherDestinations, ...detailState } = state;
    const requestRecognition = normal ? state.requestRecognition : { status: "unavailable", selected: requests };
    return {
      request: {
        state: JSON.stringify({ ...detailState, requestRecognition, selectedPlan: { selections, branch, root: chosen.root } }),
        questions: detailQuestions,
      },
      decode: detailRaw => decodeLabels({ ...routeLabels, ...choiceLabels(detailRaw, detailQuestions) }),
    };
  } };
}

export function decodePlan(prepared: PreparedPlan, raw: unknown): DecodedPlan {
  return prepared.decode(raw);
}
