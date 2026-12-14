import type { ChoiceQuestion } from "../local-grounding/jev-local-test.ts";
import type { FigureId } from "../v26/contract.ts";
import type { WorkTarget } from "./attention.ts";
import type { EvidenceTable, IssueRef, QuoteId } from "./evidence.ts";
import { choiceSet } from "./options.ts";
import type { LocalIssueId } from "./evidence.ts";
import type { ComboNextText } from "./v38-combo-contract.ts";
import type { V38Context } from "./v38-variant.ts";

export type RequestedWork =
  | Readonly<{ kind: "specified"; destination: TrialWorkTarget }>
  | Readonly<{ kind: "delegate_to_ai" | "human_selects_next" | "unspecified" }>;

export type TrialWorkTarget = WorkTarget |
  Readonly<{ kind: "public_topic"; topicId: string; quoteId: QuoteId }>;

export type DirectionChoice =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "uncertain"; quoteId?: QuoteId }>
  | Readonly<{ kind: "assent"; quoteId: QuoteId }>
  | Readonly<{ kind: "close"; quoteId: QuoteId; initiator: "human" }>
  | Readonly<{ kind: "advance"; quoteId: QuoteId; initiator: "human"; requestedWork: RequestedWork }>;

export type RecognizedRequests = Readonly<{
  direction: DirectionChoice;
  affectedScope: readonly IssueRef[];
  holds: readonly Readonly<{ issue: IssueRef; quoteId: QuoteId; kind: "hold" | "uncertain" }>[];
  practical?: readonly Readonly<{ issue: IssueRef; quoteId: QuoteId }>[];
}>;

const MAX_CHOICES = 256;
export const noRequests: RecognizedRequests = { direction: { kind: "none" }, affectedScope: [], holds: [] };

export const issuePlanId = (issue: IssueRef, turn: number): string =>
  issue.kind === "existing" ? issue.id : `issue_${turn}_${issue.id}`;

export function sameIssue(first: IssueRef, second: IssueRef): boolean {
  return first.kind === second.kind && first.id === second.id;
}

const ASPECT_LABELS = { whole: "全体の見立て", contrast: "他の図形との違い", orientation: "位置・向き", naming: "呼び名" } as const;

export function targetLabel(target: TrialWorkTarget): string {
  if (target.kind === "figure") return `図形 ${target.figureId}`;
  if (target.kind === "aspect") return `図形 ${target.figureId} の別の観点（${ASPECT_LABELS[target.aspect]}）`;
  if (target.kind === "issue") return `論点 ${target.issueId}`;
  if (target.kind === "public_topic") return `公開の主題 ${target.quoteId}`;
  if (target.kind === "ai_choice") return "次の未命名図形を対話参加者（Terra）が選ぶ";
  return "次の作業を相手自身が選ぶ";
}

const originalRequest = Object.freeze({
  delegate: "次の別図形をこちらに選んでほしい。人が「そっち」「あなた」に選択を頼む場合、直前の委任の継続、次の候補をこちらに尋ねた場合を含む",
  humanSelects: "次へ移るよう求め、行き先は相手が自分で選ぶと明言した。人が自分から話す場合だけ。AIに選んでと頼む場合は除く",
  unspecified: "移行だけを求めた。直近のやり取りを含めても、次の候補をこちらに尋ねたのか自分で選ぶのか本当に不明",
  criteria: "求めの分かる部分の引用を選び、部分だけでは表せないときに発話全体を使います。移る先と未決で置く点は区別してください。" +
    "一つの呼び名を決めたいだけなら none として命名欄で採否を判断します。短い問いは直近の対話から誰に次を選んでほしいかを読み、直前の委任が続けばAIへの委任を選びます。",
});
const originalGuidance = "直近のやり取りから次の候補を求められているなら別の図形を一つ選ぶ。進め方自体が曖昧なら確認を選ぶ。";

// The ordinary runtime has no diagnostics dependency. The comparison table reuses these exact strings.
export const ORIGINAL_NEXT_TEXT = Object.freeze({
  version: "next_532a5550",
  before: originalRequest,
  after: originalRequest,
  plan: Object.freeze({
    noDestination: "選択を任されたか確認しないと進められない理由がある。候補を尋ねられただけなら図形を選ぶ。",
    withCandidates: originalGuidance,
    withoutCandidates: originalGuidance,
  }),
} satisfies ComboNextText);

export function buildHumanRequestQuestions(evidence: EvidenceTable, figures: readonly FigureId[], v38?: V38Context, hasAgreement = false) {
  const subjects: IssueRef[] = [
    ...evidence.existingIssues.map(({ id }) => ({ kind: "existing", id } as const)),
    ...evidence.localIssues.map(({ id }) => ({ kind: "local", id } as const)),
  ];
  const destinations: TrialWorkTarget[] = [
    ...figures.map(figureId => ({ kind: "figure", figureId } as const)),
    ...evidence.existingIssues.map(({ id }) => ({ kind: "issue", issueId: id } as const)),
    ...evidence.localIssues.map(({ id, quoteId }) => ({
      kind: "public_topic", topicId: issuePlanId({ kind: "local", id }, evidence.throughTurn), quoteId,
    } as const)),
  ];
  const next = v38?.combo?.next ?? ORIGINAL_NEXT_TEXT;
  const request = hasAgreement ? next.after : next.before;
  const workChoices: readonly Readonly<{ work: RequestedWork; description: string }>[] = [
    ...destinations.map(destination => ({
      work: { kind: "specified", destination } as const,
      description: destination.kind === "issue"
        ? `${targetLabel(destination)}へ移るか、以前のその論点へ戻るよう求めた`
        : `${targetLabel(destination)}へ移るよう求めた`,
    })),
    { work: { kind: "delegate_to_ai" }, description: v38 ? request.delegate : "次へ移るよう求め、行き先をAIに明示的に委任した" },
    { work: { kind: "human_selects_next" }, description: v38 ? request.humanSelects : "次へ移るよう求め、行き先は相手が自分で選ぶと述べた" },
    { work: { kind: "unspecified" }, description: v38 ? request.unspecified : "次へ移るよう求め、行き先やその選択者は指定しなかった" },
  ];
  const directionHelp = "相手自身が明示的に求めた今の進行（以前の論点へ戻る求めを含む）を、公開の根拠と合わせて選んでください。保留だけの求めは別の欄です。AIの先の提案への賛同や通常の質問との違いを判断してください。同じ図形にとどまったまま、細部の違いを許容して実用上の合意や呼び名で折り合いたい求めは、進行の移行（advance）ではなく none とし、practical_binding 欄で扱います。";
  const quoteChoices = (quoteId: QuoteId, index: number): [string, string, DirectionChoice][] => [
    [`uncertain_${index}`, `${quoteId} に進行の求めがあるか不明。`, { kind: "uncertain", quoteId }],
    [`assent_${index}`, v38 ? `${quoteId} はAIが提案した進め方に賛同した。呼び名の提案や採否だけなら none。`
      : `${quoteId} はAIの先の提案に賛同した。新しい求めではない。`, { kind: "assent", quoteId }],
    [`close_${index}`, v38 ? `${quoteId} で全図形の課題そのものを終えたいと明言した。一つの名前の確定・確認は除く。`
      : `${quoteId} で相手自身が終了を求めた。`, { kind: "close", initiator: "human", quoteId }],
  ];
  // One question holds every destination for every quote. With many open issues that passes the choice limit of one
  // question, so then the destination moves to its own question per quote; nothing is left out.
  const single = 1 + evidence.currentHuman.length * (3 + workChoices.length) <= MAX_CHOICES;
  const destinationMenus = single ? [] : evidence.currentHuman.map((quoteId, index) => ({
    field: `request_destination_${index}`,
    menu: choiceSet<TrialWorkTarget>(
      `${quoteId} で相手自身が行き先を指定して移るよう求めた場合に、その行き先を選んでください。求めがなければどれを選んでも使われません。`,
      destinations.map((destination, destinationIndex) => [`destination_${destinationIndex}`, targetLabel(destination), destination] as const),
    ),
  }));
  const plainWork = workChoices.filter(({ work }) => work.kind !== "specified");
  const directions = choiceSet<DirectionChoice>(
    directionHelp + (v38 ? request.criteria : ""),
    [
      ["none", "新しい移行・終了の求めはない。", { kind: "none" }],
      ...evidence.currentHuman.flatMap((quoteId, index): [string, string, DirectionChoice][] => [
        ...quoteChoices(quoteId, index),
        ...(single ? workChoices : plainWork).map(({ work, description }, workIndex): [string, string, DirectionChoice] => [
          `advance_${index}_${workIndex}`,
          `${quoteId} で相手自身が${description}。`,
          { kind: "advance", initiator: "human", quoteId, requestedWork: work },
        ]),
        ...(single ? [] : [[
          `advance_${index}_specified`, `${quoteId} で相手自身が行き先を指定して移るよう求めた。行き先は ${destinationMenus[index].field} で選ぶ。`,
          { kind: "advance", initiator: "human", quoteId, requestedWork: { kind: "unspecified" } },
        ] as [string, string, DirectionChoice]]),
      ]),
    ],
  );
  const localQuotes = v38 && new Map(evidence.localIssues.map(({ id, quoteId }) => [id, quoteId]));
  function scopeGuide(issue: IssueRef) {
    if (!localQuotes) return "";
    const source = issue.kind === "local" ? `この候補の引用は ${localQuotes.get(issue.id)}。` : "";
    return source + "求めの分かる部分を根拠に、同じ図形や発話の別の点まで広げず、明示された範囲で判断してください。";
  }
  const holds = subjects.map((issue, index) => {
    const choices = choiceSet<RecognizedRequests["holds"][number] | null>(
      `論点候補 ${issue.id} について、相手自身がこの点をいったん置くか後で扱うよう明示的に求めたかを、公開発話から判断してください。ここでは相手の求めの有無を選び、この点を保留するかどうかは計画で選びます。` + scopeGuide(issue),
      [
        ["none", "相手からこの点を置く明示の求めはない。未確定・確認中などの状態の報告や、質問・確認・説明だけならこれを選ぶ。", null],
        ...evidence.currentHuman.flatMap((quoteId, quoteIndex) => [
          [`hold_${quoteIndex}`, `${quoteId} で相手自身がこの点をいったん置くか後で扱うよう明示的に求めた。`, { kind: "hold" as const, issue, quoteId }],
          [`uncertain_${quoteIndex}`, `${quoteId} で相手自身がこの点を置くか後で扱うよう明示的に求めたか、公開発話からは判断できない。`, { kind: "uncertain" as const, issue, quoteId }],
        ] as const),
      ],
    );
    const scope: ChoiceQuestion = {
      type: "choice",
      instructions: `方向の選択が人からの移行の求めで、${issue.id} 自体が行き先ではないと仮定してください。その求めに、この論点を未決のまま置くことも含まれますか。` + scopeGuide(issue),
      criteria: { unspecified: "この論点を置くことは、その求めからは確定しない。", included: "この論点を置くことは、相手が求めた範囲に入る。" },
    };
    return { issue, field: `hold_binding_${index}`, scopeField: `affected_scope_${index}`, choices, scope };
  });
  const practical = subjects.flatMap((issue, index) => {
    // A local candidate's target is decided in the same call. Existing multi-target issues cannot take P5.
    if (!evidence.currentHuman.length || (issue.kind === "existing" &&
        evidence.existingIssues.find(({ id }) => id === issue.id)?.figures.length !== 1)) return [];
    const menu = choiceSet<NonNullable<RecognizedRequests["practical"]>[number] | null>(
      `論点候補 ${issue.id} について、相手が細部のズレを認めたうえで、作業に足りる理解や呼び名で先に折り合うよう求めたかを選んでください。` + scopeGuide(issue),
      [
        ["none", "相手は先に妥協を求めていない。単なる一致の説明や、AIが先に示した妥協への受容もここに含む。", null],
        ...evidence.currentHuman.map((quoteId, quoteIndex) => [
          `practical_${quoteIndex}`, `${quoteId} で相手が残るズレを認め、作業に足りる理解や呼び名で進むことを自分から求めた。`, { issue, quoteId },
        ] as const),
      ],
    );
    return [{ field: `practical_binding_${index}`, menu }];
  });
  const questions: Record<string, ChoiceQuestion> = {
    request_direction: directions.question,
    ...Object.fromEntries(destinationMenus.map(({ field, menu }) => [field, menu.question])),
    ...Object.fromEntries(holds.flatMap(row => [[row.field, row.choices.question], [row.scopeField, row.scope]])),
    ...Object.fromEntries(practical.map(({ field, menu }) => [field, menu.question])),
  };
  function decode(answers: Readonly<Record<string, string>>, continuations?: ReadonlyMap<LocalIssueId, IssueRef>): RecognizedRequests {
    let direction = directions.byLabel[answers.request_direction];
    const specified = /^advance_(\d+)_specified$/u.exec(answers.request_direction);
    if (specified && direction.kind === "advance") {
      const destination = destinationMenus[Number(specified[1])].menu.byLabel[answers[destinationMenus[Number(specified[1])].field]];
      direction = { ...direction, requestedWork: { kind: "specified", destination } };
    }
    const compromises = practical.flatMap(({ field, menu }) => {
      const value = menu.byLabel[answers[field]];
      return value ? [value] : [];
    });
    const requests: RecognizedRequests = {
      direction,
      ...(compromises.length && { practical: compromises }),
      holds: holds.flatMap(row => {
        const value = row.choices.byLabel[answers[row.field]];
        return value ? [value] : [];
      }),
      affectedScope: direction.kind === "advance" ? holds.flatMap(({ issue, scopeField }) => {
        const work = direction.requestedWork;
        const id = issuePlanId(issue, evidence.throughTurn);
        const namesThisIssue = work.kind === "specified" && (
          work.destination.kind === "issue" && work.destination.issueId === id ||
          work.destination.kind === "public_topic" && work.destination.topicId === id
        );
        return !namesThisIssue && answers[scopeField] === "included" ? [issue] : [];
      }) : [],
    };
    return v38 && continuations?.size ? bindContinuations(requests, evidence.throughTurn, continuations) : requests;
  }
  return { questions, decode };
}

// The gap and request menus are answered together. Only an explicit continues_i changes the address of a
// request, never containment or shared figures. Two bindings for the very same request can now coincide.
function bindContinuations(requests: RecognizedRequests, turn: number, continuations: ReadonlyMap<LocalIssueId, IssueRef>): RecognizedRequests {
  const bind = (issue: IssueRef) => issue.kind === "local" ? continuations.get(issue.id) ?? issue : issue;
  function bindings<T extends { issue: IssueRef; quoteId: QuoteId; kind?: string }>(rows: readonly T[]) {
    const unique = new Map<string, T>();
    for (const row of rows) {
      const issue = bind(row.issue);
      unique.set(JSON.stringify([issue.kind, issue.id, row.quoteId, row.kind]), { ...row, issue });
    }
    return [...unique.values()];
  }
  let { direction } = requests;
  const scope = new Map(requests.affectedScope.map(bind).map(issue => [issuePlanId(issue, turn), issue]));
  if (direction.kind === "advance" && direction.requestedWork.kind === "specified") {
    const { destination } = direction.requestedWork;
    if (destination.kind === "public_topic") {
      const existing = [...continuations].find(([id]) => issuePlanId({ kind: "local", id }, turn) === destination.topicId)?.[1];
      if (existing) {
        direction = { ...direction, requestedWork: { kind: "specified", destination: { kind: "issue", issueId: existing.id } } };
        scope.delete(existing.id);
      }
    } else if (destination.kind === "issue") scope.delete(destination.issueId);
  }
  return {
    direction,
    holds: bindings(requests.holds),
    ...(requests.practical && { practical: bindings(requests.practical) }),
    affectedScope: [...scope.values()],
  };
}

/** The approved fallback only preserves a scoped, explicit hold on an existing issue. */
export function buildUnavailableRequestChoices(evidence: EvidenceTable) {
  const unbound: RecognizedRequests = {
    ...noRequests,
    direction: { kind: "uncertain" },
  };
  return choiceSet<RecognizedRequests>(
    "前段の依頼判定が利用できません。既存論点の保留を相手自身が明示した場合は、その対象と公開根拠を選んでください。",
    [
      ["none", "既存論点を保留せよという明示の求めはない。", noRequests],
      ["uncertain", "既存論点の保留の求めがあったか判断できない。", unbound],
      ...evidence.existingIssues.flatMap(({ id }, issueIndex) => evidence.currentHuman.map((quoteId, quoteIndex) => [
        `hold_${issueIndex}_${quoteIndex}`,
        `${quoteId} で相手自身が既存論点 ${id} の保留を求めた。`,
        { ...noRequests, holds: [{ issue: { kind: "existing", id }, quoteId, kind: "hold" }] },
      ] as const)),
    ],
  );
}
