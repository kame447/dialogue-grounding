import { MODEL_CONTRACT_V2, MODEL_CONTRACT_V2_TABLE_SHA256 } from '../model-identity-contract.ts';
import type { ResearchTrialProfileV3 } from '../v2/research-profile.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../web/participant-usage-policy.ts';
import {
  V26_GENERATION_VERSION, V26_MEMORY_VERSION, V26_PARTICIPANT_PROFILE, V26_RUNTIME_VERSION, V26_STATE_VERSION, V26_STRATEGY_POLICY,
  V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE, V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
} from './contract.ts';
import type { V26ParticipantProfileId, V26RuntimeVersion, V26StrategyPolicy } from './contract.ts';

export function isV26ParticipantProfile(value: unknown): value is V26ParticipantProfileId {
  return value === V26_PARTICIPANT_PROFILE || value === V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE;
}

export function v26RuntimeVersion(policy: V26StrategyPolicy): V26RuntimeVersion {
  return policy === V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY ? V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION : V26_RUNTIME_VERSION;
}

export function v26ParticipantProfile(profile: Pick<ResearchTrialProfileV3, 'lunaRequest' | 'timeouts'>,
  participantDialogueProfile: V26ParticipantProfileId = V26_PARTICIPANT_PROFILE) {
  const { runtimeVersion, strategyPolicy } = v26RecordOptions(participantDialogueProfile);
  return Object.freeze({
    participantDialogueProfile,
    runtimeVersion,
    generationVersion: V26_GENERATION_VERSION,
    stateVersion: V26_STATE_VERSION,
    memoryVersion: V26_MEMORY_VERSION,
    strategyPolicy,
    modelContract: Object.freeze({ version: MODEL_CONTRACT_V2.version, tableSha256: MODEL_CONTRACT_V2_TABLE_SHA256 }),
    modelPinVersion: 'participant_model_pin_v3',
    usageProfile: PARTICIPANT_PRODUCTION_PROFILE,
    timeouts: Object.freeze({ ...profile.timeouts }),
    lunaRequest: Object.freeze({ ...profile.lunaRequest }),
  });
}

export function v26RecordOptions(profile: V26ParticipantProfileId = V26_PARTICIPANT_PROFILE) {
  const strategyPolicy = profile === V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE ? V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY : V26_STRATEGY_POLICY;
  return { runtimeVersion: v26RuntimeVersion(strategyPolicy), generationVersion: V26_GENERATION_VERSION, strategyPolicy } as const;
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
