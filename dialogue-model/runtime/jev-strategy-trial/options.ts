import type { ChoiceQuestion } from "../local-grounding/jev-local-test.ts";
import type { FigureId } from "../v26/contract.ts";
import type { EvidenceTable, IssueEvidenceLink, IssueRef, IssueRelation, LocalIssueId, QuoteId, QuoteRef } from "./evidence.ts";
import type { projectProgressInput } from "./progress.ts";

export type ChoiceSet<T> = Readonly<{
  question: ChoiceQuestion;
  byLabel: Readonly<Record<string, T>>;
}>;

export function choiceSet<T>(instructions: string, options: Iterable<readonly [string, string, T]>): ChoiceSet<T> {
  const rows = [...options];
  return {
    question: { type: "choice", instructions, criteria: Object.fromEntries(rows.map(([id, text]) => [id, text])) },
    byLabel: Object.fromEntries(rows.map(([id, , value]) => [id, value])),
  };
}

const relationCriteria: Readonly<Record<IssueRelation, string>> = {
  unrelated: "この引用は論点に関係しない。",
  continues: "この論点の説明・質問・回答の途中にある。",
  raises_issue: "この論点に、いま扱いを考えるべき具体的な未解決点が表れた。",
  possible_resolution: "この論点の解消を検討できる公開の根拠である。",
  uncertain: "関連はあり得るが位置づけを判断できない。",
};

type RelationQuestion = Readonly<{ issue: IssueRef; quoteId: QuoteId; question: ChoiceQuestion }>;

export function buildIssueRelationQuestions(evidence: EvidenceTable): Readonly<Record<string, RelationQuestion>> {
  const currentHumanTurns = new Set(evidence.currentHuman.map(id => evidence.quotes[id]?.turn));
  const quoteIds = Object.values(evidence.quotes).flatMap(quote =>
    quote && (quote.id === evidence.latestAi || (quote.speaker === "human" && currentHumanTurns.has(quote.turn)))
      ? [quote.id] : []);
  return Object.fromEntries(evidence.existingIssues.flatMap(({ id, point }, index) => quoteIds.map(quoteId => [
    `link_${index}_${quoteId}`,
    {
      issue: { kind: "existing", id },
      quoteId,
      question: {
        type: "choice",
        instructions: `公開引用 ${quoteId} と既存論点 ${id}（${point}）との関係を選んでください。同じ引用を別の論点へも結べます。`,
        criteria: relationCriteria,
      },
    } satisfies RelationQuestion,
  ])));
}

export function buildSavedRelinkQuestions(evidence: EvidenceTable, projected: ReturnType<typeof projectProgressInput>) {
  const latestAi = evidence.latestAi && evidence.quotes[evidence.latestAi];
  const projectedIds = projected.progress.issueFacts.flatMap(({ trial }) =>
    (trial?.attempts ?? []).flatMap(({ attempt }) => [
      ...attempt.evidence, ...("origin" in attempt && attempt.origin?.kind === "human" ? attempt.origin.evidence : []),
    ]));
  const cited = new Set([...evidence.existingIssues.flatMap(issue => issue.evidence), ...projectedIds]);
  const older = [...cited].flatMap(id => {
    const quote = projected.quotes[id];
    return quote && latestAi && id !== latestAi.id && quote.turn <= latestAi.turn ? [quote] : [];
  });
  const rows = evidence.existingIssues.flatMap(({ id, point, evidence: saved }, index) => {
    const alreadyLinked = new Set(saved);
    const candidates = older.filter(quote => !alreadyLinked.has(quote.id));
    if (!candidates.length) return [];
    const field = `relink_saved_${index}`;
    const menu = choiceSet<QuoteRef | null>(
      `今の公開発話で指示対象などが訂正され、以前の公開引用を論点 ${id}（${point}）へ新たに結ぶ必要がある場合は1件選ぶ。`,
      [["none", "旧引用を新たに結ばない。", null], ...candidates.map(quote => [quote.id, quote.id, quote] as const)],
    );
    return [{ id, field, menu }];
  });
  return {
    questions: Object.fromEntries(rows.map(({ field, menu }) => [field, menu.question])),
    decode: (choices: Readonly<Record<string, string>>) => rows.flatMap(({ id, field, menu }) => {
      const quote = menu.byLabel[choices[field]];
      return quote ? [{ quote, link: { issue: { kind: "existing", id }, quoteId: quote.id, relation: "continues" } as const }] : [];
    }),
  };
}

export type IssueRelationAssessment = Readonly<{
  status: "ok";
  assessed: readonly Readonly<Pick<IssueEvidenceLink, "issue" | "quoteId">>[];
  quoteLinks: readonly IssueEvidenceLink[];
} | { status: "unavailable" }>;

export function readIssueRelations(
  offered: Readonly<Record<string, RelationQuestion>>, choices: Readonly<Record<string, string>>,
): IssueRelationAssessment {
  const assessed: Pick<IssueEvidenceLink, "issue" | "quoteId">[] = [];
  const quoteLinks: IssueEvidenceLink[] = [];
  for (const [name, { issue, quoteId }] of Object.entries(offered)) {
    const relation = choices[name] as IssueRelation;
    if (!Object.hasOwn(relationCriteria, relation)) throw new TypeError("invalid_v34_issue_relation_choice");
    assessed.push({ issue, quoteId });
    if (relation !== "unrelated") quoteLinks.push({ issue, quoteId, relation });
  }
  return { status: "ok", assessed, quoteLinks };
}

export function canLeaveBackgroundIssue(
  assessment: IssueRelationAssessment, issueId: string, currentHuman: readonly QuoteId[],
): boolean {
  if (assessment.status !== "ok" || !currentHuman.length) return false;
  const forIssue = ({ issue }: Pick<IssueEvidenceLink, "issue">) => issue.kind === "existing" && issue.id === issueId;
  const assessed = new Set(assessment.assessed.filter(forIssue).map(row => row.quoteId));
  const related = new Set(assessment.quoteLinks.filter(forIssue).map(row => row.quoteId));
  return currentHuman.every(id => assessed.has(id) && !related.has(id));
}

export type NewIssueKind = "shape" | "identity" | "naming" | "other";
export const newIssueKindChoices = choiceSet<NewIssueKind | null>(
  "既存論点とは別の問題があるかを選んでください。",
  [
    ["none", "この候補を別の論点として起票しない。", null],
    ["shape", "図形の形・部位・位置関係。", "shape"],
    ["identity", "図形の対応や指示対象。", "identity"],
    ["naming", "呼び名をめぐる局所問題。", "naming"],
    ["other", "それ以外の局所問題。", "other"],
  ],
);

export type RecognizedNewIssue = Readonly<{
  id: LocalIssueId;
  kind: NewIssueKind;
  quoteId: QuoteId;
  figures: readonly FigureId[] | null;
}>;

export function readNewIssues(
  evidence: EvidenceTable, kindLabels: Readonly<Partial<Record<LocalIssueId, string>>>,
  ownTargets: Readonly<Partial<Record<LocalIssueId, readonly FigureId[] | null>>>,
): readonly RecognizedNewIssue[] {
  return evidence.localIssues.flatMap(({ id, quoteId }) => {
    const label = kindLabels[id];
    if (!label || !Object.hasOwn(newIssueKindChoices.byLabel, label)) throw new TypeError("invalid_v34_issue_kind_choice");
    const kind = newIssueKindChoices.byLabel[label];
    return kind ? [{ id, kind, quoteId, figures: ownTargets[id] ?? null }] : [];
  });
}

export type ResolutionBasis = readonly [QuoteId, ...QuoteId[]];

export function resolutionBases(evidence: EvidenceTable): Readonly<Record<string, ResolutionBasis>> {
  const bases = new Map<string, ResolutionBasis>();
  const add = (ids: readonly QuoteId[], onlyNew = false) => {
    const [first, ...rest] = [...new Set(ids)].filter(id => Object.hasOwn(evidence.quotes, id));
    if (!first) return;
    const key = [first, ...rest].sort().join("_");
    if (!onlyNew || !bases.has(key)) bases.set(key, [first, ...rest]);
  };
  for (const quote of Object.values(evidence.quotes)) {
    if (quote) add([quote.id]);
  }
  for (const issue of evidence.existingIssues) add(issue.evidence);
  const combined: QuoteId[][] = [];
  for (const issue of evidence.existingIssues) {
    const resolvingQuotes = evidence.links.filter(link =>
      link.issue.kind === "existing" && link.issue.id === issue.id && link.relation === "possible_resolution",
    ).map(({ quoteId }) => quoteId);
    add(resolvingQuotes);
    if (issue.evidence.length && resolvingQuotes.length) combined.push([...issue.evidence, ...resolvingQuotes]);
  }
  for (const pair of evidence.qa) {
    for (const answer of [...(pair.previousAnswers ?? []), ...(pair.answer ? [pair.answer] : [])]) {
      add([pair.questionQuoteId, ...(answer.polarity === "mixed" ? [answer.yesQuoteId, answer.noQuoteId] : [answer.quoteId])]);
    }
  }
  for (const ids of combined) add(ids, true);
  return Object.fromEntries([...bases.values()].map((value, index) => [`basis_${index}`, value]));
}
