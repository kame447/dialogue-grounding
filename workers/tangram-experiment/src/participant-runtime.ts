import type { PreparedTrialObservationReference } from '../../../dialogue-model/runtime/v2/prepared-observations.ts';
import { ParticipantUsageLedger, type ParticipantDispatchResult } from '../../../dialogue-model/runtime/web/participant-usage.ts';
import { MAX_TERRA_SERVICE_TIER_CALLS, terraServiceTierFor, terraServiceTierOutcome, type TerraServiceTierCall, type TerraServiceTierPolicy,
  type TerraServiceTierRequest } from '../../../dialogue-model/runtime/web/terra-service-tier.ts';
import { PARTICIPANT_USAGE_ONLY } from '../../../dialogue-model/runtime/web/participant-usage-policy.ts';
import { MODEL_CONTRACT_V2 } from '../../../dialogue-model/runtime/model-identity-contract.ts';
import { createChatClient } from '../../../dialogue-model/runtime/client.mjs';
import { NamingTaskError } from '../../../dialogue-model/runtime/naming-error.mjs';
import { createJevDecisionClient, type JevDecisionClientOptions } from '../../../dialogue-model/runtime/decision/jev-decision.ts';
import { JEV_REPAIR_QUALITY_VERSION } from '../../../dialogue-model/runtime/decision/repair-quality.ts';
import { createJevChoiceTransport, createJevLocalTestClassifier } from '../../../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import { createWorkerTerraObserver, type WorkerTerraCache } from '../../../dialogue-model/runtime/observation/worker-terra-observer.ts';
import { INITIAL_OBSERVATION_STRUCTURED_V1, INITIAL_OBSERVATION_STRUCTURED_V2,
  type InitialObservationGeneration } from '../../../dialogue-model/runtime/observation/initial-observation-generation.ts';
import type { ObservationInput } from '../../../dialogue-model/runtime/observation/contract.ts';
import { ENGINEERING_LIMITS, RunBudget, type BudgetLimits } from '../../../dialogue-model/runtime/diagnostics/parity-live/audit.ts';
import { LegacyParticipantUsageLedger, participantLedgerFetch, type JevResearchOptions, type JevResearchLedger } from '../../../dialogue-model/runtime/web/participant-jev-wiring.ts';
import { participantChatProvider, requireExactParticipantModel, validateParticipantModelPin, type ParticipantModelPin } from '../../../dialogue-model/runtime/v2/participant-model-pin.ts';
import { researchHash, researchTrialProfileV3, RESEARCH_TRIAL_PROFILE_V1 } from '../../../dialogue-model/runtime/v2/research-profile.ts';
import { RESEARCH_MAX_DEADLINE_MS, RESEARCH_MAX_LUNA_ATTEMPT_MS } from '../../../dialogue-model/runtime/v2/research-timeouts.ts';
import { SHAPE_TERMINOLOGY_GENERATION } from '../../../dialogue-model/runtime/shape-terminology.ts';
import { DEFERRED_AI_EXTRACTION_GENERATION, GENERATION_RETRY_V22, GENERATION_RETRY_V23, GENERATION_RETRY_V24, GENERATION_RETRY_V25,
  ISSUE_HANDLING_GENERATION, isPostGenerationCheck, type PostGenerationCheck } from '../../../dialogue-model/runtime/v2/deferred-ai-extraction.ts';

import type { BaseRecord } from '../../../dialogue-model/runtime/v2/base-assignment.ts';
import { V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE, V26_PARTICIPANT_PROFILE, V27_PARTICIPANT_PROFILE,
  V28_PARTICIPANT_PROFILE, V29_PARTICIPANT_PROFILE, V30_PARTICIPANT_PROFILE } from '../../../dialogue-model/runtime/v26/contract.ts';
import { hasV26RecordOptions, isV26ParticipantProfile, v26ParticipantProfile, v26ProfileVersions, v26RecordOptions } from '../../../dialogue-model/runtime/v26/profile.ts';
import { hasV26RecordMarker } from '../../../dialogue-model/runtime/v26/state.ts';
import { createV26PlanTransport } from '../../../dialogue-model/runtime/v26/turn.ts';
import { isV36FamilyParticipantProfile, V36_PARTICIPANT_PROFILE, V37_PARTICIPANT_PROFILE, V38_PARTICIPANT_PROFILE } from '../../../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { hasV36RecordMarker, v36ParticipantProfileHash, validateV36Record, validateV39Record, validateV40Record, validateV42Record, validateV43Record } from '../../../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { V39_PARTICIPANT_PROFILE, type ResolveWorkerV39, type V39Jev, type V39Pin, type V39Resolved } from '../../../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { resolveV39 } from '../../../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import { V40_PARTICIPANT_PROFILE, V42_PARTICIPANT_PROFILE, V43_PARTICIPANT_PROFILE } from '../../../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { resolveV40 } from '../../../dialogue-model/runtime/jev-strategy-trial/v40-profile.ts';
import type { V40Pin, V40Resolved } from '../../../dialogue-model/runtime/jev-strategy-trial/v40-profile.ts';
import { resolveV42 } from '../../../dialogue-model/runtime/jev-strategy-trial/v42-profile.ts';
import type { V42Pin, V42Resolved } from '../../../dialogue-model/runtime/jev-strategy-trial/v42-profile.ts';
import { resolveV43 } from '../../../dialogue-model/runtime/jev-strategy-trial/v43-profile.ts';
import type { V43Pin, V43Resolved } from '../../../dialogue-model/runtime/jev-strategy-trial/v43-profile.ts';
import type { V39ResolveInput } from '../../../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { createExtractionClient } from '../../../dialogue-model/runtime/jev-strategy-trial/extraction-client.ts';
import { assertJevLimits } from '../../../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import { hasPostGenerationCheckProfile, isPilot012ParticipantDialogueProfile, participantMemoryPruneVersion, PILOT012_PARTICIPANT_PROFILE,
  PILOT012_V18_PARTICIPANT_PROFILE, PILOT012_V19_PARTICIPANT_PROFILE, PILOT012_V20_PARTICIPANT_PROFILE, PILOT012_V21_PARTICIPANT_PROFILE,
  PILOT012_V22_PARTICIPANT_PROFILE, PILOT012_V23_PARTICIPANT_PROFILE, PILOT012_V24_PARTICIPANT_PROFILE, PILOT012_V25_PARTICIPANT_PROFILE,
  type ParticipantDialogueProfile } from '../../../dialogue-model/runtime/v2/reception.ts';

type Dispatch = (payload: unknown, expectedModelId: string) => Promise<ParticipantDispatchResult>;
type TierDispatch = (payload: unknown, expectedModelId: string, tier?: TerraServiceTierRequest) => Promise<ParticipantDispatchResult>;
/** A reception's frozen Terra tier policy and the trial's call log (new receptions only; the proxy decides the tier). */
export type ParticipantTerraServiceTier = { policy: TerraServiceTierPolicy; calls: TerraServiceTierCall[] };
export interface ParticipantService {
  participantPolicy(): Promise<unknown>;
  participantChat: Dispatch;
  participantChoices: Dispatch;
  participantUsagePolicy?(): Promise<unknown>;
  participantUsageChat?: TierDispatch;
  participantUsagePolicyV2?(): Promise<unknown>;
  participantUsagePolicyV3?(): Promise<unknown>;
  participantUsageGeneration?: TierDispatch;
  participantUsageChoices?: Dispatch;
  participantInitialObservationPolicy?(generation?: InitialObservationGeneration): Promise<unknown>;
}

const profile = researchTrialProfileV3({ timeoutMs: null, maxCompletionTokens: null }, {
  ...RESEARCH_TRIAL_PROFILE_V1.timeouts,
  // The first 6-figure observation by the vision model takes longer than the research harness default of 20 s. The deadline must
  // not undercut the proxy's own 85 s upstream deadline: a shorter one fails the start while the Terra call is still running and later settles.
  observationMs: RESEARCH_MAX_LUNA_ATTEMPT_MS,
  // Local grounding and the AI-public extraction share one deadline per turn (extraction + function + support). The E2E-validated value is 45 s;
  // measured worst cases were 16.6 s and 17.0 s of Luna extraction alone, too close to the 20 s default for long dialogues.
  localMs: 45000,
  lunaAttemptMs: RESEARCH_MAX_LUNA_ATTEMPT_MS,
  trialMs: ENGINEERING_LIMITS.trialMs,
});
const dialogueV12 = {
  profile: researchTrialProfileV3(profile.lunaRequest, profile.timeouts, 'two_stage_v3', 'holistic_v5'),
  technicalTrial: { version: 'adaptive_repair_v3' },
  pinnedVersions: { generationRetryVersion: 'jev_generation_retry_v12', namingRestoreVersion: 'ai_name_acceptances_v1' },
  newTrialAgreeNameScopeVersion: 'scoped_v7',
} as const;

const dialogueV13P5 = {
  ...dialogueV12,
  pinnedVersions: { ...dialogueV12.pinnedVersions, generationRetryVersion: 'jev_generation_retry_v13' },
} as const;

const dialogueV13P5HumanLedMoveOn = {
  ...dialogueV13P5,
  newTrialAgreeNameScopeVersion: 'scoped_v11',
  profile: researchTrialProfileV3(profile.lunaRequest, profile.timeouts, 'two_stage_v3', 'holistic_v5', 'bypass_acceptance_v2'),
  pinnedVersions: { ...dialogueV13P5.pinnedVersions, generationRetryVersion: 'jev_generation_retry_v15' },
} as const;

const dialogueV13P5DiscriminatingConfirmation = {
  ...dialogueV13P5HumanLedMoveOn,
  pinnedVersions: { ...dialogueV13P5HumanLedMoveOn.pinnedVersions, generationRetryVersion: 'jev_generation_retry_v16' },
} as const;

const dialogueV17Pilot012 = {
  ...dialogueV13P5HumanLedMoveOn,
  newTrialAgreeNameScopeVersion: 'jev_naming_v1',
  profile: researchTrialProfileV3(profile.lunaRequest, profile.timeouts, 'two_stage_v3', 'holistic_v5',
    'bypass_acceptance_v2', JEV_REPAIR_QUALITY_VERSION),
  pinnedVersions: { ...dialogueV13P5HumanLedMoveOn.pinnedVersions, generationRetryVersion: 'jev_generation_retry_v17' },
} as const;

const dialogueV21IssueHandling = {
  ...dialogueV17Pilot012,
  newTrialAgreeNameScopeVersion: 'jev_naming_v2',
  profile: researchTrialProfileV3(profile.lunaRequest, profile.timeouts, 'two_stage_v3', 'holistic_v5',
    'bypass_acceptance_v3', JEV_REPAIR_QUALITY_VERSION),
  pinnedVersions: { ...dialogueV17Pilot012.pinnedVersions, generationRetryVersion: ISSUE_HANDLING_GENERATION },
} as const;

const dialogueV22IssueFixes = {
  ...dialogueV21IssueHandling,
  newTrialAgreeNameScopeVersion: 'jev_naming_v3',
  pinnedVersions: { ...dialogueV21IssueHandling.pinnedVersions, generationRetryVersion: GENERATION_RETRY_V22 },
} as const;

const workerDialogue = {
  participant_dialogue_v12: dialogueV12,
  participant_dialogue_v12_naming_v2: { ...dialogueV12, newTrialAgreeNameScopeVersion: 'scoped_v9' },
  participant_dialogue_v12_naming_v3: { ...dialogueV12, newTrialAgreeNameScopeVersion: 'scoped_v10' },
  participant_dialogue_v12_naming_v4: { ...dialogueV12, newTrialAgreeNameScopeVersion: 'scoped_v11' },
  participant_dialogue_v13_p5: dialogueV13P5,
  participant_dialogue_v13_p5_naming_v4: { ...dialogueV13P5, newTrialAgreeNameScopeVersion: 'scoped_v11' },
  participant_dialogue_v13_p5_semantic_guard: { ...dialogueV13P5, newTrialAgreeNameScopeVersion: 'scoped_v11',
    pinnedVersions: { ...dialogueV13P5.pinnedVersions, generationRetryVersion: 'jev_generation_retry_v15' } },
  participant_dialogue_v13_p5_semantic_guard_jev_naming: { ...dialogueV13P5, newTrialAgreeNameScopeVersion: 'jev_naming_v1',
    pinnedVersions: { ...dialogueV13P5.pinnedVersions, generationRetryVersion: 'jev_generation_retry_v15' } },
  participant_dialogue_v13_p5_human_led_move_on: dialogueV13P5HumanLedMoveOn,
  participant_dialogue_v13_p5_discriminating_confirmation: dialogueV13P5DiscriminatingConfirmation,
  participant_dialogue_v13_p5_jev_naming_v16_human_led_move_on: { ...dialogueV13P5DiscriminatingConfirmation,
    newTrialAgreeNameScopeVersion: 'jev_naming_v1' },
  [PILOT012_PARTICIPANT_PROFILE]: dialogueV17Pilot012,
  [PILOT012_V18_PARTICIPANT_PROFILE]: { ...dialogueV17Pilot012,
    pinnedVersions: { ...dialogueV17Pilot012.pinnedVersions, generationRetryVersion: SHAPE_TERMINOLOGY_GENERATION },
  },
  [PILOT012_V19_PARTICIPANT_PROFILE]: { ...dialogueV17Pilot012,
    pinnedVersions: { ...dialogueV17Pilot012.pinnedVersions, generationRetryVersion: 'jev_generation_retry_v19' },
  },
  [PILOT012_V20_PARTICIPANT_PROFILE]: { ...dialogueV17Pilot012,
    pinnedVersions: { ...dialogueV17Pilot012.pinnedVersions, generationRetryVersion: DEFERRED_AI_EXTRACTION_GENERATION },
  },
  [PILOT012_V21_PARTICIPANT_PROFILE]: dialogueV21IssueHandling,
  [PILOT012_V22_PARTICIPANT_PROFILE]: dialogueV22IssueFixes,
  [PILOT012_V23_PARTICIPANT_PROFILE]: { ...dialogueV22IssueFixes,
    pinnedVersions: { ...dialogueV22IssueFixes.pinnedVersions, generationRetryVersion: GENERATION_RETRY_V23 },
  },
  [PILOT012_V24_PARTICIPANT_PROFILE]: { ...dialogueV22IssueFixes,
    pinnedVersions: { ...dialogueV22IssueFixes.pinnedVersions, generationRetryVersion: GENERATION_RETRY_V24 },
  },
  // v24's procedure with the generation instructions tidied (#273) and the ON source extraction told what a source is (#275).
  [PILOT012_V25_PARTICIPANT_PROFILE]: { ...dialogueV22IssueFixes,
    pinnedVersions: { ...dialogueV22IssueFixes.pinnedVersions, generationRetryVersion: GENERATION_RETRY_V25 },
  },
  [V26_PARTICIPANT_PROFILE]: { profile },
  [V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE]: { profile },
  [V27_PARTICIPANT_PROFILE]: { profile },
  [V28_PARTICIPANT_PROFILE]: { profile },
  [V29_PARTICIPANT_PROFILE]: { profile },
  [V30_PARTICIPANT_PROFILE]: { profile },
  [V36_PARTICIPANT_PROFILE]: { profile },
  [V37_PARTICIPANT_PROFILE]: { profile },
  [V38_PARTICIPANT_PROFILE]: { profile },
  [V39_PARTICIPANT_PROFILE]: { profile },
  [V40_PARTICIPANT_PROFILE]: { profile },
  [V42_PARTICIPANT_PROFILE]: { profile },
  [V43_PARTICIPANT_PROFILE]: { profile },
} as const;

const resolvedByWorker = new WeakSet<V39Resolved>();
export const resolveWorkerV39: ResolveWorkerV39 = input => {
  const resolved = resolveV39({ ...input, profile });
  resolvedByWorker.add(resolved);
  return resolved;
};

const resolvedV40ByWorker = new WeakSet<V40Resolved>();
export function resolveWorkerV40(input: Omit<V39ResolveInput, 'profile'>): V40Resolved {
  const resolved = resolveV40({ ...input, profile });
  resolvedV40ByWorker.add(resolved);
  return resolved;
}

const resolvedV42ByWorker = new WeakSet<V42Resolved>();
export function resolveWorkerV42(input: Omit<V39ResolveInput, 'profile'>): V42Resolved {
  const resolved = resolveV42({ ...input, profile });
  resolvedV42ByWorker.add(resolved);
  return resolved;
}

const resolvedV43ByWorker = new WeakSet<V43Resolved>();
export function resolveWorkerV43(input: Omit<V39ResolveInput, 'profile'>): V43Resolved {
  const resolved = resolveV43({ ...input, profile });
  resolvedV43ByWorker.add(resolved);
  return resolved;
}

export function matchesWorkerDialogueProfile(key: ParticipantDialogueProfile | undefined, record: BaseRecord,
  v39Pin?: V39Pin, v40Pin?: V40Pin, v42Pin?: V42Pin, v43Pin?: V43Pin) {
  const { options, queueState } = record;
  if (key === V43_PARTICIPANT_PROFILE) {
    if (!v43Pin || v42Pin !== undefined || v40Pin !== undefined || v39Pin !== undefined) return false;
    try { validateV43Record(record, record.strategy, v43Pin); return true; } catch { return false; }
  }
  if (v43Pin !== undefined || options.participantDialogueProfile === V43_PARTICIPANT_PROFILE || Object.hasOwn(record, 'v43Snapshot')) return false;
  if (key === V42_PARTICIPANT_PROFILE) {
    if (!v42Pin || v40Pin !== undefined || v39Pin !== undefined) return false;
    try { validateV42Record(record, record.strategy, v42Pin); return true; } catch { return false; }
  }
  if (v42Pin !== undefined || options.participantDialogueProfile === V42_PARTICIPANT_PROFILE || Object.hasOwn(record, 'v42Snapshot')) return false;
  if (key === V40_PARTICIPANT_PROFILE) {
    if (!v40Pin || v39Pin || Object.hasOwn(record, 'v39Snapshot') || Object.hasOwn(record, 'v39Research')) return false;
    try { validateV40Record(record, record.strategy, v40Pin); return true; } catch { return false; }
  }
  if (v40Pin !== undefined || options.participantDialogueProfile === V40_PARTICIPANT_PROFILE || Object.hasOwn(record, 'v40Snapshot')) return false;
  if (key === V39_PARTICIPANT_PROFILE) {
    if (!v39Pin) return false;
    try {
      validateV39Record(record, record.strategy, v39Pin);
      return true;
    } catch { return false; }
  }
  if (v39Pin !== undefined || options.participantDialogueProfile === V39_PARTICIPANT_PROFILE) return false;
  if (isV36FamilyParticipantProfile(key)) {
    try {
      validateV36Record(record, record.strategy, v36ParticipantProfileHash(workerDialogue[key].profile, key), key);
      return true;
    } catch { return false; }
  }
  if (hasV36RecordMarker(record)) return false;
  if (isV26ParticipantProfile(key)) {
    const state = queueState.privateState as { schemaVersion?: unknown; strategyPolicy?: unknown; graph?: { memoryPruneVersion?: unknown } } | undefined;
    const memoryPruneVersion = participantMemoryPruneVersion(key);
    return options.participantDialogueProfile === key && hasV26RecordOptions(options) &&
      options.profileSha256 === researchHash(v26ParticipantProfile(workerDialogue[key].profile, key)) &&
      options.initialObservationGeneration === INITIAL_OBSERVATION_STRUCTURED_V2 &&
      options.memoryPruneVersion === memoryPruneVersion && state?.graph?.memoryPruneVersion === memoryPruneVersion &&
      state.schemaVersion === v26ProfileVersions(key).stateVersion && state.strategyPolicy === v26RecordOptions(key).strategyPolicy;
  }
  if (hasV26RecordMarker(record)) return false;
  if (key === undefined) return !Object.hasOwn(options, 'participantDialogueProfile') && !Object.hasOwn(options, 'postGenerationCheck');
  const state = queueState.privateState as { agreeNameScopeVersion?: unknown; graph?: { memoryPruneVersion?: unknown } } | undefined;
  const technicalTrial = options.technicalTrial as { version?: unknown } | undefined;
  const dialogue = workerDialogue[key];
  const memoryPruneVersion = participantMemoryPruneVersion(key);
  return !!dialogue && options.participantDialogueProfile === key &&
    (hasPostGenerationCheckProfile(key) ? isPostGenerationCheck(options.postGenerationCheck) : !Object.hasOwn(options, 'postGenerationCheck')) &&
    options.memoryPruneVersion === memoryPruneVersion && state?.graph?.memoryPruneVersion === memoryPruneVersion &&
    (!isPilot012ParticipantDialogueProfile(key) || options.initialObservationGeneration === INITIAL_OBSERVATION_STRUCTURED_V2) &&
    options.profileSha256 === researchHash(dialogue.profile) && options.questionLayout === dialogue.profile.questionLayout &&
    options.dialoguePolicy === dialogue.profile.dialoguePolicy &&
    technicalTrial?.version === dialogue.technicalTrial.version && Object.keys(technicalTrial).length === 1 &&
    options.generationRetryVersion === dialogue.pinnedVersions.generationRetryVersion &&
    options.jevNamingRestoreVersion === dialogue.pinnedVersions.namingRestoreVersion &&
    state?.agreeNameScopeVersion === dialogue.newTrialAgreeNameScopeVersion;
}

const researchLimits = { maxDeadlineMs: RESEARCH_MAX_DEADLINE_MS };

async function requireWorkerInitialObservationGeneration(proxy: ParticipantService | undefined,
  generation: InitialObservationGeneration): Promise<void> {
  const supported = generation === INITIAL_OBSERVATION_STRUCTURED_V1
    ? await proxy?.participantInitialObservationPolicy?.() : await proxy?.participantInitialObservationPolicy?.(generation);
  if (supported !== generation) throw new NamingTaskError('ai_unavailable');
}

export async function workerParticipantPolicy(proxy: ParticipantService | undefined, usageOnly = false,
  initialObservationGeneration?: InitialObservationGeneration,
  schemaVersion: ParticipantModelPin['schemaVersion'] = 'participant_model_pin_v1') {
  try {
    if (typeof proxy?.participantPolicy !== 'function' || typeof proxy.participantChat !== 'function' ||
        typeof proxy.participantChoices !== 'function') throw new Error();
    if (usageOnly && (typeof proxy.participantUsagePolicy !== 'function' ||
        typeof proxy.participantUsageChat !== 'function' || typeof proxy.participantUsageChoices !== 'function')) throw new Error();
    if (schemaVersion !== 'participant_model_pin_v1' && (!usageOnly || typeof proxy.participantUsageGeneration !== 'function')) throw new Error();
    const policy = schemaVersion === 'participant_model_pin_v3' ? proxy.participantUsagePolicyV3?.()
      : schemaVersion === 'participant_model_pin_v2' ? proxy.participantUsagePolicyV2?.()
      : usageOnly ? proxy.participantUsagePolicy!() : proxy.participantPolicy();
    const raw = initialObservationGeneration === INITIAL_OBSERVATION_STRUCTURED_V2
      ? (await Promise.all([policy, requireWorkerInitialObservationGeneration(proxy, initialObservationGeneration)]))[0]
      : await policy;
    const pin = validateParticipantModelPin(structuredClone(raw));
    if (pin.schemaVersion !== schemaVersion || !MODEL_CONTRACT_V2.acceptedReturned.includes(pin.jevModelId)) throw new Error();
    if (initialObservationGeneration === INITIAL_OBSERVATION_STRUCTURED_V1) {
      await requireWorkerInitialObservationGeneration(proxy, initialObservationGeneration);
    }
    return { pin, proxy };
  } catch {
    throw new NamingTaskError('ai_unavailable');
  }
}

function boundFetch(dispatch: Dispatch, modelId: string, ledger: RunBudget<BudgetLimits | null>): typeof fetch {
  return async (_url, init) => {
    const { status, data } = await dispatch(JSON.parse(String(init?.body)), modelId);
    if (!Number.isInteger(status) || status < 200 || status > 599) throw new NamingTaskError('ai_unavailable');
    if (status >= 300) {
      if ((data as { error?: unknown } | null)?.error === 'model_mismatch') {
        ledger.stop('model_mismatch');
        throw new NamingTaskError('ai_unavailable');
      }
      return Response.json({ error: 'upstream_error' }, { status: status >= 400 ? status : 502 });
    }
    try {
      requireExactParticipantModel(modelId, (data as { model?: unknown } | null)?.model);
    } catch {
      ledger.stop('model_mismatch');
      throw new NamingTaskError('ai_unavailable');
    }
    return Response.json(data);
  };
}

type ParticipantObservationOptions = {
  pin: ParticipantModelPin;
  own: ObservationInput;
  proxy: ParticipantService;
  cache: WorkerTerraCache;
  initialObservationGeneration?: InitialObservationGeneration;
  preparedObservation?: PreparedTrialObservationReference;
};

function participantChat(proxy: ParticipantService, usageOnly: boolean): Dispatch {
  return (payload, expected) => usageOnly ? proxy.participantUsageChat!(payload, expected) : proxy.participantChat(payload, expected);
}

/** Names the call's phase for the proxy and records what it applied and what the upstream served. A downgrade is only recorded. */
function tieredDispatch(invoke: TierDispatch, tier: ParticipantTerraServiceTier, phase: string): Dispatch {
  return async (payload, expected) => {
    const result = await invoke(payload, expected, { policy: tier.policy, phase });
    if (tier.calls.length < MAX_TERRA_SERVICE_TIER_CALLS) {
      tier.calls.push({ phase, status: result.status,
        ...terraServiceTierOutcome((result.data as { serviceTier?: unknown } | null)?.serviceTier), at: new Date().toISOString() });
    }
    return result;
  };
}

export function createParticipantTerraObserver({ pin, own, proxy, cache, usage, initialObservationGeneration, preparedObservation, terraServiceTier }:
  ParticipantObservationOptions & { usage?: ParticipantUsageLedger; terraServiceTier?: ParticipantTerraServiceTier }) {
  const chat = participantChat(proxy, Boolean(usage));
  const visualChat = (phase: string): Dispatch => terraServiceTier && usage
    ? tieredDispatch((payload, expected, tier) => proxy.participantUsageChat!(payload, expected, tier), terraServiceTier, phase) : chat;
  const terra = createWorkerTerraObserver({
    modelPin: pin, own, cache, ...(preparedObservation ? { requiredInitialMemo: { key: preparedObservation.cacheKey, memoSha256: preparedObservation.memoSha256 } } : {}), timeoutMs: profile.timeouts.observationMs, researchLimits, initialObservationGeneration,
    visual: (payload, signal, phase) => usage ? usage.dispatch('terra', visualChat(phase), payload, signal) : chat(payload, pin.terraModelId),
    ...(usage ? { onCacheHit: () => usage.cacheHit() } : {}),
  });
  if (!usage) return terra;
  return {
    observeAll: (...args: Parameters<typeof terra.observeAll>) =>
      usage.logical('terra', 'initial_observation', () => terra.observeAll(...args)),
    reobserve: (...args: Parameters<typeof terra.reobserve>) =>
      usage.logical('terra', 'reobservation', () => terra.reobserve(...args)),
  };
}

function extractionSender(resolved: V39Resolved, proxy: ParticipantService, usage: ParticipantUsageLedger,
  tier?: ParticipantTerraServiceTier): V39Jev['sendOnce'] {
  const transport = resolved.manifest.transport;
  return async (messages, options) => {
    const { phase, signal } = options;
    signal.throwIfAborted();
    const invoke: TierDispatch = (payload, expected, request) => proxy.participantUsageGeneration!(payload, expected, request);
    const dispatch = tier ? tieredDispatch(invoke, tier, phase) : invoke;
    // completeOnce normalizes fetch errors. Retain failures outside the RPC so the caller can recover.
    let transportError: { cause: unknown } | undefined;
    let ledgerError: { cause: unknown } | undefined;
    const client = createExtractionClient({
      apiKey: 'service-binding-only', baseUrl: 'https://internal.proxy/v1', purpose: transport.terraPurpose,
      timeoutMs: resolved.spec.limits[phase].totalMs,
    }, async (_url, init) => {
      if (init?.method !== 'POST' || init.redirect !== transport.redirect) throw new NamingTaskError('invalid_options');
      const payload = JSON.parse(String(init.body));
      let result: ParticipantDispatchResult;
      try {
        result = await usage.dispatch('terra', async (body, expected) => {
          try { return await dispatch(body, expected); }
          catch (cause) { transportError = { cause }; throw cause; }
        }, payload, init.signal);
      } catch (cause) {
        if (!transportError || cause !== transportError.cause) ledgerError = { cause };
        throw cause;
      }
      return result.status === 200 ? Response.json(result.data) :
        new Response(null, { status: result.status >= 400 && result.status <= 599 ? result.status : 502 });
    });
    const response = await client.completeOnce(messages, {
      ...options, expectedModel: transport.terraModel, refusalReported: false,
      requestedServiceTier: tier ? terraServiceTierFor({ policy: tier.policy, phase }) : null,
    });
    signal.throwIfAborted();
    if (usage.halted || response.kind === 'model_mismatch') throw new NamingTaskError('model_mismatch');
    if (ledgerError) throw ledgerError.cause;
    return response;
  };
}

export function createWorkerParticipantRuntime({ pin, own, proxy, cache, limits, usage, historicalLimits, initialObservationGeneration, participantDialogueProfile,
  preparedObservation, postGenerationCheck, terraServiceTier, v39Resolved, v40Resolved, v42Resolved, v43Resolved }:
  ParticipantObservationOptions & { participantDialogueProfile?: ParticipantDialogueProfile; postGenerationCheck?: PostGenerationCheck;
    terraServiceTier?: ParticipantTerraServiceTier; v39Resolved?: V39Resolved; v40Resolved?: V40Resolved;
    v42Resolved?: V42Resolved; v43Resolved?: V43Resolved } &
  ({ limits: Readonly<BudgetLimits>; usage?: never; historicalLimits?: never } |
   { limits?: never; usage?: never; historicalLimits: Readonly<BudgetLimits> | null } |
   { limits?: never; usage: ParticipantUsageLedger; historicalLimits?: never })) {
  if (pin.schemaVersion !== 'participant_model_pin_v1' && !usage) throw new NamingTaskError('invalid_options');
  if (hasPostGenerationCheckProfile(participantDialogueProfile) ? !isPostGenerationCheck(postGenerationCheck) : postGenerationCheck !== undefined) {
    throw new NamingTaskError('invalid_options');
  }
  const dialogue = participantDialogueProfile === undefined ? null : workerDialogue[participantDialogueProfile];
  if (participantDialogueProfile !== undefined && (!dialogue || pin.schemaVersion !== 'participant_model_pin_v3' || !usage ||
      isPilot012ParticipantDialogueProfile(participantDialogueProfile) && initialObservationGeneration !== INITIAL_OBSERVATION_STRUCTURED_V2)) {
    throw new NamingTaskError('invalid_options');
  }
  const runtimeProfile = dialogue?.profile ?? profile;
  const v26 = isV26ParticipantProfile(participantDialogueProfile);
  const v36 = isV36FamilyParticipantProfile(participantDialogueProfile);
  const v39 = participantDialogueProfile === V39_PARTICIPANT_PROFILE;
  if (v39) {
    if (!v39Resolved || !resolvedByWorker.has(v39Resolved) || !usage || !proxy.participantUsageGeneration ||
        !proxy.participantUsageChoices || initialObservationGeneration !== INITIAL_OBSERVATION_STRUCTURED_V2) {
      throw new NamingTaskError('invalid_options');
    }
    const { transport } = v39Resolved.manifest;
    const usagePin = usage.snapshot().pin;
    if (transport.terraModel !== pin.terraModelId || transport.jevResponseModel !== pin.jevModelId ||
        usagePin.schemaVersion !== 'participant_model_pin_v3' || usagePin.terraModelId !== pin.terraModelId ||
        usagePin.jevModelId !== pin.jevModelId || transport.serviceTierPolicy !== (terraServiceTier?.policy ?? null)) {
      throw new NamingTaskError('invalid_options');
    }
  } else if (v39Resolved !== undefined) throw new NamingTaskError('invalid_options');
  const v40 = participantDialogueProfile === V40_PARTICIPANT_PROFILE;
  if (v40) {
    if (!v40Resolved || !resolvedV40ByWorker.has(v40Resolved) || !usage || !proxy.participantUsageGeneration ||
        initialObservationGeneration !== INITIAL_OBSERVATION_STRUCTURED_V2) throw new NamingTaskError('invalid_options');
    const usagePin = usage.snapshot().pin;
    if (v40Resolved.manifest.terraModel !== pin.terraModelId || usagePin.schemaVersion !== 'participant_model_pin_v3' ||
        usagePin.terraModelId !== pin.terraModelId || usagePin.jevModelId !== pin.jevModelId ||
        v40Resolved.manifest.serviceTierPolicy !== (terraServiceTier?.policy ?? null)) throw new NamingTaskError('invalid_options');
  } else if (v40Resolved !== undefined) throw new NamingTaskError('invalid_options');
  const v42 = participantDialogueProfile === V42_PARTICIPANT_PROFILE;
  const v43 = participantDialogueProfile === V43_PARTICIPANT_PROFILE;
  if ((v42 ? !v42Resolved || !resolvedV42ByWorker.has(v42Resolved) : v42Resolved !== undefined) ||
      (v43 ? !v43Resolved || !resolvedV43ByWorker.has(v43Resolved) : v43Resolved !== undefined)) {
    throw new NamingTaskError('invalid_options');
  }
  const staged = v43Resolved ?? v42Resolved;
  if (staged) {
    if (!usage || !proxy.participantUsageGeneration ||
        initialObservationGeneration !== INITIAL_OBSERVATION_STRUCTURED_V2) throw new NamingTaskError('invalid_options');
    const usagePin = usage.snapshot().pin;
    if (staged.manifest.terraModel !== pin.terraModelId || usagePin.schemaVersion !== 'participant_model_pin_v3' ||
        usagePin.terraModelId !== pin.terraModelId || usagePin.jevModelId !== pin.jevModelId ||
        staged.manifest.serviceTierPolicy !== (terraServiceTier?.policy ?? null)) throw new NamingTaskError('invalid_options');
  }
  // A tier policy exists only on new v26-family receptions with the all-Terra pin and usage metering.
  if (terraServiceTier && (!(v26 || v36 || v39 || v40 || staged) || pin.schemaVersion !== 'participant_model_pin_v3' || !usage)) throw new NamingTaskError('invalid_options');
  const usageOnly = Boolean(usage) || historicalLimits !== undefined;
  const ledger = usage ?? (historicalLimits === undefined ? new RunBudget(limits!) : new LegacyParticipantUsageLedger(historicalLimits));
  const chat = participantChat(proxy, usageOnly);
  const choices: Dispatch = (payload, expected) => usageOnly ? proxy.participantUsageChoices!(payload, expected) : proxy.participantChoices(payload, expected);
  function meteredFetch(dispatch: Dispatch, provider: 'jev' | 'luna' | 'terra', expected: string): typeof fetch {
    if (ledger instanceof RunBudget) {
      if (provider === 'terra' || pin.schemaVersion === 'participant_model_pin_v3') throw new NamingTaskError('invalid_options');
      return participantLedgerFetch(ledger, provider, pin.lunaModelId, boundFetch(dispatch, expected, ledger));
    }
    return async (_url, init) => {
      if (init?.method?.toUpperCase() !== 'POST') throw new NamingTaskError('ai_unavailable');
      const { status, data } = await ledger.dispatch(provider, dispatch, JSON.parse(String(init.body)), init.signal);
      if (!Number.isInteger(status) || status < 200 || status > 599) throw new NamingTaskError('ai_unavailable');
      return status === 200 ? Response.json(data) :
        Response.json({ error: 'upstream_error' }, { status: status >= 400 ? status : 502 });
    };
  }
  const connection = v39Resolved?.manifest.transport;
  const chatConfig = { provider: 'cloudflare', baseUrl: 'https://internal.proxy/v1', purpose: connection?.terraPurpose ?? 'dialogue_turn',
    apiKey: 'service-binding-only', timeoutMs: connection?.lunaAttemptMs ?? profile.timeouts.lunaAttemptMs };
  const lunaClient = pin.schemaVersion === 'participant_model_pin_v3' ? null
    : createChatClient(chatConfig, meteredFetch(chat, 'luna', pin.lunaModelId));
  const terraClient = pin.schemaVersion === 'participant_model_pin_v1' ? null : createChatClient(chatConfig,
    meteredFetch((payload, expected) => proxy.participantUsageGeneration!(payload, expected), 'terra', pin.terraModelId));
  // Under a tier policy each phase gets its own client that names the phase; without one the existing client is used unchanged.
  const tierClients = new Map<string, NonNullable<typeof terraClient>>();
  const terraClientFor = (phase: unknown) => {
    if (!terraServiceTier || !terraClient) return terraClient;
    const name = typeof phase === 'string' ? phase : '';
    let tiered = tierClients.get(name);
    if (!tiered) {
      tiered = createChatClient(chatConfig, meteredFetch(tieredDispatch((payload, expected, tier) =>
        proxy.participantUsageGeneration!(payload, expected, tier), terraServiceTier, name), 'terra', pin.terraModelId));
      tierClients.set(name, tiered);
    }
    return tiered;
  };
  const client = terraClient ? {
    complete(messages: Parameters<NonNullable<typeof lunaClient>['complete']>[0],
      options?: Parameters<NonNullable<typeof lunaClient>['complete']>[1] & { phase?: string }) {
      const selected = participantChatProvider(pin, options?.phase) === 'terra' ? terraClientFor(options?.phase) : lunaClient;
      if (!selected) throw new NamingTaskError('invalid_options');
      return selected.complete(messages, options);
    },
  } : lunaClient!;
  const jevFetch = meteredFetch(choices, 'jev', pin.jevModelId);
  const transport: JevDecisionClientOptions = {
    // The native choice parser requires this format. boundFetch sends only the JSON body over the private RPC.
    readKey: async () => 'sk-or-service-binding-only-0000',
    fetchImpl: jevFetch,
    timeoutMs: connection?.decisionMs ?? profile.timeouts.decisionMs,
    researchLimits,
    ...(usageOnly ? { usagePolicy: PARTICIPANT_USAGE_ONLY } : { costCapUsd: limits!.jevUsd }),
  };
  const localTransport = usage ? {
    ...transport,
    fetchImpl: ((url, init) => usage.runPhase('local', () => jevFetch(url, init))) as typeof fetch,
  } : transport;
  const aiPublicTransport = usage ? {
    ...transport,
    fetchImpl: ((url, init) => {
      const questions = JSON.parse(String(init?.body)).questions;
      const phase = Object.keys(questions).some(key => key.endsWith('_support')) ? 'ai_support' : 'ai_function';
      return usage.runPhase(phase, () => jevFetch(url, init));
    }) as typeof fetch,
  } : transport;
  const jev: V39Jev['jev'] = (request, stage, options) => {
      if (!usage) throw new NamingTaskError('invalid_options');
      assertJevLimits(request);
      const label = /^[A-Za-z0-9_-]{1,128}$/u;
      if (Object.entries(request.questions).some(([name, question]) => !label.test(name) ||
          Object.keys(question.criteria).some(choice => !label.test(choice)))) throw new NamingTaskError('invalid_options');
      const phase = { prestage: 'local', plan: 'action_target', plan_details: 'detail' }[stage];
      // Each bounded batch may run independently; the choice transport itself allows one active request.
      return usage.runPhase(phase, () => createJevChoiceTransport(transport).request(request, options));
  };
  const jevResearch: JevResearchOptions<JevResearchLedger> & { v39?: V39Jev } = {
    ...(dialogue ?? {}), profile: runtimeProfile, ledger,
    ...(v26 ? { v26: { planTransport: createV26PlanTransport(transport), participantDialogueProfile } } : {}),
    ...(v36 && usage ? { v36: { participantDialogueProfile, jev } } : {}),
    ...(v39Resolved && usage ? { v39: {
      participantDialogueProfile: V39_PARTICIPANT_PROFILE, resolved: v39Resolved, jev,
      sendOnce: extractionSender(v39Resolved, proxy, usage, terraServiceTier),
      runLogicalExtraction: (phase, run) => usage.logical('terra', phase === 'local_extraction' ? 'dialogue' : 'ai_extraction', run),
    } } : {}),
    ...(v40Resolved && usage ? { v40: { participantDialogueProfile: V40_PARTICIPANT_PROFILE, resolved: v40Resolved } } : {}),
    ...(v42Resolved && usage ? { v42: { participantDialogueProfile: V42_PARTICIPANT_PROFILE, resolved: v42Resolved } } : {}),
    ...(v43Resolved && usage ? { v43: { participantDialogueProfile: V43_PARTICIPANT_PROFILE, resolved: v43Resolved } } : {}),
    ...(postGenerationCheck === undefined ? {} : { postGenerationCheck }),
    observer: createParticipantTerraObserver({ pin, own, proxy, cache, usage, initialObservationGeneration, preparedObservation, terraServiceTier }),
    jevDecision: createJevDecisionClient({ ...transport, enabled: true, questionLayout: runtimeProfile.questionLayout,
      participantTargetMenu: !dialogue, participantPrompts: dialogue !== null })!,
    localGrounding: {
      classifier: createJevLocalTestClassifier({ ...localTransport, enabled: true, timeoutMs: profile.timeouts.localMs,
        ...(dialogue ? { questionLayout: dialogue.profile.questionLayout, dialoguePolicy: dialogue.profile.dialoguePolicy } : {}) })!,
      aiPublicTransport, timeoutMs: profile.timeouts.localMs,
      researchLimits, aiPublicClaims: profile.localGrounding.aiPublicClaims,
    },
  };
  return { client, jevResearch };
}
