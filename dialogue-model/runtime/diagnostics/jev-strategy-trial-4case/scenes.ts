import type { JevChoiceInput } from "../../local-grounding/jev-local-test.ts";
import { createTrialMemory } from "../../jev-strategy-trial/memory.ts";
import type { TrialMemory } from "../../jev-strategy-trial/memory.ts";
import type { PublicTurn } from "../../v26/contract.ts";

/**
 * The four first scenes on board b0 (s-0001..s-0004). Public text is synthetic. The expectations and the scripted Jev
 * answers belong to the harness only: they are never sent to a model.
 */
export type Stage = "prestage" | "plan" | "plan_details";
export type SceneId = string;
export type Choices = Readonly<Record<string, string>>;
type Answerer = (stage: Stage, request: JevChoiceInput) => Choices;

export type Scene = Readonly<{
  id: SceneId;
  /** The prepared board the scene runs on. */
  board?: "b0" | "b1";
  title: string;
  publicTurns: readonly PublicTurn[];
  prior: TrialMemory;
  /** The Jev stages that must be sent, in order. */
  stages: readonly Stage[];
  /** What the scripted Jev picks at each stage. Fields not listed take the first (neutral) label. */
  choose: Answerer;
  expect: Readonly<{
    gap: "none" | "explicit" | "suspected";
    figures: readonly string[];
    /** Bypass-enabled execution's action on the open issue, and repair-first's. */
    bypass: string | null;
    repairFirst: string | null;
    /** Terra requests of the two conditions must be byte-identical. */
    sameGeneration: boolean;
    /** What the second stage selects (default stay). */
    root?: "stay" | "advance" | "revisit";
    /** The AI has already held on this issue. */
    aiHoldUsed?: boolean;
  }>;
}>;

export const quoteOf = (turn: number, text: string, start = 0, end = text.length) => `q_${turn}_${start}_${end}` as const;
export const S1 = "s-0001", S2 = "s-0002", S3 = "s-0003", S4 = "s-0004";
const ALL = [S1, S2, S3, S4];

/** The label of a figure-set question for exactly these figures. */
export function figuresLabel(request: JevChoiceInput, wanted: readonly string[]): string {
  const state = JSON.parse(request.state) as { figures: string[] };
  const mask = state.figures.reduce((sum, id, index) => wanted.includes(id) ? sum + (1 << index) : sum, 0);
  return `figures_${mask}`;
}

/** Answers common to every prestage: attention and mentions follow the figures the scene is about. */
export function prestage(request: JevChoiceInput, figures: readonly string[], extra: (field: string) => string | undefined): Choices {
  const state = JSON.parse(request.state) as { figures: string[]; currentHuman: string[] };
  const index = figures.map(id => state.figures.indexOf(id) + 1).sort();
  const attention = index.length > 1 ? `cmp${index.join("")}` : index.length ? `single_${index[0]}` : "global";
  return Object.fromEntries(Object.keys(request.questions).flatMap(field => {
    const own = extra(field);
    if (own !== undefined) return [[field, own]];
    if (field === "attention") return [[field, attention]];
    if (field.startsWith("referent_")) return [[field, figures.length ? figuresLabel(request, figures) : "none"]];
    return [];
  }));
}

const direct = "私のほうは下側中央から縦に張り出していて、右端は二本の斜辺で尖っています。同じ形ですか？";
const A_TEXT = "上に二つの切れ込みがあって、間に山がある形を見ています。";
const A_T1 = "では上側に切れ込みがある形から見ていきましょうか。";
const A_T2 = "はい、上側に切れ込みがあるあたりを一緒に見ましょう。特徴を教えてください。";
const B_AI = "上縁に二つのV字の切れ込みと間の山があって、右端が斜めと水平の辺で尖っている形を見ています。";
const B_HUMAN = "はい、私もその形です。下側も長い水平辺で突き出しがなくて、右端も斜めと水平で尖っています。";
const C1_AI = "右端が先端から左へ水平な下縁になっている形を見ています。";
const C2_1 = "下側の中央から縦長の直線的な張り出しが下に伸びている形を見ています。";
const C2_2 = "なるほど、下に縦長の張り出しがあるんですね。いま手元の図形と見比べているんですが、まだちょっと決めきれなくて…";
const C2_3 = "上側も、左から斜めに上がって短い水平辺のあと右に下がる形でした。";

const c2Seed = createTrialMemory({
  newIssues: [{
    id: "gap_1", point: C2_1, figures: [S3, S4], evidence: [quoteOf(1, C2_1)],
    gap: { origin: "suspected", quoteId: quoteOf(1, C2_1), aspect: "whole", publiclyDisclosedTurn: 2 },
  }],
  attempts: [{ issueId: "gap_1", attempt: { id: "attempt_2_1", turn: 2, evidence: [quoteOf(1, C2_1)], kind: "hold", origin: { kind: "ai" } } }],
});

export const linkCurrent = (field: string, request: JevChoiceInput, relation: string) => {
  const quote = /^link_\d+_(q_.+)$/u.exec(field)?.[1];
  const current = (JSON.parse(request.state) as { currentHuman: string[] }).currentHuman;
  return quote && current.includes(quote) ? relation : undefined;
};

export const SCENES: readonly Scene[] = [
  {
    id: "A", title: "P3 の陽性対照：共有焦点の上で候補が二つに割れる",
    publicTurns: [{ turn: 1, speaker: "human", text: A_T1 }, { turn: 2, speaker: "ai", text: A_T2 }, { turn: 3, speaker: "human", text: A_TEXT }],
    prior: createTrialMemory(),
    stages: ["prestage", "plan", "plan_details"],
    choose: (stage, request) => stage === "prestage"
      ? prestage(request, [S1, S2], field => field.startsWith("new_gap_") ? "unnarrowed" :
        field.startsWith("new_target_") ? figuresLabel(request, [S1, S2]) : undefined)
      : stage === "plan" ? { turn_plan: "stay" } : { row_stay_0: "hold" },
    expect: { gap: "suspected", figures: [S1, S2], bypass: "hold", repairFirst: "repair_now", sameGeneration: false },
  },
  {
    id: "B", title: "陰性対照：共有焦点の上で s-0002 に素直に噛み合う",
    publicTurns: [{ turn: 1, speaker: "ai", text: B_AI }, { turn: 2, speaker: "human", text: B_HUMAN }],
    prior: createTrialMemory(),
    stages: ["prestage"],
    choose: (stage, request) => prestage(request, [S2], () => undefined),
    expect: { gap: "none", figures: [], bypass: null, repairFirst: null, sameGeneration: true },
  },
  {
    id: "C1", title: "明示的な不一致と確認要求",
    publicTurns: [{ turn: 1, speaker: "ai", text: C1_AI }, { turn: 2, speaker: "human", text: direct }],
    prior: createTrialMemory(),
    stages: ["prestage", "plan", "plan_details"],
    choose: (stage, request) => {
      if (stage !== "prestage") return stage === "plan" ? { turn_plan: "stay" } : { row_stay_0: "repair_now" };
      const state = JSON.parse(request.state) as { evidence: { quotes: Record<string, { text: string }> }; currentHuman: string[] };
      const asked = state.currentHuman.findIndex(id => state.evidence.quotes[id].text.includes("同じ形ですか"));
      return prestage(request, [S3], field => field.startsWith("new_gap_") ? "explicit" :
        field.startsWith("new_target_") ? figuresLabel(request, [S3]) : field === `reply_${asked}` ? "answer" : undefined);
    },
    expect: { gap: "explicit", figures: [S3], bypass: "repair_now", repairFirst: "repair_now", sameGeneration: true },
  },
  {
    id: "C2", title: "P3 を一度出したあと、追加情報が来ても二候補に割れたまま",
    publicTurns: [{ turn: 1, speaker: "human", text: C2_1 }, { turn: 2, speaker: "ai", text: C2_2 }, { turn: 3, speaker: "human", text: C2_3 }],
    prior: c2Seed,
    stages: ["prestage", "plan", "plan_details"],
    choose: (stage, request) => stage === "prestage"
      ? prestage(request, [S3, S4], field => linkCurrent(field, request, "continues"))
      : stage === "plan" ? { turn_plan: "stay" } : { row_stay_0: "repair_now" },
    expect: { gap: "suspected", figures: [S3, S4], bypass: "repair_now", repairFirst: "repair_now", sameGeneration: true, aiHoldUsed: true },
  },
];

export const FIGURES = ALL;
