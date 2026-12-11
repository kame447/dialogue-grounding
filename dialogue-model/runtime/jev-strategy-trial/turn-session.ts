import { readFileSync, writeFileSync, renameSync, unlinkSync, existsSync, realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { bounded, queuedExtraction } from "./deferred-split.ts";
import type { Json, OnlineJob, Publication } from "./deferred-split.ts";
import type { JevLimitEvent } from "./jev-limit-guard.ts";
import type { TrialPublicEvidence } from "./turn.ts";

const stages = ["extract_units", "prestage", "plan", "plan_details", "generation", "publish"] as const;
type Stage = typeof stages[number];
type Generation = Pick<Publication, "text" | "projection" | "execution">;
type PlanInputMode = NonNullable<Publication["planInputMode"]>;
export type PlanStageOutput = { answers: Json; planPageCount: number };
export type RecoveryKind = "limit_paused" | "deterministic_fault" | "transient_fault";
export type TurnCheckpoint = {
  turnNumber: number; historyVersion: number; clientSubmissionId: string; humanText: string; submittedAt: number;
  results: Partial<Record<Exclude<Stage, "generation" | "publish">, Json>> & { generation?: Generation };
  stage: Stage; attempts: Partial<Record<Stage, number>>; retryCount: number; retryAfterLeak: boolean; leakRegenerationCount: number;
  limit?: JevLimitEvent;
  recoveryKind?: RecoveryKind;
  recoveryStage?: Stage;
  requestHash?: string;
  callCache?: Record<string, Json>;
  planInputMode?: PlanInputMode;
  planPageCount?: number;
  participantWaitMs: number | null; normalMs: number; faultWaitMs: number; faultSince: number | null; publishedAt: number | null; displayedAt: number | null;
};
type Status = "idle_human_turn" | "processing_ai_turn" | "awaiting_recovery" | "ended_by_human";
export type SessionState = {
  recoveryKind?: RecoveryKind;
  status: Status; condition: "bypass-enabled" | "repair-first"; historyVersion: number;
  executorVersion: number; turns: TurnCheckpoint[]; publications: Publication[]; online: Record<number, OnlineJob>;
  summary: { started: number; completed: number; endedDuringRecovery: boolean };
};

export function newTurnSession(condition: SessionState["condition"]): SessionState {
  return { status: "idle_human_turn", condition, historyVersion: 0, executorVersion: 0, turns: [], publications: [], online: {},
    summary: { started: 0, completed: 0, endedDuringRecovery: false } };
}

// A single active executor owns a session. Reconnect clients read the same durable snapshot.
// transact commits synchronously and atomically, rolling back if the callback throws.
// Publication is the commit itself. Render subscribers key by historyVersion.
export interface TurnStore {
  readonly executorKey?: string;
  read(): SessionState;
  transact(change: (draft: SessionState) => void): void;
}
// Older v1 snapshots used a terminal status for an oversized request. Persist the migration once.
export function migrateLegacyLimitExceededSession(store: TurnStore) {
  const legacy = (s: { status: string }) => s.status === "limit_exceeded";
  if (!legacy(store.read())) return;
  store.transact(s => {
    if (!legacy(s)) return;
    s.status = "awaiting_recovery";
    s.recoveryKind = "limit_paused";
    const t = s.turns.at(-1);
    if (t) {
      t.recoveryKind = "limit_paused";
      t.recoveryStage = t.stage;
    }
  });
}
// Local single-process adapter. The parent directory must exist and belong to the trial.
// The atomic rename publishes either the prior checkpoint or the complete new checkpoint.
export function openLocalTurnStore(path: string, condition: SessionState["condition"]): TurnStore {
  const location = join(realpathSync(dirname(path)), basename(path));
  function read(): SessionState {
    const data = JSON.parse(readFileSync(location, "utf8"));
    if (data?.schema !== "v36_turn_session_v1" || data.state?.condition !== condition ||
        !Array.isArray(data.state.turns) || !Array.isArray(data.state.publications))
      throw new Error("invalid_turn_store");
    return data.state;
  }
  function write(state: SessionState) {
    const temporary = location + "." + randomUUID();
    try {
      writeFileSync(temporary, JSON.stringify({ schema: "v36_turn_session_v1", state }),
        { flag: "wx", mode: 0o600, flush: true });
      renameSync(temporary, location);
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }
  if (existsSync(location)) read();
  else write(newTurnSession(condition));
  return { executorKey: location, read, transact(change) { const draft = read(); change(draft); write(draft); } };
}

type CallCache = { get(hash: string): Json | undefined; set(hash: string, answer: Json): void };
type Context = { callCache: CallCache; condition: SessionState["condition"]; turn: TurnCheckpoint; history: Publication[]; previous?: OnlineJob };
export interface TurnPorts {
  planInputMode?: "compact_with_evidence";
  extract_units(context: Context, signal: AbortSignal): Promise<Json>;
  prestage(context: Context, signal: AbortSignal): Promise<Json>;
  plan(context: Context, signal: AbortSignal): Promise<Json>;
  plan_details(context: Context, signal: AbortSignal): Promise<Json>;
  generation(context: Context, signal: AbortSignal): Promise<Generation>;
  leaks(text: string): boolean;
  ownImageBody?: string;
  extractPublished(publication: Pick<Publication, "turnNumber" | "humanText" | "text">, signal: AbortSignal): Promise<TrialPublicEvidence>;
}
export type WaitPolicy = {
  maxAttempts: number; retryWindowMs: number; attemptTimeoutMs: number; backoffMs: number;
  onlineTimeoutMs: number; onlineMaxAttempts: number; maxHumanChars?: number;
};
export class TurnLimitExceeded extends Error {
  readonly event?: JevLimitEvent;
  constructor(event?: JevLimitEvent, options?: ErrorOptions) {
    super("turn_limit_exceeded", options);
    this.event = event;
  }
}
export class DeterministicTurnError extends Error {}
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const active = (s: SessionState, turn: TurnCheckpoint, owner: number) =>
  s.executorVersion === owner &&
  s.status === "processing_ai_turn" && s.historyVersion === turn.historyVersion &&
  s.turns.at(-1)?.turnNumber === turn.turnNumber;

export function createTurnExecutor(store: TurnStore, ports: TurnPorts, policy: WaitPolicy, now = Date.now) {
  const maxHumanChars = policy.maxHumanChars ?? 2_000;
  for (const [key, value] of Object.entries({ ...policy, maxHumanChars })) {
    if (!Number.isSafeInteger(value) || value < (key === "backoffMs" ? 0 : 1) || value > 2147483647)
      throw new RangeError(key);
  }
  migrateLegacyLimitExceededSession(store);
  let running: Promise<void> | undefined;
  let runningVersion = -1;
  const extracting = new Map<number, Promise<void>>();

  async function extract(publication: Publication) {
    const id = publication.turnNumber;
    for (;;) {
      const state = store.read();
      const job = state.online[id];
      if (state.status === "ended_by_human" || !job || job.status !== "queued") return;
      if (job.attemptUntil !== null && now() < job.attemptUntil) {
        await sleep(job.attemptUntil - now());
        continue;
      }
      let evidence: TrialPublicEvidence | undefined;
      let attempt = job.attempts;
      if (now() < job.deadline && job.attempts < policy.onlineMaxAttempts) {
        store.transact(s => {
          const j = s.online[id];
          j.startedAt ??= now();
          attempt = ++j.attempts;
          j.attemptUntil = Math.min(j.deadline, now() + policy.attemptTimeoutMs);
        });
        try {
          evidence = await bounded(Math.min(policy.attemptTimeoutMs, job.deadline - now()),
            signal => ports.extractPublished({ turnNumber: id, humanText: publication.humanText, text: publication.text }, signal));
        } catch { /* Retry within the original publication deadline. */ }
        if (!evidence && now() < job.deadline && attempt < policy.onlineMaxAttempts) {
          store.transact(s => {
            const j = s.online[id];
            if (j.status === "queued" && j.attempts === attempt) j.attemptUntil = null;
          });
          continue;
        }
      }
      store.transact(s => {
        const j = s.online[id];
        if (s.status === "ended_by_human" || j.status !== "queued" || j.attempts !== attempt) return;
        j.attemptUntil = null;
        const settledAt = now();
        s.online[id] = evidence && settledAt < j.deadline ? { ...j, status: "ok", evidence, settledAt }
          : { ...j, status: "unassessed", settledAt };
      });
      return;
    }
  }
  function online(p: Publication) {
    let task = extracting.get(p.turnNumber);
    if (!task) {
      task = extract(p).finally(() => extracting.delete(p.turnNumber));
      extracting.set(p.turnNumber, task);
    }
    return task;
  }

  async function run(owner: number) {
    const prior = store.read().publications.at(-1);
    if (prior) await online(prior);
    let failures = 0;
    let windowStart = now();
    for (;;) {
      const state = store.read();
      const turn = state.turns.at(-1);
      if (!turn || !active(state, turn, owner)) return;
      const stage = turn.stage;
      const started = now();
      const attempt = (turn.attempts[stage] ?? 0) + 1;
      store.transact(s => {
        const t = s.turns.at(-1)!;
        if (t.faultSince !== null) { t.faultWaitMs += started - t.faultSince; t.faultSince = null; }
        if (t.attempts[stage]) t.retryCount++;
        if (t.retryAfterLeak) { t.leakRegenerationCount++; t.retryAfterLeak = false; }
        t.attempts[stage] = attempt;
      });
      let leaked = false;
      try {
        if (stage === "publish") {
          store.transact(s => {
            if (!active(s, turn, owner)) return;
            const t = s.turns.at(-1)!;
            const publishedAt = now();
            const p = { ...t.results.generation!, humanText: t.humanText, turnNumber: t.turnNumber,
              historyVersion: ++s.historyVersion, plan: t.results.plan!, planDetails: t.results.plan_details!,
              ...(t.planInputMode && { planInputMode: t.planInputMode, planPageCount: t.planPageCount }) };
            s.publications.push(p);
            s.online[p.turnNumber] = queuedExtraction(publishedAt, policy.onlineTimeoutMs);
            delete t.callCache;
            t.publishedAt = publishedAt;
            t.normalMs += publishedAt - started;
            s.summary.completed++;
            s.status = "idle_human_turn";
          });
          const p = store.read().publications.at(-1);
          if (p?.turnNumber === turn.turnNumber) void online(p).catch(() => {});
          return;
        }
        const context = { condition: state.condition, turn, history: state.publications,
          previous: prior && state.online[prior.turnNumber] };
        const result = await bounded(Math.min(policy.attemptTimeoutMs, policy.retryWindowMs - (started - windowStart)),
          signal => {
            // Scope writes to this attempt. A timed-out transport may still return after a retry.
            const cache = new Map(Object.entries(turn.callCache ?? {}));
            const callCache: CallCache = {
              get(hash) { return structuredClone(cache.get(hash)); },
              set(hash, answer) {
                if (signal.aborted) return;
                store.transact(s => {
                  const t = s.turns.at(-1)!;
                  if (!active(s, turn, owner) || t.stage !== stage || t.attempts[stage] !== attempt) return;
                  const value = structuredClone(answer);
                  t.callCache = { ...t.callCache, [hash]: value };
                  cache.set(hash, value);
                });
              },
            };
            return ports[stage]({ ...structuredClone(context), callCache }, signal);
          });
        if (result === null || result === undefined) throw new Error("invalid_response");
        if (typeof result === "object" && "status" in result) {
          if (result.status === "limit_exceeded") throw new TurnLimitExceeded();
          if (["unavailable", "failed", "invalid_response"].includes(String(result.status))) throw new Error("invalid_response");
        }
        if (stage === "generation") {
          const g = result as Generation;
          if (!g.text?.trim() || !g.execution || !Array.isArray(g.execution.attempts) ||
              typeof g.execution.holdUsed !== "boolean" ||
              !(g.execution.declaredName === null || typeof g.execution.declaredName === "string") ||
              g.projection === undefined) throw new Error("invalid_generation");
          leaked = ports.leaks(g.text) || !!ports.ownImageBody && g.text.includes(ports.ownImageBody);
          if (leaked) throw new Error("leak");
        }
        store.transact(s => {
          if (!active(s, turn, owner)) return;
          const t = s.turns.at(-1)!;
          if (stage === "generation") t.results.generation = structuredClone(result as Generation);
          else if (ports.planInputMode && (stage === "plan" || stage === "plan_details")) {
            const { answers, planPageCount } = result as PlanStageOutput;
            if (answers === null || answers === undefined || !Number.isSafeInteger(planPageCount) || planPageCount < 0) {
              throw new TypeError("invalid_v36_plan_checkpoint");
            }
            t.results[stage] = structuredClone(answers);
            t.planPageCount = (t.planPageCount ?? 0) + planPageCount;
            t.planInputMode = t.planPageCount ? "paged_full" : ports.planInputMode;
          } else t.results[stage] = structuredClone(result);
          t.stage = stages[stages.indexOf(stage) + 1];
          t.normalMs += now() - started;
        });
        failures = 0;
        windowStart = now();
      } catch (error) {
        if (!active(store.read(), turn, owner)) return;
        failures++;
        const delay = policy.backoffMs * 2 ** (failures - 1);
        const recovery = failures >= policy.maxAttempts || now() + delay - windowStart >= policy.retryWindowMs;
        const recoveryKind = error instanceof TurnLimitExceeded ? "limit_paused" :
          error instanceof DeterministicTurnError ? "deterministic_fault" : "transient_fault";
        const pause = recovery || recoveryKind !== "transient_fault";
        store.transact(s => {
          const t = s.turns.at(-1)!;
          t.retryAfterLeak = leaked;
          t.faultSince = started;
          if (error instanceof TurnLimitExceeded && error.event) t.limit = error.event;
          if (pause) {
            s.status = "awaiting_recovery";
            s.recoveryKind = t.recoveryKind = recoveryKind;
            t.recoveryStage = stage;
            const cause = error instanceof Error ? error.cause : undefined;
            if (cause && typeof cause === "object" && "requestHash" in cause &&
                typeof cause.requestHash === "string" && /^[a-f0-9]{64}$/i.test(cause.requestHash)) t.requestHash = cause.requestHash;
          }
        });
        if (pause) return;
        await sleep(delay);
      }
    }
  }
  function resume(): Promise<void> {
    const s = store.read();
    if (running) {
      if (s.status === "processing_ai_turn" && runningVersion !== s.historyVersion) return running.then(resume);
      return running;
    }
    if (s.status === "idle_human_turn") {
      const p = s.publications.at(-1);
      return p ? online(p) : Promise.resolve();
    }
    if (s.status !== "awaiting_recovery" && s.status !== "processing_ai_turn") return Promise.resolve();
    const owner = s.executorVersion + 1;
    store.transact(draft => {
      delete draft.recoveryKind;
      draft.status = "processing_ai_turn";
      draft.executorVersion = owner;
    });
    runningVersion = s.historyVersion;
    running = Promise.resolve().then(() => run(owner)).finally(() => { running = undefined; });
    return running;
  }

  function submit(clientSubmissionId: string, turnIndex: number, humanText: string) {
    let outcome: "accepted" | "duplicate" | "rejected" = "rejected";
    store.transact(s => {
      const old = s.turns.find(t => t.clientSubmissionId === clientSubmissionId);
      if (old) {
        if (old.turnNumber === turnIndex && old.humanText === humanText) outcome = "duplicate";
        return;
      }
      if (!clientSubmissionId || !humanText.trim() || humanText.length > maxHumanChars || s.status !== "idle_human_turn" || turnIndex !== s.turns.length + 1) return;
      s.status = "processing_ai_turn";
      s.summary.started++;
      s.turns.push({ turnNumber: turnIndex, historyVersion: ++s.historyVersion, humanText, clientSubmissionId,
        submittedAt: now(), stage: "extract_units",
        ...(ports.planInputMode && { planInputMode: ports.planInputMode, planPageCount: 0 }), results: {}, attempts: {}, retryCount: 0, retryAfterLeak: false,
        leakRegenerationCount: 0, participantWaitMs: null, normalMs: 0, faultWaitMs: 0, faultSince: null, publishedAt: null, displayedAt: null });
      outcome = "accepted";
    });
    return outcome as "accepted" | "duplicate" | "rejected";
  }
  function end() {
    store.transact(s => {
      if (s.status === "ended_by_human") return;
      s.summary.endedDuringRecovery = s.status === "awaiting_recovery";
      const t = s.turns.at(-1);
      if (t) delete t.callCache;
      if (t && t.faultSince !== null) { t.faultWaitMs += now() - t.faultSince; t.faultSince = null; }
      for (const [id, j] of Object.entries(s.online)) {
        if (j.status === "queued") s.online[Number(id)] = { ...j, status: "unassessed", settledAt: now() };
      }
      s.status = "ended_by_human";
      s.historyVersion++;
    });
  }
  // Supply event timestamps in the same clock domain as now(). Reconnect acknowledgements are idempotent.
  function recordDisplayed(turnNumber: number, historyVersion: number, displayedAt = now()) {
    store.transact(s => {
      const t = s.turns[turnNumber - 1];
      if (!t || t.publishedAt === null || t.displayedAt !== null ||
          s.publications[turnNumber - 1]?.historyVersion !== historyVersion ||
          !Number.isFinite(displayedAt) || displayedAt < t.publishedAt) return;
      t.displayedAt = displayedAt;
      t.participantWaitMs = displayedAt - t.submittedAt;
    });
  }
  return { submit, resume, end, recordDisplayed };
}
