import type { ChoiceQuestion } from "../local-grounding/jev-local-test.ts";
import type { EvidenceTable, IssueRelation, QuoteId } from "./evidence.ts";
import type { TrialAttempt, TrialMemory } from "./memory.ts";
import type { ChoiceSet } from "./options.ts";
import type { V38Variant } from "./v38-variant.ts";

const transitions = {
  narrowed: "縮小。そろえる必要のある区別が狭まった。解消したかは別に判断する。",
  unchanged: "不変。説明が加わっても同じ区別がそのまま残る。",
  widened: "拡大。ずれが広がったり、共有できていた前提が揺らいだりした。",
  unknown: "不明。前回の区別を復元できない、応答先が曖昧、または変化を判断できない。",
  not_applicable: "今回の発話と無関係、または比較すべき前回の論点がない。",
};
const actual = {
  shared: "図形について新しい主張・同意・否定・見立て・名称が加わった、または候補が絞られた。ずれが広がる場合も含む。",
  own_only: "自分側の観察・理解だけが進んだ。相手の理解が進んだ根拠にはしない。",
  no_gain: "対応する返答で新しい内容も絞り込みもない。相づちや困難の表明だけの場合、同じ問いへの反復も含む。",
  unknown: "応答先や情報が増えたかを判断できない。",
  not_applicable: "別件への返事など、この点への応答がない。",
};

type Outlook = Readonly<{ continueHere: string; benefitElsewhere: string }>;
type ResponseLink = Readonly<{ quoteId: QuoteId; relation: IssueRelation | "answer" }>;
type Attempt = Readonly<{
  id: string;
  turn: number;
  kind: TrialAttempt["kind"] | "confirm_request" | "repair_before_revisit";
  origin: "ai" | "human";
  aiQuoteId: QuoteId;
}>;
export type V38Judgment = Outlook & Readonly<{
  issueId: string;
  throughTurn: number;
  transition: keyof typeof transitions;
  actual?: keyof typeof actual;
  attempt?: Attempt;
  response: Readonly<{ status: "linked" | "unknown" | "absent"; links: readonly ResponseLink[] }>;
}>;

export function v38AdvanceCriterion(variant: V38Variant): string {
  const review = variant.noProgressBasis === "same_distinction"
    ? "対応する返答の後も同じ区別が不変のまま二回続いたら、方略を見直す目安です。縮小・拡大・不明は不変に含めません。"
    : "対応する返答で図形について新しい主張・同意・否定・見立て・名称も候補の絞り込みもない対が二回続いたら、方略を見直す目安です。情報の増加が不明な対は数えません。";
  return "すでに取り組んだ未決を一つ以上残して、別の図形や同じ図形の独立した別の作業へ実際に進む。今の同定のための比較は stay。" +
    "同じ論点で実行した修復と応答の対（trial.adjustments と今回の progressJudgments で試みがあり response.status が linked）を見てください。別件・応答先不明・返答前・保留の求めの確認（confirm_request）は数えません。" +
    review + "同じ問いの反復もこの基準で扱います。" +
    (variant.info === "with_actual" ? "情報の増加（actual）はずれの推移と区別します。自分側の再観察だけで共有が進んだとはしません。" : "") +
    "回数だけで移らず、推移（transition）、ここを続ける見込み（continueHere）と別作業の利益（benefitElsewhere）を照らしてください。縮小や新しい手段、差し迫った誤命名があれば二回を待たずに再評価します。未応答の話題からすぐに移ることは通常避けます。";
}

// An explicit QA entry can identify an older attempt. In the participant path there is normally no QA table.
// A neighbouring turn alone never establishes that the person responded to a particular issue.
function responseTo(issueId: string, memory: TrialMemory, evidence: EvidenceTable) {
  const issue = memory.issues.find(row => row.id === issueId);
  const current = new Set(evidence.currentHuman);
  const answers = evidence.qa.flatMap(row => {
    if (row.issueId !== issueId || !row.answer || !row.attemptId) return [];
    const question = evidence.quotes[row.questionQuoteId];
    if (question?.speaker !== "ai" || !issue?.attempts.some(a => a.id === row.attemptId && a.turn === question.turn)) return [];
    const ids = row.answer.polarity === "mixed" ? [row.answer.yesQuoteId, row.answer.noQuoteId] : [row.answer.quoteId];
    return ids.filter(id => current.has(id)).map(quoteId => ({ quoteId, attemptId: row.attemptId, questionQuoteId: row.questionQuoteId }));
  });
  const links: ResponseLink[] = evidence.links.flatMap(({ issue, quoteId, relation }) =>
    issue.kind === "existing" && issue.id === issueId && current.has(quoteId) && relation !== "unrelated" ? [{ quoteId, relation }] : []);
  const exact = new Set(answers.map(row => row.attemptId));
  const previous = issue?.attempts.filter(row => row.kind !== "observation" && (!exact.size || exact.has(row.id))).at(-1);
  const latest = evidence.latestAi ? evidence.quotes[evidence.latestAi] : undefined;
  const aiQuoteId = answers[0]?.questionQuoteId ?? (previous?.turn === latest?.turn ? latest?.id : undefined);
  const linked = links.some(row => row.relation === "continues" || row.relation === "possible_resolution");
  const status = exact.size > 1 ? "unknown" : answers.length || linked ? "linked" : links.length ? "unknown" : "absent";
  const response: V38Judgment["response"] = { status, links: [...links, ...answers.map(({ quoteId }) => ({ quoteId, relation: "answer" as const }))] };
  if (!previous || !aiQuoteId || exact.size > 1 ||
      issue?.adjustments?.some(row => row.attempt?.id === previous.id && row.response.status === "linked")) {
    return { response: status === "linked" ? { ...response, status: "unknown" as const } : response };
  }
  const attempt: Attempt = {
    id: previous.id, turn: previous.turn, kind: previous.executedAs ?? previous.kind,
    origin: "origin" in previous && previous.origin ? previous.origin.kind : "ai",
    aiQuoteId,
  };
  return { attempt, response };
}

export function v38ProgressQuestions(variant: V38Variant, rows: EvidenceTable["existingIssues"], outlook: ChoiceSet<Outlook>,
  memory: TrialMemory) {
  const withActual = variant.info === "with_actual";
  const questions: Record<string, ChoiceQuestion> = {};
  for (const [index, { id }] of rows.entries()) {
    if (withActual) questions[`progress_${index}`] = {
      type: "choice", instructions: `論点 ${id} の今回の情報の増加を、対応する返答と公開の事実から選んでください。`, criteria: actual,
    };
    questions[`transition_${index}`] = {
      type: "choice", instructions: `論点 ${id}。起票理由、観点、対象、前の試みと引用から、前回そろえる必要があった区別を確かめ、今回の応答までの変化を選んでください。候補数や発話の長さだけで決めず、同じ点の引用を継続・関連の欄で結びます。解消・追及不要は別に判断します。`,
      criteria: transitions,
    };
    questions[`outlook_${index}`] = { ...outlook.question, instructions: `論点 ${id}。 ${outlook.question.instructions}` };
  }
  return {
    questions,
    decode(labels: Readonly<Record<string, string>>, evidence: EvidenceTable): readonly V38Judgment[] {
      // The native choice validator has already checked each label against this request.
      return rows.map(({ id }, index) => ({
        issueId: id, throughTurn: evidence.throughTurn,
        transition: labels[`transition_${index}`] as keyof typeof transitions,
        ...(withActual && { actual: labels[`progress_${index}`] as keyof typeof actual }),
        ...outlook.byLabel[labels[`outlook_${index}`]],
        ...responseTo(id, memory, evidence),
      }));
    },
  };
}

// Re-project explicitly at the variant boundary, including when replaying a fixed history from the other arm.
export function projectV38Judgment(row: V38Judgment, variant: V38Variant, includeQuote: (id: QuoteId) => boolean) {
  const { actual, attempt, response, issueId, throughTurn, transition, continueHere, benefitElsewhere } = row;
  const links = response.links.filter(link => includeQuote(link.quoteId));
  const cited = attempt && includeQuote(attempt.aiQuoteId);
  return {
    issueId, throughTurn, transition, continueHere, benefitElsewhere,
    ...(variant.info === "with_actual" && actual && { actual }),
    ...(cited && { attempt }),
    response: { status: (attempt && !cited) || links.length !== response.links.length ? "unknown" : response.status, links },
  };
}
