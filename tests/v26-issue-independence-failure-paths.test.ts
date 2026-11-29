import assert from "node:assert/strict";
import test from "node:test";
import {
  V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V26_PARTICIPANT_PROFILE, V26_STRATEGY_POLICY,
} from "../dialogue-model/runtime/v26/contract.ts";
import type { Strategy, V26ParticipantProfileId, V26StrategyPolicy, V26TurnRecord } from "../dialogue-model/runtime/v26/contract.ts";
import { v26RecordOptions } from "../dialogue-model/runtime/v26/profile.ts";
import { validateV26PrivateState, validateV26Record } from "../dialogue-model/runtime/v26/state.ts";
import type { V26PrivateState } from "../dialogue-model/runtime/v26/state.ts";
import { extractionDigest } from "../dialogue-model/runtime/v2/deferred-ai-extraction.ts";
import { createHumanMessageSequencer } from "../dialogue-model/runtime/web/human-message-queue.mjs";
import { generation } from "./support/v26-scenarios/fixtures.ts";
import { adapter, replayProfileSha256 } from "./support/v26-scenarios/integrated.ts";
import { issueLeadCases } from "./support/v26-scenarios/issue-lead-cases.ts";
import { STRATEGIES } from "./support/v26-scenarios/replay.ts";
import { createReplayTransport } from "./support/v26-scenarios/transport.ts";

// The state and record checks guard save / restore integrity only. A normal failure after the plan (an empty Terra text, twice)
// or an aborted attempt must stay restorable, and the next attempt must publish, under both specs and both conditions.
const now = () => Date.parse("2000-01-01T00:00:00.000Z");
const specs: readonly (readonly [V26ParticipantProfileId, V26StrategyPolicy])[] = [
  [V26_PARTICIPANT_PROFILE, V26_STRATEGY_POLICY],
  [V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY],
];
type Queue = ReturnType<typeof createHumanMessageSequencer>;
type Durable = ReturnType<Queue["getDurableState"]>;
const createQueue = createHumanMessageSequencer as (options: { now: () => number; initialPrivateState?: unknown }) => Queue;

function archive(durable: Durable, strategy: Strategy, profile: V26ParticipantProfileId, traces: readonly V26TurnRecord[]) {
  const state = durable.privateState as V26PrivateState;
  return JSON.parse(JSON.stringify({
    strategy, options: { ...v26RecordOptions(profile), participantDialogueProfile: profile, profileSha256: replayProfileSha256,
      jevResearch: true, referenceMemory: true },
    queueState: { privateState: state, events: durable.events, requestSeq: durable.requestSeq },
    jevTraces: traces, attempts: traces,
    initialObservation: { memoSha256: extractionDigest(JSON.stringify(state.observationMemo)) },
    aiPublicSettlement: null, jevLedger: state.ledger, judgments: state.judgments, ownLedger: state.ledger,
  }));
}

for (const [profile, policy] of specs) {
  test(`${policy}: a generation failure after the plan keeps a restorable record and the retry publishes`, async () => {
    for (const strategy of STRATEGIES) {
      const { scenario } = issueLeadCases[0];
      const script = scenario.turns[0];
      const transport = createReplayTransport(strategy);
      const runtime = adapter.createRuntime({ scenario, strategy, transport, strategyPolicy: policy });
      const queue = createQueue({ now, initialPrivateState: await runtime.initializePrivateState() });
      for (const text of script.human) queue.acceptHuman({ text });

      const first = queue.beginRequest();
      assert.ok(first);
      transport.beginTurn({ ...script, generated: generation("") });
      // An empty text twice is the existing structure mismatch after the one shared rewrite (the existing unsafe_generation).
      await assert.rejects(runtime.runAiTurn(first), (error: unknown) =>
        error instanceof Error && "code" in error && error.code === "unsafe_generation");
      assert.equal(queue.failRequest(first).status, "error");
      const failed = runtime.getAttempts().at(-1) as V26TurnRecord;
      assert.equal(failed.status, "error");
      assert.equal(failed.errorCode, "unsafe_generation");
      assert.ok(failed.plan, "the plan was made before the generation failed");
      assert.equal(failed.plan.troubles.every(item => Object.hasOwn(item, "humanRequest")), policy === V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY);
      assert.equal(transport.requests.filter(call => call.phase.startsWith("generation")).length, 2,
        "one shared rewrite, then the existing failure (no new check, retry loop, or stop path)");

      const afterFailure = queue.getDurableState();
      const state = afterFailure.privateState as V26PrivateState;
      assert.deepEqual(validateV26Record(archive(afterFailure, strategy, profile, [failed]), strategy, replayProfileSha256, profile), state);
      // An aborted attempt that already holds a plan is not checked for plan fields either (it is never restored).
      const aborted = { ...structuredClone(failed), status: "aborted" as const };
      assert.deepEqual(validateV26Record(archive(afterFailure, strategy, profile, [aborted]), strategy, replayProfileSha256, profile), state);
      if (policy === V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY) {
        // Diagnostic attempts can retain only part of a plan. Restore uses the committed state.
        const { plan } = failed;
        assert.ok(plan);
        const partial = { ...plan, troubles: plan.troubles.map(({ source, handling, ifRefused }) => ({ source, handling, ifRefused })) };
        for (const status of ["error", "aborted"] as const) {
          assert.deepEqual(validateV26Record(archive(afterFailure, strategy, profile, [{ ...failed, status, plan: partial }]),
            strategy, replayProfileSha256, profile), state);
        }
      }
      const binding: Parameters<typeof validateV26PrivateState>[1] = { slots: state.graph.slots, strategy,
        profileSha256: replayProfileSha256, strategyPolicy: policy };
      assert.deepEqual(validateV26PrivateState(state, binding, afterFailure.events), state);

      const retry = queue.beginRequest();
      assert.ok(retry);
      transport.beginTurn(script);
      const result = await runtime.runAiTurn(retry);
      assert.equal(queue.completeRequest(retry, result).status, "committed");
      const published = queue.getDurableState();
      const committed = (published.privateState as V26PrivateState).judgments.at(-1);
      assert.equal(committed?.status, "committed");
      assert.ok(committed.jevTurn.attemptNumber > failed.attemptNumber);
      assert.deepEqual(validateV26PrivateState(published.privateState, binding, published.events), published.privateState);
    }
  });
}

test("v2: an ambiguous turn (no per-issue request although the turn-wide answer says hold) commits and restores normally", async () => {
  const ambiguous = issueLeadCases.find(item => item.issues.every(issue => issue.decision.humanRequest === null) &&
    item.scenario.turns[0].plan?.humanLead === "hold");
  assert.ok(ambiguous, "the issue-lead cases include the ambiguous scene");
  for (const strategy of STRATEGIES) {
    const script = ambiguous.scenario.turns[0];
    const transport = createReplayTransport(strategy);
    const runtime = adapter.createRuntime({ scenario: ambiguous.scenario, strategy, transport,
      strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY });
    const queue = createQueue({ now, initialPrivateState: await runtime.initializePrivateState() });
    for (const text of script.human) queue.acceptHuman({ text });
    const request = queue.beginRequest();
    assert.ok(request);
    transport.beginTurn(script);
    assert.equal(queue.completeRequest(request, await runtime.runAiTurn(request)).status, "committed");
    const durable = queue.getDurableState();
    const state = durable.privateState as V26PrivateState;
    const binding: Parameters<typeof validateV26PrivateState>[1] = { slots: state.graph.slots, strategy,
      profileSha256: replayProfileSha256, strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY };
    assert.deepEqual(validateV26PrivateState(state, binding, durable.events), state);
    const plan = state.judgments.at(-1)?.jevTurn.plan;
    assert.ok(plan && plan.troubles.length > 0 && plan.troubles.every(item => item.humanRequest === null));
  }
});
