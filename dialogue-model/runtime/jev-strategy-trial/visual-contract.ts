import type { FigureId, PublicTurn, RequestMessage } from '../v26/contract.ts';
import type { ObservationInput, ObservationMemo } from '../observation/contract.ts';
import type { Attention } from './attention.ts';
import type { EvidenceTable, QuoteId } from './evidence.ts';
import type { TrialMemory } from './memory.ts';
import type { DecodedPlan } from './plan.ts';
import type { PrestageResult } from './prestage.ts';
import type { InputBudgetReport } from './input-budget.ts';
import type { V38Judgment } from './transition-v38.ts';

export const V40_PARTICIPANT_PROFILE = 'participant_dialogue_v40_visual_strategy';
export const V40_RUNTIME_VERSION = 'dialogue_v40_visual_strategy_v1';
export const V40_GENERATION_VERSION = 'terra_generation_v40_visual_strategy_v1';
export const V40_DECISION_VERSION = 'terra_visual_decision_v2';
export const V40_PIN_VERSION = 'v40_pin_v1';

export const V41_PARTICIPANT_PROFILE = 'participant_dialogue_v41_staged_strategy';
export const V41_RUNTIME_VERSION = 'dialogue_v41_staged_strategy_v1';
export const V41_GENERATION_VERSION = 'terra_generation_v41_staged_strategy_v1';
export const V41_RECOGNITION_VERSION = 'terra_v41_recognition_v1';
export const V41_EVALUATION_VERSION = 'terra_v41_evaluation_v1';
export const V41_SELECTION_VERSION = 'terra_v41_selection_v1';
export const V41_PIN_VERSION = 'v41_pin_v1';
/**
 * A, B and C receive every public turn (speaker, order, original text, quote ID) and their complete structured material.
 * There is no text budget and nothing is excerpted or omitted for length. Splitting into messages is lossless.
 */
export const V41_INPUT_POLICY = 'full_public_history_v1';
/** The research proxy's existing limits (workers/research-ai-proxy/src/index.mjs), less one repair message and a body margin. */
export const V41_TRANSPORT_LIMITS = Object.freeze({ messages: 256, repairMessages: 1, messageChars: 20_000,
  bodyBytes: 18 * 1024 * 1024 - 64 * 1024 });

export type V41GapKind = 'explicit' | 'suspected' | 'undetermined';
type Outlook = 'high' | 'medium' | 'low' | 'unknown';
export type V41Evaluation = Readonly<{
  id: string;
  progress: 'advanced' | 'partial' | 'none' | 'unknown' | 'not_applicable';
  transition: V38Judgment['transition'];
  partnerContinuation: Outlook;
  ownExplanationChange: Outlook;
  continuation: Outlook;
  benefitElsewhere: Outlook;
  namingImpact: 'can_proceed' | 'partly_hindered' | 'hindered' | 'unknown';
}>;
export type V41EvaluationTrace = Readonly<{
  version: typeof V41_EVALUATION_VERSION;
  status: 'not_called' | 'ok' | 'unavailable';
  evaluate: readonly string[];
  evaluations: readonly V41Evaluation[];
  inputBudget: InputBudgetReport | null;
  fallbackReason?: VisualFailure;
}>;
export type V41SelectionTrace = Omit<VisualSelectionTrace, 'handling'> & Readonly<{
  version: typeof V41_SELECTION_VERSION;
  handling: readonly Readonly<{
    id: string;
    action: VisualSelectionTrace['handling'][number]['action'];
    previousAiHold: boolean;
  }>[];
}>;

export type VisualDecisionInput = Readonly<{
  participantV41?: true;
  task: string;
  publicTurns: readonly PublicTurn[];
  own: ObservationInput;
  observationMemo: ObservationMemo;
  prior: TrialMemory;
  previousAttention: Attention | null;
  previousDestination?: FigureId;
  /** v40 text budget, excluding the own-side image. v41 has no text budget. The complete memory is never modified. */
  maxChars?: number;
}>;
/** Why a v41 request could not be sent as its complete material. The stage fails with this reason instead. */
export type V41InputFailure = Readonly<{
  reason: 'input_capacity_exceeded' | 'unresolved_reference';
  messages: number;
  bytes: number;
  unresolved: readonly string[];
}>;
export type VisualDecisionRequest = Readonly<{
  messages: readonly RequestMessage[];
  format: 'prompt_json_v1';
  inputBudget: InputBudgetReport | null;
  inputFailure?: V41InputFailure;
}> & Readonly<
  | { version: typeof V40_DECISION_VERSION; stage: 'recognition' | 'selection' }
  | { version: typeof V41_RECOGNITION_VERSION; stage: 'recognition' }
  | { version: typeof V41_EVALUATION_VERSION; stage: 'evaluation' }
  | { version: typeof V41_SELECTION_VERSION; stage: 'selection' }
>;
export type VisualDecisionPort = (request: VisualDecisionRequest,
  options: Readonly<{ timeoutMs: number; signal?: AbortSignal }>) => Promise<string>;

export type VisualSummary = Readonly<{
  target: Readonly<{ figures: readonly FigureId[]; center: FigureId | null; comparisonFigures: readonly FigureId[] }>;
  observations: readonly Readonly<{ figureId: FigureId; shapeFacts: readonly string[]; uncertain: readonly string[] }>[];
  assessmentStatus: 'ok' | 'unavailable';
  omittedEvidence: boolean;
}>;
export type VisualFailure = 'request_failed' | 'invalid_response' | V41InputFailure['reason'];
export type VisualSelectionTrace = Readonly<{
  status: 'not_called' | 'ok' | 'unavailable';
  reasons: readonly ('gap' | 'revisit')[];
  decide: readonly string[];
  revisitCandidates: number;
  handling: readonly Readonly<{
    id: string;
    action: 'repair_now' | 'hold' | 'carry' | 'practical' | 'in_progress';
    actual: 'shared' | 'own_only' | 'no_gain' | 'unknown';
    transition: V38Judgment['transition'];
    continueHere: 'partner_detail' | 'new_angle' | 'both' | 'low' | 'unknown';
    benefitElsewhere: 'yes' | 'no' | 'unknown';
  }>[];
  movement: 'stay' | 'advance' | 'revisit' | null;
  inputBudget: InputBudgetReport | null;
  fallbackReason?: VisualFailure;
}>;
export type VisualDecision = Readonly<{
  targetCorrections: readonly Readonly<{ issueId: string; figures: readonly FigureId[]; evidence: readonly QuoteId[] }>[];
  recognition: PrestageResult;
  selected: DecodedPlan;
  summary: VisualSummary;
  trace: Readonly<{
    version: typeof V40_DECISION_VERSION | typeof V41_RECOGNITION_VERSION;
    status: 'ok' | 'unavailable';
    inputBudget: InputBudgetReport | null;
    /** These are observed claims and source references, never hidden model reasoning. */
    /** v41 also records `point`: the issue's normalized point (a new issue's own, or the saved one of an existing issue). */
    gaps: readonly Readonly<{ issueId: string; quoteId: QuoteId; gap?: V41GapKind; point?: string;
      ownView: string; partnerView: string; discrepancy: string }>[];
    rejectedNaming: readonly Readonly<{ index: number; reason: string }>[];
    references: readonly Readonly<{ quoteId: QuoteId; role: 'target' | 'comparison' | 'other'; figures: readonly FigureId[] }>[];
    evaluation?: V41EvaluationTrace;
    selection: VisualSelectionTrace | V41SelectionTrace;
    fallbackReason?: VisualFailure;
  }>;
}>;
export type PreparedVisualDecision = Readonly<{
  request: VisualDecisionRequest;
  evidence: EvidenceTable;
  decode(raw: string): PreparedVisualSelection;
  unavailable(reason: VisualFailure): VisualDecision;
}>;
export type PreparedVisualSelection = Readonly<{
  decision: VisualDecision;
  request: VisualDecisionRequest | null;
  evaluation?: Readonly<{
    request: VisualDecisionRequest;
    decode(raw: string): PreparedVisualSelection;
    unavailable(reason: VisualFailure): VisualDecision;
  }>;
  decode(raw: string): VisualDecision;
  unavailable(reason: VisualFailure): VisualDecision;
}>;
