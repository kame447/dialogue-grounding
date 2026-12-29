import { createHash } from 'node:crypto';
import { researchHash } from '../v2/research-profile.ts';
import { candidateExtractionProfileHash } from './extraction-contract.ts';
import { V36_STATE_VERSION, V36_STRATEGY_POLICY } from './contract.ts';
import { resolveV39 } from './v39-profile.ts';
import type { V39ResolveInput } from './v39-contract.ts';
import type { V40TurnRuntimeOptions } from './v40-profile.ts';
import { V42_EVALUATION_VERSION, V42_INPUT_POLICY, V42_SELECTION_VERSION, V43_GENERATION_VERSION, V43_PARTICIPANT_PROFILE,
  V43_PIN_VERSION, V43_RECOGNITION_VERSION, V43_RUNTIME_VERSION } from './visual-contract.ts';
import { V42_AGREED_INSTRUCTIONS, V42_EVALUATION_INSTRUCTIONS, V42_PARTICIPANT_INSTRUCTIONS,
  V42_SELECTION_INSTRUCTIONS } from './v42-instructions.ts';
import { V43_NAMING_RESTRICTION_LINES, V43_RECOGNITION_INSTRUCTIONS, V43_REPAIR_DIRECTIVES } from './v43-instructions.ts';

const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * v43: the condition manipulates P3, P4 and P5. The scope is fixed for the profile, never a reception setting.
 * The manifest also fixes D's lines for the intervention, which v42's manifest leaves out, so that one pin cannot run two
 * versions of them. Existing v42 pins do not depend on this file.
 */
export function resolveV43(input: V39ResolveInput) {
  const legacy = resolveV39(input);
  const manifest = Object.freeze({
    participantProfile: V43_PARTICIPANT_PROFILE, runtimeVersion: V43_RUNTIME_VERSION, generationVersion: V43_GENERATION_VERSION,
    decisionVersion: V43_RECOGNITION_VERSION, evaluationVersion: V42_EVALUATION_VERSION, selectionVersion: V42_SELECTION_VERSION,
    decisionMode: 'vision_integrated', decisionFormat: 'prompt_json_v1',
    decisionInstructionsSha256: researchHash([V43_RECOGNITION_INSTRUCTIONS, V42_EVALUATION_INSTRUCTIONS, V42_SELECTION_INSTRUCTIONS]),
    recognitionInstructionsSha256: digest(V43_RECOGNITION_INSTRUCTIONS),
    evaluationInstructionsSha256: digest(V42_EVALUATION_INSTRUCTIONS),
    selectionInstructionsSha256: digest(V42_SELECTION_INSTRUCTIONS),
    generationInstructionsSha256: digest(V42_PARTICIPANT_INSTRUCTIONS),
    agreedInstructionsSha256: digest(V42_AGREED_INSTRUCTIONS),
    repairInstructionsSha256: researchHash(V43_REPAIR_DIRECTIVES),
    namingRestrictionInstructionsSha256: researchHash(V43_NAMING_RESTRICTION_LINES),
    stateVersion: V36_STATE_VERSION, strategyPolicy: V36_STRATEGY_POLICY, rotationMode: input.rotationMode,
    inputPolicy: V42_INPUT_POLICY, terraModel: input.modelPin.terraModelId, serviceTierPolicy: input.terraServiceTierPolicy ?? null,
    manipulationScope: 'p3_p4_p5',
  } as const);
  const seed = researchHash({ base: legacy.base, manifest });
  return Object.freeze({ base: legacy.base, manifest, seed, spec: legacy.spec, binding: legacy.binding,
    pin: Object.freeze({ version: V43_PIN_VERSION, profileSha256: candidateExtractionProfileHash(seed, legacy.spec) } as const) });
}

export type V43Resolved = ReturnType<typeof resolveV43>;
export type V43Pin = V43Resolved['pin'];
export type V43TurnRuntimeOptions = Omit<V40TurnRuntimeOptions, 'resolved'> & Readonly<{ resolved: V43Resolved }>;
