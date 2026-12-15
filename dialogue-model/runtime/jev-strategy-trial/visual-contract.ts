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

export type VisualDecisionInput = Readonly<{
  task: string;
  publicTurns: readonly PublicTurn[];
  own: ObservationInput;
  observationMemo: ObservationMemo;
  prior: TrialMemory;
  previousAttention: Attention | null;
  previousDestination?: FigureId;
  /** Text budget, excluding the own-side image. The complete memory is never modified. */
  maxChars?: number;
}>;
export type VisualDecisionRequest = Readonly<{
  version: typeof V40_DECISION_VERSION;
  stage: 'recognition' | 'selection';
  messages: readonly RequestMessage[];
  format: 'prompt_json_v1';
  inputBudget: InputBudgetReport | null;
}>;
export type VisualDecisionPort = (request: VisualDecisionRequest,
  options: Readonly<{ timeoutMs: number; signal?: AbortSignal }>) => Promise<string>;

export type VisualSummary = Readonly<{
  target: Readonly<{ figures: readonly FigureId[]; center: FigureId | null; comparisonFigures: readonly FigureId[] }>;
  observations: readonly Readonly<{ figureId: FigureId; shapeFacts: readonly string[]; uncertain: readonly string[] }>[];
  assessmentStatus: 'ok' | 'unavailable';
  omittedEvidence: boolean;
}>;
export type VisualFailure = 'request_failed' | 'invalid_response';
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
    version: typeof V40_DECISION_VERSION;
    status: 'ok' | 'unavailable';
    inputBudget: InputBudgetReport | null;
    /** These are observed claims and source references, never hidden model reasoning. */
    gaps: readonly Readonly<{ issueId: string; quoteId: QuoteId; ownView: string; partnerView: string; discrepancy: string }>[];
    rejectedNaming: readonly Readonly<{ index: number; reason: string }>[];
    references: readonly Readonly<{ quoteId: QuoteId; role: 'target' | 'comparison' | 'other'; figures: readonly FigureId[] }>[];
    selection: VisualSelectionTrace;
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
  decode(raw: string): VisualDecision;
  unavailable(reason: VisualFailure): VisualDecision;
}>;
