import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { board, profileFor } from "../dialogue-model/runtime/diagnostics/v38-naming-live.mjs";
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
test("reference profiles bind all eight combinations to their own immutable input", () => {
  const base = v36ParticipantProfileHash(profileFor(own), V38_PARTICIPANT_PROFILE);
  const hashes = new Set<string>();
  for (const [index, bits] of bitsList.entries()) {
    const id = { table: "reference", bits } as const;
    const result = resolveComboProfile(id, own, observe);
    const { manifest, binding } = result;
    const next = index & 2 ? COMBO_NEXT_TEXT.next_6302ca9b : COMBO_NEXT_TEXT.next_532a5550;
    const generation = index & 1 ? COMBO_GENERATION_TEXT.intro_f71e611b : COMBO_GENERATION_TEXT.intro_532a5550;
    const initial = index & 4 ? C3_SYSTEM_PROMPT : EXTRACTION_SYSTEM_PROMPT;
    assert.deepEqual(binding.text, { next, generation });
    assert.notEqual(binding.text.next.before, next.before);
    assert.equal(binding.observeDecode, observe);
    assert.equal(manifest.e, index & 4 ? "c3_29812452" : "c_v1");
    assert.equal(manifest.n, next.version);
    assert.equal(manifest.g, generation.version);
    assert.equal(manifest.nextSha256, hash(JSON.stringify(next)));
    assert.equal(manifest.generationSha256, hash(JSON.stringify(generation)));
    assert.deepEqual(manifest.extraction.systems, { initial: hash(initial),
      ...Object.fromEntries(Object.entries(EXTRACTION_REPAIR_SENTENCES).map(([k, v]) => [k, hash(initial + "\n" + v)])) });
    assert.deepEqual(result.spec, spec);
    assert.notEqual(result.spec.limits, spec.limits);
    for (const value of [result, binding, binding.text.next.plan, binding.text.generation, manifest.variant,
      manifest.transport, manifest.extraction.systems, result.spec.limits.ai_extraction]) assert.ok(Object.isFrozen(value));
    assert.throws(() => Object.assign(binding.text.next.before, { delegate: "" }), TypeError);
    const seed = researchHash({ base, manifest });
    assert.equal(result.seed, seed);
    assert.equal(result.profileSha256, researchHash({
      baseProfileSha256: seed, spec, schemaHash: researchHash(ORDERED_PARTITION_V1_SCHEMA),
      promptVersion: "ordered_partition_prompt_v1", transportPolicy: "single_attempt_v1", boundaryVersion: "unicode_grapheme_ja_v1",
    }));
    assert.equal(resolveComboProfile(id, own, () => {}).profileSha256, result.profileSha256);
    hashes.add(result.profileSha256);
  }
  assert.equal(hashes.size, 8);
});
test("unapproved tables and extra inputs are rejected", () => {
  assert.equal(COMBO_NEXT_TEXT.next_r1, null);
  assert.equal(COMBO_GENERATION_TEXT.intro_r1, null);
  for (const id of [...bitsList.map(bits => ({ table: "proposed", bits })),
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
  for (const patch of [{ speaker: "ai" }, { finalOk: 0 }, { keptTurns: -1 }, { omittedTurns: undefined },
    { finalCode: "arbitrary" }, { finalStage: "invalid" }, { cell: { ...cell, prompt: "" } }]) {
    assert.throws(() => serializeComboRecord("extraction", { ...extraction, ...patch }));
  }
  for (const requests of [[{ ...request, body: "" }], Array(1), Object.assign([], { raw: "" })]) {
    assert.throws(() => serializeComboRecord("turn", { ...turn, requests }));
  }
  assert.throws(() => serializeComboRecord("attempt", { ...attempt, posts: [] }));
});
