import { isPartObservationVersion } from '../stimuli/part-geometry.ts';
import { SCRIPTED_OPENING_MODE, SCRIPTED_OPENING_TEXT, LEGACY_SCRIPTED_OPENING_TEXT, isOpeningMode } from './opening-mode.ts';
import { ParticipantUsageLedger } from '../web/participant-usage.ts';
import { PARTICIPANT_USAGE_ONLY } from '../web/participant-usage-policy.ts';
// v2 naming task: scattered unlabeled boards with opaque per-side ids, immediate
// asynchronous human messages, and private submissions scored only after both
// sides submit. The participant sees only their own scene and public events;
// the model sees only its own image, own anchors and public events.
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { createTrialV2, participantView, modelView, ROTATION_MODES, trialStimulusV2 } from "../stimuli/scatter-v2.mjs";
import { resolveFigureSelection, validateResolvedFigureSelection } from "../stimuli/figure-bank.ts";
import { scoreTrial as defaultScoreTrial, normalizeName } from "../scoring.mjs";
import { createHumanMessageQueue } from "../web/human-message-queue.mjs";
import { createDialogueV2 } from "./dialogue-v2.mjs";
import { NamingTaskError } from "../naming-error.mjs";
import { STRATEGIES } from "../judgment/instructions.mjs";
import { STATUSES } from "../judgment/schema.mjs";
import { normalizeName as normalizeAgreedName } from "../judgment/name-evidence.mjs";
import { selectParticipantJev, participantLunaClient, withParticipantJevTurn, restoreParticipantJevLedger,
  LegacyParticipantUsageLedger, participantInitialObservation } from "../web/participant-jev-wiring.ts";
import { allowsOrientationFallback, generateOpeningV17, hasVersionedViewpoint, isGenerationV17 } from "./generation-guard.ts";
import { researchHash } from "./research-profile.ts";
import { isDeferredAiExtractionGeneration } from "./deferred-ai-extraction.ts";
import { CLAIM_PRUNE_V3, isClaimPruneVersion } from "../memory/reference-graph.mjs";
import { agreedNamesFromLedger, memoryCapacityRejectedClaims, settleJevTurnTraces, settleAiPublicClaims } from "./jev-turn.ts";

import { hasUnifiedJudgment, isV26ParticipantProfile, isV27Runtime, v26FinalInstructions, v26RecordOptions } from "../v26/profile.ts";
import { v26FailedDeferredExtraction } from "../v26/deferred.ts";
import { consumeV26DeferredQaAnswer } from "../v26/state.ts";
import { createV26TurnRuntime } from "../v26/turn.ts";
import { savedV40Snapshot, v40SnapshotHeader } from "../jev-strategy-trial/v40-wiring-contract.ts";
import { savedV42Snapshot, savedV43Snapshot, v42SnapshotHeader } from "../jev-strategy-trial/v42-wiring-contract.ts";
import { V39_RESEARCH_VERSION } from "../jev-strategy-trial/v39-contract.ts";
import { savedV39Snapshot, v39SnapshotHeader } from "../jev-strategy-trial/extraction-contract.ts";
import { createV43TurnRuntime, v43RecordOptions, createV42TurnRuntime, v42RecordOptions, createV40TurnRuntime, v40RecordOptions,
  createV39TurnRuntime, v39RecordOptions, createV36TurnRuntime, MAX_V36_TRANSIENT_AUTO_RETRIES, V36TurnPaused, v36RecordOptions } from "../jev-strategy-trial/participant-runtime.ts";
import { V38_PARTICIPANT_PROFILE, V38_RUNTIME_VERSION } from "../jev-strategy-trial/contract.ts";
import { settleV38Publications } from "../jev-strategy-trial/turn.ts";

export const VERSION = 2;
const SCRIPTED_OPENING = "まず、どの図形から話しましょうか？";
const NAME_LIMIT = 200;
const clone = (value) => structuredClone(value);
// Research latency records keep enum-like codes only, never messages or bodies.
const errorCode = (error) => typeof error?.code === "string" && /^[a-z][a-z0-9_]{0,39}$/.test(error.code) ? error.code : "error";
const safeCodes = (values) => Array.isArray(values) ? values.map((value) => typeof value === "string" && /^[a-z][a-z0-9_]{0,59}$/.test(value) ? value : "invalid") : [];

/** Names keyed by the submitter's own opaque ids; null or "" means not agreed / unknown. */
export function validateNamesV2(value, slots) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new NamingTaskError("invalid_submission");
  const keys = Object.keys(value);
  if (keys.length !== slots.length || !slots.every((slot) => Object.hasOwn(value, slot))) throw new NamingTaskError("invalid_submission");
  return Object.fromEntries(slots.map((slot) => {
    const name = value[slot];
    if (name === null) return [slot, null];
    if (typeof name !== "string" || name.length > NAME_LIMIT) throw new NamingTaskError("invalid_submission");
    return [slot, name.trim() || null];
  }));
}

const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

/**
 * The rotation a trial uses. A restore keeps the mode its record was generated with; only a record
 * written before the field existed (no own options.rotationMode) is relative_pm90. A restore never
 * takes the caller's mode.
 */
function trialRotation(restore, rotationMode) {
  if (!restore) {
    if (!ROTATION_MODES.includes(rotationMode)) throw new NamingTaskError("invalid_options");
    return { mode: rotationMode, legacy: false };
  }
  if (!plain(restore.options)) throw new NamingTaskError("invalid_options");
  if (!Object.hasOwn(restore.options, "rotationMode")) {
    if (Object.hasOwn(restore, "stimulus")) throw new NamingTaskError("invalid_options");
    return { mode: "relative_pm90", legacy: true };
  }
  if (!ROTATION_MODES.includes(restore.options.rotationMode)) throw new NamingTaskError("invalid_options");
  return { mode: restore.options.rotationMode, legacy: false };
}

const FIGURE_STIMULUS_KEYS = ["bankVersion", "figureSetId", "figureIds", "selectionSeed", "selectionMode"];
/**
 * The figure selection a trial uses. undefined (a new trial without one, or an older record) keeps the exact
 * previous behavior and record shape. A restore takes only its own recorded selection, never the caller's.
 */
function trialFigures(restore, figureSelection, rotation) {
  try {
    if (!restore) {
      if (figureSelection === undefined) return null;
      return plain(figureSelection) && Object.hasOwn(figureSelection, "bankVersion")
        ? validateResolvedFigureSelection(figureSelection) : resolveFigureSelection(figureSelection);
    }
    if (!Object.hasOwn(restore.options, "figureSelection")) {
      if (plain(restore.stimulus) && FIGURE_STIMULUS_KEYS.some((key) => Object.hasOwn(restore.stimulus, key))) throw new Error("figures without selection");
      return null;
    }
    if (rotation.legacy) throw new Error("selection without rotation");
    return validateResolvedFigureSelection(restore.options.figureSelection);
  } catch { throw new NamingTaskError("invalid_options"); }
}

export function parseAiNamesV2(text, slots) {
  let value;
  try { value = JSON.parse(String(text).replace(/^\s*```(?:json)?|```\s*$/g, "").trim()); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.keys(value).length !== slots.length || !slots.every((slot) => Object.hasOwn(value, slot))) return null;
  if (!slots.every((slot) => value[slot] === null || (typeof value[slot] === "string" && value[slot].length <= NAME_LIMIT))) return null;
  return Object.fromEntries(slots.map((slot) => [slot, typeof value[slot] === "string" && value[slot].trim() ? value[slot].trim() : null]));
}

/**
 * @param {{ client, strategy, seed, referenceMemory?: boolean, runDir?: string | null, createTrial?, scoreTrial?,
 *   judge?: import('../judgment/schema.mjs').DialogueJudge | null, now?: () => number, restore?: object | null, onPersist?: Function | null,
 *   recoveryTimers?: {set(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>, clear(handle: ReturnType<typeof setTimeout>): void},
 *   decisionShadowClient?: {chooseAction(request: object): Promise<any>} | null,
 *   activeDecision?: {purpose: string, client: {chooseAction(request: object): Promise<any>}} | null,
 *   partObservationVersion?: import('../stimuli/part-geometry.ts').PartObservationVersion,
 *   openingMode?: import("./opening-mode.ts").OpeningMode, utteranceStyle?: string, rotationMode?: string, groundingShadow?: import('./grounding-shadow.ts').GroundingShadowOptions | null,
 *   memoryPruneVersion?: import("../memory/reference-graph.mjs").MemoryPruneVersion,
 *   localGrounding?: import('../local-grounding/contract.ts').LocalGroundingOptions | null,
 *   jevResearch?: import('../web/participant-jev-wiring.ts').JevResearchOptions<import('../web/participant-jev-wiring.ts').JevResearchLedger> | null,
 *   onLocalGroundingTrace?: ((record: import('./local-grounding-turn.ts').LocalGroundingResearchRecord) => unknown) | null }} options
 *   groundingShadow is a researcher-only, default-off shadow; a restored trial keeps it only if it started with it.
 */
export async function createNamingTaskV2({
  client, strategy, seed, referenceMemory = true, memoryPruneVersion, runDir = process.env.RESEARCH_RUN_DIR,
  createTrial = createTrialV2, scoreTrial = defaultScoreTrial, judge = null, now = () => Date.now(),
  recoveryTimers = { set(callback, delayMs) { const timer = setTimeout(callback, delayMs); timer.unref?.(); return timer; }, clear: clearTimeout },
  restore = null, onPersist = null, onPersistFailure = null, onPersistSlow = null, decisionShadowClient = null, activeDecision = null, utteranceStyle = "default",
  partObservationVersion = undefined, openingMode = undefined, groundingShadow = null, localGrounding = null, onLocalGroundingTrace = null, jevResearch = null, rotationMode = "relative_pm90", figureSelection = undefined,
}) {
  // Checked before any generation, observation or persist.
  const rotation = trialRotation(restore, rotationMode);
  const figures = trialFigures(restore, figureSelection, rotation);
  // Restored trials retain their recorded condition, including legacy memory-off trials.
  if (restore) referenceMemory = restore.options?.referenceMemory === undefined ? false : restore.options.referenceMemory;
  if (restore) {
    const saved = restore.options?.memoryPruneVersion;
    if ((memoryPruneVersion !== undefined && memoryPruneVersion !== saved) ||
        (Object.hasOwn(restore.options ?? {}, "memoryPruneVersion") && !isClaimPruneVersion(saved)) ||
        restore.queueState?.privateState?.graph?.memoryPruneVersion !== saved) throw new NamingTaskError("invalid_options");
    memoryPruneVersion = saved;
  }
  if (memoryPruneVersion !== undefined && (!isClaimPruneVersion(memoryPruneVersion) || !referenceMemory)) throw new NamingTaskError("invalid_options");
  const style = restore?.options?.utteranceStyle ?? utteranceStyle;
  const jev = selectParticipantJev(restore, jevResearch, { referenceMemory, strategy, style,
    legacy: [localGrounding, activeDecision, decisionShadowClient, groundingShadow] });
  const legacyMeter = jev?.ledger instanceof LegacyParticipantUsageLedger ? jev.ledger : null;
  if (memoryPruneVersion === CLAIM_PRUNE_V3 && !jev) throw new NamingTaskError("invalid_options");
  if (restore) {
    const saved = restore.options?.openingMode;
    if (openingMode !== undefined && openingMode !== saved ||
        Object.hasOwn(restore.options ?? {}, 'openingMode') && !isOpeningMode(saved)) throw new NamingTaskError('invalid_options');
    openingMode = saved;
  }
  if (restore) {
    const saved = restore.options?.partObservationVersion;
    if (partObservationVersion !== undefined && partObservationVersion !== saved ||
        Object.hasOwn(restore.options ?? {}, 'partObservationVersion') && !isPartObservationVersion(saved)) throw new NamingTaskError('invalid_options');
    partObservationVersion = saved;
  }
  if (partObservationVersion !== undefined && (!isPartObservationVersion(partObservationVersion) || !jev)) throw new NamingTaskError('invalid_options');
  if (openingMode !== undefined && !isOpeningMode(openingMode)) throw new NamingTaskError('invalid_options');
  // Preserve the actual greeting in previously saved scripted_v1 trials.
  const scriptedOpening = openingMode === SCRIPTED_OPENING_MODE
    ? (restore?.queueState?.events?.[0]?.text === LEGACY_SCRIPTED_OPENING_TEXT ? LEGACY_SCRIPTED_OPENING_TEXT : SCRIPTED_OPENING_TEXT)
    : SCRIPTED_OPENING;
  const generatedOpening = openingMode === undefined && isGenerationV17(jev?.generationRetryVersion);
  const dialogueRecoveryEnabled = !!jev && (Boolean(jev.v36 || jev.v39 || jev.v40 || jev.v42 || jev.v43) || !allowsOrientationFallback(jev.generationRetryVersion));
  let dialogueInterruption = restore?.dialogueInterruption;
  if (restore && Object.hasOwn(restore, "dialogueInterruption") &&
      ((!dialogueRecoveryEnabled && !(legacyMeter && dialogueInterruption === "budget_exhausted")) ||
        !["participant_paused", "budget_exhausted"].includes(dialogueInterruption) ||
        restore.status !== "dialogue" || restore.queueState?.closed !== false ||
        restore.queueState?.errorCode !== "ai_unavailable" ||
        !Array.isArray(restore.queueState.pendingHumanEventIds) || !restore.queueState.pendingHumanEventIds.length)) {
    throw new NamingTaskError("invalid_options");
  }
  if (!STRATEGIES.includes(strategy)) throw new NamingTaskError("invalid_strategy");
  // Luna records keep their attempts across restores; a malformed list is refused, never replaced.
  if (restore && !jev && Object.hasOwn(restore, "attempts") && !Array.isArray(restore.attempts)) throw new NamingTaskError("invalid_options");
  if (!Number.isSafeInteger(seed)) throw new NamingTaskError("invalid_seed");
  if (typeof referenceMemory !== "boolean") throw new NamingTaskError("invalid_options");
  // A restored trial keeps the style it started with, whatever the deployment now says.
  if (!["default", "concise"].includes(style)) throw new NamingTaskError("invalid_options");
  // Shadow records are private research data; they survive restore with the record.
  const grounding = restore && restore.options?.groundingShadow !== true ? null : groundingShadow;
  const local = restore && restore.options?.localGrounding !== true ? null : localGrounding;
  const groundingRecords = Array.isArray(restore?.groundingShadow) ? clone(restore.groundingShadow) : [];
  const directory = runDir ? await (await import("../naming-task.mjs")).outsideRepositoryDirectory(runDir) : null;
  const trial = createTrial({ seed, rotationMode: rotation.mode, ...(figures ? { figureSelection: figures } : {}) });
  // Generation-time angles; a restored record must match what is shown again.
  const stimulus = trialStimulusV2(trial);
  if (!stimulus || stimulus.rotationMode !== rotation.mode) throw new NamingTaskError("invalid_options");
  if (restore && !rotation.legacy && (JSON.stringify(restore.stimulus) !== JSON.stringify(stimulus) || restore.trialId !== trial.trialId)) {
    throw new NamingTaskError("invalid_options");
  }
  const scene = participantView(trial);
  const model = modelView(trial, { partObservationVersion });
  const humanSlots = scene.shapes.map((shape) => shape.id);
  const requests = restore?.requests ? clone(restore.requests) : [];
  // Private per-attempt timings; they survive restore with the record.
  const turnTimings = Array.isArray(restore?.turnTimings) ? clone(restore.turnTimings) : [];
  const jevTraces = jev && restore ? clone(restore.jevTraces) : [];
  // Attempts recorded before a restore; this construction's dialogue starts its own list from empty.
  const priorAttempts = Array.isArray(restore?.attempts) ? clone(restore.attempts) : [];
  const allAttempts = () => [...clone(priorAttempts), ...dialogue.getAttempts()];
  let aiPublicSettlement = jev && restore ? clone(restore.aiPublicSettlement) : null;
  let initialObservation = jev && restore ? clone(restore.initialObservation) : null;
  const usage = jev?.ledger instanceof ParticipantUsageLedger ? jev.ledger : null;
  const v26Profile = jev?.v26?.participantDialogueProfile;
  const v26 = isV26ParticipantProfile(v26Profile) ? jev.v26 : null;
  const v36 = jev?.v36;
  const v39 = jev?.v39;
  const v40 = jev?.v40;
  const v42 = jev?.v42;
  const v43 = jev?.v43;
  const staged = v43 ?? v42;
  const candidate = staged ?? v40 ?? v39;
  const strategyTrial = Boolean(v36 || candidate);
  const publicationDetails = Boolean(candidate || v36?.participantDialogueProfile === V38_PARTICIPANT_PROFILE);
  if (candidate && (candidate.resolved.manifest.rotationMode !== rotation.mode || openingMode !== SCRIPTED_OPENING_MODE ||
      memoryPruneVersion !== CLAIM_PRUNE_V3)) throw new NamingTaskError("invalid_options");
  const v26Versions = v26 ? v26RecordOptions(v26Profile) : null;
  const roleHistory = strategyTrial || isV27Runtime(v26Versions?.runtimeVersion) || hasUnifiedJudgment(v26Versions?.runtimeVersion);
  const deferredExtraction = Boolean(v26 || strategyTrial) || isDeferredAiExtractionGeneration(jev?.generationRetryVersion);
  const deferredTimings = deferredExtraction && Array.isArray(restore?.deferredAiExtractionTimings)
    ? clone(restore.deferredAiExtractionTimings) : [];
  let administrativelyInterrupted = false;
  let pendingPublicationId = null, publicationAtMs = null, deferredSaveFailed = false;
  let deferredCompletion = null;
  let v36InFlight = strategyTrial && !restore?.queueState?.closed ? restore?.queueState?.privateState?.inFlightTurn ?? null : null;
  const v36Paused = () => Boolean(v36InFlight?.fault);
  // Older v36 checkpoints used this marker for a system fault. Drop that marker on their next write.
  if (v36Paused() && dialogueInterruption === "participant_paused") dialogueInterruption = undefined;
  if (jev && restore && !usage) restoreParticipantJevLedger(jev.ledger, restore.jevLedger);
  if (dialogueInterruption === "budget_exhausted") {
    if (legacyMeter) dialogueInterruption = undefined;
    else if (usage || !jev?.ledger.stopReason()) throw new NamingTaskError("invalid_options");
  }
  const effectiveClient = jev ? participantLunaClient(client, jev.ledger, jev.profile) : client;
  // The queue runs one AI turn at a time, so every upstream call starts inside the
  // current attempt (requestSeq) or outside any turn (final submission: null).
  let currentRequestSeq = null;
  const trackingClient = {
    async complete(messages, options = {}) {
      const started = now(), requestSeq = currentRequestSeq;
      try {
        const response = await effectiveClient.complete(messages, options);
        requests.push({ kind: options.phase ?? "dialogue", status: "ok", model: response?.model ?? null,
          usage: response?.usage ?? null, latencyMs: now() - started, retryCount: response?.retryCount ?? 0, requestSeq });
        return response;
      } catch (error) {
        requests.push({ kind: options.phase ?? "dialogue", status: "error", httpStatus: Number.isInteger(error?.status) ? error.status : null,
          latencyMs: now() - started, retryCount: error?.retryCount ?? 0, requestSeq, errorCode: errorCode(error) });
        throw error;
      }
    },
  };
  const trackDecisions = (decisionClient, kind) => decisionClient && {
    async chooseAction(request) {
      const started = now(), requestSeq = currentRequestSeq;
      const purpose = ["decision_jev", "decision_luna"].includes(request?.purpose) ? request.purpose : null;
      try {
        const response = await decisionClient.chooseAction(request);
        requests.push({ kind, purpose, status: "ok", latencyMs: now() - started, requestSeq });
        return response;
      } catch (error) {
        requests.push({ kind, purpose, status: "error", latencyMs: now() - started, requestSeq, errorCode: errorCode(error) });
        throw error;
      }
    },
  };
  // v26 builds its own runtime here; createDialogueV2 (dialogue-v2.mjs) is left byte-identical for the old S4 prompt-source manifest.
  if (v26 && (!referenceMemory || activeDecision || decisionShadowClient || grounding || !jev.localGrounding)) throw new NamingTaskError("invalid_options");
  // Capture one record per extraction call, including the separate format repair.
  async function trackExtraction(messages, options) {
    const started = now(), requestSeq = currentRequestSeq, kind = options.phase;
    try {
      const result = await v39.sendOnce(messages, options);
      if (result.kind === "ok") {
        requests.push({ kind, status: "ok", model: result.model, usage: result.usage,
          latencyMs: now() - started, retryCount: 0, requestSeq });
      } else {
        requests.push({ kind, status: "error", httpStatus: result.httpStatus, latencyMs: now() - started,
          retryCount: 0, requestSeq, errorCode: result.kind });
      }
      return result;
    } catch (error) {
      requests.push({ kind, status: "error", httpStatus: Number.isInteger(error?.status) ? error.status : null,
        latencyMs: now() - started, retryCount: 0, requestSeq, errorCode: errorCode(error) });
      throw error;
    }
  }

  const turnRows = new Map();
  function onV39Turn(row) {
    if (!row || typeof row.humanEventId !== "string" || !Number.isSafeInteger(row.requestSeq)) return;
    const key = row.humanEventId + "/" + row.requestSeq;
    const previous = turnRows.get(key);
    // A deferred extraction only knows the publication key and its own result.
    const known = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
    turnRows.set(key, previous ? { ...previous, ...known } : row);
  }
  if (v39 && restore?.v39Research?.version === V39_RESEARCH_VERSION && Array.isArray(restore.v39Research.turns)) {
    for (const row of restore.v39Research.turns) onV39Turn(clone(row));
  }
  function v39Research(state) {
    const turns = clone([...turnRows.values()]);
    const published = new Map(state.judgments.map(turn => [turn.jevTurn.attemptNumber, turn]));
    for (const row of turns) {
      const turn = published.get(row.requestSeq);
      row.aiEventId = turn?.lastEventId === row.humanEventId ? "event-" + turn.aiPublic.aiSeq : null;
    }
    return { version: V39_RESEARCH_VERSION, turns };
  }
  const strategyPorts = strategyTrial && {
    own: { ownImage: { mimeType: model.mimeType, base64: model.png.toString("base64") },
      ownAnchors: model.anchors.map(({ id, bbox, centroid }) => ({ id, bbox: { ...bbox }, centroid: { ...centroid } })) },
    strategy, client: trackingClient, observer: jev.observer, timeouts: jev.profile.timeouts,
    onJevTurnTrace: (record) => { jevTraces.push(clone(record)); },
  };
  async function persistCandidateFlight(snapshot) {
    checkAdminInterruption();
    const state = queue.getDurableState();
    const flight = snapshot.state.inFlightTurn;
    if (closed || state.closed || !flight || state.requestSeq !== currentRequestSeq ||
        state.events.at(-1)?.id !== flight.humanEventId || state.pendingHumanEventIds[0] !== flight.humanEventId ||
        snapshot.profileSha256 !== candidate.resolved.pin.profileSha256) throw new NamingTaskError("invalid_options");
    v36InFlight = flight;
    await persist();
    checkAdminInterruption();
  }
  const dialogue = staged ? (v43 ? createV43TurnRuntime : createV42TurnRuntime)({
    ...strategyPorts, resolved: staged.resolved,
    ...(staged.decideVisual ? { decideVisual: staged.decideVisual } : {}),
    onPersistInFlight: persistCandidateFlight,
  }) : v40 ? createV40TurnRuntime({
    ...strategyPorts, resolved: v40.resolved,
    ...(v40.decideVisual ? { decideVisual: v40.decideVisual } : {}),
    onPersistInFlight: persistCandidateFlight,
  }) : v39 ? createV39TurnRuntime({
    ...strategyPorts, v39: { ...v39, sendOnce: trackExtraction }, onV39Turn,
    onPersistInFlight: persistCandidateFlight,
  }) : v36 ? createV36TurnRuntime({
    ...strategyPorts, jev: v36.jev, profileSha256: jev.v36ProfileSha256,
    participantDialogueProfile: v36.participantDialogueProfile, rotationMode: rotation.mode,
    async onPersistInFlight(state) {
      checkAdminInterruption();
      if (closed || queue.getSnapshot().lastEventId !== state.inFlightTurn?.humanEventId) throw new NamingTaskError("invalid_options");
      v36InFlight = state.inFlightTurn;
      await persist();
    },
  }) : v26 ? createV26TurnRuntime({
    own: { ownImage: { mimeType: model.mimeType, base64: model.png.toString("base64") },
      ownAnchors: model.anchors.map(({ id, bbox, centroid }) => ({ id, bbox: { ...bbox }, centroid: { ...centroid } })),
      ...(model.parts ? { ownParts: model.parts } : {}) },
    strategy, strategyPolicy: v26Versions.strategyPolicy, runtimeVersion: v26Versions.runtimeVersion,
    profileSha256: jev.v26ProfileSha256, client: trackingClient, observer: jev.observer,
    classifier: jev.localGrounding.classifier, planTransport: v26.planTransport, aiPublicTransport: jev.localGrounding.aiPublicTransport,
    timeouts: jev.profile.timeouts, ...(jev.localGrounding.researchLimits === undefined ? {} : { researchLimits: jev.localGrounding.researchLimits }),
    finalInstructions: v26FinalInstructions(model.anchors.length),
    onJevTurnTrace: (record) => { jevTraces.push(clone(record)); },
  }) : createDialogueV2({ client: trackingClient, strategy, image: { mimeType: model.mimeType, base64: model.png.toString("base64") },
    anchors: model.anchors, ...(model.parts ? { ownParts: model.parts } : {}), judge, referenceMemory, memoryPruneVersion, decisionShadowClient: trackDecisions(decisionShadowClient, "decision_shadow"),
    activeDecision: activeDecision && { ...activeDecision, client: trackDecisions(activeDecision.client, "decision_active") }, utteranceStyle: style,
    groundingShadow: grounding, onGroundingShadow: grounding ? (record) => { groundingRecords.push(record); } : null,
    localGrounding: local, onLocalGroundingTrace,
    ...(jev ? { decisionMode: "jev", observer: jev.observer, jevDecision: jev.jevDecision,
      ...(jev.technicalTrial ? { technicalTrial: clone(jev.technicalTrial) } : {}),
      localGrounding: jev.localGrounding, ...(usage || legacyMeter ? { usagePolicy: PARTICIPANT_USAGE_ONLY } : {}), maxReobservations: jev.profile.maxReobservations,
      rotationMode: rotation.mode,
      interventionPolicy: jev.profile.interventionPolicy, decisionTimeoutMs: jev.profile.timeouts.decisionMs,
      ...(jev.profile.questionLayout !== "two_stage_v1" ? { questionLayout: jev.profile.questionLayout } : {}),
      ...(jev.profile.dialoguePolicy ? { dialoguePolicy: jev.profile.dialoguePolicy } : {}),
      ...(jev.participantPrompts ? { participantPrompts: true } : {}),
      generationRetryVersion: jev.generationRetryVersion,
      ...(jev.postGenerationCheck ? { postGenerationCheck: jev.postGenerationCheck } : {}),
      ...(deferredExtraction ? { deferredAiExtractionProfileSha256: researchHash(jev.profile) } : {}),
      judgmentMaterialVersion: jev.profile.judgmentMaterialVersion,
      newTrialAgreeNameScopeVersion: jev.newTrialAgreeNameScopeVersion,
      onJevTurnTrace: (record) => {
        jevTraces.push(clone(record));
        if (!usage && Object.values(record.aiPublic?.stages ?? {}).some(stage => stage.error === "cost_cap")) jev.ledger.stop("cost_cap");
      } } : {}),
    onResearchUpdate: () => persist().catch(() => {}) });
  // The queue must never see an uninitialized Jev state, even on a zero-turn submission.
  let initialPrivateState;
  if (jev && restore) {
    try {
      if (strategyTrial) {
        const saved = v43 ? savedV43Snapshot(restore.v43Snapshot, restore.queueState.privateState, v43.resolved.pin)
          : v42 ? savedV42Snapshot(restore.v42Snapshot, restore.queueState.privateState, v42.resolved.pin)
          : v40 ? savedV40Snapshot(restore.v40Snapshot, restore.queueState.privateState, v40.resolved.pin)
          : v39 ? savedV39Snapshot(restore.v39Snapshot, restore.queueState.privateState, v39.resolved.pin)
          : restore.queueState.privateState;
        initialPrivateState = dialogue.restorePrivateState(saved, restore.queueState.events, restore.initialObservation?.memoSha256);
        v36InFlight = restore.queueState.closed ? null : initialPrivateState.inFlightTurn;
      }
      else dialogue.snapshotGraph(restore.queueState.privateState, restore.queueState.events);
    }
    catch { throw new NamingTaskError("invalid_options"); }
    if (!strategyTrial) initialPrivateState = restore.queueState.privateState;
  } else if (jev) {
    initialPrivateState = await dialogue.initializePrivateState();
    initialObservation = participantInitialObservation(jev.observer) ?? {
      audit: null, memoSha256: researchHash(initialPrivateState.observationMemo) };
  } else initialPrivateState = dialogue.initialPrivateState();
  const v39Snapshot = v39 && v39SnapshotHeader(dialogue.snapshot(initialPrivateState));
  const v40Snapshot = v40 && v40SnapshotHeader(dialogue.snapshot(initialPrivateState));
  const stagedSnapshot = staged && v42SnapshotHeader(dialogue.snapshot(initialPrivateState));
  async function timedAiTurn(input) {
    const attemptIndex = dialogue.getAttempts().length;
    const timing = { requestSeq: input.requestSeq, lastEventId: input.lastEventId, pendingEventIds: input.pendingHumanEvents.map((event) => event.id),
      startedAtMs: now(), endedAtMs: null, outcome: "running", errorCode: null, judgeAttempts: null, validationFailures: [],
      judgeFallback: false, guardRegenerated: false, guardFallback: false,
      ...(deferredExtraction ? { humanAcceptedAtMs: Date.parse(input.pendingHumanEvents.at(-1).at), publicationDurableAtMs: null } : {}) };
    turnTimings.push(timing);
    if (deferredExtraction) {
      const source = input.events.filter(event => event.speaker === "ai").at(-1);
      const previous = deferredTimings.findLast(entry => entry.eventId === source?.id &&
        (entry.status === "complete" || roleHistory && entry.durableAtMs !== null));
      if (previous && previous.nextHumanProcessingAtMs === null) {
        previous.nextHumanAcceptedAtMs = Date.parse(input.pendingHumanEvents[0].at);
        previous.nextHumanProcessingAtMs = timing.startedAtMs;
      }
    }
    currentRequestSeq = input.requestSeq;
    try {
      if (usage || legacyMeter) await persist(); // Ensure the accepted input and clientId are durable before any RPC.
      // v26 consumes the separate Q result with the next turn, while the queue retains it on a failed attempt.
      if (v26) input = { ...input, privateState: consumeV26DeferredQaAnswer(input.privateState, input.events) };
      if (strategyTrial && v36InFlight?.humanEventId === input.lastEventId) input.privateState = { ...input.privateState, inFlightTurn: v36InFlight };
      const result = await (usage ? usage.runTurn(input.lastEventId, input.signal, () => dialogue.runAiTurn(input)) : jev ? withParticipantJevTurn(jev.ledger, input.requestSeq, () => dialogue.runAiTurn(input)) : dialogue.runAiTurn(input));
      if (jev?.ledger.halted) throw new NamingTaskError("ai_unavailable");
      if (jev?.namingRestoreVersion) {
        const trace = jevTraces.at(-1);
        if (trace?.status === "staged" && trace.lastEventId === input.lastEventId && trace.aiPublic) {
          const application = trace.aiPublic.application;
          const nameIds = new Set(application.nameIds);
          // Keep the dependencies before a later turn can prune them. The usual trace settlement still identifies the committed attempt.
          application.nameAcceptances = result.privateState.graph.records
            .filter(claim => claim.kind === "claim" && claim.act === "name_accept" && nameIds.has(claim.id))
            .map(({ id, respondsTo }) => ({ id, respondsTo }));
        }
      }
      timing.outcome = "returned";
      return result;
    } catch (error) {
      timing.outcome = error?.name === "AbortError" ? "superseded" : "error";
      if (timing.outcome === "error") {
        timing.errorCode = errorCode(error);
        if (strategyTrial && error instanceof V36TurnPaused) timing.recoveryKind = error.fault.kind;
        else if (strategyTrial && !input.signal.aborted && !v36Paused() && v36InFlight?.transientRetries >= MAX_V36_TRANSIENT_AUTO_RETRIES) {
          // Accounting and storage can fail before the runtime has entered its first stage.
          await pauseExhaustedV36Turn();
          timing.recoveryKind = "transient_exhausted";
        }
      }
      throw error;
    } finally {
      timing.endedAtMs = now();
      if (currentRequestSeq === input.requestSeq) currentRequestSeq = null;
      const attempt = dialogue.getAttempts()[attemptIndex];
      if (attempt) {
        timing.judgeAttempts = Number.isSafeInteger(attempt.validation?.attempts) ? attempt.validation.attempts : null;
        timing.validationFailures = safeCodes(attempt.validation?.failures);
        timing.judgeFallback = attempt.validation?.fallback === true;
        timing.guardRegenerated = attempt.generationGuard?.regenerated === true;
        timing.guardFallback = attempt.generationGuard?.fallback === true;
      }
    }
  }
  let initialQueue = restore?.queueState;
  const savedClosedV36Pending = strategyTrial && initialQueue?.closed ? initialQueue.pendingHumanEventIds : null;
  if (strategyTrial && initialQueue) {
    initialQueue = { ...initialQueue, privateState: initialPrivateState,
      // A closed v36 trial retains its unanswered event in the record, but the restored queue cannot dispatch it.
      ...(initialQueue.closed && { pendingHumanEventIds: [] }) };
  }
  function traceIndexForExtraction(job, privateState) {
    const prior = privateState.judgments.at(-1);
    return jevTraces.findLastIndex(record => record.turnIndex === prior?.turnIndex &&
      record.lastEventId === job.humanEventId && record.attemptNumber === prior?.jevTurn.attemptNumber);
  }
  if (deferredExtraction && initialQueue?.privateState.deferredAiExtraction) {
    initialQueue = clone(initialQueue);
    const job = initialQueue.privateState.deferredAiExtraction;
    if (initialQueue.closed || initialQueue.requestSeq !== job.requestSeq ||
        (strategyTrial ? traceIndexForExtraction(job, initialQueue.privateState) < 0 :
          !jevTraces[traceIndexForExtraction(job, initialQueue.privateState)]?.aiPublic)) throw new NamingTaskError("invalid_options");
    if (job.state === "running" || candidate && job.state === "failed" && job.error === "delivery_unknown") {
      job.state = "failed"; job.error = "delivery_unknown";
      const timing = deferredTimings.findLast(entry => entry.eventId === job.eventId && entry.status === "running");
      if (timing) timing.status = "delivery_unknown";
    }
  }
  async function openingText() {
    try {
      return await generateOpeningV17(messages => trackingClient.complete(messages, { phase: "generation" }));
    } catch { return null; } // Usage and request diagnostics retain closed codes.
  }
  async function saveDeferredState() {
    try {
      await persist();
      if (administrativelyInterrupted) return false;
      if (pendingPublicationId !== null) {
        pendingPublicationId = null;
        publicationAtMs = now();
        if (deferredExtraction) turnTimings.at(-1).publicationDurableAtMs = publicationAtMs;
      }
      deferredSaveFailed = false;
      return true;
    } catch {
      if (!administrativelyInterrupted) deferredSaveFailed = true;
      return false;
    }
  }
  async function afterPublication(event) {
    pendingPublicationId = event.id;
    clearV36Flight();
    return saveDeferredState();
  }
  function clearV36Flight() {
    if (!strategyTrial) return;
    v36InFlight = null;
    dialogue.clearInFlight();
  }
  async function finalizeDeferredExtraction(replacePrivateState) {
    // The queue holds the running job until the record has the result.
    // A failed write leaves this candidate available for retry without an RPC.
    const completion = deferredCompletion;
    if (!await saveDeferredState() || !replacePrivateState(completion.privateState)) return false;
    jevTraces[completion.traceIndex] = completion.trace;
    completion.timing.durableAtMs = now();
    deferredCompletion = null;
    if (!completion.failed) publicationAtMs = null;
    return !completion.failed;
  }
  async function beforeRequest({ state, replacePrivateState, signal, retry }) {
    if (administrativelyInterrupted || signal.aborted) return false;
    if (v36Paused()) return false;
    if (deferredCompletion) return retry && finalizeDeferredExtraction(replacePrivateState);
    if (deferredSaveFailed && (!retry || !await saveDeferredState())) return false;
    const privateState = state.privateState;
    const job = privateState.deferredAiExtraction;
    if (!job) return true;
    if ((!roleHistory && job.state === "failed" && !retry) || usage?.halted) return false;
    const traceIndex = traceIndexForExtraction(job, privateState);
    const trace = jevTraces[traceIndex];
    if ((!strategyTrial ? !trace?.aiPublic : !trace) || !dialogue.completeDeferredAiExtraction) return false;
    const priorFailure = roleHistory && job.state === "failed" ? job.error : null;
    const priorStatus = priorFailure || (candidate && job.state === "running" ? "running" : null);
    const recordedTiming = priorStatus && deferredTimings.findLast(entry => entry.eventId === job.eventId &&
      (!candidate || entry.requestSeq === job.requestSeq) && entry.status === priorStatus);
    const timing = recordedTiming || { eventId: job.eventId, requestSeq: job.requestSeq, publishedAtMs: publicationAtMs,
      startedAtMs: now(), finishedAtMs: null, durableAtMs: null, status: "running",
      nextHumanAcceptedAtMs: null, nextHumanProcessingAtMs: null };
    if (!recordedTiming) deferredTimings.push(timing);
    if (strategyTrial) {
      if (!priorFailure) {
        job.state = "running";
        if (!replacePrivateState(privateState) || !await saveDeferredState() || signal.aborted) return false;
      }
      let assessed;
      try {
        currentRequestSeq = job.requestSeq;
        assessed = await usage.runTurn(job.humanEventId, signal,
          () => dialogue.completeDeferredAiExtraction(privateState, state.events, null, signal));
      } catch (error) {
        if (candidate && !priorFailure && !signal.aborted && !administrativelyInterrupted) {
          // A dispatch exception can leave delivery unknown in the warm process too.
          job.state = "failed";
          job.error = "delivery_unknown";
          timing.status = job.error;
          if (replacePrivateState(privateState)) await saveDeferredState();
        }
        throw error;
      } finally {
        if (currentRequestSeq === job.requestSeq) currentRequestSeq = null;
      }
      if (signal.aborted || administrativelyInterrupted) return false;
      timing.finishedAtMs ??= now();
      const extractionStatus = assessed.pendingEvidence.status;
      timing.status = extractionStatus === "assessed" ? "complete" : priorFailure ?? "unassessed";
      deferredCompletion = { privateState: assessed, traceIndex, trace: { ...trace, extractionStatus,
        ...(publicationDetails && { extractedQuoteIds: assessed.pendingEvidence.quotes }) }, timing, failed: false };
      return finalizeDeferredExtraction(replacePrivateState);
    }
    let pending;
    const research = clone(trace.aiPublic);
    if (!priorFailure) {
      job.state = "running"; job.error = null;
      if (!replacePrivateState(privateState) || !await saveDeferredState() || signal.aborted) return false;
      try {
        currentRequestSeq = job.requestSeq;
        const work = () => dialogue.completeDeferredAiExtraction(privateState, state.events, research, signal);
        pending = await (usage ? usage.runTurn(job.humanEventId, signal, work) : work());
      } catch {
        pending = null;
      } finally {
        if (currentRequestSeq === job.requestSeq) currentRequestSeq = null;
      }
    }
    if (signal.aborted || administrativelyInterrupted) return false;
    timing.finishedAtMs ??= now();
    const failed = usage?.halted || (!roleHistory && (!pending || pending.status === "failed"));
    if (failed) {
      job.state = "failed"; job.error = usage?.halted ? "model_mismatch" :
        job.schemaVersion === "deferred_ai_classification_v1" ? "classification_failed" : "extraction_failed";
      timing.status = job.error;
    } else {
      // Store the gap against the original publication before processing another turn.
      pending ??= v26FailedDeferredExtraction(job, research);
      privateState.aiPublic.pending = pending;
      // Persist the v26-only Q decision with the completed job without changing the legacy pending payload.
      if (v26 && research.qaAnswer) privateState.pendingQaAnswer = research.qaAnswer;
      delete privateState.deferredAiExtraction;
      timing.status = pending.status === "failed" ? priorFailure ?? "extraction_failed" : "complete";
    }
    deferredCompletion = { privateState, traceIndex, trace: { ...trace, aiPublic: research }, timing, failed };
    return finalizeDeferredExtraction(replacePrivateState);
  }
  const createQueue = (opening, saved) => createHumanMessageQueue({ runAiTurn: timedAiTurn, initialPrivateState, now,
    afterPublication, beforeRequest,
    initialEvents: opening === null ? [] : [{ speaker: "ai", text: opening, nonReferential: true }],
    ...(saved ? { initialState: saved } : {}) });
  const opening = generatedOpening ? restore ? null : await openingText() : scriptedOpening;
  if (openingMode && restore) {
    const first = initialQueue?.events?.[0];
    if (first?.speaker !== 'ai' || first.nonReferential !== true || first.text !== scriptedOpening ||
        restore.events?.[0]?.origin !== 'scripted_opening' || restore.events[0].text !== first.text) throw new NamingTaskError('invalid_options');
  }
  if (generatedOpening && restore) {
    const events = initialQueue.events;
    if (!Array.isArray(events) || (events.length ? events[0]?.speaker !== "ai" || events[0]?.nonReferential !== true ||
        restore.events?.[0]?.origin !== "generated_opening" || restore.events[0].text !== events[0].text :
        initialQueue.errorCode !== "ai_unavailable" || initialQueue.closed || initialQueue.pendingHumanEventIds.length ||
        initialPrivateState.judgments.length)) throw new NamingTaskError("invalid_options");
  }
  if (generatedOpening && !restore && opening === null) {
    // Admit the empty, recoverable trial so a failed opening does not strand
    // the assignment or create a second usage ledger on retry.
    initialQueue = { privateState: initialPrivateState, events: [], pendingHumanEventIds: [], clients: [],
      closed: false, errorCode: "ai_unavailable", requestSeq: 0, lastMillis: 0 };
  }
  let queue = createQueue(opening, initialQueue);
  let openingWritePending = false;
  const openingPending = () => generatedOpening && (openingWritePending || queue.getSnapshot().events.length === 0);
  const recordId = restore?.recordId ?? randomUUID();
  const startedAt = restore?.startedAt ?? new Date(now()).toISOString();
  let humanSubmission = restore?.humanSubmission ?? null, aiSubmission = restore?.aiSubmission ?? null,
    result = restore?.scoring?.result ?? null, closed = restore?.closed ?? false,
    finalError = restore?.finalError ?? null;
  let persistencePending = false, recoveryReady = false;
  let durableEventCount = initialQueue?.events.length ?? 0;
  let closedDurable = closed;
  let humanSubmissionDurable = humanSubmission !== null, aiSubmissionDurable = aiSubmission !== null, resultDurable = result !== null;

  function publicEvents() {
    return queue.getSnapshot().events.map(({ id, speaker, text, at, clientId }) => ({ id, speaker, text, at,
      ...(speaker === "human" && clientId !== undefined ? { clientId } : {}) }));
  }

  // A stopped generation retains the queue, including on a process restore.
  function markBudgetInterruption(snapshot) {
    if (!dialogueRecoveryEnabled || usage || legacyMeter || snapshot.status !== "error") return;
    const reason = jev.ledger.stopReason();
    if (!reason) return;
    dialogueInterruption = "budget_exhausted";
    if (!jev.ledger.halted) jev.ledger.stop(reason);
  }

  // Writes are serialized; each writes the latest state.
  let writing = Promise.resolve();
  // A failed write used to vanish: its callers (a finished turn, a research update) discard the rejection. Each failure is kept as a closed code and a time,
  // reported once to onPersistFailure (the server's standard error), and carried in the next record that is written (research metadata, never shown to a participant).
  const PERSIST_FAILURE_LIMIT = 20;
  const PERSIST_CODES = new Set(["record_build_failed", "record_store_rejected", "record_invalid", "owner_expired", "record_write_failed"]);
  // Sub-reasons of record_store_rejected (a store rejection folds several causes into one error code).
  const PERSIST_REASONS = new Set(["cas_conflict", "owner_expired", "record_deleted", "owner_state_invalid", "store_invalid", "store_io", "size_limit", "store_unknown",
    // Sub-reasons of record_build_failed: the record's own assembly threw before any write.
    "build_state_invalid", "build_graph_invalid", "build_clone_failed", "build_unknown"]);
  // Closed classification of a build exception; never its message, stack or text.
  function buildReason(error) {
    try {
      if (error?.name === "DataCloneError") return "build_clone_failed";
      const code = error?.code;
      if (code === "invalid_state") return "build_state_invalid";
      if (["invalid_graph", "missing_provenance", "future_antecedent", "invalid_retraction", "capacity_exceeded", "invalid_record", "duplicate_id"].includes(code)) return "build_graph_invalid";
    } catch { /* A hostile getter is unknown. */ }
    return "build_unknown";
  }
  const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
  // A restored history is accepted only in the closed form this code writes.
  const persistFailures = Array.isArray(restore?.persistFailures) ? restore.persistFailures.filter((entry) =>
    entry && PERSIST_CODES.has(entry.code) && typeof entry.at === "string" && ISO_TIME.test(entry.at) && Number.isFinite(Date.parse(entry.at)))
    .slice(-PERSIST_FAILURE_LIMIT).map(({ code, at, reason }) => ({ code, at, ...(PERSIST_REASONS.has(reason) ? { reason } : {}) })) : [];
  let persistStage = "build";
  function persistFailureFields(error) {
    if (persistStage === "build") return { code: "record_build_failed", reason: buildReason(error) };
    switch (error?.code) {
      case "trial_unavailable": return { code: "record_store_rejected", reason: PERSIST_REASONS.has(error?.reason) ? error.reason : "store_unknown" };
      case "assignment_record_invalid": return { code: "record_invalid" };
      case "owner_expired": return { code: "owner_expired" };
      default: return { code: "record_write_failed" };
    }
  }
  function notePersistFailure(error) {
    let at;
    try { at = new Date(now()).toISOString(); } catch { at = new Date(0).toISOString(); }
    const failure = { ...persistFailureFields(error), at };
    persistFailures.push(failure);
    if (persistFailures.length > PERSIST_FAILURE_LIMIT) persistFailures.splice(0, persistFailures.length - PERSIST_FAILURE_LIMIT);
    try { if (typeof onPersistFailure === "function") onPersistFailure({ ...failure }); } catch { /* A reporting failure never changes the write's outcome. */ }
  }
  async function guardedWrite() {
    persistStage = "build";
    const eventCount = queue.getSnapshot().events.length;
    const savedClosed = closed;
    const savedHuman = humanSubmission, savedAi = aiSubmission, savedResult = result;
    try {
      await writeRecord();
      durableEventCount = eventCount;
      closedDurable = savedClosed;
      humanSubmissionDurable = savedHuman !== null;
      aiSubmissionDurable = savedAi !== null;
      resultDurable = savedResult !== null;
      persistencePending = false;
    } catch (error) {
      persistencePending = true;
      notePersistFailure(error);
      if (recoveryReady) scheduleRecovery();
      throw error;
    }
  }
  // Writes are serialized, and each one writes the latest state at the moment it starts. So at most one write needs to wait behind the running one:
  // a persist() that arrives while a write is queued but not started joins it (the state it asked to save is written by that very write).
  // A call that arrives after a write has started queues a new one, so a change made after the start is still written afterwards.
  // Every caller still gets the outcome of a write that began after its call; a failed write rejects all of its callers, as before.
  let queuedWrite = null;
  const PERSIST_SLOW_MS = 10000;
  // A call that joined a queued write used to have a write of its own. If the shared write fails, each joined call therefore gets one more attempt (all of them together,
  // in one further write), so a transient failure cannot leave the latest state unwritten just because several calls had merged; a failure of that attempt is final.
  function persist(retryOnFailure = true) {
    if (queuedWrite) {
      queuedWrite.joined++;
      const shared = queuedWrite.promise;
      return retryOnFailure ? shared.catch(() => persist(false)) : shared;
    }
    const entry = { joined: 0, queuedAt: now(), promise: null };
    const run = async () => {
      queuedWrite = null;                                  // started: later calls queue the next write
      const startedAt = now();
      try { await guardedWrite(); }
      finally {
        const waited = startedAt - entry.queuedAt, took = now() - startedAt;
        if ((waited >= PERSIST_SLOW_MS || took >= PERSIST_SLOW_MS) && typeof onPersistSlow === "function") {
          try { onPersistSlow({ waitedMs: Math.max(0, Math.round(waited)), tookMs: Math.max(0, Math.round(took)), joined: entry.joined }); } catch { /* diagnostics only */ }
        }
      }
    };
    entry.promise = writing.then(run, run);
    queuedWrite = entry;
    writing = entry.promise.catch(() => {});
    return entry.promise;
  }
  async function writeRecord() {
    if (administrativelyInterrupted || !directory && !onPersist) return;
    const snapshot = queue.getSnapshot();
    markBudgetInterruption(snapshot);
    const durableQueue = queue.getDurableState();
    const completion = deferredCompletion;
    if (completion) durableQueue.privateState = clone(completion.privateState);
    if (strategyTrial) {
      durableQueue.privateState.inFlightTurn = !durableQueue.closed && durableQueue.events.at(-1)?.id === v36InFlight?.humanEventId
        ? clone(v36InFlight) : null;
      if (durableQueue.privateState.inFlightTurn?.fault) durableQueue.errorCode = "ai_unavailable";
      if (durableQueue.closed && savedClosedV36Pending) durableQueue.pendingHumanEventIds = [...savedClosedV36Pending];
    }
    const privateState = durableQueue.privateState;
    const savedTraces = completion ? jevTraces.map((trace, index) => index === completion.traceIndex ? completion.trace : trace) : jevTraces;
    const settled = jev && settleJevTurnTraces(savedTraces, privateState);
    const record = {
      recordId, version: VERSION, trialId: trial.trialId, seed, strategy, startedAt, updatedAt: new Date(now()).toISOString(),
      options: { visualAid: false, ...(partObservationVersion ? { partObservationVersion } : {}), ...(openingMode ? { openingMode } : {}), referenceMemory, ...(memoryPruneVersion ? { memoryPruneVersion } : {}), decisionShadow: Boolean(decisionShadowClient), activeDecision: activeDecision?.purpose ?? null, utteranceStyle: style,
        // Legacy records keep their original shape; they never gain rotation fields on restore.
        ...(rotation.legacy ? {} : { rotationMode: rotation.mode }),
        // Present only for a trial that selected figures, so earlier records keep their shape.
        ...(figures ? { figureSelection: clone(figures) } : {}),
        // Present only when on, so default-off records keep their previous shape.
        ...(grounding ? { groundingShadow: true } : {}), ...(local ? { localGrounding: true } : {}),
        ...(!jev && restore?.options?.jevResearch === false ? { jevResearch: false } : {}),
        ...(staged ? { jevResearch: true, participantDialogueProfile: staged.participantDialogueProfile,
          profileSha256: staged.resolved.pin.profileSha256, ...(v43 ? v43RecordOptions : v42RecordOptions),
        } : v40 ? { jevResearch: true, participantDialogueProfile: v40.participantDialogueProfile,
          profileSha256: v40.resolved.pin.profileSha256, ...v40RecordOptions,
        } : v39 ? { jevResearch: true, participantDialogueProfile: v39.participantDialogueProfile,
          profileSha256: v39.resolved.pin.profileSha256, ...v39RecordOptions,
        } : v36 ? { jevResearch: true, participantDialogueProfile: v36.participantDialogueProfile,
          profileSha256: jev.v36ProfileSha256, ...v36RecordOptions(v36.participantDialogueProfile),
        } : v26 ? { jevResearch: true, participantDialogueProfile: v26Profile,
          profileSha256: jev.v26ProfileSha256, ...v26RecordOptions(v26Profile),
        } : jev ? { jevResearch: true, profileSha256: researchHash(jev.profile), interventionPolicy: clone(jev.profile.interventionPolicy), ...(jev.technicalTrial ? { technicalTrial: clone(jev.technicalTrial) } : {}),
          // two_stage_v2 records name their layout; two_stage_v1 records keep their previous shape.
          ...(jev.profile.questionLayout !== "two_stage_v1" ? { questionLayout: jev.profile.questionLayout } : {}),
          // The policy a new two_stage_v3 trial was created with; a record without one never gains it.
          ...(jev.profile.dialoguePolicy ? { dialoguePolicy: jev.profile.dialoguePolicy } : {}),
          ...(jev.namingRestoreVersion ? { jevNamingRestoreVersion: jev.namingRestoreVersion } : {}),
          ...(jev.postGenerationCheck ? { postGenerationCheck: jev.postGenerationCheck } : {}),
          ...(hasVersionedViewpoint(jev.generationRetryVersion) ? { generationRetryVersion: jev.generationRetryVersion } : {}) } : {}) },
      ...(rotation.legacy ? {} : { stimulus: clone(stimulus) }),
      status: result ? "completed" : closed ? "submitting" : "dialogue",
      // Origin is research metadata only; queue/model/participant events stay ordinary public speech.
      events: snapshot.events.map((event) => event.seq === 1 && event.speaker === "ai" && (generatedOpening || event.text === scriptedOpening)
        ? { ...event, origin: generatedOpening ? "generated_opening" : "scripted_opening" } : event),
      // Same role/content shape as v1 so offline metrics apply unchanged.
      publicHistory: snapshot.events.map((e) => ({ role: e.speaker === "human" ? "user" : "assistant", content: e.text })),
      judgments: privateState.judgments, attempts: allAttempts(), ownLedger: privateState.ledger,
      ...(grounding || groundingRecords.length ? { groundingShadow: clone(groundingRecords) } : {}),
      ...(referenceMemory ? { referenceGraph: candidate ? dialogue.snapshotGraph(privateState, durableQueue.events) : dialogue.snapshotGraph(privateState) } : {}),
      ...(v39 && { v39Snapshot: clone(v39Snapshot), v39Research: v39Research(privateState) }),
      ...(v40 && { v40Snapshot: clone(v40Snapshot) }),
      ...(v42 && { v42Snapshot: clone(stagedSnapshot) }),
      ...(v43 && { v43Snapshot: clone(stagedSnapshot) }),
      ...(jev ? { jevTraces: publicationDetails
        ? settleV38Publications(settled, privateState) : settled, aiPublicSettlement: clone(aiPublicSettlement),
        initialObservation: clone(initialObservation), jevLedger: jev.ledger.snapshot() } : {}),
      humanSubmission, aiSubmission, closed, finalError,
      ...(dialogueInterruption ? { dialogueInterruption } : {}),
      ...(persistFailures.length ? { persistFailures: persistFailures.map((entry) => ({ ...entry })) } : {}),
      queueState: durableQueue, scoring: result ? { key: trial.key, result } : null, requests, turnTimings,
      ...(deferredExtraction ? { deferredAiExtractionTimings: clone(deferredTimings) } : {}),
      diagnostics: aiSubmission || memoryPruneVersion ? {
        ...(memoryPruneVersion ? { memoryCapacityRejectedClaims: memoryCapacityRejectedClaims(jevTraces) } : {}),
        ledgerFinalMismatch: aiSubmission ? (() => { const slots = dialogue.slots.filter((s) => (privateState.ledger[s].name ?? null) !== (aiSubmission[s] ?? null)); return { count: slots.length, slots }; })() : null,
        ...(aiSubmission ? { ledgerStatusCounts: Object.fromEntries(STATUSES.map((status) => [status, dialogue.slots.filter((s) => privateState.ledger[s].status === status).length])) } : {}),
      } : null,
    };
    persistStage = "write";
    if (onPersist) await onPersist(record);
    if (!directory) return;
    const temporary = join(directory, "." + recordId + ".tmp");
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (await (await import("../naming-task.mjs")).outsideRepositoryDirectory(directory) !== directory) throw new NamingTaskError("repository_output_forbidden");
      await writeFile(temporary, JSON.stringify(record, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      await rename(temporary, join(directory, recordId + ".json"));
    } catch {
      await rm(temporary, { force: true }).catch(() => {});
      throw new NamingTaskError("record_write_failed");
    }
  }

  async function scoreIfReady() {
    if (!humanSubmission || !aiSubmission || result) return;
    const toScore = (names) => Object.fromEntries(Object.entries(names).map(([slot, name]) => [slot, name ?? ""]));
    result = clone(await scoreTrial({ key: clone(trial.key), humanSubmission: toScore(humanSubmission), aiSubmission: toScore(aiSubmission) }));
  }

  // A paused v36 reply can be left unanswered when the participant submits.
  function assertSettled() {
    const snapshot = queue.getSnapshot();
    const canEndPaused = v36Paused() && !queue.isRunning() && !recoveryInFlight;
    if (snapshot.status !== "idle" && !canEndPaused || openingPending() || persistencePending || pendingPublicationId !== null ||
        deferredCompletion || deferredExtraction && queue.getPrivateState().deferredAiExtraction) throw new NamingTaskError("ai_busy");
  }
  let aiSubmitting = null;
  let submissionRequested = humanSubmission !== null || Boolean(closed && (finalError || strategyTrial));
  let settlementPromise = null;
  function settlePublicOnce() {
    if (!jev || aiPublicSettlement !== null) return Promise.resolve();
    settlementPromise ??= Promise.resolve().then(() => settleAiPublicClaims(jevTraces, queue.getPrivateState()))
      .then(records => { aiPublicSettlement = { status: "ok", records }; },
        () => { aiPublicSettlement = { status: "error", code: "settlement_failed" }; });
    return settlementPromise;
  }

  const recoveryDelays = [2000, 4000, 8000, 16000, 30000, 60000];
  let recoveryInFlight = null, recoveryTimer = null, retryIndex = 0;
  let explicitV36Recovery = null;
  const stoppedForBudget = () => dialogueInterruption === "budget_exhausted" ||
    Boolean(!usage && !legacyMeter && queue.getSnapshot().status === "error" && jev?.ledger.stopReason());
  const recoveryAllowed = () => !administrativelyInterrupted && dialogueInterruption !== "participant_paused" && !stoppedForBudget();
  const submissionPending = () => submissionRequested && (!aiSubmission || humanSubmission && !result);
  function hasRecoveryWork() {
    if (!recoveryAllowed()) return false;
    const snapshot = queue.getSnapshot();
    const submitted = humanSubmission === null || humanSubmissionDurable;
    return Boolean(persistencePending || submitted && submissionPending() || !closed && !v36Paused() && (openingPending() ||
      pendingPublicationId !== null || snapshot.pendingHumanEventIds.length ||
      deferredExtraction && queue.getPrivateState().deferredAiExtraction));
  }
  function cancelRecoveryTimer() {
    if (!recoveryTimer) return;
    recoveryTimers.clear(recoveryTimer.handle);
    recoveryTimer.resolve();
    recoveryTimer = null;
  }
  function scheduleRecovery() {
    if (!hasRecoveryWork()) {
      cancelRecoveryTimer();
      retryIndex = 0;
      return;
    }
    if (recoveryTimer || recoveryInFlight || aiSubmitting || queue.isRunning()) return;
    let resolve;
    const done = new Promise(callback => { resolve = callback; });
    const handle = recoveryTimers.set(() => {
      recoveryTimer = null;
      startRecovery();
      resolve();
    }, recoveryDelays[v36InFlight ? Math.min(v36InFlight.transientRetries ?? 0, recoveryDelays.length - 1) : retryIndex]);
    recoveryTimer = { handle, done, resolve };
  }
  function startRecovery(explicitV36Retry = false) {
    if (recoveryInFlight || !hasRecoveryWork() && !(explicitV36Retry && !closed && recoveryAllowed())) return recoveryInFlight;
    recoveryInFlight = Promise.resolve().then(async () => {
      checkAdminInterruption();
      if (usage && (!v36Paused() || explicitV36Retry)) await usage.resumeAfterModelMismatch();
      if (legacyMeter?.halted) legacyMeter.resumeAfterModelMismatch();
      if (persistencePending) await persist();
      if (!closed && (!v36Paused() || explicitV36Retry)) await resumePendingDialogue(explicitV36Retry);
      if (submissionPending()) await submitAI();
    }).catch(() => { /* Inputs and candidates remain in the task for the next scheduled attempt. */ }).finally(() => {
      recoveryInFlight = null;
      retryIndex = hasRecoveryWork() ? Math.min(retryIndex + 1, recoveryDelays.length - 1) : 0;
      scheduleRecovery();
    });
    return recoveryInFlight;
  }
  function followQueue() {
    queue.whenIdle().then(() => persist()).catch(() => {}).finally(scheduleRecovery);
  }
  async function pauseExhaustedV36Turn() {
    const snapshot = queue.getDurableState();
    const latest = jevTraces.findLast(trace => trace.lastEventId === v36InFlight.humanEventId && trace.recoveryStage);
    const fault = { kind: "transient_exhausted", stage: latest?.recoveryStage ?? "extract_units", code: latest?.errorCode ?? "request_failed",
      attempts: v36InFlight.transientRetries + 1 };
    const diagnostic = { recoveryKind: fault.kind, recoveryAttempts: fault.attempts, recoveryStage: fault.stage, errorCode: fault.code };
    const current = jevTraces.find(trace => trace.attemptNumber === snapshot.requestSeq);
    if (current) Object.assign(current, diagnostic);
    else jevTraces.push({ ...diagnostic, status: "error", version: candidate ? V38_RUNTIME_VERSION : v36RecordOptions(v36.participantDialogueProfile).runtimeVersion, attemptNumber: snapshot.requestSeq,
      turnIndex: snapshot.events.at(-1).seq, lastEventId: v36InFlight.humanEventId });
    v36InFlight = { ...v36InFlight, fault };
    await persist();
  }
  async function resumePendingDialogue(explicitV36Retry) {
    if (openingPending()) {
      if (!openingWritePending) {
        const text = await openingText();
        checkAdminInterruption();
        if (text === null) { await persist(); throw new NamingTaskError("ai_unavailable"); }
        openingWritePending = true;
        queue = createQueue(text, null);
      }
      await persist();
      openingWritePending = false;
      return;
    }
    if (deferredSaveFailed || deferredExtraction && queue.getPrivateState().deferredAiExtraction) {
      await queue.retry();
      checkAdminInterruption();
      await persist();
      return;
    }
    const pending = queue.getSnapshot().pendingHumanEventIds;
    if (pending.length) {
      // Without a candidate guard the queue reserves the next requestSeq in timedAiTurn.
      // A legacy empty inFlightTurn would look like a sent extraction on recovery.
      if (v36 || candidate && v36InFlight) {
        const saved = v36InFlight ?? { humanEventId: pending.at(-1), calls: {}, fault: null, transientRetries: 0 };
        if (!explicitV36Retry && saved.transientRetries >= MAX_V36_TRANSIENT_AUTO_RETRIES) {
          await pauseExhaustedV36Turn(); // The prior process may have stopped after reserving its last retry.
          return;
        }
        v36InFlight = { ...saved, fault: null, transientRetries: explicitV36Retry ? 0 : saved.transientRetries + 1 };
        // Reserve the retry durably before it can make any paid calls.
        await persist();
      }
      await queue.retry();
      checkAdminInterruption();
      await persist();
    }
  }

  const checkAdminInterruption = () => {
    if (administrativelyInterrupted) throw new NamingTaskError("trial_interrupted");
  };
  function submitAI() {
    checkAdminInterruption();
    if (humanSubmission !== null && !humanSubmissionDurable) throw new NamingTaskError("ai_busy");
    // Concurrent callers share the same final request.
    aiSubmitting ??= submitAIOnce().finally(() => { aiSubmitting = null; scheduleRecovery(); });
    return aiSubmitting;
  }

  await persist();
  recoveryReady = true;
  if (v36InFlight?.transientRetries >= MAX_V36_TRANSIENT_AUTO_RETRIES && !v36Paused()) {
    await pauseExhaustedV36Turn();
  }
  if (recoveryAllowed() && !closed && !v36InFlight && !usage?.halted && !legacyMeter?.halted && initialQueue && !initialQueue.errorCode &&
      (queue.getSnapshot().status === "pending" || initialQueue.privateState.deferredAiExtraction?.state === "queued" ||
        roleHistory && initialQueue.privateState.deferredAiExtraction)) {
    queue.startPublishedWork();
    followQueue();
  } else scheduleRecovery();
  return {
    version: VERSION,
    /** Legacy trials can queue human messages during a reply. */
    message(text, clientId) {
      checkAdminInterruption();
      if (closed) throw new NamingTaskError("dialogue_closed");
      if (openingPending() || !recoveryAllowed()) throw new NamingTaskError("ai_busy");
      if (typeof text !== "string" || !text.trim() || text.length > 2000) throw new NamingTaskError("invalid_message");
      if (strategyTrial) {
        const snapshot = queue.getSnapshot();
        if ((pendingPublicationId !== null || snapshot.pendingHumanEventIds.length) &&
            !snapshot.events.some(event => event.speaker === "human" && event.clientId !== undefined && event.clientId === clientId))
          throw new NamingTaskError("ai_busy");
      }
      scheduleRecovery();
      const startWork = !recoveryTimer && !recoveryInFlight && !usage?.halted;
      const receipt = queue.enqueue({ clientId, text: text.trim() }, { startWork });
      if (startWork) followQueue();
      else scheduleRecovery();
      return { eventId: receipt.event.id, duplicate: receipt.duplicate };
    },
    hasRecoveryWork,
    async whenIdle({ signal } = {}) {
      if (strategyTrial) signal ??= AbortSignal.timeout(600_000);
      if (!signal) {
        await queue.whenIdle();
        await recoveryInFlight;
        await persist();
        return;
      }
      let stop;
      const stopped = new Promise(resolve => { stop = resolve; });
      signal.addEventListener("abort", stop, { once: true });
      try {
        while (!signal.aborted && hasRecoveryWork()) {
          scheduleRecovery();
          const work = recoveryInFlight ?? aiSubmitting ?? recoveryTimer?.done ?? queue.whenIdle();
          await Promise.race([work.catch(() => {}), stopped]);
        }
        if (v36Paused() && !signal.aborted) {
          await Promise.race([queue.whenIdle(), stopped]);
          if (!signal.aborted) await persist();
        }
      } finally { signal.removeEventListener("abort", stop); }
    },
    async persistNow() { await persist(); },
    async retry() {
      checkAdminInterruption();
      if (v36Paused() && !closed) {
        explicitV36Recovery ??= (async () => {
          cancelRecoveryTimer();
          if (recoveryInFlight) await recoveryInFlight;
          if (v36Paused() && !closed) await startRecovery(true);
        })().finally(() => { explicitV36Recovery = null; });
        await explicitV36Recovery;
      } else if (dialogueInterruption === "participant_paused") {
        dialogueInterruption = undefined;
        await startRecovery();
      } else scheduleRecovery();
    },
    async interruptDialogue() {
      checkAdminInterruption();
      const snapshot = queue.getSnapshot();
      if (v36Paused()) return;
      if (!dialogueRecoveryEnabled || snapshot.status !== "error" || recoveryInFlight || openingPending()) throw new NamingTaskError("ai_busy");
      markBudgetInterruption(snapshot);
      dialogueInterruption ??= "participant_paused";
      cancelRecoveryTimer();
      await persist();
    },
    getState() {
      scheduleRecovery();
      const snapshot = queue.getSnapshot();
      const openingUnavailable = openingPending();
      const pausedByFault = v36Paused();
      const recovery = dialogueInterruption === "participant_paused" ? "paused" : stoppedForBudget() || pausedByFault ? "unavailable" : "active";
      const recovering = recoveryAllowed() && !pausedByFault && Boolean(recoveryTimer || recoveryInFlight);
      const visibleEvents = publicEvents().slice(0, durableEventCount);
      const cutoff = pendingPublicationId === null ? -1 : visibleEvents.findIndex(event => event.id === pendingPublicationId);
      const savingSubmission = humanSubmission !== null && !humanSubmissionDurable;
      const thinking = recovery === "active" && (recovering || savingSubmission || cutoff >= 0 || queue.isRunning() || Boolean(aiSubmitting));
      // A published reply is distinct from the queue's internal extraction/save work.
      const replyPending = !closedDurable && (openingUnavailable || pendingPublicationId !== null || snapshot.pendingHumanEventIds.length > 0);
      const visibleResult = resultDurable ? result : null;
      return clone({
        // No seed or seed-derived trial id: either would let a client regenerate the boards and key.
        version: VERSION, sessionId: recordId, scene, ...(openingMode ? { openingMode } : {}),
        events: openingUnavailable ? [] : cutoff < 0 ? visibleEvents : visibleEvents.slice(0, cutoff),
        aiStatus: recovery !== "active" ? "error" : thinking ? "thinking" : "idle",
        ...(pausedByFault ? { recoveryPaused: v36InFlight.fault.kind === "transient_exhausted" ? "transient" : "paused" } : {}),
        submitted: humanSubmissionDurable, aiSubmitted: aiSubmissionDurable, closed: closedDurable,
        ...(dialogueRecoveryEnabled || recovering ? { dialogueRecovery: recovery } : {}),
        ...(recovering ? { recovering: true } : {}),
        status: visibleResult ? "completed" : closedDurable ? "submitting" : "dialogue",
        busy: thinking, replyPending, ...(strategyTrial ? { turnTaking: true } : {}),
        // Participant-facing result: own slots and names only, never figure ids.
        ...(visibleResult ? { result: { provisional: visibleResult.provisional, success: visibleResult.success, matchedCount: visibleResult.matchedCount, total: visibleResult.total,
          figures: visibleResult.figures.map(({ human, ai, matched }) => ({ human: { slot: human.slot, rawName: human.rawName }, ai: { rawName: ai.rawName }, matched })) } } : {}),
        ...(finalError && !recovering ? { finalError } : {}),
      });
    },
    async submitHuman({ names }) {
      checkAdminInterruption();
      if (humanSubmission) throw new NamingTaskError("already_submitted");
      const valid = validateNamesV2(names, humanSlots);
      if (strategyTrial && queue.getPrivateState().deferredAiExtraction && !queue.getSnapshot().pendingHumanEventIds.length) {
        await queue.whenIdle();
        checkAdminInterruption();
        if (humanSubmission) throw new NamingTaskError("already_submitted");
      }
      if (!closed) assertSettled();
      closed = true;
      queue.close();
      clearV36Flight();
      humanSubmission = valid;
      submissionRequested = true;
      await settlePublicOnce();
      checkAdminInterruption();
      await persist();
      try { await submitAI(); }
      catch { checkAdminInterruption(); /* The scheduled task owns final submission from here. */ }
      return { submitted: true };
    },
    submitAI,
    stopForAdmin() {
      administrativelyInterrupted = true;
      cancelRecoveryTimer();
      queue.close();
      clearV36Flight();
    },
    // Researcher-only; never returned over the participant API.
    researcherView() { return { key: clone(trial.key), privateState: strategyTrial ? { ...queue.getPrivateState(), inFlightTurn: clone(v36InFlight) } : queue.getPrivateState(), attempts: allAttempts(),
      groundingShadow: clone(groundingRecords) }; },
  };

  async function submitAIOnce() {
    if (aiSubmission) {
      await scoreIfReady();
      finalError = null;
      await persist();
      return { submitted: true };
    }
    // Let an in-flight reply settle so the final request sees every answered message.
    await queue.whenIdle();
    checkAdminInterruption();
    if (!closed) assertSettled();
    submissionRequested = true;
    closed = true;
    queue.close();
    clearV36Flight();
    // v26 checks its committed turns against the durable events (the scripted opening keeps its nonReferential mark there).
    const snapshot = v26 || strategyTrial ? queue.getDurableState() : { events: queue.getSnapshot().events, privateState: queue.getPrivateState() };
    if (strategyTrial) {
      snapshot.privateState.inFlightTurn = null;
      await persist();
    }
    const agreed = v26 || strategyTrial || jev?.profile.questionLayout === "two_stage_v3"
      ? Object.entries(agreedNamesFromLedger(snapshot.privateState.ledger)) : [];
    for (let attempt = 0; attempt < 2 && !aiSubmission; attempt++) {
      let response;
      try { response = await dialogue.finalRequest(snapshot, attempt > 0); }
      catch {
        checkAdminInterruption();
        finalError = "ai_unavailable";
        await persist();
        throw new NamingTaskError("ai_unavailable");
      }
      checkAdminInterruption();
      const names = parseAiNamesV2(response.text, dialogue.slots);
      // v26 submits only the committed ledger: an unagreed figure must come back empty, or the existing retry asks again.
      if (names && agreed.every(([slot, name]) => normalizeAgreedName(names[slot]) === normalizeAgreedName(name)) &&
          (!(v26 || strategyTrial) || dialogue.slots.every(slot => snapshot.privateState.ledger[slot].status === "agreed" || names[slot] === null))) {
        aiSubmission = names;
      }
    }
    if (!aiSubmission) { finalError = "submission_error"; await persist(); throw new NamingTaskError("submission_error"); }
    finalError = null;
    try { await scoreIfReady(); } catch { finalError = "scoring_error"; await persist(); throw new NamingTaskError("scoring_error"); }
    await persist();
    return { submitted: true };
  }
}
