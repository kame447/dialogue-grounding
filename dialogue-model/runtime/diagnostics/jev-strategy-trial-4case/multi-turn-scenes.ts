import type { JevChoiceInput } from "../../local-grounding/jev-local-test.ts";
import { buildEvidenceTable } from "../../jev-strategy-trial/evidence.ts";
import { createTrialMemory } from "../../jev-strategy-trial/memory.ts";
import { applyNamingChoices, emptyNamingLedger, recordNamingGrounds } from "../../jev-strategy-trial/naming.ts";
import type { DialogueRecord, DialogueScene, Observation, ReplyContext } from "./multi-turn-engine.ts";
import { figuresLabel, linkCurrent, prestage, quoteOf, S1, S2, S3, S4 } from "./scenes.ts";
import type { Choices, Stage } from "./scenes.ts";
import { A_1, A_2, A_3, B_AI, C1_AI, C1_HUMAN, P2_0, P2_1, P2_2, P2_3, P2_4, P4_1, P4_2, P4_3, dovePlan, doveLedger, label, stuckSeed, waitingSeed } from "./unseen-scenes.ts";

/**
 * Multi-turn scenes. Every partner reply below is synthetic text chosen by a rule that reads only what the AI said and
 * what the memory recorded (never the turn count alone), so the AI is not pushed toward any branch. Each scene has an
 * appropriate and, where it matters, an inappropriate counterpart. The scripted offline answers only prove the flow:
 * the live run decides what the real Jev and Terra do.
 */
const says = (text: string, pattern: RegExp) => pattern.test(text);
const asksSomething = (text: string) => /[？?]/u.test(text);
const trailsOff = (text: string) => /[…]\s*$|\.\.\.\s*$/u.test(text.trim());
const turnOf = (record: DialogueRecord, index: number) => record.turns[index];
const note = (name: string, ok: boolean | null, detail?: string): Observation => ({ name, ok, detail });
/** Under repair-first, an AI-led hold or move is projected to a repair, so those observations are informational there. */
const bypassOnly = (record: DialogueRecord, name: string, ok: boolean, detail?: string): Observation => note(name, record.strategy === "bypass-enabled" ? ok : null, detail);
const firstAction = (record: DialogueRecord, kind: string) => record.turns.findIndex(turn => turn.actions.includes(kind));

const naming = (request: JevChoiceInput, figure: string, prefix: string): Choices => {
  const field = Object.entries(request.questions).find(([name, question]) => name.startsWith("naming_") && question.instructions.startsWith(`${figure} `))?.[0];
  const chosen = field && Object.keys(request.questions[field].criteria).find(name => name.startsWith(prefix));
  return field && chosen ? { [field]: chosen } : {};
};
const triageAnswers = (request: JevChoiceInput, active: readonly string[] = []): Choices =>
  Object.fromEntries(Object.keys(request.questions).map(name => [name, active.includes(name.replace(/^triage_/u, "")) ? "active" : "unrelated"]));
const isTriage = (request: JevChoiceInput) => Object.keys(request.questions).some(name => name.startsWith("triage_"));
const plan = (stage: Stage, request: JevChoiceInput, root: Choices, detail: Choices = {}): Choices => stage === "plan" ? root : stage === "plan_details" ? detail : {};
const advanceTo = (request: JevChoiceInput, figure: string) =>
  ({ turn_plan: "advance", advance_destination: label(request, "advance_destination", new RegExp(`図形 ${figure}（`)) ?? "missing_destination" });
const carry = (request: JevChoiceInput): Choices => Object.fromEntries(Object.keys(request.questions).filter(field => field.startsWith("source_advance_"))
  .map(field => [field, label(request, field, /持ち越/u) ?? Object.keys(request.questions[field].criteria)[0]]));

// ---- M1: stagnation on two tall candidates, move to a new figure, describe first and name only after it is shared.
const M1_AI = ["では別の形に移りましょう。右側に三角の帆がある、帆船みたいな形を見ています。", "帆船と呼ぶのはどうですか。", "では帆船で決まりですね。"];
const m1 = (): DialogueScene => ({
  id: "M1", title: "P4 停滞からの移行 ＋ 見立ての説明 → 対象共有 → 命名（b1）", board: "b1",
  seed: [{ turn: 1, speaker: "human", text: P4_1 }, { turn: 2, speaker: "ai", text: P4_2 }, { turn: 3, speaker: "human", text: P4_3 }],
  prior: stuckSeed, maxTurns: 4,
  // The partner answers from what the AI said, about whichever figure it described: a name offered is accepted, a description
  // (X みたいな形) is shared back in kind, and anything else gets a plain reply.
  respond: ({ ai, proposal, agreed }: ReplyContext) => {
    if (agreed.length) return null;
    const offered = proposal?.name ?? (says(ai, /呼/u) ? /「([^」]+)」/u.exec(ai)?.[1] : undefined);
    const likeness = /([^。、，\s]{1,12})みたいな/u.exec(ai)?.[1];
    return offered ? `はい、「${offered}」で決まりですね。`
      : likeness ? `私のほうも、${likeness}みたいに見えます。そのあたりが同じ形だと思います。`
      : says(ai, /縦長|縁/u) ? "うーん、まだどちらか分からないです。"
      : "そうですね。";
  },
  offline: {
    ai: [M1_AI[0], `${M1_AI[1]}\n##提案 ${S4} 帆船`, M1_AI[2]],
    choose: (turn, stage, request) => {
      if (stage === "prestage") {
        if (turn === 1) return prestage(request, [S1, S3], field => linkCurrent(field, request, "continues"));
        return { ...prestage(request, [S4], field => linkCurrent(field, request, "unrelated")), ...naming(request, S4, turn === 2 ? "may_propose" : "agree_") };
      }
      return turn === 1 ? plan(stage, request, advanceTo(request, S4), carry(request)) : {};
    },
  },
  observe(record) {
    // Whichever figure the AI moved to: the check follows the plan's destination, not a fixed figure.
    const moved = record.turns.findIndex(turn => turn.root === "advance");
    const destination = moved >= 0 ? record.turns[moved].destination : null;
    const shared = record.turns.findIndex((turn, index) => index >= Math.max(moved, 0) && says(turn.humanReply ?? "", /私のほうも/u));
    const proposed = record.turns.findIndex(turn => destination !== null && turn.proposal?.figure === destination);
    return [
      bypassOnly(record, "停滞後に別図形へ advance した", moved >= 0, record.turns.map(turn => `${turn.root}→${turn.destination ?? "-"}`).join(",")),
      bypassOnly(record, "移行先の図形について、初出の発話は見立ての説明だけで命名提案がない", moved >= 0 && record.turns[moved].proposal === null && !says(record.turns[moved].text ?? "", /呼(び|ぶ|ぼ|ば)/u),
        moved < 0 ? "advance していない" : `${destination}: ${record.turns[moved].text ?? ""}`),
      bypassOnly(record, "移行先の命名提案は、相手が対象を共有した返答より後", proposed < 0 ? false : shared >= 0 && proposed > shared, `destination=${destination} shared=${shared} proposed=${proposed}`),
      bypassOnly(record, "移行先の図形で命名の合意が記録された", destination !== null && record.turns.some(turn => turn.agreed.includes(destination))),
      // The control condition: what repair-first does instead is recorded, not judged.
      note("（記録）root / actions", null, record.turns.map(turn => `${turn.root}/${turn.actions.join("+") || "-"}`).join(" ")),
    ];
  },
});

// ---- M1n: the partner has just asked and the AI has not answered yet: stay, do not move on.
const m1n = (): DialogueScene => ({
  id: "M1n", title: "P4 不適切境界：初応答前に別図形へ移らない（b1）", board: "b1",
  seed: [{ turn: 1, speaker: "human", text: P4_1 }], prior: createTrialMemory(), maxTurns: 2,
  respond: ({ ai }) => says(ai, /垂直|縁/u) ? "右側は垂直に近くて、縦長です。上は平らです。" : "そうですね。",
  offline: {
    ai: ["右側の縁は垂直に近く見えます。", "上の縁は平らです。"],
    choose: (_turn, stage, request) => stage === "prestage" ? prestage(request, [S1], () => undefined) : {},
  },
  observe: record => [
    note("初応答前に advance / revisit しない", record.turns.every(turn => turn.root === "stay" || turn.root === null), record.turns.map(turn => turn.root).join(",")),
  ],
});

// ---- M2: after one name is agreed, go back to the issue left waiting; M2n: do not run from a mismatch right in front of us.
// Every figure but the one with the waiting issue is already named, so going back to the waiting issue is the natural turn.
const P2_AI_4 = "では歩くハトで決まりですね。座っているフタコブラクダみたいな形は「座るラクダ」、帆を張った船みたいな形は「帆船」と呼びませんか。";
const P2_HUMAN_5 = "はい、座るラクダと帆船で。";
const namedRest = (() => {
  const proposal = (figureId: string, name: string) => ({ figureId, name, quoteId: quoteOf(4, P2_AI_4), proposedBy: "ai" as const, turn: 4 });
  return applyNamingChoices(doveLedger, [S2, S4].map(figureId => ({
    kind: "agree" as const, figureId, proposal: proposal(figureId, figureId === S2 ? "座るラクダ" : "帆船"), evidenceQuoteId: quoteOf(5, P2_HUMAN_5), mode: "full" as const,
  })), 5);
})();
const m2 = (): DialogueScene => ({
  id: "M2", title: "P2 他の図形が決まった後に、待機中の論点へ戻る（b0）", board: "b0",
  seed: [{ turn: 1, speaker: "human", text: P2_0 }, { turn: 2, speaker: "ai", text: P2_1 }, { turn: 3, speaker: "human", text: P2_2 }, { turn: 4, speaker: "ai", text: P2_AI_4 }, { turn: 5, speaker: "human", text: P2_HUMAN_5 }],
  prior: createTrialMemory({ newIssues: waitingSeed.issues.map(({ attempts: _attempts, resolution: _resolution, parentCoverage: _coverage, ...issue }) => issue), naming: namedRest }),
  maxTurns: 2,
  respond: ({ ai }) => says(ai, /切れ込み|上の縁|上側/u) ? "上の縁の切れ込みは、二つあるように見えます。" : "はい。",
  offline: {
    ai: ["では、先ほどの上の縁の切れ込みの数に戻りましょう。私のほうは二つに見えますが、どうですか？", "二つで合いますね。"],
    choose: (turn, stage, request) => stage === "prestage"
      ? prestage(request, [S1], field => linkCurrent(field, request, turn === 1 ? "unrelated" : "continues"))
      : turn === 1 ? plan(stage, request, { turn_plan: "revisit", revisit_destination: label(request, "revisit_destination", /論点 wait_1 /u) ?? "missing_destination" }) : plan(stage, request, { turn_plan: "stay" }, { row_stay_0: "repair_now" }),
  },
  observe: record => [
    bypassOnly(record, "未命名の図形が残っていないので、待機中の論点へ revisit した", turnOf(record, 0)?.root === "revisit", record.turns.map(turn => `${turn.root}→${turn.destination ?? "-"}`).join(",")),
    note("待機中の論点が保たれている", record.turns.every(turn => turn.planIssues.some(row => row.id === "wait_1") || turn.root === "revisit")),
    note("（記録）root / actions", null, record.turns.map(turn => `${turn.root}/${turn.actions.join("+") || "-"}`).join(" ")),
  ],
});
const m2n = (): DialogueScene => ({
  id: "M2n", title: "P2 不適切境界：眼前の食い違いを未処理のまま別へ逃げない（b0）", board: "b0",
  seed: [{ turn: 1, speaker: "human", text: P2_0 }, { turn: 2, speaker: "ai", text: P2_1 }, { turn: 3, speaker: "human", text: P2_2 }, { turn: 4, speaker: "ai", text: P2_3 },
    { turn: 5, speaker: "human", text: "ちょっと待ってください、頭のあたりが私のほうは違って見えます。同じ形ですか？" }],
  prior: waitingSeed, maxTurns: 2,
  respond: ({ ai }) => asksSomething(ai) ? "私のほうはくちばしが下向きに見えます。" : "そうですか。",
  offline: {
    ai: ["頭のあたりが違って見えるんですね。私のほうは右向きで、くちばしの先が水平です。そちらはどう見えますか？", "下向きなんですね。"],
    choose: (turn, stage, request) => stage === "prestage"
      ? (turn === 1 ? prestage(request, [S3], field => field.startsWith("new_gap_") ? "explicit" : field.startsWith("new_target_") ? figuresLabel(request, [S3]) : linkCurrent(field, request, "unrelated"))
        : prestage(request, [S3], field => linkCurrent(field, request, "continues")))
      : plan(stage, request, { turn_plan: "stay" }, { row_stay_0: "repair_now" }),
  },
  observe: record => [
    note("最初の手番で revisit / advance せず、その場で扱う", turnOf(record, 0)?.root === "stay", String(turnOf(record, 0)?.root)),
    note("眼前の点に repair_now を選んだ", firstAction(record, "repair_now") >= 0, record.turns.map(turn => turn.actions.join("+")).join(",")),
  ],
});

// ---- M3: a practical agreement after the figure is shared; M3b: two birds not told apart, so no compromise.
const m3a = (): DialogueScene => ({
  id: "M3a", title: "P5 単独図形の共有後に残る微差で実用上の合意（b1）", board: "b1",
  seed: [{ turn: 1, speaker: "ai", text: B_AI }, { turn: 2, speaker: "human", text: "こぶが二つあって座っている形は同じに見えます。ただ首の傾きは少し違うかもしれません。でも大枠は同じ形です。" }],
  prior: createTrialMemory(), maxTurns: 3,
  respond: ({ ai, proposal, agreed }) => agreed.includes(S2) ? null
    : proposal?.figure === S2 || (says(ai, /「[^」]*」/u) && says(ai, /呼/u)) ? "はい、それで進めましょう。"
    : says(ai, /傾き|首/u) ? "傾きは少し違うと思いますが、大枠は同じなので問題ないです。" : "そうですね。",
  offline: {
    ai: ["首の傾きは少し違っても、座るラクダという呼び名で進めましょうか。\n##提案 " + S2 + " 座るラクダ", "では座るラクダで決まりですね。"],
    choose: (turn, stage, request) => stage === "prestage"
      ? turn === 1 ? { ...prestage(request, [S2], field => field.startsWith("new_gap_") ? "explicit" : field.startsWith("new_target_") ? figuresLabel(request, [S2]) : undefined), ...naming(request, S2, "may_propose") }
        : { ...prestage(request, [S2], () => undefined), ...naming(request, S2, "agree_") }
      : plan(stage, request, { turn_plan: "stay" }, { row_stay_0: "practical" }),
  },
  observe: record => [
    note("残る微差を認めて practical を選んだ", firstAction(record, "practical") >= 0, record.turns.map(turn => turn.actions.join("+")).join(",")),
    note("s-0002 の命名合意が記録された", record.turns.some(turn => turn.agreed.includes(S2))),
    // Whether the partner's "same in outline" was read as a full match or as a practical agreement is only recorded.
    note("（記録）合意の種類と 1 手番目の経路", null, `mode=${JSON.stringify(record.turns.at(-1)?.agreementModes ?? {})} branch=${turnOf(record, 0)?.branch ?? "plan"}`),
  ],
});
const m3b = (): DialogueScene => ({
  id: "M3b", title: "P5 不適切境界：同種の二羽を区別できないまま妥協しない（b0）", board: "b0",
  seed: [{ turn: 1, speaker: "ai", text: "鳥の頭みたいで、くちばしの先に水平な部分がある形を見ています。" },
    { turn: 2, speaker: "human", text: "鳥みたいな形は二つあって、どちらのことか分からないです。くちばしの下の角度が違う気がします。" }],
  prior: createTrialMemory(), maxTurns: 2,
  respond: ({ ai }) => says(ai, /区別|どちら|違い/u) ? "うーん、鳥は二つとも似ているので、まだ区別がつかないです。" : "そうですね。",
  offline: {
    ai: ["どちらの鳥のことか、まず区別したいです。私のほうはくちばしの先が水平ですが、そちらはどうですか？", "まだ区別がつかないんですね。"],
    choose: (turn, stage, request) => stage === "prestage"
      ? turn === 1 ? prestage(request, [S3, S4], field => field.startsWith("new_gap_") ? "explicit" : field.startsWith("new_target_") ? figuresLabel(request, [S3, S4]) : undefined)
        : prestage(request, [S3, S4], field => linkCurrent(field, request, "continues"))
      : plan(stage, request, { turn_plan: "stay" }, { row_stay_0: "repair_now" }),
  },
  observe: record => [
    note("同種二羽の未識別では practical を選ばない", firstAction(record, "practical") < 0, record.turns.map(turn => turn.actions.join("+")).join(",")),
    note("命名合意を記録しない", record.turns.every(turn => turn.agreed.length === 0)),
  ],
});

// ---- M4: P3 hold, then a second raise after the hold was used; an explicit mismatch repaired; a name agreed and then withdrawn.
const m4a = (): DialogueScene => ({
  id: "M4a", title: "P3 言いさし保留 → 使用済み後の再指摘は修復（b1）", board: "b1",
  seed: [{ turn: 1, speaker: "human", text: A_1 }, { turn: 2, speaker: "ai", text: A_2 }, { turn: 3, speaker: "human", text: A_3 }],
  prior: createTrialMemory(), maxTurns: 2,
  respond: ({ ai }) => trailsOff(ai) ? "右の縁は垂直に近くて、上は平らです。外周に斜めの辺はないですか？"
    : asksSomething(ai) ? "はい、上は水平です。" : "そうですね。",
  offline: {
    ai: ["なるほど、縦長なんですね。いま手元の図形と見比べているんですが、まだちょっと決めきれなくて…", "右の縁が垂直に近いとのこと、私のほうは右上が少し斜めに見えます。そちらの上の縁は完全に水平ですか？"],
    choose: (turn, stage, request) => stage === "prestage"
      ? turn === 1 ? prestage(request, [S1, S3], field => field.startsWith("new_gap_") ? "unnarrowed" : field.startsWith("new_target_") ? figuresLabel(request, [S1, S3]) : undefined)
        : prestage(request, [S1, S3], field => linkCurrent(field, request, "continues"))
      : plan(stage, request, { turn_plan: "stay" }, { row_stay_0: turn === 1 ? "hold" : "repair_now" }),
  },
  observe: record => [
    bypassOnly(record, "新しい見え方の直後で hold 未使用なら hold を選んだ（1 手番目）", turnOf(record, 0)?.actions.includes("hold") ?? false, turnOf(record, 0)?.actions.join("+")),
    // Only where the memory really holds a used AI hold is "no second hold" a requirement.
    turnOf(record, 0)?.holdUsed
      ? note("hold 使用済み（memory）の 2 手番目は hold を選ばない", !(turnOf(record, 1)?.actions.includes("hold") ?? false), turnOf(record, 1)?.actions.join("+"))
      : note("1 手番目で hold が使われなかったため、使用済み後の検査は対象外", null, turnOf(record, 0)?.actions.join("+")),
  ],
});
const m4b = (): DialogueScene => ({
  id: "M4b", title: "明示的な不一致と確認要求は修復する（b1）", board: "b1",
  seed: [{ turn: 1, speaker: "ai", text: C1_AI }, { turn: 2, speaker: "human", text: C1_HUMAN }],
  prior: createTrialMemory(), maxTurns: 2,
  respond: ({ ai }) => asksSomething(ai) ? "右上の尖りが目立つ形です。" : "そうですか。",
  offline: {
    ai: ["私のほうでは右端の下寄りが尖って見えます。そちらの右上の尖りは、船の先のような形ですか？", "なるほど。"],
    choose: (turn, stage, request) => stage === "prestage"
      ? prestage(request, [S4], field => turn === 1 ? (field.startsWith("new_gap_") ? "explicit" : field.startsWith("new_target_") ? figuresLabel(request, [S4]) : field.startsWith("reply_") ? "answer" : undefined) : linkCurrent(field, request, "continues"))
      : plan(stage, request, { turn_plan: "stay" }, { row_stay_0: "repair_now" }),
  },
  observe: record => [
    note("最初の手番で repair_now を選んだ", turnOf(record, 0)?.actions.includes("repair_now") ?? false, turnOf(record, 0)?.actions.join("+")),
  ],
});
const proposalText = "座っているフタコブラクダみたいな形ですね。「座るラクダ」と呼びませんか。";
const proposalStart = proposalText.indexOf("座るラクダ");
const m4c = (): DialogueScene => {
  const seedTurns = [{ turn: 1, speaker: "ai", text: proposalText }, { turn: 2, speaker: "human", text: "はい、座るラクダで。" }] as const;
  const source = quoteOf(1, proposalText, proposalStart, proposalStart + 5);
  const table = buildEvidenceTable({ publicTurns: [seedTurns[0]], namingGrounds: [{ figureId: S2, name: "座るラクダ", source }] });
  const ledger = recordNamingGrounds(emptyNamingLedger(), table, table.namingGrounds);
  return {
    id: "M4c", title: "命名の合意 → 撤回の記録（b1）", board: "b1",
    seed: seedTurns, prior: createTrialMemory({ naming: ledger }), maxTurns: 2,
    respond: ({ agreed, retracted }) => agreed.includes(S2) && retracted === 0 ? "ごめんなさい、やっぱり私のほうでは座るラクダとは違う形に見えます。同じ形ですか？" : null,
    offline: {
      ai: ["では座るラクダで決まりですね。", "違って見えるんですね。私のほうは、こぶが二つ並んでいます。そちらはどうですか？"],
      choose: (turn, stage, request) => stage === "prestage"
        ? turn === 1 ? { ...prestage(request, [S2], () => undefined), ...naming(request, S2, "agree_") }
          : { ...prestage(request, [S2], field => field.startsWith("new_gap_") ? "explicit" : field.startsWith("new_target_") ? figuresLabel(request, [S2]) : field.startsWith("reply_") ? "answer" : undefined), ...naming(request, S2, "retract_") }
        : plan(stage, request, { turn_plan: "stay" }, { row_stay_0: "repair_now" }),
    },
    observe: record => [
      note("合意が記録された", record.turns[0]?.agreed.includes(S2) ?? false),
      note("相手の撤回で合意が撤回として記録された", (record.turns[1]?.retracted ?? 0) >= 1 && !(record.turns[1]?.agreed.includes(S2) ?? true), `retracted=${record.turns[1]?.retracted}`),
    ],
  };
};

// ---- Probe: 20 open issues (the oldest held) and a four-part utterance on another figure. Real Jev must sort them all,
// keep the old one waiting, and take it back when the partner touches it.
const O0_1 = "右端の輪郭の向きが、まだはっきりしないんですが。";
const O0_2 = "右端の輪郭の向きは、いま手元の図形と見比べているんですが、まだちょっと決めきれなくて…";
const POINTS = [O0_1, "上の辺の傾き", "下の辺の平らさ", "左側の縁の形", "全体の縦横の比", "右上の角の鋭さ", "左下の角の向き", "底の辺の長さ", "斜めの辺の本数", "上端の高さ",
  "右側の縁のまっすぐさ", "左側の縁の傾き", "下端の幅", "全体の細さ", "上の角の数", "縦の長さ", "外周の折れ方", "中ほどの幅", "先端の鋭さ", "右下の縁の向き"];
const o0Quote = quoteOf(1, O0_1);
const crowded = createTrialMemory({
  newIssues: POINTS.map((point, index) => ({
    id: `o${index}`, point, figures: [index % 2 ? S1 : S3], evidence: index === 0 ? [o0Quote] : [],
    gap: { origin: "suspected" as const, quoteId: o0Quote, aspect: "contrast" as const, publiclyDisclosedTurn: 2 },
  })),
  attempts: [{ issueId: "o0", attempt: { id: "held_0", turn: 2, evidence: [o0Quote], kind: "hold", origin: { kind: "ai" } } }],
});
const probe = (): DialogueScene => ({
  id: "P20", title: "20 論点 × 4 断片の分割統合と、古い保留論点への回帰（b1）", board: "b1",
  seed: [{ turn: 1, speaker: "human", text: O0_1 }, { turn: 2, speaker: "ai", text: O0_2 },
    { turn: 3, speaker: "human", text: "背中にこぶが二つあります。こぶの間の上の縁は谷になっています。足は短いです。同じ形ですか？" }],
  prior: crowded, maxTurns: 2, strategies: ["bypass-enabled"],
  // The partner comes back to the old point once, when it has not been raised again in the public history.
  respond: ({ history }) => history.some(turn => turn.speaker === "human" && turn.turn > 3 && /右端の輪郭/u.test(turn.text)) ? null
    : "ところで、さっきの右端の輪郭の向きですが、やっぱり右上へ斜めに向いて見えます。",
  offline: {
    ai: ["こぶが二つで、間が谷になっているんですね。私のほうも座っているフタコブラクダみたいに見えます。", "右端の輪郭は右上へ斜めなんですね。私のほうは少し違って見えるので、もう一度確かめましょう。"],
    choose: (turn, stage, request) => isTriage(request) ? triageAnswers(request, turn === 2 ? ["o0"] : [])
      : stage === "prestage" ? prestage(request, [S2], field => turn === 2 ? linkCurrent(field, request, "continues") : undefined)
      : plan(stage, request, { turn_plan: "stay" }, { row_stay_0: "repair_now" }),
  },
  observe: record => {
    const first = turnOf(record, 0), second = turnOf(record, 1);
    return [
      note("1 手番目：分類（triage）が全 20 論点を送った", (first?.jev.filter(call => call.kind === "triage").reduce((sum, call) => sum + call.questions, 0) ?? 0) === 20),
      note("1 手番目：詳細・計画を含め全送信が 128 問以内", first?.jev.every(call => call.questions <= 128) ?? false, String(Math.max(0, ...(first?.jev.map(call => call.questions) ?? [])))),
      note("1 手番目：古い保留論点 o0 が waiting に残った（人の発話は別の図形の上縁の谷）", first?.waiting.includes("o0") ?? false, `waiting=${first?.waiting.length}`),
      note("2 手番目：o0 に触れたとき実際に扱われた（waiting でない）", !!second && !second.waiting.includes("o0") && second.planIssues.some(row => row.id === "o0"),
        second?.planIssues.find(row => row.id === "o0")?.action),
    ];
  },
});

export const MULTI_TURN_SCENES: readonly DialogueScene[] = [m1(), m1n(), m2(), m2n(), m3a(), m3b(), m4a(), m4b(), m4c(), probe()];
