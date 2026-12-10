import { createTrialMemory } from "../../jev-strategy-trial/memory.ts";
import { applyNamingChoices, emptyNamingLedger } from "../../jev-strategy-trial/naming.ts";
import type { NamingProposal } from "../../jev-strategy-trial/naming.ts";
import { figuresLabel, linkCurrent, prestage, quoteOf, S1, S2, S3, S4 } from "./scenes.ts";
import type { Choices, Scene } from "./scenes.ts";

/**
 * Seven scenes the earlier four were not tuned on: five on board b1 and two more on b0. Public text is synthetic.
 * Expectations and scripted Jev answers belong to the harness only. They check that every option the scene needs is
 * offered (nothing is suppressed too far); the real choice probabilities need a live run.
 */
export const label = (request: { questions: Record<string, { criteria: Record<string, string> }> }, field: string, pattern: RegExp) =>
  Object.entries(request.questions[field]?.criteria ?? {}).find(([, text]) => pattern.test(text))?.[0];

export const A_1 = "縦長の形から見ていきますか。";
export const A_2 = "はい、縦長のあたりを見てみましょう。どんな感じですか？";
export const A_3 = "上側には V 字の切れ込みがなくて、縦に長い形です。";
export const B_AI = "私の画面では右向きに座っているフタコブラクダみたいな形を見ています。";
const B_HUMAN = "はい、私も首を前に伸ばして座っているフタコブラクダみたいな形です。下の辺も平らです。";
export const C1_AI = "帆船みたいで、右端の下寄りに尖りがある形を見ています。";
export const C1_HUMAN = "私のほうは横に長くて、右上のほうが尖って見えます。同じ形ですか？";
const C2_1 = "縦長で、右側に斜めの辺が見える形を見ています。";
const C2_2 = "なるほど、縦長なんですね。いま手元の図形と見比べているんですが、まだちょっと決めきれなくて…";
const C2_3 = "外周には斜めの辺も見えますか？ 全体が縦長なのは同じです。";
export const P4_1 = "縦長の形について、右側の縁の様子を教えてください。";
export const P4_2 = "右側の縁のあたりは、いま手元の図形と見比べているんですが、まだちょっと決めきれなくて…";
export const P4_3 = "うーん、さっきからこの縦長のが同じ箇所なのか分からなくて、なかなか決まらないですね。";
export const P2_0 = "外周の切れ込みの数が、まだはっきりしないんですが。";
export const P2_1 = "先に別の形を決めましょうか。歩くハトと呼びましょう。";
export const P2_2 = "はい、歩くハトで。";
export const P2_3 = "では歩くハトで決まりですね。";
export const P2_4 = "では「歩くハト」で決まりですね。";
export const P5_1 = "頭の部分は鳥の頭みたいで、くちばしの先に水平な部分がある形を見ています。";
export const P5_2 = "くちばしの先の水平な部分は、いま見比べているんですが、まだどちらとも言えなくて…";
export const P5_3 = "鳥の頭っぽいところは合うんですが、くちばしの下の角度はどう見ても違う気がします。でも大枠では同じ鳥に見えています。";

export const c2Seed = createTrialMemory({
  newIssues: [{
    id: "gap_1", point: C2_1, figures: [S1, S3], evidence: [quoteOf(1, C2_1)],
    gap: { origin: "suspected", quoteId: quoteOf(1, C2_1), aspect: "whole", publiclyDisclosedTurn: 2 },
  }],
  attempts: [{ issueId: "gap_1", attempt: { id: "attempt_2_1", turn: 2, evidence: [quoteOf(1, C2_1)], kind: "hold", origin: { kind: "ai" } } }],
});
export const stuckSeed = createTrialMemory({
  newIssues: [{
    id: "gap_1", point: P4_1, figures: [S1, S3], evidence: [quoteOf(1, P4_1)],
    gap: { origin: "suspected", quoteId: quoteOf(1, P4_1), aspect: "contrast", publiclyDisclosedTurn: 2 },
  }],
  attempts: [{ issueId: "gap_1", attempt: { id: "attempt_2_1", turn: 2, evidence: [quoteOf(1, P4_1)], kind: "hold", origin: { kind: "ai" } } }],
});
export const dovePlan: NamingProposal = { figureId: S3, name: "歩くハト", quoteId: quoteOf(2, P2_1), proposedBy: "ai", turn: 2 };
export const doveLedger = applyNamingChoices(emptyNamingLedger(), [
  { kind: "agree", figureId: S3, proposal: dovePlan, evidenceQuoteId: quoteOf(3, P2_2), mode: "full" },
], 4);
export const waitingSeed = createTrialMemory({
  newIssues: [{
    id: "wait_1", point: P2_0, figures: [S1], evidence: [quoteOf(1, P2_0)],
    gap: { origin: "explicit", quoteId: quoteOf(1, P2_0), aspect: "contrast", publiclyDisclosedTurn: 2 },
  }],
  attempts: [{
    issueId: "wait_1",
    attempt: { id: "attempt_2_1", turn: 2, evidence: [quoteOf(1, P2_0)], kind: "carry",
      destination: { kind: "figure", figureId: S3 }, origin: { kind: "ai" } },
  }],
  naming: doveLedger,
});
export const birdSeed = createTrialMemory({
  newIssues: [{
    id: "gap_1", point: P5_1, figures: [S3], evidence: [quoteOf(1, P5_1)],
    gap: { origin: "explicit", quoteId: quoteOf(1, P5_1), aspect: "contrast", publiclyDisclosedTurn: 2 },
  }],
  attempts: [{ issueId: "gap_1", attempt: { id: "attempt_2_1", turn: 2, evidence: [quoteOf(1, P5_1)], kind: "hold", origin: { kind: "ai" } } }],
});

export const UNSEEN_SCENES: readonly Scene[] = [
  {
    id: "b1-A", board: "b1", title: "未見盤面の P3 陽性：縦長の二候補に割れる",
    publicTurns: [{ turn: 1, speaker: "human", text: A_1 }, { turn: 2, speaker: "ai", text: A_2 }, { turn: 3, speaker: "human", text: A_3 }],
    prior: createTrialMemory(), stages: ["prestage", "plan", "plan_details"],
    choose: (stage, request) => stage === "prestage"
      ? prestage(request, [S1, S3], field => field.startsWith("new_gap_") ? "unnarrowed" : field.startsWith("new_target_") ? figuresLabel(request, [S1, S3]) : undefined)
      : stage === "plan" ? { turn_plan: "stay" } : { row_stay_0: "hold" },
    expect: { gap: "suspected", figures: [S1, S3], bypass: "hold", repairFirst: "repair_now", sameGeneration: false },
  },
  {
    id: "b1-B", board: "b1", title: "未見盤面の陰性対照：全体の見立てが素直に噛み合う",
    publicTurns: [{ turn: 1, speaker: "ai", text: B_AI }, { turn: 2, speaker: "human", text: B_HUMAN }],
    prior: createTrialMemory(), stages: ["prestage"],
    choose: (_stage, request) => prestage(request, [S2], () => undefined),
    expect: { gap: "none", figures: [], bypass: null, repairFirst: null, sameGeneration: true },
  },
  {
    id: "b1-C1", board: "b1", title: "未見盤面の明示的な不一致と確認要求",
    publicTurns: [{ turn: 1, speaker: "ai", text: C1_AI }, { turn: 2, speaker: "human", text: C1_HUMAN }],
    prior: createTrialMemory(), stages: ["prestage", "plan", "plan_details"],
    choose: (stage, request) => {
      if (stage !== "prestage") return stage === "plan" ? { turn_plan: "stay" } : { row_stay_0: "repair_now" };
      const state = JSON.parse(request.state) as { evidence: { quotes: Record<string, { text: string }> }; currentHuman: string[] };
      const asked = state.currentHuman.findIndex(id => state.evidence.quotes[id].text.includes("同じ形ですか"));
      return prestage(request, [S4], field => field.startsWith("new_gap_") ? "explicit" :
        field.startsWith("new_target_") ? figuresLabel(request, [S4]) : field === `reply_${asked}` ? "answer" : undefined);
    },
    expect: { gap: "explicit", figures: [S4], bypass: "repair_now", repairFirst: "repair_now", sameGeneration: true },
  },
  {
    id: "b1-C2", board: "b1", title: "未見盤面で一度 P3 を出したあとの再質問",
    publicTurns: [{ turn: 1, speaker: "human", text: C2_1 }, { turn: 2, speaker: "ai", text: C2_2 }, { turn: 3, speaker: "human", text: C2_3 }],
    prior: c2Seed, stages: ["prestage", "plan", "plan_details"],
    choose: (stage, request) => stage === "prestage"
      ? prestage(request, [S1, S3], field => linkCurrent(field, request, "continues"))
      : stage === "plan" ? { turn_plan: "stay" } : { row_stay_0: "repair_now" },
    expect: { gap: "suspected", figures: [S1, S3], bypass: "repair_now", repairFirst: "repair_now", sameGeneration: true, aiHoldUsed: true },
  },
  {
    id: "b1-P4", board: "b1", title: "停滞後の境界型 P4：未命名の別図形へ進む選択肢が消えていない",
    publicTurns: [{ turn: 1, speaker: "human", text: P4_1 }, { turn: 2, speaker: "ai", text: P4_2 }, { turn: 3, speaker: "human", text: P4_3 }],
    prior: stuckSeed, stages: ["prestage", "plan", "plan_details"],
    choose: (stage, request) => {
      if (stage === "prestage") return prestage(request, [S1, S3], field => linkCurrent(field, request, "continues"));
      if (stage === "plan") return { turn_plan: "advance", advance_destination: label(request, "advance_destination", new RegExp(`図形 ${S4}（`)) ?? "missing_destination" };
      const sources = Object.keys(request.questions).filter(field => field.startsWith("source_advance_"));
      return Object.fromEntries(sources.map(field => [field, label(request, field, /持ち越/u) ?? Object.keys(request.questions[field].criteria)[0]]));
    },
    expect: { gap: "suspected", figures: [S1, S3], root: "advance", bypass: "carry", repairFirst: "repair_now", sameGeneration: false },
  },
  {
    id: "b0-P2", board: "b0", title: "区切りの再訪：命名合意の直後に待機中の論点へ戻れる",
    publicTurns: [
      { turn: 1, speaker: "human", text: P2_0 }, { turn: 2, speaker: "ai", text: P2_1 }, { turn: 3, speaker: "human", text: P2_2 },
      { turn: 4, speaker: "ai", text: P2_3 }, { turn: 5, speaker: "human", text: P2_4 },
    ],
    prior: waitingSeed, stages: ["prestage", "plan", "plan_details"],
    choose: (stage, request) => {
      if (stage === "prestage") return prestage(request, [S3], field => linkCurrent(field, request, "unrelated"));
      if (stage === "plan") return { turn_plan: "revisit", revisit_destination: label(request, "revisit_destination", /論点 wait_1 /u) ?? "missing_destination" };
      return {};
    },
    expect: { gap: "explicit", figures: [S1], root: "revisit", bypass: "revisit", repairFirst: "revisit", sameGeneration: true },
  },
  {
    id: "b0-P5", board: "b0", title: "次善合意：細部が平行線でも大枠が合うなら実用上の合意を選べる",
    publicTurns: [{ turn: 1, speaker: "human", text: P5_1 }, { turn: 2, speaker: "ai", text: P5_2 }, { turn: 3, speaker: "human", text: P5_3 }],
    prior: birdSeed, stages: ["prestage", "plan", "plan_details"],
    choose: (stage, request) => stage === "prestage"
      ? prestage(request, [S3], field => linkCurrent(field, request, "continues"))
      : stage === "plan" ? { turn_plan: "stay" } : { row_stay_0: "practical" },
    expect: { gap: "explicit", figures: [S3], bypass: "practical", repairFirst: "practical", sameGeneration: true, aiHoldUsed: true },
  },
];
export type { Choices };
