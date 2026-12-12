// Local research trial identifiers. Production reception profiles do not include this trial.
export const V34_PARTICIPANT_PROFILE = "participant_dialogue_v34_jev_strategy_trial";
export const V34_RUNTIME_VERSION = "dialogue_v34_jev_strategy_v5";
export const V34_STATE_VERSION = "dialogue_v34_state_v1";
export const V34_MEMORY_VERSION = "v34_memory_v1";
export const V34_GENERATION_VERSION = "terra_generation_v34_jev_strategy_v2";
export const V34_STRATEGY_POLICY = "v34_scoped_hold_carry_intervention_v2";
export const V34_COMPARISON_PROJECTION = "v34_comparison_projection_v1";

export const V36_PARTICIPANT_PROFILE = "participant_dialogue_v36_jev_strategy";
export const V36_RUNTIME_VERSION = "dialogue_v36_jev_strategy_v1";
export const V36_STATE_VERSION = "dialogue_v36_state_v1";
export const V36_GENERATION_VERSION = "terra_generation_v36_jev_strategy_v1";
export const V36_STRATEGY_POLICY = "v36_scoped_hold_carry_intervention_v1";

export const V37_PARTICIPANT_PROFILE = "participant_dialogue_v37_jev_strategy";
export const V37_RUNTIME_VERSION = "dialogue_v37_jev_strategy_v1";
export const V37_GENERATION_VERSION = "terra_generation_v37_jev_strategy_v1";

// Next version (provisional internal name v38; the formal version name is undecided). It reuses the v36 state and
// strategy policy like v37, and is told apart by the runtime and generation versions recorded in every trace.
export const V38_PARTICIPANT_PROFILE = "participant_dialogue_v38_jev_strategy";
export const V38_RUNTIME_VERSION = "dialogue_v38_jev_strategy_v1";
export const V38_GENERATION_VERSION = "terra_generation_v38_jev_strategy_v1";

export type V36FamilyParticipantProfile = typeof V36_PARTICIPANT_PROFILE | typeof V37_PARTICIPANT_PROFILE | typeof V38_PARTICIPANT_PROFILE;
export type V36FamilyRuntimeVersion = typeof V36_RUNTIME_VERSION | typeof V37_RUNTIME_VERSION | typeof V38_RUNTIME_VERSION;

export function isV36ParticipantProfile(value: unknown): value is typeof V36_PARTICIPANT_PROFILE {
  return value === V36_PARTICIPANT_PROFILE;
}

export function isV36FamilyParticipantProfile(value: unknown): value is V36FamilyParticipantProfile {
  return isV36ParticipantProfile(value) || value === V37_PARTICIPANT_PROFILE || value === V38_PARTICIPANT_PROFILE;
}

export function isV36FamilyRuntimeVersion(value: unknown): value is V36FamilyRuntimeVersion {
  return value === V36_RUNTIME_VERSION || value === V37_RUNTIME_VERSION || value === V38_RUNTIME_VERSION;
}
