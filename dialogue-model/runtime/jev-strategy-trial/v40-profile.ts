import { researchHash } from '../v2/research-profile.ts';
import type { CandidateTurnRuntimeOptions } from './extraction-contract.ts';
import { candidateExtractionProfileHash } from './extraction-contract.ts';
import { V40_PARTICIPANT_INSTRUCTIONS } from './generation.ts';
import { V36_STATE_VERSION, V36_STRATEGY_POLICY } from './contract.ts';
import { resolveV39 } from './v39-profile.ts';
import type { V39ResolveInput, V39Resolved } from './v39-contract.ts';
import { V40_DECISION_VERSION, V40_GENERATION_VERSION, V40_PARTICIPANT_PROFILE, V40_PIN_VERSION, V40_RUNTIME_VERSION } from './visual-contract.ts';
import type { VisualDecisionPort } from './visual-contract.ts';
import { V40_SELECTION_INSTRUCTIONS, V40_VISUAL_INSTRUCTIONS } from './visual-decision.ts';

export type V40Pin = Readonly<{ version: typeof V40_PIN_VERSION; profileSha256: string }>;
export type V40Resolved = Readonly<{
  base: string;
  manifest: Readonly<{
    participantProfile: typeof V40_PARTICIPANT_PROFILE;
    runtimeVersion: typeof V40_RUNTIME_VERSION;
    generationVersion: typeof V40_GENERATION_VERSION;
    decisionVersion: typeof V40_DECISION_VERSION;
    decisionInstructionsSha256: string;
    generationInstructionsSha256: string;
    decisionMode: 'vision_integrated';
    decisionFormat: 'prompt_json_v1';
    stateVersion: typeof V36_STATE_VERSION;
    strategyPolicy: typeof V36_STRATEGY_POLICY;
    rotationMode: V39ResolveInput['rotationMode'];
    textBudget: 36_000;
    terraModel: string;
    serviceTierPolicy: V39ResolveInput['terraServiceTierPolicy'] | null;
  }>;
  seed: string;
  spec: V39Resolved['spec'];
  binding: V39Resolved['binding'];
  pin: V40Pin;
}>;
export type V40TurnRuntimeOptions = Omit<CandidateTurnRuntimeOptions,
  'rotationMode' | 'spec' | 'baseProfileSha256' | 'sendOnce' | 'jev' | 'onHumanExtractionDiagnostic' | 'onAiExtractionDiagnostic'> & Readonly<{
  resolved: V40Resolved;
  decideVisual?: VisualDecisionPort;
}>;

/** A new reception/profile hash. Existing v39 pins, prompts and in-flight trials remain unchanged. */
export function resolveV40(input: V39ResolveInput): V40Resolved {
  const legacy = resolveV39(input);
  const manifest = Object.freeze({
    participantProfile: V40_PARTICIPANT_PROFILE, runtimeVersion: V40_RUNTIME_VERSION, generationVersion: V40_GENERATION_VERSION,
    decisionVersion: V40_DECISION_VERSION, decisionMode: 'vision_integrated' as const, decisionFormat: 'prompt_json_v1' as const,
    decisionInstructionsSha256: researchHash([V40_VISUAL_INSTRUCTIONS, V40_SELECTION_INSTRUCTIONS]),
    generationInstructionsSha256: researchHash(V40_PARTICIPANT_INSTRUCTIONS),
    stateVersion: V36_STATE_VERSION, strategyPolicy: V36_STRATEGY_POLICY, rotationMode: input.rotationMode,
    textBudget: 36_000 as const, terraModel: input.modelPin.terraModelId, serviceTierPolicy: input.terraServiceTierPolicy ?? null,
  });
  const seed = researchHash({ base: legacy.base, manifest });
  return Object.freeze({ base: legacy.base, manifest, seed, spec: legacy.spec, binding: legacy.binding,
    pin: Object.freeze({ version: V40_PIN_VERSION, profileSha256: candidateExtractionProfileHash(seed, legacy.spec) }) });
}
