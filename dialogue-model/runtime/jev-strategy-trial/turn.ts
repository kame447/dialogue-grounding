import { isDeepStrictEqual } from "node:util";
import { mergeReobservation, validateObservationMemo } from "../observation/observe.ts";
import type { ObservationInput, ObservationMemo, ReobservationInput, ReobservationResult } from "../observation/contract.ts";
import type { JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import { researchHash } from "../v2/research-profile.ts";
import type { FigureId, OwnConstrual, PublicTurn, Strategy } from "../v26/contract.ts";
import { describeAttentionChange } from "./attention.ts";
import type { Attention } from "./attention.ts";
import { projectComparisonForPlan, projectComparisonForRecognition } from "./comparison.ts";
import type { ComparisonRecognition } from "./comparison.ts";
import { V34_MEMORY_VERSION, V34_RUNTIME_VERSION, V34_STATE_VERSION } from "./contract.ts";
import { buildEvidenceTable } from "./evidence.ts";
import { EXTRACTION_CONTRACT_VERSION } from "./extraction-contract.ts";
import type { CandidateHumanUnit } from "./extraction-contract.ts";
import type { EvidenceInput, EvidenceIssue, EvidenceTable, QuoteId, VerifiedQa } from "./evidence.ts";
import { acceptedV40NamingChoices, validateV40NamingPublication, v42AcceptedNamingChoices, buildV42GenerationInput, captureGeneration, readTrialGeneration, v42HeldNamingFigures, v42SettleNaming } from "./generation.ts";
import type { GenerationContext, TerraGenerationRequest, TerraHistoryLimits, TrialGenerationOutput } from "./generation.ts";
import type { V38Context } from "./v38-variant.ts";
import type { V38Judgment } from "./transition-v38.ts";
import { issuePlanId } from "./human-requests.ts";
import type { TrialWorkTarget } from "./human-requests.ts";
import { projectExecution } from "./intervention.ts";
import type { ExecutedIssue, ExecutionPlan, ProjectedExecution, V42Projection } from "./intervention.ts";
import type { PreparedLocalJevStrategyTrial } from "./local-trial.ts";
import { applyTrialUpdates, createTrialMemory } from "./memory.ts";
import type { IssueGap, TrialAttempt, TrialMemory, TrialOrigin, TrialUpdates } from "./memory.ts";
import { applyNamingChoices, currentNamingAgreement, namingSourceIds, publishedNamingChoices, recordHumanProposalChoices, recordNamingGrounds,
  repeatsHumanProposal } from "./naming.ts";
import type { NamingAuthority } from "./naming.ts";
import { applyRelatedNaming, settleNaming } from "./naming-v38.ts";
import { preparePlan } from "./plan.ts";
import type { ObserveV39Opportunities } from "./v39-contract.ts";
import type { DecodedPlan, PlanStateMode, PreparedPlan } from "./plan.ts";
import { pagePlanDetails, pagePlanRoute } from "./plan-paged.ts";
import { assertJevLimits, boundedJevAnswers, checkedJevAnswers, jevInputBudgetTrace, jevLimitEvent, jevRequestHash } from "./jev-limit-guard.ts";
import type { JevCallCache } from "./jev-limit-guard.ts";
import type { JevInputBudgetTrace } from "./jev-limit-guard.ts";
import { callAll, mergeAnswers, sendJev } from "./jev-batch.ts";
import { buildTriage, prepareJevRecognition } from "./prestage.ts";
import type { PrestageResult } from "./prestage.ts";
import { buildProgressFacts } from "./progress.ts";
import type { OwnObservationFact, ProgressFacts, ReferentSnapshot } from "./progress.ts";
import { extractSemanticUnits, fallbackSemanticUnits } from "./semantic-units.ts";
import type { SemanticExtractionPort, SemanticUnit, SemanticUnitOptions } from "./semantic-units.ts";
import { prepareVisualDecision, visualDecisionRepairHint } from "./visual-decision.ts";
import { v42VisualDecisionRepairHint } from "./v42-visual-decision.ts";
import type { V42HoldVariant } from "./v42-instructions.ts";
import { isStagedRecognition, V43_RECOGNITION_VERSION } from "./visual-contract.ts";
import type { V42WorkEntry, VisualDecision, VisualDecisionPort, VisualDecisionRequest, VisualFailure } from "./visual-contract.ts";

export type TrialPublicEvidence = Pick<EvidenceInput, "quotes" | "mentions" | "extractions" | "qa" | "namingGrounds">;
type PublicTopic = Extract<TrialWorkTarget, { kind: "public_topic" }>;
export type TrialTurnState = Readonly<{
  version: typeof V34_STATE_VERSION;
  approvalSha256: string;
  turn: number;
  memory: TrialMemory;
  attention: Attention | null;
  /** A figure selected by the plan can differ from the focus before the reply. */
  destinationFigure?: FigureId;
  /** v42: the figure under joint naming work per published turn (A's recognition), oldest first. */
  workHistory?: readonly V42WorkEntry[];
  referents: ReferentSnapshot;
  observationMemo: ObservationMemo;
  publicTopics: readonly PublicTopic[];
}>;
type TrialTurnBaseInput = Readonly<{
  task: string;
  publicTurns: readonly PublicTurn[];
  prior?: TrialMemory;
  previousAttention?: Attention | null;
  previousReferents?: ReferentSnapshot;
  priorState?: TrialTurnState;
  publicEvidence?: TrialPublicEvidence;
  signal?: AbortSignal;
}>;
export type TrialTurnInput = TrialTurnBaseInput & (
  | Readonly<{ extractionVersion?: never; semanticUnits?: readonly SemanticUnit[] }>
  | Readonly<{ extractionVersion: typeof EXTRACTION_CONTRACT_VERSION; semanticUnits: readonly CandidateHumanUnit[] }>
);
export type TrialRecognitionMaterial = Readonly<{
  task: string;
  publicTurns: readonly PublicTurn[];
  own: ObservationInput;
  observationMemo: ObservationMemo;
  comparison: ComparisonRecognition;
}>;
type CallOptions = Readonly<{ timeoutMs: number; signal?: AbortSignal }>;
export type TrialTurnPorts = Readonly<{
  jev(request: JevChoiceInput, stage: "prestage" | "plan" | "plan_details", options: CallOptions): Promise<unknown>;
  decideVisual?: VisualDecisionPort;
  participantV42?: true;
  /** v43, always with participantV42: A's v43 recognition, the fixed P3/P4/P5 scope and D's lines for it. */
  participantV43?: true;
  /** D-only comparison harness only (v42): a candidate hold instruction in place of the adopted default (H0). Never set in production. */
  v42HoldVariant?: V42HoldVariant;
  /** Optional research telemetry; it never supplies evidence or changes the selected answer. */
  onJevInputBudget?: (entry: JevInputBudgetTrace) => void;
  extractSemanticUnits?: SemanticExtractionPort;
  generate?(request: TerraGenerationRequest, options: CallOptions): Promise<string>;
  extractHuman?(material: TrialRecognitionMaterial, options: CallOptions): Promise<TrialPublicEvidence>;
  assessUptake?(material: TrialRecognitionMaterial, options: CallOptions): Promise<TrialPublicEvidence>;
  reobserve?(input: ReobservationInput, options: CallOptions): Promise<ReobservationResult>;
  extractPublished?(material: TrialRecognitionMaterial, published: PublicTurn, options: CallOptions): Promise<TrialPublicEvidence>;
  leaks?(text: string): boolean;
}>;
export type PreparedTurn = Readonly<{
  visualDecision?: VisualDecision;
  prestageRequest: JevChoiceInput;
  prestageAnswers: unknown;
  prestagePaging?: Omit<Awaited<ReturnType<typeof boundedJevAnswers>>, "answers">;
  /** Present only when open issues exceeded the question limit and were sorted by a separate call first. */
  triage?: Readonly<{ requests: readonly JevChoiceInput[]; answers: unknown }>;
  recognition: PrestageResult;
  planRequest: JevChoiceInput;
  plan: PreparedPlan;
  planStateMode: PlanStateMode;
  namingAuthority: NamingAuthority;
  progress: ProgressFacts;
  progressSha256: string;
  generationContext: GenerationContext & Readonly<{ agreedFixes?: boolean }>;
  observation: OwnObservationFact;
  attentionChange: ReturnType<typeof describeAttentionChange>;
  prior: TrialMemory;
  previousAttention: Attention | null;
  previousDestination?: FigureId;
  previousWorkHistory?: readonly V42WorkEntry[];
  previousReferents: ReferentSnapshot;
  approvalSha256: string;
  priorPublicTopics: readonly PublicTopic[];
}>;
type StageMemory = Pick<PreparedTurn, "visualDecision" | "recognition" | "progress" | "prior" | "previousAttention" | "previousDestination" |
  "previousWorkHistory" |
  "previousReferents" | "priorPublicTopics" | "approvalSha256">;
export type PreparedTrialCheckpoint = StageMemory & Readonly<{ observationMemo: ObservationMemo }>;
type StagedTurn = StageMemory & Pick<PreparedTurn, "plan" | "generationContext">;

type PlannedInputRecord = Readonly<{ planInputMode?: "compact_with_evidence" | "paged_full"; planPageCount?: number;
  excludedWaitingIssues?: readonly { id: string; reason: "protected_or_non_destination" }[];
  pagedEliminatedLabels?: Readonly<Record<string, readonly string[]>>; summaryFinalistComparison?: boolean;
}>;
export type PublishedTrialTurn = PlannedInputRecord & Readonly<{
  status: "published";
  runtimeVersion: typeof V34_RUNTIME_VERSION;
  prepared: PreparedTurn;
  planAnswers: unknown;
  selected: DecodedPlan;
  projection: ProjectedExecution;
  generationRequest: TerraGenerationRequest;
  generation: TrialGenerationOutput;
  published: PublicTurn;
  state: TrialTurnState;
}>;
export type TrialTurnResult = PublishedTrialTurn | (PlannedInputRecord & Readonly<{
  status: "failed";
  runtimeVersion: typeof V34_RUNTIME_VERSION;
  stage: "plan" | "generation";
  kind: "request_failed" | "invalid_response" | "unavailable";
  prepared: PreparedTurn;
  planAnswers?: unknown;
  selected?: DecodedPlan;
  projection?: ProjectedExecution;
  generationRequest?: TerraGenerationRequest;
}>);
export type DeferredTrialExtraction =
  | Readonly<{ status: "ok"; evidence: TrialPublicEvidence }>
  | Readonly<{ status: "unavailable" | "failed" }>;

const noReferents: ReferentSnapshot = { status: "unavailable" };

function verifiedInput(publicTurns: readonly PublicTurn[]): PublicTurn[] {
  const ids = new Set<number>();
  return publicTurns.map(({ turn, speaker, text }) => {
    if (!Number.isSafeInteger(turn) || turn < 1 || ids.has(turn) ||
        (speaker !== "human" && speaker !== "ai") || typeof text !== "string") throw new TypeError("invalid_v34_public_turn");
    ids.add(turn);
    return { turn, speaker, text };
  }).sort((first, second) => first.turn - second.turn);
}

function ownFact(figureId: FigureId, issue: string, turn: number, fits: readonly string[], misfits: readonly string[]): OwnConstrual {
  return {
    id: `observation_${turn}_${figureId}`, figureId, noun: null,
    description: issue, fits, misfits, status: "current", source: "reobservation",
    triggerTurn: turn, publiclyStated: null, updatedTurn: turn,
  };
}

// Research-only projections. Keep selected labels and references, never the prompt, reasoning or a second transcript.
export function v38ChoiceLabels(answers: unknown) {
  return Object.fromEntries(Object.entries(answers ?? {}).flatMap(([field, value]) =>
    value && typeof value === "object" && "choice" in value && typeof value.choice === "string" ? [[field, value.choice]] : []));
}

export function v38PrestageTrace(prepared: PreparedTurn) {
  const { recognition, triage, observation, prestageAnswers, planStateMode } = prepared;
  const { evidence } = recognition;
  return {
    status: recognition.status, planStateMode,
    ...(prepared.visualDecision && { visualDecision: prepared.visualDecision.trace }),
    ...(prepared.prestagePaging && { paging: prepared.prestagePaging }),
    ...(triage && { triage: v38ChoiceLabels(triage.answers), triagePages: triage.requests.length }),
    choices: v38ChoiceLabels(prestageAnswers),
    candidates: evidence.localIssues.map(({ id, quoteId }) => ({ id, quoteId })),
    existing: evidence.existingIssues.map(({ id, figures, evidence }) => ({ id, figures, evidence })),
    links: evidence.links,
    ...(recognition.status === "ok" && {
      newIssues: recognition.newIssues.map(issue => ({ ...issue,
        issueId: issuePlanId({ kind: "local", id: issue.id }, evidence.throughTurn) })),
      attention: recognition.attention, referents: recognition.referents, judgments: recognition.judgments,
      requests: recognition.requests, replies: recognition.replies, resolutions: recognition.resolutions,
      parentCoverage: recognition.parentCoverage, reobserve: recognition.reobserve,
    }),
    observation: observation.status === "updated" ? {
      status: observation.status, updates: observation.updates.map(({ id, triggerQuoteIds }) => ({ id, triggerQuoteIds,
        // Reference the append-only entry instead of copying its question and observation.
        index: (prepared.generationContext.observationMemo.figures.find(row => row.id === id)?.reobservations.length ?? 0) - 1 })),
    } : observation,
  };
}

export function v38DecisionTrace(selected: DecodedPlan, projection: ProjectedExecution,
  generationContext?: Pick<GenerationContext, "participantV42" | "participantV43" | "v42Input">) {
  const { plan, frame, branch, inactive } = selected;
  const { execution } = projection;
  const issue = ({ subject, action }: DecodedPlan["plan"]["issues"][number] | ExecutedIssue) => ({
    id: subject.id, figures: subject.figures, evidence: subject.evidence,
    ...(subject.gap !== undefined && { gap: subject.gap }),
    ...(subject.targetUncertain !== undefined && { targetUncertain: subject.targetUncertain }), action,
  });
  const movement = (root: ExecutionPlan["root"]) => root.kind === "advance"
    ? root.destination.kind === "partner_choice" ? "prompt_partner_choice" : "start_independent_work"
    : root.kind;
  const { arrival } = plan;
  const after = execution.arrival;
  // After a handover the root keeps the partner's request. Only an executed AI carry without an explicit
  // partner leave adds an independent move here. Its establishment awaits A's next recognition.
  const request = execution.handover?.moveRequest;
  const delegatedCarry = execution.root.kind === "human" && request && !request.leave.length && !request.figures?.length &&
    execution.issues.some(({ action }) => action.kind === "carry" && action.origin.kind === "ai");
  const moveEstablishment = generationContext?.participantV42 && (execution.root.kind === "advance" || execution.root.kind === "revisit" || delegatedCarry)
    ? "unconfirmed" as const : undefined;
  // v42: the naming operations of the plan that the held naming judgment removed from the execution (v42SettleNaming).
  // An adoption replaced by a keep is still an adoption that was not carried out.
  const heldFigures = generationContext?.participantV42 ? v42HeldNamingFigures(execution) : new Set<string>();
  const carried = (choice: ExecutionPlan["naming"][number]) => execution.naming.includes(choice);
  type Settled = Readonly<{ quoteId?: string; figureId?: string; from: "adopt_human_proposal" | "agree" | "retract"; reason: "held_same_judgment" | "paired_with_held_operation" }>;
  const namingSettled: readonly Settled[] = !heldFigures.size ? [] : plan.naming.flatMap((choice): Settled[] => {
    if (carried(choice) || choice.kind !== "adopt_human_proposal" && choice.kind !== "agree" && choice.kind !== "retract") return [];
    const figure = choice.kind === "adopt_human_proposal" ? choice.source?.figureId ?? null : choice.figureId;
    const reason = figure !== null && heldFigures.has(figure) ? "held_same_judgment" as const : "paired_with_held_operation" as const;
    return choice.kind === "adopt_human_proposal"
      ? [{ quoteId: choice.quoteId, from: choice.kind, reason }] : [{ figureId: choice.figureId, from: choice.kind, reason }];
  });
  // v43: the naming operations before and after the intervention, with their judgmentRight.
  const v43 = generationContext?.participantV43;
  return {
    plan: {
      frame, branch, inactive, root: plan.root, movement: movement(plan.root),
      ...(plan.destinationSubject && { destinationIssueId: plan.destinationSubject.id }),
      issues: plan.issues.map(issue), ...(v43 && { naming: plan.naming }),
      ...(plan.severity && { severity: plan.severity }), close: plan.close, confirmDirection: plan.confirmDirection,
      arrival: arrival?.kind === "hold" ? { kind: arrival.kind, dependency: arrival.dependency, ...issue(arrival) } : arrival,
    },
    execution: {
      root: execution.root, movement: movement(execution.root), ...(moveEstablishment && { moveEstablishment }),
      ...(namingSettled.length && { namingSettled }), ...(v43 && execution.namingRestricted && { namingRestricted: execution.namingRestricted }),
      ...(execution.destinationSubject && { destinationIssueId: execution.destinationSubject.id }),
      issues: execution.issues.map(issue), ...(v43 && { naming: execution.naming }), replies: execution.replies, close: execution.close, confirmDirection: execution.confirmDirection,
      arrival: after?.kind === "issue" ? { kind: after.kind, dependency: after.dependency, ...issue(after.issue) } : after,
    },
  };
}

type SettlementState = {
  judgments: readonly { turnIndex: number; lastEventId: string; status: string;
    jevTurn: { attemptNumber: number }; aiPublic: { aiSeq: number }; extractionFailure?: string }[];
  trialState: TrialTurnState | null;
};

/**
 * v43: the names the partner conveyed as settled that this turn's publication really agreed on, with the figure's open gaps
 * before the intervention. An adoption is matched by the quote of the original offer and an acceptance by its own quote.
 */
function settledByPartner(naming: ExecutionPlan["naming"], openGapFigures: NonNullable<ProjectedExecution["openGapFigures"]>,
  agreements: readonly Readonly<{ figureId: FigureId; name: string; proposalQuoteId: QuoteId; evidenceQuoteId: QuoteId }>[]) {
  return naming.flatMap(choice => {
    if (choice.kind !== "adopt_human_proposal" && choice.kind !== "agree" || choice.judgmentRight !== "human_settled") return [];
    const [figureId, quoteId] = choice.kind === "agree" ? [choice.figureId, choice.evidenceQuoteId] : [choice.source?.figureId, choice.quoteId];
    const made = agreements.find(row => row.figureId === figureId &&
      (choice.kind === "agree" ? row.evidenceQuoteId : row.proposalQuoteId) === quoteId);
    return made ? [{ figureId: made.figureId, name: made.name, quoteId, via: choice.kind,
      openGapIssueIds: openGapFigures.find(row => row.figureId === made.figureId)?.issueIds ?? [] }] : [];
  });
}

/** Join only queue commits to the public event. Prompting, starting work and free boundaries are rated offline. */
export function settleV38Publications<T extends { status: string; turnIndex: number | null; lastEventId: string | null;
  attemptNumber: number; publication?: unknown; naming?: unknown; openGapFigures?: unknown }>(traces: readonly T[], state: SettlementState) {
  const commits = new Map(state.judgments.filter(row => row.status === "committed").map(row => [row.jevTurn.attemptNumber, row]));
  const memory = state.trialState?.memory;
  const attempts = new Map<number, { issueId: string; attemptId: string }[]>();
  for (const issue of memory?.issues ?? []) for (const attempt of issue.attempts) {
    const rows = attempts.get(attempt.turn) ?? [];
    rows.push({ issueId: issue.id, attemptId: attempt.id });
    attempts.set(attempt.turn, rows);
  }
  function publicReference(commit: SettlementState["judgments"][number], { naming, openGapFigures }: Readonly<{ naming?: unknown; openGapFigures?: unknown }>) {
    const turn = commit.aiPublic.aiSeq;
    const agreements = memory?.naming.agreements.filter(row => row.turn === turn).map(({ proposal, mode, evidenceQuoteId }) =>
      ({ figureId: proposal.figureId, name: proposal.name, proposedBy: proposal.proposedBy,
        proposalQuoteId: proposal.quoteId, mode, evidenceQuoteId })) ?? [];
    return {
      eventId: `event-${turn}`, attemptNumber: commit.jevTurn.attemptNumber, attempts: attempts.get(turn) ?? [],
      agreements,
      ...(Array.isArray(openGapFigures) && { humanSettledNaming: settledByPartner(naming as ExecutionPlan["naming"], openGapFigures, agreements) }),
      ...(commit.extractionFailure && { extractionFailure: commit.extractionFailure }),
    };
  }
  type Settled = Omit<T, "publication"> & { publication?: ReturnType<typeof publicReference> };
  return traces.map<Settled>(({ publication: _previous, ...trace }) => {
    const commit = commits.get(trace.attemptNumber);
    if (trace.status !== "committed" || !commit || trace.turnIndex !== commit.turnIndex || trace.lastEventId !== commit.lastEventId) return trace;
    commits.delete(trace.attemptNumber);
    return { ...trace, publication: publicReference(commit, trace) };
  });
}

function recordedState(prepared: StagedTurn, execution: ExecutionPlan, published: PublicTurn, generated: TrialGenerationOutput,
  effectiveNaming: ExecutionPlan["naming"]): TrialTurnState {
  const { prior, recognition, generationContext } = prepared;
  const { evidence } = recognition;
  const turn = published.turn;
  const newIssues = new Map<string, EvidenceIssue & Readonly<{ gap?: IssueGap }>>();
  // Publishing a hold, repair or compromise brings a previously private gap into the dialogue.
  const raised = new Set<string>();
  const attempts: NonNullable<TrialUpdates["attempts"]>[number][] = [];
  const resolutions: NonNullable<TrialUpdates["resolutions"]>[number][] = [];
  const evidenceUpdates = new Map<string, Set<QuoteId>>();
  const root = execution.root;
  const destination = root.kind === "stay" ? null : root.destination;
  // A's work recognition (#31653). A failed A recognizes no work; the carried-over attention is not recorded again.
  const worked = recognition.status === "ok" ? prepared.visualDecision?.trace.work?.figureId ?? null : null;
  const destinationId = destination?.kind === "issue" ? destination.issueId :
    destination?.kind === "public_topic" ? destination.topicId : null;
  // The trial-memory work address also resolves through the public-topic table when no issue was opened.
  const memoryDestination = destination?.kind === "public_topic" ? { kind: "issue", issueId: destination.topicId } as const : destination;

  function addEvidence(issueId: string, quoteIds: readonly QuoteId[]): void {
    const ids = evidenceUpdates.get(issueId) ?? new Set<QuoteId>();
    for (const id of quoteIds) ids.add(id);
    evidenceUpdates.set(issueId, ids);
  }

  function addAttempt(issueId: string, action: Omit<Extract<TrialAttempt, { kind: "hold" }>, "id" | "turn" | "evidence"> |
    Omit<Extract<TrialAttempt, { kind: "carry" }>, "id" | "turn" | "evidence"> |
    Readonly<{ kind: "practical"; origin: TrialOrigin }> |
    Readonly<{ kind: "in_progress"; origin?: TrialOrigin }> |
    Readonly<{ kind: "repair_now" | "consult" | "revisit" | "observation" | "gather"; executedAs?: TrialAttempt["executedAs"] }>,
  quoteIds: readonly QuoteId[]): void {
    if (generationContext.v38?.participantV39 && (action.kind === "hold" || action.kind === "carry") && action.origin.kind === "human") {
      addEvidence(issueId, quoteIds);
      return;
    }
    attempts.push({ issueId, attempt: { id: `attempt_${turn}_${attempts.length + 1}`, turn, evidence: quoteIds, ...action } });
  }

  for (const link of evidence.links) {
    if (link.issue.kind === "existing" && (link.relation === "continues" || link.relation === "raises_issue" || link.relation === "possible_resolution")) {
      addEvidence(link.issue.id, [link.quoteId]);
    }
  }
  function record({ subject, action }: ExecutedIssue): void {
    if (action.kind === "no_issue" || action.kind === "unrelated_this_turn") return;
    const { id, figures, point, evidence: sources } = subject;
    if (subject.ref.kind === "local") newIssues.set(id, { id, figures, point, evidence: sources,
      ...(subject.gap && { gap: generationContext.v38 && subject.targetUncertain ? { ...subject.gap, targetUncertain: true } : subject.gap }) });
    if ((action.kind === "hold" && action.origin.kind === "ai") || action.kind === "repair_now" || action.kind === "repair_before_revisit" || action.kind === "practical") raised.add(id);
    if (action.kind === "resolve") {
      resolutions.push({ issueId: id, resolution: { turn, evidence: action.evidence } });
      addEvidence(id, action.evidence);
    } else if (action.kind === "carry" && memoryDestination) {
      const citations = [...sources, ...(action.correctBefore ? [action.correctBefore] : []),
        ...(destination?.kind === "public_topic" ? [destination.quoteId] : [])];
      if (action.requestedHold?.kind === "human") {
        addAttempt(id, { kind: "hold", origin: action.requestedHold }, [...sources, ...action.requestedHold.evidence]);
      }
      addAttempt(id, { kind: "carry", destination: memoryDestination, origin: action.origin },
        action.origin.kind === "human" ? [...citations, ...action.origin.evidence] : citations);
    } else if (action.kind === "hold") {
      addAttempt(id, { kind: "hold", origin: action.origin },
        action.origin.kind === "human" ? [...sources, ...action.origin.evidence] : sources);
    } else if (action.kind === "repair_now" || action.kind === "repair_before_revisit" || action.kind === "confirm_request") {
      const extra = action.kind === "confirm_request" ? action.quoteId : "correctBefore" in action ? action.correctBefore : undefined;
      addAttempt(id, { kind: "repair_now", ...(generationContext.v38 && action.kind !== "repair_now" && { executedAs: action.kind }) },
        extra ? [...sources, extra] : sources);
    } else if (action.kind === "practical") {
      addAttempt(id, { kind: action.kind, origin: action.origin }, action.origin.kind === "human" ? [...sources, ...action.origin.evidence] : sources);
    } else if (action.kind === "consult" || action.kind === "in_progress") {
      addAttempt(id, { kind: action.kind }, sources);
    } else if (action.kind === "gather") {
      // v42: recorded as information gathering, never as a repair or a public raising of a gap.
      addAttempt(id, { kind: "gather" }, sources);
    }
  }
  for (const issue of execution.issues) record(issue);
  if (destinationId && recognition.status === "ok") {
    const local = recognition.newIssues.find(candidate => issuePlanId({ kind: "local", id: candidate.id }, evidence.throughTurn) === destinationId);
    if (local && !newIssues.has(destinationId)) {
      newIssues.set(destinationId, {
        id: destinationId, point: local.point ?? evidence.quotes[local.quoteId]!.text, figures: local.figures ?? [], evidence: local.evidence,
        gap: { origin: local.gap, quoteId: local.quoteId, aspect: local.aspect,
          ...(generationContext.v38 && local.gapLabel && { gapLabel: local.gapLabel }),
          ...(generationContext.v38 && local.figures === null && { targetUncertain: true }) },
      });
    }
  }
  if (destinationId && (prior.issues.some(issue => issue.id === destinationId) || newIssues.has(destinationId))) {
    const sources = root.kind === "human" ? root.origin.evidence : [];
    addAttempt(destinationId, { kind: root.kind === "revisit" ? "revisit" : "in_progress",
      ...(generationContext.v38 && root.kind === "human" && { origin: root.origin }) }, sources);
  }
  if (execution.arrival?.kind === "issue") record(execution.arrival.issue);

  let naming = recordNamingGrounds(prior.naming, evidence, evidence.namingGrounds);
  naming = applyNamingChoices(naming, effectiveNaming, turn);
  const { agreedFixes } = generationContext;
  if (agreedFixes) {
    naming = recordHumanProposalChoices({ prior: prior.naming, ledger: naming, choices: effectiveNaming, evidence, publishedTurn: turn,
      figures: generationContext.own.ownAnchors.map(({ id }) => id), adoption: generated.recordedAdoption, v38: !!generationContext.v38 });
  }
  const related = generationContext.v38 ? applyRelatedNaming(naming, effectiveNaming, turn, prior, resolutions) : null;
  if (related) naming = related.ledger;
  // Check a provisional proposal before adding it to the ledger. Publication also checks
  // whether the ledger actually accepted it (e.g. a repeat of the human's name).
  const report = generationContext.v38 && generated.recordedProposal
    ? settleNaming(generated, naming, effectiveNaming, turn).recordedProposal : generated.recordedProposal;
  if (report && (!agreedFixes || !currentNamingAgreement(naming, report.figure) &&
      !repeatsHumanProposal(naming, evidence, report.name, generationContext.v38 ? report.figure : undefined))) {
    const { figure, name } = report;
    const quoted = agreedFixes ? published.text.indexOf(`「${name}」`) : -1;
    const start = quoted >= 0 ? quoted + 1 : published.text.indexOf(name);
    const source = `q_${turn}_${start}_${start + name.length}` as const;
    const latest = buildEvidenceTable({ publicTurns: [published], namingGrounds: [{ figureId: figure, name, source }] });
    naming = recordNamingGrounds(naming, latest, latest.namingGrounds);
  }
  // v42: save A's recognition as made at this turn, also when B or C failed. Issues A did not recognize keep their record.
  const visual = prepared.visualDecision;
  const recognitions: NonNullable<TrialUpdates["recognitions"]>[number][] = [];
  if (visual && isStagedRecognition(visual.trace.version) && visual.trace.status === "ok") {
    const known = new Set([...prior.issues.map(issue => issue.id), ...newIssues.keys()]);
    for (const { subject, action } of visual.selected.plan.issues) {
      const seen = visual.trace.gaps.find(row => row.issueId === subject.id);
      if (!seen?.gap || !known.has(subject.id)) continue;
      recognitions.push({ issueId: subject.id, turn: evidence.throughTurn, gap: seen.gap,
        status: action.kind === "resolve" ? "resolved" : "open", figures: subject.figures, quoteId: seen.quoteId,
        evidence: subject.evidence, ownView: seen.ownView, partnerView: seen.partnerView, discrepancy: seen.discrepancy });
    }
  }
  const coverage = related ? [...execution.parentCoverage, ...related.coverage] : execution.parentCoverage;
  const parentCoverage = generationContext.v38?.participantV39 ? coverage.filter(({ coverage }) =>
    coverage.parents.every(parent => {
      const agreement = currentNamingAgreement(naming, parent.figureId);
      return agreement?.turn === parent.agreementTurn && agreement.proposal.name === parent.name;
    })) : coverage;
  return {
    version: V34_STATE_VERSION,
    approvalSha256: prepared.approvalSha256,
    turn,
    attention: recognition.status === "ok" ? recognition.attention : prepared.previousAttention,
    ...(generationContext.v38 && destination?.kind === "figure" && { destinationFigure: destination.figureId }),
    ...(generationContext.participantV42 && { workHistory: [...prepared.previousWorkHistory ?? [], ...worked === null ? [] : [{ turn, figureId: worked }]] }),
    referents: recognition.status === "ok" ? recognition.referents : prepared.previousReferents,
    observationMemo: generationContext.observationMemo,
    publicTopics: destination?.kind === "public_topic" ? [...prepared.priorPublicTopics, destination] : prepared.priorPublicTopics,
    memory: applyTrialUpdates(prior, {
      newIssues: [...newIssues.values()].map(issue => issue.gap?.origin === "suspected" && raised.has(issue.id)
        ? { ...issue, gap: { ...issue.gap, publiclyDisclosedTurn: turn } } : issue),
      disclosures: [...raised].filter(id => !newIssues.has(id)).map(issueId => ({ issueId, turn })),
      attempts, resolutions, parentCoverage,
      ...(prepared.visualDecision?.trace.evaluation?.status === "ok" && {
        evaluations: prepared.visualDecision.trace.evaluation.evaluations.map(row => ({ ...row, turn: evidence.throughTurn })),
      }),
      ...(recognitions.length && { recognitions }),
      ...(prepared.visualDecision && { targetCorrections: prepared.visualDecision.targetCorrections.map(c => ({ ...c, turn })) }),
      evidence: [...evidenceUpdates].map(([issueId, ids]) => ({ issueId, quoteIds: [...ids] })), qa: evidence.qa, naming,
      ...(generationContext.v38 && recognition.status === "ok" && { adjustments: recognition.judgments.filter((row): row is V38Judgment => !!row.transition) }),
    }),
  };
}

/** The one repair request a rejected visual stage response gets (also used by the B-only diagnostic runner). */
export function visualStageRepair(request: VisualDecisionRequest, error: unknown): VisualDecisionRequest {
  const repair = !request.stage || request.stage === "recognition"
    ? "直前の出力はJSON形式・参照ID・命名操作のいずれかの検証を通りませんでした。指定された形と与えられた引用ID・図形ID、命名操作の規則に沿ってJSONを作り直してください。"
    : request.stage === "evaluation"
      ? "指定のJSON形式に従い、evaluations の各論点IDを evaluate と過不足なく一致させ、6項目すべてを指定の選択肢で作り直してください。"
      : "指定のJSON形式に従い、handling の論点IDを decide と過不足なく一致させ、移動先の指定を確認して作り直してください。";
  const hint = request.stage ? v42VisualDecisionRepairHint(error) : visualDecisionRepairHint(error);
  return { ...request, messages: [...request.messages, { role: "system", content: hint ? repair + "\n" + hint : repair }] };
}

export function createTrialTurns(
  trial: Omit<PreparedLocalJevStrategyTrial, "approval"> & {
    approval: Pick<PreparedLocalJevStrategyTrial["approval"], "sha256" | "timeouts" | "progressMode" | "planStateMode" | "namingAuthority">;
  }, ports: TrialTurnPorts,
  {
    namingAuthority = trial.approval.namingAuthority ?? "jev_permit", planStateMode = trial.approval.planStateMode ?? "legacy", strictPrestage = false,
    disableAutoMerge = false, agreedFixes, v38, historyLimits, semanticOptions, comparisonFromMemo, jevCallCache,
    v42Manipulation = { manipulation: "p3_p4" },
  }: Readonly<{
    namingAuthority?: NamingAuthority; planStateMode?: PlanStateMode; strictPrestage?: boolean; disableAutoMerge?: boolean;
    agreedFixes?: boolean;
    /** Next-version (v38) behaviour; it builds on v37's agreed fixes. */
    v38?: V38Context;
    historyLimits?: TerraHistoryLimits; semanticOptions?: Omit<SemanticUnitOptions, "signal">;
    comparisonFromMemo?: (memo: ObservationMemo) => PreparedLocalJevStrategyTrial["comparisonIndex"];
    jevCallCache?: JevCallCache;
    /** v42 only: which AI strategies the condition manipulates (P3/P4). v43's scope is fixed, not an option. */
    v42Manipulation?: V42Projection;
  }> = {},
) {
  const { own, approval } = trial;
  if (v38 && !agreedFixes) throw new TypeError("invalid_v38_options");
  if (ports.participantV43 && !ports.participantV42) throw new TypeError("invalid_v43_options");
  const comparisonFor = (memo: ObservationMemo) => comparisonFromMemo?.(memo) ?? trial.comparisonIndex;
  const figures = own.ownAnchors.map(({ id }) => id);

  const callJev = (stage: "prestage" | "plan" | "plan_details", options: CallOptions) => async (request: JevChoiceInput) => {
    const budget = jevInputBudgetTrace(request, stage);
    if (budget) {
      try { ports.onJevInputBudget?.(budget); } catch { /* Research logging cannot stop the turn. */ }
    }
    if (!jevCallCache) return ports.jev(request, stage, options);
    options.signal?.throwIfAborted();
    assertJevLimits(request);
    const hash = jevRequestHash(request);
    const saved = jevCallCache.get(hash);
    if (saved !== undefined) return structuredClone(checkedJevAnswers(request, saved));
    const answers = checkedJevAnswers(request, await ports.jev(structuredClone(request), stage, options));
    await jevCallCache.set(hash, structuredClone(answers));
    options.signal?.throwIfAborted();
    return answers;
  };

  async function prepareSemanticUnits(turns: readonly PublicTurn[], signal?: AbortSignal): Promise<SemanticUnit[]> {
    const first = turns.map(turn => turn.speaker).lastIndexOf("ai") + 1;
    const human = turns.slice(first).filter((turn): turn is PublicTurn & { speaker: "human" } => turn.speaker === "human");
    const extract = ports.extractSemanticUnits;
    return (await Promise.all(human.map(async turn => {
      if (!extract) return fallbackSemanticUnits(turn, semanticOptions);
      const result = await extractSemanticUnits(turn, turns, extract, { ...semanticOptions, signal }, v38);
      return result.guard ? [...result.units, result.guard] : result.units;
    }))).flat();
  }

  /** The condition and its scope reach only the projection; A, B, C and their candidate sets never see them. */
  function v42Projection({ visualDecision }: Pick<StagedTurn, "visualDecision">): V42Projection | undefined {
    if (!visualDecision || !isStagedRecognition(visualDecision.trace.version)) return undefined;
    return visualDecision.trace.version === V43_RECOGNITION_VERSION
      ? { manipulation: "p3_p4_p5", openGaps: visualDecision.openGaps } : v42Manipulation;
  }

  function checkpointTurn(prepared: StagedTurn): PreparedTrialCheckpoint {
    const { recognition, progress, prior, previousAttention, previousReferents, priorPublicTopics, approvalSha256 } = prepared;
    return { recognition, progress, prior, previousAttention, previousReferents, priorPublicTopics, approvalSha256,
      ...(prepared.visualDecision && { visualDecision: prepared.visualDecision }),
      ...(prepared.previousDestination && { previousDestination: prepared.previousDestination }),
      ...(prepared.previousWorkHistory && { previousWorkHistory: prepared.previousWorkHistory }),
      observationMemo: prepared.generationContext.observationMemo };
  }

  function restoreTurn(saved: PreparedTrialCheckpoint, task: string, publicTurns: readonly PublicTurn[]): StagedTurn {
    if (saved.approvalSha256 !== approval.sha256 || saved.recognition.evidence.throughTurn !== (publicTurns.at(-1)?.turn ?? 0)) {
      throw new TypeError("invalid_v36_turn_checkpoint");
    }
    const { recognition, progress, prior, priorPublicTopics, observationMemo } = saved;
    const referents = recognition.status === "ok" ? Object.values(recognition.referents.values).flatMap(values => values ?? []) : [];
    const comparisonIndex = comparisonFor(observationMemo);
    const comparison = projectComparisonForPlan(comparisonIndex, { referents, destinationFigures: figures });
    const emptyRequest = { state: "{}", questions: {} } as const;
    const visual = saved.visualDecision;
    const visualPlan = visual ? { request: emptyRequest, routeRequest: emptyRequest, ordinary: visual.selected,
      waitingIssueCount: visual.selected.plan.waitingIssueCount, revisitOpportunity: visual.selected.plan.revisitOpportunity,
      decode: () => visual.selected, prepareDetails: () => ({ request: emptyRequest, decode: () => visual.selected }) } : null;
    const plan = visualPlan ?? preparePlan({ task, figures, recognition, memory: prior, comparison, progress, priorPublicTopics, publicTurns, namingAuthority, planStateMode,
      ...(v38 && { previousFocus: saved.previousDestination ?? saved.previousAttention?.center }),
      ...(agreedFixes && { agreedFixes }), ...(v38 && { v38 }) });
    return { ...saved, plan,
      generationContext: { task, publicTurns, own, observationMemo, comparisonIndex, recognition, naming: prior.naming, namingAuthority,
        ...(agreedFixes && { agreedFixes }), ...(v38 && { v38 }),
        ...(visual && { participantV40: true, visualSummary: visual.summary }),
        ...(visual && isStagedRecognition(visual.trace.version) && { participantV42: true, v42Input: buildV42GenerationInput(visual.trace, prior),
          ...(visual.trace.version === V43_RECOGNITION_VERSION && { participantV43: true }),
          ...(ports.v42HoldVariant && { v42HoldVariant: ports.v42HoldVariant }) }),
        ...(historyLimits && { historyLimits }) } };
  }

  async function prepareTurn(input: TrialTurnInput): Promise<PreparedTurn> {
    const publicTurns = verifiedInput(input.publicTurns);
    const { task, signal } = input;
    let prior = input.priorState?.memory ?? input.prior ?? createTrialMemory();
    const throughTurn = publicTurns.at(-1)?.turn ?? 0;
    if (prior.version !== V34_MEMORY_VERSION || prior.issues.some(issue =>
      issue.attempts.some(attempt => attempt.turn > throughTurn) || issue.proposedMoves?.some(move => move.turn > throughTurn) || (issue.resolution?.turn ?? 0) > throughTurn ||
      ports.participantV42 && (issue.evaluations?.some(row => row.turn > throughTurn) || (issue.latestRecognition?.turn ?? 0) > throughTurn)) ||
      [...prior.naming.proposals, ...prior.naming.agreements, ...prior.naming.withdrawals].some(entry => entry.turn > throughTurn)) {
      throw new TypeError("invalid_v34_trial_prior");
    }
    const previousAttention = input.priorState ? input.priorState.attention : input.previousAttention ?? null;
    const previousReferents = input.priorState?.referents ?? input.previousReferents ?? noReferents;
    const priorPublicTopics = input.priorState?.publicTopics ?? [];
    let observationMemo = trial.observationMemo;
    if (input.priorState) {
      const base = (memo: ObservationMemo) => ({ ...memo, figures: memo.figures.map(({ reobservations: _, ...figure }) => figure) });
      observationMemo = validateObservationMemo(input.priorState.observationMemo, own);
      if (input.priorState.version !== V34_STATE_VERSION || input.priorState.approvalSha256 !== approval.sha256 ||
          input.priorState.turn > throughTurn || !isDeepStrictEqual(base(observationMemo), base(trial.observationMemo))) {
        throw new TypeError("invalid_v34_trial_state");
      }
    }
    if (ports.decideVisual) {
      const common = { task, publicTurns, own, observationMemo, prior, previousAttention,
        previousDestination: input.priorState?.destinationFigure };
      const decide = ports.decideVisual;
      // Repair only a rejected response, once per stage. Never retry a failed transport here.
      async function runStage<T>(request: VisualDecisionRequest, decode: (raw: string) => T):
        Promise<{ value: T } | { failure: VisualFailure }> {
        // v42 never shortens its material. A request that cannot carry it fails here with the recorded reason.
        if (request.inputFailure) return { failure: request.inputFailure.reason };
        let sent = request;
        for (let attempt = 0; attempt < 2; attempt++) {
          signal?.throwIfAborted();
          let raw: string;
          try {
            raw = await decide(sent, { timeoutMs: approval.timeouts.localMs, signal });
          } catch {
            signal?.throwIfAborted();
            // v40 remembers the rejected first response even if the transport fails on repair.
            return { failure: !request.stage && attempt ? "invalid_response" : "request_failed" };
          }
          try {
            return { value: decode(raw) };
          } catch (error) {
            signal?.throwIfAborted();
            if (attempt) break;
            sent = visualStageRepair(request, error);
          }
        }
        return { failure: "invalid_response" };
      }
      async function decideTurn(): Promise<VisualDecision> {
        if (!ports.participantV42) {
          const combined = prepareVisualDecision(common);
          const result = await runStage(combined.request, combined.decode);
          if ("value" in result) return result.value;
          return combined.unavailable(result.failure === "invalid_response" ? "invalid_response" : "request_failed");
        }
        const recognitionStage = prepareVisualDecision({ ...common, participantV42: true,
          ...(ports.participantV43 && { participantV43: true }),
          ...(input.priorState?.workHistory && { workHistory: input.priorState.workHistory }) });
        const first = await runStage(recognitionStage.request, recognitionStage.decode);
        if ("failure" in first) return recognitionStage.unavailable(first.failure);
        let selection = first.value;
        const evaluation = selection.evaluation;
        if (evaluation) {
          const assessed = await runStage(evaluation.request, evaluation.decode);
          if ("failure" in assessed) return evaluation.unavailable(assessed.failure);
          selection = assessed.value;
        }
        if (!selection.request) return selection.decision;
        const selected = await runStage(selection.request, selection.decode);
        return "failure" in selected ? selection.unavailable(selected.failure) : selected.value;
      }
      const visualDecision = await decideTurn();
      const recognition = visualDecision.recognition;
      const observation: OwnObservationFact = { status: recognition.status === "ok" ? "not_applicable" : "unavailable" };
      const progress = buildProgressFacts({ evidence: recognition.evidence, memory: prior, previousQa: prior.qa, figures,
        referents: { before: previousReferents, after: recognition.status === "ok" ? recognition.referents : noReferents },
        ownObservation: observation });
      const staged = restoreTurn({ recognition, progress, prior, previousAttention, previousReferents, priorPublicTopics,
        visualDecision, approvalSha256: approval.sha256, observationMemo,
        ...(input.priorState?.destinationFigure && { previousDestination: input.priorState.destinationFigure }),
        ...(input.priorState?.workHistory && { previousWorkHistory: input.priorState.workHistory }) }, task, publicTurns);
      return { ...staged, visualDecision, prestageRequest: { state: "{}", questions: {} }, prestageAnswers: {},
        planRequest: staged.plan.request, observation, progressSha256: researchHash(progress), namingAuthority, planStateMode,
        attentionChange: recognition.status === "ok" ? describeAttentionChange(previousAttention, recognition.attention) : null };
    }
    const recognitionComparison = projectComparisonForRecognition(comparisonFor(observationMemo));
    const localMaterial: TrialRecognitionMaterial = { publicTurns, task, own, observationMemo, comparison: recognitionComparison };
    const unitInput = input.extractionVersion === EXTRACTION_CONTRACT_VERSION
      ? { extractionVersion: EXTRACTION_CONTRACT_VERSION, semanticUnits: input.semanticUnits } as const
      : { semanticUnits: input.semanticUnits ?? (ports.extractSemanticUnits
        ? await prepareSemanticUnits(publicTurns, signal) : undefined) };
    const [extracted, uptake] = await Promise.allSettled([
      Promise.resolve().then(() => ports.extractHuman?.(localMaterial, { timeoutMs: approval.timeouts.localMs, signal })),
      Promise.resolve().then(() => ports.assessUptake?.(localMaterial, { timeoutMs: approval.timeouts.localMs, signal })),
    ]);
    const additional = [input.publicEvidence, extracted.status === "fulfilled" ? extracted.value : undefined,
      uptake.status === "fulfilled" ? uptake.value : undefined];
    const qa = new Map<string, VerifiedQa>(prior.qa.map(row => [row.id, row]));
    const recordedAnswers = new Set(prior.qa.filter(row => row.answer !== null || row.previousAnswers?.length).map(row => row.id));
    for (const result of additional) {
      for (const row of result?.qa ?? []) {
        // A question rediscovered by extraction can add evidence. Its stored answer stays authoritative.
        if (!recordedAnswers.has(row.id)) qa.set(row.id, row);
      }
    }
    const evidence = buildEvidenceTable({
      publicTurns, ...unitInput,
      existingIssues: prior.issues.filter(issue => issue.resolution === null).map(({ id, point, figures, evidence, unlocatedEvidence }) =>
        ({ id, point, figures, evidence, unlocatedEvidence })),
      quotes: [...namingSourceIds(prior.naming), ...priorPublicTopics.map(topic => topic.quoteId), ...additional.flatMap(input => input?.quotes ?? [])],
      mentions: additional.flatMap(input => input?.mentions ?? []),
      extractions: additional.flatMap(input => input?.extractions ?? []),
      namingGrounds: additional.flatMap(input => input?.namingGrounds ?? []),
      qa: [...qa.values()],
    });

    const recognitionInput = {
      task, figures, evidence, comparison: recognitionComparison, previousAttention, progressMode: approval.progressMode, publicTurns, namingAuthority, disableAutoMerge, planStateMode,
      ...(agreedFixes && { agreedFixes }), ...(v38 && { v38 }),
      memory: prior,
      progress: buildProgressFacts({ evidence, memory: prior, previousQa: prior.qa, figures }),
      reobserveFigures: ports.reobserve && evidence.currentHuman.length ? figures : [],
    };
    let front = prepareJevRecognition(recognitionInput);
    const prestageOptions = { timeoutMs: approval.timeouts.decisionMs, signal };
    let triage: PreparedTurn["triage"];
    let prestagePaging: PreparedTurn["prestagePaging"];
    let prestageAnswers: unknown = null;
    let recognition: PrestageResult;
    try {
      // Too many open issues for one call: sort them all first (in as many calls as needed), then ask in full about the
      // ones that are not unrelated. Any failed or missing part makes the whole first stage unavailable.
      const sorting = buildTriage(recognitionInput);
      if (sorting) {
        const call = callJev("prestage", prestageOptions);
        const answers = await callAll(sorting.requests, request => call(structuredClone(request)));
        const merged = mergeAnswers(sorting.requests, answers);
        front = prepareJevRecognition(recognitionInput, { background: sorting.decode(merged) });
        triage = { requests: sorting.requests, answers: merged };
      }
      const call = callJev("prestage", prestageOptions);
      if (planStateMode === "compact_with_evidence" && jevLimitEvent(front.request)) {
        const { answers, ...paging } = await boundedJevAnswers(front.request, call, front.scope);
        prestageAnswers = answers;
        if (v38) prestagePaging = paging;
      } else prestageAnswers = await sendJev(front.request, call);
      recognition = front.decode(prestageAnswers);
    } catch (error) {
      if (strictPrestage) throw error;
      recognition = { status: "unavailable", evidence };
    }

    let observation: OwnObservationFact = { status: recognition.status === "ok" ? "not_applicable" : "unavailable" };
    if (recognition.status === "ok" && recognition.reobserve && ports.reobserve) {
      const selection = recognition.reobserve;
      const legacy = typeof selection === "string";
      const figureId = legacy ? selection : selection.figureId;
      const quoteIds = legacy ? recognition.evidence.currentHuman : [selection.quoteId];
      const question = legacy ? quoteIds.flatMap(id => recognition.evidence.quotes[id]?.text ?? []).join(" ").slice(0, 240)
        : recognition.evidence.quotes[selection.quoteId]!.text;
      const previous = observationMemo.figures.find(figure => figure.id === figureId)?.reobservations.at(-1);
      try {
        const refreshed = await ports.reobserve({
          ...own, memo: observationMemo, figureIds: [figureId], issue: { aspect: "question", question, partnerConstrual: null },
        }, { timeoutMs: approval.timeouts.observationMs, signal });
        if (refreshed.figures.length !== 1 || refreshed.figures[0].figureId !== figureId) throw new TypeError("invalid_v34_reobservation_result");
        observationMemo = mergeReobservation(observationMemo, refreshed);
        const entry = refreshed.figures[0];
        observation = {
          status: "updated",
          updates: [{
            id: figureId,
            before: previous ? ownFact(figureId, previous.issue.question, evidence.throughTurn, previous.supports, previous.contradicts) : null,
            after: ownFact(figureId, question, evidence.throughTurn, entry.supports, entry.contradicts),
            triggerQuoteIds: quoteIds,
          }],
        };
      } catch {
        observation = { status: "unavailable" };
      }
    }
    if (v38 && recognition.status === "ok") {
      const located = new Map(recognition.evidence.existingIssues.map(issue => [issue.id, issue.figures]));
      // Stage the refinement for this plan and publish it with its evidence, never mutate priorState.
      prior = { ...prior, issues: prior.issues.map(issue => {
        const targets = located.get(issue.id);
        if (!issue.gap?.targetUncertain || issue.figures.length || targets?.length !== 1) return issue;
        const { targetUncertain, ...gap } = issue.gap;
        return { ...issue, figures: targets, gap };
      }) };
    }
    const afterReferents = recognition.status === "ok" ? recognition.referents : noReferents;
    const progress = buildProgressFacts({
      evidence: recognition.evidence, memory: prior, previousQa: prior.qa, figures,
      referents: { before: previousReferents, after: afterReferents },
      ownObservation: observation,
    });
    const staged = restoreTurn({
      recognition, progress, prior, previousAttention, previousReferents, priorPublicTopics,
      ...(v38 && input.priorState?.destinationFigure && { previousDestination: input.priorState.destinationFigure }),
      approvalSha256: approval.sha256, observationMemo,
    }, task, publicTurns);
    return {
      ...staged, prestageRequest: front.request, prestageAnswers, ...(triage && { triage }), planRequest: staged.plan.request, observation,
      ...(prestagePaging && { prestagePaging }),
      progressSha256: researchHash(progress), namingAuthority, planStateMode,
      attentionChange: recognition.status === "ok" ? describeAttentionChange(previousAttention, recognition.attention) : null,
    };
  }

  const shouldPage = (request: JevChoiceInput) => Boolean(jevLimitEvent(request));
  async function sendPlanRoute(plan: PreparedPlan, options: CallOptions) {
    const call = callJev("plan", options);
    if (plan.routePaging) {
      if (shouldPage(plan.routeRequest)) {
        return pagePlanRoute(plan.routePaging.fullRequest, plan.routePaging.issueChoices, call, plan.routePaging.waitingEvidence);
      }
      assertJevLimits(plan.routeRequest);
    }
    return { answers: await sendJev(plan.routeRequest, call), pageCount: 0 };
  }

  async function sendPlanDetails(details: ReturnType<PreparedPlan["prepareDetails"]>, options: CallOptions) {
    const call = callJev("plan_details", options);
    if (details.fullRequest && details.issueChoices && details.waitingEvidence) {
      if (shouldPage(details.request)) return pagePlanDetails(details.fullRequest, details.issueChoices, call, details.waitingEvidence);
      assertJevLimits(details.request);
    }
    return { answers: await sendJev(details.request, call), pageCount: 0 };
  }

  async function planRoute(prepared: StagedTurn, signal?: AbortSignal) {
    if (prepared.plan.ordinary) return { answers: {}, pageCount: 0 };
    const result = await sendPlanRoute(prepared.plan, { timeoutMs: approval.timeouts.decisionMs, signal });
    prepared.plan.prepareDetails(result.answers); // Attribute an invalid route to this stage.
    return result;
  }

  function decodeStagedPlan(prepared: StagedTurn, route: unknown, details: unknown, observe?: ObserveV39Opportunities): DecodedPlan {
    if (prepared.visualDecision) {
      const selected = prepared.visualDecision.selected;
      if (observe) {
        try { observe({ routeCarryOffered: selected.plan.issues.some(i => i.action.kind === "carry"),
          destinationCount: selected.plan.root.kind === "stay" ? 0 : 1, noDestinationOffered: false,
          rows: selected.plan.issues.map(({ subject, action }) => ({ issueId: subject.id, dependency: "issue", row: "source",
            origin: "origin" in action ? action.origin.kind : "ai", holdOffered: action.kind === "hold",
            carryOffered: action.kind === "carry", aiHoldUsed: null })) }); } catch { /* Research callback only. */ }
      }
      return selected;
    }
    if (!prepared.plan.ordinary) return prepared.plan.prepareDetails(route).decode(details, observe);
    if (observe) {
      try { observe({ routeCarryOffered: false, destinationCount: 0, noDestinationOffered: false, rows: [] }); }
      catch { /* Observation must not affect publication. */ }
    }
    return prepared.plan.ordinary;
  }

  async function planDetails(prepared: StagedTurn, route: unknown, signal?: AbortSignal) {
    if (prepared.plan.ordinary) return { answers: {}, pageCount: 0 };
    const details = prepared.plan.prepareDetails(route);
    const result = Object.keys(details.request.questions).length
      ? await sendPlanDetails(details, { timeoutMs: approval.timeouts.decisionMs, signal }) : { answers: {}, pageCount: 0 };
    details.decode(result.answers);
    return result;
  }

  async function generateForRequest(request: TerraGenerationRequest, signal?: AbortSignal): Promise<TrialGenerationOutput> {
    if (!ports.generate) throw new TypeError("v34_generation_unavailable");
    const raw = await ports.generate(request, { timeoutMs: approval.timeouts.generationMs, signal });
    if (typeof raw !== "string") throw new TypeError("invalid_v34_generation_response");
    return readTrialGeneration(raw, request.permittedNameFigures, request.requiredNameFigures, agreedFixes, !!v38, !!v38?.participantV39, !!ports.decideVisual, !!ports.participantV42);
  }

  async function generateForPlan(request: TerraGenerationRequest, execution: ExecutionPlan, signal?: AbortSignal) {
    let generation = await generateForRequest(request, signal);
    if (ports.decideVisual && !ports.participantV42 && validateV40NamingPublication(execution.naming, generation).length) {
      generation = await generateForRequest({ ...request, messages: [...request.messages, { role: "system",
        content: "命名の公開と記録を一致させてください。採用すると決めた名前には公開の返答と指定の私用申告が必要です。採用・合意・撤回を見送るなら指定の見送り申告を付けます。修正して応答全体を返してください。" }] }, signal);
      if (validateV40NamingPublication(execution.naming, generation).length) throw new TypeError("v40_naming_publication_mismatch");
    }
    return generation;
  }

  function recordPublication(prepared: StagedTurn, execution: ExecutionPlan, generation: TrialGenerationOutput) {
    const published = { turn: prepared.recognition.evidence.throughTurn + 1, speaker: "ai", text: generation.text } as const;
    const v42 = prepared.generationContext.participantV42;
    const chosen = prepared.visualDecision && !v42 ? acceptedV40NamingChoices(execution.naming, generation) : execution.naming;
    let effectiveNaming = v42 ? v42AcceptedNamingChoices(chosen, generation)
      : v38?.participantV39 ? publishedNamingChoices(chosen, generation.recordedNaming) : chosen;
    let state = recordedState(prepared, execution, published, generation, effectiveNaming);
    // Even a matching declaration can fail ledger checks (e.g. an offer predating the current name).
    // Discard the linked withdrawal too, before publishing any state. No second model request.
    const reportAdoption = generation.recordedAdoption;
    if (v42 && reportAdoption && effectiveNaming.some(c => c.kind === 'adopt_human_proposal') &&
        !state.memory.naming.agreements.some(a => a.turn === published.turn && a.proposal.quoteId === reportAdoption.quoteId)) {
      effectiveNaming = v42AcceptedNamingChoices(execution.naming, { ...generation, recordedAdoption: null });
      state = recordedState(prepared, execution, published, generation, effectiveNaming);
    }
    const report = generation.recordedProposal;
    const recorded = !agreedFixes || !report || state.memory.naming.proposals.some(proposal =>
      proposal.turn === published.turn && proposal.figureId === report.figure && proposal.name === report.name);
    // The ledger's refusal is a reason only v42 records; for earlier versions the result keeps its old shape.
    const result = { ...generation, ...(!recorded && { recordedProposal: null,
        ...(prepared.generationContext.participantV42 && { proposalRejection: [...(generation.proposalRejection ?? []), "not_accepted_by_ledger" as const] }) }),
      ...(v38?.participantV39 && { recordedNaming: effectiveNaming.flatMap(choice =>
        choice.kind === "agree" || choice.kind === "retract" ? [{ kind: choice.kind, figure: choice.figureId,
          name: choice.kind === "agree" ? choice.proposal.name : choice.agreement.proposal.name, quoteId: choice.evidenceQuoteId }] : []) }),
    };
    return { generation: v38 ? settleNaming(result, state.memory.naming, effectiveNaming, published.turn) : result, published, state };
  }

  // v42: an adoption of the very proposal whose naming judgment the AI holds is not part of this turn's execution.
  function settledProjection(prepared: StagedTurn, projection: ProjectedExecution): ProjectedExecution {
    return prepared.generationContext.participantV42 ? { ...projection, execution: v42SettleNaming(projection.execution) } : projection;
  }

  async function generateStagedTurn(prepared: StagedTurn, selected: DecodedPlan, strategy: Strategy, signal?: AbortSignal,
    onProjection?: (projection: ProjectedExecution) => void) {
    const projection = settledProjection(prepared, projectExecution(selected.plan, strategy, v42Projection(prepared)));
    if (v38) onProjection?.(projection);
    const request = captureGeneration(prepared.generationContext, projection.execution);
    const generation = await generateForPlan(request, projection.execution, signal);
    if (!generation.text.trim()) throw new TypeError("invalid_v34_generation_response");
    const { permittedNameFigures, requiredNameFigures, practicalNameFigures } = request;
    const publication = recordPublication(prepared, projection.execution, generation);
    return { projection, generation: publication.generation, historyWindow: request.historyWindow, generationInputBudget: request.inputBudget, permittedNameFigures,
      requiredNameFigures, practicalNameFigures, published: publication.published, state: publication.state };
  }

  async function runTurn(input: TrialTurnInput, strategy: Strategy): Promise<TrialTurnResult> {
    if (strategy !== "repair-first" && strategy !== "bypass-enabled") throw new TypeError("invalid_v34_trial_strategy");
    const prepared = await prepareTurn(input);
    const runtimeVersion = V34_RUNTIME_VERSION;
    const { signal } = input;
    const planAnswers: { route?: unknown; details?: unknown } = {};
    const options = { timeoutMs: approval.timeouts.decisionMs, signal };
    let kind: "request_failed" | "invalid_response" = "request_failed";
    let selected: DecodedPlan;
    let planPageCount = 0;
    let routeMetadata: Omit<PlannedInputRecord, "planInputMode" | "planPageCount"> = {};
    const recordPages = (page: typeof routeMetadata & { pageCount: number }) => {
      planPageCount += page.pageCount;
      routeMetadata = {
        ...(routeMetadata.excludedWaitingIssues || page.excludedWaitingIssues ? {
          excludedWaitingIssues: page.excludedWaitingIssues ?? routeMetadata.excludedWaitingIssues,
        } : {}),
        ...(routeMetadata.pagedEliminatedLabels || page.pagedEliminatedLabels ? {
          pagedEliminatedLabels: { ...routeMetadata.pagedEliminatedLabels, ...page.pagedEliminatedLabels },
        } : {}),
        ...((routeMetadata.summaryFinalistComparison || page.summaryFinalistComparison) && { summaryFinalistComparison: true }),
      };
    };
    const planningRecord = (): PlannedInputRecord => planStateMode === "compact_with_evidence"
      ? { planInputMode: planPageCount || Object.keys(routeMetadata).length ? "paged_full" : "compact_with_evidence", planPageCount, ...routeMetadata } : {};
    const { ordinary } = prepared.plan;
    if (ordinary) {
      // No open gap concerns this utterance: the plan is already determined and neither Jev stage is sent.
      selected = ordinary;
    } else {
      try {
        const route = await sendPlanRoute(prepared.plan, options);
        planAnswers.route = route.answers;
        recordPages(route);
        kind = "invalid_response";
        const details = prepared.plan.prepareDetails(planAnswers.route);
        if (Object.keys(details.request.questions).length) {
          kind = "request_failed";
          const response = await sendPlanDetails(details, options);
          planAnswers.details = response.answers;
          recordPages(response);
          kind = "invalid_response";
        }
        selected = details.decode(Object.hasOwn(planAnswers, "details") ? planAnswers.details : {});
      } catch {
        return { status: "failed", runtimeVersion, stage: "plan", kind, prepared, planAnswers, ...planningRecord() };
      }
    }
    const projection = settledProjection(prepared, projectExecution(selected.plan, strategy, v42Projection(prepared)));
    const generationRequest = captureGeneration(prepared.generationContext, projection.execution);
    const trialPlan = { runtimeVersion, prepared, planAnswers, selected, projection, generationRequest, ...planningRecord() } as const;
    if (!ports.generate) return { status: "failed", stage: "generation", kind: "unavailable", ...trialPlan };
    let generation: TrialGenerationOutput;
    try {
      generation = await generateForPlan(generationRequest, projection.execution, signal);
    } catch {
      return { status: "failed", stage: "generation", kind: "request_failed", ...trialPlan };
    }
    if (!generation.text.trim() || ports.leaks?.(generation.text) ||
        own.ownImage.base64 && generation.text.includes(own.ownImage.base64)) {
      return { status: "failed", stage: "generation", kind: "invalid_response", ...trialPlan };
    }
    return { status: "published", ...trialPlan, ...recordPublication(prepared, projection.execution, generation) };
  }

  async function extractPublishedEvidence(task: string, publicTurns: readonly PublicTurn[], observationMemo: ObservationMemo, signal?: AbortSignal) {
    const published = publicTurns.at(-1);
    if (!ports.extractPublished || published?.speaker !== "ai") throw new TypeError("trial_extraction_unavailable");
    return ports.extractPublished({ task, publicTurns, own, observationMemo, comparison: projectComparisonForRecognition(comparisonFor(observationMemo)) },
      published, { timeoutMs: approval.timeouts.localMs, signal });
  }

  async function completeDeferredExtraction(turn: PublishedTrialTurn, signal?: AbortSignal): Promise<DeferredTrialExtraction> {
    if (!ports.extractPublished) return { status: "unavailable" };
    const { task, publicTurns, observationMemo } = turn.prepared.generationContext;
    try {
      const evidence = await extractPublishedEvidence(task, [...publicTurns, turn.published], observationMemo, signal);
      return { status: "ok", evidence };
    } catch {
      return { status: "failed" };
    }
  }
  return {
    prepareTurn, runTurn, completeDeferredExtraction,
    stages: { prepareSemanticUnits, checkpointTurn, restoreTurn, planRoute, planDetails, decodeStagedPlan, generateStagedTurn, extractPublishedEvidence },
  };
}
