import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { V40_SELECTION_INSTRUCTIONS, V40_VISUAL_INSTRUCTIONS } from '../../jev-strategy-trial/visual-decision.ts';
import type { VisualDecisionRequest } from '../../jev-strategy-trial/visual-contract.ts';

export type ValidationChatRequest = Readonly<{
  messages: readonly unknown[];
  response_format?: unknown;
}>;
export type ValidationCallOptions = Readonly<{
  phase: string;
  stage?: VisualDecisionRequest['stage'];
  transportPhase?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}>;
export type ValidationProxy = Readonly<{
  participantUsagePolicyV3(): Promise<unknown>;
  participantUsageGeneration(payload: unknown, expectedModel: string, tier?: unknown): Promise<{ status: number; data: unknown }>;
}>;
export type CallRecord = Readonly<{
  event: 'start' | 'settle';
  seq: number;
  phase: string;
  stage: string;
  transportPhase: string;
  requestSha256: string;
  textChars: number;
  imageCount: number;
  structuredRequested: boolean;
  formatApplied: 'prompt_json';
  status?: number | null;
  elapsedMs?: number;
  error?: string | null;
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  serviceTier?: { requested: 'fast' | null; served: string | null };
}>;
export type ValidationChatReply = Readonly<{
  text: string;
  model: string;
  finishReason: string | null;
  usage: { inputTokens: number | null; outputTokens: number | null };
  serviceTier: { requested: 'fast' | null; served: string | null };
}>;

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const label = (value: unknown): string | null => typeof value === 'string' && /^[a-z_]{1,40}$/u.test(value) ? value : null;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const safeError = (value: unknown) => value instanceof ValidationTransportError ? value.code : 'transport';

export class ValidationTransportError extends Error {
  code: string;
  constructor(code: string) { super('v40_validation_' + code); this.name = 'ValidationTransportError'; this.code = code; }
}

// Runtime and Worker expose a shared visual_decision phase. Identify the fixed
// instruction, independently of the image count that diagnostics must check.
export function visualStage(messages: readonly unknown[]): VisualDecisionRequest['stage'] {
  const first = object(messages[0]);
  if (first?.role === 'system' && first.content === V40_VISUAL_INSTRUCTIONS) return 'recognition';
  if (first?.role === 'system' && first.content === V40_SELECTION_INSTRUCTIONS) return 'selection';
  throw new ValidationTransportError('unknown_visual_stage');
}

export function stageTimings(rows: readonly CallRecord[]) {
  return ['recognition', 'selection', 'generation'].map(stage => {
    const calls = rows.filter(r => r.event === 'settle' && r.stage === stage);
    const times = calls.map(r => r.elapsedMs!).sort((a, b) => a - b);
    const mid = Math.floor(times.length / 2);
    const tokens = (key: 'inputTokens' | 'outputTokens') => calls.some(c => c[key] == null)
      ? null : calls.reduce((sum, c) => sum + c[key]!, 0);
    return { phase: stage === 'generation' ? stage : 'visual_decision', stage, count: calls.length,
      inputTokens: tokens('inputTokens'), outputTokens: tokens('outputTokens'),
      meanMs: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null,
      medianMs: !times.length ? null : times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2,
      maxMs: times.at(-1) ?? null, errors: calls.filter(r => r.error).length };
  });
}

function requestShape(request: ValidationChatRequest) {
  if (!Array.isArray(request.messages) || !request.messages.length) throw new ValidationTransportError('request');
  let textChars = 0, imageCount = 0;
  for (const raw of request.messages) {
    const message = object(raw);
    if (!message || !['system', 'user', 'assistant'].includes(String(message.role))) throw new ValidationTransportError('request');
    if (typeof message.content === 'string') { textChars += message.content.length; continue; }
    if (!Array.isArray(message.content)) throw new ValidationTransportError('request');
    for (const rawPart of message.content) {
      const part = object(rawPart);
      if (part?.type === 'text' && typeof part.text === 'string') textChars += part.text.length;
      else if (part?.type === 'image_url' && typeof object(part.image_url)?.url === 'string') imageCount++;
      else throw new ValidationTransportError('request');
    }
  }
  return { textChars, imageCount };
}

/** One RPC equals at most one upstream generation. No hidden retries; every attempt reserves the diagnostic budget first. */
export function createValidationTransport({ proxy, expectedModel, maxCalls = 600, tokenLimits, record = () => {} }: {
  proxy: ValidationProxy;
  expectedModel: string;
  maxCalls?: number;
  tokenLimits?: { input: number; output: number };
  record?: (row: CallRecord) => void;
}) {
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 1 || maxCalls >= 10_000 ||
      tokenLimits && [tokenLimits.input, tokenLimits.output].some(n => !Number.isSafeInteger(n) || n < 1) ||
      !/^[a-zA-Z0-9._:/-]{1,128}$/u.test(expectedModel)) throw new ValidationTransportError('configuration');
  let calls = 0;
  let stopped: string | null = null;
  const failedRequests = new Set<string>();
  const pending = new Set<Promise<unknown>>();
  const totals = { inputTokens: 0, outputTokens: 0, unknownUsage: 0 };
  async function complete(request: ValidationChatRequest, options: ValidationCallOptions): Promise<ValidationChatReply> {
    const phase = label(options.phase), transportPhase = label(options.transportPhase ?? options.phase);
    const timeoutMs = options.timeoutMs ?? 90_000;
    if (!phase || !transportPhase || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new ValidationTransportError('configuration');
    if (options.signal?.aborted) throw new ValidationTransportError('aborted');
    if (stopped) throw new ValidationTransportError(stopped);
    if (calls >= maxCalls) throw new ValidationTransportError('budget');
    const shape = requestShape(request);
    // Limited runs are serial. Reserve UTF-8 bytes plus framing and image
    // headroom for the synthetic board before dispatch. Usage is measured on settlement.
    if (tokenLimits) {
      if (pending.size) throw new ValidationTransportError('concurrent_budget');
      const reserve = Buffer.byteLength(JSON.stringify(request.messages)) + 64 * (request.messages.length + 1) + 4096 * shape.imageCount;
      if (totals.inputTokens + reserve > tokenLimits.input) {
        stopped = 'input_budget';
        throw new ValidationTransportError(stopped);
      }
    }
    // The deployed participant RPC ignores arbitrary response_format. Keep the JSON schema in the prompt and report that fact.
    const payload = { purpose: 'dialogue_turn', messages: request.messages };
    const requestSha256 = digest(payload);
    if (failedRequests.has(requestSha256)) throw new ValidationTransportError('previous_failure');
    const remaining = tokenLimits ? tokenLimits.output - totals.outputTokens : null;
    const bounded = remaining !== null && remaining < 8192 ? { ...payload, max_completion_tokens: remaining } : payload;
    const seq = calls + 1;
    const common = { seq, phase, stage: options.stage ?? phase, transportPhase, requestSha256: bounded === payload ? requestSha256 : digest(bounded), ...shape,
      structuredRequested: request.response_format !== undefined, formatApplied: 'prompt_json' as const };
    record({ event: 'start', ...common });
    calls++;
    const started = performance.now();
    let status: number | null = null, model: string | null = null, error: string | null = null;
    let inputTokens: number | null = null, outputTokens: number | null = null;
    let serviceTier: ValidationChatReply['serviceTier'] = { requested: null, served: null };
    let timer: ReturnType<typeof setTimeout>;
    let abort: () => void = () => {};
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ValidationTransportError('deadline')), timeoutMs);
      abort = () => reject(new ValidationTransportError('aborted'));
      options.signal?.addEventListener('abort', abort, { once: true });
    });
    const rpc = Promise.resolve().then(() => proxy.participantUsageGeneration(bounded, expectedModel,
      { policy: 'terra_tier_pre_publication_fast_v1', phase: transportPhase }));
    pending.add(rpc);
    void rpc.finally(() => pending.delete(rpc)).catch(() => {});
    try {
      const result = await Promise.race([rpc, timeout]);
      status = result.status;
      const data = object(result.data), tier = object(data?.serviceTier), usage = object(data?.usage);
      serviceTier = { requested: tier?.requested === 'fast' ? 'fast' : null, served: label(tier?.served) };
      inputTokens = count(usage?.prompt_tokens); outputTokens = count(usage?.completion_tokens);
      model = typeof data?.model === 'string' && /^[a-zA-Z0-9._:/-]{1,128}$/u.test(data.model) ? data.model : null;
      if (status !== 200) throw new ValidationTransportError('http_' + String(status));
      if (model !== expectedModel) throw new ValidationTransportError('model');
      const choice = Array.isArray(data?.choices) ? object(data.choices[0]) : null;
      const message = object(choice?.message);
      const content = message?.content;
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => {
        const item = object(part); return item?.type === 'text' && typeof item.text === 'string' ? item.text : '';
      }).join('') : '';
      if (!text.trim()) throw new ValidationTransportError('empty');
      return { text, model, finishReason: label(choice?.finish_reason), usage: { inputTokens, outputTokens }, serviceTier };
    } catch (cause) {
      error = safeError(cause);
      throw new ValidationTransportError(error);
    } finally {
      clearTimeout(timer!);
      options.signal?.removeEventListener('abort', abort);
      if (inputTokens === null || outputTokens === null) totals.unknownUsage++;
      totals.inputTokens += inputTokens ?? 0; totals.outputTokens += outputTokens ?? 0;
      if (tokenLimits) {
        if (error) failedRequests.add(requestSha256);
        if (totals.unknownUsage) stopped = error ?? 'unknown_usage';
        else if (totals.inputTokens >= tokenLimits.input) stopped = 'input_budget';
        else if (totals.outputTokens >= tokenLimits.output) stopped = 'output_budget';
        else if (calls >= maxCalls) stopped = 'budget';
      }
      record({ event: 'settle', ...common, status, elapsedMs: Math.round(performance.now() - started), error,
        model, inputTokens, outputTokens, serviceTier });
    }
  }
  return { complete, get calls() { return calls; }, get usage() { return { ...totals }; }, get stopped() { return stopped; },
    async flush() { await Promise.allSettled([...pending]); } };
}

/** A diagnostic-only remote binding; no participant storage, reception or deployed app is created. */
export async function openRemoteValidationProxy(outDir: string) {
  const dir = resolve(outDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const configPath = join(dir, 'wrangler-validation.json');
  writeFileSync(configPath, JSON.stringify({ name: 'dg-v40-local-validation', compatibility_date: '2026-10-01',
    workers_dev: false, services: [{ binding: 'VALIDATION_PROXY', service: 'dialogue-grounding-ai-proxy',
      entrypoint: 'InternalParticipantProxy', remote: true }] }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const { getPlatformProxy } = await import('wrangler');
  const platform = await getPlatformProxy<{ VALIDATION_PROXY: ValidationProxy }>({ configPath, persist: false, remoteBindings: true, envFiles: [] });
  try {
    const pin = object(await platform.env.VALIDATION_PROXY.participantUsagePolicyV3());
    if (pin?.schemaVersion !== 'participant_model_pin_v3' || typeof pin.terraModelId !== 'string' ||
        !/^[a-zA-Z0-9._:/-]{1,128}$/u.test(pin.terraModelId)) throw new ValidationTransportError('policy');
    return { proxy: platform.env.VALIDATION_PROXY, model: pin.terraModelId, dispose: () => platform.dispose() };
  } catch (cause) { await platform.dispose(); throw new ValidationTransportError(safeError(cause)); }
}
