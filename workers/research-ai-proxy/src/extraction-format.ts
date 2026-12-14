// Layer 3b only. No production route or default network transport.
import {
  EXTRACTION_CONTRACT_VERSION, MAX_MESSAGE_CHARS, ORDERED_PARTITION_V1_RESPONSE_FORMAT,
  ORDERED_PARTITION_V1_SCHEMA, isWellFormedUtf16, stripRfc8259Whitespace,
} from '../../../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { servedServiceTier, terraServiceTierFor } from '../../../dialogue-model/runtime/web/terra-service-tier.ts';
import { verifiedParticipantUsage } from './participant-usage-fields.ts';

function freezeTree<T extends object>(value: T): Readonly<T> {
  for (const child of Object.values(value)) {
    if (child && typeof child === 'object') freezeTree(child);
  }
  return Object.freeze(value);
}

const format = ORDERED_PARTITION_V1_RESPONSE_FORMAT;
export const EXTRACTION_STRICT_RESPONSE_FORMAT = freezeTree(structuredClone({
  ...format, json_schema: { ...format.json_schema, schema: ORDERED_PARTITION_V1_SCHEMA },
} as const));

type Config = { pinnedModel: string; maxCompletionTokens: number; tierRequest?: unknown };
type Options = Omit<Config, 'maxCompletionTokens'> & {
  maxCompletionTokens?: number;
  upstreamUrl: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  onRejectedUsage?: (usage: { model: string; inputTokens: number | null; outputTokens: number | null }) => void;
  timeoutMs?: number;
  signal?: AbortSignal;
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

const speaker = (value: unknown) => value === 'human' || value === 'ai';
const text = (value: unknown): value is string => typeof value === 'string' && isWellFormedUtf16(value);

function validEnvelope(content: string) {
  let value: unknown;
  try { value = JSON.parse(content); } catch { return false; }
  // Escaped surrogates become visible only after parsing the inner JSON.
  return record(value) && Object.keys(value).length === 3 && speaker(value.targetSpeaker) &&
    text(value.targetText) && Array.isArray(value.context) && value.context.every(turn =>
      record(turn) && Object.keys(turn).length === 2 && speaker(turn.speaker) && text(turn.text));
}

function messageContent(message: unknown, role: string) {
  if (!record(message) || message.role !== role || Object.keys(message).length !== 2) return null;
  const content = message.content;
  return text(content) && content.length > 0 && content.length <= MAX_MESSAGE_CHARS ? content : null;
}

export function buildIsolatedExtractionUpstreamPayload(body: unknown, config: Config) {
  const invalid = { ok: false, status: 400, error: 'invalid_request' } as const;
  const { pinnedModel, maxCompletionTokens: limit, tierRequest } = config;
  if (!record(body) || body.extraction_contract !== EXTRACTION_CONTRACT_VERSION ||
      Object.hasOwn(body, 'initial_observation_generation') ||
      !Array.isArray(body.messages) || body.messages.length !== 2 ||
      typeof pinnedModel !== 'string' || !pinnedModel || pinnedModel.trim() !== pinnedModel ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 8192) return invalid;
  const system = messageContent(body.messages[0], 'system');
  const user = messageContent(body.messages[1], 'user');
  const tokens = Object.hasOwn(body, 'max_completion_tokens') ? body.max_completion_tokens : limit;
  if (!system || !user || !validEnvelope(user) || typeof tokens !== 'number' ||
      !Number.isSafeInteger(tokens) || tokens < 1 || tokens > limit) return invalid;

  const serviceTier = tierRequest === undefined ? null : terraServiceTierFor(tierRequest);
  const payload = {
    model: pinnedModel,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    max_completion_tokens: tokens,
    response_format: structuredClone(EXTRACTION_STRICT_RESPONSE_FORMAT),
    ...(serviceTier ? { service_tier: serviceTier } : {}),
  };
  return { ok: true, payload, serviceTier } as const;
}

function outputText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const part of value) {
    if (!record(part) || part.type !== 'text' || typeof part.text !== 'string') return null;
    parts.push(part.text);
  }
  return parts.join('');
}

function failure(status: number, error: string) {
  return { ok: false, status, error, refusal: null, usage: null, serviceTier: null } as const;
}

export async function forwardIsolatedExtractionPrototype(body: unknown, options: Options) {
  if (typeof options.fetchImpl !== 'function') throw new TypeError('fetchImpl is required');
  const { pinnedModel, tierRequest, maxCompletionTokens = 1024, signal, apiKey } = options;
  const built = buildIsolatedExtractionUpstreamPayload(body, { pinnedModel, tierRequest, maxCompletionTokens });
  if (!built.ok) return failure(built.status, built.error);

  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) return failure(502, 'upstream_unavailable');
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, options.timeoutMs ?? 30000);
  let data: unknown;
  try {
    const response = await options.fetchImpl(options.upstreamUrl, {
      method: 'POST', redirect: 'manual', signal: controller.signal,
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(built.payload),
    });
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      return response.status === 429 ? failure(429, 'upstream_rate_limited') : failure(502, 'upstream_error');
    }
    const raw = await response.text();
    try { data = JSON.parse(raw); } catch { return failure(502, 'invalid_upstream_response'); }
  } catch {
    return controller.signal.aborted && !signal?.aborted
      ? failure(504, 'upstream_timeout') : failure(502, 'upstream_unavailable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }

  if (!record(data) || data.model !== pinnedModel) return failure(502, 'model_mismatch');
  const { inputTokens, outputTokens } = verifiedParticipantUsage(pinnedModel, data.usage);
  const usage = { inputTokens, outputTokens };
  const served = servedServiceTier(data.service_tier);
  const serviceTier = { requested: built.serviceTier, served: served?.includes(apiKey) ? null : served };
  const choice = Array.isArray(data.choices) && record(data.choices[0]) ? data.choices[0] : null;
  const message = record(choice?.message) ? choice.message : null;
  const value = message?.content;
  const reason = choice?.finish_reason;
  const finishReason = reason === 'stop' || reason === 'length' ? reason : typeof reason === 'string' ? 'other' : null;
  let reported = false;
  function reportRejectedUsageOnce() {
    if (reported) return;
    reported = true;
    options.onRejectedUsage?.({ model: pinnedModel, ...usage });
  }
  function reject(status: number, error: string, refusal: 'present' | 'absent' = 'absent') {
    reportRejectedUsageOnce();
    return { ok: false, status, error, refusal, finishReason, usage, serviceTier } as const;
  }
  if (message?.refusal != null || (Array.isArray(value) && value.some(part => part?.type === 'refusal'))) {
    return reject(422, 'upstream_refusal', 'present');
  }
  if (finishReason === 'length') return reject(422, 'upstream_output_limit');
  if (finishReason !== 'stop') return reject(502, 'invalid_upstream_response');
  const content = outputText(value);
  if (!content || !stripRfc8259Whitespace(content) || !isWellFormedUtf16(content) || content.includes(apiKey)) {
    return reject(502, 'invalid_upstream_response');
  }
  return { ok: true, status: 200, model: pinnedModel, content, finishReason, refusal: 'absent', usage, serviceTier } as const;
}
