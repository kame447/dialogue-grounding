const GET_RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const GET_RETRYABLE_CODE = new Set(["network_error", "timeout"]);
const POST_RETRYABLE_STATUS = new Set([429, 503]);
const PRECONNECT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);
const MAX_RETRIES = 2;

function isPreconnectFailure(error) {
  // Fetch's generic TypeError does not prove that a POST was never delivered.
  // Keep native transport causes local; expose only the sanitized error below.
  const cause = error?.cause ?? error;
  const failures = Array.isArray(cause?.errors) ? cause.errors : [cause];
  return failures.length > 0 && failures.every((failure) => PRECONNECT_CODES.has(failure?.code));
}

export class AIConnectionError extends Error {
  constructor(code, status) {
    const suffix = status ? " (HTTP " + status + ")" : "";
    super("AI connection failed: " + code + suffix);
    this.name = "AIConnectionError";
    this.code = code;
    this.status = status ?? null;
    this.retryCount = 0;
  }
}

export function responseText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text).join("");
  }
  return "";
}

function cancelOnceBody(response) {
  try { response?.body?.cancel?.().catch(() => {}); }
  catch { /* Best effort only, including synchronous failures from adapters. */ }
}

function onceEnvelope(raw, options, empty) {
  const base = { postCount: 1, httpStatus: 200 };
  const invalid = { ...base, kind: "envelope_invalid", ...empty };
  let data;
  try { data = JSON.parse(raw); }
  catch { return invalid; }
  const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!record(data) || typeof data.model !== "string" || !data.model.trim()) return invalid;
  if (options.expectedModel != null && data.model !== options.expectedModel) {
    return { ...base, kind: "model_mismatch", ...empty };
  }

  const tokens = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const served = data.serviceTier?.served ?? data.service_tier;
  const receipt = {
    usage: { inputTokens: tokens(data.usage?.prompt_tokens), outputTokens: tokens(data.usage?.completion_tokens) },
    serviceTier: {
      requested: data.serviceTier?.requested === "fast" ? "fast" : empty.serviceTier.requested,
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
  const ok = { ...base, ...receipt, kind: "ok", model: data.model, finishReason };
  if (refused) return { ...ok, refusal: "present", text: null };

  let text = content ?? null;
  if (Array.isArray(content)) {
    if (!content.every(part => record(part) && part.type === "text" && typeof part.text === "string")) return malformed;
    text = content.map(part => part.text).join("");
  } else if (text !== null && typeof text !== "string") return malformed;
  return { ...ok, refusal: options.refusalReported === true ? "absent" : "unknown", text };
}

export function createChatClient(config, fetchImpl = globalThis.fetch, {
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!config?.apiKey || !(config?.model || config?.purpose) || !config?.baseUrl) {
    throw new Error("A configured API key, model, and base URL are required");
  }
  if (typeof fetchImpl !== "function") throw new Error("fetch implementation is required");
  const endpoint = new URL(config.baseUrl.replace(/\/+$/, "") + "/chat/completions");

  async function request(url, options, timeoutMs, readResponse, httpCode) {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      // Enforce the deadline even when fetchImpl ignores the signal (e.g. a
      // Durable Object service-binding RPC adapter).
      const aborted = new Promise((_resolve, reject) => controller.signal.addEventListener("abort",
        () => reject(new AIConnectionError("timeout")), { once: true }));
      aborted.catch(() => {});
      let failure;
      let responseReceived = false;
      let retryAllowed = false;
      try {
        const response = await Promise.race([fetchImpl(url, { ...options, signal: controller.signal }), aborted]);
        responseReceived = true;
        if (!response.ok) {
          // Dispose of the body without inspecting or exposing an upstream echo.
          await response.body?.cancel().catch(() => {});
          throw new AIConnectionError(httpCode, response.status);
        }
        let data;
        try { data = await Promise.race([response.json(), aborted]); }
        catch (error) {
          if (controller.signal.aborted) throw new AIConnectionError("timeout");
          throw new AIConnectionError(error instanceof SyntaxError ? "invalid_json" : "network_error");
        }
        return { ...readResponse(data), retryCount: attempt, timeoutMs };
      } catch (error) {
        failure = controller.signal.aborted ? new AIConnectionError("timeout") :
          error instanceof AIConnectionError ? error : new AIConnectionError("network_error");
        failure.retryCount = attempt;
        failure.timeoutMs = timeoutMs;
        // No response headers arrived (callers may choose a bounded replay).
        failure.preResponse = !responseReceived;
        // A gateway error, abort, reset or unreadable response can follow a
        // completed, billable generation. Never replay that POST automatically.
        retryAllowed = options.method === "POST"
          ? POST_RETRYABLE_STATUS.has(failure.status) ||
            (!responseReceived && !controller.signal.aborted && isPreconnectFailure(error))
          : GET_RETRYABLE_STATUS.has(failure.status) || GET_RETRYABLE_CODE.has(failure.code);
      } finally {
        clearTimeout(timeout);
      }
      if (attempt === MAX_RETRIES || !retryAllowed) throw failure;
      await sleep(500 * 2 ** attempt);
    }
  }

  return {
    /** @returns {Promise<import("./jev-strategy-trial/extraction-contract.ts").ExtractionSendResult>} */
    async completeOnce(messages, options) {
      if (!Array.isArray(messages) || !messages.length) throw new Error("At least one chat message is required");
      if (options?.singleAttempt !== true) throw new Error("singleAttempt required");
      const { signal, now = () => performance.now() } = options;
      const empty = {
        usage: { inputTokens: null, outputTokens: null },
        serviceTier: { requested: options.requestedServiceTier === "fast" ? "fast" : null, served: null },
      };
      const unsent = { ...empty, postCount: 0, httpStatus: null };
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
      const deadlineOrAbort = new Promise((_, reject) => controller.signal.addEventListener("abort",
        () => reject(controller.signal.reason), { once: true }));
      // A fetch adapter can abort and throw synchronously before Promise.race attaches.
      deadlineOrAbort.catch(() => {});
      signal?.addEventListener("abort", onParentAbort, { once: true });
      let response;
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
    async getModelPolicy() {
      if (config.provider !== "cloudflare") throw new Error("Model policy is only available through Cloudflare");
      return request(new URL(config.baseUrl + "/model-policy"), {
        headers: { Authorization: "Bearer " + config.apiKey },
      }, config.timeoutMs ?? 45000, (data) => {
        if (data?.purpose !== config.purpose || typeof data.model !== "string" ||
            !["openai", "gemini"].includes(data.provider) || typeof data.ready !== "boolean") {
          throw new AIConnectionError("invalid_policy_response");
        }
        return data;
      }, "policy_http_error");
    },
    /** @param {object[]} messages @param {{timeoutMs?: number}} [options] A shorter per-call deadline; never longer than the configured one. */
    async complete(messages, { timeoutMs: callTimeoutMs } = {}) {
      if (!Array.isArray(messages) || messages.length === 0) throw new Error("At least one chat message is required");
      if (callTimeoutMs !== undefined && (!Number.isSafeInteger(callTimeoutMs) || callTimeoutMs < 1)) throw new Error("Invalid call timeout");
      const payload = {
        ...(config.purpose ? { purpose: config.purpose } : { model: config.model }), messages,
        ...(config.maxCompletionTokens !== undefined ? { max_completion_tokens: config.maxCompletionTokens } : {}),
      };
      const hasImage = messages.some((message) => Array.isArray(message.content) && message.content.some((part) => part?.type === "image_url"));
      const configuredMs = config.timeoutMs ?? (hasImage ? 90000 : 45000);
      const timeoutMs = callTimeoutMs === undefined ? configuredMs : Math.min(configuredMs, callTimeoutMs);
      return request(endpoint, { method: "POST", headers: {
        Authorization: "Bearer " + config.apiKey, "Content-Type": "application/json",
      }, body: JSON.stringify(payload) }, timeoutMs, (data) => {
        const text = responseText(data?.choices?.[0]?.message?.content);
        if (!text.trim()) throw new AIConnectionError("empty_response");
        return { text, model: typeof data.model === "string" ? data.model : config.model,
          finishReason: data?.choices?.[0]?.finish_reason ?? null,
          usage: { inputTokens: data?.usage?.prompt_tokens ?? null, outputTokens: data?.usage?.completion_tokens ?? null } };
      }, "provider_http_error");
    },
  };
}
