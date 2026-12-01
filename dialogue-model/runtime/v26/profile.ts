import { MODEL_CONTRACT_V2, MODEL_CONTRACT_V2_TABLE_SHA256 } from '../model-identity-contract.ts';
import type { ResearchTrialProfileV3 } from '../v2/research-profile.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../web/participant-usage-policy.ts';
import {
  V26_GENERATION_VERSION, V26_MEMORY_VERSION, V26_PARTICIPANT_PROFILE, V26_RUNTIME_VERSION, V26_STATE_VERSION, V26_STRATEGY_POLICY,
  V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE, V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
  V27_GENERATION_VERSION, V27_PARTICIPANT_PROFILE, V27_RUNTIME_VERSION,
  V27_STATE_VERSION, V28_MEMORY_VERSION, V28_PARTICIPANT_PROFILE, V28_RUNTIME_VERSION, V28_STATE_VERSION,
  V29_GENERATION_VERSION, V29_PARTICIPANT_PROFILE, V29_RUNTIME_VERSION, V30_GENERATION_VERSION, V30_PARTICIPANT_PROFILE, V30_RUNTIME_VERSION,
} from './contract.ts';
import type {
  V26GenerationVersion, V26MemoryVersion, V26ParticipantProfileId, V26RuntimeVersion, V26StateVersion, V26StrategyPolicy,
} from './contract.ts';

type V26ProfileVersions = Readonly<{
  runtimeVersion: V26RuntimeVersion; generationVersion: V26GenerationVersion; strategyPolicy: V26StrategyPolicy; stateVersion: V26StateVersion;
  memoryVersion: V26MemoryVersion;
}>;

/** The versions a reception on the v26 runtime (v26 1.x / 2.0, v27, v28 and v29) pins at approval. 1.x and 2.0 keep their values; v27
 * (role history) keeps 2.0's strategy policy (the same Jev questions and intervention) with its own runtime, generation and state
 * versions; v28 (unified judgment) keeps v27's generation version and strategy policy with its own runtime, state and memory versions;
 * v29 (perceptual parts) keeps v28's strategy policy, state and memory versions with its own runtime and generation versions; v30 (own
 * image and feature-based naming) does the same on top of v29. */
const PROFILE_VERSIONS: Readonly<Record<V26ParticipantProfileId, V26ProfileVersions>> = Object.freeze({
  [V26_PARTICIPANT_PROFILE]: Object.freeze({ runtimeVersion: V26_RUNTIME_VERSION, generationVersion: V26_GENERATION_VERSION,
    strategyPolicy: V26_STRATEGY_POLICY, stateVersion: V26_STATE_VERSION, memoryVersion: V26_MEMORY_VERSION }),
  [V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE]: Object.freeze({ runtimeVersion: V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION,
    generationVersion: V26_GENERATION_VERSION, strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, stateVersion: V26_STATE_VERSION,
    memoryVersion: V26_MEMORY_VERSION }),
  [V27_PARTICIPANT_PROFILE]: Object.freeze({ runtimeVersion: V27_RUNTIME_VERSION,
    generationVersion: V27_GENERATION_VERSION, strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
    stateVersion: V27_STATE_VERSION, memoryVersion: V26_MEMORY_VERSION }),
  [V28_PARTICIPANT_PROFILE]: Object.freeze({ runtimeVersion: V28_RUNTIME_VERSION,
    generationVersion: V27_GENERATION_VERSION, strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
    stateVersion: V28_STATE_VERSION, memoryVersion: V28_MEMORY_VERSION }),
  [V29_PARTICIPANT_PROFILE]: Object.freeze({ runtimeVersion: V29_RUNTIME_VERSION,
    generationVersion: V29_GENERATION_VERSION, strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
    stateVersion: V28_STATE_VERSION, memoryVersion: V28_MEMORY_VERSION }),
  [V30_PARTICIPANT_PROFILE]: Object.freeze({ runtimeVersion: V30_RUNTIME_VERSION,
    generationVersion: V30_GENERATION_VERSION, strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
    stateVersion: V28_STATE_VERSION, memoryVersion: V28_MEMORY_VERSION }),
});

export function isV26ParticipantProfile(value: unknown): value is V26ParticipantProfileId {
  return value === V26_PARTICIPANT_PROFILE || value === V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE ||
    value === V27_PARTICIPANT_PROFILE || value === V28_PARTICIPANT_PROFILE || value === V29_PARTICIPANT_PROFILE ||
    value === V30_PARTICIPANT_PROFILE;
}

export function v26ProfileVersions(profile: V26ParticipantProfileId = V26_PARTICIPANT_PROFILE): V26ProfileVersions {
  if (!isV26ParticipantProfile(profile)) throw new Error('Invalid v26 participant profile');
  return PROFILE_VERSIONS[profile];
}

/** 1.x / 2.0 only (the policy alone names the runtime there); v27, v28 and v29 share 2.0's policy, so their callers pass the runtime version. */
export function v26RuntimeVersion(policy: V26StrategyPolicy): V26RuntimeVersion {
  return policy === V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY ? V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION : V26_RUNTIME_VERSION;
}

export function isV27Runtime(version: unknown): version is typeof V27_RUNTIME_VERSION {
  return version === V27_RUNTIME_VERSION;
}

/** v28 (unified judgment): the role-history Terra request of v27 plus the v28 recognition and records. */
export function isV28Runtime(version: unknown): version is typeof V28_RUNTIME_VERSION {
  return version === V28_RUNTIME_VERSION;
}

/** v29 (perceptual parts): v28 plus the perceptual reading of the rotation memo's regions. */
export function isV29Runtime(version: unknown): version is typeof V29_RUNTIME_VERSION {
  return version === V29_RUNTIME_VERSION;
}

/** v30 (own image and feature-based naming): v29 plus the own image in Terra's generation request and the naming criterion. */
export function isV30Runtime(version: unknown): version is typeof V30_RUNTIME_VERSION {
  return version === V30_RUNTIME_VERSION;
}

/** Every runtime with the perceptual reading of the rotation memo's regions (v29 and v30). */
export function hasPerceptualParts(version: unknown): version is typeof V29_RUNTIME_VERSION | typeof V30_RUNTIME_VERSION {
  return isV29Runtime(version) || isV30Runtime(version);
}

/** Every runtime with the v28 recognition and records (v28, v29 and v30). */
export function hasUnifiedJudgment(version: unknown): version is typeof V28_RUNTIME_VERSION | typeof V29_RUNTIME_VERSION |
  typeof V30_RUNTIME_VERSION {
  return isV28Runtime(version) || hasPerceptualParts(version);
}

export function v26ParticipantProfile(profile: Pick<ResearchTrialProfileV3, 'lunaRequest' | 'timeouts'>,
  participantDialogueProfile: V26ParticipantProfileId = V26_PARTICIPANT_PROFILE) {
  const { runtimeVersion, generationVersion, strategyPolicy, stateVersion, memoryVersion } = v26ProfileVersions(participantDialogueProfile);
  return Object.freeze({
    participantDialogueProfile,
    runtimeVersion,
    generationVersion,
    stateVersion,
    memoryVersion,
    strategyPolicy,
    modelContract: Object.freeze({ version: MODEL_CONTRACT_V2.version, tableSha256: MODEL_CONTRACT_V2_TABLE_SHA256 }),
    modelPinVersion: 'participant_model_pin_v3',
    usageProfile: PARTICIPANT_PRODUCTION_PROFILE,
    timeouts: Object.freeze({ ...profile.timeouts }),
    lunaRequest: Object.freeze({ ...profile.lunaRequest }),
  });
}

export function v26RecordOptions(profile: V26ParticipantProfileId = V26_PARTICIPANT_PROFILE) {
  const { runtimeVersion, generationVersion, strategyPolicy } = v26ProfileVersions(profile);
  return { runtimeVersion, generationVersion, strategyPolicy } as const;
}

const legacyOnlyOptions = [
  'postGenerationCheck', 'generationRetryVersion', 'jevNamingRestoreVersion', 'interventionPolicy',
  'technicalTrial', 'questionLayout', 'dialoguePolicy',
] as const;

export function hasV26RecordOptions(options: Record<string, unknown>) {
  return isV26ParticipantProfile(options.participantDialogueProfile) &&
    Object.entries(v26RecordOptions(options.participantDialogueProfile)).every(([key, value]) => options[key] === value) &&
    !legacyOnlyOptions.some(key => Object.hasOwn(options, key));
}

/** The v26 final submission formats the committed name ledger (the request carries the ledger, not the image or the dialogue). */
export function v26FinalInstructions(figureCount: number): string {
  if (!Number.isSafeInteger(figureCount) || figureCount < 1) throw new Error('Invalid figure count');
  return [
    '【実験環境からの非公開最終提出要求。対話相手の発話ではありません】',
    `対話は終了しました。作業メモの合意台帳に従って、自分の${figureCount}図形それぞれの最終名称を提出してください。`,
    `JSONオブジェクトだけを返してください。キーは作業メモにある自分の${figureCount}つの内部参照IDで、値は名称の文字列です。合意できていない図形は空文字列にしてください。`,
    '説明、Markdown、追加キーは含めないでください。',
  ].join('\n');
}
