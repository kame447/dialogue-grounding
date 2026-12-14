import assert from "node:assert/strict";
import test from "node:test";
import { createExtractionClient } from "../dialogue-model/runtime/jev-strategy-trial/extraction-client.ts";
import { MAC_CANDIDATE_EXTRACTION_SPEC as spec } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts";
import type {
  ExtractionInput, ExtractionPorts,
} from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts";
import { createClientExtractionSendOnce, createExtractionRunner } from "../dialogue-model/runtime/jev-strategy-trial/extraction-runner.ts";

const messages = [{ role: "user", content: "test" }] as const;
const input: ExtractionInput = {
  target: { turn: 3, speaker: "human", text: "甲" },
  prefix: [1, 2, 3].map(turn => ({ turn, speaker: "ai", text: "乙" })),
};
const receipt = { usage: { inputTokens: null, outputTokens: null }, serviceTier: { requested: null, served: null } };
const ok = { ...receipt, kind: "ok", model: "m", postCount: 1, httpStatus: 200,
  refusal: "unknown", finishReason: "stop", text: "valid" } as const;
const unsent = { ...receipt, kind: "timeout", postCount: 0, httpStatus: null } as const;
const ports: ExtractionPorts = {
  now: () => 0,
  build: () => ({ ok: true, messages, context: input.prefix.slice(0, 1) }),
  decode: raw => {
    const flags = { fenceSeen: false, fenceStripped: false, rawJsonOk: true };
    if (raw === "json" || raw === "duplicate_key" || raw === "invalid_wrapper") {
      return { ...flags, ok: false, syntaxCode: raw, rawJsonOk: raw === "duplicate_key", fenceSeen: raw === "invalid_wrapper" };
    }
    return { ...flags, ok: true, value: { units: [raw === "valid" ? "甲" : raw] } };
  },
  shape: value => {
    const { units } = value as { units: string[] };
    const code = units[0];
    if (code === "{}" || code === "unknown_key") return { ok: false, hasContractKey: false, code: "shape" };
    if (code === "shape" || code === "empty_units" || code === "unit_limit" || code === "overflow_conflict") {
      return { ok: false, hasContractKey: true, code };
    }
    return { ok: true, units };
  },
  align: (target, [code]) => {
    if (code === "乙") return { ok: false, code: "copy_mismatch" };
    if (code === "copy_mismatch" || code === "tail_missing" || code === "bad_boundary" || code === "boundary_unavailable") {
      return { ok: false, code };
    }
    return { ok: true, quotes: [{ ...target, id: "q_3_0_1", start: 0, end: 1 }], gapCount: 0, gapUnits: 0 };
  },
};
const run = createExtractionRunner(ports);

for (const refusal of ["unknown", "absent"] as const) {
  test("repair table and diagnostics for " + refusal, async () => {
    const unknown = refusal === "unknown";
    for (const [text, code, stage, repair] of [
      ...["json", "duplicate_key", "invalid_wrapper"].map(key =>
        [key, unknown ? "unverified_output" : key, "syntax", unknown ? null : "json"]),
      ...["{}", "unknown_key"].map(key => [key, unknown ? "unverified_output" : "shape", "shape", null]),
      ["shape", "shape", "shape", "shape"], ["empty_units", "empty_units", "shape", "shape"],
      ["unit_limit", "unit_limit", "shape", null], ["overflow_conflict", "overflow_conflict", "shape", null],
      ["copy_mismatch", "copy_mismatch", "alignment", "copy_mismatch"],
      ["tail_missing", "tail_missing", "alignment", "tail_missing"],
      ["bad_boundary", "bad_boundary", "alignment", "boundary"],
      ["boundary_unavailable", "boundary_unavailable", "alignment", null],
      ["valid", null, null, null],
    ]) {
      const builds: (string | undefined)[] = [];
      const runner = createExtractionRunner({ ...ports, build: (...args) => {
        builds.push(args[2]);
        return ports.build(...args);
      } });
      let calls = 0;
      const { stats: s } = await runner(input, { ...spec, mode: unknown ? "prompt_json" : "proxy_strict" },
        async () => ({ ...ok, refusal, text: calls++ ? "valid" : text }));
      assert.deepEqual(builds, repair ? [undefined, repair] : [undefined]);
      assert.equal(calls, builds.length);
      const [first, second] = s.attempts;
      assert.deepEqual([first.code, first.failureStage, first.syntaxCode, first.strictLocalOk],
        [code, stage, stage === "syntax" ? text : null, !code]);
      assert.deepEqual([s.firstAttemptOk, s.repairAttempted, s.repairedOk, s.acceptedAttempt, s.repairSkipped],
        [!code, !!repair, repair ? true : null, repair ? 2 : code ? null : 1, code && !repair ? "not_eligible" : null]);
      assert.deepEqual([s.finalCode, s.finalStage, s.keptTurns, s.omittedTurns], [repair ? null : code, repair ? null : stage, 1, 1]);
      if (repair) assert.deepEqual([second.repairCode, second.strictLocalOk, second.wholeOnly], [repair, true, true]);
    }
  });
}

test("refusal precedes finish and empty content, none reach decode", async () => {
  const check = createExtractionRunner({ ...ports, decode: () => assert.fail() });
  for (const refusal of ["present", "unknown", "absent"] as const) {
    for (const finishReason of ["length", null, "other", "stop"] as const) {
      for (const text of [null, "", " \r\n\t", ...(refusal === "present" ? ["valid"] : [])]) {
        const { stats } = await check(input, spec, async () => ({ ...ok, refusal, finishReason, text }));
        const code = refusal === "present" ? "refusal" : finishReason === "length" ? "truncated" :
          finishReason === "stop" ? "empty_response" : "finish_unknown";
        assert.deepEqual([stats.finalCode, stats.finalStage, stats.attempts.length, stats.attempts[0].strictLocalOk],
          [code, "envelope", 1, null]);
      }
    }
  }
  for (const text of ["\uFEFF", "　"]) {
    const runner = createExtractionRunner({ ...ports, decode: raw => {
      assert.equal(raw, text);
      return ports.decode("json", spec.mode);
    } });
    assert.equal((await runner(input, spec, async () => ({ ...ok, text }))).stats.finalStage, "syntax");
  }
});

test("AI never repairs, human second failure is final, context copy remains visible", async () => {
  for (const speaker of ["human", "ai"] as const) {
    const { stats: s } = await run({ ...input, target: { ...input.target, speaker } }, spec, async () => ({ ...ok, text: "乙" }));
    assert.deepEqual([s.attempts[0].contextOnlyCopy, s.attempts[0].gapCount, s.attempts[0].unitCount], [true, null, 0]);
    assert.deepEqual([s.attempts.length, s.repairedOk, s.repairSkipped, s.phase], speaker === "ai" ?
      [1, null, "disabled", "ai_extraction"] : [2, false, null, "local_extraction"]);
  }
  await assert.rejects(run(input, { ...spec, limits: { ...spec.limits, ai_extraction: { totalMs: 1, maxRepairs: 1 } } },
    async () => ok), /invalid_extraction_spec/);
});

test("rescued results are accepted without strict credit", async () => {
  for (const fence of [true, false]) {
    const runner = createExtractionRunner({ ...ports,
      decode: () => ({ ok: true, value: { units: ["甲"] }, fenceSeen: fence, fenceStripped: fence, rawJsonOk: !fence }),
      align: (...args) => ({ ...ports.align(...args), gapCount: +!fence, gapUnits: +!fence }),
    });
    const { stats } = await runner(input, spec, async () => ok);
    assert.deepEqual([stats.finalOk, stats.attempts[0].strictLocalOk], [true, false]);
  }
});

test("deadline floors before each POST, checks after validation and preserves first failure", async () => {
  for (const [initial, remaining, rebuild, calls, code, stage] of [
    [0.9, 0, 0, 0, "deadline", "preflight"], [1, 1, 0, 1, null, null],
    [1, -1, 0, 1, "deadline", "transport"], [10000, 2499.9, 0, 1, "shape", "shape"],
    [10000, 2500, 0, 2, null, null], [10000, 2500, 0.1, 1, "shape", "shape"],
    [10000, 2500, 2500, 1, "deadline", "preflight"], [10000, 0, 0, 1, "deadline", "transport"],
  ] as const) {
    let clock = 0;
    const sent: number[] = [];
    const runner = createExtractionRunner({ ...ports, now: () => clock, build: (...args) => {
      clock += args[2] ? rebuild : 10000 - initial;
      return ports.build(...args);
    } });
    const { stats: s } = await runner(input, spec, async (_, options) => {
      assert.equal(options.deadlineAt, 10000);
      assert.equal(options.singleAttempt, true);
      assert.equal(options.signal.aborted, false);
      sent.push(options.timeoutMs);
      clock = 10000 - remaining;
      return initial === 10000 && sent.length === 1 ? { ...ok, text: "shape" } : ok;
    });
    assert.deepEqual(sent, [initial, 2500].slice(0, calls));
    assert.deepEqual([s.finalCode, s.finalStage, s.repairAttempted], [code, stage, calls === 2]);
    if (initial === 10000 && calls === 1) assert.deepEqual([s.attempts[0].code, s.repairSkipped], ["shape", "insufficient_time"]);
  }
});

test("preflight and unsent attempts have no POST row", async () => {
  for (const repair of [true, false]) {
    for (const buildError of [true, false]) {
      const runner = createExtractionRunner({ ...ports, build: (...args) => buildError && !!args[2] === repair ?
        { ok: false, code: "input_limit" } : ports.build(...args) });
      let calls = 0;
      const { stats: s } = await runner(input, spec, async () => repair && !calls++ ? { ...ok, text: "shape" } : unsent);
      assert.deepEqual([s.attempts.length, s.firstAttemptOk, s.repairAttempted, s.repairedOk, s.finalCode, s.finalStage],
        [+repair, repair ? false : null, false, null, buildError ? "input_limit" : "deadline", "preflight"]);
      if (!repair && buildError) assert.deepEqual([s.keptTurns, s.omittedTurns], [null, null]);
    }
  }
});

test("transport failures never repair, cancellation and pin mismatch escape", async () => {
  for (const kind of ["network", "http_error", "timeout", "envelope_invalid"] as const) {
    const { stats } = await run(input, spec, async () => ({ ...receipt, kind, postCount: 1, httpStatus: 200 }));
    assert.deepEqual([stats.finalCode, stats.finalStage, stats.attempts.length],
      [kind === "timeout" ? "deadline" : kind, kind === "envelope_invalid" ? "envelope" : "transport", 1]);
  }
  await assert.rejects(run(input, spec, async () => ({ ...receipt, kind: "model_mismatch", postCount: 1, httpStatus: 200 })),
    { code: "model_mismatch" });
  await assert.rejects(run(input, spec, async () => ({ ...unsent, kind: "aborted" })), { name: "AbortError" });
  const parent = new AbortController();
  await assert.rejects(run(input, spec, async () => { parent.abort(); return ok; }, parent.signal), { name: "AbortError" });
  await assert.rejects(run(input, spec, async () => assert.fail(), parent.signal), { name: "AbortError" });
});

const config = { apiKey: "mock", baseUrl: "https://example.invalid", model: "m" };
const options = { phase: "local_extraction", deadlineAt: 1000, timeoutMs: 1000,
  signal: new AbortController().signal, singleAttempt: true, expectedModel: "m", now: () => 0 } as const;
const pending = () => new Promise<never>(() => {});
const envelope = (content: unknown, finish: unknown = "stop", refusal?: unknown) => ({
  model: "m", choices: [{ finish_reason: finish, message: { content, refusal } }],
});
function receive(data: unknown) {
  return createExtractionClient(config, async () => new Response(JSON.stringify(data))).completeOnce(messages, options);
}

test("pre-fetch checks never round up or dispatch after cancellation", async () => {
  let calls = 0;
  const client = createExtractionClient(config, async () => { calls++; return new Response("", { status: 201 }); });
  await assert.rejects(client.completeOnce([], options));
  // @ts-expect-error Exercise invalid input from untyped callers.
  await assert.rejects(client.completeOnce(messages, { ...options, singleAttempt: false }));
  for (const extra of [{ deadlineAt: 0.9 }, { timeoutMs: 0.9 }, { timeoutMs: Infinity }, { timeoutMs: "1" }]) {
    // @ts-expect-error Include a non-numeric timeout from an untyped caller.
    assert.deepEqual(await client.completeOnce(messages, { ...options, ...extra }), unsent);
  }
  const parent = new AbortController();
  const abort = { ...options, signal: parent.signal, now: () => { parent.abort(); return 0; } };
  assert.deepEqual(await client.completeOnce(messages, abort), { ...unsent, kind: "aborted" });
  assert.deepEqual(await client.completeOnce(messages, abort), { ...unsent, kind: "aborted" });
  assert.equal(calls, 0);
  await client.completeOnce(messages, { ...options, deadlineAt: 1 });
  assert.equal(calls, 1);
});

test("single POST, no sleep, error body never read or awaited", { timeout: 2000 }, async (t) => {
  const timers = t.mock.method(globalThis, "setTimeout");
  for (const status of [201, 204, 422, 429, 502, 503, null]) {
    let calls = 0, reads = 0, cancels = 0;
    timers.mock.resetCalls();
    const fetchMock = async () => {
      calls++;
      if (!status) throw Object.assign(new Error(), { code: "ECONNREFUSED" });
      const response = new Response(status === 204 ? null : new ReadableStream({
        cancel() { cancels++; return pending(); },
      }), { status });
      response.text = async () => { reads++; return ""; };
      return response;
    };
    const client = createExtractionClient(config, fetchMock);
    const result = await client.completeOnce(messages, options);
    assert.deepEqual(result, { ...receipt, kind: status ? "http_error" : "network", postCount: 1, httpStatus: status });
    assert.deepEqual([calls, reads, cancels, timers.mock.callCount()], [1, 0, status && status !== 204 ? 1 : 0, 1]);
  }
});

test("parent abort before the first race or at body completion leaves no unhandled rejection", async () => {
  for (const stage of ["fetch", "body"]) {
    const parent = new AbortController();
    const client = createExtractionClient(config, () => {
      if (stage === "fetch") {
        parent.abort();
        throw parent.signal.reason;
      }
      const response = new Response();
      response.text = async () => {
        parent.abort();
        return JSON.stringify(envelope("valid"));
      };
      return Promise.resolve(response);
    });
    const result = await client.completeOnce(messages, { ...options, signal: parent.signal });
    assert.deepEqual(result, { ...receipt, kind: "aborted", postCount: 1, httpStatus: stage === "fetch" ? null : 200 });
    // Keep the test active until node:test has checked for unhandled rejections.
    await new Promise<void>(resolve => setImmediate(resolve));
  }
});

test("deadline and parent abort release signal-ignoring headers and body", { timeout: 2000 }, async () => {
  for (const body of [true, false]) {
    for (const abort of [true, false]) {
      let calls = 0, cancels = 0;
      const parent = new AbortController();
      function hang() {
        if (abort) queueMicrotask(() => parent.abort());
        return pending();
      }
      const client = createExtractionClient({ ...config, timeoutMs: 15 }, async () => {
        calls++;
        if (!body) return hang();
        const response = new Response(new ReadableStream({ cancel() { cancels++; return pending(); } }));
        response.text = hang;
        return response;
      });
      const result = await client.completeOnce(messages, { ...options, signal: parent.signal });
      assert.deepEqual(result, { ...receipt, kind: abort ? "aborted" : "timeout", postCount: 1, httpStatus: body ? 200 : null });
      assert.deepEqual([calls, cancels], [1, +body]);
    }
  }
  for (const broken of [true, false]) {
    const client = createExtractionClient(config, async () => new Response(broken ?
      new ReadableStream({ start(controller) { controller.error(new SyntaxError()); } }) : "{"));
    assert.deepEqual(await client.completeOnce(messages, options),
      { ...receipt, kind: broken ? "network" : "envelope_invalid", postCount: 1, httpStatus: 200 });
  }
});

test("adapter keeps control fields local and fixes refusal, tier and model", async () => {
  let init: RequestInit | undefined;
  const client = createExtractionClient({ ...config, purpose: "dialogue_turn", maxCompletionTokens: 42 }, async (_, request) => {
    init = request;
    return new Response(JSON.stringify(envelope([{ type: "text", text: "a" }, { type: "text", text: "b" }])));
  });
  const send = createClientExtractionSendOnce(client, { expectedModel: "m", now: options.now,
    refusalReported: true, requestedServiceTier: "fast" });
  assert.deepEqual(await send(messages, { ...options, refusalReported: false }), {
    ...ok, text: "ab", refusal: "absent", serviceTier: { requested: "fast", served: null },
  });
  assert.equal(init?.redirect, "error");
  assert.equal(init?.method, "POST");
  assert.deepEqual(JSON.parse(String(init?.body)), { purpose: "dialogue_turn", messages, max_completion_tokens: 42 });
});

test("model confirmation precedes receipt, structural checks and refusal priority", async () => {
  const usage = { prompt_tokens: 0, completion_tokens: 3 };
  const billed = { ...envelope("valid"), usage, service_tier: "priority" };
  const invalid = { ...receipt, kind: "envelope_invalid", httpStatus: 200, postCount: 1 };
  for (const model of [undefined, null, "", "  ", 1]) assert.deepEqual(await receive({ ...billed, model }), invalid);
  assert.deepEqual(await receive({ ...billed, model: "other" }), { ...invalid, kind: "model_mismatch" });
  for (const data of [null, [], { model: "m" }, { model: "m", choices: [null] }, { model: "m", choices: [{ message: [] }] },
    envelope([null]), envelope([{ type: "text", text: 1 }]), envelope([{ type: "image" }]), envelope(3)]) {
    assert.deepEqual(await receive(data), invalid);
  }
  const credit = { usage: { inputTokens: 0, outputTokens: 3 }, serviceTier: { requested: null, served: "priority" } };
  assert.deepEqual(await receive(billed), { ...ok, ...credit });
  assert.deepEqual(await receive({ ...billed, choices: [] }), { ...invalid, ...credit });
  assert.deepEqual(await receive({ ...billed, usage: { prompt_tokens: -1, completion_tokens: 2 ** 53 },
    serviceTier: { served: "INVALID" } }), ok);
  assert.deepEqual(await receive({ ...billed, usage: { prompt_tokens: 1 }, serviceTier: { requested: "fast", served: "auto" } }),
    { ...ok, usage: { inputTokens: 1, outputTokens: null }, serviceTier: { requested: "fast", served: "auto" } });
  for (const data of [envelope(null, "stop", "sorry"), envelope([null, { type: "refusal" }])]) {
    assert.deepEqual(await receive(data), { ...ok, refusal: "present", text: null });
  }
  for (const [raw, finishReason] of [["length", "length"], ["tool_calls", "other"], ["", null], [null, null]]) {
    assert.deepEqual(await receive(envelope("", raw)), { ...ok, finishReason, text: "" });
  }
});
