import { EXTRACTION_DETAILED_FAILURES, EXTRACTION_PHASES } from "../jev-strategy-trial/extraction-contract.ts";
import type {
  ComboAttempt, ComboCell, ComboExtraction, ComboPost, ComboQuote, ComboRequest, ComboTurn,
} from "../jev-strategy-trial/v38-combo-contract.ts";

type Check = (value: unknown) => boolean;
type Schema<T> = Record<keyof T, Check>;
const one = (...values: readonly unknown[]): Check => value => values.includes(value);
const nullable = (check: Check): Check => value => value === null || check(value);
const count: Check = value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const positive: Check = value => count(value) && value !== 0;
const id: Check = value => typeof value === "string" && /^[A-Za-z0-9_.:/-]{1,128}$/u.test(value);
const flag = one(true, false, null);
const measured = nullable(count);
const abort = one(null, "budget", "model_mismatch", "aborted");
const stage = one(...EXTRACTION_PHASES, "prestage", "plan", "detail", "generation", "reobservation");
const failure = one(null, ...EXTRACTION_DETAILED_FAILURES);
const failureStage = one(null, "preflight", "transport", "envelope", "syntax", "shape", "alignment", "recovery");
const speaker = one("human", "ai");
const attempt = one(1, 2);

// Inspect data descriptors only. Reject hidden fields, accessors, sparse arrays and custom serializers.
function field(value: object, key: string, check: Check): boolean {
  const property = Object.getOwnPropertyDescriptor(value, key);
  return !!property?.enumerable && "value" in property && check(property.value);
}
function object(schema: Record<string, Check>): Check {
  const entries = Object.entries(schema);
  return value => !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).length === entries.length && entries.every(([key, check]) => field(value, key, check));
}
const list = (check: Check): Check => value => {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++) if (!field(value, String(index), check)) return false;
  return true;
};
const ids = nullable(list(id));
function cellFor(table: ComboCell["table"], e: ComboCell["e"], n: ComboCell["n"], g: ComboCell["g"]) {
  return object({
    runId: id, table: one(table), caseId: id, repetition: count, plannedCell: id,
    e: one("c_v1", e), n: one("next_532a5550", n), g: one("intro_532a5550", g),
    profileSha256: value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value),
    strategy: one("bypass-enabled", "repair-first"), inputId: id, boardId: id,
  } satisfies Schema<ComboCell>);
}
const reference = cellFor("reference", "c3_29812452", "next_6302ca9b", "intro_f71e611b");
const proposed = cellFor("proposed", "split_r1", "next_r1", "intro_r1");
const cell: Check = value => reference(value) || proposed(value);
const key = { cell, eventId: id, requestSeq: count, phase: one(...EXTRACTION_PHASES) };
const extraction = object({
  ...key, turn: positive, speaker, targetLength: count, keptTurns: measured, omittedTurns: measured,
  deadlineMs: count, elapsedMs: measured, firstAttemptOk: flag, finalOk: flag, acceptedAttempt: nullable(attempt),
  repairSkipped: one(null, "not_eligible", "insufficient_time", "disabled"), finalStage: failureStage, finalCode: failure,
  acceptedUnits: measured, coveredLength: measured, missingLength: measured, overlapLength: measured,
  fallback: one(null, "whole_utterance_guard", "unassessed", "none"),
  publishedStatus: one(null, "running", "assessed", "unassessed"), logicalAttempts: measured,
  rejectedAttempt: nullable(attempt), rejection: abort,
} satisfies Schema<ComboExtraction>);
const request = object({
  seq: positive, stage, page: measured, bytes: count, equal: flag,
} satisfies Schema<ComboRequest>);
const checks = {
  cell,
  extraction: (value: unknown) => {
    if (!extraction(value)) return false;
    const row = value as ComboExtraction;
    return (row.phase === "local_extraction") === (row.speaker === "human");
  },
  quote: object({
    turn: positive, speaker, quoteId: id, start: count, end: count,
    kind: one("semantic_unit", "whole_utterance_guard"), source: one(null, "terra", "fallback_whole"),
    accepted: flag, presented: flag, selected: flag,
  } satisfies Schema<ComboQuote>),
  attempt: object({
    ...key, attempt, repairCode: one(null, "json", "shape", "copy_mismatch", "tail_missing", "boundary"),
    posts: value => list(positive)(value) && (value as number[]).length > 0,
    failureStage, code: failure, elapsedMs: count, overflowDeclared: flag, rawJsonOk: flag, exactConcat: flag,
    gapCount: measured, gapUnits: measured, unitCount: measured,
  } satisfies Schema<ComboAttempt>),
  post: object({
    seq: positive, attempt: positive, stage, httpStatus: nullable(value => count(value) && Number(value) >= 100 && Number(value) <= 599),
    modelMatched: flag, late: flag, hasFinishReason: flag, hasUsage: flag, transport: one("mock", "live"),
  } satisfies Schema<ComboPost>),
  turn: object({
    cell, turn: positive, requests: nullable(list(request)), quoteIds: ids, choiceIds: ids, planId: nullable(id),
    intervention: flag, destinationId: nullable(id), publishedEventId: nullable(id), namingBefore: ids, namingAfter: ids,
    completed: one(true, false), diagnosticAbort: abort, missingStage: nullable(stage),
  } satisfies Schema<ComboTurn>),
};

export function serializeComboRecord(kind: keyof typeof checks, record: unknown): string {
  if (typeof kind !== "string" || !Object.hasOwn(checks, kind) || !checks[kind](record)) {
    throw new TypeError("invalid_combo_record");
  }
  return JSON.stringify({ version: "v38_combo_trace_v1", kind, record });
}
