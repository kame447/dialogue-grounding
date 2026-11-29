import assert from "node:assert/strict";
import { createJevLocalTestClassifier } from "../../../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import { createLunaObserver } from "../../../dialogue-model/runtime/observation/observe.ts";
import { V26_RUNTIME_VERSION } from "../../../dialogue-model/runtime/v26/contract.ts";
import type { V26Runtime, V26TurnRecord } from "../../../dialogue-model/runtime/v26/contract.ts";
import type { V26PrivateState } from "../../../dialogue-model/runtime/v26/state.ts";
import { createV26TurnRuntime } from "../../../dialogue-model/runtime/v26/turn.ts";
import { anchors, observationMemo, ownImage } from "./fixtures.ts";
import { localChoice, scriptedChat, scriptedJev, scriptedPlan, scriptedPrestage } from "./provisional.ts";
import type { ReplayAdapter } from "./replay.ts";

type IntegratedRuntime = ReturnType<typeof createV26TurnRuntime>;
const timeoutMs = 10_000;

function publicationTrace(runtime: V26Runtime, state: V26PrivateState): V26TurnRecord {
  const record = (runtime as IntegratedRuntime).getAttempts().at(-1);
  const committed = state.judgments.at(-1);
  assert.ok(record && committed);
  assert.equal(record.version, V26_RUNTIME_VERSION);
  assert.equal(record.status, "staged");
  assert.equal(record.turnIndex, committed.turnIndex);
  assert.equal(record.lastEventId, committed.lastEventId);
  assert.equal(record.attemptNumber, committed.jevTurn.attemptNumber);
  return record;
}

export const adapter: ReplayAdapter = {
  createRuntime({ strategy, transport }) {
    const client = scriptedChat(transport);
    const observer = createLunaObserver(client, { timeoutMs, now: () => new Date(observationMemo.observedAt) });
    const classifier = createJevLocalTestClassifier({ enabled: true,
      ...scriptedJev(transport, "local_classification", (payload, key) => localChoice(payload, key, transport.currentScript().claims)),
    });
    assert.ok(classifier);
    const aiFunction = scriptedJev(transport, "ai_classification", (payload, key) => localChoice(payload, key, transport.currentScript().aiClaims ?? []));
    const aiSupport = scriptedJev(transport, "ai_support", () => "expressed");
    const plan = scriptedPlan(transport);
    const prestage = scriptedPrestage(transport);

    return createV26TurnRuntime({
      own: { ownImage, ownAnchors: anchors }, strategy, profileSha256: "a".repeat(64), client, classifier,
      observer: { ...observer, async observeAll() { return structuredClone(observationMemo); } },
      planTransport: { choose(input, options) {
        const destination = Object.hasOwn(input.questions, "human_referent") ? prestage : plan;
        return destination.choose(input, options);
      } },
      aiPublicTransport: { ...aiFunction, fetchImpl(url, init) {
        assert.ok(typeof init.body === "string");
        const { questions } = JSON.parse(init.body) as { questions: Record<string, unknown> };
        const stage = Object.keys(questions).every(key => key.endsWith("_support")) ? aiSupport : aiFunction;
        return stage.fetchImpl(url, init);
      } },
      timeouts: { localMs: timeoutMs, observationMs: timeoutMs, decisionMs: timeoutMs, generationMs: timeoutMs },
      finalInstructions: "合意済みの名前を提出してください。",
    });
  },
  stateForStrategy(raw, strategy) {
    // The runtime binds its persisted state and committed trace envelope to the
    // assigned strategy. Keep the evidence and decisions from the same fork.
    const state = structuredClone(raw) as V26PrivateState;
    state.strategy = strategy;
    for (const turn of state.judgments) {
      // Intervening fixtures branch on their last turn. Earlier human-led
      // moves are shared material in both conditions.
      assert.ok(turn.jevTurn.executed.every(item =>
        item.humanLed || item.handling !== "hold" && item.handling !== "carry"), "the saved prefix has no AI-led bypass");
      turn.jevTurn = { ...turn.jevTurn, intervention: { ...turn.jevTurn.intervention, strategy } };
    }
    return state;
  },
  async afterPublication(runtime, raw, events) {
    const state = structuredClone(raw) as V26PrivateState;
    const job = state.deferredAiExtraction;
    assert.ok(job && job.state === "queued" && job.eventId === events.at(-1)?.id);
    const trace = publicationTrace(runtime, state);
    assert.ok(trace.aiPublic, "a committed v26 turn has research input for deferred extraction");
    job.state = "running";
    const pending = await (runtime as IntegratedRuntime).completeDeferredAiExtraction(state, events, trace.aiPublic);
    assert.notEqual(pending.status, "failed", `fixture's deferred extraction failed: ${pending.reasons.join(", ")}`);
    state.aiPublic.pending = pending;
    delete state.deferredAiExtraction;
    return state;
  },
  readPublishedTurn(runtime, raw, requests) {
    const state = raw as V26PrivateState;
    const plan = requests.find(request => request.phase === "plan");
    assert.ok(plan);
    const { state: material } = JSON.parse(plan.body) as { state: string };
    const { eliminationIdentified } = JSON.parse(material) as { eliminationIdentified: string | null };
    return { record: publicationTrace(runtime, state), memory: state.memory, eliminationIdentified };
  },
};
