import { researchHash } from "../v2/research-profile.ts";
import type { PublicTurn, V26Runtime } from "../v26/contract.ts";
import type { QuoteRef } from "./evidence.ts";
import type { V36PrivateState, createV36TurnRuntime } from "./participant-runtime.ts";
import type { HistoryMessage } from "./terra-history-window.ts";
import type { V39Pin, V39Snapshot } from "./v39-contract.ts";

export const EXTRACTION_CONTRACT_VERSION = "ordered_partition_v1";
export const EXTRACTION_ALIGNMENT_VERSION = "internal_ws_v1";
export const CANDIDATE_SNAPSHOT_VERSION = "candidate_snapshot_v1";
export const EXTRACTION_PROMPT_VERSION = "ordered_partition_prompt_v1";
export const EXTRACTION_BOUNDARY_VERSION = "unicode_grapheme_ja_v1";
export const EXTRACTION_TRANSPORT_POLICY = "single_attempt_v1";
export const EXTRACTION_PHASES = ["local_extraction", "ai_extraction"] as const;

export const HUMAN_MAX_CHARS = 2000;
export const AI_MAX_CHARS = 12000;
export const MAX_MESSAGE_CHARS = 20000;
export const MAX_EXTRACTION_UNITS = 5;

export const EXTRACTION_DETAILED_FAILURES = [
  "deadline",
  "network", "http_error", "envelope_invalid", "refusal", "unverified_output", "empty_response", "truncated", "finish_unknown",
  "json", "duplicate_key", "invalid_wrapper",
  "shape", "empty_units", "unit_limit", "overflow_conflict", "empty_target", "input_limit", "invalid_unicode",
  "copy_mismatch", "tail_missing", "bad_boundary", "boundary_unavailable",
  "delivery_unknown", "prior_failure",
] as const;
export type ExtractionFailure = typeof EXTRACTION_DETAILED_FAILURES[number];
export type LegacyExtractionFailure = NonNullable<V36PrivateState["judgments"][number]["extractionFailure"]>;

const legacyFailures = {
  deadline: "deadline",
  network: "transport", http_error: "transport", envelope_invalid: "transport", refusal: "transport", unverified_output: "transport", empty_response: "transport", truncated: "transport", finish_unknown: "transport",
  json: "json", duplicate_key: "json", invalid_wrapper: "json",
  shape: "units", empty_units: "units", unit_limit: "units", overflow_conflict: "units", empty_target: "units", input_limit: "units", invalid_unicode: "units",
  copy_mismatch: "span", tail_missing: "span", bad_boundary: "span", boundary_unavailable: "span",
  delivery_unknown: "prior_failure", prior_failure: "prior_failure",
} satisfies Record<ExtractionFailure, LegacyExtractionFailure>;

export function toLegacyAiExtractionFailure(code: ExtractionFailure): LegacyExtractionFailure {
  return legacyFailures[code];
}

export type ExtractionPhase = typeof EXTRACTION_PHASES[number]
export type ExtractionMode = "prompt_json" | "proxy_strict"
export type ExtractionRepairCode = "json" | "shape" | "copy_mismatch" | "tail_missing" | "boundary"
export type ExtractionSpec = Readonly<{
  version: typeof EXTRACTION_CONTRACT_VERSION, mode: ExtractionMode, alignment: typeof EXTRACTION_ALIGNMENT_VERSION
  maxUnits: typeof MAX_EXTRACTION_UNITS, contextTurns: 8, contextChars: 4000, minRepairMs: 2500
  limits: Readonly<Record<ExtractionPhase, Readonly<{ totalMs: number, maxRepairs: 0 | 1 }>>>
}>
export type ExtractionInput = Readonly<{ target: PublicTurn, prefix: readonly PublicTurn[] }>
export type ExtractionRefusal = "present" | "absent" | "unknown"
export type ExtractionFinish = "stop" | "length" | "other" | null
export type ExtractionUsage = Readonly<{ inputTokens: number | null, outputTokens: number | null }>
export type ExtractionServiceTier = Readonly<{ requested: "fast" | null, served: string | null }>
export type ExtractionReceipt = Readonly<{ usage: ExtractionUsage, serviceTier: ExtractionServiceTier }>
export type ExtractionSendResult = ExtractionReceipt & (
  | { kind: "ok", postCount: 1, httpStatus: 200, model: string, finishReason: ExtractionFinish,
      refusal: ExtractionRefusal, text: string | null }
  | { kind: "http_error", postCount: 1, httpStatus: number }
  | { kind: "timeout" | "aborted", postCount: 0, httpStatus: null }
  | { kind: "network" | "timeout" | "aborted", postCount: 1, httpStatus: number | null }
  | { kind: "envelope_invalid" | "model_mismatch", postCount: 1, httpStatus: 200 }
)

export type ExtractionSendOptions = Readonly<{
  phase: ExtractionPhase, deadlineAt: number, timeoutMs: number, signal: AbortSignal, singleAttempt: true
  /** client.mjs で拒否表示がない場合、既定 false は unknown、非拒否を保証する経路だけ true で absent。 */
  refusalReported?: boolean
}>
export type ExtractionSendOnce = (messages: readonly HistoryMessage[], options: ExtractionSendOptions) => Promise<ExtractionSendResult>

export type CandidateHumanUnit = QuoteRef & Readonly<{
  speaker: "human", kind: "semantic_unit" | "whole_utterance_guard"
  source: "terra" | "fallback_whole"
}>
export type CandidateWireUnit = Readonly<Pick<CandidateHumanUnit, "id" | "kind"> & { source?: never }>
export type CandidateFlight = Omit<NonNullable<V36PrivateState["inFlightTurn"]>, "semanticUnits">
  & { semanticUnits: readonly CandidateHumanUnit[]; visualCalls?: Readonly<Record<string, string>> }
export type CandidateState = Omit<V36PrivateState, "inFlightTurn">
  & { inFlightTurn: CandidateFlight | null }
export type CandidateSnapshot = Readonly<{ version: typeof CANDIDATE_SNAPSHOT_VERSION, profileSha256: string, state: CandidateState }>
// The state lives once in queueState.privateState. Never synthesize a header on restore.
export function v39SnapshotHeader({ version, profileSha256 }: CandidateSnapshot): V39Snapshot {
  return { version, profileSha256 };
}
export function savedV39Snapshot(header: unknown, state: CandidateState, pin: V39Pin): CandidateSnapshot {
  const saved = header as Partial<V39Snapshot> | null;
  if (!saved || Object.getPrototypeOf(saved) !== Object.prototype || Reflect.ownKeys(saved).length !== 2 ||
      !Object.hasOwn(saved, "version") || !Object.hasOwn(saved, "profileSha256") ||
      saved.version !== CANDIDATE_SNAPSHOT_VERSION || saved.profileSha256 !== pin.profileSha256) {
    throw new TypeError("invalid_v39_snapshot");
  }
  return { version: saved.version, profileSha256: saved.profileSha256, state };
}

export type CandidatePublishedEvidence = NonNullable<V36PrivateState["pendingEvidence"]>
export type ExtractionDiagnostic = Readonly<{ eventId: string, requestSeq: number, stats: ExtractionStats }>
type LegacyOptions = Parameters<typeof createV36TurnRuntime>[0]
export type CandidateTurnRuntimeOptions = Omit<LegacyOptions,
  "profileSha256" | "participantDialogueProfile" | "onPersistInFlight"> & {
  /** 送信器と共通の単調時計。既定は () => performance.now()。 */
  now?: () => number
  spec: ExtractionSpec, baseProfileSha256: string, sendOnce: ExtractionSendOnce
  onPersistInFlight: (snapshot: CandidateSnapshot) => Promise<void>
  onAiExtractionDiagnostic?: (record: ExtractionDiagnostic) => void
  onHumanExtractionDiagnostic?: (record: ExtractionDiagnostic) => void
}
export type CandidateTurnRuntime = Omit<V26Runtime, "completeDeferredAiExtraction"> & {
  readonly profileSha256: string
  snapshot(state: CandidateState): CandidateSnapshot
  clearInFlight(): void
  restorePrivateState(snapshot: CandidateSnapshot, events: readonly unknown[], memoSha256: string): CandidateState
  completeDeferredAiExtraction(state: unknown, events: readonly unknown[], research: unknown,
    signal?: AbortSignal): Promise<CandidateState>
}

export type ExtractionResult =
  | { ok: true, quotes: readonly QuoteRef[], stats: ExtractionStats }
  | { ok: false, code: ExtractionFailure, stats: ExtractionStats }

export type BuiltExtractionMessages =
  | { ok: true, messages: readonly HistoryMessage[], context: readonly PublicTurn[] }
  | { ok: false, code: "empty_target" | "invalid_unicode" | "input_limit" }
export type EnvelopeResult = Readonly<{ fenceSeen: boolean, fenceStripped: boolean, rawJsonOk: boolean }> & (
  | { ok: true, value: unknown }
  | { ok: false, syntaxCode: "json" | "duplicate_key" | "invalid_wrapper" }
)
export type CheckedShape =
  | { ok: true, units: readonly string[] }
  | { ok: false, hasContractKey: false, code: "shape" }
  | { ok: false, hasContractKey: true, code: "shape" | "empty_units" | "unit_limit" | "overflow_conflict" }
export type CheckedPartition =
  | { ok: true, quotes: readonly QuoteRef[], gapCount: number, gapUnits: number }
  | { ok: false, code: "copy_mismatch" | "tail_missing" | "bad_boundary" | "boundary_unavailable" }

export type ExtractionFailureStage = "preflight" | "transport" | "envelope" | "syntax" | "shape" | "alignment" | "recovery"
export type ExtractionAttemptStats = Readonly<{
  attempt: 1 | 2, repairCode: ExtractionRepairCode | null, elapsedMs: number
  httpStatus: number | null, postCount: 1, usage: ExtractionUsage, serviceTier: ExtractionServiceTier
  finishReason: ExtractionFinish, refusal: ExtractionRefusal | null, rawJsonOk: boolean | null
  syntaxCode: "json" | "duplicate_key" | "invalid_wrapper" | null
  fenceSeen: boolean | null, fenceStripped: boolean | null, exactConcat: boolean | null
  gapCount: number | null, gapUnits: number | null, unitCount: number | null
  wholeOnly: boolean | null, contextOnlyCopy: boolean | null
  strictLocalOk: boolean | null, ok: boolean, code: ExtractionFailure | null, failureStage: ExtractionFailureStage | null
}>
export type ExtractionStats = Readonly<{
  phase: ExtractionPhase, mode: ExtractionMode, targetLength: number, keptTurns: number | null, omittedTurns: number | null
  attempts: readonly ExtractionAttemptStats[], totalMs: number, firstAttemptOk: boolean | null
  repairAttempted: boolean, repairedOk: boolean | null, finalOk: boolean
  acceptedAttempt: 1 | 2 | null, finalCode: ExtractionFailure | null, finalStage: ExtractionFailureStage | null
  repairSkipped: "not_eligible" | "insufficient_time" | "disabled" | null
}>

export type ExtractionPorts = Readonly<{
  build: (input: ExtractionInput, spec: ExtractionSpec, repair?: ExtractionRepairCode) => BuiltExtractionMessages
  decode: (raw: string, mode: ExtractionMode) => EnvelopeResult
  shape: (value: unknown) => CheckedShape
  align: (target: PublicTurn, units: readonly string[]) => CheckedPartition
  now: () => number
}>

/** 送信結果の model_mismatch と aborted はそれぞれ model_mismatch と AbortError を送出し、{ ok: false } に変換しない。 */
export type RunExtraction = (input: ExtractionInput, spec: ExtractionSpec, send: ExtractionSendOnce,
  signal?: AbortSignal) => Promise<ExtractionResult>
export type CreateExtractionRunner = (ports: ExtractionPorts) => RunExtraction
export type CreateCandidateTurnRuntime = (options: CandidateTurnRuntimeOptions) => CandidateTurnRuntime

export const MAC_CANDIDATE_EXTRACTION_SPEC: ExtractionSpec = {
  version: EXTRACTION_CONTRACT_VERSION,
  mode: "prompt_json",
  alignment: EXTRACTION_ALIGNMENT_VERSION,
  maxUnits: MAX_EXTRACTION_UNITS,
  contextTurns: 8,
  contextChars: 4000,
  minRepairMs: 2500,
  limits: {
    local_extraction: { totalMs: 10_000, maxRepairs: 1 },
    ai_extraction: { totalMs: 45_000, maxRepairs: 0 },
  },
};

export function isValidExtractionSpec(spec: ExtractionSpec): boolean {
  const human = spec?.limits?.local_extraction;
  const ai = spec?.limits?.ai_extraction;
  return spec?.version === EXTRACTION_CONTRACT_VERSION &&
    (spec.mode === "prompt_json" || spec.mode === "proxy_strict") &&
    spec.alignment === EXTRACTION_ALIGNMENT_VERSION && spec.maxUnits === MAX_EXTRACTION_UNITS &&
    spec.contextTurns === 8 && spec.contextChars === 4000 && spec.minRepairMs === 2500 &&
    Number.isSafeInteger(human?.totalMs) && human.totalMs > 0 &&
    (human.maxRepairs === 0 || human.maxRepairs === 1) &&
    Number.isSafeInteger(ai?.totalMs) && ai.totalMs > 0 && ai.maxRepairs === 0;
}

export const ORDERED_PARTITION_V1_SCHEMA = {
  type: "object",
  properties: {
    overflow: { type: "boolean" },
    units: { type: "array", items: { type: "string" } },
  },
  required: ["overflow", "units"],
  additionalProperties: false,
} as const;

export const ORDERED_PARTITION_V1_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: { name: EXTRACTION_CONTRACT_VERSION, strict: true, schema: ORDERED_PARTITION_V1_SCHEMA },
} as const;

export function candidateExtractionProfileHash(baseProfileSha256: string, spec: ExtractionSpec): string {
  return researchHash({
    baseProfileSha256, spec, schemaHash: researchHash(ORDERED_PARTITION_V1_SCHEMA),
    promptVersion: EXTRACTION_PROMPT_VERSION, transportPolicy: EXTRACTION_TRANSPORT_POLICY,
    boundaryVersion: EXTRACTION_BOUNDARY_VERSION,
  });
}

export function isWellFormedUtf16(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0xd800 || code > 0xdfff) continue;
    if (code >= 0xdc00 || ++i === text.length) return false;
    const low = text.charCodeAt(i);
    if (low < 0xdc00 || low > 0xdfff) return false;
  }
  return true;
}

function isJsonSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

export function stripRfc8259Whitespace(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isJsonSpace(text.charCodeAt(start))) start++;
  while (end > start && isJsonSpace(text.charCodeAt(end - 1))) end--;
  return text.slice(start, end);
}

export function isInternalGapChar(codeUnit: number): boolean {
  return codeUnit === 0x3000 || isJsonSpace(codeUnit);
}

export function isBlankUnitText(text: string): boolean {
  return !text.trim() || /^[\p{White_Space}\uFEFF]*$/u.test(text);
}
