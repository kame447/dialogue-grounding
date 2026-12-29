import type { FigureId, PublicTurn, RequestMessage } from '../v26/contract.ts';
import type { ObservationInput, ObservationMemo } from '../observation/contract.ts';
import type { Attention } from './attention.ts';
import type { EvidenceTable, QuoteId } from './evidence.ts';
import type { TrialMemory } from './memory.ts';
import type { V43OpenGap } from './intervention.ts';
import type { JudgmentRight } from './naming.ts';
import type { SemanticNamingAct } from './naming-v38.ts';
import type { DecodedPlan } from './plan.ts';
import type { PrestageResult } from './prestage.ts';
import type { InputBudgetReport } from './input-budget.ts';
import type { V38Judgment } from './transition-v38.ts';

export const V40_PARTICIPANT_PROFILE = 'participant_dialogue_v40_visual_strategy';
export const V40_RUNTIME_VERSION = 'dialogue_v40_visual_strategy_v1';
export const V40_GENERATION_VERSION = 'terra_generation_v40_visual_strategy_v1';
export const V40_DECISION_VERSION = 'terra_visual_decision_v1';
export const V40_PIN_VERSION = 'v40_pin_v1';

export const V42_PARTICIPANT_PROFILE = 'participant_dialogue_v42_staged_strategy';
export const V42_RUNTIME_VERSION = 'dialogue_v42_staged_strategy_v1';
export const V42_GENERATION_VERSION = 'terra_generation_v42_staged_strategy_v1';
export const V42_RECOGNITION_VERSION = 'terra_v42_recognition_v1';
export const V42_EVALUATION_VERSION = 'terra_v42_evaluation_v1';
export const V42_SELECTION_VERSION = 'terra_v42_selection_v1';
export const V42_PIN_VERSION = 'v42_pin_v1';
/**
 * A, B and C receive every public turn (speaker, order, original text, quote ID) and their complete structured material.
 * There is no text budget and nothing is excerpted or omitted for length. Splitting into messages is lossless.
 */
export const V42_INPUT_POLICY = 'full_public_history_v1';
/** The research proxy's existing limits (workers/research-ai-proxy/src/index.mjs), less one repair message and a body margin. */
export const V42_TRANSPORT_LIMITS = Object.freeze({ messages: 256, repairMessages: 1, messageChars: 20_000,
  bodyBytes: 18 * 1024 * 1024 - 64 * 1024 });

/**
 * v43 runs the v42 stages and paths. Its own parts are A's instructions and output shape, the P5 intervention with its
 * naming restriction, and D's lines for them. B and C are v42's, so V42_EVALUATION_VERSION and V42_SELECTION_VERSION apply.
 */
export const V43_PARTICIPANT_PROFILE = 'participant_dialogue_v43_p5_intervention';
export const V43_RUNTIME_VERSION = 'dialogue_v43_p5_intervention_v1';
export const V43_GENERATION_VERSION = 'terra_generation_v43_p5_intervention_v1';
export const V43_RECOGNITION_VERSION = 'terra_v43_recognition_v1';
export const V43_PIN_VERSION = 'v43_pin_v1';
export type StagedRecognitionVersion = typeof V42_RECOGNITION_VERSION | typeof V43_RECOGNITION_VERSION;
/** The decision came from the staged A, B and C (v42 or v43), not from v40's one call. */
export const isStagedRecognition = (version: unknown): version is StagedRecognitionVersion =>
  version === V42_RECOGNITION_VERSION || version === V43_RECOGNITION_VERSION;

export type V42GapKind = 'explicit' | 'suspected' | 'undetermined';
type Outlook = 'high' | 'medium' | 'low' | 'unknown';
export type V42Evaluation = Readonly<{
  id: string;
  progress: 'advanced' | 'partial' | 'none' | 'unknown' | 'not_applicable';
  transition: V38Judgment['transition'];
  partnerContinuation: Outlook;
  continuation: Outlook;
  benefitElsewhere: Outlook;
  namingImpact: 'can_proceed' | 'partly_hindered' | 'hindered' | 'unknown';
}>;
/** A's recognition of one issue as saved at the turn it was made. It is not a B evaluation or a C choice. */
export type V42SavedRecognition = Readonly<{
  /** The last public turn A had read (the partner utterance it recognized). */
  turn: number;
  gap: V42GapKind;
  status: 'open' | 'resolved';
  figures: readonly FigureId[];
  quoteId: QuoteId;
  evidence: readonly QuoteId[];
  ownView: string;
  partnerView: string;
  discrepancy: string;
}>;
/**
 * How the latest recognition before the current partner utterance relates to this issue. Only `gap` is a mismatch
 * (explicit or suspected) both before and now on the same issue and the same non-empty target. `unrecorded` is an issue
 * from a record that predates saved recognitions. `target_unconfirmed` has an empty figure set before or now, and
 * `now_undetermined` had a mismatch before that A now leaves undetermined; neither can be compared beyond unknown.
 */
export type V42PriorBasis = 'gap' | 'undetermined' | 'resolved' | 'new_issue' | 'different_target' | 'target_unconfirmed' |
  'now_undetermined' | 'unrecorded';
export type V42PriorRecognition = Readonly<{
  id: string;
  basis: V42PriorBasis;
  previous: V42SavedRecognition | null;
  /** A's original gap kind for this issue in the current partner utterance (its row in recognized.gaps), if any. */
  now: V42GapKind | 'not_recognized';
  allowed: Readonly<{ progress: readonly V42Evaluation['progress'][]; transition: readonly V42Evaluation['transition'][] }>;
}>;
/**
 * A's recognition of who leads the current work, with its public evidence. It is not a fixed participant role, the last
 * speaker or the turn order, and it is kept apart from a delegated or requested move (movement).
 */
export type V42Initiative = Readonly<{ lead: 'ai' | 'human' | 'joint' | 'unknown'; quoteIds: readonly QuoteId[] }>;
/**
 * v42: the partner handed the next step to the AI ("次お願い"). Kept apart from A's initiative (the current work's lead):
 * who asked to hand over, who leads the next work and reply, who chooses the destination, and the partner's move
 * request with its scope. `moveRequest.leave` lists the issues A recognized as partner-led carries; empty means only the
 * lead was handed over, which is not a request to drop the current issues.
 */
export type V42Handover = Readonly<{
  requestedBy: 'human'; quoteId: QuoteId; leadAfter: 'ai'; destinationChooser: 'ai';
  /** leave: issues A recognized as partner-led carries. figures: A's figure pass (only when the partner passed one). */
  moveRequest: Readonly<{ by: 'human'; quoteId: QuoteId; leave: readonly string[]; figures?: readonly FigureId[] }>;
}>;
/** v42 A (researcher #31613): the partner passes these figures as a whole for another figure, with the public quote. */
export type V42WorkEntry = Readonly<{ turn: number; figureId: FigureId }>;
/** v42 A: the figure actually under joint naming work this turn, apart from the referred target (researcher #31653). */
export type V42Work = Readonly<{ figureId: FigureId; quoteId: QuoteId }>;
export type V42FigurePass = Readonly<{ figures: readonly FigureId[]; quoteId: QuoteId }>;
export type V42EvaluationTrace = Readonly<{
  version: typeof V42_EVALUATION_VERSION;
  status: 'not_called' | 'ok' | 'unavailable';
  evaluate: readonly string[];
  evaluations: readonly V42Evaluation[];
  inputBudget: InputBudgetReport | null;
  fallbackReason?: VisualFailure;
}>;
/** C's per-issue choices in v42. gather is active information gathering on an undetermined issue (not P1). */
export type V42HandlingAction = 'repair_now' | 'gather' | 'hold' | 'carry' | 'practical';
/**
 * The candidates the program builds for C from A's states, the definitions and what can be carried out. They never
 * depend on the condition or the manipulation scope. A gap (explicit/suspected) offers P1, P4 when possible and P5 when
 * its necessary conditions hold; an undetermined issue offers P3, gather and P4 when possible.
 */
export type V42Candidates = Readonly<{
  handling: readonly Readonly<{ id: string; gap: V42GapKind; actions: readonly V42HandlingAction[]; previousAiHold: boolean }>[];
  movement: Readonly<{ kinds: readonly ('stay' | 'advance' | 'revisit')[]; revisit: readonly string[];
    /**
     * Per issue whose P4 can go to another unnamed figure (advance with choose=ai): the unnamed figures left when that issue's
     * figures are excluded. Carrying several issues there needs a figure common to all their rows. Present only when offered.
     */
    newFigure?: readonly Readonly<{ issueId: string; figureIds: readonly FigureId[] }>[];
    /**
     * P4 to an independent aspect of the issue's own figure (researcher #31653), one row per issue that may be carried;
     * present only when offered.
     */
    aspects?: readonly Readonly<{ issueId: string; figureId: FigureId; aspects: readonly V42Aspect[] }>[] }>;
}>;
export type V42Aspect = 'whole' | 'contrast' | 'orientation' | 'naming';
export type V42SelectionTrace = Readonly<{
  status: 'not_called' | 'ok' | 'unavailable';
  reasons: readonly ('gap' | 'revisit')[];
  decide: readonly string[];
  revisitCandidates: number;
  movement: 'stay' | 'advance' | 'revisit' | null;
  inputBudget: InputBudgetReport | null;
  fallbackReason?: VisualFailure;
  version: typeof V42_SELECTION_VERSION;
  /** The offered candidates, recorded apart from the choice, its execution and any intervention. */
  candidates?: V42Candidates;
  /**
   * Issues without a candidate consistent with a kept partner move. They stay neutral and are not sent to C until the
   * researcher decides how such issues coexist with the move (recorded apart from model failures).
   */
  held?: readonly string[];
  handling: readonly Readonly<{
    id: string;
    action: V42HandlingAction;
    previousAiHold: boolean;
  }>[];
}>;

export type VisualDecisionInput = Readonly<{
  task: string;
  publicTurns: readonly PublicTurn[];
  own: ObservationInput;
  observationMemo: ObservationMemo;
  prior: TrialMemory;
  previousAttention: Attention | null;
  previousDestination?: FigureId;
  /** v42: the figure under joint naming work in earlier published turns, oldest first (P2's intervening work). */
  workHistory?: readonly V42WorkEntry[];
  /** v43: A's v43 instructions and output shape. B and C receive the same material as in v42. */
  participantV43?: true;
  /** v40 text budget, excluding the own-side image. v42 has no text budget. The complete memory is never modified. */
  maxChars?: number;
}>;
/** Why a v42 request could not be sent as its complete material. The stage fails with this reason instead. */
export type V42InputFailure = Readonly<{
  reason: 'input_capacity_exceeded' | 'unresolved_reference';
  messages: number;
  bytes: number;
  unresolved: readonly string[];
}>;
export type VisualDecisionRequest = Readonly<{
  messages: readonly RequestMessage[];
  format: 'prompt_json_v1';
  inputBudget: InputBudgetReport | null;
  inputFailure?: V42InputFailure;
}> & Readonly<
  | { version: typeof V40_DECISION_VERSION; stage?: never; inputFailure?: never }
  | { version: StagedRecognitionVersion; stage: 'recognition' }
  | { version: typeof V42_EVALUATION_VERSION; stage: 'evaluation' }
  | { version: typeof V42_SELECTION_VERSION; stage: 'selection' }
>;
export type VisualDecisionPort = (request: VisualDecisionRequest,
  options: Readonly<{ timeoutMs: number; signal?: AbortSignal }>) => Promise<string>;

export type VisualSummary = Readonly<{
  target: Readonly<{ figures: readonly FigureId[]; center: FigureId | null; comparisonFigures: readonly FigureId[] }>;
  observations: readonly Readonly<{ figureId: FigureId; shapeFacts: readonly string[]; uncertain: readonly string[] }>[];
  assessmentStatus: 'ok' | 'unavailable';
  omittedEvidence: boolean;
}>;
export type VisualFailure = 'request_failed' | 'invalid_response' | V42InputFailure['reason'];
export type VisualDecision = Readonly<{
  targetCorrections: readonly Readonly<{ issueId: string; figures: readonly FigureId[]; evidence: readonly QuoteId[] }>[];
  recognition: PrestageResult;
  selected: DecodedPlan;
  summary: VisualSummary;
  /** v43 only: the open explicit and suspected issues before the intervention, built without the condition. */
  openGaps?: readonly V43OpenGap[];
  trace: Readonly<{
    status: 'ok' | 'unavailable';
    inputBudget: InputBudgetReport | null;
    /** These are observed claims and source references, never hidden model reasoning. */
    /** v42 also records `point`: the issue's normalized point (a new issue's own, or the saved one of an existing issue). */
    /** v43 also records `judgmentRight`: a value on a partner-led P5 (humanLed=practical), otherwise null. */
    gaps: readonly Readonly<{ issueId: string; quoteId: QuoteId; gap?: V42GapKind; point?: string;
      ownView: string; partnerView: string; discrepancy: string; judgmentRight?: JudgmentRight | null }>[];
    /** v43 only: A's naming rows in A's order (rejectedNaming refers to these indices), with judgmentRight (null on a withdrawal). */
    naming?: readonly V43NamingRecognition[];
    rejectedNaming: readonly Readonly<{ index: number; reason: string }>[];
    references: readonly Readonly<{ quoteId: QuoteId; role: 'target' | 'comparison' | 'other'; figures: readonly FigureId[] }>[];
    /** v42 only: A's initiative recognition. */
    initiative?: V42Initiative;
    /** v42 only: the handover of the next step, derived from A's movement and partner-led carries. */
    handover?: V42Handover;
    /** v42 only: A's figure pass. */
    figurePass?: V42FigurePass;
    /** v42 only: the figure A recognized as actually under work; absent when none. */
    work?: V42Work;
    evaluation?: V42EvaluationTrace;
    fallbackReason?: VisualFailure;
  }> & Readonly<
    | { version: typeof V40_DECISION_VERSION; selection?: never; evaluation?: never }
    | { version: StagedRecognitionVersion; selection: V42SelectionTrace }
  >;
}>;
export type V43NamingRecognition = Omit<SemanticNamingAct, 'judgmentRight'> & Readonly<{ judgmentRight: JudgmentRight | null }>;
/** The original one-call contract has neither a stage tag nor a second decoder. */
export type PreparedVisualDecision = Readonly<{
  request: Extract<VisualDecisionRequest, { version: typeof V40_DECISION_VERSION }>;
  evidence: EvidenceTable;
  decode(raw: string): VisualDecision;
  unavailable(reason: 'request_failed' | 'invalid_response'): VisualDecision;
}>;
export type V42VisualDecisionRequest = Exclude<VisualDecisionRequest, { version: typeof V40_DECISION_VERSION }>;
export type V42VisualDecision = VisualDecision & Readonly<{
  trace: Extract<VisualDecision['trace'], { version: StagedRecognitionVersion }>;
}>;
export type V42PreparedVisualDecision = Readonly<{
  request: V42VisualDecisionRequest;
  evidence: EvidenceTable;
  decode(raw: string): PreparedVisualSelection;
  unavailable(reason: VisualFailure): V42VisualDecision;
}>;
export type PreparedVisualSelection = Readonly<{
  decision: V42VisualDecision;
  request: V42VisualDecisionRequest | null;
  evaluation?: Readonly<{
    request: V42VisualDecisionRequest;
    decode(raw: string): PreparedVisualSelection;
    unavailable(reason: VisualFailure): V42VisualDecision;
  }>;
  decode(raw: string): V42VisualDecision;
  unavailable(reason: VisualFailure): V42VisualDecision;
}>;
