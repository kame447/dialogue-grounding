import type { JevChoiceInput } from "../local-grounding/jev-local-test.ts";

import { assertJevLimits, boundedJevAnswers, jevRequestSize, JEV_WIRE } from "./jev-limit-guard.ts";

export { JEV_WIRE } from "./jev-limit-guard.ts";
export const JEV_CONCURRENCY = 4;
type Questions = JevChoiceInput["questions"];
type Call = (request: JevChoiceInput) => Promise<unknown>;

const bodyBytes = (request: JevChoiceInput) => jevRequestSize(request).bodyBytes;

/** One question cannot be split, and the state is shared by every part, so these two limits are checked as they are. */
export function requestTooLarge(request: JevChoiceInput): boolean {
  return request.state.length > JEV_WIRE.stateChars ||
    Object.values(request.questions).some(({ criteria }) => Object.keys(criteria).length > JEV_WIRE.choices);
}

export function fitsOneCall(request: JevChoiceInput): boolean {
  return Object.keys(request.questions).length <= JEV_WIRE.questions && !requestTooLarge(request) && bodyBytes(request) <= JEV_WIRE.bodyBytes;
}

/**
 * Split one request into parts that each fit. Every part carries the same state, so each question is judged against
 * the same turn, and every question lands in exactly one part, in its original order.
 */
export function splitRequest(request: JevChoiceInput): JevChoiceInput[] {
  if (fitsOneCall(request)) return [request];
  if (requestTooLarge(request)) assertJevLimits(request);
  const parts: JevChoiceInput[] = [];
  let current: Questions = {};
  for (const [name, question] of Object.entries(request.questions)) {
    const next = { ...current, [name]: question };
    if (Object.keys(current).length && (Object.keys(next).length > JEV_WIRE.questions || bodyBytes({ state: request.state, questions: next }) > JEV_WIRE.bodyBytes)) {
      parts.push({ state: request.state, questions: current });
      current = { [name]: question };
    } else {
      current = next;
    }
  }
  if (Object.keys(current).length) parts.push({ state: request.state, questions: current });
  parts.forEach(assertJevLimits);
  return parts;
}

/** Run the calls with at most `limit` in flight. The results keep the order of the requests, whatever finishes first. */
export async function callAll(requests: readonly JevChoiceInput[], call: Call, limit = JEV_CONCURRENCY): Promise<unknown[]> {
  const results = new Array<unknown>(requests.length);
  let next = 0;
  let failed = false;
  async function worker() {
    while (!failed && next < requests.length) {
      const index = next++;
      try {
        const request = requests[index];
        results[index] = fitsOneCall(request) ? await call(request) : (await boundedJevAnswers(request, call)).answers;
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, requests.length) }, worker));
  return results;
}

/**
 * Merge the answers of the parts. Any answer that is missing, repeated or not asked fails the whole merge: a missing
 * answer is never read as "unrelated" or "not resolved".
 */
export function mergeAnswers(parts: readonly JevChoiceInput[], answers: readonly unknown[]): Record<string, unknown> {
  if (parts.length !== answers.length) throw new TypeError("v34_jev_batch_incomplete");
  const merged: Record<string, unknown> = {};
  parts.forEach((part, index) => {
    const answer = answers[index];
    if (!answer || typeof answer !== "object" || Array.isArray(answer)) throw new TypeError("v34_jev_batch_invalid");
    const given = Object.keys(answer);
    const asked = Object.keys(part.questions);
    if (given.length !== asked.length || !asked.every(name => Object.hasOwn(answer, name))) throw new TypeError("v34_jev_batch_mismatch");
    for (const name of asked) {
      if (Object.hasOwn(merged, name)) throw new TypeError("v34_jev_batch_duplicate");
      merged[name] = (answer as Record<string, unknown>)[name];
    }
  });
  return merged;
}

/** Send a request whole when it fits, otherwise in parts, and return one answer set for the original request. */
export async function sendJev(request: JevChoiceInput, call: Call, limit = JEV_CONCURRENCY): Promise<unknown> {
  // The strict splitter remains useful for diagnostics; participant calls have a bounded final path.
  if (requestTooLarge(request) || Object.entries(request.questions).some(([field, question]) =>
    !fitsOneCall({ state: request.state, questions: { [field]: question } }))) {
    return (await boundedJevAnswers(request, call)).answers;
  }
  const parts = splitRequest(request);
  if (parts.length === 1) return call(structuredClone(request));
  const answers = await callAll(parts, part => call(structuredClone(part)), limit);
  const merged = mergeAnswers(parts, answers);
  const asked = Object.keys(request.questions);
  if (Object.keys(merged).length !== asked.length || !asked.every(name => Object.hasOwn(merged, name))) throw new TypeError("v34_jev_batch_mismatch");
  return Object.fromEntries(asked.map(name => [name, merged[name]]));
}
