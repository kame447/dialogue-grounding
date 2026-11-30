import assert from "node:assert/strict";
import { test } from "node:test";
import type { AiPublicResearch, LocalClaimView } from "../dialogue-model/runtime/local-grounding/contract.ts";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V28_MEMORY_VERSION } from "../dialogue-model/runtime/v26/contract.ts";
import type { UnresolvedClaim } from "../dialogue-model/runtime/v26/contract.ts";
import { applyUnresolvedClaims, createV26Memory, V28_UNRESOLVED_CLAIM_LIMIT } from "../dialogue-model/runtime/v26/memory.ts";
import type { LocalHumanClaim } from "../dialogue-model/runtime/v26/prestage.ts";
import { claim, generation, observationMemo, slots } from "./support/v26-scenarios/fixtures.ts";
import type { Scenario } from "./support/v26-scenarios/fixtures.ts";
import { replayScenario, STRATEGIES } from "./support/v26-scenarios/replay.ts";
import type { ReplayedTurn } from "./support/v26-scenarios/replay.ts";
import { roleHistoryAdapter, unifiedJudgmentAdapter } from "./support/v26-scenarios/role-history.ts";

const [figure] = slots;
const name = "小舟";
const description = "細い帯が見えます。";
const feature = "細い三角がつながっています。";
const proposalText = `この形を「${name}」と呼びませんか？`;
const acceptance = `名前は「${name}」でお願いします。`;
const bareReply = "それです。";

const offer = {
  human: [description], claims: [claim(description, "contour", [figure], "assert")],
  plan: { naming: { figureId: figure, move: "may_propose" } } as const,
  generated: generation(proposalText, { figure, name }),
};
const selectPrior = { answersPreviousAi: true, antecedentProposition: feature, answersChecked: "unknown" } as const;
const planOptions = { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY } as const;

function published(turn: ReplayedTurn) {
  assert.equal(turn.status, "published");
  return turn;
}

function requestBodies(turn: ReplayedTurn, phase: string): string[] {
  return turn.requests.filter(request => request.phase === phase).map(request => request.body);
}

function planMemo(turn: ReplayedTurn): { unresolvedClaims?: UnresolvedClaim[] } {
  const { state } = JSON.parse(requestBodies(turn, "plan")[0]) as { state: string };
  const { memo } = JSON.parse(state) as { memo: string };
  return JSON.parse(memo);
}

function classifierPriorClaims(turn: ReplayedTurn): LocalClaimView[] {
  const { state } = JSON.parse(requestBodies(turn, "local_classification")[0]) as { state: string };
  return (JSON.parse(state) as { priorClaims: LocalClaimView[] }).priorClaims;
}

test("v28 makes the committed AI proposal a classifier antecedent and verifies the linked acceptance", async () => {
  const scenario: Scenario = { id: "v28-recorded-ai-proposal-antecedent", turns: [offer, {
    human: [acceptance], claims: [claim(acceptance, "name", [figure], "name_accept", {
      name, answersPreviousAi: true, antecedentProposition: name,
    })], generated: generation("呼び名を確認できました。"),
  }] };
  const [first, second] = await replayScenario(scenario, unifiedJudgmentAdapter, planOptions);
  for (const condition of STRATEGIES) {
    const initial = published(first[condition]);
    assert.equal(initial.record.generation.proposalRecorded, true);
    const turn = published(second[condition]);
    const proposal = classifierPriorClaims(turn).find(row => row.id === "3:ai1");
    assert.ok(proposal);
    assert.equal(proposal.sourceTurn, initial.publication.turn);
    assert.equal(proposal.speaker, "ai");
    assert.equal(proposal.aspect, "name");
    assert.equal(proposal.act, "name_propose");
    assert.equal(proposal.proposition, name);
    assert.deepEqual(proposal.targets, [figure]);
    assert.deepEqual((turn.record.aiPublic as AiPublicResearch).application?.nameIds, [proposal.id]);
    assert.ok(turn.memory.partner.some(row => row.turn === 3 && row.quote === acceptance && row.kind === "acceptance"));
    assert.deepEqual(turn.memory.unresolvedClaims, []);
  }
});

const conflictingReadings: Scenario = {
  id: "v28-unresolved-readings", turns: [
    { ...offer, generated: generation(`${feature}${proposalText}`, { figure, name }),
      aiClaims: [claim(feature, "part", [figure], "assert")] },
    { human: [acceptance, bareReply], claims: [claim(acceptance, "name", [figure], "name_accept", { ...selectPrior, name }),
      claim(bareReply, "part", [figure], "agree", selectPrior)], generated: generation("形の説明を続けます。") },
    { human: ["その名前で構いません。"], claims: [claim("その名前で構いません。", "name", [figure], "name_accept", {
      answersPreviousAi: true, answersChecked: "unknown",
    })], generated: generation("分かりました。") },
  ],
};

test("v28 keeps rejected and acknowledged readings as unresolved evidence for Jev only", async () => {
  const turns = await replayScenario(conflictingReadings, unifiedJudgmentAdapter, planOptions);
  for (const condition of STRATEGIES) {
    const turn = published(turns[1][condition]);
    const expected: UnresolvedClaim[] = [{
      turn: 3, quote: acceptance, act: "name_accept", aspect: "name", targets: [figure], name,
      classifierRespondsToTurn: 2, extractedRespondsToTurn: 2, answersChecked: "unknown", reason: "inconsistent_claim_response",
    }, {
      turn: 4, quote: bareReply, act: "agree", aspect: "part", targets: [figure], name: null,
      classifierRespondsToTurn: 2, extractedRespondsToTurn: 2, answersChecked: "unknown", reason: "acknowledged_by_verification",
    }];
    assert.deepEqual(turn.record.unresolvedClaims, expected);
    assert.deepEqual(turn.memory.unresolvedClaims, expected);
    assert.deepEqual(planMemo(turn).unresolvedClaims, expected);
    assert.ok(turn.memory.partner.some(row => row.quote === bareReply && row.kind === "other" && row.candidateFigures.length === 0));
    assert.ok(!turn.memory.partner.some(row => row.quote === acceptance || row.quote === bareReply && row.kind === "acceptance"));
    for (const phase of ["prestage", "generation"]) {
      const bodies = requestBodies(turn, phase);
      assert.equal(bodies.length, 1);
      assert.doesNotMatch(bodies[0], /unresolvedClaims|acknowledged_by_verification|inconsistent_claim_response/u);
    }

    const next = published(turns[2][condition]);
    const withoutAntecedent: UnresolvedClaim = {
      turn: 6, quote: "その名前で構いません。", act: "name_accept", aspect: "name", targets: [figure], name: null,
      classifierRespondsToTurn: null, extractedRespondsToTurn: 5, answersChecked: "unknown", reason: "missing_claim_response",
    };
    assert.deepEqual(next.record.unresolvedClaims, [withoutAntecedent]);
    assert.deepEqual(next.memory.unresolvedClaims, [...expected, withoutAntecedent]);
    assert.deepEqual(planMemo(next).unresolvedClaims, [...expected, withoutAntecedent]);
  }
});

test("v27 on the same script keeps its request shape and omits v28-only evidence and proposal claims", async () => {
  const older = await replayScenario(conflictingReadings, roleHistoryAdapter, planOptions);
  const newer = await replayScenario(conflictingReadings, unifiedJudgmentAdapter, planOptions);
  for (const condition of STRATEGIES) {
    const previous = published(older[1][condition]);
    const current = published(newer[1][condition]);
    assert.equal(Object.hasOwn(previous.memory, "unresolvedClaims"), false);
    assert.equal(Object.hasOwn(previous.record, "unresolvedClaims"), false);
    assert.equal(Object.hasOwn(planMemo(previous), "unresolvedClaims"), false);
    assert.ok(!classifierPriorClaims(previous).some(row => row.speaker === "ai" && row.act === "name_propose"));
    for (const phase of ["prestage", "generation"]) assert.deepEqual(requestBodies(previous, phase), requestBodies(current, phase));
  }
});

test("a rejected interpretation cannot answer an unrelated AI question in v28", async () => {
  const question = "角は帯のどこについていますか？";
  const reply = "呼び名については賛成です。";
  const scenario: Scenario = { id: "v28-rejected-naming-reply-leaves-a-shape-question-open", turns: [
    { human: [description], claims: [claim(description, "contour", [figure], "assert")],
      generated: generation(question), aiClaims: [claim(question, "part", [figure], "ask")] },
    { human: [reply], claims: [claim(reply, "name", [figure], "name_accept", { answersPreviousAi: true,
      antecedentProposition: question, answersChecked: "yes" })], generated: generation("呼び名のことですね。") },
  ] };
  const [, before] = await replayScenario(scenario, roleHistoryAdapter, planOptions);
  const [, after] = await replayScenario(scenario, unifiedJudgmentAdapter, planOptions);
  for (const condition of STRATEGIES) {
    const previous = published(before[condition]);
    const current = published(after[condition]);
    const qa = current.memory.qa.find(row => row.questionQuote === question);
    assert.equal(qa?.status, "open");
    assert.equal(qa.answer, null);
    assert.deepEqual(current.memory.unresolvedClaims, [{ turn: 3, quote: reply, act: "name_accept", aspect: "name",
      targets: [figure], name: null, classifierRespondsToTurn: 2, extractedRespondsToTurn: 2, answersChecked: "yes",
      reason: "inconsistent_claim_response" }]);
    assert.deepEqual(planMemo(current).unresolvedClaims, current.memory.unresolvedClaims);
    const legacy = previous.memory.qa.find(row => row.questionQuote === question);
    assert.equal(legacy?.status, "answered");
    assert.deepEqual(legacy.answer, { turn: 3, quote: reply, polarity: "yes" });
  }
});

test("unresolved memory deduplicates rejected readings and retains only the latest sixteen", () => {
  const entry = (turn: number): LocalHumanClaim => ({ turn, speaker: "human", quote: `読み ${turn}`, act: "agree",
    aspect: "part", targets: [figure], name: null, answersTurn: turn - 1, verified: false,
    extractedRespondsToTurn: turn - 1, unresolvedReason: "inconsistent_claim_response" });
  const claims = Array.from({ length: V28_UNRESOLVED_CLAIM_LIMIT + 1 }, (_, index) => entry(index + 2));
  const old = createV26Memory({ slots, observationMemo });
  assert.deepEqual(applyUnresolvedClaims(old, claims), { memory: old, added: [] });
  const empty = createV26Memory({ slots, observationMemo, version: V28_MEMORY_VERSION });
  const first = applyUnresolvedClaims(empty, [claims[0]]);
  const second = applyUnresolvedClaims(first.memory, [...claims, claims[1]]);
  assert.equal(second.added.length, V28_UNRESOLVED_CLAIM_LIMIT);
  assert.deepEqual(second.memory.unresolvedClaims, second.added);
  assert.equal(second.memory.unresolvedClaims?.[0].turn, 3);
  assert.equal(second.memory.unresolvedClaims?.[0].classifierRespondsToTurn, null);
  assert.equal(second.memory.unresolvedClaims?.[0].extractedRespondsToTurn, 2);
});
