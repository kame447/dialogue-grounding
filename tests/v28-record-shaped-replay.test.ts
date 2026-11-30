import test from "node:test";
import assert from "node:assert/strict";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY } from "../dialogue-model/runtime/v26/contract.ts";
import type { NamingGateDecision, UnresolvedClaim } from "../dialogue-model/runtime/v26/contract.ts";
import { claim, generation, slots } from "./support/v26-scenarios/fixtures.ts";
import type { Scenario } from "./support/v26-scenarios/fixtures.ts";
import { replayScenario, STRATEGIES } from "./support/v26-scenarios/replay.ts";
import type { ReplayedTurn } from "./support/v26-scenarios/replay.ts";
import { roleHistoryAdapter, unifiedJudgmentAdapter } from "./support/v26-scenarios/role-history.ts";

// A synthetic dialogue with the shape of the first v27 trial (no real utterance): three figures are named in public. The partner
// accepts two AI proposals without saying the name and restates nothing for the third, the classifier links one acceptance to the AI's
// construal and labels two acceptances "not an answer to a checked point", and one name is the partner's, restated by the AI.
// Every claim comes from the production path (no AI claim is added by the adapter).
const [a, b, c] = slots;
const policy = V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY;
const describeA = "一つ目は細い帯の先に三角がついた形です。";
const aiSeesA = "細い帯の端に三角が接して見えます";
const acceptA = "じゃあそれにしましょう。";
const proposeB = "二つ目は角が向き合う形なので『角合わせ』にしよう。";
const confirmB = "角合わせね。";
const describeC = "三つ目は台の上に小さい三角が乗った形です。";
const aiSeesC = "台に小さい三角が乗って見えます";
const acceptC = "それにするか。";
const UNRESOLVED_FIGURES = "名前が決まっていない図形が残っていることを短く伝えてください。";

const scenario: Scenario = { id: "v28-record-shaped-three-names", turns: [
  { human: [describeA], claims: [claim(describeA, "contour", [a], "assert")],
    plan: { naming: { figureId: a, move: "may_propose" } },
    generated: generation(`${aiSeesA}。この形を「細旗」と呼びませんか？`, { figure: a, name: "細旗" }),
    aiClaims: [claim(aiSeesA, "construal", [a], "construe")] },
  { human: [acceptA],
    claims: [claim(acceptA, "name", [a], "name_accept", { answersPreviousAi: true, answersChecked: "no", antecedentProposition: aiSeesA })],
    plan: { naming: { figureId: a, move: "agree", name: "細旗", mode: "full" } }, generated: generation("では「細旗」で決まりですね。") },
  { human: [proposeB], claims: [claim(proposeB, "name", [b], "name_propose", { name: "角合わせ" })],
    plan: { naming: { figureId: b, move: "may_propose" } }, generated: generation("「角合わせ」、いいですね。", { figure: b, name: "角合わせ" }) },
  { human: [confirmB], claims: [claim(confirmB, "name", [b], "name_accept", { answersPreviousAi: true, answersChecked: "no" })],
    plan: { naming: { figureId: b, move: "agree", name: "角合わせ", mode: "full" } }, generated: generation("「角合わせ」で決まりですね。") },
  { human: [describeC], claims: [claim(describeC, "contour", [c], "assert")],
    plan: { naming: { figureId: c, move: "may_propose" } },
    generated: generation(`${aiSeesC}。「小屋」はどうでしょう？`, { figure: c, name: "小屋" }),
    aiClaims: [claim(aiSeesC, "construal", [c], "construe")] },
  { human: [acceptC],
    claims: [claim(acceptC, "name", [c], "name_accept", { answersPreviousAi: true, answersChecked: "yes", antecedentProposition: aiSeesC })],
    plan: { naming: { figureId: c, move: "agree", name: "小屋", mode: "full" }, close: true },
    generated: generation("三つとも決まったので、ここで終えてもいいですか？") },
] };

type Message = { role: string; content: string };
type Published = Extract<ReplayedTurn, { status: "published" }>;
function published(turn: ReplayedTurn): Published {
  assert.equal(turn.status, "published");
  return turn as Published;
}
const generationMessages = (turn: ReplayedTurn): Message[] => {
  const request = turn.requests.find(call => call.provider === "terra" && call.phase.startsWith("generation"));
  assert.ok(request, "a published turn has a generation request");
  return (JSON.parse(request.body) as { messages: Message[] }).messages;
};
const priorClaimsOf = (turn: ReplayedTurn) => turn.requests.filter(call => call.phase === "local_classification")
  .flatMap(call => (JSON.parse((JSON.parse(call.body) as { state: string }).state) as { priorClaims: Array<{ speaker: string; act: string; name: string | null }> }).priorClaims);

test("v28 records the three public agreements; v27 on the same script keeps one (the audited loss)", async () => {
  const unified = await replayScenario(scenario, unifiedJudgmentAdapter, { strategyPolicy: policy, assertPair() {} });
  const legacy = await replayScenario(scenario, roleHistoryAdapter, { strategyPolicy: policy, assertPair() {} });
  for (const strategy of STRATEGIES) {
    for (const pair of [...unified, ...legacy]) assert.equal(pair[strategy].status, "published", `${strategy}: no turn stops`);
    const last = published(unified.at(-1)![strategy]);
    assert.deepEqual(last.ledger, { [a]: { status: "agreed", name: "細旗" }, [b]: { status: "agreed", name: "角合わせ" },
      [c]: { status: "agreed", name: "小屋" } }, `${strategy}: v28 ledger`);
    // The partner proposed 角合わせ; the AI restated it, and the agreement keeps the partner's proposal turn.
    assert.equal(last.memory.common.names.find(entry => entry.figureId === b)?.proposalTurn, 5);
    const closing = generationMessages(last).map(message => message.content).join("\n");
    assert.doesNotMatch(closing, new RegExp(UNRESOLVED_FIGURES), `${strategy}: the closing turn does not claim an unnamed figure`);

    const old = published(legacy.at(-1)![strategy]);
    assert.deepEqual(old.ledger?.[c], { status: "agreed", name: "小屋" });
    assert.notEqual(old.ledger?.[a]?.status, "agreed", "v27 loses the acceptance labelled not_an_answer");
    assert.notEqual(old.ledger?.[b]?.status, "agreed", "v27 loses the restated partner proposal");
    assert.match(generationMessages(old).map(message => message.content).join("\n"), new RegExp(UNRESOLVED_FIGURES));
  }
});

test("v28 keeps the contradicted acceptance as unresolved evidence, records the gate, and puts the AI's name proposal on the graph", async () => {
  const unified = await replayScenario(scenario, unifiedJudgmentAdapter, { strategyPolicy: policy, assertPair() {} });
  const legacy = await replayScenario(scenario, roleHistoryAdapter, { strategyPolicy: policy, assertPair() {} });
  for (const strategy of STRATEGIES) {
    const acceptance = published(unified[1][strategy]);
    const unresolved = acceptance.record.unresolvedClaims as readonly UnresolvedClaim[] | undefined;
    assert.deepEqual(unresolved?.map(({ turn, quote, act, aspect, targets, classifierRespondsToTurn, extractedRespondsToTurn, answersChecked, reason }) =>
      ({ turn, quote, act, aspect, targets, classifierRespondsToTurn, extractedRespondsToTurn, answersChecked, reason })),
    [{ turn: 3, quote: acceptA, act: "name_accept", aspect: "name", targets: [a], classifierRespondsToTurn: 2, extractedRespondsToTurn: 2,
      answersChecked: "no", reason: "inconsistent_claim_response" }]);
    assert.ok(acceptance.memory.unresolvedClaims?.some(entry => entry.quote === acceptA));
    const plan = acceptance.requests.find(call => call.phase === "plan");
    assert.ok(plan);
    const memo = JSON.parse((JSON.parse((JSON.parse(plan.body) as { state: string }).state) as { memo: string }).memo) as { unresolvedClaims?: unknown[] };
    assert.equal(memo.unresolvedClaims?.length, 1, `${strategy}: Jev sees the unresolved reading`);
    const gate = acceptance.record.namingGate as readonly NamingGateDecision[] | undefined;
    assert.deepEqual(gate?.map(({ figureId, move, result, reason }) => ({ figureId, move, result, reason })),
      [{ figureId: a, move: "agree", result: "confirmed", reason: null }]);

    // The AI proposal of turn 6 is an AI claim when the partner answers at turn 7, so that acceptance is verified (v28 only).
    const confirm = published(unified[3][strategy]);
    assert.ok(priorClaimsOf(confirm).some(row => row.speaker === "ai" && row.act === "name_propose" && row.name === "角合わせ"));
    assert.ok(!priorClaimsOf(legacy[3][strategy]).some(row => row.speaker === "ai" && row.act === "name_propose"));
    assert.ok(confirm.memory.partner.some(entry => entry.quote === confirmB && entry.kind === "acceptance"));
  }
});

test("v28 sends the same Jev requests in both conditions when nothing is intervened", async () => {
  const unified = await replayScenario(scenario, unifiedJudgmentAdapter, { strategyPolicy: policy, assertPair() {} });
  for (const [index, pair] of unified.entries()) {
    const jev = (turn: ReplayedTurn) => turn.requests.filter(call => call.provider === "jev").map(call => call.body);
    assert.deepEqual(jev(pair["repair-first"]), jev(pair["bypass-enabled"]), `turn ${index + 1}`);
    assert.deepEqual(published(pair["repair-first"]).memory, published(pair["bypass-enabled"]).memory, `turn ${index + 1} memory`);
  }
});
