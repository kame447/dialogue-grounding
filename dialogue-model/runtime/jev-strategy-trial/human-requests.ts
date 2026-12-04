import type { ChoiceQuestion } from "../local-grounding/jev-local-test.ts";
import type { FigureId } from "../v26/contract.ts";
import type { WorkTarget } from "./attention.ts";
import type { EvidenceTable, IssueRef, QuoteId } from "./evidence.ts";
import { choiceSet } from "./options.ts";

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
}>;

export const noRequests: RecognizedRequests = { direction: { kind: "none" }, affectedScope: [], holds: [] };

export const issuePlanId = (issue: IssueRef, turn: number): string =>
  issue.kind === "existing" ? issue.id : `issue_${turn}_${issue.id}`;

export function sameIssue(first: IssueRef, second: IssueRef): boolean {
  return first.kind === second.kind && first.id === second.id;
}

export function targetLabel(target: TrialWorkTarget): string {
  if (target.kind === "figure") return `図形 ${target.figureId}`;
  if (target.kind === "issue") return `論点 ${target.issueId}`;
  if (target.kind === "public_topic") return `公開の主題 ${target.quoteId}`;
  return "次の作業を相手自身が選ぶ";
}

export function buildHumanRequestQuestions(evidence: EvidenceTable, figures: readonly FigureId[]) {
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
  const workChoices: readonly Readonly<{ work: RequestedWork; description: string }>[] = [
    ...destinations.map(destination => ({
      work: { kind: "specified", destination } as const,
      description: `${targetLabel(destination)}へ移るよう求めた`,
    })),
    { work: { kind: "delegate_to_ai" }, description: "次へ移るよう求め、行き先をAIに明示的に委任した" },
    { work: { kind: "human_selects_next" }, description: "次へ移るよう求め、行き先は相手が自分で選ぶと述べた" },
    { work: { kind: "unspecified" }, description: "次へ移るよう求め、行き先やその選択者は指定しなかった" },
  ];
  const directions = choiceSet<DirectionChoice>(
    "相手自身が明示的に求めた今の進行を、公開の根拠と合わせて選んでください。保留だけの求めは別の欄です。AIの先の提案への賛同や通常の質問との違いを判断してください。",
    [
      ["none", "新しい移行・終了の求めはない。", { kind: "none" }],
      ...evidence.currentHuman.flatMap((quoteId, index): [string, string, DirectionChoice][] => [
        [`uncertain_${index}`, `${quoteId} に進行の求めがあるか不明。`, { kind: "uncertain", quoteId }],
        [`assent_${index}`, `${quoteId} はAIの先の提案に賛同した。新しい求めではない。`, { kind: "assent", quoteId }],
        [`close_${index}`, `${quoteId} で相手自身が終了を求めた。`, { kind: "close", initiator: "human", quoteId }],
        ...workChoices.map(({ work, description }, workIndex): [string, string, DirectionChoice] => [
          `advance_${index}_${workIndex}`,
          `${quoteId} で相手自身が${description}。`,
          { kind: "advance", initiator: "human", quoteId, requestedWork: work },
        ]),
      ]),
    ],
  );
  const holds = subjects.map((issue, index) => {
    const choices = choiceSet<RecognizedRequests["holds"][number] | null>(
      `論点候補 ${issue.id} について、相手自身がこの点をいったん置くか後で扱うよう明示的に求めたかを、公開発話から判断してください。ここでは相手の求めの有無を選び、この点を保留するかどうかは計画で選びます。`,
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
      instructions: `方向の選択が人からの移行の求めで、${issue.id} 自体が行き先ではないと仮定してください。その求めに、この論点を未決のまま置くことも含まれますか。`,
      criteria: { unspecified: "この論点を置くことは、その求めからは確定しない。", included: "この論点を置くことは、相手が求めた範囲に入る。" },
    };
    return { issue, field: `hold_binding_${index}`, scopeField: `affected_scope_${index}`, choices, scope };
  });
  const questions = {
    request_direction: directions.question,
    ...Object.fromEntries(holds.flatMap(row => [[row.field, row.choices.question], [row.scopeField, row.scope]])),
  };
  function decode(answers: Readonly<Record<string, string>>): RecognizedRequests {
    const direction = directions.byLabel[answers.request_direction];
    return {
      direction,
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
  }
  return { questions, decode };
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
