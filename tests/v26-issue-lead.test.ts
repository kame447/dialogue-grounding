import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V26_STRATEGY_POLICY } from "../dialogue-model/runtime/v26/contract.ts";
import type {
  Destination, Handling, HumanRequest, PlanTransport, PublicTurn, RefusalReplacement, RequestPlan, TroubleCandidate, V26Plan,
} from "../dialogue-model/runtime/v26/contract.ts";
import { buildGenerationMessages } from "../dialogue-model/runtime/v26/generation.ts";
import { applyStrategy } from "../dialogue-model/runtime/v26/intervention.ts";
import { applyTurnOutcome, createV26Memory } from "../dialogue-model/runtime/v26/memory.ts";
import { requestPlan } from "../dialogue-model/runtime/v26/plan.ts";

const slots = ["own-a", "own-b", "own-c"];
const publicTurns: readonly PublicTurn[] = [
  { turn: 2, speaker: "human", text: "こちらからは輪郭が違って見えます。" },
  { turn: 3, speaker: "ai", text: "上側と下側を一つずつ見てみましょう。" },
  { turn: 4, speaker: "human", text: "上側の幅はいったん置きたいです。" },
  { turn: 5, speaker: "human", text: "下側の向きが違います。もう一つは先端の角度が違います。" },
];
const troubles: readonly TroubleCandidate[] = [
  { id: "width", kind: "explicit_mismatch", figures: [slots[0]], point: "上側の幅", issueId: null,
    evidence: [{ turn: 4, speaker: "human", quote: publicTurns[2].text }], judgmentRelevant: true },
  { id: "direction", kind: "explicit_mismatch", figures: [slots[0]], point: "下側の向き", issueId: null,
    evidence: [{ turn: 5, speaker: "human", quote: "下側の向きが違います。" }], judgmentRelevant: true },
  { id: "tip", kind: "explicit_mismatch", figures: [slots[1]], point: "先端の角度", issueId: null,
    evidence: [{ turn: 5, speaker: "human", quote: "もう一つは先端の角度が違います。" }], judgmentRelevant: true },
];
const input: Parameters<RequestPlan>[1] = {
  troubles, slots, publicTurns, memoState: "自分側の形と論点",
  openIssues: [{ id: "previous", kind: "understanding_difficulty", figures: [slots[2]], point: "輪郭のくぼみ", state: "held" }],
  namingCandidates: [], agreedNames: {}, eliminationIdentified: null,
};
const selected = {
  handling_0: "hold", handling_1: "carry", handling_2: "practical",
  alternative_1: "consult", destination: "figure_2", human_lead: "hold",
};
const [width, direction, tip] = troubles;
const strategies = ["repair-first", "bypass-enabled"] as const;
const policy = V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY;
const hold = { kind: "hold", turn: 4 } as const;
const moveOn = { kind: "move_on", turn: 5 } as const;
const destination: Destination = { kind: "other_figure", figureId: slots[2], issueId: null, issuePoint: null };

type JevRequest = Parameters<PlanTransport["choose"]>[0];

async function capturePlan(planInput: Parameters<RequestPlan>[1], choicesToSelect: Readonly<Record<string, string>> = selected) {
  const requests: JevRequest[] = [];
  const transport: PlanTransport = {
    async choose(request) {
      requests.push(request);
      const entries = Object.entries(request.questions);
      const choices = Object.fromEntries(entries.map(([key, question]) => [key, choicesToSelect[key] ?? question.choices[0]]));
      const scores = Object.fromEntries(entries.map(([key, question]) =>
        [key, Object.fromEntries(question.choices.map(label => [label, Number(label === choices[key])]))]));
      return { choices, scores, model: "mock-jev" };
    },
  };
  const { plan, evidence } = await requestPlan(transport, planInput, { timeoutMs: 1000 });
  assert.equal(requests.length, 1);
  assert.equal(evidence.status, "ok");
  assert.ok(plan);
  return { request: requests[0], plan };
}

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

test("v1 preserves the Jev request, persisted plan shape and intervention bytes from caeb033", async () => {
  const implicit = await capturePlan(input);
  const explicit = await capturePlan({ ...input, strategyPolicy: V26_STRATEGY_POLICY });
  // These hashes were captured from the unmodified baseline with this fixture.
  assert.equal(sha256(implicit.request), "8e87ca1caadd45b5f87a40a39d2b6df4c5c1abfabd0e4b913dd0e0e94fd61900");
  assert.equal(sha256(implicit.plan), "d64f2a1a1d9ac59d981d9cf75b54eae4b8f411cd1979bcc6eef548a5d7602314");
  assert.deepEqual(Object.keys(implicit.request.questions), [
    "handling_0", "alternative_0", "handling_1", "alternative_1", "handling_2", "alternative_2",
    "destination", "revisit", "naming_0", "naming_1", "naming_2", "human_lead", "close",
  ]);
  assert.ok(implicit.plan.troubles.every(item => !Object.hasOwn(item, "humanRequest")));
  assert.equal(JSON.stringify(explicit), JSON.stringify(implicit));
  const executions = strategies.map(strategy => applyStrategy(implicit.plan, troubles, strategy));
  assert.equal(sha256(executions), "171bf5b003fad89d6d4f533fb04679e17d8bf27c93091442b5f98f73901040ba");
  assert.equal(JSON.stringify(strategies.map(strategy => applyStrategy(implicit.plan, troubles, strategy, V26_STRATEGY_POLICY))),
    JSON.stringify(executions));
});

test("v2 asks each issue's human request after its alternative, with only current human turns as sources", async () => {
  const legacy = await capturePlan(input);
  const scoped = await capturePlan({ ...input, strategyPolicy: policy });
  const legacyKeys = Object.keys(legacy.request.questions);
  const expected = legacyKeys.flatMap(key => key.startsWith("alternative_")
    ? [key, key.replace("alternative_", "human_request_")] : [key]);
  assert.deepEqual(Object.keys(scoped.request.questions), expected);
  for (const key of legacyKeys) assert.deepEqual(scoped.request.questions[key], legacy.request.questions[key], key);
  for (const index of troubles.keys()) {
    assert.deepEqual(scoped.request.questions[`human_request_${index}`].choices,
      ["none", "hold_4", "move_on_4", "hold_5", "move_on_5"]);
  }
  assert.doesNotMatch(JSON.stringify(scoped.request), /strategyPolicy|v26_hold_carry_intervention|repair-first|bypass-enabled/u);
});

test("Jev answers retain their own source turns and the request bytes match both strategies", async () => {
  const choices = { ...selected, human_request_0: "hold_4", human_request_1: "move_on_5", human_request_2: "none" };
  const results = await Promise.all(strategies.map(async strategy => {
    const result = await capturePlan({ ...input, strategyPolicy: policy }, choices);
    return { ...result, execution: applyStrategy(result.plan, troubles, strategy, policy) };
  }));
  const [repair, bypass] = results;
  assert.equal(JSON.stringify(repair.request), JSON.stringify(bypass.request));
  assert.deepEqual(repair.plan, bypass.plan);
  assert.deepEqual(repair.plan.troubles.map(item => item.humanRequest), [hold, moveOn, null]);
  assert.deepEqual(repair.execution.record.humanLedKept, ["width", "direction"]);
  assert.deepEqual(bypass.execution.record.humanLedKept, ["width", "direction"]);
});

test("v2 offers only none if the last public event was from the AI", async () => {
  const earlier = { ...width, evidence: [{ turn: 2, speaker: "human" as const, quote: publicTurns[0].text }] };
  const { request, plan } = await capturePlan({
    ...input, strategyPolicy: policy, publicTurns: publicTurns.slice(0, 2), troubles: [earlier],
  }, {});
  assert.deepEqual(request.questions.human_request_0?.choices, ["none"]);
  assert.equal(plan.troubles[0].humanRequest, null);
});

type PlannedIssue = readonly [candidate: TroubleCandidate, handling: Handling, humanRequest: HumanRequest | null, ifRefused?: RefusalReplacement];

function issuePlan(issues: readonly PlannedIssue[], overrides: Partial<Omit<V26Plan, "troubles">> = {}): V26Plan {
  return {
    troubles: issues.map(([candidate, handling, humanRequest, ifRefused = "repair_now"]) =>
      ({ source: candidate.id, handling, ifRefused, humanRequest })),
    destination: null, naming: [], revisitIssueId: null, close: false, humanLead: "hold", ...overrides,
  };
}

function handlingOf(candidate: TroubleCandidate, handling: Exclude<Handling, "none">, humanLed: boolean, target: Destination | null = null) {
  return {
    source: candidate.id, handling, figures: candidate.figures, point: candidate.point, evidence: candidate.evidence,
    destination: target, name: null, humanLed,
  };
}

for (const [scope, other] of [["same figure", direction], ["different figure", tip]] as const) {
  test(`a partner pause on one issue exempts only that issue on the ${scope}`, () => {
    const candidates = [width, other];
    const plan = issuePlan([[width, "hold", hold], [other, "hold", null, "consult"]]);
    const before = structuredClone({ candidates, plan });

    const repair = applyStrategy(plan, candidates, "repair-first", policy);
    const bypass = applyStrategy(plan, candidates, "bypass-enabled", policy);
    assert.deepEqual(repair.executed, [handlingOf(width, "hold", true), handlingOf(other, "consult", false)]);
    assert.deepEqual(bypass.executed, [handlingOf(width, "hold", true), handlingOf(other, "hold", false)]);
    assert.deepEqual(repair.record, {
      strategy: "repair-first", humanLedKept: ["width"], destinationDropped: false,
      replaced: [{ source: other.id, from: "hold", to: "consult" }],
    });
    assert.deepEqual(bypass.record, {
      strategy: "bypass-enabled", humanLedKept: ["width"], destinationDropped: false, replaced: [],
    });
    assert.deepEqual({ candidates, plan }, before);
  });
}

test("a partner-led carry retains the destination while an AI-led hold and carry are replaced", () => {
  const plan = issuePlan([[width, "carry", moveOn], [direction, "hold", null], [tip, "carry", null, "consult"]],
    { humanLead: "move_on", destination });
  const repair = applyStrategy(plan, troubles, "repair-first", policy);
  assert.deepEqual(repair.executed, [
    handlingOf(width, "carry", true, destination),
    handlingOf(direction, "repair_now", false),
    handlingOf(tip, "consult", false),
  ]);
  assert.deepEqual(repair.record, {
    strategy: "repair-first", humanLedKept: ["width"], destinationDropped: false,
    replaced: [{ source: "direction", from: "hold", to: "repair_now" }, { source: "tip", from: "carry", to: "consult" }],
  });
  const bypass = applyStrategy(plan, troubles, "bypass-enabled", policy);
  assert.deepEqual(bypass.executed, [
    handlingOf(width, "carry", true, destination),
    handlingOf(direction, "hold", false),
    handlingOf(tip, "carry", false, destination),
  ]);
  assert.deepEqual(bypass.record, { strategy: "bypass-enabled", humanLedKept: ["width"], destinationDropped: false, replaced: [] });
});

test("a pause request keeps the same issue's carry without forcing repair", () => {
  const plan = issuePlan([[width, "carry", hold]], { destination, humanLead: "hold" });
  for (const strategy of strategies) {
    const result = applyStrategy(plan, [width], strategy, policy);
    assert.deepEqual(result.executed, [handlingOf(width, "carry", true, destination)]);
    assert.deepEqual(result.record.humanLedKept, [width.id]);
    assert.deepEqual(result.record.replaced, []);
  }
});

test("the destination is dropped only when the last carry is replaced", () => {
  const plan = issuePlan([[width, "hold", hold], [direction, "carry", null]], { destination });
  const repair = applyStrategy(plan, troubles, "repair-first", policy);
  assert.equal(repair.record.destinationDropped, true);
  assert.deepEqual(repair.record.humanLedKept, ["width"]);
  assert.deepEqual(repair.executed, [handlingOf(width, "hold", true), handlingOf(direction, "repair_now", false)]);
  const bypass = applyStrategy(plan, troubles, "bypass-enabled", policy);
  assert.equal(bypass.record.destinationDropped, false);
  assert.deepEqual(bypass.executed[1].destination, destination);
});

test("a v2 issue with no figure keeps its empty scope when another issue is scoped", () => {
  const unscoped = { ...width, figures: [] };
  const plan = issuePlan([[unscoped, "hold", null], [direction, "repair_now", null]]);
  for (const strategy of strategies) {
    const result = applyStrategy(plan, [unscoped, direction], strategy, policy);
    const handling = strategy === "repair-first" ? "repair_now" : "hold";
    assert.deepEqual(result.executed, [handlingOf(unscoped, handling, false), handlingOf(direction, "repair_now", false)]);
  }
});

test("a broad request exempts all and only the issues Jev linked to that same request", () => {
  const plan = issuePlan([[width, "carry", moveOn], [direction, "carry", moveOn], [tip, "hold", null]],
    { humanLead: "move_on", destination });
  for (const strategy of strategies) {
    const result = applyStrategy(plan, troubles, strategy, policy);
    assert.deepEqual(result.executed, [
      handlingOf(width, "carry", true, destination),
      handlingOf(direction, "carry", true, destination),
      handlingOf(tip, strategy === "repair-first" ? "repair_now" : "hold", false),
    ]);
    assert.deepEqual(result.record.humanLedKept, ["width", "direction"]);
    assert.equal(result.record.destinationDropped, false);
  }
});

test("none for every issue keeps the v1 no-request outcome even if the turn-wide lead says hold", () => {
  const plan = issuePlan([[width, "hold", null], [direction, "carry", null]], { destination });
  const legacy: V26Plan = { ...plan, humanLead: "none", troubles: plan.troubles.map(({ source, handling, ifRefused }) =>
    ({ source, handling, ifRefused })) };
  for (const strategy of strategies) {
    assert.deepEqual(applyStrategy(plan, troubles, strategy, policy), applyStrategy(legacy, troubles, strategy));
  }
});

test("an issue-level request does not change a repair, practical agreement or the separate closing decision", () => {
  const naming = [{ figureId: tip.figures[0], move: "agree", name: "目印", mode: "practical", evidenceTurn: 5 }] as const;
  const plan = issuePlan([[width, "repair_now", moveOn], [tip, "practical", hold]], { naming, humanLead: "close" });
  for (const strategy of strategies) {
    const closed = applyStrategy(plan, troubles, strategy, policy);
    assert.deepEqual(closed.executed, [handlingOf(width, "repair_now", false), { ...handlingOf(tip, "practical", false), name: "目印" }]);
    assert.deepEqual(closed.record, { strategy, humanLedKept: [], destinationDropped: false, replaced: [] });
    assert.deepEqual(closed.naming, naming);
    assert.equal(closed.close, true);
    assert.equal(applyStrategy({ ...plan, humanLead: "none", close: true }, troubles, strategy, policy).close, true);
    assert.equal(applyStrategy({ ...plan, humanLead: "none" }, troubles, strategy, policy).close, false);
  }
});

const separateIssues = issuePlan([[width, "hold", hold], [direction, "hold", null], [tip, "carry", moveOn]], { destination });

test("memory records human-led hold and carry only for their own issues", () => {
  const output = applyStrategy(separateIssues, troubles, "repair-first", policy);
  const published = "幅はあとにしましょう。下側の向きだけ今すり合わせて、次の話に進みます。";
  const memory = applyTurnOutcome(createV26Memory({ slots, observationMemo: null }), {
    aiTurn: 6, executed: output.executed, naming: output.naming, troubles, resolvedIssueIds: [],
    publicTurns: [...publicTurns, { turn: 6, speaker: "ai", text: published }], publishedText: published,
    proposal: null, proposalRecorded: false, statedConstrualIds: [], currentFigure: null,
  });
  assert.deepEqual(Object.fromEntries(memory.common.issues.map(issue => [issue.id, issue.tried.at(-1)?.what])), {
    width: "human_led_hold", direction: "repair_now", tip: "human_led_carry",
  });
});

test("generation receives an instruction for each issue and no policy or replacement fields", () => {
  const { executed } = applyStrategy(separateIssues, troubles, "repair-first", policy);
  const messages = buildGenerationMessages({
    figureCount: slots.length, window: publicTurns, outsideQuotes: [], handlings: executed,
    memo: { figures: slots.map(figureId => ({ figureId, shape: [], construals: [], partnerClaims: [], name: null, canPropose: false })),
      currentFigure: null, unansweredPartnerQuestions: [], awaitingAiQuestions: [] },
    agreements: [], retractions: [], close: null,
  });
  const rows = messages.filter(message => message.role === "system" && message.content.startsWith("【論点の扱い】"));
  const data = JSON.parse(messages.at(-1)!.content);
  assert.deepEqual(data.論点の扱い.map((row: { 論点: string }) => row.論点), [width.point, direction.point, tip.point]);
  assert.equal(rows.length, 3);
  assert.match(rows[0].content, /相手が今の点をいったん置くことを求めたので/u);
  assert.match(rows[1].content, /自分の説明を言い直す/u);
  assert.doesNotMatch(rows[1].content, /相手が.*求めたので/u);
  assert.match(rows[2].content, /相手が次へ進むことを求めたので/u);
  assert.doesNotMatch(JSON.stringify(messages), /humanRequest|humanLead|strategyPolicy|ifRefused|destinationDropped|replaced|置き換え|repair-first|bypass-enabled|v26_hold_carry_intervention/u);
});
