import { jevChoiceAnswersValid } from "../decision/jev-choice-response.ts";
import type { ChoiceQuestion, JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import type { FigureId, PublicTurn } from "../v26/contract.ts";
import { decodeAttention, enumerateAttentionChoices } from "./attention.ts";
import type { Attention } from "./attention.ts";
import type { ComparisonRecognition } from "./comparison.ts";
import { buildQaMenu, decodeQaAnswer, withIssueEvidenceLinks, withQaAnswers } from "./evidence.ts";
import type { EvidenceTable, LocalIssueId, MentionId, QaAnswer, QuoteId, VerifiedQa } from "./evidence.ts";
import { buildHumanRequestQuestions } from "./human-requests.ts";
import type { RecognizedRequests } from "./human-requests.ts";
import type { TrialProgressMode } from "./local-trial.ts";
import {
  buildIssueRelationQuestions, buildSavedRelinkQuestions, choiceSet, newIssueKindChoices, readIssueRelations, readNewIssues,
} from "./options.ts";
import type { IssueRelationAssessment, RecognizedNewIssue } from "./options.ts";
import { projectProgressInput } from "./progress.ts";
import type { ProgressFacts, ReferentSnapshot } from "./progress.ts";

export type RecognitionInput = Readonly<{
  task: string;
  figures: readonly FigureId[];
  evidence: EvidenceTable;
  comparison: ComparisonRecognition;
  previousAttention: Attention | null;
  progressMode: TrialProgressMode;
  progress: ProgressFacts;
  publicTurns?: readonly PublicTurn[];
  reobserveFigures?: readonly FigureId[];
}>;

export type RecognizedPrestage = Readonly<{
  status: "ok";
  evidence: EvidenceTable;
  relations: Extract<IssueRelationAssessment, { status: "ok" }>;
  attention: Attention;
  referents: Extract<ReferentSnapshot, { status: "recorded" }>;
  newIssues: readonly RecognizedNewIssue[];
  requests: RecognizedRequests;
  replies: readonly ReplyDuty[];
  judgments: readonly ProgressJudgment[];
  reobserve: FigureId | null;
}>;

export type PrestageResult = RecognizedPrestage | Readonly<{ status: "unavailable"; evidence: EvidenceTable }>;
export type ReplyDuty = Readonly<{ quoteId: QuoteId; kind: "answer" | "clarify" | "uncertain" }>;
export type ProgressJudgment = Readonly<{ issueId: string; actual: string; continueHere: string; benefitElsewhere: string }>;

export function replyQuestions(evidence: EvidenceTable) {
  const rows = evidence.currentHuman.map((quoteId, index) => ({
    name: `reply_${index}`,
    menu: choiceSet<ReplyDuty | null>(
      `公開の引用 ${quoteId} について、相手への直接の返答が必要かを選んでください。論点の保留・持ち越しとは独立です。`,
      [
        ["none", "直接答えるべき問いや確認の求めはない。", null],
        ["answer", "相手からの問いに、分かる範囲で直接答える。", { quoteId, kind: "answer" }],
        ["clarify", "相手の問いに答える前に、何を聞いているかを最小限に確認する。", { quoteId, kind: "clarify" }],
        ["uncertain", "問いかどうかを判断できない。公開の発話に応じて自然に返す。", { quoteId, kind: "uncertain" }],
      ],
    ),
  }));
  return {
    questions: Object.fromEntries(rows.map(({ name, menu }) => [name, menu.question])),
    decode: (labels: Readonly<Record<string, string>>): readonly ReplyDuty[] => rows.flatMap(({ name, menu }) => {
      const duty = menu.byLabel[labels[name]];
      return duty ? [duty] : [];
    }),
  };
}

function progressQuestions(input: RecognitionInput) {
  const rows = input.progressMode === "facts_and_judgment" ? input.evidence.existingIssues : [];
  const actual = {
    shared: "共有理解に向けて公開の根拠が増えた。",
    own_only: "自分側の理解だけが進んだ。",
    no_gain: "今回、根拠は増えていない。",
    unknown: "分からない。",
    not_applicable: "今回の判断は該当しない。",
  };
  const here = {
    partner_detail: "相手の補足で進められそう。",
    new_angle: "新しい切り口で進められそう。",
    both: "相手の補足と新しい切り口の両方で進められそう。",
    low: "現在の材料では見込みが薄い。",
    unknown: "続ける見込みは分からない。",
    not_applicable: "続ける見込みは該当しない。",
  };
  const elsewhere = {
    benefit: "別の対象に取り組む利益がある。",
    no_benefit: "別の対象に進んでも利益は見えない。",
    unknown: "別の対象に進む利益は分からない。",
    not_applicable: "別の対象に進むことは該当しない。",
  };
  const outlook = choiceSet(
    "ここを続ける見込みと、別の対象に進む利益を別々に判断し、両方を表すラベルを選んでください。",
    Object.entries(here).flatMap(([continueHere, first]) => Object.entries(elsewhere).map(([benefitElsewhere, second]) =>
      [`${continueHere}__${benefitElsewhere}`, `${first} ${second}`, { continueHere, benefitElsewhere }] as const)),
  );
  return {
    questions: Object.fromEntries(rows.flatMap(({ id }, index) => [
      [`progress_${index}`, { type: "choice", instructions: `論点 ${id} で実際に得られた進展を公開の事実から選ぶ。候補や手番の数だけでは判断しない。`, criteria: actual }],
      [`outlook_${index}`, { ...outlook.question, instructions: `論点 ${id}。 ${outlook.question.instructions}` }],
    ] as const)),
    decode: (labels: Readonly<Record<string, string>>): readonly ProgressJudgment[] =>
      rows.map(({ id }, index) => ({ issueId: id, actual: labels[`progress_${index}`], ...outlook.byLabel[labels[`outlook_${index}`]] })),
  };
}

const answerTypes = {
  yes: "肯定", no: "否定", content: "内容の回答", partial: "部分的な回答", unknown: "分からないという回答",
} as const;

function answerDescription(answer: QaAnswer | null): string {
  if (!answer) return "この問いに対応する公開の回答はない。";
  if (answer.polarity === "mixed") return `${answer.yesQuoteId} は肯定、${answer.noQuoteId} は否定。`;
  return `${answer.quoteId} は ${answerTypes[answer.polarity]}。`;
}

function figureChoices(instructions: string, figures: readonly FigureId[], none: string) {
  const options: [string, string, readonly FigureId[] | null][] = [
    ["none", none, []],
    ["unknown", "範囲を判断できない。", null],
  ];
  for (let mask = 1; mask < 2 ** figures.length; mask++) {
    const candidates = figures.filter((_, index) => mask & (1 << index));
    options.push([`figures_${mask}`, candidates.join("・"), candidates]);
  }
  return choiceSet(instructions, options);
}

export function prepareJevRecognition(input: RecognitionInput) {
  const { evidence, figures } = input;
  const attention = enumerateAttentionChoices(figures);
  const relations = buildIssueRelationQuestions(evidence);
  const projected = projectProgressInput(input.progress, evidence, input.publicTurns ?? []);
  const relinks = buildSavedRelinkQuestions(evidence, projected);
  const requests = buildHumanRequestQuestions(evidence, figures);
  const replies = replyQuestions(evidence);
  const progress = progressQuestions(input);
  const reobservation = choiceSet<FigureId | null>(
    "自側の観察を一箇所だけ先に確かめる必要がありますか。公開のやりとりと自側の資料から選んでください。",
    [["none", "追加観察なし。", null], ...(input.reobserveFigures ?? []).map(id => [id, `自側の ${id} を確かめる。`, id] as const)],
  );
  const qa = buildQaMenu(evidence);
  const mentions = Object.entries(evidence.mentions).map(([name]) => {
    const id = name as MentionId;
    return { id, name: `referent_${id}`, menu: figureChoices(
      `公開の言及 ${id} が指す自側の図形候補を選んでください。その言及の図形と実際に取り組む図形は区別します。`,
      figures, "いずれの図形も指していない。",
    ) };
  });
  const newTargets = evidence.localIssues.map(({ id, quoteId }) => ({
    id, name: `new_target_${id}`, menu: figureChoices(
      `候補 ${id}（${quoteId}）に独立の新しい論点がある場合、その論点自体の対象を選んでください。比較の物差しに言及しただけの図形は含めません。`,
      figures, "特定の図形を対象としない論点。",
    ),
  }));
  const qaQuestions = qa.map(({ question, byLabel }, index) => ({
    id: question.id,
    name: `qa_${index}`,
    question: {
      type: "choice",
      instructions: `以前の問い ${question.questionQuoteId} に対する今回の公開の回答を選んでください。問い返しや別の問いへの答えはこの問いへの回答と区別してください。`,
      criteria: Object.fromEntries(Object.entries(byLabel).map(([label, answer]) => [label, answerDescription(answer)])),
    } satisfies ChoiceQuestion,
  }));
  const questions: JevChoiceInput["questions"] = {
    attention: attention.question,
    ...Object.fromEntries(mentions.map(({ name, menu }) => [name, menu.question])),
    ...Object.fromEntries(Object.entries(relations).map(([name, row]) => [name, row.question])),
    ...relinks.questions,
    ...Object.fromEntries(evidence.localIssues.map(({ id, quoteId }) => [`new_kind_${id}`, {
      ...newIssueKindChoices.question,
      instructions: `候補 ${id}（${quoteId}）。 ${newIssueKindChoices.question.instructions}`,
    }])),
    ...Object.fromEntries(newTargets.map(({ name, menu }) => [name, menu.question])),
    ...Object.fromEntries(qaQuestions.map(({ name, question }) => [name, question])),
    ...requests.questions,
    ...replies.questions,
    ...progress.questions,
    ...((input.reobserveFigures?.length ?? 0) > 0 && { reobserve: reobservation.question }),
  };
  const request: JevChoiceInput = { state: JSON.stringify({
    task: input.task,
    evidence: { quotes: projected.quotes },
    currentHuman: evidence.currentHuman,
    latestAi: evidence.latestAi,
    mentions: evidence.mentions,
    existingIssues: evidence.existingIssues,
    localIssues: evidence.localIssues,
    extractions: evidence.extractions,
    figures,
    comparison: input.comparison,
    previousAttention: input.previousAttention,
    progress: projected.progress,
  }), questions };
  const allowed = Object.fromEntries(Object.entries(questions).map(([key, value]) => [key, Object.keys(value.criteria)]));

  function decode(raw: unknown): RecognizedPrestage {
    if (!jevChoiceAnswersValid(raw, allowed)) throw new TypeError("invalid_v34_prestage_response");
    const choices = Object.fromEntries(Object.entries(raw as Record<string, { choice: string }>).map(([key, { choice }]) => [key, choice]));
    const selectedAttention = decodeAttention(attention, choices.attention);
    const selectedRelations = readIssueRelations(relations, choices);
    if (!selectedAttention || selectedRelations.status !== "ok") throw new TypeError("invalid_v34_prestage_response");
    const unknown: MentionId[] = [];
    const values = Object.fromEntries(mentions.flatMap(({ id, name, menu }) => {
      const selected = menu.byLabel[choices[name]];
      if (selected === null) {
        unknown.push(id);
        return [];
      }
      return [[id, selected]];
    }));
    const answers: VerifiedQa[] = [];
    for (const { id, name } of qaQuestions) {
      const decoded = decodeQaAnswer(qa, id, choices[name]);
      if (decoded === undefined) throw new TypeError("invalid_v34_qa_choice");
      if (decoded) answers.push(decoded);
    }
    const selectedRelinks = relinks.decode(choices);
    const quoteLinks = [...selectedRelations.quoteLinks, ...selectedRelinks.map(({ link }) => link)];
    const addedQuotes = Object.fromEntries(selectedRelinks.flatMap(({ quote }) =>
      Object.hasOwn(evidence.quotes, quote.id) ? [] : [[quote.id, quote]]));
    const rebound = Object.keys(addedQuotes).length
      ? { ...evidence, quotes: Object.freeze({ ...evidence.quotes, ...addedQuotes }) } : evidence;
    const updated = withQaAnswers(withIssueEvidenceLinks(rebound, quoteLinks), answers);
    const kinds = Object.fromEntries(evidence.localIssues.map(({ id }) => [id, choices[`new_kind_${id}`]]));
    const targets = Object.fromEntries(newTargets.map(({ id, name, menu }) => [id, menu.byLabel[choices[name]]]));
    return {
      status: "ok",
      evidence: updated,
      relations: { ...selectedRelations, quoteLinks },
      attention: selectedAttention,
      referents: { status: "recorded", throughTurn: updated.throughTurn, values, unknown },
      newIssues: readNewIssues(updated, kinds as Partial<Record<LocalIssueId, string>>, targets),
      requests: requests.decode(choices),
      replies: replies.decode(choices),
      judgments: progress.decode(choices),
      reobserve: choices.reobserve ? reobservation.byLabel[choices.reobserve] : null,
    };
  }
  return { request, decode };
}
