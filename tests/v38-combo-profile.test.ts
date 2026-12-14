import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { board, profileFor } from "../dialogue-model/runtime/diagnostics/v38-naming-live.mjs";
import { createComboReplayRuntime } from "../dialogue-model/runtime/diagnostics/v38-combo-runtime.ts";
import { V38_DEFAULT_VARIANT } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from "../dialogue-model/runtime/observation/initial-observation-generation.ts";
import { resolveComboProfile } from "../dialogue-model/runtime/diagnostics/v38-combo-profile.ts";
import { serializeComboRecord } from "../dialogue-model/runtime/diagnostics/v38-combo-records.ts";
import { COMBO_NEXT_TEXT } from "../dialogue-model/runtime/diagnostics/v38-combo-next-text.ts";
import { COMBO_GENERATION_TEXT } from "../dialogue-model/runtime/diagnostics/v38-combo-generation-text.ts";
import { C3_SYSTEM_PROMPT } from "../dialogue-model/runtime/diagnostics/v38-speaker-c3.ts";
import { researchHash } from "../dialogue-model/runtime/v2/research-profile.ts";
import { V38_PARTICIPANT_PROFILE } from "../dialogue-model/runtime/jev-strategy-trial/contract.ts";
import { v36ParticipantProfileHash } from "../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts";
import {
  MAC_CANDIDATE_EXTRACTION_SPEC as spec, ORDERED_PARTITION_V1_SCHEMA,
} from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts";
import { EXTRACTION_SYSTEM_PROMPT, EXTRACTION_REPAIR_SENTENCES } from "../dialogue-model/runtime/jev-strategy-trial/extraction-prompt.ts";
import type { ComboId } from "../dialogue-model/runtime/jev-strategy-trial/v38-combo-contract.ts";

const { own } = board(3801);
const observe = () => {};
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const bitsList = ["000", "001", "010", "011", "100", "101", "110", "111"] as const;
// Independent proposed wording digests from design-proposed §1.4.
const splitSystems = {
  initial: "3550511ea74cab952cc984c06b763c9951805550f3a5853f0bcb4bd47beb8a0c",
  json: "e9e255d790b7995d194cd961ab10e5bb5b31bb4201ef2d92941fb0b8f989384c",
  shape: "849337064ade259915851fc65e1e8336e25d203d13de6efd7cce98bcea92841c",
  copy_mismatch: "692b1c46c77eb0b013962f7173a80e391ca0d73b4f21401180401a437c549d68",
  tail_missing: "628640710f08554e0a66302fe86714062e8d0763877a39af686a65b9339c90b7",
  boundary: "b6a115992e10db44e23d3281d1447cb9f8eb7e063a2b32a784e41950cef04a9d",
};
const nextDigest = "e7919150355cacbb2ac92fb2b98e37efc525afaae499d868d4aff51740703cb8";
const generationDigest = "fb0d231077da16641e0edb1506fbf147a1677a21b36232433dca5f0441fe7019";
const unexpected = (): never => { throw new Error("unexpected_trial_call"); };

test("both tables bind all eight combinations independently of strategy", () => {
  const base = v36ParticipantProfileHash(profileFor(own), V38_PARTICIPANT_PROFILE);
  const hashes = new Set<string>();
  for (const table of ["reference", "proposed"] as const) for (const [index, bits] of bitsList.entries()) {
    const id = { table, bits };
    const result = resolveComboProfile(id, own, observe);
    const { manifest, binding } = result;
    const proposed = table === "proposed";
    const e = !(index & 4) ? "c_v1" : proposed ? "split_r1" : "c3_29812452";
    const n = !(index & 2) ? "next_532a5550" : proposed ? "next_r1" : "next_6302ca9b";
    const g = !(index & 1) ? "intro_532a5550" : proposed ? "intro_r1" : "intro_f71e611b";
    const next = COMBO_NEXT_TEXT[n], generation = COMBO_GENERATION_TEXT[g];
    const initial = index & 4 ? C3_SYSTEM_PROMPT : EXTRACTION_SYSTEM_PROMPT;
    const systems = e === "split_r1" ? splitSystems : { initial: hash(initial),
      ...Object.fromEntries(Object.entries(EXTRACTION_REPAIR_SENTENCES).map(([k, v]) => [k, hash(initial + "\n" + v)])) };
    const expected = {
      name: "v38_combo_research_v1", version: 1, table, bits, e, n, g,
      participantProfile: V38_PARTICIPANT_PROFILE, variant: V38_DEFAULT_VARIANT,
      rotationMode: "relative_90_180_270", observationVersion: INITIAL_OBSERVATION_STRUCTURED_V2,
      extraction: {
        spec, contract: spec.version, alignment: spec.alignment, boundary: "unicode_grapheme_ja_v1",
        prompt: "ordered_partition_prompt_v1", schemaSha256: researchHash(ORDERED_PARTITION_V1_SCHEMA),
        transport: "single_attempt_v1", systems,
      },
      nextSha256: n === "next_r1" ? nextDigest : hash(JSON.stringify(next)),
      generationSha256: g === "intro_r1" ? generationDigest : hash(JSON.stringify(generation)),
      transport: {
        route: "mock_v1", terraPurpose: "visual_observation", terraModel: "gpt-6.1-terra",
        jevModel: "typesafe/jev-1.14", jevResponseModel: "typesafe/jev-1.14-20261014",
        localMs: 45000, decisionMs: 15000, generationMs: 40000, observationMs: 85000, lunaAttemptMs: 85000,
        retries: 2, serviceTier: null, maxCompletionTokens: null, redirect: "error",
      },
    };
    assert.deepEqual(manifest, expected);
    assert.deepEqual(binding.text, { next, generation });
    assert.notEqual(binding.text.next.before, next.before);
    assert.equal(binding.observeDecode, observe);
    assert.equal(manifest.n, next.version);
    assert.equal(manifest.g, generation.version);
    assert.equal(manifest.nextSha256, hash(JSON.stringify(next)));
    assert.equal(manifest.generationSha256, hash(JSON.stringify(generation)));
    const built = binding.build({ target: { turn: 1, speaker: "human", text: "形" }, prefix: [] }, spec);
    assert.ok(built.ok);
    assert.equal(hash(built.messages[0].content), systems.initial);
    if (proposed && bits === "000") {
      const reference = resolveComboProfile({ table: "reference", bits }, own, observe);
      assert.deepEqual(binding.text, reference.binding.text);
      assert.equal(binding.build, reference.binding.build);
      assert.notEqual(result.profileSha256, reference.profileSha256);
    }
    assert.deepEqual(result.spec, spec);
    assert.notEqual(result.spec.limits, spec.limits);
    for (const value of [result, binding, binding.text.next.plan, binding.text.generation, manifest.variant,
      manifest.transport, manifest.extraction.systems, result.spec.limits.ai_extraction]) assert.ok(Object.isFrozen(value));
    assert.throws(() => Object.assign(binding.text.next.before, { delegate: "" }), TypeError);
    const seed = researchHash({ base, manifest: expected });
    assert.equal(result.seed, seed);
    assert.equal(result.profileSha256, researchHash({
      baseProfileSha256: seed, spec, schemaHash: researchHash(ORDERED_PARTITION_V1_SCHEMA),
      promptVersion: "ordered_partition_prompt_v1", transportPolicy: "single_attempt_v1", boundaryVersion: "unicode_grapheme_ja_v1",
    }));
    assert.equal(resolveComboProfile(id, own, () => {}).profileSha256, result.profileSha256);
    for (const strategy of ["repair-first", "bypass-enabled"] as const) {
      const { runtime } = createComboReplayRuntime(id, {
        own, strategy, rotationMode: expected.rotationMode, client: { complete: unexpected }, jev: unexpected,
        observer: { observeAll: unexpected, reobserve: unexpected }, sendOnce: unexpected, onPersistInFlight: unexpected,
      }, observe);
      assert.equal(runtime.profileSha256, result.profileSha256);
      const cell = { table, e, n, g, strategy, profileSha256: runtime.profileSha256, runId: "run1", caseId: "R1",
        repetition: 0, plannedCell: bits, inputId: "input1", boardId: "board1" };
      assert.deepEqual(JSON.parse(serializeComboRecord("cell", cell)).record, cell);
    }
    hashes.add(result.profileSha256);
  }
  assert.equal(hashes.size, 16);
});
test("unknown tables and extra inputs are rejected", () => {
  for (const id of [
    { table: "proposed", bits: "00" }, { table: "proposed", bits: "0101" }, { table: "proposed", bits: "01x" },
    { table: "proposed", bits: "000", e: "split_r1" }, { table: "proposed", bits: "111", strategy: "repair-first" },
    { table: "reference", bits: "012" }, { table: "reference", bits: 111 },
    { table: "reference", bits: "111", strategy: "repair-first" }, { table: "unknown", bits: "000" }, null]) {
    assert.throws(() => resolveComboProfile(id as ComboId, own, observe), TypeError);
  }
});

test("trace records preserve missing observations and reject unregistered fields at every level", () => {
  const cell = { runId: "run1", caseId: "R1", repetition: 0, table: "reference", plannedCell: "000",
    e: "c_v1", n: "next_532a5550", g: "intro_532a5550", profileSha256: "a".repeat(64),
    strategy: "repair-first", inputId: "input1", boardId: "board1" };
  const key = { cell, eventId: "event-1", requestSeq: 1, phase: "local_extraction" };
  const extraction = { ...key, turn: 1, speaker: "human", targetLength: 3, keptTurns: 0, omittedTurns: 0,
    deadlineMs: 10000, elapsedMs: 0, firstAttemptOk: null, finalOk: null, acceptedAttempt: null, repairSkipped: null,
    finalStage: null, finalCode: null, acceptedUnits: null, coveredLength: null, missingLength: null, overlapLength: null,
    fallback: null, publishedStatus: null, logicalAttempts: 1, rejectedAttempt: 1, rejection: "budget" };
  const attempt = { ...key, attempt: 1, posts: [1], repairCode: null, failureStage: "transport", code: "network",
    elapsedMs: 50, overflowDeclared: null, rawJsonOk: null, exactConcat: null, gapCount: null, gapUnits: null, unitCount: null };
  const post = { seq: 1, attempt: 1, stage: key.phase, httpStatus: null, modelMatched: null, late: false,
    hasFinishReason: null, hasUsage: null, transport: "mock" };
  const quote = { turn: 1, speaker: "human", quoteId: "q_1_0_3", start: 0, end: 3, kind: "semantic_unit",
    source: "terra", accepted: true, presented: true, selected: null };
  const request = { seq: 1, stage: "plan", page: 1, bytes: 100, equal: null };
  const turn = { cell, turn: 1, requests: [request], quoteIds: [], choiceIds: null, planId: null, intervention: null,
    destinationId: null, publishedEventId: null, namingBefore: [], namingAfter: null, completed: false,
    diagnosticAbort: "budget", missingStage: "generation" };
  const rows = { cell, extraction, attempt, post, quote, turn };
  for (const kind of Object.keys(rows) as (keyof typeof rows)[]) {
    const record = rows[kind];
    assert.deepEqual(JSON.parse(serializeComboRecord(kind, record)), { version: "v38_combo_trace_v1", kind, record });
    assert.throws(() => serializeComboRecord(kind, { ...record, raw: "unexpected" }));
  }
  for (const [table, e, n, g] of [
    ["reference", "split_r1", "next_r1", "intro_r1"],
    ["proposed", "c3_29812452", "next_6302ca9b", "intro_f71e611b"],
  ]) {
    for (const patch of [{ e }, { n }, { g }, { e: "unknown" }, { raw: "unexpected" }]) {
      const mixed = { ...cell, table, ...patch };
      assert.throws(() => serializeComboRecord("cell", mixed), TypeError);
      for (const kind of ["turn", "attempt", "extraction"] as const) {
        assert.throws(() => serializeComboRecord(kind, { ...rows[kind], cell: mixed }), TypeError);
      }
    }
  }
  for (const patch of [{ speaker: "ai" }, { finalOk: 0 }, { keptTurns: -1 }, { omittedTurns: undefined },
    { finalCode: "arbitrary" }, { finalStage: "invalid" }, { cell: { ...cell, prompt: "" } }]) {
    assert.throws(() => serializeComboRecord("extraction", { ...extraction, ...patch }));
  }
  for (const requests of [[{ ...request, body: "" }], Array(1), Object.assign([], { raw: "" })]) {
    assert.throws(() => serializeComboRecord("turn", { ...turn, requests }));
  }
  assert.throws(() => serializeComboRecord("attempt", { ...attempt, posts: [] }));
});
