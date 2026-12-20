import { createHash } from 'node:crypto';
import { researchHash } from '../v2/research-profile.ts';
import { candidateExtractionProfileHash } from './extraction-contract.ts';
import { V36_STATE_VERSION, V36_STRATEGY_POLICY } from './contract.ts';
import { resolveV39 } from './v39-profile.ts';
import type { V39ResolveInput } from './v39-contract.ts';
import type { V40TurnRuntimeOptions } from './v40-profile.ts';
import type { V42ManipulationScope } from './intervention.ts';
import { V42_EVALUATION_VERSION, V42_GENERATION_VERSION, V42_INPUT_POLICY, V42_PARTICIPANT_PROFILE, V42_PIN_VERSION,
  V42_RECOGNITION_VERSION, V42_RUNTIME_VERSION, V42_SELECTION_VERSION } from './visual-contract.ts';
import { V42_AGREED_INSTRUCTIONS, V42_EVALUATION_INSTRUCTIONS, V42_PARTICIPANT_INSTRUCTIONS,
  V42_RECOGNITION_INSTRUCTIONS, V42_SELECTION_INSTRUCTIONS } from './v42-instructions.ts';

const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Which AI strategies the condition manipulates. `p3_p4` (default, as before) leaves P5 unmanipulated. `p3_p4_p5` is
 * recorded and selectable, but the alternative for a refused P5 awaits the researcher's discussion with the professor:
 * createV42TurnRuntime refuses to run it, so no experiment can execute an unapproved alternative.
 */
export const V42_MANIPULATION_SCOPES: readonly V42ManipulationScope[] = ['p3_p4', 'p3_p4_p5'];
export type V42ResolveInput = V39ResolveInput & Readonly<{ manipulationScope?: V42ManipulationScope }>;

export function resolveV42(input: V42ResolveInput) {
  const manipulationScope = input.manipulationScope ?? 'p3_p4';
  if (!V42_MANIPULATION_SCOPES.includes(manipulationScope)) throw new TypeError('invalid_v42_manipulation_scope');
  const { manipulationScope: _scope, ...v39Input } = input;
  const legacy = resolveV39(v39Input);
  const manifest = Object.freeze({
    participantProfile: V42_PARTICIPANT_PROFILE, runtimeVersion: V42_RUNTIME_VERSION, generationVersion: V42_GENERATION_VERSION,
    decisionVersion: V42_RECOGNITION_VERSION, evaluationVersion: V42_EVALUATION_VERSION, selectionVersion: V42_SELECTION_VERSION,
    decisionMode: 'vision_integrated', decisionFormat: 'prompt_json_v1',
    decisionInstructionsSha256: researchHash([V42_RECOGNITION_INSTRUCTIONS, V42_EVALUATION_INSTRUCTIONS, V42_SELECTION_INSTRUCTIONS]),
    recognitionInstructionsSha256: digest(V42_RECOGNITION_INSTRUCTIONS),
    evaluationInstructionsSha256: digest(V42_EVALUATION_INSTRUCTIONS),
    selectionInstructionsSha256: digest(V42_SELECTION_INSTRUCTIONS),
    generationInstructionsSha256: digest(V42_PARTICIPANT_INSTRUCTIONS),
    agreedInstructionsSha256: digest(V42_AGREED_INSTRUCTIONS),
    stateVersion: V36_STATE_VERSION, strategyPolicy: V36_STRATEGY_POLICY, rotationMode: input.rotationMode,
    inputPolicy: V42_INPUT_POLICY, terraModel: input.modelPin.terraModelId, serviceTierPolicy: input.terraServiceTierPolicy ?? null,
    manipulationScope,
  } as const);
  const seed = researchHash({ base: legacy.base, manifest });
  return Object.freeze({ base: legacy.base, manifest, seed, spec: legacy.spec, binding: legacy.binding,
    pin: Object.freeze({ version: V42_PIN_VERSION, profileSha256: candidateExtractionProfileHash(seed, legacy.spec) } as const) });
}

export type V42Resolved = ReturnType<typeof resolveV42>;
export type V42Pin = V42Resolved['pin'];
export type V42TurnRuntimeOptions = Omit<V40TurnRuntimeOptions, 'resolved'> & Readonly<{ resolved: V42Resolved }>;
