// Only evidence used by the next decision crosses the online boundary.
import type { TrialPublicEvidence } from "./turn.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type OnlineJob = {
  queuedAt: number;
  deadline: number;
  startedAt: number | null;
  attempts: number;
  attemptUntil: number | null;
} & ({ status: "queued" } | { status: "ok"; settledAt: number; evidence: TrialPublicEvidence }
  | { status: "unassessed"; settledAt: number });

export type Publication = {
  turnNumber: number;
  historyVersion: number;
  humanText: string;
  text: string;
  plan: Json;
  planDetails: Json;
  planInputMode?: "compact_with_evidence" | "paged_full";
  planPageCount?: number;
  projection: Json;
  execution: { attempts: Json[]; holdUsed: boolean; declaredName: string | null };
};

export function queuedExtraction(now: number, timeoutMs: number): OnlineJob {
  return { queuedAt: now, deadline: now + timeoutMs, startedAt: null, attempts: 0, attemptUntil: null, status: "queued" };
}

// Bound even transports which ignore AbortSignal. Late completions have no persistence callback.
export async function bounded<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (ms <= 0) throw new Error("deadline");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error("deadline")); }, ms);
    });
    return await Promise.race([timeout, work(controller.signal)]);
  } finally {
    clearTimeout(timer);
  }
}

export type AnalysisJob = {
  kind: "post_dialogue_analysis";
  publications: Publication[];
} & ({ status: "queued" | "unassessed" } | { status: "ok"; result: Json });

export function queuePostDialogueAnalysis(session: {
  status: string; publications: readonly Publication[];
}): AnalysisJob {
  if (session.status !== "ended_by_human" && session.status !== "limit_exceeded")
    throw new Error("dialogue_in_progress");
  return { kind: "post_dialogue_analysis", status: "queued", publications: structuredClone([...session.publications]) };
}

export async function runPostDialogueAnalysis(job: AnalysisJob, analyze: (batch: Publication[]) => Promise<Json>): Promise<AnalysisJob> {
  if (job.status === "ok") return job;
  try {
    return { ...job, status: "ok", result: await analyze(structuredClone(job.publications)) };
  } catch {
    return { ...job, status: "unassessed" };
  }
}
