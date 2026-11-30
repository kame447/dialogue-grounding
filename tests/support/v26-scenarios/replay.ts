import assert from "node:assert/strict";
import type { OwnLedger } from "../../../dialogue-model/runtime/judgment/schema.mjs";
import { createHumanMessageSequencer } from "../../../dialogue-model/runtime/web/human-message-queue.mjs";
import type { Strategy, V26Memory, V26Runtime, V26StrategyPolicy, V26TurnRecord } from "../../../dialogue-model/runtime/v26/contract.ts";
import type { Scenario } from "./fixtures.ts";
import { assertPairedRequests, createReplayTransport } from "./transport.ts";
import type { CapturedRequest, ReplayTransport } from "./transport.ts";

export const STRATEGIES = ["bypass-enabled", "repair-first"] as const satisfies readonly Strategy[];
type Queue = ReturnType<typeof createHumanMessageSequencer>;
type DurableSnapshot = ReturnType<Queue["getDurableState"]>;
type ReplayEvent = Parameters<V26Runtime["runAiTurn"]>[0]["events"][number];
// The existing JavaScript factory infers the default null for these two inputs.
const createQueue = createHumanMessageSequencer as (options: {
  now: () => number; initialPrivateState?: unknown; initialState?: DurableSnapshot;
}) => Queue;

export type RecordedTurn = Readonly<{
  record: V26TurnRecord;
  memory: V26Memory;
  ledger?: OwnLedger;
  eliminationIdentified?: string | null;
}>;

// Keep the runtime's published interface here. An integrated adapter only supplies
// its dependencies, state/trace projection, and the existing deferred publication hook.
export type ReplayAdapter = Readonly<{
  createRuntime(input: { strategy: Strategy; scenario: Scenario; transport: ReplayTransport; strategyPolicy?: V26StrategyPolicy }): V26Runtime;
  stateForStrategy?(state: unknown, strategy: Strategy): unknown;
  readPublishedTurn(runtime: V26Runtime, state: unknown, requests: readonly CapturedRequest[]): RecordedTurn;
  afterPublication?(runtime: V26Runtime, state: unknown, events: readonly ReplayEvent[]): Promise<unknown>;
}>;

type Publication = { text: string; turn: number };
type TurnBase = {
  strategy: Strategy;
  requests: readonly CapturedRequest[];
  beforePublicationRequests: number;
  elapsedMs: number;
  deferredMs: number | null;
};
export type ReplayedTurn = TurnBase & (
  | ({ status: "published"; publication: Publication } & RecordedTurn)
  | { status: "decision_failed" }
);
export type PairedTurn = Readonly<Record<Strategy, ReplayedTurn>>;
type ReplayOptions = Readonly<{ strategyPolicy?: V26StrategyPolicy; assertPair?: (pair: PairedTurn) => void }>;

type ReplaySide = { runtime: V26Runtime; transport: ReplayTransport; strategy: Strategy };
const now = () => Date.parse("2000-01-01T00:00:00.000Z");

async function initialize(side: ReplaySide): Promise<DurableSnapshot> {
  const initialPrivateState = await side.runtime.initializePrivateState();
  assert.deepEqual(side.transport.requests, [], "initialization reads the pinned observation without transport requests");
  return createQueue({ now, initialPrivateState }).getDurableState();
}

async function runTurn(adapter: ReplayAdapter, side: ReplaySide, before: DurableSnapshot,
  script: Scenario["turns"][number]): Promise<{ after: DurableSnapshot; outcome: ReplayedTurn }> {
  const queue = createQueue({ now, initialState: structuredClone(before) });
  for (const text of script.human) queue.acceptHuman({ text });
  const request = queue.beginRequest();
  assert.ok(request, "a script has at least one human utterance per turn");
  side.transport.beginTurn(script);
  const start = performance.now();
  const base = (elapsedMs: number, deferredMs: number | null, beforePublicationRequests: number) =>
    ({ strategy: side.strategy, requests: [...side.transport.requests], beforePublicationRequests, elapsedMs, deferredMs });
  let result: Awaited<ReturnType<V26Runtime["runAiTurn"]>>;
  try {
    result = await side.runtime.runAiTurn(request);
  } catch (error) {
    if (side.transport.fixtureErrors.length) throw side.transport.fixtureErrors[0];
    if (!script.plan?.failed) throw error;
    assert.ok(error instanceof Error && "code" in error && error.code === "decision_failed", "the queue receives the existing decision failure");
    assert.equal(queue.failRequest(request).status, "error");
    const after = queue.getDurableState();
    assert.deepEqual(queue.getPrivateState(), before.privateState, "a failed plan does not commit private state");
    assert.deepEqual(after.events.slice(before.events.length).map((event: ReplayEvent) => event.speaker), script.human.map(() => "human"));
    assert.equal(side.transport.requests.filter(call => call.phase === "plan").length, 1, "the scripted planning failure was reached");
    assert.ok(side.transport.requests.every(call => !call.phase.startsWith("generation")), "no Terra generation after a failed plan");
    return { after, outcome: { ...base(performance.now() - start, null, side.transport.requests.length), status: "decision_failed" } };
  }
  if (side.transport.fixtureErrors.length) throw side.transport.fixtureErrors[0];
  assert.ok(!script.plan?.failed, "a failed plan must not publish an answer");
  const committed = queue.completeRequest(request, result);
  assert.ok(committed.status === "committed" && committed.event);
  const elapsedMs = performance.now() - start;
  const beforePublicationRequests = side.transport.requests.length;
  const event = committed.event;
  const published = queue.getDurableState();
  let deferredMs = null;
  if (adapter.afterPublication) {
    const deferredStart = performance.now();
    const state = await adapter.afterPublication(side.runtime, published.privateState, published.events);
    if (side.transport.fixtureErrors.length) throw side.transport.fixtureErrors[0];
    assert.ok(queue.replacePrivateState(state));
    deferredMs = performance.now() - deferredStart;
  }
  const after = queue.getDurableState();
  assert.deepEqual(after.events, published.events, "deferred extraction leaves the committed speech intact");
  const observed = adapter.readPublishedTurn(side.runtime, after.privateState, side.transport.requests);
  assert.equal(observed.record.strategy, side.strategy);
  return { after, outcome: { ...base(elapsedMs, deferredMs, beforePublicationRequests), ...observed, status: "published", publication: { text: event.text, turn: event.seq } } };
}

export async function replayScenario(scenario: Scenario, adapter: ReplayAdapter, options: ReplayOptions = {}): Promise<readonly PairedTurn[]> {
  const sides = STRATEGIES.map(strategy => {
    const transport = createReplayTransport(strategy);
    return { strategy, transport, runtime: adapter.createRuntime({ strategy, scenario, transport, strategyPolicy: options.strategyPolicy }) };
  });
  const [bypass, repair] = sides;
  const [bypassStart, repairStart] = await Promise.all(sides.map(initialize));
  const forRepair = (snapshot: DurableSnapshot): DurableSnapshot => ({ ...snapshot,
    privateState: adapter.stateForStrategy ? adapter.stateForStrategy(snapshot.privateState, repair.strategy) : snapshot.privateState });
  assert.deepEqual(forRepair(bypassStart), repairStart, "both conditions start from the same pinned material");
  let before = bypassStart;
  const paired: PairedTurn[] = [];
  for (const script of scenario.turns) {
    // Fork exactly the same saved transcript and private state. Continue from the
    // bypass-enabled branch so a previous intervention cannot taint parity inputs.
    const { after, outcome: a } = await runTurn(adapter, bypass, before, script);
    const { outcome: b } = await runTurn(adapter, repair, forRepair(before), script);
    const pair = { "bypass-enabled": a, "repair-first": b };
    if (options.assertPair) options.assertPair(pair);
    else {
      const { trouble, humanLead } = script.plan ?? {};
      const isBypass = trouble?.handling === "hold" || trouble?.handling === "carry";
      const intervene = isBypass && humanLead !== "move_on" && humanLead !== "hold";
      assertPairedRequests(a.requests.slice(0, a.beforePublicationRequests), b.requests.slice(0, b.beforePublicationRequests), intervene);
      // The newly published speech is input to deferred extraction. Compare
      // that tail too when the trial still has identical material.
      if (!intervene) assertPairedRequests(a.requests.slice(a.beforePublicationRequests), b.requests.slice(b.beforePublicationRequests), false);
    }
    for (const strategy of STRATEGIES) script.check?.(pair[strategy]);
    paired.push(pair);
    before = after;
  }
  return paired;
}

export function collectReplayTimings(turns: readonly PairedTurn[]) {
  return turns.flatMap((turn, index) => STRATEGIES.map(strategy => {
    const outcome = turn[strategy];
    const requestCounts = { terra: 0, jev: 0 };
    const requestsByPhase: Record<string, { count: number; elapsedMs: number }> = {};
    for (const request of outcome.requests) {
      requestCounts[request.provider]++;
      const phase = requestsByPhase[request.phase] ??= { count: 0, elapsedMs: 0 };
      phase.count++;
      phase.elapsedMs += request.elapsedMs;
    }
    return { turn: index + 1, strategy, status: outcome.status, elapsedMs: outcome.elapsedMs, deferredMs: outcome.deferredMs, requestCounts, requestsByPhase,
      stageMs: outcome.status === "published" ? outcome.record.timings : {} };
  }));
}
