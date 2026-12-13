import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anchors, observationMemo, ownImage } from "./support/v26-scenarios/fixtures.ts";
import { researchHash } from "../dialogue-model/runtime/v2/research-profile.ts";
import { createExtractionRunner } from "../dialogue-model/runtime/jev-strategy-trial/extraction-runner.ts";
import { alignPartition, checkShape, decodeEnvelope } from "../dialogue-model/runtime/jev-strategy-trial/extraction-partition.ts";
import { createCandidateTurnRuntime } from "../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts";
import { EXTRACTION_SYSTEM_PROMPT, buildExtractionMessages, EXTRACTION_REPAIR_SENTENCES } from "../dialogue-model/runtime/jev-strategy-trial/extraction-prompt.ts";
import { MAC_CANDIDATE_EXTRACTION_SPEC as spec } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts";
import type { CandidateTurnRuntimeOptions, CandidateState, ExtractionRepairCode } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts";
import { OVERFLOW_EXTRACTION_FIXTURES, EXTRACTION_RUBRICS } from "../dialogue-model/runtime/diagnostics/v38-extraction-fixtures.ts";
import { createDiagnosticBudget } from "../dialogue-model/runtime/diagnostics/v38-extraction-paired.ts";
import { C3_SYSTEM_PROMPT, buildC3Messages, createC3TurnRuntime } from "../dialogue-model/runtime/diagnostics/v38-speaker-c3.ts";
import { SPEAKER_CASES, SPEAKER_PLAN, spansFor, actionUnits, scoreSpeakerCase } from "../dialogue-model/runtime/diagnostics/v38-speaker-c3-fixtures.ts";
import { ALLOCATION, FIRST_ONLY, BASE_URL, MODEL, runSpeakerComparison } from "../dialogue-model/runtime/diagnostics/v38-speaker-c3-paired.ts";
import type { ComparisonPorts } from "../dialogue-model/runtime/diagnostics/v38-speaker-c3-paired.ts";
import { safeLine, openRun } from "../dialogue-model/runtime/diagnostics/v38-speaker-c3-live.ts";

const get = (id: string) => SPEAKER_CASES.find(c => c.id === id)!;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const key = "offline-only-not-a-credential";

test("replace the criterion once, preserve visible bytes for both speakers and all repair codes", () => {
  assert.equal(hash(EXTRACTION_SYSTEM_PROMPT), "4ce770e6eea1ac1d1e9bda36b51dfc0ac1f61abb9fef5831d9816767eb5da87a");
  assert.equal(hash(C3_SYSTEM_PROMPT), "079cacdf41f2ad0c8757ae60dd8f06edb080101f3cb680b0791c88b6a9a943a9");
  assert.doesNotMatch(C3_SYSTEM_PROMPT, /別々に判断|同じ返事|Jev|やり過ごし|修復|保留/u);
  assert.match(C3_SYSTEM_PROMPT, /内面を断定せず.*先行する公開対話.*連続した原文範囲/u);
  for (const item of [...SPEAKER_CASES, ...OVERFLOW_EXTRACTION_FIXTURES]) {
    const input = { target: item.target, prefix: [...item.prefix, { ...item.target, turn: 999, text: "future" }] };
    for (const repair of [undefined, ...Object.keys(EXTRACTION_REPAIR_SENTENCES) as ExtractionRepairCode[]]) {
      const old = buildExtractionMessages(input, spec, repair);
      const next = buildC3Messages(input, spec, repair);
      assert.ok(old.ok && next.ok);
      assert.deepEqual(next.context, item.prefix);
      assert.deepEqual(old.messages[1], next.messages[1]);
      assert.deepEqual(JSON.parse(next.messages[1].content), { targetSpeaker: item.target.speaker,
        context: item.prefix.map(({ speaker, text }) => ({ speaker, text })), targetText: item.target.text });
      assert.equal(next.messages[0].content, C3_SYSTEM_PROMPT + (repair ? "\n" + EXTRACTION_REPAIR_SENTENCES[repair] : ""));
    }
  }
  assert.equal(spec.limits.local_extraction.maxRepairs, 1);
  assert.equal(FIRST_ONLY.limits.local_extraction.maxRepairs, 0);
  assert.equal(FIRST_ONLY.limits.ai_extraction.maxRepairs, 0);
});

test("ten pairs, identical S01/S02 target, both orders, immutable 20 points and 14 action cuts", () => {
  assert.deepEqual(SPEAKER_CASES.map(c => c.id), ["S01", "A08", "H09", "S04", "H02", "A03", "S02", "S03", "H11", "S05"]);
  assert.deepEqual(SPEAKER_CASES.map(c => c.first), ["C", "C3", "C3", "C", "C", "C3", "C3", "C", "C", "C3"]);
  assert.deepEqual(get("S01").target, get("S02").target);
  assert.notDeepEqual(get("S01").prefix, get("S02").prefix);
  assert.equal(get("S01").rubric.canonicalUnits.length, 1);
  assert.equal(get("S02").rubric.canonicalUnits.length, 2);
  assert.equal(new Set(SPEAKER_PLAN.map(p => p.id + p.arm)).size, 20);
  for (const speaker of ["human", "ai"]) {
    const items = SPEAKER_CASES.filter(c => c.target.speaker === speaker);
    assert.equal(items.length, 5);
    assert.equal(items.reduce((n, c) => n + c.rubric.independentPoints.length, 0), 10);
  }
  assert.equal(SPEAKER_CASES.reduce((n, c) => n + actionUnits(c).length - 1, 0), 14);
  for (const item of SPEAKER_CASES) {
    assert.ok(Object.isFrozen(item.target) && Object.isFrozen(item.rubric.canonicalUnits));
    for (const alt of item.rubric.acceptableSplits) {
      assert.equal(alt.join(""), item.target.text);
      assert.ok(scoreSpeakerCase(item, spansFor(alt)).exactMatch);
    }
  }
});

test("canonical and accepted scores separate H02 from H11 without altering the frozen rubric", () => {
  const before = JSON.stringify(EXTRACTION_RUBRICS);
  const h02 = get("H02"), h11 = get("H11");
  const one = scoreSpeakerCase(h02, [[0, 480]]);
  const two = scoreSpeakerCase(h02, [[0, 466], [466, 480]]);
  assert.deepEqual([one.fixed, one.separated, one.under], [1, 0, 0]);
  assert.deepEqual([two.fixed, two.canonical, two.unmatched, two.canonicalUnmatched, two.over, two.separated],
    [1, 0, 0, 2, 0, 1]);
  assert.equal(scoreSpeakerCase(h02, [[0, 465], [465, 480]]).fixed, 0);
  const merged = scoreSpeakerCase(h11, spansFor(h11.rubric.acceptableSplits[1]));
  assert.deepEqual([merged.exactMatch, merged.fixed, merged.expected, merged.under, merged.unmatched], [true, 2, 4, 1, 1]);
  assert.equal(JSON.stringify(EXTRACTION_RUBRICS), before);
  assert.equal(scoreSpeakerCase(get("S01"), [[0, 5], [5, 10]]).over, 1);
  assert.equal(scoreSpeakerCase(get("S02"), [[0, 10]]).under, 1);
  const returned = scoreSpeakerCase(get("S03"), [[0, 14], [14, 47]]);
  assert.equal(returned.fixed, 1);
  assert.equal(returned.fullPoints, 0);
  assert.throws(() => scoreSpeakerCase(get("S01"), [[0, 5], [6, 10]]), /invalid_accepted/);
  const missing = scoreSpeakerCase(get("S03"), []);
  assert.deepEqual([missing.fixed, missing.under, missing.over, missing.exactCopy], [0, null, null, null]);
});

function reply(value: unknown, model = MODEL) {
  return Response.json({ model, usage: { prompt_tokens: 11, completion_tokens: 7 },
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }] });
}

function mock(max = 20) {
  const issued: unknown[] = [], records: unknown[] = [], wire: string[] = [];
  const ports: ComparisonPorts = {
    apiKey: key, budget: createDiagnosticBudget(max, 0),
    issue: r => { issued.push(r); }, record: r => { records.push(r); },
    fetch: async (url, init) => {
      const slot = SPEAKER_PLAN[wire.length], item = get(slot.id);
      assert.equal(String(url), BASE_URL + "/chat/completions");
      assert.equal(issued.length, slot.slot);
      assert.equal(init?.method, "POST");
      assert.equal(init.redirect, "error");
      const body = JSON.parse(String(init.body));
      assert.deepEqual(Object.keys(body), ["purpose", "messages"]);
      assert.equal(body.purpose, "visual_observation");
      assert.equal(body.messages[0].content, slot.arm === "C" ? EXTRACTION_SYSTEM_PROMPT : C3_SYSTEM_PROMPT);
      wire.push(body.messages[1].content);
      return reply({ overflow: false, units: actionUnits(item) });
    },
  };
  return { ports, issued, records, wire };
}

test("one actual send per slot, budget and masked output cover all attempts", async () => {
  const { ports, issued, records, wire } = mock();
  const result = await runSpeakerComparison(ports);
  assert.equal(result.stop, null);
  assert.equal(result.posts, 20);
  assert.equal(result.paired, 10);
  assert.equal(ports.budget.jevCalls, 0);
  assert.equal(wire.length, 20);
  assert.deepEqual(records, result.rows);
  assert.deepEqual(issued, SPEAKER_PLAN.map(slot => ({ ...slot, postSeq: slot.slot, attempt: 1 })));
  for (let i = 0; i < 20; i += 2) assert.equal(wire[i], wire[i + 1]);
  for (const arm of result.arms) assert.deepEqual([arm.fixed, arm.canonical, arm.controls, arm.separated,
    arm.over, arm.under, arm.unmatched, arm.evidence, arm.exactMatch], [20, 19, 8, 14, 0, 0, 0, 20, 10]);
  assert.doesNotMatch(safeLine(result, key), /[ぁ-ん]|offline-only|Bearer/u);
  await assert.rejects(runSpeakerComparison(ports), /diagnostic_abort/);
  assert.equal(wire.length, 20);
});

test("pre-send budget refusal and post-send transport failure have different receipts", async () => {
  for (const max of [0, 1, 19]) {
    const { ports, wire, issued } = mock(max);
    const result = await runSpeakerComparison(ports);
    assert.equal(result.stop, "budget");
    assert.equal(result.posts, max);
    assert.equal(result.paired, Math.floor(max / 2));
    assert.equal(wire.length, max);
    assert.equal(issued.length, max);
    const denied = result.rows[max];
    assert.deepEqual([denied.started, denied.completed, denied.postSeq, denied.result], [true, false, null, null]);
    assert.ok(result.rows.slice(max + 1).every(r => !r.started));
    safeLine(result, key);
  }
  const { ports, issued } = mock();
  let count = 0;
  ports.fetch = async () => {
    count++;
    if (count === 1) throw Error("do not log this error " + key);
    if (count === 2) return reply({ overflow: false, units: ["unrelated response"] });
    if (count === 3) return reply({ overflow: true, units: [] });
    if (count === 4) return reply({ overflow: false, units: Array(6).fill("x") });
    return new Response(null, { status: 422 });
  };
  const result = await runSpeakerComparison(ports);
  assert.equal(result.posts, 20);
  assert.equal(issued.length, 20);
  assert.equal(result.stop, null);
  assert.deepEqual(result.rows.slice(0, 4).map(r => [r.result?.code, r.result?.overflowDeclared, r.result?.fallback]),
    [["network", null, "fallback_whole"], ["copy_mismatch", false, "fallback_whole"],
      ["unit_limit", true, "unassessed"], ["unit_limit", false, "unassessed"]]);
  assert.doesNotMatch(safeLine(result, key), /unrelated response|do not log/u);
});

test("model mismatch, unusable endpoint and journal errors halt before any more POSTs", async () => {
  for (const reason of ["model", "endpoint", "record"] as const) {
    const { ports } = mock();
    let sends = 0;
    ports.fetch = async () => { sends++; return reason === "endpoint" ? new Response(null, { status: 403 }) :
      reply({ overflow: false, units: [] }, "different-model"); };
    if (reason === "record") ports.issue = () => { throw Error(key); };
    const run = await runSpeakerComparison(ports);
    assert.equal(run.stop, reason);
    assert.equal(run.posts, reason === "record" ? 0 : 1);
    assert.equal(run.posts, sends);
    assert.equal(run.rows[0].completed, false);
    assert.equal(run.rows[0].result, null);
    assert.equal(run.rows[1].started, false);
    safeLine(run, key);
  }
});

test("single-use private sink, restrictive permissions and rejection of text or opaque data", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "speaker-c3-")));
  try {
    const out = openRun(dir, key);
    try {
      out.issue(ALLOCATION);
      const { ports } = mock();
      // Keep the mock's order checks while exercising the real private sink.
      const issue = ports.issue;
      const summary = await runSpeakerComparison({ ...ports, issue(r) { issue(r); out.issue(r); }, record: out.record });
      out.finish(summary);
      assert.throws(() => out.finish(summary));
      for (const value of ["data:image", "base64", "image_url", "##採用", "##見立て", "s-dead", key, "response"]) {
        assert.throws(() => out.record({ code: value }), /unsafe_record/);
      }
      assert.throws(() => out.record({ unexpected: 1 }), /unsafe_record/);
      assert.throws(() => out.record({ get code() { throw Error("getter invoked"); } }), /unsafe_record/);
    } finally { out.close(); }
    assert.throws(() => openRun(dir, key));
    const runDir = join(dir, "live-31123");
    assert.equal(statSync(runDir).mode & 0o777, 0o700);
    for (const [file, lines] of [["budget.jsonl", 21], ["events.jsonl", 20], ["summary.json", 1]] as const) {
      const path = join(runDir, file);
      assert.equal(statSync(path).mode & 0o777, 0o600);
      assert.equal(readFileSync(path, "utf8").trim().split("\n").length, lines);
    }
  } finally { rmSync(dir, { recursive: true }); }
});

test("shared runtime for both strategies, human repair and AI failure retain original continuation semantics", async () => {
  const requests: string[][] = [];
  for (const strategy of ["repair-first", "bypass-enabled"] as const) {
    const sent: string[] = [];
    const speech = "こちらでは角が二つだよ。";
    const options: CandidateTurnRuntimeOptions = {
      strategy, own: { ownAnchors: anchors, ownImage }, rotationMode: "relative_0", spec,
      baseProfileSha256: researchHash({ synthetic: true }), now: () => 10,
      timeouts: { localMs: 1000, decisionMs: 1000, generationMs: 1000, observationMs: 1000 },
      observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { throw Error("offline"); } },
      async onPersistInFlight() {},
      async sendOnce(messages, call) {
        sent.push(JSON.stringify(messages));
        const receipt = { postCount: 1, usage: { inputTokens: null, outputTokens: null },
          serviceTier: { requested: null, served: null } } as const;
        if (call.phase === "ai_extraction") return { ...receipt, kind: "network", httpStatus: null };
        return { ...receipt, kind: "ok", httpStatus: 200, finishReason: "stop", refusal: "unknown", model: MODEL,
          text: JSON.stringify({ overflow: false, units: ["not the input"] }) };
      },
      async jev(request) {
        return Object.fromEntries(Object.entries(request.questions).map(([field, q]) => {
          const labels = Object.keys(q.criteria);
          return [field, { type: "choice", choice: labels[0],
            probabilities: Object.fromEntries(labels.map((label, i) => [label, Number(i === 0)])) }];
        }));
      },
      client: { async complete() { return { text: speech }; } },
    };
    const runtime = createC3TurnRuntime(options), prior = createCandidateTurnRuntime(options);
    const state = await runtime.initializePrivateState() as CandidateState;
    assert.notEqual(runtime.profileSha256, prior.profileSha256);
    assert.throws(() => prior.restorePrivateState(runtime.snapshot(state), [], researchHash(observationMemo)));
    const human = { id: "event-1", seq: 1, speaker: "human", text: "先が長い？" } as const;
    const turn = await runtime.runAiTurn({ privateState: state, events: [human], lastEventId: human.id, requestSeq: 1 });
    assert.equal(turn.text, speech);
    const events = [human, { id: "event-2", seq: 2, speaker: "ai", text: speech }];
    const final = await runtime.completeDeferredAiExtraction(turn.privateState, events, undefined);
    assert.equal(final.pendingEvidence?.status, "unassessed");
    assert.equal(final.deferredAiExtraction, null);
    assert.deepEqual(sent.map(line => JSON.parse(line)[0].content),
      [C3_SYSTEM_PROMPT, C3_SYSTEM_PROMPT + "\n" + EXTRACTION_REPAIR_SENTENCES.copy_mismatch, C3_SYSTEM_PROMPT]);
    assert.deepEqual(sent.map(line => JSON.parse(JSON.parse(line)[1].content).targetSpeaker), ["human", "human", "ai"]);
    requests.push(sent);
  }
  assert.deepEqual(requests[0], requests[1]);
});

test("both six-issue controls retain the failure contract, no repair or live observation", async () => {
  const run = createExtractionRunner({ build: buildC3Messages, align: alignPartition, shape: checkShape,
    decode: decodeEnvelope, now: () => 0 });
  for (const fixture of OVERFLOW_EXTRACTION_FIXTURES) {
    let calls = 0;
    const result = await run(fixture, spec, async messages => {
      calls++;
      assert.equal(messages[0].content, C3_SYSTEM_PROMPT);
      return { kind: "ok", model: MODEL, httpStatus: 200, postCount: 1, finishReason: "stop", refusal: "unknown",
        text: JSON.stringify(fixture.expected), usage: { inputTokens: null, outputTokens: null },
        serviceTier: { requested: null, served: null } };
    });
    assert.equal(calls, 1);
    assert.equal(result.stats.finalCode, "unit_limit");
    assert.equal(result.stats.repairAttempted, false);
  }
});

test("rescued whitespace is not full text coverage, displaced and overlapping evidence cannot score", () => {
  const item = get("A08"), [a, b, c] = spansFor(item.rubric.canonicalUnits);
  const rescued = scoreSpeakerCase(item, [a, [b[0] + 1, b[1]], c]);
  assert.deepEqual([rescued.fixed, rescued.exactMatch, rescued.exactCopy, rescued.missing, rescued.outsideGap,
    rescued.overlap], [3, true, false, 1, 0, 0]);
  assert.throws(() => scoreSpeakerCase(item, [a, [b[0] - 1, b[1]], c]), /invalid_accepted/);
  assert.throws(() => scoreSpeakerCase(item, [a, c, b]), /invalid_accepted/);
  const extra = scoreSpeakerCase(get("H02"), [[0, 10], [10, 466], [466, 480]]);
  assert.deepEqual([extra.promoted, extra.fixed, extra.fixedOver, extra.unmatched, extra.over], [false, 0, 2, 3, 1]);
});
