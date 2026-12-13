import type { ExtractionReceipt, ExtractionSendOptions, ExtractionSendResult } from "./extraction-contract.ts";
import type { HistoryMessage } from "./terra-history-window.ts";

export type ExtractionClientConfig = Readonly<{
  apiKey: string;
  baseUrl: string;
  model?: string;
  purpose?: string;
  timeoutMs?: number;
  maxCompletionTokens?: number;
}>;

export type ExtractionCompleteOnceOptions = ExtractionSendOptions & Readonly<{
  expectedModel?: string;
  now?: () => number;
  requestedServiceTier?: "fast" | null;
}>;

function cancelOnceBody(response: Response | undefined) {
  try { response?.body?.cancel?.().catch(() => {}); }
  catch { /* Best effort only, including synchronous failures from adapters. */ }
}

function onceEnvelope(raw: string, options: ExtractionCompleteOnceOptions, empty: ExtractionReceipt): ExtractionSendResult {
  const base = { postCount: 1, httpStatus: 200 } as const;
  const invalid = { ...base, kind: "envelope_invalid" as const, ...empty };
  let data: unknown;
  try { data = JSON.parse(raw); }
  catch { return invalid; }
  const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!record(data) || typeof data.model !== "string" || !data.model.trim()) return invalid;
  if (options.expectedModel != null && data.model !== options.expectedModel) {
    return { ...base, kind: "model_mismatch", ...empty };
  }

  const tokens = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const tier = record(data.serviceTier) ? data.serviceTier : null;
  const usage = record(data.usage) ? data.usage : null;
  const served = tier?.served ?? data.service_tier;
  const receipt: ExtractionReceipt = {
    usage: { inputTokens: tokens(usage?.prompt_tokens), outputTokens: tokens(usage?.completion_tokens) },
    serviceTier: {
      requested: tier?.requested === "fast" ? "fast" : empty.serviceTier.requested,
      served: typeof served === "string" && /^[a-z_]{1,32}$/u.test(served) ? served : null,
    },
  };
  const malformed = { ...invalid, ...receipt };
  const choice = Array.isArray(data.choices) && data.choices[0];
  if (!record(choice) || !record(choice.message)) return malformed;
  const { content, refusal } = choice.message;
  const refused = refusal != null || (Array.isArray(content) &&
    content.some(part => record(part) && part.type === "refusal"));
  const finish = choice.finish_reason;
  const finishReason = finish === "stop" || finish === "length" ? finish :
    typeof finish === "string" && finish.length ? "other" : null;
  const ok = { ...base, ...receipt, kind: "ok", model: data.model, finishReason } as const;
  if (refused) return { ...ok, refusal: "present", text: null };

  let text: string | null;
  if (Array.isArray(content)) {
    if (!content.every(part => record(part) && part.type === "text" && typeof part.text === "string")) return malformed;
    text = content.map(part => part.text).join("");
  } else if (content == null || typeof content === "string") text = content ?? null;
  else return malformed;
  return { ...ok, refusal: options.refusalReported === true ? "absent" : "unknown", text };
}

export function createExtractionClient(config: ExtractionClientConfig, fetchImpl: typeof fetch = globalThis.fetch) {
  if (!config?.apiKey || !(config?.model || config?.purpose) || !config?.baseUrl) {
    throw new Error("A configured API key, model, and base URL are required");
  }
  if (typeof fetchImpl !== "function") throw new Error("fetch implementation is required");
  const endpoint = new URL(config.baseUrl.replace(/\/+$/, "") + "/chat/completions");

  return {
    async completeOnce(messages: readonly HistoryMessage[], options: ExtractionCompleteOnceOptions): Promise<ExtractionSendResult> {
      if (!Array.isArray(messages) || !messages.length) throw new Error("At least one chat message is required");
      if (options?.singleAttempt !== true) throw new Error("singleAttempt required");
      const { signal, now = () => performance.now() } = options;
      const empty: ExtractionReceipt = {
        usage: { inputTokens: null, outputTokens: null },
        serviceTier: { requested: options.requestedServiceTier === "fast" ? "fast" : null, served: null },
      };
      const unsent = { ...empty, postCount: 0, httpStatus: null } as const;
      if (signal?.aborted) return { ...unsent, kind: "aborted" };
      const remaining = Math.floor(options.deadlineAt - now());
      if (!Number.isSafeInteger(remaining) || remaining < 1 || !Number.isFinite(options.timeoutMs)) {
        return { ...unsent, kind: "timeout" };
      }
      const timeout = Math.min(remaining, Math.floor(options.timeoutMs), config.timeoutMs ?? 45000);
      if (!Number.isSafeInteger(timeout) || timeout < 1) return { ...unsent, kind: "timeout" };
      const body = JSON.stringify({
        ...(config.purpose ? { purpose: config.purpose } : { model: config.model }), messages,
        ...(config.maxCompletionTokens !== undefined ? { max_completion_tokens: config.maxCompletionTokens } : {}),
      });
      const controller = new AbortController();
      const onParentAbort = () => controller.abort(signal.reason);
      const timer = setTimeout(() => controller.abort(new Error("timeout")), timeout);
      const deadlineOrAbort = new Promise<never>((_, reject) => controller.signal.addEventListener("abort",
        () => reject(controller.signal.reason), { once: true }));
      // A fetch adapter can abort and throw synchronously before Promise.race attaches.
      deadlineOrAbort.catch(() => {});
      signal?.addEventListener("abort", onParentAbort, { once: true });
      let response: Response | undefined;
      try {
        if (signal?.aborted) return { ...unsent, kind: "aborted" };
        response = await Promise.race([fetchImpl(endpoint, {
          method: "POST", headers: { Authorization: "Bearer " + config.apiKey, "Content-Type": "application/json" },
          body, signal: controller.signal, redirect: "error",
        }), deadlineOrAbort]);
        controller.signal.throwIfAborted();
        if (response.status !== 200) {
          cancelOnceBody(response);
          return { ...empty, kind: "http_error", postCount: 1, httpStatus: response.status };
        }
        const raw = await Promise.race([response.text(), deadlineOrAbort]);
        controller.signal.throwIfAborted();
        return onceEnvelope(raw, options, empty);
      } catch {
        if (controller.signal.aborted) cancelOnceBody(response);
        const kind = signal?.aborted ? "aborted" : controller.signal.aborted ? "timeout" : "network";
        return { ...empty, kind, postCount: 1, httpStatus: response?.status ?? null };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onParentAbort);
      }
    },
  };
}
