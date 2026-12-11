import assert from "node:assert/strict";
import { createJevLocalTestClassifier } from "../../../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import { createLunaObserver } from "../../../dialogue-model/runtime/observation/observe.ts";
import type { ObservationMemo, ObservationObserver } from "../../../dialogue-model/runtime/observation/contract.ts";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V27_RUNTIME_VERSION, V28_RUNTIME_VERSION, V29_RUNTIME_VERSION, V30_RUNTIME_VERSION } from "../../../dialogue-model/runtime/v26/contract.ts";
import type { V26Runtime, V26RuntimeVersion, V26TurnRecord } from "../../../dialogue-model/runtime/v26/contract.ts";
import type { V26AiPublicResearch } from "../../../dialogue-model/runtime/v26/deferred.ts";
import { consumeV26DeferredQaAnswer } from "../../../dialogue-model/runtime/v26/state.ts";
import type { V26PrivateState } from "../../../dialogue-model/runtime/v26/state.ts";
import { createV26TurnRuntime } from "../../../dialogue-model/runtime/v26/turn.ts";
import { anchors, observationMemo, ownImage } from "./fixtures.ts";
import { adapter as issueIndependenceAdapter, replayProfileSha256 } from "./integrated.ts";
import { localChoice, scriptedChat, scriptedJev, scriptedPlan, scriptedPrestage } from "./provisional.ts";
import type { ReplayAdapter } from "./replay.ts";
import type { ReplayTransport } from "./transport.ts";

type IntegratedRuntime = ReturnType<typeof createV26TurnRuntime>;
const timeoutMs = 10_000;

/** v27 Terra answers in plain text. The scripted proposal goes on the private line; a permitted turn without one says "なし". */
function roleHistoryChat(transport: ReplayTransport, chat: Chat) {
  const shared = chat(transport);
  const plain = transport.chat((phase, body, script) => {
    assert.ok(script.generated, "a generation send needs a scripted answer");
    const { text, proposedName } = script.generated;
    const said = typeof text === "string" ? text : text[transport.strategy];
    const { messages } = JSON.parse(body) as { messages: { role: string; content: string }[] };
    const permitted = messages.some(message => message.role === "system" && message.content.includes("名前を提案してよい図形："));
    const line = proposedName ? `\n##提案 ${proposedName.figure} ${proposedName.name}` : permitted ? "\n##提案 なし" : "";
    return said + line;
  });
  return {
    complete(messages: object[], options: { phase: string; timeoutMs?: number; signal?: AbortSignal }) {
      return options.phase.startsWith("generation") ? plain.complete(messages, options) : shared.complete(messages, options);
    },
  };
}

function publicationTrace(runtime: V26Runtime, state: V26PrivateState, runtimeVersion: V26RuntimeVersion): V26TurnRecord {
  const record = (runtime as IntegratedRuntime).getAttempts().at(-1);
  const committed = state.judgments.at(-1);
  assert.ok(record && committed);
  assert.equal(record.version, runtimeVersion);
  assert.equal(committed.jevTurn.version, runtimeVersion);
  assert.equal(record.status, "staged");
  assert.equal(record.turnIndex, committed.turnIndex);
  assert.equal(record.attemptNumber, committed.jevTurn.attemptNumber);
  return record;
}

type Chat = (transport: ReplayTransport) => ReturnType<typeof scriptedChat>;
/** A test that needs a rotation memory pins another memo, scripts Terra's other phases and may supply the production observer. */
type AdapterOptions = Readonly<{ memo?: ObservationMemo; chat?: Chat; observer?: (transport: ReplayTransport) => ObservationObserver }>;

/** The same scripted dependencies as the 2.0 adapter, with the v27 (or v28 / v29) runtime and its per-question Q classification. Every
 * claim comes from the production path: no AI claim is added by the adapter (v28 records the AI's name proposal itself). */
export const roleHistoryAdapterFor = (runtimeVersion: typeof V27_RUNTIME_VERSION | typeof V28_RUNTIME_VERSION | typeof V29_RUNTIME_VERSION |
  typeof V30_RUNTIME_VERSION,
  { memo = observationMemo, chat = scriptedChat, observer: observerFor }: AdapterOptions = {}): ReplayAdapter => ({
  createRuntime({ strategy, transport }) {
    const client = roleHistoryChat(transport, chat);
    const observer = observerFor?.(transport) ?? createLunaObserver(chat(transport), { timeoutMs, now: () => new Date(memo.observedAt) });
    const classifier = createJevLocalTestClassifier({ enabled: true,
      ...scriptedJev(transport, "local_classification", (payload, key) => localChoice(payload, key, transport.currentScript().claims)),
    });
    assert.ok(classifier);
    const aiFunction = scriptedJev(transport, "ai_classification", (payload, key) => {
      const script = transport.currentScript();
      assert.notEqual(key, "ai_answered_question", "v27 asks one independent question per open partner question");
      const perQuestion = /^ai_answered_question_(\d+)$/u.exec(key);
      if (!perQuestion) return localChoice(payload, key, script.aiClaims ?? []);
      const { openHumanQuestions } = JSON.parse(payload.state) as { openHumanQuestions: Array<{ quote: string }> };
      return script.aiAnswersQuestion && openHumanQuestions[Number(perQuestion[1])]?.quote === script.aiAnswersQuestion ? "answered" : "none";
    });
    const aiSupport = scriptedJev(transport, "ai_support", () => "expressed");
    const plan = scriptedPlan(transport);
    const prestage = scriptedPrestage(transport);
    const runtime = createV26TurnRuntime({
      own: { ownImage, ownAnchors: anchors }, strategy, profileSha256: replayProfileSha256, client, classifier,
      strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, runtimeVersion,
      observer: { ...observer, async observeAll() { return structuredClone(memo); } },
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
    return {
      ...runtime,
      runAiTurn(input: Parameters<V26Runtime["runAiTurn"]>[0]) {
        return runtime.runAiTurn({ ...input, privateState: consumeV26DeferredQaAnswer(input.privateState as V26PrivateState, input.events) });
      },
    };
  },
  stateForStrategy: issueIndependenceAdapter.stateForStrategy,
  async afterPublication(runtime, raw, events) {
    const state = structuredClone(raw) as V26PrivateState;
    const job = state.deferredAiExtraction;
    assert.ok(job && job.state === "queued" && job.eventId === events.at(-1)?.id);
    const research = publicationTrace(runtime, state, runtimeVersion).aiPublic as V26AiPublicResearch | undefined;
    assert.ok(research, "a committed v27 turn has research input for deferred extraction");
    job.state = "running";
    const pending = await (runtime as IntegratedRuntime).completeDeferredAiExtraction(state, events, research);
    assert.notEqual(pending.status, "failed", `fixture's deferred extraction failed: ${pending.reasons.join(", ")}`);
    state.aiPublic.pending = pending;
    if (research.qaAnswer) state.pendingQaAnswer = research.qaAnswer;
    delete state.deferredAiExtraction;
    return state;
  },
  readPublishedTurn(runtime, raw, requests) {
    const state = raw as V26PrivateState;
    const plan = requests.find(request => request.phase === "plan");
    assert.ok(plan);
    const { state: material } = JSON.parse(plan.body) as { state: string };
    const { eliminationIdentified } = JSON.parse(material) as { eliminationIdentified: string | null };
    return { record: publicationTrace(runtime, state, runtimeVersion), memory: state.memory, ledger: state.ledger, eliminationIdentified };
  },
});

export const roleHistoryAdapter = roleHistoryAdapterFor(V27_RUNTIME_VERSION);
/** v28 (unified judgment) on the same scripted dependencies. */
export const unifiedJudgmentAdapter = roleHistoryAdapterFor(V28_RUNTIME_VERSION);
/** v28 or v29 (perceptual parts) with a rotation-memory memo, its Terra script and the production observer. The observer is required:
 * a plain createLunaObserver keeps observe.ts's bytes and silently sends the earlier re-observation request even on a v29 turn. */
export const rotationMemoAdapter = (runtimeVersion: typeof V28_RUNTIME_VERSION | typeof V29_RUNTIME_VERSION | typeof V30_RUNTIME_VERSION,
  options: AdapterOptions & { observer: NonNullable<AdapterOptions["observer"]> }) => roleHistoryAdapterFor(runtimeVersion, options);
