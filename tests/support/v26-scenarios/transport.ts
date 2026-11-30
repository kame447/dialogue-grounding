import assert from "node:assert/strict";
import { createChatClient } from "../../../dialogue-model/runtime/client.mjs";
import type { Strategy } from "../../../dialogue-model/runtime/v26/contract.ts";
import type { ScriptedTurn } from "./fixtures.ts";

export type Provider = "terra" | "jev";
export type CapturedRequest = Readonly<{ provider: Provider; phase: string; body: string; elapsedMs: number }>;

export function createReplayTransport(strategy: Strategy) {
  const requests: CapturedRequest[] = [];
  const fixtureErrors: Error[] = [];
  let script: ScriptedTurn | undefined;
  function currentScript() {
    assert.ok(script, "a model send requires an active scripted turn");
    return script;
  }
  async function send<T>(provider: Provider, phase: string, body: string, reply: () => T | Promise<T>): Promise<T> {
    const start = performance.now();
    const request = { provider, phase, body, elapsedMs: 0 };
    requests.push(request);
    try {
      return await reply();
    } catch (error) {
      if (error instanceof assert.AssertionError) fixtureErrors.push(error);
      throw error;
    } finally {
      request.elapsedMs = performance.now() - start;
    }
  }
  return {
    strategy, requests: requests as readonly CapturedRequest[], currentScript, send,
    fixtureErrors: fixtureErrors as readonly Error[],
    beginTurn(turn: ScriptedTurn) { script = turn; requests.length = 0; fixtureErrors.length = 0; },
    // Exercise the existing chat client's serialized body. A per-call fake fetch
    // avoids reusing one mutable "next reply" across parallel Terra calls.
    chat(reply: (phase: string, body: string, script: ScriptedTurn) => string | Promise<string>) {
      return { complete(messages: object[], options: { phase: string; timeoutMs?: number; signal?: AbortSignal }) {
        const { phase } = options;
        const client = createChatClient({ provider: "cloudflare", purpose: "dialogue_turn", apiKey: "offline-fixture",
          baseUrl: "http://offline.invalid/v1", timeoutMs: 10000 }, async (_url: unknown, init?: RequestInit) => {
          assert.ok(typeof init?.body === "string");
          const body = init.body;
          return send("terra", phase, body, async () => {
            const text = await reply(phase, body, currentScript());
            return Response.json({ model: "synthetic-terra", choices: [{ message: { content: text } }] });
          });
        });
        return client.complete(messages, options);
      } };
    },
  };
}

export type ReplayTransport = ReturnType<typeof createReplayTransport>;

function generationBodyWithoutHandlings(body: string, mutableHandlingIndices?: ReadonlySet<number>): string {
  // S3 renders handling as numbered instruction messages and their data in
  // the user message. Only the instruction text and carry destination may
  // change. Replace exact string spans and preserve the rest of the wire bytes.
  const { messages } = JSON.parse(body) as { messages: { role: string; content: string }[] };
  const user = [...messages].reverse().find(message => message.role === "user");
  assert.ok(user && typeof user.content === "string", "Terra generation has a text user message");
  const material = JSON.parse(user.content) as { 論点の扱い: Array<Record<string, unknown>> };
  const handlings = material.論点の扱い;
  assert.ok(Array.isArray(handlings), "generation carries the structured 論点の扱い field");
  const field = `"論点の扱い":${JSON.stringify(handlings)}`;
  const at = user.content.indexOf(field);
  assert.ok(at >= 0 && at === user.content.lastIndexOf(field), "locate one exact serialized 論点の扱い field");
  const canChange = (index: number) => mutableHandlingIndices === undefined || mutableHandlingIndices.has(index);
  const normalized = `"論点の扱い":${JSON.stringify(handlings.map((handling, index) => canChange(index) ? { ...handling, 行き先: null } : handling))}`;
  let masked = replaceWireString(body, user.content, user.content.replace(field, normalized));
  let count = 0;
  for (const message of messages) {
    if (message.role !== "system") continue;
    const match = /^【論点の扱い】資料の ([1-9][0-9]*) 番目の論点への指示です。\n/u.exec(message.content);
    if (match) {
      count++;
      if (canChange(Number(match[1]) - 1)) masked = replaceWireString(masked, message.content, match[0]);
    }
  }
  assert.equal(count, handlings.length, "each handling has exactly one instruction");
  return masked;
}

function replaceWireString(body: string, original: string, replacement: string): string {
  const raw = JSON.stringify(original);
  const at = body.indexOf(raw);
  assert.ok(at >= 0 && at === body.lastIndexOf(raw), "locate one exact message content in the wire body");
  return body.slice(0, at) + JSON.stringify(replacement) + body.slice(at + raw.length);
}

export function assertPairedRequests(bypass: readonly CapturedRequest[], repair: readonly CapturedRequest[], expectIntervention: boolean,
  mutableHandlingIndices?: ReadonlySet<number>) {
  const group = (requests: readonly CapturedRequest[]) => {
    const phases = new Map<string, CapturedRequest[]>();
    for (const request of requests) {
      const key = `${request.provider}/${request.phase}`;
      const list = phases.get(key) ?? [];
      list.push(request);
      phases.set(key, list);
    }
    return phases;
  };
  const left = group(bypass);
  const right = group(repair);
  // Parallel stages can be sent in either order. Calls within a stage retain
  // their order so retries and duplicate requests still take part in parity.
  assert.deepEqual([...left.keys()].sort(), [...right.keys()].sort(), "both conditions send the same stages");
  let observedIntervention = false;
  for (const [stage, calls] of left) {
    const other = right.get(stage)!;
    assert.equal(calls.length, other.length, `${stage} request count`);
    for (const [i, call] of calls.entries()) {
      const a = call.body;
      const b = other[i].body;
      if (a === b) continue;
      assert.ok(expectIntervention && call.provider === "terra" && call.phase === "generation", `${stage} request ${i + 1} must be byte-identical`);
      const maskedA = generationBodyWithoutHandlings(a, mutableHandlingIndices);
      const maskedB = generationBodyWithoutHandlings(b, mutableHandlingIndices);
      assert.ok(Buffer.from(maskedA).equals(Buffer.from(maskedB)), `${stage} request ${i + 1} differs outside handling instructions and destination`);
      observedIntervention = true;
    }
  }
  assert.equal(observedIntervention, expectIntervention, "the expected intervention must be visible in the captured Terra request");
}
