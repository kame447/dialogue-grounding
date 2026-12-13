import { isBlankUnitText, isValidExtractionSpec, stripRfc8259Whitespace } from "./extraction-contract.ts";
import type {
  BuiltExtractionMessages, CreateExtractionRunner, ExtractionAttemptStats, ExtractionFailure,
  ExtractionFailureStage, ExtractionInput, ExtractionPhase, ExtractionPorts, ExtractionRepairCode,
  ExtractionResult, ExtractionSendOnce, ExtractionSendOptions, ExtractionSendResult, ExtractionSpec, ExtractionStats,
} from "./extraction-contract.ts";

type ClientOptions = Readonly<{
  expectedModel: string, now?: () => number, refusalReported?: boolean, requestedServiceTier?: "fast" | null
}>;
type Client = {
  completeOnce(messages: Parameters<ExtractionSendOnce>[0], options: ExtractionSendOptions & ClientOptions):
    Promise<ExtractionSendResult>
};

export function createClientExtractionSendOnce(client: Client, {
  expectedModel, now = () => performance.now(), refusalReported = false, requestedServiceTier = null,
}: ClientOptions): ExtractionSendOnce {
  return (messages, options) => client.completeOnce(messages, {
    ...options, expectedModel, now, refusalReported, requestedServiceTier,
  });
}

type Attempt = { -readonly [K in keyof ExtractionAttemptStats]: ExtractionAttemptStats[K] };
type Built = Extract<BuiltExtractionMessages, { ok: true }>;
type Posted = Extract<ExtractionSendResult, { postCount: 1 }>;

function contextCopy(value: unknown, input: ExtractionInput, context: Built["context"]) {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, "units")) return null;
  const { units } = value as { units: unknown };
  return Array.isArray(units) ? units.some(unit =>
    typeof unit === "string" && !isBlankUnitText(unit) && !input.target.text.includes(unit) &&
    context.some(turn => turn.text.includes(unit))) : null;
}

function evaluate(result: Posted, row: Attempt, ports: ExtractionPorts, input: ExtractionInput,
  spec: ExtractionSpec, context: Built["context"], signal: AbortSignal, deadlineAt: number) {
  function fail(code: ExtractionFailure, stage: ExtractionFailureStage, repair: ExtractionRepairCode | null = null) {
    row.code = code;
    row.failureStage = stage;
    return { ok: false as const, code, stage, repair };
  }
  if (result.kind === "model_mismatch") throw Object.assign(new Error("model_mismatch"), { code: "model_mismatch" });
  if (result.kind === "aborted") throw new DOMException("Aborted", "AbortError");
  if (result.kind === "timeout") return fail("deadline", "transport");
  if (result.kind === "network" || result.kind === "http_error") return fail(result.kind, "transport");
  if (result.kind !== "ok") return fail("envelope_invalid", "envelope");

  const { refusal, finishReason, text } = result;
  row.refusal = refusal;
  row.finishReason = finishReason;
  if (refusal === "present") return fail("refusal", "envelope");
  if (finishReason === "length") return fail("truncated", "envelope");
  if (finishReason !== "stop") return fail("finish_unknown", "envelope");
  if (text === null || !stripRfc8259Whitespace(text)) return fail("empty_response", "envelope");

  const env = ports.decode(text, spec.mode);
  row.rawJsonOk = env.rawJsonOk;
  row.fenceSeen = env.fenceSeen;
  row.fenceStripped = env.fenceStripped;
  row.strictLocalOk = false;
  row.unitCount = 0;
  if (!env.ok) {
    row.syntaxCode = env.syntaxCode;
    return refusal === "unknown" ? fail("unverified_output", "syntax") : fail(env.syntaxCode, "syntax", "json");
  }
  const shaped = ports.shape(env.value);
  row.contextOnlyCopy = contextCopy(env.value, input, context);
  if (!shaped.ok) {
    if (!shaped.hasContractKey) return fail(refusal === "unknown" ? "unverified_output" : "shape", "shape");
    return fail(shaped.code, "shape", shaped.code === "shape" || shaped.code === "empty_units" ? "shape" : null);
  }
  row.exactConcat = shaped.units.join("") === input.target.text;
  const aligned = ports.align(input.target, shaped.units);
  if (!aligned.ok) {
    const repairs = { bad_boundary: "boundary", boundary_unavailable: null,
      copy_mismatch: "copy_mismatch", tail_missing: "tail_missing" } as const;
    return fail(aligned.code, "alignment", repairs[aligned.code]);
  }
  signal.throwIfAborted();
  if (ports.now() > deadlineAt) return fail("deadline", "transport");
  row.ok = true;
  row.gapCount = aligned.gapCount;
  row.gapUnits = aligned.gapUnits;
  row.unitCount = aligned.quotes.length;
  row.wholeOnly = row.unitCount === 1;
  row.strictLocalOk = env.rawJsonOk && !env.fenceSeen && !env.fenceStripped &&
    aligned.gapCount === 0 && aligned.gapUnits === 0;
  return { ok: true as const, quotes: aligned.quotes };
}

export const createExtractionRunner: CreateExtractionRunner = ports => async (
  input, spec, send, signal = new AbortController().signal,
) => {
  signal.throwIfAborted();
  if (!isValidExtractionSpec(spec)) throw new TypeError("invalid_extraction_spec");
  const { target, prefix } = input;
  if (target.speaker !== "human" && target.speaker !== "ai") throw new TypeError("invalid_speaker");
  const phase: ExtractionPhase = target.speaker === "human" ? "local_extraction" : "ai_extraction";
  const start = ports.now();
  const limits = spec.limits[phase];
  const deadlineAt = start + limits.totalMs;
  const prior = prefix.filter(turn => turn.turn < target.turn).length;
  const attempts: ExtractionAttemptStats[] = [];
  let built = ports.build(input, spec);
  const keptTurns = built.ok ? built.context.length : null;
  const omittedTurns = keptTurns === null ? null : Math.max(0, prior - keptTurns);

  function stats(finalCode: ExtractionFailure | null, finalStage: ExtractionFailureStage | null,
    repairSkipped: ExtractionStats["repairSkipped"]): ExtractionStats {
    return {
      phase, mode: spec.mode, targetLength: target.text.length, keptTurns, omittedTurns, attempts,
      totalMs: Math.max(0, ports.now() - start), firstAttemptOk: attempts[0]?.ok ?? null,
      repairAttempted: attempts.length === 2, repairedOk: attempts[1]?.ok ?? null,
      finalOk: finalCode === null, acceptedAttempt: finalCode === null ? attempts.at(-1)!.attempt : null,
      finalCode, finalStage, repairSkipped,
    };
  }
  function failure(code: ExtractionFailure, stage: ExtractionFailureStage,
    skipped: ExtractionStats["repairSkipped"] = null): ExtractionResult {
    return { ok: false, code, stats: stats(code, stage, skipped) };
  }
  if (!built.ok) return failure(built.code, "preflight");

  let repairCode: ExtractionRepairCode | null = null;
  let before = ports.now();
  let timeoutMs = Math.floor(deadlineAt - before);
  if (timeoutMs < 1) return failure("deadline", "preflight");
  for (;;) {
    signal.throwIfAborted();
    const result = await send(built.messages, { phase, deadlineAt, timeoutMs, signal, singleAttempt: true });
    if (signal.aborted || result.kind === "aborted") throw new DOMException("Aborted", "AbortError");
    if (!result.postCount) return failure("deadline", "preflight", repairCode ? "insufficient_time" : null);
    const row: Attempt = {
      attempt: repairCode ? 2 : 1, repairCode, elapsedMs: 0, postCount: 1, httpStatus: result.httpStatus,
      usage: result.usage, serviceTier: result.serviceTier, finishReason: null, refusal: null, rawJsonOk: null,
      syntaxCode: null, fenceSeen: null, fenceStripped: null, exactConcat: null, gapCount: null, gapUnits: null,
      unitCount: null, wholeOnly: null, contextOnlyCopy: null, strictLocalOk: null, ok: false, code: null, failureStage: null,
    };
    const outcome = evaluate(result, row, ports, input, spec, built.context, signal, deadlineAt);
    const after = ports.now();
    row.elapsedMs = Math.max(0, after - before);
    attempts.push(row);
    if (outcome.ok) return { ...outcome, stats: stats(null, null, null) };

    const { code, stage, repair } = outcome;
    if (repairCode) return failure(code, stage);
    if (!limits.maxRepairs) return failure(code, stage, "disabled");
    if (!repair) return failure(code, stage, "not_eligible");
    const remaining = Math.floor(deadlineAt - after);
    if (remaining < 1) return failure("deadline", "transport", "insufficient_time");
    if (remaining < spec.minRepairMs) return failure(code, stage, "insufficient_time");

    repairCode = repair;
    built = ports.build(input, spec, repairCode);
    if (!built.ok) return failure(built.code, "preflight", "not_eligible");
    before = ports.now();
    timeoutMs = Math.floor(deadlineAt - before);
    if (timeoutMs < 1) return failure("deadline", "preflight", "insufficient_time");
    if (timeoutMs < spec.minRepairMs) return failure(code, stage, "insufficient_time");
  }
};
