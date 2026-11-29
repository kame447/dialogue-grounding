import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V26_PARTICIPANT_PROFILE, V26_RUNTIME_VERSION, V26_STRATEGY_POLICY,
} from "../dialogue-model/runtime/v26/contract.ts";
import type { ExecutedHandling, Strategy, V26Runtime, V26StrategyPolicy, V26TurnRecord } from "../dialogue-model/runtime/v26/contract.ts";
import { v26RecordOptions } from "../dialogue-model/runtime/v26/profile.ts";
import { validateV26Record } from "../dialogue-model/runtime/v26/state.ts";
import type { V26PrivateState } from "../dialogue-model/runtime/v26/state.ts";
import { extractionDigest } from "../dialogue-model/runtime/v2/deferred-ai-extraction.ts";
import { scenarios } from "./support/v26-scenarios/fixtures.ts";
import type { Scenario } from "./support/v26-scenarios/fixtures.ts";
import { adapter, replayProfileSha256 } from "./support/v26-scenarios/integrated.ts";
import { issueLeadCases } from "./support/v26-scenarios/issue-lead-cases.ts";
import type { IssueLeadCase } from "./support/v26-scenarios/issue-lead-cases.ts";
import { replayScenario, STRATEGIES } from "./support/v26-scenarios/replay.ts";
import type { PairedTurn, ReplayedTurn } from "./support/v26-scenarios/replay.ts";
import { assertPairedRequests, createReplayTransport } from "./support/v26-scenarios/transport.ts";

type Action = ExecutedHandling["handling"];
type ScenarioEvents = Parameters<V26Runtime["runAiTurn"]>[0]["events"];
type SavedTurn = { state: V26PrivateState; events: ScenarioEvents; attempt: V26TurnRecord };

function runtimeFor(scenario: Scenario, strategy: Strategy, strategyPolicy: V26StrategyPolicy) {
  return adapter.createRuntime({ scenario, strategy, strategyPolicy, transport: createReplayTransport(strategy) });
}

async function replayWithRestores(scenario: Scenario, strategyPolicy: V26StrategyPolicy, assertPair?: (pair: PairedTurn) => void) {
  const saved = new Map<Strategy, SavedTurn>();
  const turns = await replayScenario(scenario, {
    ...adapter,
    async afterPublication(runtime, raw, events) {
      const settled = await adapter.afterPublication!(runtime, raw, events) as V26PrivateState;
      const state = JSON.parse(JSON.stringify(settled)) as V26PrivateState;
      const attempt = runtime.getAttempts().at(-1) as V26TurnRecord;
      const restore = runtimeFor(scenario, state.strategy, strategyPolicy);
      assert.deepEqual(restore.snapshotGraph(state, events), runtime.snapshotGraph(settled, events));
      const committed = state.judgments.at(-1);
      assert.equal(committed?.status, "committed");
      assert.deepEqual(committed?.jevTurn, { version: attempt.version, attemptNumber: attempt.attemptNumber,
        plan: attempt.plan, intervention: attempt.intervention, executed: attempt.executed });
      saved.set(state.strategy, { state, events, attempt });
      return state;
    },
  }, { strategyPolicy, assertPair });
  assert.equal(turns.length, 1);
  return { pair: turns[0], saved };
}

function published(turn: ReplayedTurn) {
  assert.ok(turn.status === "published");
  return turn;
}

function planBody(turn: ReplayedTurn) {
  const calls = turn.requests.filter(request => request.phase === "plan");
  assert.equal(calls.length, 1);
  return JSON.parse(calls[0].body) as { state: string; questions: Record<string, { choices: string[] }> };
}

const prePublication = (turn: ReplayedTurn) => turn.requests.slice(0, turn.beforePublicationRequests);

function assertCommonModelRequests(pair: PairedTurn) {
  const beforeGeneration = (turn: ReplayedTurn) => prePublication(turn).filter(call => call.phase !== "generation");
  assertPairedRequests(beforeGeneration(pair["bypass-enabled"]), beforeGeneration(pair["repair-first"]), false);
}

function assertGenerationMaterial(turn: ReplayedTurn, expected: readonly ExecutedHandling[]) {
  const calls = prePublication(turn).filter(request => request.phase === "generation");
  assert.equal(calls.length, 1);
  const { messages } = JSON.parse(calls[0].body) as { messages: { role: string; content: string }[] };
  const user = messages.find(message => message.role === "user");
  assert.ok(user);
  const { 論点の扱い: material } = JSON.parse(user.content);
  assert.deepEqual(material.map((row: { 図形: string[]; 論点: string; 行き先: { 図形: string } | null }) => ({
    figures: row.図形, point: row.論点, destination: row.行き先?.図形 ?? null,
  })), expected.map(item => ({ figures: item.figures, point: item.point, destination: item.destination?.figureId ?? null })));
}

function assertIssueLead(fixture: IssueLeadCase, pair: PairedTurn) {
  const bypass = published(pair["bypass-enabled"]);
  const repair = published(pair["repair-first"]);
  assertCommonModelRequests(pair);
  assert.deepEqual(repair.record.troubles, bypass.record.troubles);
  assert.deepEqual(repair.record.plan, bypass.record.plan);
  assert.equal(bypass.record.troubles.length, fixture.issues.length);
  assert.equal(bypass.record.plan?.humanLead, fixture.scenario.turns[0].plan?.humanLead ?? "none");

  const expectedBySource = new Map(fixture.issues.map(row => {
    const candidate = bypass.record.troubles.find(item => item.evidence.some(evidence => evidence.quote === row.decision.quote));
    assert.ok(candidate, row.decision.quote);
    assert.equal(candidate.kind, row.decision.kind);
    assert.deepEqual(candidate.figures, row.decision.figures);
    const plan = bypass.record.plan?.troubles.find(item => item.source === candidate.id);
    assert.equal(plan?.handling, row.decision.handling);
    assert.equal(plan.ifRefused, row.decision.ifRefused);
    return [candidate.id, { candidate, row }] as const;
  }));
  const expectedActions = (strategy: Strategy) => bypass.record.troubles.map(candidate => {
    const row = expectedBySource.get(candidate.id)!.row;
    return { source: candidate.id, handling: strategy === "repair-first" ? row.repair : row.decision.handling };
  });
  const expectedRepairs = expectedActions("repair-first");
  assert.deepEqual(repair.record.executed.map(({ source, handling }) => ({ source, handling })), expectedRepairs,
    "repair-first changes the AI-led point and respects the human-led point");
  assert.deepEqual(bypass.record.executed.map(({ source, handling }) => ({ source, handling })), expectedActions("bypass-enabled"));

  const kept = bypass.record.troubles.filter(candidate => expectedBySource.get(candidate.id)!.row.humanLed).map(candidate => candidate.id);
  const replacements = bypass.record.troubles.flatMap(({ id }) => {
    const { decision, repair } = expectedBySource.get(id)!.row;
    return repair === decision.handling ? [] : [{ source: id, from: decision.handling, to: repair }];
  });
  const memoryState: Readonly<Record<Action, string>> = {
    hold: "held", carry: "carried", repair_now: "open", consult: "open", revisit: "open", practical: "practically_adopted",
  };
  for (const strategy of STRATEGIES) {
    const turn = published(pair[strategy]);
    const restricted = strategy === "repair-first";
    assert.deepEqual(turn.record.intervention.humanLedKept, kept);
    assert.deepEqual(turn.record.intervention.replaced, restricted ? replacements : []);
    assert.equal(turn.record.intervention.destinationDropped, restricted && fixture.repairDropsDestination);
    assert.equal(turn.record.plan?.destination?.figureId ?? null, fixture.destinationFigure);
    assert.equal(turn.memory.common.issues.length, fixture.issues.length);
    for (const executed of turn.record.executed) {
      const { candidate, row } = expectedBySource.get(executed.source)!;
      assert.deepEqual(executed.figures, row.decision.figures);
      assert.equal(executed.point, candidate.point);
      assert.deepEqual(executed.evidence, candidate.evidence);
      assert.equal(executed.humanLed, row.humanLed);
      assert.equal(executed.destination?.figureId ?? null, executed.handling === "carry" ? fixture.destinationFigure : null);
      const issue = turn.memory.common.issues.find(entry => entry.id === candidate.id);
      assert.equal(issue?.state, memoryState[executed.handling]);
      assert.deepEqual(issue.figures, candidate.figures);
      assert.deepEqual(issue.evidence, candidate.evidence);
      assert.equal(issue.tried.at(-1)?.what, row.humanLed ? `human_led_${executed.handling}` : executed.handling);
    }
    assertGenerationMaterial(turn, turn.record.executed);
  }

  const changed = new Set(bypass.record.executed.flatMap(({ source }, index) => replacements.some(entry => entry.source === source) ? [index] : []));
  assertPairedRequests(prePublication(bypass), prePublication(repair), changed.size > 0, changed);
  if (!changed.size) assertPairedRequests(bypass.requests.slice(bypass.beforePublicationRequests), repair.requests.slice(repair.beforePublicationRequests), false);
  for (const turn of [bypass, repair]) {
    for (const request of turn.requests) {
      assert.doesNotMatch(request.body, /repair-first|bypass-enabled|v26_hold_carry_intervention_v[12]/u);
      if (request.phase === "generation") {
        assert.doesNotMatch(request.body, /\b(?:humanRequest|humanLead|strategyPolicy|ifRefused|destinationDropped|replaced)\b/u);
      }
    }
  }
}

for (const fixture of issueLeadCases) {
  test(`v26 issue lead replay: ${fixture.scenario.id}`, async () => {
    await replayWithRestores(fixture.scenario, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, pair => assertIssueLead(fixture, pair));
  });
}

const scoped = issueLeadCases.find(item => item.scenario.id === "wide-partner-move-covers-two-of-three-points")!;

test("v26 issue lead sends one scoped question per trouble and persists the answer under the v2 version", async () => {
  const { pair, saved } = await replayWithRestores(scoped.scenario, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, assertCommonModelRequests);
  for (const strategy of STRATEGIES) {
    const turn = published(pair[strategy]);
    const questions = planBody(turn).questions;
    const keys = Object.keys(questions);
    const turns = scoped.scenario.turns[0].human.map((_, index) => index + 1);
    const choices = ["none", ...turns.flatMap(turn => [`hold_${turn}`, `move_on_${turn}`])];
    assert.equal(keys.filter(key => key.startsWith("human_request_")).length, scoped.issues.length,
      "the actual plan request must ask about a public human request for each scoped point");
    for (const [index, candidate] of turn.record.troubles.entries()) {
      const issue = scoped.issues.find(({ decision }) => candidate.evidence.some(evidence => evidence.quote === decision.quote));
      assert.ok(issue);
      assert.equal(keys[keys.indexOf(`alternative_${index}`) + 1], `human_request_${index}`);
      assert.deepEqual(questions[`human_request_${index}`].choices, choices);
      assert.deepEqual(turn.record.plan?.troubles.find(item => item.source === candidate.id)?.humanRequest, issue.decision.humanRequest);
    }
    const state = saved.get(strategy)!.state;
    assert.equal(state.strategyPolicy, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY);
    assert.equal(turn.record.version, V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION);
    assert.equal(state.judgments.at(-1)?.jevTurn.version, V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION);
  }
});

for (const id of ["human-led-close-reaches-generation", "ai-led-close-reaches-generation"]) {
  test("v2 " + id, async () => {
    const scenario = scenarios.find(item => item.id === id);
    assert.ok(scenario);
    await replayScenario(scenario, adapter, { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY });
  });
}

const legacy = scenarios.find(item => item.id === "human-led-transition-with-an-open-issue")!;

test("v26 v1 saved record restores and the legacy plan and generation request bytes are unchanged", async () => {
  const { pair, saved } = await replayWithRestores(legacy, V26_STRATEGY_POLICY);
  const expectedHashes = {
    plan: "8b6d2a11eabbf20ec3ba1fc53bab0ee8bc7e076b9a7c7d3170c293d1809d4885",
    generation: "6a26b001ef7117ece97ea5fdf9c200d2289c8432a6aeb6e41075f7a221444b8c",
  };
  for (const strategy of STRATEGIES) {
    const turn = published(pair[strategy]);
    for (const [phase, hash] of Object.entries(expectedHashes)) {
      const request = turn.requests.find(call => call.phase === phase);
      assert.ok(request);
      assert.equal(createHash("sha256").update(request.body).digest("hex"), hash, `caeb033 ${strategy} ${phase} request bytes`);
    }
    assert.ok(Object.keys(planBody(turn).questions).every(key => !key.startsWith("human_request_")));
    assert.ok(turn.record.plan?.troubles.every(item => !Object.hasOwn(item, "humanRequest")));
    const { state, events, attempt } = saved.get(strategy)!;
    assert.equal(state.strategyPolicy, V26_STRATEGY_POLICY);
    assert.equal(attempt.version, V26_RUNTIME_VERSION);
    const archive = JSON.parse(JSON.stringify({
      strategy, options: { ...v26RecordOptions(V26_PARTICIPANT_PROFILE), participantDialogueProfile: V26_PARTICIPANT_PROFILE,
        profileSha256: replayProfileSha256, jevResearch: true, referenceMemory: true },
      queueState: { privateState: state, events, requestSeq: attempt.attemptNumber },
      jevTraces: [{ ...attempt, status: "committed" }], attempts: [attempt],
      initialObservation: { memoSha256: extractionDigest(JSON.stringify(state.observationMemo)) },
      aiPublicSettlement: null, jevLedger: state.ledger, judgments: state.judgments, ownLedger: state.ledger,
    }));
    assert.deepEqual(validateV26Record(archive, strategy, replayProfileSha256), state);
    runtimeFor(legacy, strategy, V26_STRATEGY_POLICY).snapshotGraph(archive.queueState.privateState, events);
  }
});

test("v26 saved states are rejected by the other policy in either direction", async () => {
  // One scene for both policies (its expectations are asserted elsewhere), so only the policy differs between the saved states.
  const crossPolicy = issueLeadCases[0].scenario;
  const { saved: v1 } = await replayWithRestores(crossPolicy, V26_STRATEGY_POLICY);
  const { saved: v2 } = await replayWithRestores(crossPolicy, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, assertCommonModelRequests);
  const rejected = (runtime: V26Runtime, saved: SavedTurn) => {
    try { runtime.snapshotGraph(saved.state, saved.events); } catch (error) {
      assert.ok(error instanceof Error && "code" in error && error.code === "invalid_state");
      return true;
    }
    return false;
  };
  for (const strategy of STRATEGIES) {
    assert.deepEqual({
      v2RejectsV1: rejected(runtimeFor(crossPolicy, strategy, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY), v1.get(strategy)!),
      v1RejectsV2: rejected(runtimeFor(crossPolicy, strategy, V26_STRATEGY_POLICY), v2.get(strategy)!),
    }, { v2RejectsV1: true, v1RejectsV2: true });
  }
});
