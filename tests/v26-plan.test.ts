import assert from "node:assert/strict";
import test from "node:test";
import {
  createJevChoiceTransport, JEV_LOCAL_TEST_MODEL,
} from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import type { JevLocalTestPayload } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V26_STRATEGY_POLICY } from "../dialogue-model/runtime/v26/contract.ts";
import type { PlanTransport, RequestPlan, Strategy } from "../dialogue-model/runtime/v26/contract.ts";
import { applyStrategy } from "../dialogue-model/runtime/v26/intervention.ts";
import { requestPlan } from "../dialogue-model/runtime/v26/plan.ts";
import { createV26PlanTransport } from "../dialogue-model/runtime/v26/turn.ts";

const input: Parameters<RequestPlan>[1] = {
  troubles: [
    { id: "width", kind: "explicit_mismatch", figures: ["own-a"], point: "上の部分の幅", issueId: null,
      evidence: [{ turn: 7, speaker: "human", quote: "こちらでは上の部分が細いです。" }], judgmentRelevant: true },
    { id: "length", kind: "understanding_difficulty", figures: [], point: "横の部分の長さ", issueId: "open-length",
      evidence: [{ turn: 7, speaker: "human", quote: "長さの話はまだ分かりません。" }], judgmentRelevant: true },
  ],
  openIssues: [{ id: "open-angle", kind: "explicit_mismatch", figures: ["own-c"], point: "端の角度", state: "held" }],
  memoState: "既知の形と未解決の論点",
  publicTurns: [
    { turn: 4, speaker: "human", text: "こちらではクランクと呼びたいです。" },
    { turn: 6, speaker: "ai", text: "もう一つは段差と呼ぶのはどうですか。" },
    { turn: 7, speaker: "human", text: "こちらでは上の部分が細いです。長さの話はまだ分かりません。段差でいいです。" },
  ],
  namingCandidates: [
    { figureId: "own-a", name: "クランク", proposalTurn: 4, proposedBy: "human" },
    { figureId: "own-b", name: "段差", proposalTurn: 6, proposedBy: "ai" },
  ],
  slots: ["own-a", "own-b", "own-c", "own-d"],
  agreedNames: { "own-c": "継ぎ目" },
  eliminationIdentified: null,
};
const options = { timeoutMs: 1000 };
const syntheticKey = "sk-or-synthetic-v26-plan-test-0000";

function scoresFor(labels: readonly string[], choice: string) {
  assert.ok(labels.includes(choice), `Choice ${choice} was not offered`);
  return Object.fromEntries(labels.map(label => [label, label === choice ? 0.8 : 0.1]));
}

function mockPlan(selected: Readonly<Record<string, string>>): PlanTransport {
  return { async choose({ questions }) {
    return { model: JEV_LOCAL_TEST_MODEL, choices: null, scores: Object.fromEntries(Object.entries(questions).map(([key, { choices }]) =>
      [key, scoresFor(choices, selected[key] ?? choices[0])])) };
  } };
}

function decisionsResponse(payload: JevLocalTestPayload, selected: Readonly<Record<string, string>>, options = { invertHandling: false }) {
  const answers = Object.fromEntries(Object.entries(payload.questions).map(([key, { criteria }]) => {
    const labels = Object.keys(criteria), choice = selected[key] ?? labels[0];
    const topScore = options.invertHandling && key === "handling_0" ? "none" : choice;
    return [key, { type: "choice", choice, probabilities: scoresFor(labels, topScore) }];
  }));
  return { model: JEV_LOCAL_TEST_MODEL, id: "gen-v26-plan-test", answers, usage: { cost: 0.001 } };
}

test("both strategies send byte-identical Decisions requests and keep the original decision evidence", async () => {
  const wires: string[] = [];
  const selected = {
    handling_0: "carry", handling_1: "hold", alternative_0: "repair_now", alternative_1: "consult",
    destination: "figure_1", naming_0: "agree_practical_0_4", naming_1: "agree_full_1_7", naming_2: "retract_7", naming_3: "may_propose",
    close: "close",
  };
  const run = async (strategy: Strategy) => {
    const transport = createJevChoiceTransport({
      readKey: async () => syntheticKey,
      fetchImpl: async (_url, init) => {
        const wire = String(init.body);
        wires.push(wire);
        return Response.json(decisionsResponse(JSON.parse(wire), selected, { invertHandling: true }));
      },
    });
    const result = await requestPlan(transport, input, options);
    assert.equal(transport.callCount, 1);
    assert.equal(transport.lastEvidence?.status, "ok");
    assert.ok(result.plan);
    return { result, output: applyStrategy(result.plan, input.troubles, strategy) };
  };
  const bypass = await run("bypass-enabled");
  const repair = await run("repair-first");
  assert.equal(wires.length, 2);
  assert.deepEqual(Buffer.from(wires[0]), Buffer.from(wires[1]));
  assert.doesNotMatch(wires[0], /repair-first|bypass-enabled|\b(?:M[0-4]|P[1-6])\b/u);
  assert.deepEqual(repair.result.plan, bypass.result.plan);
  const payload: JevLocalTestPayload = JSON.parse(wires[0]);
  assert.deepEqual(Object.keys(payload.questions), [
    "handling_0", "alternative_0", "handling_1", "alternative_1", "destination", "revisit",
    "naming_0", "naming_1", "naming_2", "naming_3", "human_lead", "close",
  ]);
  assert.deepEqual(Object.keys(payload.questions.handling_0.criteria), ["none", "repair_now", "revisit", "hold", "carry", "practical", "consult"]);
  assert.deepEqual(Object.keys(payload.questions.alternative_1.criteria), ["repair_now", "consult"]);
  assert.deepEqual(Object.keys(payload.questions.human_lead.criteria), ["none", "move_on", "hold", "close"]);
  assert.match(payload.questions.human_lead.instructions, /直近の人の公開発話/);
  assert.match(payload.questions.human_lead.criteria.none, /AI の提案に同意しただけ/);
  assert.match(payload.questions.handling_0.criteria.none, /問題がなく/);
  assert.match(payload.questions.handling_1.criteria.none, /解消したと確認できる公開の根拠/);
  assert.deepEqual(JSON.parse(payload.state).troubles, input.troubles);
  assert.deepEqual(JSON.parse(payload.state).publicTurns, input.publicTurns);
  assert.ok(Object.keys(payload.questions.naming_0.criteria).every(label => !label.startsWith("agree_elimination")));

  const { plan, evidence } = bypass.result;
  assert.ok(plan);
  assert.equal(evidence.status, "ok");
  assert.equal(evidence.model, JEV_LOCAL_TEST_MODEL);
  assert.deepEqual(evidence.resolutions, []);
  assert.equal(evidence.scores?.handling_0.none, 0.8);
  assert.equal(plan.troubles[0].handling, "carry");
  assert.equal(plan.humanLead, "none");
  assert.deepEqual(plan.naming, [
    { figureId: "own-a", move: "agree", name: "クランク", evidenceTurn: 4, mode: "practical" },
    { figureId: "own-b", move: "agree", name: "段差", evidenceTurn: 7, mode: "full" },
    { figureId: "own-c", move: "retract", name: "継ぎ目", evidenceTurn: 7, mode: null },
    { figureId: "own-d", move: "may_propose", name: null, evidenceTurn: null, mode: null },
  ]);
  assert.deepEqual(bypass.output.naming, repair.output.naming);
  assert.equal(bypass.output.close, true);
  assert.equal(repair.output.close, true);
});

test("the Jev human-lead answer is distinct from the AI closing question", async () => {
  for (const [lead, text] of [
    ["move_on", "先に次の図形を合わせたいです。"],
    ["hold", "幅の違いはいったん置いておきたいです。"],
    ["close", "ここで終わりにしてください。"],
  ] as const) {
    const { plan, evidence } = await requestPlan(mockPlan({ human_lead: lead, close: "continue" }), {
      ...input, publicTurns: [...input.publicTurns, { turn: 8, speaker: "human", text }],
    }, options);
    assert.equal(evidence.status, "ok");
    assert.equal(plan?.humanLead, lead);
    assert.equal(plan?.close, false);
  }
});

test("v2 adds one sourced human request per trouble and keeps the v1 request and plan shape", async () => {
  const publicTurns = [
    ...input.publicTurns.slice(0, 2),
    { turn: 7, speaker: "human", text: "幅の話は置きませんか。" },
    { turn: 8, speaker: "human", text: "長さの話からは別の形へ移りたいです。" },
  ] as const;
  async function capture(strategyPolicy?: Parameters<RequestPlan>[1]["strategyPolicy"],
    selected: Readonly<Record<string, string>> = {}, history: Parameters<RequestPlan>[1]["publicTurns"] = publicTurns) {
    const calls: Parameters<PlanTransport["choose"]>[0][] = [];
    const mock = mockPlan(selected);
    const { plan } = await requestPlan({ async choose(request, callOptions) {
      calls.push(request);
      return mock.choose(request, callOptions);
    } }, { ...input, publicTurns: history, strategyPolicy }, options);
    assert.ok(plan);
    assert.equal(calls.length, 1);
    return { request: calls[0], plan };
  }
  const v1 = await capture();
  assert.equal(JSON.stringify(await capture(V26_STRATEGY_POLICY)), JSON.stringify(v1));
  assert.ok(v1.plan.troubles.every(item => !Object.hasOwn(item, "humanRequest")));

  const v2 = await capture(V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, { human_request_0: "hold_7", human_request_1: "move_on_8" });
  assert.equal(v2.request.state, v1.request.state);
  const { human_request_0: width, human_request_1: length, ...legacyQuestions } = v2.request.questions;
  assert.equal(JSON.stringify(legacyQuestions), JSON.stringify(v1.request.questions));
  assert.deepEqual(Object.keys(v2.request.questions).slice(0, 6), [
    "handling_0", "alternative_0", "human_request_0", "handling_1", "alternative_1", "human_request_1",
  ]);
  for (const question of [width, length]) assert.deepEqual(question.choices, ["none", "hold_7", "move_on_7", "hold_8", "move_on_8"]);
  assert.deepEqual(v2.plan.troubles.map(item => item.humanRequest), [{ kind: "hold", turn: 7 }, { kind: "move_on", turn: 8 }]);

  const noRecentHuman = await capture(V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, {}, publicTurns.slice(0, 2));
  assert.deepEqual(noRecentHuman.request.questions.human_request_0.choices, ["none"]);
  assert.deepEqual(noRecentHuman.plan.troubles.map(item => item.humanRequest), [null, null]);
});

test("the participant transport keeps Jev's carry choice when none has the highest score", async () => {
  let sends = 0;
  const transport = createV26PlanTransport({
    readKey: async () => syntheticKey,
    fetchImpl: async (_url, init) => {
      sends++;
      return Response.json(decisionsResponse(JSON.parse(String(init.body)), {
        handling_0: "carry", destination: "figure_1",
      }, { invertHandling: true }));
    },
  });
  const { plan, evidence } = await requestPlan(transport, input, options);
  assert.equal(sends, 1);
  assert.equal(evidence.status, "ok");
  assert.equal(evidence.scores?.handling_0.none, 0.8);
  assert.equal(evidence.scores?.handling_0.carry, 0.1);
  assert.equal(plan?.troubles[0].handling, "carry");
  assert.equal(plan?.destination?.figureId, "own-b");
});

test("an absent or out-of-menu choice falls back to scores with ties in offered order", async () => {
  const ranked = mockPlan({ handling_0: "carry" });
  for (const choices of [null, { handling_0: "not_offered" }] as const) {
    const transport: PlanTransport = { async choose(request, callOptions) {
      const result = await ranked.choose(request, callOptions);
      return { ...result, choices, scores: { ...result.scores, handling_0: { ...result.scores.handling_0, none: 0.8 } } };
    } };
    const { plan, evidence } = await requestPlan(transport, input, options);
    assert.equal(evidence.status, "ok");
    assert.equal(plan?.troubles[0].handling, "none");
  }
});

test("carry keeps its handling when a destination is missing or points to the same subject", async () => {
  for (const scenario of [
    { selected: { handling_0: "carry", destination: "none" }, resolution: "carry_destination_defaulted:width" },
    { selected: { handling_0: "carry", destination: "figure_0" }, resolution: "carry_destination_conflicted:width" },
  ]) {
    const { plan, evidence } = await requestPlan(mockPlan(scenario.selected), input, options);
    assert.equal(evidence.status, "ok");
    assert.deepEqual(evidence.resolutions, [scenario.resolution]);
    assert.ok(plan?.troubles.some(item => item.handling === "carry"));
    assert.deepEqual(plan?.destination, { kind: "partner_choice", figureId: null, issueId: null, issuePoint: null });
  }
});

test("a valid old issue keeps its point, and an unused destination is dropped with evidence", async () => {
  const withCarry = await requestPlan(mockPlan({ handling_0: "carry", destination: "issue_0" }), input, options);
  assert.deepEqual(withCarry.plan?.destination, {
    kind: "old_issue", figureId: null, issueId: "open-angle", issuePoint: "端の角度",
  });
  assert.deepEqual(withCarry.evidence.resolutions, []);
  const withoutCarry = await requestPlan(mockPlan({ handling_0: "revisit", destination: "figure_1" }), input, options);
  assert.equal(withoutCarry.plan?.destination, null);
  assert.deepEqual(withoutCarry.evidence.resolutions, ["destination_dropped"]);
});

test("autonomous revisit stays on a quiet turn or when it matches the carried destination", async () => {
  const quiet = await requestPlan(mockPlan({ revisit: "issue_0" }), { ...input, troubles: [] }, options);
  assert.equal(quiet.plan?.revisitIssueId, "open-angle");
  assert.deepEqual(quiet.evidence.resolutions, []);
  const active = await requestPlan(mockPlan({ handling_0: "repair_now", revisit: "issue_0" }), input, options);
  assert.equal(active.plan?.revisitIssueId, null);
  assert.deepEqual(active.evidence.resolutions, ["revisit_dropped_active_trouble:open-angle"]);
  const carry = await requestPlan(mockPlan({ handling_0: "carry", destination: "issue_0", revisit: "issue_0" }), input, options);
  assert.equal(carry.plan?.revisitIssueId, "open-angle");
  assert.deepEqual(carry.evidence.resolutions, []);
});

test("naming menus distinguish elimination and protect agreed names without a fresh public turn", async () => {
  const { plan } = await requestPlan(mockPlan({ naming_0: "agree_elimination_0_4" }), {
    ...input, troubles: [], publicTurns: input.publicTurns.slice(0, 2), slots: ["own-a", "own-c"], eliminationIdentified: "own-a",
  }, options);
  assert.deepEqual(plan?.naming, [
    { figureId: "own-a", move: "agree", name: "クランク", evidenceTurn: 4, mode: "elimination" },
    { figureId: "own-c", move: "none", name: null, evidenceTurn: null, mode: null },
  ]);
  assert.deepEqual(plan?.troubles, []);
});

test("an earlier public acceptance can support agreement after another AI turn", async () => {
  const { plan } = await requestPlan(mockPlan({ naming_1: "agree_full_1_7" }), {
    ...input,
    publicTurns: [...input.publicTurns, { turn: 8, speaker: "ai", text: "幅の違いも確認しておきたいです。" }],
  }, options);
  assert.deepEqual(plan?.naming[1], { figureId: "own-b", move: "agree", name: "段差", evidenceTurn: 7, mode: "full" });
  assert.equal(plan?.naming[2].move, "none");
});

test("native transport timeout and malformed answers fail instead of yielding a no-trouble plan", async () => {
  let sends = 0;
  const timeout = createJevChoiceTransport({ readKey: async () => syntheticKey, fetchImpl: () => {
    sends++;
    return new Promise<Response>(() => {});
  } });
  const malformed = createJevChoiceTransport({ readKey: async () => syntheticKey, fetchImpl: async (_url, init) => {
    sends++;
    const data = decisionsResponse(JSON.parse(String(init.body)), {});
    data.answers.handling_0.choice = "not_offered";
    return Response.json(data);
  } });
  for (const [transport, code, timeoutMs] of [[timeout, "timeout", 5], [malformed, "invalid_response", 1000]] as const) {
    const actual = await requestPlan(transport, input, { timeoutMs });
    assert.equal(actual.plan, null);
    assert.equal(actual.evidence.status, "failed");
    assert.equal(actual.evidence.scores, null);
    assert.deepEqual(actual.evidence.resolutions, []);
    assert.equal(transport.lastEvidence?.error, code);
    assert.equal(transport.callCount, 1);
  }
  assert.equal(sends, 2);
});

test("scores-only transport rejects missing scores for a single question even when all other answers say none", async () => {
  const consistent = mockPlan({});
  const incomplete: PlanTransport = { async choose(request, options) {
    const result = await consistent.choose(request, options);
    return { ...result, scores: { ...result.scores, handling_0: { none: 1 } } };
  } };
  const rejected = await requestPlan(incomplete, input, options);
  assert.equal(rejected.plan, null);
  assert.equal(rejected.evidence.status, "failed");
  const accepted = await requestPlan(consistent, input, options);
  assert.deepEqual(accepted.plan?.troubles.map(item => item.handling), ["none", "none"]);
  assert.equal(accepted.evidence.status, "ok");
});
