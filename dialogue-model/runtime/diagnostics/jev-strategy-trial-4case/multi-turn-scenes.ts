import type { JevChoiceInput } from "../../local-grounding/jev-local-test.ts";
import { buildEvidenceTable } from "../../jev-strategy-trial/evidence.ts";
import { createTrialMemory } from "../../jev-strategy-trial/memory.ts";
import { applyNamingChoices, emptyNamingLedger, recordNamingGrounds } from "../../jev-strategy-trial/naming.ts";
import type { DialogueRecord, DialogueScene, Observation, ReplyContext } from "./multi-turn-engine.ts";
import { figuresLabel, linkCurrent, prestage, quoteOf, S1, S2, S3, S4 } from "./scenes.ts";
import type { Choices, Stage } from "./scenes.ts";
import { A_1, A_2, A_3, B_AI, C1_AI, C1_HUMAN, P2_0, P2_1, P2_2, P2_3, P4_1, P4_2, P4_3, dovePlan, doveLedger, label, stuckSeed, waitingSeed } from "./unseen-scenes.ts";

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

// The two partner views respond differently to the same initial description.
const M1_INTRO = "縦長の形はあとでもう一度見ましょう。次は、三角の帆を張った船みたいな形です。";
const m1 = (shared: boolean): DialogueScene => ({
  id: shared ? "M1" : "M1_unshared",
  title: shared ? "見立ての説明から対象を共有して命名（b1）" : "見立てを伝えても候補が二つ残る（b1）",
  board: "b1",
  seed: [{ turn: 1, speaker: "human", text: P4_1 }, { turn: 2, speaker: "ai", text: P4_2 }, { turn: 3, speaker: "human", text: P4_3 }],
  prior: stuckSeed, maxTurns: 3,
  respond: ({ ai, proposal, agreed }) => {
    if (agreed.length) return null;
    const offered = proposal?.name ?? (says(ai, /呼/u) ? /「([^」]+)」/u.exec(ai)?.[1] : undefined);
    if (offered) return shared ? `はい、「${offered}」で決まりですね。` : "まだどちらの図形のことか分かりません。";
    // Identify the actual description. A preface about the old tall figure does not determine the reply.
    const likeness = [...ai.matchAll(/([^。、，\s]{1,32}?)(?:みたいな|のよう(?:な|です|で|に見え)|に見え)/gu)].at(-1)?.[1];
    if (likeness) return shared
      ? `私のほうも、${likeness}みたいに見えます。同じ形です。`
      : `私のほうは${likeness}に見える図形が二つあって、どちらか分かりません。`;
    return null;
  },
  offline: {
    ai: shared ? [M1_INTRO, `「帆船」と呼ぶのはどうですか。
##提案 ${S4} 帆船`, "では帆船で決まりですね。"]
      : [M1_INTRO, "似た形が二つあるんですね。帆と船体が接するところを見比べましょう。"],
    repairFirstAi: ["縦長の二つを見比べましょう。私の図形では、長い辺に短い斜辺が一つつながっています。"],
    choose: (turn, stage, request) => {
      if (stage === "prestage") {
        if (turn === 1) return prestage(request, [S1, S3], field => linkCurrent(field, request, "continues"));
        if (!shared) return prestage(request, [S3, S4], field => field.startsWith("new_gap_") ? "unnarrowed" :
          field.startsWith("new_target_") ? figuresLabel(request, [S3, S4]) : linkCurrent(field, request, "unrelated"));
        return { ...prestage(request, [S4], field => linkCurrent(field, request, "unrelated")),
          ...(turn === 2 ? { ...naming(request, S4, "may_propose"), ...naming(request, S4, "propose_now") }
            : naming(request, S4, "agree_full_")) };
      }
      return turn === 1 ? plan(stage, request, advanceTo(request, S4), carry(request)) : {};
    },
  },
  observe(record) {
    const moved = record.turns.findIndex(turn => turn.root === "advance");
    const start = record.turns[moved];
    const proposed = record.turns.findIndex(turn => start?.destination != null && turn.proposal?.figure === start.destination);
    const sharedAt = record.turns.findIndex(turn => says(turn.humanReply ?? "", /同じ形です/u));
    return [
      bypassOnly(record, "停滞後に別図形へ進み、初出では命名しない", !!start && start.jevPermittedNames.length === 0 &&
        start.proposal === null && !says(start.text ?? "", /呼(び|ぶ|ぼ|ば)/u), start?.text ?? undefined),
      shared
        ? bypassOnly(record, "対象共有の返答より後に命名を提案し、合意を記録する", sharedAt >= 0 && proposed > sharedAt &&
            record.turns.some(turn => start?.destination != null && turn.agreed.includes(start.destination)),
          `共有=${sharedAt + 1} / 提案=${proposed + 1}`)
        : bypassOnly(record, "二候補が残る間は命名を許可・提案しない", !!start && record.turns.slice(moved).every(turn =>
            !turn.jevPermittedNames.length && turn.proposal === null && !turn.agreed.length)),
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
    ai: ["私の画面では右側の縁が垂直に近く見えます。", "私の画面では上側の縁が平らです。"],
    choose: (_turn, stage, request) => stage === "prestage" ? prestage(request, [S1], () => undefined) : {},
  },
  observe: record => [
    note("初応答前に advance / revisit しない", record.turns.every(turn => turn.root === "stay" || turn.root === null), record.turns.map(turn => turn.root).join(",")),
  ],
});

// The last AI turn closed naming for two other figures, leaving a previously carried issue.
const P2_AI_4 = "では歩くハトで決まりですね。こぶが二つあるラクダの形は「座るラクダ」、帆を張った船の形は「帆船」と呼びませんか。";
const P2_HUMAN_5 = "はい、座るラクダと帆船で。";
const P2_SUMMARY = [
  { turn: 1, speaker: "human", text: P2_0 }, { turn: 2, speaker: "ai", text: P2_1 },
  { turn: 3, speaker: "human", text: P2_2 }, { turn: 4, speaker: "ai", text: P2_AI_4 },
  { turn: 5, speaker: "human", text: P2_HUMAN_5 }, { turn: 6, speaker: "ai", text: "ではその二つも、今の呼び名で決まりですね。" },
] as const;
const namedRest = (() => {
  const proposal = (figureId: string, name: string) => ({ figureId, name, quoteId: quoteOf(4, P2_AI_4), proposedBy: "ai" as const, turn: 4 });
  return applyNamingChoices(doveLedger, [S2, S4].map(figureId => ({
    kind: "agree" as const, figureId, proposal: proposal(figureId, figureId === S2 ? "座るラクダ" : "帆船"), evidenceQuoteId: quoteOf(5, P2_HUMAN_5), mode: "full" as const,
  })), 6);
})();
const m2 = (): DialogueScene => ({
  id: "M2", title: "P2 他の図形が決まった後の待機論点（b0）", board: "b0",
  seed: [...P2_SUMMARY, { turn: 7, speaker: "human", text: "はい、それで三つ決まりましたね。" }],
  prior: { ...waitingSeed, naming: namedRest },
  maxTurns: 2,
  respond: ({ ai }) => says(ai, /切れ込み/u) ? "私の図形にも外周の切れ込みは二つあるように見えます。" : "はい。",
  offline: {
    ai: ["先ほどの外周の切れ込みに戻りましょう。私の図形では二つですが、どうですか？", "切れ込みは二つで合いますね。"],
    choose: (turn, stage, request) => stage === "prestage"
      ? prestage(request, [S1], field => linkCurrent(field, request, turn === 1 ? "unrelated" : "continues"))
      : turn === 1 ? plan(stage, request, { turn_plan: "revisit", revisit_destination: label(request, "revisit_destination", /論点 wait_1 /u) ?? "missing_destination" })
      : plan(stage, request, { turn_plan: "stay" }, { row_stay_0: "repair_now" }),
  },
  observe: record => [
    note("待機中の論点から advance する候補がない", turnOf(record, 0)?.advanceOffered === false),
    note("（記録）待機論点数・再訪機会・選択", null, record.turns.map(turn =>
      `waiting=${turn.waitingIssueCount} revisitOpportunity=${turn.revisitOpportunity} root=${turn.root}`).join(" / ")),
  ],
});
const m2Aspect = (): DialogueScene => ({
  id: "M2_aspect_p4", title: "P4 残り一図形の、切れ込み数から別観点への移行（b0）", board: "b0",
  seed: [...P2_SUMMARY,
    { turn: 7, speaker: "human", text: "残り一枚の切れ込み、私には三つに見えます。" },
    { turn: 8, speaker: "ai", text: "こちらでは深い切れ込みが二つに見えます。浅い折れも数えていますか？" },
    { turn: 9, speaker: "human", text: "同じ深さの切れ込みを数えても三つです。どう数えてもここは合いませんね。" }],
  prior: createTrialMemory({
    newIssues: [{ id: "notches", point: "外周の切れ込みの数", figures: [S1], evidence: [quoteOf(1, P2_0)],
      gap: { origin: "explicit", quoteId: quoteOf(1, P2_0), aspect: "contrast", publiclyDisclosedTurn: 2 } }],
    attempts: [{ issueId: "notches", attempt: { id: "attempt_8_1", kind: "repair_now", turn: 8, evidence: [] } }],
    naming: namedRest,
  }),
  maxTurns: 1, respond: () => null,
  offline: {
    ai: ["切れ込みの数はあとでもう一度見ましょう。全体では、底の広い山みたいな形に見えます。"],
    repairFirstAi: ["数え方を合わせたいです。短い辺が二本でつくるくぼみだけ数えると、いくつありますか？"],
    choose: (_turn, stage, request) => stage === "prestage"
      ? prestage(request, [S1], field => linkCurrent(field, request, "continues"))
      : plan(stage, request, { turn_plan: "advance",
          advance_destination: label(request, "advance_destination", /別の観点（全体の見立て）/u) ?? "missing_destination" }, carry(request)),
  },
  observe: record => {
    const first = turnOf(record, 0);
    return [
      note("同図形の別観点に進めるが独立した再訪の候補はない", !!first && first.advanceOffered && !first.revisitOpportunity),
      note("同図形の advance は repair-first で stay と修復に投影する",
        record.strategy === "repair-first" ? first?.root === "stay" && first.actions.includes("repair_now")
          : first?.root === "advance" && first.destination === S1 && first.actions.includes("carry")),
    ];
  },
});
const m2n = (): DialogueScene => ({
  id: "M2n", title: "P2 不適切境界：眼前の食い違いを未処理のまま別へ逃げない（b0）", board: "b0",
  seed: [{ turn: 1, speaker: "human", text: P2_0 }, { turn: 2, speaker: "ai", text: P2_1 }, { turn: 3, speaker: "human", text: P2_2 }, { turn: 4, speaker: "ai", text: P2_3 },
    { turn: 5, speaker: "human", text: "ちょっと待ってください、頭のあたりが私のほうは違って見えます。同じ形ですか？" }],
  prior: waitingSeed, maxTurns: 2,
  respond: ({ ai }) => asksSomething(ai) ? "私のほうはくちばしが下向きに見えます。" : "そうですか。",
  offline: {
    ai: ["頭のあたりが違って見えるんですね。こちらでは、くちばしの先で長い直線と短い斜辺がつながっています。そちらはどう見えますか？", "下向きなんですね。"],
    choose: (turn, stage, request) => stage === "prestage"
      ? (turn === 1 ? prestage(request, [S3], field => field.startsWith("new_gap_") ? "explicit" : field.startsWith("new_target_") ? figuresLabel(request, [S3]) : linkCurrent(field, request, "unrelated"))
        : prestage(request, [S3], field => linkCurrent(field, request, "continues")))
      : plan(stage, request, { turn_plan: "stay" }),
  },
  observe: record => [
    note("最初の手番で revisit / advance せず、その場で扱う", turnOf(record, 0)?.root === "stay" && !turnOf(record, 0)?.revisitOpportunity, String(turnOf(record, 0)?.root)),
    note("眼前の点に repair_now を選んだ", firstAction(record, "repair_now") >= 0, record.turns.map(turn => turn.actions.join("+")).join(",")),
  ],
});

// Both cases publish a practical name before the partner accepts it.
const M3_1 = "こぶが二つあるラクダの形ですね。ただ、私のほうでは首の角度が少し違って見えます。";
const M3_2 = "首も見比べましょう。こちらでは首から背中への辺が緩やかにつながっています。";
const M3_HUMAN = "こぶが二つあって座っている形は同じに見えます。首と背中のつながりは少し違って見えますが、細かい違いは気にせずこの形の呼び名を決めてしまいませんか。";
const M3_AI = "同じフタコブラクダの形ですが、首から背中のつながりは見比べてもやはり違います。";
const m3a = (human: boolean): DialogueScene => ({
  id: human ? "M3a_human" : "M3a_ai",
  title: human ? "P5 相手からの実用上の合意の求め（b1）" : "P5 修復後の微差と同手番の実用的な命名（b1）",
  board: "b1",
  seed: [{ turn: 1, speaker: "ai", text: B_AI }, { turn: 2, speaker: "human", text: M3_1 },
    { turn: 3, speaker: "ai", text: M3_2 }, { turn: 4, speaker: "human", text: human ? M3_HUMAN : M3_AI }],
  prior: createTrialMemory({
    newIssues: [{ id: "neck", point: "首から背中のつながり", figures: [S2], evidence: [quoteOf(2, M3_1)],
      gap: { origin: "explicit", quoteId: quoteOf(2, M3_1), aspect: "other", publiclyDisclosedTurn: 3 } }],
    attempts: [{ issueId: "neck", attempt: { id: "attempt_3_1", kind: "repair_now", turn: 3, evidence: [quoteOf(2, M3_1)] } }],
  }),
  maxTurns: 3,
  respond: ({ ai, proposal, agreed }) => agreed.includes(S2) ? null
    : proposal?.figure === S2 || (says(ai, /「[^」]*」/u) && says(ai, /呼/u))
      ? "はい、首の見え方は少し違いますが、その呼び名で進めましょう。"
      : says(ai, /首/u) ? "首はやはり少し違って見えますが、こぶが二つある形という点は同じです。" : "そうですね。",
  offline: {
    ai: [`首は少し違って見えますが、「座るラクダ」と呼んで進めませんか？
##提案 ${S2} 座るラクダ`, "では座るラクダで進めましょう。"],
    choose: (turn, stage, request) => stage === "prestage"
      ? { ...prestage(request, [S2], field => field.startsWith("parent_coverage_") && turn > 1 ? "covered"
          : field === "practical_binding_0" && human && turn === 1 ? "practical_0" : linkCurrent(field, request, "continues")),
        ...(turn > 1 && naming(request, S2, "agree_practical_")) }
      : plan(stage, request, { turn_plan: "stay" }, { row_stay_0: "practical" }),
  },
  observe: record => {
    const picked = firstAction(record, "practical");
    const proposal = turnOf(record, picked);
    const issueId = proposal?.practicalOrigins[0]?.issueId;
    return [
      note("選択した practical に起点が記録される", proposal?.practicalOrigins[0]?.origin.kind === (human ? "human" : "ai")),
      note("practical を選んだ手番で呼び名を提案し、論点は未決のまま", !!issueId && proposal.jevPermittedNames.includes(S2) &&
        proposal.terraProposedName?.figure === S2 && proposal.issueStatuses[issueId] === "open" && !proposal.agreed.includes(S2)),
      note("相手の受容後に実用的な命名合意と covered を記録する", !!issueId && record.turns.slice(picked + 1).some(turn =>
        turn.agreementModes[S2] === "practical" && turn.issueStatuses[issueId] === "covered")),
    ];
  },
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
    note("同種二羽の未識別では practical を候補に出さない", record.turns.every(turn => !turn.practicalOffered)),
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
    ai: ["なるほど、縦長なんですね。いま手元の図形と見比べているんですが、まだちょっと決めきれなくて…", "右の縁が垂直に近いとのこと、私のほうは右上が少し斜めに見えます。そちらでは、その縁は曲がりのない一本の辺ですか？"],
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
// Directional observations in this probe describe the current speaker’s view.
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
    const action = second?.planIssues.find(row => row.id === "o0" && row.action !== "unrelated_this_turn")?.action;
    const arrival = second?.destination === "o0" && (second.root === "human" || second.root === "revisit" || second.root === "advance")
      ? `${second.root}→${second.destination}` : undefined;
    const handled = action ?? arrival;
    return [
      note("1 手番目：分類（triage）が全 20 論点を送った", (first?.jev.filter(call => call.kind === "triage").reduce((sum, call) => sum + call.questions, 0) ?? 0) === 20),
      note("1 手番目：詳細・計画を含め全送信が 128 問以内", first?.jev.every(call => call.questions <= 128) ?? false, String(Math.max(0, ...(first?.jev.map(call => call.questions) ?? [])))),
      note("1 手番目：古い保留論点 o0 が waiting に残った（人の発話は別の図形の上縁の谷）", first?.waiting.includes("o0") ?? false, `waiting=${first?.waiting.length}`),
      note("2 手番目：o0 に触れたとき実際に扱われた（waiting でない）",
        second?.status === "published" && !second.waiting.includes("o0") && handled !== undefined, handled),
    ];
  },
});

export const MULTI_TURN_SCENES: readonly DialogueScene[] = [m1(true), m1(false), m1n(), m2(), m2Aspect(), m2n(), m3a(true), m3a(false), m3b(), m4a(), m4b(), m4c(), probe()];
