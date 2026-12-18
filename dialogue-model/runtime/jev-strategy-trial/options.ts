import type { ChoiceQuestion } from "../local-grounding/jev-local-test.ts";
import type { FigureId } from "../v26/contract.ts";
import type { EvidenceTable, IssueEvidenceLink, IssueRef, IssueRelation, LocalIssueId, QuoteId, QuoteRef } from "./evidence.ts";
import type { IssueAspect } from "./memory.ts";
import type { projectProgressInput } from "./progress.ts";
import type { V38Context } from "./v38-variant.ts";
import type { GapLabel } from "./memory.ts";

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
const { continues: _continues, ...otherRelations } = relationCriteria;
const relationsWithoutContinuation = { ...otherRelations,
  unrelated: "この欄で扱う追加の関係はない。補足・言い直し・応答としての継続は局所候補の欄で選ぶ。" };

type RelationQuestion = Readonly<{ issue: IssueRef; quoteId: QuoteId; question: ChoiceQuestion }>;

export function buildIssueRelationQuestions(evidence: EvidenceTable,
  routedQuotes?: ReadonlySet<QuoteId>): Readonly<Record<string, RelationQuestion>> {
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
        criteria: routedQuotes?.has(quoteId) ? relationsWithoutContinuation : relationCriteria,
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

/** What the issue is about. It tells an in-figure advance which different question to move to. */
export const ISSUE_ASPECTS = ["whole", "contrast", "orientation", "naming", "other"] as const satisfies readonly IssueAspect[];
export const newIssueAspectChoices = choiceSet<IssueAspect>(
  "この候補の論点が扱う観点を選んでください。",
  [
    ["whole", "図形全体の見立て。", "whole"],
    ["contrast", "他の図形との違い。", "contrast"],
    ["orientation", "位置や向き。", "orientation"],
    ["naming", "呼び名。", "naming"],
    ["other", "それ以外。", "other"],
  ],
);

export type GapSource = "explicit" | "suspected";

/** The visual judgment stage distinguishes a missing answer from a mismatch between the participants. */
export const V40_GAP_INSTRUCTIONS = [
  "表象のずれは、対象・特徴・見立て・呼び名について、相手の発話系列と自分の見え方や理解に食い違いが示される、または具体的に疑われることです。",
  "普通の情報質問、説明の続き、名前の採否の質問、単にまだ聞いていない情報、個人的な確信不足だけでは修復の対象にしません。直接答えればよい問いと、相手との理解のずれを区別してください。",
  "明示的な否定がなくても、同じ対象と思っている候補や特徴の対応に具体的な食い違いがあれば、ずれの可能性として扱えます。自分側の画像と公開の根拠を挙げ、材料が省略されたことを不一致や解消の根拠にしないでください。",
  "同じ図形だと共有できていれば、見立ての違いだけで別の図形の取り違えとはしません。違いが課題の進行に何を妨げるか、今調べる手掛かりがあるかを別々に判断してください。",
].join("\n");
/**
 * Unspoken gaps are the AI's own noticing against its own observations. A plain word search, small talk or a
 * partner's single, matching description is not a gap.
 */
export const newGapChoices = choiceSet<GapSource | null>(
  "相手の発話と自分側の観察・比較を照らし、まだそろっていないズレがあるかを選んでください。段取り・雑談・相づち、素直に一つへ噛み合うやりとり、単なる語探しや命名探索、個人的な確信不足だけならズレなしです。",
  [
    ["none", "ズレなし。この候補を論点にしない。", null],
    ["explicit", "会話の中で、食い違いや疑問が明示されている。", "explicit"],
    ["unnarrowed", "相手の説明が一区切りついたが、手元の候補が二つ以上あり一つに絞れない。", "suspected"],
    ["mismatch", "相手の説明と自側の見え方・向きが食い違っていそうだが、まだ言われていない。", "suspected"],
    ["doubtful", "別の図形を指していそう、または前提の共有が怪しいが、まだ言われていない。", "suspected"],
  ],
);

export const orientationGuide = "図形ごとに向きが異なります。回転だけで説明できると双方が確かめた差は残さず、接続や個数などの食い違いは区別します。回せるだけで同じとは決めず、角度を決めつけたり他の図形に当てはめたりしないでください。";

/** A local point either continues a specific existing issue or opens a new one. */
export function buildLocalGapQuestions(evidence: EvidenceTable, v38?: V38Context) {
  const guide = v38
    ? "相手の発話と自分側の観察・比較を照らし、まだそろっていないズレがあるかを選んでください。対象・特徴・見立て・呼び名を区別します。同定・理解・採否を一緒に判断する場面で、相手の提示と自側の候補を結ぶ根拠が足りなければ、一候補でもその点を拾います。" +
      "段取り・雑談・相づち、素直に一つへ噛み合うやりとり、単なる語探しや命名探索、判断を求められていない個人的な迷い、説明途中の一言だけならズレなしです。同じ一枚を共有できていれば見立ての違いだけで取り違えとはしません。" +
      "「あとで形も書くね」「いま探してる」のような段取りだけなら普通に受け、既存論点の継続や関連の欄でも背景の未決を勝手に再開しません。" +
      "呼び名としての比喩が実物と違うだけではズレにしません。対象が共有され、単に名前の採否を問われたら命名欄で扱います。" +
      (v38.orientation === "differs" ? orientationGuide : "")
    : newGapChoices.question.instructions;
  const criteria = v38 ? {
    ...newGapChoices.question.criteria,
    doubtful: newGapChoices.question.criteria.doubtful + "判断が求められているのに、一候補との対応も確かめられない場合を含む。",
  } : newGapChoices.question.criteria;
  const routedQuotes = new Set(evidence.currentHuman.filter(quoteId => evidence.localIssues.some(row => row.quoteId === quoteId)));
  const rows = evidence.localIssues.map(({ id, quoteId }) => {
    const quote = evidence.quotes[quoteId];
    const isGuard = evidence.semanticUnits?.some(unit => unit.id === quoteId && unit.kind === "whole_utterance_guard");
    const children = isGuard ? evidence.semanticUnits!.filter(unit => unit.kind === "semantic_unit" &&
      evidence.quotes[unit.id]?.turn === quote?.turn).map(unit => unit.id) : [];
    const instructions = `候補 ${id}（${quoteId}）。同じ点の補足・言い直し・応答は既存の論点に結ぶ。別の未解決点を扱う場合だけ新しい論点を立てる。` +
      (children.length ? ` 発話全体の候補。子の引用（${children.join("・")}）が拾った点と同じなら same_as_units。子が拾わなかった独立した点だけをここで扱う。` : "") +
      ` ${guide}`;
    const menu = choiceSet<string | IssueEvidenceLink>(instructions, [
      ...Object.entries(criteria).map(([label, text]) => [label, text, label] as const),
      ...(children.length ? [["same_as_units", "子の引用ですでに扱う同じ点。全体からは起票しない。", "none"] as const] : []),
      ...(routedQuotes.has(quoteId) ? evidence.existingIssues.map(({ id: issueId }, index) => [
        `continues_${index}`, `既存の論点 ${issueId} の補足・言い直し・応答。この論点を継続する。`,
        { issue: { kind: "existing", id: issueId }, quoteId, relation: "continues" },
      ] as const) : []),
    ]);
    return { id, field: `new_gap_${id}`, menu };
  });
  const menus = new Map(rows.map(({ field, menu }) => [field, menu]));
  return {
    routedQuotes,
    questions: Object.fromEntries(rows.map(({ field, menu }) => [field, menu.question])),
    issueIds(field: string, criteria: ChoiceQuestion["criteria"]) {
      const menu = menus.get(field);
      return menu ? Object.keys(criteria).flatMap(label => {
        const choice = menu.byLabel[label];
        return typeof choice === "string" ? [] : [choice.issue.id];
      }) : [];
    },
    decode(choices: Readonly<Record<string, string>>) {
      const links: IssueEvidenceLink[] = [];
      const continuations = v38 && new Map<LocalIssueId, IssueRef>();
      const gaps = Object.fromEntries(rows.map(({ id, field, menu }) => {
        const choice = menu.byLabel[choices[field]];
        if (typeof choice === "string") return [id, choice];
        links.push(choice);
        continuations?.set(id, choice.issue);
        return [id, "none"];
      }));
      return { gaps, links, ...(continuations && { continuations }) };
    },
  };
}

export type RecognizedNewIssue = Readonly<{
  id: LocalIssueId;
  gap: GapSource;
  gapLabel?: GapLabel;
  aspect: IssueAspect;
  quoteId: QuoteId;
  /** Candidate quotes merged into this issue. The first is the one Jev picked as the trigger. */
  evidence: readonly QuoteId[];
  figures: readonly FigureId[] | null;
  /** v41 A: the normalized point (a neutral question) of a new issue. Older stages leave it out. */
  point?: string;
}>;

/**
 * Keep only candidates Jev judged to be gaps. Fragments of one utterance that concern the same figures are one
 * issue; the widest span leads and the others stay as evidence.
 */
export function readNewIssues(
  evidence: EvidenceTable, gapLabels: Readonly<Partial<Record<LocalIssueId, string>>>,
  aspectLabels: Readonly<Partial<Record<LocalIssueId, string>>>,
  ownTargets: Readonly<Partial<Record<LocalIssueId, readonly FigureId[] | null>>>,
  v38?: V38Context,
): readonly RecognizedNewIssue[] {
  const picked = evidence.localIssues.flatMap(({ id, quoteId }) => {
    const gapLabel = gapLabels[id];
    const aspectLabel = aspectLabels[id];
    if (!gapLabel || !Object.hasOwn(newGapChoices.byLabel, gapLabel) ||
        !aspectLabel || !Object.hasOwn(newIssueAspectChoices.byLabel, aspectLabel)) throw new TypeError("invalid_v34_issue_kind_choice");
    const gap = newGapChoices.byLabel[gapLabel];
    return gap ? [{ id, gap, aspect: newIssueAspectChoices.byLabel[aspectLabel], quoteId, figures: ownTargets[id] ?? null }] : [];
  });
  // v38 keeps Jev's independent decisions, including an independent whole utterance and its parts.
  // Exact occurrences were deduplicated in the evidence table. Continuations and same_as_units have no new gap.
  if (v38) return picked.map(row => ({ ...row, gapLabel: gapLabels[row.id] as GapLabel, evidence: [row.quoteId] }));
  const groups = new Map<string, typeof picked>();
  for (const row of picked) {
    const quote = evidence.quotes[row.quoteId]!;
    // Fragments of one utterance about the same candidates are one issue, however Jev labelled the aspect of each.
    const key = JSON.stringify(row.figures === null
      ? [quote.turn, row.gap, row.aspect, null]
      : [quote.turn, row.gap, [...new Set(row.figures)].sort()]);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const leads = [...groups.values()].map(rows => {
    const widest = rows.reduce((best, row) => {
      const a = evidence.quotes[best.quoteId]!;
      const b = evidence.quotes[row.quoteId]!;
      return b.end - b.start > a.end - a.start ? row : best;
    });
    // The widest span leads, but a concrete aspect beats "other" from a narrower fragment.
    const aspect = widest.aspect === "other" ? rows.find(row => row.aspect !== "other")?.aspect ?? "other" : widest.aspect;
    return { ...widest, aspect, evidence: [widest.quoteId, ...rows.filter(row => row !== widest).map(row => row.quoteId)] };
  });
  // A part of an utterance that a wider flagged span already covers is not a separate issue when it names no figures of
  // its own, when the whole is an explicit mismatch, or when it is the same kind of gap about overlapping figures.
  const spanOf = (row: RecognizedNewIssue) => evidence.quotes[row.quoteId]!;
  const absorbedBy = (child: RecognizedNewIssue) => leads.find(parent => {
    if (parent === child) return false;
    const outer = spanOf(parent), inner = spanOf(child);
    const contained = outer.turn === inner.turn && outer.start <= inner.start && inner.end <= outer.end &&
      (outer.start < inner.start || inner.end < outer.end);
    if (!contained) return false;
    const overlap = !!parent.figures && !!child.figures && child.figures.some(id => parent.figures!.includes(id));
    return child.figures === null || parent.gap === "explicit" || (parent.gap === child.gap && (parent.figures === null || overlap));
  });
  const parents = new Map<RecognizedNewIssue, RecognizedNewIssue>();
  for (const child of leads) {
    let top = absorbedBy(child);
    while (top && absorbedBy(top)) top = absorbedBy(top);
    if (top) parents.set(child, top);
  }
  // The one issue keeps the narrower candidate set of what it absorbed: a wide parent (or one without figures) does not
  // blur parts that already singled out fewer candidates. Several parts name the union of their candidates.
  return leads.filter(row => !parents.has(row)).map(row => {
    const absorbed = leads.filter(child => parents.get(child) === row);
    const inside = absorbed.flatMap(child => child.figures?.length && (row.figures === null || child.figures.every(id => row.figures!.includes(id))) ? [child.figures] : []);
    const order = (id: FigureId) => row.figures?.indexOf(id) ?? 0;
    const union = [...new Set(inside.flat())].sort((a, b) => order(a) - order(b));
    const figures = union.length && (row.figures === null || union.length < row.figures.length) ? union : row.figures;
    const evidenceIds = [...new Set([...row.evidence, ...absorbed.flatMap(child => child.evidence)])];
    // A suspected gap that absorbs an explicit mismatch is no longer only the AI's own noticing: the partner said it.
    const explicit = row.gap === "suspected" ? absorbed.find(child => child.gap === "explicit") : undefined;
    if (explicit) {
      return { ...row, gap: "explicit" as const, quoteId: explicit.quoteId, aspect: explicit.aspect === "other" ? row.aspect : explicit.aspect, figures,
        evidence: [explicit.quoteId, ...evidenceIds.filter(id => id !== explicit.quoteId)] };
    }
    return { ...row, figures, evidence: evidenceIds };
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
