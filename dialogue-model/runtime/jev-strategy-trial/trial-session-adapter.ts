import type { PublicTurn } from "../v26/contract.ts";
import { queuePostDialogueAnalysis } from "./deferred-split.ts";
import type { Json, Publication } from "./deferred-split.ts";
import type { TerraHistoryLimits } from "./generation.ts";
import { classifyTurnError, JevLimitError } from "./jev-limit-guard.ts";
import type { PreparedLocalJevStrategyTrial } from "./local-trial.ts";
import { aiHoldUsed } from "./memory.ts";
import type { TrialMemory } from "./memory.ts";
import type { SemanticUnit, SemanticUnitOptions } from "./semantic-units.ts";
import { createTurnExecutor, DeterministicTurnError, TurnLimitExceeded } from "./turn-session.ts";
import type { PlanStageOutput, SessionState, TurnPorts, TurnStore, WaitPolicy } from "./turn-session.ts";
import { createTrialTurns } from "./turn.ts";
import type { PreparedTrialCheckpoint, TrialPublicEvidence, TrialTurnPorts, TrialTurnState } from "./turn.ts";

type RecoveryTarget = {
  status(): SessionState["status"];
  recoveryKind?(): SessionState["recoveryKind"];
  resume(): Promise<void>;
};
type RecoveryOptions = Readonly<{
  initialDelayMs?: number;
  maxDelayMs?: number;
  schedule?: (callback: () => void, delayMs: number) => () => void;
}>;

const terminal = (status: SessionState["status"]) => status === "ended_by_human";
const automatic = (kind: SessionState["recoveryKind"]) => kind !== "deterministic_fault" && kind !== "limit_paused";

function scheduleRecovery(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
}

export function createAutoRecoveryRunner(target: RecoveryTarget, options: RecoveryOptions = {}) {
  const { initialDelayMs = 1_000, maxDelayMs = 30_000, schedule = scheduleRecovery } = options;
  if (!Number.isSafeInteger(initialDelayMs) || initialDelayMs < 1 ||
      !Number.isSafeInteger(maxDelayMs) || maxDelayMs < initialDelayMs || maxDelayMs > 2_147_483_647) {
    throw new RangeError("invalid_v36_recovery_delay");
  }
  let nextDelay = initialDelayMs;
  let cancel: (() => void) | undefined;
  let stopped = false;

  function stop() {
    stopped = true;
    cancel?.();
    cancel = undefined;
  }

  async function resume() {
    if (stopped || cancel) return;
    if (terminal(target.status())) {
      stop();
      return;
    }
    let rejected = false;
    try {
      await target.resume();
    } catch (error) {
      rejected = true;
      throw error;
    } finally {
      const status = target.status();
      if (terminal(status)) stop();
      const shouldRetry = status === "awaiting_recovery" && automatic(target.recoveryKind?.()) || (rejected && status === "processing_ai_turn");
      if (!stopped && !cancel && shouldRetry) {
        cancel = schedule(() => {
          cancel = undefined;
          if (target.status() !== "awaiting_recovery" || automatic(target.recoveryKind?.())) void resume().catch(() => {});
        }, nextDelay);
        nextDelay = Math.min(maxDelayMs, nextDelay * 2);
      } else if (!shouldRetry) nextDelay = initialDelayMs;
    }
  }

  return { resume, stop };
}

type AdapterOptions = Readonly<{
  task: string;
  prior?: TrialMemory;
  seed?: readonly PublicTurn[];
  policy: WaitPolicy;
  now?: () => number;
  recovery?: RecoveryOptions;
  historyLimits?: TerraHistoryLimits;
  semanticOptions?: Omit<SemanticUnitOptions, "signal">;
}>;

const ownedStores = new WeakMap<TurnStore, symbol>();
const ownedPaths = new Map<string, symbol>();
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function pack<T>(value: T): Json {
  // Checkpoints use the same JSON representation in memory and in the local store.
  return JSON.parse(JSON.stringify(value)) as Json;
}

const isQuoteId = (value: unknown) => typeof value === "string" && /^q_\d+_\d+_\d+$/u.test(value);

function isQuoteLocator(value: unknown): boolean {
  if (typeof value === "string") return isQuoteId(value);
  return isObject(value) && Number.isSafeInteger(value.turn) && (value.speaker === "human" || value.speaker === "ai") &&
    ("quote" in value ? typeof value.quote === "string" : Number.isSafeInteger(value.start) && Number.isSafeInteger(value.end));
}

function assertOnlineEvidence(value: unknown): asserts value is TrialPublicEvidence {
  const text = (input: unknown) => typeof input === "string";
  const answer = (input: unknown) => isObject(input) && (input.polarity === "mixed"
    ? isQuoteId(input.yesQuoteId) && isQuoteId(input.noQuoteId)
    : ["yes", "no", "content", "partial", "unknown"].includes(String(input.polarity)) && isQuoteId(input.quoteId));
  const validators: Record<keyof TrialPublicEvidence, (entry: unknown) => boolean> = {
    quotes: isQuoteLocator,
    mentions: isQuoteLocator,
    extractions: entry => isObject(entry) && isQuoteLocator(entry.source) && text(entry.candidateKey) && text(entry.reading) &&
      (entry.reason === undefined || text(entry.reason)),
    namingGrounds: entry => isObject(entry) && isQuoteLocator(entry.source) && text(entry.figureId) && text(entry.name),
    qa: entry => isObject(entry) && text(entry.id) && isQuoteId(entry.questionQuoteId) &&
      (entry.issueId === null || text(entry.issueId)) && (entry.attemptId === undefined || text(entry.attemptId)) &&
      Array.isArray(entry.figures) && entry.figures.every(text) &&
      (entry.status === "open" || entry.status === "answered") && (entry.answer === null || answer(entry.answer)) &&
      (entry.previousAnswers === undefined || Array.isArray(entry.previousAnswers) && entry.previousAnswers.every(answer)),
  };
  if (!isObject(value) || !Object.entries(value).every(([key, items]) => {
    const valid = Object.hasOwn(validators, key) ? validators[key as keyof TrialPublicEvidence] : null;
    return valid !== null && (items === undefined || Array.isArray(items) && items.every(valid));
  })) throw new TypeError("invalid_v36_online_evidence");
}

async function withLimitClassification<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof JevLimitError || error instanceof Error && error.message === "v34_jev_request_too_large") {
      throw new TurnLimitExceeded(error instanceof JevLimitError ? error.event : undefined, { cause: error });
    }
    if (classifyTurnError(error) === "deterministic" || error instanceof Error && error.message === "invalid_v36_publication_state") {
      const code = error instanceof Error ? error.message : "deterministic_fault";
      throw new DeterministicTurnError(code, { cause: error });
    }
    throw error;
  }
}

export function createV36TurnSessionAdapter(
  store: TurnStore, trial: PreparedLocalJevStrategyTrial, ports: TrialTurnPorts, options: AdapterOptions,
) {
  const executorKey = store.executorKey;
  if (ownedStores.has(store) || executorKey !== undefined && ownedPaths.has(executorKey)) {
    throw new Error("v36_turn_executor_already_owned");
  }
  const seed = structuredClone([...(options.seed ?? [])]).sort((a, b) => a.turn - b.turn);
  const seedEnd = seed.at(-1)?.turn ?? 0;
  function validateExtraction(port: TrialTurnPorts["extractHuman"]): TrialTurnPorts["extractHuman"] {
    if (!port) return undefined;
    return async (material, call) => {
      const evidence: unknown = await port(material, call);
      assertOnlineEvidence(evidence);
      return evidence;
    };
  }
  const planStateMode = trial.approval.planStateMode ?? "compact_with_evidence";
  function turnRuntime(cache?: Parameters<TurnPorts["plan"]>[0]["callCache"]) {
    const settings = {
      strictPrestage: true, disableAutoMerge: true, planStateMode, historyLimits: options.historyLimits, semanticOptions: options.semanticOptions,
      ...(cache && { jevCallCache: { get: cache.get, set: (hash: string, answer: unknown) => cache.set(hash, pack(answer)) } }),
    };
    return createTrialTurns(trial, {
      ...ports, extractHuman: validateExtraction(ports.extractHuman), assessUptake: validateExtraction(ports.assessUptake),
    }, settings);
  }
  const { stages } = turnRuntime();
  type Context = Parameters<TurnPorts["prestage"]>[0];

  function transcript(history: readonly Publication[]): PublicTurn[] {
    return [...seed, ...history.flatMap(({ turnNumber, humanText, text }): PublicTurn[] => [
      { turn: seedEnd + turnNumber * 2 - 1, speaker: "human", text: humanText },
      { turn: seedEnd + turnNumber * 2, speaker: "ai", text },
    ])];
  }

  function publicTurns(context: Context): PublicTurn[] {
    return [...transcript(context.history), { turn: seedEnd + context.turn.turnNumber * 2 - 1, speaker: "human", text: context.turn.humanText }];
  }

  function previousState(publication: Publication): TrialTurnState {
    const projection = publication.projection;
    if (!isObject(projection) || !isObject(projection.state) || projection.state.approvalSha256 !== trial.approval.sha256) {
      throw new TypeError("invalid_v36_publication_state");
    }
    return projection.state as unknown as TrialTurnState;
  }

  function restore(context: Context) {
    const saved = context.turn.results.prestage;
    if (!isObject(saved) || !isObject(saved.recognition) || saved.recognition.status !== "ok") {
      throw new TypeError("invalid_v36_prestage_checkpoint");
    }
    return stages.restoreTurn(saved as unknown as PreparedTrialCheckpoint, options.task, publicTurns(context));
  }

  function recordPlanStage({ answers, pageCount }: Awaited<ReturnType<typeof stages.planRoute>>): Json {
    if (planStateMode === "legacy") return pack(answers);
    const recorded: PlanStageOutput = { answers: pack(answers), planPageCount: pageCount };
    return recorded;
  }

  const sessionPorts: TurnPorts = {
    ...(planStateMode === "compact_with_evidence" && { planInputMode: planStateMode }),
    async extract_units(context, signal) {
      return withLimitClassification(async () => pack(await stages.prepareSemanticUnits(publicTurns(context), signal)));
    },
    async prestage(context, signal) {
      return withLimitClassification(async () => {
        const { extract_units: units } = context.turn.results;
        if (!Array.isArray(units)) throw new TypeError("invalid_v36_unit_checkpoint");
        const previous = context.history.at(-1);
        const prepared = await turnRuntime(context.callCache).prepareTurn({
          task: options.task, publicTurns: publicTurns(context), semanticUnits: units as unknown as SemanticUnit[],
          ...(previous ? { priorState: previousState(previous) } : { prior: options.prior }),
          publicEvidence: context.previous?.status === "ok" ? context.previous.evidence : undefined, signal,
        });
        return pack(stages.checkpointTurn(prepared));
      });
    },
    async plan(context, signal) {
      return withLimitClassification(async () => recordPlanStage(await turnRuntime(context.callCache).stages.planRoute(restore(context), signal)));
    },
    async plan_details(context, signal) {
      return withLimitClassification(async () => recordPlanStage(await turnRuntime(context.callCache).stages.planDetails(restore(context), context.turn.results.plan, signal)));
    },
    async generation(context, signal) {
      return withLimitClassification(async () => {
        const prepared = restore(context);
        const plan = stages.decodeStagedPlan(prepared, context.turn.results.plan, context.turn.results.plan_details);
        const result = await stages.generateStagedTurn(prepared, plan, context.condition, signal);
        const issues = result.state.memory.issues;
        return {
          text: result.published.text,
          projection: pack({ ...result.projection, state: result.state, proposal: result.generation.proposal,
            recordedProposal: result.generation.recordedProposal, historyWindow: result.historyWindow }),
          execution: {
            attempts: issues.flatMap(issue => issue.attempts.filter(attempt => attempt.turn === result.published.turn)
              .map(attempt => pack({ issueId: issue.id, ...attempt }))),
            holdUsed: issues.some(aiHoldUsed),
            declaredName: result.generation.recordedProposal?.name ?? null,
          },
        };
      });
    },
    leaks: ports.leaks ?? (() => false),
    ownImageBody: trial.own.ownImage.base64,
    async extractPublished({ turnNumber }, signal) {
      const history = store.read().publications.slice(0, turnNumber);
      const publication = history.at(-1);
      if (!publication || publication.turnNumber !== turnNumber) throw new TypeError("invalid_v36_extraction_publication");
      const evidence: unknown = await stages.extractPublishedEvidence(
        options.task, transcript(history), previousState(publication).observationMemo, signal,
      );
      assertOnlineEvidence(evidence);
      return evidence;
    },
  };
  const executor = createTurnExecutor(store, sessionPorts, options.policy, options.now);
  const owner = Symbol("v36_trial_executor");
  function release() {
    if (ownedStores.get(store) === owner) ownedStores.delete(store);
    if (executorKey !== undefined && ownedPaths.get(executorKey) === owner) ownedPaths.delete(executorKey);
  }
  const runner = createAutoRecoveryRunner({
    status() {
      const status = store.read().status;
      if (terminal(status)) release();
      return status;
    },
    recoveryKind: () => store.read().recoveryKind,
    resume: executor.resume,
  }, options.recovery);
  const initialStatus = store.read().status;
  if (!terminal(initialStatus)) {
    ownedStores.set(store, owner);
    if (executorKey !== undefined) ownedPaths.set(executorKey, owner);
  }
  const start = () => { void runner.resume().catch(() => {}); };
  if (initialStatus === "processing_ai_turn" || initialStatus === "awaiting_recovery" && automatic(store.read().recoveryKind)) start();

  return {
    submit(clientSubmissionId: string, turnNumber: number, text: string) {
      const result = executor.submit(clientSubmissionId, turnNumber, text);
      if (result === "accepted") start();
      return result;
    },
    resume: runner.resume,
    end() {
      runner.stop();
      executor.end();
      release();
    },
    recordDisplayed: executor.recordDisplayed,
    queueAnalysis: () => queuePostDialogueAnalysis(store.read()),
  };
}
