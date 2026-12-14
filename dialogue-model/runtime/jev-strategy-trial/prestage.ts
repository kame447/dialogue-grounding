import { fitsOneCall, JEV_WIRE } from "./jev-batch.ts";
import { jevChoiceAnswersValid } from "../decision/jev-choice-response.ts";
import type { ChoiceQuestion, JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import type { FigureId, PublicTurn } from "../v26/contract.ts";
import { decodeAttention, enumerateAttentionChoices } from "./attention.ts";
import type { Attention } from "./attention.ts";
import type { ComparisonRecognition } from "./comparison.ts";
import { buildQaMenu, decodeQaAnswer, withIssueEvidenceLinks, withQaAnswers } from "./evidence.ts";
import type { IssueEvidenceLink } from "./evidence.ts";
import type { EvidenceTable, LocalIssueId, MentionId, QaAnswer, QuoteId, VerifiedQa } from "./evidence.ts";
import { buildHumanRequestQuestions } from "./human-requests.ts";
import type { RecognizedRequests } from "./human-requests.ts";
import type { TrialProgressMode } from "./local-trial.ts";
import { buildParentCoverageBasis, issueStatus } from "./memory.ts";
import type { IssueResolution, ParentCoverage, TrialMemory } from "./memory.ts";
import { applyNamingChoices, buildHumanProposalMenu, buildNamingMenu, currentNamingAgreement, decodeNamingChoice, namingSourceIds } from "./naming.ts";
import type { NamingAuthority, NamingChoice, NamingLedger } from "./naming.ts";
import { buildV38HumanProposalMenu, v38CoverageQuestion } from "./naming-v38.ts";
import {
  buildIssueRelationQuestions, buildLocalGapQuestions, buildSavedRelinkQuestions, choiceSet, newGapChoices, newIssueAspectChoices, readIssueRelations,
  readNewIssues, resolutionBases,
} from "./options.ts";
import type { IssueRelationAssessment, RecognizedNewIssue, ResolutionBasis } from "./options.ts";
import { anchorIssueProgress, planQuoteReferences, questionQuoteReferences, quoteTableForScope } from "./plan-paged.ts";
import { jevLimitEvent } from "./jev-limit-guard.ts";
import type { PlanStateMode } from "./plan.ts";
import { projectProgressInput } from "./progress.ts";
import type { ProgressFacts, ReferentSnapshot } from "./progress.ts";
import type { V38Context } from "./v38-variant.ts";
import { orientationGuide } from "./options.ts";
import { v38ProgressQuestions } from "./transition-v38.ts";
import type { V38Judgment } from "./transition-v38.ts";

export type RecognitionInput = Readonly<{
  task: string;
  figures: readonly FigureId[];
  evidence: EvidenceTable;
  comparison: ComparisonRecognition;
  previousAttention: Attention | null;
  progressMode: TrialProgressMode;
  namingAuthority?: NamingAuthority;
  agreedFixes?: boolean;
  /** Next-version (v38) behaviour only. Absent for v34–v37, whose requests stay byte-identical. */
  v38?: V38Context;
  disableAutoMerge?: boolean;
  planStateMode?: PlanStateMode;
  progress: ProgressFacts;
  /** Prior memory. Naming, resolution and coverage are decided here, before any plan question. */
  memory: TrialMemory;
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
  reobserve: FigureId | Readonly<{ figureId: FigureId; quoteId: QuoteId }> | null;
  /** Existing issues closed by public evidence this turn. */
  resolutions: readonly Readonly<{ issueId: string; resolution: IssueResolution }>[];
  /** Naming offers Jev selected, applied in order: withdrawals first, then agreements and proposal permissions. */
  naming: readonly NamingChoice[];
  /** The ledger after this turn's selected naming choices. Coverage and issue status are read against it. */
  namingLedger: NamingLedger;
  /** Issues closed because an agreed upper-level name covers them. Distinct from a public resolution. */
  parentCoverage: readonly Readonly<{ issueId: string; coverage: ParentCoverage }>[];
}>;

export type PrestageResult = RecognizedPrestage | Readonly<{ status: "unavailable"; evidence: EvidenceTable }>;
export type ReplyDuty = Readonly<{ quoteId: QuoteId; kind: "answer" | "clarify" | "uncertain" }>;
export type ProgressJudgment = V38Judgment | Readonly<{
  issueId: string; actual: string; continueHere: string; benefitElsewhere: string; transition?: never;
}>;

export function replyQuestions(evidence: EvidenceTable, v38?: V38Context) {
  const rows = (v38?.participantV39 ? [] : evidence.currentHuman).map((quoteId, index) => ({
    name: `reply_${index}`,
    menu: choiceSet<ReplyDuty | null>(
      `公開の引用 ${quoteId} について、相手への直接の返答が必要かを選んでください。論点の保留・持ち越しとは独立です。` +
        (v38 ? "説明の中の問いも含め、直接の問いを含む該当部分で選びます。発話全体では、部分の引用が拾わなかった問いだけを扱ってください。" : ""),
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
  if (input.v38) return v38ProgressQuestions(input.v38.variant, rows, outlook, input.memory);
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

function buildReobservationQuestion(input: RecognitionInput) {
  const figures = input.reobserveFigures ?? [];
  if (!input.agreedFixes) return figures.length ? choiceSet<FigureId | null>(
    "自側の観察を一箇所だけ先に確かめる必要がありますか。公開のやりとりと自側の資料から選んでください。",
    [["none", "追加観察なし。", null], ...figures.map(id => [id, `自側の ${id} を確かめる。`, id] as const)],
  ) : null;

  const { evidence } = input;
  const choices = evidence.currentHuman.flatMap(quoteId => {
    const quote = evidence.quotes[quoteId];
    if (quote?.speaker !== "human" || quote.text.length > 480) return [];
    return figures.map(figureId => [`${quoteId}_${figureId}`, `公開引用 ${quoteId} の記述を自側の ${figureId} で照合する。`,
      { figureId, quoteId }] as const);
  });
  return choices.length ? choiceSet<RecognizedPrestage["reobserve"]>(
    "自側の見え方を画像で確かめる必要がある場合、照合したい今回の相手の記述の引用と自側の図形一つを選んでください。応答・依頼・名前の案だけなら none。記述を伴う場合も照合する記述の部分だけを選び、発話全体は全体が一つの照合記述である場合だけ選んでください。" +
      (input.v38 ? "名前の確定・過去の合意・同じものかという問いだけなら画像からは判定できません。新たに照合すべき形の記述がなければ none。" : ""),
    [["none", "追加観察なし。", null], ...choices],
  ) : null;
}

/**
 * The first-stage request. Issues in `selection.background` were judged unrelated to this utterance by the triage call:
 * they are not asked about again, count as assessed and unrelated to every current quote, and so stay waiting for the
 * plan stage and can be called back. Without a selection every open issue is asked about.
 */
export function prepareJevRecognition(input: RecognitionInput, selection?: Readonly<{ background: ReadonlySet<string> }>) {
  const background = selection?.background ?? new Set<string>();
  const { evidence, figures } = input;
  const memory = input.memory;
  // An issue already closed by an agreed upper-level name is not asked about again every turn (links, requests,
  // saved-quote relinks, progress, resolution), which keeps a long history inside the question limit. A name withdrawn
  // in this call reopens it for the plan stage; only the coverage question below stays, so the retraction is handled.
  const isCovered = (id: string) => {
    const saved = memory.issues.find(issue => issue.id === id);
    return !!saved && issueStatus(saved, memory.naming) === "covered";
  };
  const hidden = (id: string) => isCovered(id) || background.has(id);
  const askedIssues = evidence.existingIssues.filter(({ id }) => !hidden(id));
  const askedProgress = { ...input.progress, issueFacts: input.progress.issueFacts.filter(({ issue }) => issue.kind !== "existing" || !hidden(issue.id)) };
  let modelEvidence = evidence;
  if (input.planStateMode === "compact_with_evidence" && background.size) {
    // The triage pages already saw these issue citations. Keep independent public context and
    // quotes shared by visible issues, and return the original evidence table for the planner.
    const backgroundQuotes = new Set(evidence.existingIssues.filter(({ id }) => background.has(id))
      .flatMap(row => [...row.evidence, ...(row.unlocatedEvidence ?? []).flatMap(group => group.candidates)]));
    const { quotes, existingIssues: _allIssues, ...context } = evidence;
    const visible = planQuoteReferences({ ...context, askedIssues, askedProgress, naming: namingSourceIds(memory.naming) });
    modelEvidence = { ...evidence, quotes: Object.fromEntries(Object.entries(quotes)
      .filter(([id]) => !backgroundQuotes.has(id as QuoteId) || visible.has(id))) };
  }
  const asked: EvidenceTable = { ...modelEvidence, existingIssues: askedIssues };
  const attention = enumerateAttentionChoices(figures);
  const localGaps = input.agreedFixes ? buildLocalGapQuestions(asked, input.v38) : null;
  const relations = buildIssueRelationQuestions(asked, localGaps?.routedQuotes);
  const projected = projectProgressInput(askedProgress, modelEvidence, input.publicTurns ?? [], undefined, input.v38);
  const relinks = buildSavedRelinkQuestions(asked, projected);
  const requests = buildHumanRequestQuestions(asked, figures, input.v38,
    !!input.v38?.combo && figures.some(id => currentNamingAgreement(memory.naming, id)));
  const replies = replyQuestions(evidence, input.v38);
  const progress = progressQuestions({ ...input, evidence: asked });
  const reobservation = buildReobservationQuestion(input);
  const qa = buildQaMenu(evidence);
  // The relation assessment is answered in this same call, so any current quote may turn out to be a resolving one.
  const bases = resolutionBases({ ...asked, links: asked.existingIssues.flatMap(({ id }) => evidence.currentHuman.map(quoteId =>
    ({ issue: { kind: "existing", id }, quoteId, relation: "possible_resolution" }) as const)) });
  const latestAiTurn = evidence.latestAi ? evidence.quotes[evidence.latestAi]?.turn ?? 0 : 0;
  const resolveRows = Object.values(bases).length ? asked.existingIssues.map(({ id, evidence: saved }, index) => {
    const savedQuotes = saved.filter(quoteId => {
      const quote = evidence.quotes[quoteId];
      return quote && quote.turn <= latestAiTurn;
    });
    const criteria = Object.fromEntries(savedQuotes.map(quoteId => [quoteId, quoteId]));
    return {
      id,
      basis: `resolve_${index}`,
      add: savedQuotes.length ? `resolve_saved_quote_${index}` : undefined,
      exclude: savedQuotes.length > 1 ? `resolve_saved_exclude_${index}` : undefined,
      savedQuotes,
      questions: {
        [`resolve_${index}`]: {
          type: "choice",
          instructions: `論点 ${id} が公開の根拠で解消したかを選ぶ。解消したなら、共通の根拠表で示す実際の公開根拠を選ぶ。まだ解消していないなら none。` +
            (input.v38 ? "同じ対象の共有と見立てや名称の一致は別々に判断してください。" : "") +
            (input.v38?.orientation === "differs" ? orientationGuide : ""),
          criteria: { none: "解消していない。", ...Object.fromEntries(Object.entries(bases).map(([label, ids]) => [label, ids.join(" と ")])) },
        } satisfies ChoiceQuestion,
        ...(savedQuotes.length && { [`resolve_saved_quote_${index}`]: {
          type: "choice",
          instructions: `${id} を解消する場合、主な根拠に加える収録済みの公開引用があれば1件選ぶ。`,
          criteria: { none: "旧引用を1件追加する指定はない。", ...criteria },
        } satisfies ChoiceQuestion }),
        ...(savedQuotes.length > 1 && { [`resolve_saved_exclude_${index}`]: {
          type: "choice",
          instructions: `${id} を解消する場合、訂正・撤回された旧引用を1件除き、ほかの収録済みの旧引用を主な根拠に加える。除く引用が主な根拠や追加欄に含まれていても取り除く。`,
          criteria: { none: "除外の指定はない。", ...criteria },
        } satisfies ChoiceQuestion }),
      } as Record<string, ChoiceQuestion>,
    };
  }) : [];
  const namingMenu = buildNamingMenu({ evidence: modelEvidence, figures, ledger: memory.naming, namingAuthority: input.namingAuthority,
    ...(input.v38?.participantV39 && { participantV39: true }),
    ...(input.agreedFixes && { agreedFixes: true, publicTurns: input.publicTurns }) });
  const humanProposals = input.v38 ? buildV38HumanProposalMenu(modelEvidence, memory.naming, figures, input.v38.participantV39)
    : input.agreedFixes ? buildHumanProposalMenu(modelEvidence, memory.naming) : null;
  const namingQuestions = namingMenu.map(({ figureId, criteria }, index) => ({
    name: `naming_${index}`, figureId,
    question: { type: "choice", instructions: `${figureId} の命名を論点の解消や移行から独立に判断する。` +
      (input.v38?.participantV39 ? "共同命名に十分な対象共有や、既存の案への受諾・撤回の公開根拠を判断する。名前を提案するタイミングや発話はTerraに委ねる。agree・retractもTerraが発話とともに申告するまで台帳には確定しない。" : "") +
      (input.v38 ? "自分の提案への合意には、その名前を相手が受け入れた引用が必要。似た別名の希望や次へ移る求めだけなら合意にしない。相手の案の採否は partner 欄で選ぶ。" : ""),
      criteria } satisfies ChoiceQuestion,
  }));
  const coverageRows = evidence.existingIssues.flatMap(({ id, figures: issueFigures }, index) => {
    if (!issueFigures.length || background.has(id)) return [];
    const reachable = issueFigures.every(figureId => currentNamingAgreement(memory.naming, figureId) ||
      Object.keys(namingMenu.find(row => row.figureId === figureId)?.byLabel ?? {}).some(label => label.startsWith("agree_")));
    if (!reachable && !input.v38) return [];
    // A covered issue only matters here if one of its upper-level names can be withdrawn in this call.
    if (isCovered(id) && !issueFigures.some(figureId => Object.keys(namingMenu.find(row => row.figureId === figureId)?.byLabel ?? {}).some(label => label.startsWith("retract_")))) return [];
    if (input.v38) return [{ id, figures: issueFigures, field: `parent_coverage_${index}`,
      question: v38CoverageQuestion(id, issueFigures, reachable, memory.naming) }];
    return [{ id, figures: issueFigures, field: `parent_coverage_${index}`, question: {
      type: "choice",
      instructions: `論点 ${id} は上位の名前の合意により、解消とは別に、今後この点を追及しなくても作業できますか。この手番で名前を撤回する図形の合意は使えません。`,
      criteria: { keep_open: "この点を別に扱う余地を残す。", covered: "現在の上位の合意で作業できる。追及不要として記録する。" },
    } satisfies ChoiceQuestion }];
  });
  const mentions = Object.entries(evidence.mentions).map(([name]) => {
    const id = name as MentionId;
    return { id, name: `referent_${id}`, menu: figureChoices(
      `公開の言及 ${id} が指す自側の図形候補を選んでください。その言及の図形と実際に取り組む図形は区別します。`,
      figures, "いずれの図形も指していない。",
    ) };
  });
  const newTargets = evidence.localIssues.map(({ id, quoteId }) => ({
    id, name: `new_target_${id}`, menu: figureChoices(
      input.v38
        ? `候補 ${id}（${quoteId}）で新規・継続の論点が扱う図形を選ぶ。意見や名前が未確定でも、指す図形が一つならその図形。比較に使っただけの図形は除く。対象が分からなければ unknown。`
        : `候補 ${id}（${quoteId}）にズレがある場合、手元で同定できていない候補の図形集合を選んでください。比較の物差しに言及しただけの図形は含めません。`,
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
    ...Object.fromEntries(resolveRows.flatMap(row => Object.entries(row.questions))),
    ...Object.fromEntries(namingQuestions.map(({ name, question }) => [name, question])),
    ...humanProposals?.questions,
    ...Object.fromEntries(coverageRows.map(({ field, question }) => [field, question])),
    ...Object.fromEntries(evidence.localIssues.flatMap(({ id, quoteId }) => [
      [`new_gap_${id}`, localGaps?.questions[`new_gap_${id}`] ??
        { ...newGapChoices.question, instructions: `候補 ${id}（${quoteId}）。 ${newGapChoices.question.instructions}` }],
      [`new_aspect_${id}`, { ...newIssueAspectChoices.question, instructions: `候補 ${id}（${quoteId}）。 ${newIssueAspectChoices.question.instructions}` }],
    ])),
    ...Object.fromEntries(newTargets.map(({ name, menu }) => [name, menu.question])),
    ...Object.fromEntries(qaQuestions.map(({ name, question }) => [name, question])),
    ...requests.questions,
    ...replies.questions,
    ...progress.questions,
    ...(reobservation && { reobserve: reobservation.question }),
  };
  const wireState = {
    task: input.task,
    ...(input.v38 && { recentDialogue: input.publicTurns?.filter(row => row.turn <= evidence.throughTurn)
      .slice(-6).map(({ turn, speaker, text }) => ({ turn, speaker, text: text.slice(0, 320) })) ?? [] }),
    evidence: { quotes: projected.quotes },
    currentHuman: evidence.currentHuman,
    ...(evidence.semanticUnits && { semanticUnits: evidence.semanticUnits }),
    latestAi: evidence.latestAi,
    mentions: evidence.mentions,
    existingIssues: asked.existingIssues,
    localIssues: evidence.localIssues,
    extractions: evidence.extractions,
    figures,
    comparison: input.comparison,
    previousAttention: input.previousAttention,
    progress: projected.progress,
  };
  const request: JevChoiceInput = { state: JSON.stringify(wireState), questions };
  const allowed = Object.fromEntries(Object.entries(questions).map(([key, value]) => [key, Object.keys(value.criteria)]));

  const issueByField = new Map<string, string>();
  for (const [field, row] of Object.entries(relations)) issueByField.set(field, row.issue.id);
  for (const row of resolveRows) for (const field of Object.keys(row.questions)) issueByField.set(field, row.id);
  for (const row of coverageRows) issueByField.set(row.field, row.id);
  for (const [index, row] of askedIssues.entries()) {
    if (input.v38) issueByField.set(`transition_${index}`, row.id);
    for (const prefix of ["relink_saved", "progress", "outlook", "hold_binding", "practical_binding"]) issueByField.set(`${prefix}_${index}`, row.id);
  }
  const namingByField = new Map(namingQuestions.map(row => [row.name, row.figureId]));
  const qaByField = new Map(qaQuestions.map(row => [row.name, row.id]));

  function scope(fields: JevChoiceInput["questions"], summary = false) {
    const keys = Object.keys(fields);
    const cite = questionQuoteReferences(fields);
    const issues = new Set(keys.flatMap(key => issueByField.get(key) ?? []));
    if (localGaps) for (const [field, question] of Object.entries(fields)) {
      for (const id of localGaps.issueIds(field, question.criteria)) issues.add(id);
    }
    const figures = new Set(keys.flatMap(key => namingByField.get(key) ?? []));
    if (humanProposals && keys.some(key => Object.hasOwn(humanProposals.questions, key))) {
      wireState.figures.forEach(figureId => figures.add(figureId));
    }
    const qa = new Set(keys.flatMap(key => qaByField.get(key) ?? []));
    const local = new Set(keys.flatMap(key => /^(?:new_gap|new_aspect|new_target)_(local_\d+)$/u.exec(key)?.[1] ?? []));
    const mentions = new Set(keys.flatMap(key => key.startsWith("referent_") ? [key.slice(9)] : []));
    // Direction and binding labels can name other issues, including a requested destination outside the current topic.
    for (const [field, question] of Object.entries(fields)) if (Object.hasOwn(requests.questions, field)) {
      const words = new Set([question.instructions, ...Object.values(question.criteria)].join(" ").match(/[A-Za-z0-9_-]+/gu));
      for (const id of askedIssues.map(row => row.id)) if (words.has(id)) issues.add(id);
      if (field === "request_direction") for (const row of wireState.localIssues) if (words.has(row.id)) local.add(row.id);
    }
    for (const row of coverageRows) if (Object.hasOwn(fields, row.field)) row.figures.forEach(id => figures.add(id));

    const current = new Set<string>([...evidence.currentHuman, ...(evidence.latestAi ? [evidence.latestAi] : [])]);
    const issueFacts = projected.progress.issueFacts.filter(row => issues.has(row.issue.id));
    const naming = projected.progress.naming.filter(row => figures.has(row.figureId));
    const existingIssues = evidence.existingIssues.filter(row => issues.has(row.id));
    const localIssues = wireState.localIssues.filter(row => local.has(row.id));
    const extras = projected.progress.qa.filter(row => qa.has(row.id) || issueFacts.some(fact => fact.questionIds.includes(row.id)));
    const visualChoice = keys.some(field => /^(?:attention$|reobserve$|referent_|new_(?:gap|aspect|target)_|request_destination_)/u.test(field));
    const relevantFigures = new Set([...figures, ...existingIssues.flatMap(row => row.figures), ...extras.flatMap(row => row.figures)]);
    const makeState = (compact: boolean) => {
      const scoped = {
        task: input.task, currentHuman: wireState.currentHuman, semanticUnits: wireState.semanticUnits, latestAi: wireState.latestAi,
        ...(input.v38 && fields.request_direction && { recentDialogue: wireState.recentDialogue }),
        figures: wireState.figures, previousAttention: wireState.previousAttention,
        comparison: compact && !visualChoice ? { ...wireState.comparison,
          figures: Object.fromEntries(Object.entries(wireState.comparison.figures).filter(([id]) => relevantFigures.has(id))) } : wireState.comparison,
        mentions: Object.fromEntries(Object.entries(wireState.mentions).filter(([id]) => mentions.has(id))),
        existingIssues: compact ? existingIssues.map(row => ({ ...row, point: row.evidence.find(id =>
          projected.quotes[id]?.text === row.point) ?? row.point, evidenceCount: row.evidence.length,
          evidence: row.evidence.filter((id, index) => index === 0 || index === row.evidence.length - 1 || current.has(id)) })) : existingIssues,
        localIssues,
        extractions: wireState.extractions.filter(row => localIssues.some(issue => issue.quoteId === row.quoteId) || cite.has(row.quoteId)),
        progress: {
          ...projected.progress,
          issueFacts: compact ? anchorIssueProgress(issueFacts) : issueFacts,
          naming: compact ? naming.map(row => ({ ...row, proposals: row.proposals.map((proposal, index) =>
            cite.has(proposal.quoteId) || (row.agreement && "proposalIndex" in row.agreement && row.agreement.proposalIndex === index) ||
            (row.lastWithdrawal && "proposalIndex" in row.lastWithdrawal.agreement && row.lastWithdrawal.agreement.proposalIndex === index)
              ? proposal : null) })) : naming,
          qa: extras,
          referents: projected.progress.referents.filter(row => mentions.has(row.id) || cite.has(row.quoteId)),
        },
      };
      return JSON.stringify({ ...scoped, evidence: {
        ...(compact && { quoteGuide: "引用IDは q_手番_開始位置_終了位置。本文と話者を示す。" }),
        quotes: quoteTableForScope(projected.quotes, scoped, fields, summary, current, compact),
      } });
    };
    const full = makeState(false);
    return full.length <= JEV_WIRE.stateChars && !summary ? full : makeState(true);
  }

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
    const localDisposition = localGaps?.decode(choices);
    const quoteLinks = [...selectedRelations.quoteLinks, ...selectedRelinks.map(({ link }) => link), ...(localDisposition?.links ?? [])];
    const addedQuotes = Object.fromEntries(selectedRelinks.flatMap(({ quote }) =>
      Object.hasOwn(evidence.quotes, quote.id) ? [] : [[quote.id, quote]]));
    const rebound = Object.keys(addedQuotes).length
      ? { ...evidence, quotes: Object.freeze({ ...evidence.quotes, ...addedQuotes }) } : evidence;
    const withLinks = (links: readonly IssueEvidenceLink[]) => withQaAnswers(withIssueEvidenceLinks(rebound, links), answers);
    let updated = withLinks(quoteLinks);
    // Order: corrections and withdrawals, resolution of existing issues, naming, coverage by upper-level names, new gaps.
    const resolutions = resolveRows.flatMap(({ id, basis, add, exclude, savedQuotes }) => {
      const label = choices[basis];
      if (label === "none") return [];
      const primary = bases[label];
      const additional = add ? choices[add] : "none";
      const excluded = exclude ? choices[exclude] : "none";
      const included = excluded !== "none" ? savedQuotes : additional === "none" ? [] : [additional as QuoteId];
      const [first, ...rest] = [...new Set([...primary, ...included])].filter(quoteId => quoteId !== excluded);
      const resolved: ResolutionBasis = [first, ...rest];
      return [{ issueId: id, resolution: { turn: evidence.throughTurn + 1, evidence: resolved } }];
    });
    const backgroundAssessed = evidence.existingIssues.filter(({ id }) => background.has(id)).flatMap(({ id }) =>
      evidence.currentHuman.map(quoteId => ({ issue: { kind: "existing", id }, quoteId }) as const));
    const resolved = new Set(resolutions.map(({ issueId }) => issueId));
    const selectedNaming = namingQuestions.map(({ name, figureId }) => {
      const choice = decodeNamingChoice(namingMenu, figureId, choices[name]);
      if (!choice) throw new TypeError("invalid_v34_naming_choice");
      return choice;
    });
    const ordered = [...selectedNaming.filter(choice => choice.kind === "retract"), ...selectedNaming.filter(choice => choice.kind !== "retract"),
      ...humanProposals?.decode(field => choices[field], values, coverageRows) ?? []];
    const namingLedger = applyNamingChoices(memory.naming, ordered, evidence.throughTurn + 1);
    const parentCoverage = coverageRows.flatMap(({ id, figures: issueFigures, field }) => {
      if (resolved.has(id) || choices[field] !== "covered") return [];
      const parents = buildParentCoverageBasis(namingLedger, issueFigures);
      return parents ? [{ issueId: id, coverage: { turn: evidence.throughTurn, parents, decision: "covered" as const } }] : [];
    });
    const gaps = localDisposition?.gaps ?? Object.fromEntries(evidence.localIssues.map(({ id }) => [id, choices[`new_gap_${id}`]]));
    const aspects = Object.fromEntries(evidence.localIssues.map(({ id }) => [id, choices[`new_aspect_${id}`]]));
    const targets = Object.fromEntries(newTargets.map(({ id, name, menu }) => [id, menu.byLabel[choices[name]]]));
    // A continuation can locate an unknown issue. Require the same single target in both
    // Jev decisions for this citation. A competing target keeps the issue open as unknown.
    if (input.v38 && localDisposition?.continuations?.size) {
      const continued = localDisposition.continuations;
      updated = { ...updated, existingIssues: updated.existingIssues.map(issue => {
        if (issue.figures.length || !memory.issues.find(row => row.id === issue.id)?.gap?.targetUncertain) return issue;
        const ids = new Set<FigureId>();
        let grounded = false;
        for (const { id, quoteId } of evidence.localIssues) {
          if (continued.get(id)?.id !== issue.id) continue;
          const target = targets[id];
          const mention = values[`m_${quoteId.slice(2)}`];
          for (const figure of [...(target ?? []), ...(mention ?? [])]) ids.add(figure);
          if (target?.length === 1 && mention?.length === 1 && target[0] === mention[0]) grounded = true;
        }
        return grounded && ids.size === 1 ? { ...issue, figures: [...ids] } : issue;
      }) };
    }
    // A gap over the same two or more candidates as an issue that is still open continues that issue instead of
    // starting a second one, so what already happened on it (a hold already used) is not forgotten.
    const sameFigures = (first: readonly string[], second: readonly string[]) =>
      first.length === second.length && [...first].sort().join("\u0000") === [...second].sort().join("\u0000");
    const joined: IssueEvidenceLink[] = [];
    const newIssues = readNewIssues(updated, gaps as Partial<Record<LocalIssueId, string>>, aspects as Partial<Record<LocalIssueId, string>>, targets, input.v38).filter(found => {
      if (input.agreedFixes || input.disableAutoMerge || !found.figures || found.figures.length < 2) return true;
      const existing = memory.issues.find(issue => !resolved.has(issue.id) && issueStatus(issue, namingLedger) === "open" &&
        sameFigures(issue.figures, found.figures!));
      if (!existing) return true;
      for (const quoteId of found.evidence) joined.push({ issue: { kind: "existing", id: existing.id }, quoteId, relation: "continues" });
      return false;
    });
    const allLinks = [...quoteLinks, ...joined.filter(link => !quoteLinks.some(other =>
      other.issue.kind === "existing" && link.issue.kind === "existing" && other.issue.id === link.issue.id && other.quoteId === link.quoteId))];
    return {
      status: "ok",
      evidence: joined.length ? withLinks(allLinks) : updated,
      // A background issue was not asked about: it counts as assessed and unrelated to every current quote, so it stays
      // waiting for the plan stage and can be called back the next time the partner touches it.
      relations: { ...selectedRelations, assessed: [...selectedRelations.assessed, ...backgroundAssessed], quoteLinks: allLinks },
      attention: selectedAttention,
      referents: { status: "recorded", throughTurn: updated.throughTurn, values, unknown },
      newIssues,
      requests: requests.decode(choices, localDisposition?.continuations),
      replies: replies.decode(choices),
      judgments: progress.decode(choices, updated),
      reobserve: reobservation?.byLabel[choices.reobserve] ?? null,
      resolutions, naming: ordered, namingLedger, parentCoverage,
    };
  }
  return { request, decode, scope };
}


const triageChoices = {
  unrelated: "今回の相手の発話とは明らかに関係せず、背景のまま保つ。",
  active: "今回の発話に触れている、応じている、または影響を受ける。",
  uncertain: "関係するかどうか判断できない。",
} as const;

/**
 * When the open issues would not fit one call, each is first sorted as unrelated, active or uncertain. Active and
 * uncertain issues are both asked about in full afterwards; only an explicit `unrelated` leaves the detailed call.
 * The issues are sorted in as many calls as needed (never dropped); each carries the same turn context.
 */
export function buildTriage(input: RecognitionInput): null | Readonly<{
  requests: readonly JevChoiceInput[];
  decode(raw: unknown): ReadonlySet<string>;
}> {
  const { evidence, memory } = input;
  if (fitsOneCall(prepareJevRecognition(input).request)) return null;
  const open = evidence.existingIssues.filter(({ id }) => {
    const saved = memory.issues.find(issue => issue.id === id);
    return !saved || issueStatus(saved, memory.naming) !== "covered";
  });
  const quote = (id: string) => evidence.quotes[id as QuoteId];
  const common = {
    task: input.task,
    currentHuman: evidence.currentHuman.map(quote),
    latestAi: evidence.latestAi ? quote(evidence.latestAi) : null,
    figures: input.figures,
  };
  const row = ({ id, point, figures, evidence: saved }: (typeof open)[number]) => ({
    id, point, figures, evidence: saved.map(quote).filter(Boolean),
    attempts: (memory.issues.find(issue => issue.id === id)?.attempts ?? []).map(({ kind, turn }) => ({ kind, turn })),
  });
  const instructions = (id: string) => `既存の論点 ${id} が今回の相手の発話に関係するかを選ぶ。明らかに関係しないときだけ unrelated にする。保留中・待機中でも、相手が今回触れ得る、または今扱う可能性があるなら active、判断できないなら uncertain。unrelated にしても論点は残り、後で呼び戻せる。`;
  const requests: JevChoiceInput[] = [];
  let chunk: typeof open = [];
  const retainedForPrestage = new Set<string>();
  const make = (rows: typeof open, compact = false): JevChoiceInput => ({
    state: JSON.stringify({ ...common, existingIssues: rows.map(row).map(item => {
      if (!compact) return item;
      const source = item.evidence.find(quote => quote?.text === item.point);
      return { ...item, point: source?.id ?? item.point,
        evidence: [...new Set([item.evidence[0], source, item.evidence.at(-1)].filter(Boolean))],
        attempts: item.attempts.length ? [item.attempts.at(-1)] : [], attemptCount: item.attempts.length };
    }) }),
    questions: Object.fromEntries(rows.map(({ id }) => [`triage_${id}`, { type: "choice", instructions: instructions(id), criteria: triageChoices } satisfies ChoiceQuestion])),
  });
  function enqueue(rows: typeof open) {
    const full = make(rows);
    if (input.planStateMode !== "compact_with_evidence" || !jevLimitEvent(full)) requests.push(full);
    else {
      // A single unusually long issue still reaches detailed assessment even if triage sees only its anchors.
      for (const item of rows) retainedForPrestage.add(item.id);
      requests.push(make(rows, true));
    }
  }
  for (const issue of open) {
    const next = [...chunk, issue];
    if (chunk.length && (next.length > JEV_WIRE.questions || make(next).state.length > JEV_WIRE.stateChars - 2_000)) {
      enqueue(chunk);
      chunk = [issue];
    } else {
      chunk = next;
    }
  }
  if (chunk.length) enqueue(chunk);
  const allowed = Object.fromEntries(open.map(({ id }) => [`triage_${id}`, Object.keys(triageChoices)]));
  return {
    requests,
    decode(raw: unknown): ReadonlySet<string> {
      if (!jevChoiceAnswersValid(raw, allowed)) throw new TypeError("invalid_v34_triage_response");
      const answers = raw as Record<string, { choice: string }>;
      return new Set(open.filter(({ id }) => !retainedForPrestage.has(id) && answers[`triage_${id}`].choice === "unrelated").map(({ id }) => id));
    },
  };
}
