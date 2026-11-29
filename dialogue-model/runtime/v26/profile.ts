import { MODEL_CONTRACT_V2, MODEL_CONTRACT_V2_TABLE_SHA256 } from '../model-identity-contract.ts';
import type { ResearchTrialProfileV3 } from '../v2/research-profile.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../web/participant-usage-policy.ts';
import {
  V26_GENERATION_VERSION, V26_MEMORY_VERSION, V26_PARTICIPANT_PROFILE, V26_RUNTIME_VERSION, V26_STATE_VERSION, V26_STRATEGY_POLICY,
} from './contract.ts';

export function v26ParticipantProfile(profile: Pick<ResearchTrialProfileV3, 'lunaRequest' | 'timeouts'>) {
  return Object.freeze({
    participantDialogueProfile: V26_PARTICIPANT_PROFILE,
    runtimeVersion: V26_RUNTIME_VERSION,
    generationVersion: V26_GENERATION_VERSION,
    stateVersion: V26_STATE_VERSION,
    memoryVersion: V26_MEMORY_VERSION,
    strategyPolicy: V26_STRATEGY_POLICY,
    modelContract: Object.freeze({ version: MODEL_CONTRACT_V2.version, tableSha256: MODEL_CONTRACT_V2_TABLE_SHA256 }),
    modelPinVersion: 'participant_model_pin_v3',
    usageProfile: PARTICIPANT_PRODUCTION_PROFILE,
    timeouts: Object.freeze({ ...profile.timeouts }),
    lunaRequest: Object.freeze({ ...profile.lunaRequest }),
  });
}

export const v26RecordOptions = Object.freeze({
  runtimeVersion: V26_RUNTIME_VERSION,
  generationVersion: V26_GENERATION_VERSION,
  strategyPolicy: V26_STRATEGY_POLICY,
});

const legacyOnlyOptions = [
  'postGenerationCheck', 'generationRetryVersion', 'jevNamingRestoreVersion', 'interventionPolicy',
  'technicalTrial', 'questionLayout', 'dialoguePolicy',
] as const;

export function hasV26RecordOptions(options: Record<string, unknown>) {
  return Object.entries(v26RecordOptions).every(([key, value]) => options[key] === value) &&
    !legacyOnlyOptions.some(key => Object.hasOwn(options, key));
}

/** The final submission request of v26. Same wording as the v2 request (dialogue-v2.mjs keeps its own copy, which the old S4 manifest
 * hashes as a whole file, so v26 does not import or change it). */
export function v26FinalInstructions(figureCount: number): string {
  if (!Number.isSafeInteger(figureCount) || figureCount < 1) throw new Error('Invalid figure count');
  return [
    '【実験環境からの非公開最終提出要求。対話相手の発話ではありません】',
    `対話は終了しました。自分自身の画像と公開対話履歴だけから、自分の${figureCount}図形それぞれの最終名称を提出してください。`,
    `JSONオブジェクトだけを返してください。キーは作業メモにある自分の${figureCount}つの内部参照IDで、値は名称の文字列です。合意できていない図形は空文字列にしてください。`,
    '説明、Markdown、追加キーは含めないでください。',
  ].join('\n');
}
