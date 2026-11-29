import assert from "node:assert/strict";
import { test } from "node:test";
import { scenarios } from "./support/v26-scenarios/fixtures.ts";
import { fileExists, loadProvisionalAdapter } from "./support/v26-scenarios/provisional.ts";
import { collectReplayTimings, replayScenario } from "./support/v26-scenarios/replay.ts";
import type { PairedTurn, ReplayAdapter } from "./support/v26-scenarios/replay.ts";
import { assertPairedRequests, createReplayTransport } from "./support/v26-scenarios/transport.ts";
import type { CapturedRequest } from "./support/v26-scenarios/transport.ts";

const generationRequest = (handling: string, { metadata = "same", task = "same", figures = ["own-a"], destination = null as string | null } = {}): CapturedRequest => ({
  provider: "terra", phase: "generation", elapsedMs: 1,
  body: JSON.stringify({ purpose: "dialogue_turn", messages: [
    { role: "system", content: task },
    { role: "system", content: `【論点の扱い】資料の 1 番目の論点への指示です。\n${handling}` },
    { role: "user", content: JSON.stringify({ 直近の公開発話: ["形の目印"], 論点の扱い: [{ 図形: figures, 行き先: destination }], metadata }) },
  ] }),
});
const planRequest: CapturedRequest = { provider: "jev", phase: "plan", body: '{"questions":[]}', elapsedMs: 1 };

test("v26 parity compares transported bytes, permitting only a visible change in Terra handlings", () => {
  const hold = generationRequest('持ち越す\n「三角」', { destination: "別の図形" });
  const repair = generationRequest('説明し直す\n「三角」');
  assertPairedRequests([planRequest, hold], [planRequest, repair], true);
  assertPairedRequests([planRequest, hold], [planRequest, hold], false);
  assert.throws(() => assertPairedRequests([planRequest, hold], [planRequest, hold], true), /expected intervention/);
  assert.throws(() => assertPairedRequests([hold], [repair], false), /byte-identical/);
  assert.throws(() => assertPairedRequests([planRequest, hold], [{ ...planRequest, body: '{ "questions": [] }' }, repair], true), /jev\/plan/);
  assert.throws(() => assertPairedRequests([planRequest, hold], [planRequest, repair, repair], true), /generation request count/);
  assert.throws(() => assertPairedRequests([hold], [generationRequest("直す", { metadata: "different" })], true), /outside handling/);
  assert.throws(() => assertPairedRequests([hold], [generationRequest("直す", { task: "different" })], true), /outside handling/);
  assert.throws(() => assertPairedRequests([hold], [generationRequest("直す", { figures: ["own-a", "own-b"] })], true), /outside handling/);
  assert.throws(() => assertPairedRequests([hold], [{ ...repair, body: ` ${repair.body}` }], true), /outside handling/);
});

test("v26 replay collects provider counts and stage durations even for failed sends", async () => {
  const tape = createReplayTransport("bypass-enabled");
  await tape.send("terra", "uptake", '{"messages":[]}', () => "ok");
  await assert.rejects(tape.send("jev", "plan", planRequest.body, () => { throw new Error("planned failure"); }));
  const left = { strategy: "bypass-enabled", status: "decision_failed", requests: tape.requests, beforePublicationRequests: tape.requests.length, elapsedMs: 4, deferredMs: null } as const;
  const pair: PairedTurn = { "bypass-enabled": left, "repair-first": { ...left, strategy: "repair-first", requests: [] } };
  const [bypass, repair] = collectReplayTimings([pair]);
  assert.deepEqual(bypass.requestCounts, { terra: 1, jev: 1 });
  assert.deepEqual(repair.requestCounts, { terra: 0, jev: 0 });
  assert.equal(bypass.requestsByPhase.plan.count, 1);
  assert.ok(Number.isFinite(bypass.requestsByPhase.plan.elapsedMs) && bypass.requestsByPhase.plan.elapsedMs >= 0);
});

async function loadAdapter(): Promise<{ adapter: ReplayAdapter; mode: "integrated" | "provisional" } | { skip: string }> {
  const turn = new URL("../dialogue-model/runtime/v26/turn.ts", import.meta.url);
  if (await fileExists(turn)) {
    const url = new URL("./support/v26-scenarios/integrated.ts", import.meta.url);
    assert.ok(await fileExists(url), "v26/turn.ts is available: supply its ReplayAdapter in support/v26-scenarios/integrated.ts");
    const { adapter } = await import(url.href) as { adapter: ReplayAdapter };
    return { adapter, mode: "integrated" };
  }
  const result = await loadProvisionalAdapter();
  return "adapter" in result ? { ...result, mode: "provisional" } : result;
}

const runtime = await loadAdapter();
for (const scenario of scenarios) {
  const skip = "skip" in runtime ? runtime.skip : scenario.integratedOnly && runtime.mode !== "integrated" ? "requires createV26TurnRuntime" : false;
  test(`v26 replay: ${scenario.id}`, { skip }, async () => {
    assert.ok("adapter" in runtime);
    const turns = await replayScenario(scenario, runtime.adapter);
    assert.equal(turns.length, scenario.turns.length);
    for (const timing of collectReplayTimings(turns)) {
      assert.ok(Number.isFinite(timing.elapsedMs) && timing.elapsedMs >= 0);
      assert.equal(timing.requestsByPhase.plan.count, 1);
      const outcome = turns[timing.turn - 1][timing.strategy];
      for (const request of outcome.requests) {
        assert.doesNotMatch(request.body, /repair-first|bypass-enabled/u, "a strategy label never reaches a model");
        if (request.phase !== "generation") continue;
        const { messages } = JSON.parse(request.body) as { messages: { role: string; content: string }[] };
        for (const message of messages) {
          if (message.role !== "system") continue;
          assert.doesNotMatch(message.content, /置き換え[=:：]|\b(?:ifRefused|replaced|destinationDropped)\b/u,
            "an intervention marker never reaches Terra, including inside a handling instruction");
        }
      }
      if (outcome.status === "published") assert.ok(timing.requestsByPhase.generation.count >= 1);
    }
  });
}
