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

export function isV36ParticipantProfile(value: unknown): value is typeof V36_PARTICIPANT_PROFILE {
  return value === V36_PARTICIPANT_PROFILE;
}
