import { isDeepStrictEqual } from 'node:util';
import { AIConnectionError } from '../client.mjs';
import { jevChoiceAnswersValid } from '../decision/jev-choice-response.ts';
import { createOwnLedger } from '../judgment/schema.mjs';
import { CLAIM_PRUNE_V3, createReferenceGraph, snapshotReferenceGraph } from '../memory/reference-graph.mjs';
import type { ObservationInput, ObservationMemo, ObservationObserver, ReobservationResult } from '../observation/contract.ts';
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from '../observation/initial-observation-generation.ts';
import { mergeReobservation, snapshotObservationInput, validateObservationMemo } from '../observation/observe.ts';
import { findLocalPublicationViolations } from '../v2/generation-guard.ts';
import { JevTurnError } from '../v2/jev-turn.ts';
import { SCRIPTED_OPENING_MODE } from '../v2/opening-mode.ts';
import { validateParticipantModelPin } from '../v2/participant-model-pin.ts';
import { researchHash } from '../v2/research-profile.ts';
import { validateRotationMemoryRecord } from '../v2/rotation-memory-pin.ts';
import type { FigureId, PublicTurn, RequestMessage, Strategy, V26Runtime } from '../v26/contract.ts';
import { v26FinalInstructions } from '../v26/profile.ts';
import { v26Events, v26PublicTurns } from '../v26/state.ts';
import type { V26TurnOptions } from '../v26/turn.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../web/participant-usage-policy.ts';
import { isTerraServiceTierPolicy } from '../web/terra-service-tier.ts';
import { isV36FamilyParticipantProfile, isV36FamilyRuntimeVersion, V34_MEMORY_VERSION, V34_STATE_VERSION, V36_GENERATION_VERSION,
  V36_PARTICIPANT_PROFILE, V36_RUNTIME_VERSION, V36_STATE_VERSION, V36_STRATEGY_POLICY, V37_GENERATION_VERSION,
  V37_PARTICIPANT_PROFILE, V37_RUNTIME_VERSION, V38_GENERATION_VERSION, V38_PARTICIPANT_PROFILE, V38_RUNTIME_VERSION } from './contract.ts';
import { V39_COMPOSITION, V39_PARTICIPANT_PROFILE, V39_PIN_VERSION, V39_RUNTIME_VERSION, V39_GENERATION_VERSION } from './v39-contract.ts';
import type { V39Direction, V39ExtractionRow, V39IssueRow, V39Movement, V39Opportunities, V39Pin, V39TurnRow, V39TurnRuntimeOptions } from './v39-contract.ts';
import { issueStatus, lastAiAttempt } from './memory.ts';
import type { TrialPlan } from './plan.ts';
import type { ProjectedExecution } from './intervention.ts';
import { V38_DEFAULT_VARIANT, v38Context } from './v38-variant.ts';
import type { V38Context, V38Orientation, V38Variant } from './v38-variant.ts';
import type { V36FamilyParticipantProfile, V36FamilyRuntimeVersion } from './contract.ts';
import { bounded } from './deferred-split.ts';
import { CANDIDATE_SNAPSHOT_VERSION, EXTRACTION_CONTRACT_VERSION, HUMAN_MAX_CHARS, candidateExtractionProfileHash,
  isBlankUnitText, isValidExtractionSpec, savedV39Snapshot, toLegacyAiExtractionFailure } from './extraction-contract.ts';
import type { CandidateFlight, CandidateHumanUnit, CandidateSnapshot, CandidateState, CandidateTurnRuntime,
  CandidateTurnRuntimeOptions, CreateCandidateTurnRuntime, ExtractionPorts, ExtractionStats } from './extraction-contract.ts';
import type { ComboBinding } from './v38-combo-contract.ts';
import { asHumanUnits, asPublishedEvidence } from './extraction-adapters.ts';
import { alignPartition, checkShape, decodeEnvelope, verifyCandidateHumanUnits } from './extraction-partition.ts';
import { buildExtractionMessages } from './extraction-prompt.ts';
import { createExtractionRunner } from './extraction-runner.ts';
import { resolvePublicQuote } from './evidence.ts';
import type { QuoteId } from './evidence.ts';
import { readTrialGeneration } from './generation.ts';
import { checkedJevAnswers, classifyTurnError, JevLimitError, jevRequestHash } from './jev-limit-guard.ts';
import type { JevInputBudgetTrace } from './jev-limit-guard.ts';
import type { JevLimitEvent } from './jev-limit-guard.ts';
import { currentNamingAgreement, namingSourceIds } from './naming.ts';
import { validHumanSources } from './naming-v38.ts';
import { buildRotationMemoryComparisonIndex } from './rotation-memory-comparison.ts';
import { parseSemanticUnits } from './semantic-units.ts';
import type { SemanticUnit } from './semantic-units.ts';
import { textBoundary } from './terra-history-window.ts';
import { createTrialTurns } from './turn.ts';
import { v38ChoiceLabels, v38DecisionTrace, v38PrestageTrace } from './turn.ts';
import type { TrialTurnPorts, TrialTurnState } from './turn.ts';
import { V40_DECISION_VERSION, V40_GENERATION_VERSION, V40_PARTICIPANT_PROFILE, V40_PIN_VERSION, V40_RUNTIME_VERSION } from './visual-contract.ts';
import type { VisualDecisionPort } from './visual-contract.ts';
import { readV42Evaluations } from './visual-decision.ts';
import { V42_EVALUATION_VERSION, V42_GENERATION_VERSION, V42_PARTICIPANT_PROFILE, V42_PIN_VERSION,
  V42_RECOGNITION_VERSION, V42_RUNTIME_VERSION, V42_SELECTION_VERSION,
  V43_GENERATION_VERSION, V43_PARTICIPANT_PROFILE, V43_PIN_VERSION, V43_RECOGNITION_VERSION, V43_RUNTIME_VERSION } from './visual-contract.ts';
import { V42_MANIPULATION_SCOPES } from './v42-profile.ts';
import type { V42Pin, V42TurnRuntimeOptions } from './v42-profile.ts';
import type { V43Pin, V43TurnRuntimeOptions } from './v43-profile.ts';
import type { V40Pin, V40TurnRuntimeOptions } from './v40-profile.ts';

const TASK = '二者でタングラム図形の呼び名を決める。相手の画面と正しい対応は見えない。';
// v38 states the orientation premise only as far as the participants were told it (the reception's rotation mode).
// The per-figure angle is never given. The exact participant instruction is still to be checked before the main study.
const v38Task = (orientation: V38Orientation) => orientation === 'same' ? TASK
  : `${TASK}相手の画面では、図形の向きが自分の画面と異なる。ある一枚で分かった向きの違いを、別の図形に当てはめない。`;
const mode = { namingAuthority: 'jev_permit', planStateMode: 'compact_with_evidence', progressMode: 'facts_and_judgment',
  strictPrestage: true, disableAutoMerge: true } as const;
type RuntimeMode = typeof mode & { agreedFixes?: true; v38Variant?: V38Variant };
const runtimeMode = (profile: V36FamilyParticipantProfile): RuntimeMode => ({ ...mode,
  ...((profile === V37_PARTICIPANT_PROFILE || profile === V38_PARTICIPANT_PROFILE) && { agreedFixes: true as const }),
  ...(profile === V38_PARTICIPANT_PROFILE && { v38Variant: V38_DEFAULT_VARIANT }) });
export const v36RecordOptions = (profile: V36FamilyParticipantProfile = V36_PARTICIPANT_PROFILE) => ({
  runtimeVersion: profile === V38_PARTICIPANT_PROFILE ? V38_RUNTIME_VERSION : profile === V37_PARTICIPANT_PROFILE ? V37_RUNTIME_VERSION : V36_RUNTIME_VERSION,
  strategyPolicy: V36_STRATEGY_POLICY,
  generationVersion: profile === V38_PARTICIPANT_PROFILE ? V38_GENERATION_VERSION
    : profile === V37_PARTICIPANT_PROFILE ? V37_GENERATION_VERSION : V36_GENERATION_VERSION,
} as const);
export const v36ParticipantProfileHash = (profile: unknown, participantDialogueProfile: V36FamilyParticipantProfile = V36_PARTICIPANT_PROFILE) =>
  researchHash({ profile, participantDialogueProfile, ...v36RecordOptions(participantDialogueProfile),
    stateVersion: V36_STATE_VERSION, ...runtimeMode(participantDialogueProfile) });

// The naming implementation will read the optional v37 argument. Keep this call site ready independently of that change.

const invalid = (): never => { throw new JevTurnError('invalid_state'); };
const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const label = /^[A-Za-z0-9_-]{1,128}$/u;
const faultCode = /^[a-z][a-z0-9_]{0,63}$/u;
const flightStages = ['extract_units', 'triage', 'prestage', 'plan', 'plan_details', 'generation'] as const;
const axes = ['stateChars', 'questions', 'maxChoices', 'bodyBytes'] as const;
export const MAX_V36_TRANSIENT_AUTO_RETRIES = 8;
const jevImageField = /data\s*:\s*image\/|"image_url"\s*:/iu;
function exact(value: unknown, fields: readonly string[]) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Reflect.ownKeys(value).length !== fields.length) return false;
  return fields.every(key => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    return property?.enumerable && Object.hasOwn(property, 'value');
  });
}
const memoBase = (memo: ObservationMemo): ObservationMemo => ({ ...memo,
  figures: memo.figures.map(figure => ({ ...figure, reobservations: [] })) });

type RecordData = { options?: Record<string, unknown>; queueState?: Record<string, unknown>; strategy?: unknown; [key: string]: unknown };

function isV36FamilyTrace(value: unknown): value is { version: V36FamilyRuntimeVersion } & Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && isV36FamilyRuntimeVersion((value as Record<string, unknown>).version));
}

function validateHumanProposals(trial: TrialTurnState | null, runtimeVersion: V36FamilyRuntimeVersion,
  events: ReturnType<typeof v26Events> | undefined, figures: readonly string[]) {
  const naming = trial?.memory?.naming;
  if (!trial || !naming) return;
  if (!('unadoptedHumanProposalQuoteIds' in naming) && runtimeVersion !== V38_RUNTIME_VERSION) return;
  const ids = naming.unadoptedHumanProposalQuoteIds;
  if (runtimeVersion !== V37_RUNTIME_VERSION && runtimeVersion !== V38_RUNTIME_VERSION ||
      'unadoptedHumanProposalQuoteIds' in naming && !Array.isArray(ids)) return invalid();
  const publicTurns = events && new Map(v26PublicTurns(events, trial.turn).map(turn => [turn.turn, turn]));
  if (runtimeVersion === V38_RUNTIME_VERSION && !validHumanSources(naming, figures, trial.turn,
    publicTurns && (id => resolvePublicQuote(publicTurns, id)))) invalid();
  for (const id of ids ?? []) {
    const match = typeof id === 'string' && /^q_([1-9]\d*)_(\d+)_(\d+)$/u.exec(id);
    if (!match || Number(match[1]) > trial.turn || Number(match[2]) >= Number(match[3]) ||
        (publicTurns && resolvePublicQuote(publicTurns, id as QuoteId)?.speaker !== 'human')) return invalid();
  }
}

export function hasV36RecordMarker(record: RecordData) {
  const options = record.options;
  const state = record.queueState?.privateState as Partial<V36PrivateState> | undefined;
  return isV36FamilyParticipantProfile(options?.participantDialogueProfile) || isV36FamilyRuntimeVersion(options?.runtimeVersion) ||
    options?.strategyPolicy === V36_STRATEGY_POLICY || options?.generationVersion === V36_GENERATION_VERSION || options?.generationVersion === V37_GENERATION_VERSION ||
    options?.generationVersion === V38_GENERATION_VERSION ||
    state?.schemaVersion === V36_STATE_VERSION || state?.strategyPolicy === V36_STRATEGY_POLICY || Boolean(state && Object.hasOwn(state, 'trialState')) ||
    [record.jevTraces, record.attempts].some(rows => Array.isArray(rows) && rows.some(isV36FamilyTrace)) ||
    [record.judgments, state?.judgments].some(rows => Array.isArray(rows) && rows.some(row => isV36FamilyTrace(row?.jevTurn)));
}

export function validateV36Record(record: RecordData, strategy: unknown, profileSha256: string,
  participantDialogueProfile: V36FamilyParticipantProfile = V36_PARTICIPANT_PROFILE) {
  validateTurnRecord(record, strategy, profileSha256, participantDialogueProfile, v36RecordOptions(participantDialogueProfile));
}

export const v39RecordOptions = {
  runtimeVersion: V39_RUNTIME_VERSION, strategyPolicy: V36_STRATEGY_POLICY, generationVersion: V39_GENERATION_VERSION,
} as const;
export const v40RecordOptions = {
  runtimeVersion: V40_RUNTIME_VERSION, strategyPolicy: V36_STRATEGY_POLICY, generationVersion: V40_GENERATION_VERSION,
} as const;

export const v42RecordOptions = {
  runtimeVersion: V42_RUNTIME_VERSION, strategyPolicy: V36_STRATEGY_POLICY, generationVersion: V42_GENERATION_VERSION,
} as const;
export const v43RecordOptions = {
  runtimeVersion: V43_RUNTIME_VERSION, strategyPolicy: V36_STRATEGY_POLICY, generationVersion: V43_GENERATION_VERSION,
} as const;

export function validateV39Record(value: unknown, strategy: unknown, pin: V39Pin): void {
  return validateCandidateRecord(value, strategy, pin, V39_PIN_VERSION);
}

export function validateV40Record(value: unknown, strategy: unknown, pin: V40Pin): void {
  return validateCandidateRecord(value, strategy, pin, V40_PIN_VERSION);
}

export function validateV42Record(value: unknown, strategy: unknown, pin: V42Pin): void {
  return validateCandidateRecord(value, strategy, pin, V42_PIN_VERSION);
}

export function validateV43Record(value: unknown, strategy: unknown, pin: V43Pin): void {
  return validateCandidateRecord(value, strategy, pin, V43_PIN_VERSION);
}

// These rows are sent back to the model. Accept only the same fields and values as the B decoder.
function validateV42History(trial: TrialTurnState) {
  const history: unknown = trial.workHistory;
  if (history !== undefined && (!Array.isArray(history) || history.some((entry, i) => !exact(entry, ['turn', 'figureId']) ||
    !positive(entry.turn) || entry.turn > trial.turn || i > 0 && entry.turn <= history[i - 1].turn ||
    typeof entry.figureId !== 'string'))) return invalid();
  for (const issue of trial.memory.issues) {
    const seen = issue.latestRecognition;
    const view = (value: unknown) => typeof value === 'string' && value.length <= 8000 && value.trim() !== '';
    if (seen !== undefined && (!exact(seen, ['turn', 'gap', 'status', 'figures', 'quoteId', 'evidence', 'ownView', 'partnerView',
      'discrepancy']) || !positive(seen.turn) || seen.turn >= trial.turn || !['explicit', 'suspected', 'undetermined'].includes(seen.gap) ||
      !['open', 'resolved'].includes(seen.status) || !Array.isArray(seen.figures) || !Array.isArray(seen.evidence) ||
      ![seen.quoteId, ...seen.figures, ...seen.evidence].every(id => typeof id === 'string') ||
      ![seen.ownView, seen.partnerView, seen.discrepancy].every(view))) return invalid();
    const rows = issue.evaluations;
    if (rows === undefined) continue;
    if (!Array.isArray(rows) || rows.length > 2) return invalid();
    let previous = 0;
    for (const row of rows) {
      if (!row || !positive(row.turn) || row.turn <= previous || row.turn >= trial.turn) return invalid();
      const [evaluation] = readV42Evaluations([row], [issue.id]);
      const attempt = lastAiAttempt({ ...issue, attempts: issue.attempts.filter(a => a.turn < row.turn) });
      if (!isDeepStrictEqual(row, { ...evaluation, turn: row.turn, attempt })) return invalid();
      previous = row.turn;
    }
  }
}

// A saved move proposal is read back as part of the issue it was recorded on. Accept only a known kind and a destination that
// exists: a figure of this task, an issue (or public topic) of this state, or the two choices that name no figure.
function validateProposedMoves(trial: TrialTurnState, slots: readonly string[]) {
  const issueIds = new Set([...trial.memory.issues.map(issue => issue.id), ...trial.publicTopics.map(topic => topic.topicId)]);
  const aspects = ['whole', 'contrast', 'orientation', 'naming'];
  for (const issue of trial.memory.issues) {
    const rows = issue.proposedMoves;
    if (rows === undefined) continue;
    if (!Array.isArray(rows)) return invalid();
    const ids = new Set<string>();
    for (const row of rows) {
      if (!exact(row, ['id', 'turn', 'evidence', 'kind', 'destination']) || typeof row.id !== 'string' || ids.has(row.id) ||
          !positive(row.turn) || row.turn > trial.turn || !Array.isArray(row.evidence) || !(row.evidence as unknown[]).every(id => typeof id === 'string') ||
          !['carry', 'revisit'].includes(row.kind)) return invalid();
      ids.add(row.id);
      const to = row.destination as Record<string, unknown> | null;
      const ok = !!to && typeof to === 'object' && (
        to.kind === 'figure' ? exact(to, ['kind', 'figureId']) && slots.includes(to.figureId as string) :
        to.kind === 'issue' ? exact(to, ['kind', 'issueId']) && issueIds.has(to.issueId as string) :
        to.kind === 'aspect' ? exact(to, ['kind', 'figureId', 'aspect']) && slots.includes(to.figureId as string) && aspects.includes(to.aspect as string) :
        to.kind === 'ai_choice' ? exact(to, ['kind', 'figures']) && Array.isArray(to.figures) && (to.figures as unknown[]).every(id => slots.includes(id as string)) :
        to.kind === 'partner_choice' ? exact(to, ['kind']) : false);
      // A return is to an issue, and it is recorded on that issue.
      if (!ok || row.kind === 'revisit' && (to!.kind !== 'issue' || to!.issueId !== issue.id)) return invalid();
    }
  }
}

const candidateRecords = {
  [V39_PIN_VERSION]: { profile: V39_PARTICIPANT_PROFILE, header: 'v39Snapshot', options: v39RecordOptions },
  [V40_PIN_VERSION]: { profile: V40_PARTICIPANT_PROFILE, header: 'v40Snapshot', options: v40RecordOptions },
  [V42_PIN_VERSION]: { profile: V42_PARTICIPANT_PROFILE, header: 'v42Snapshot', options: v42RecordOptions },
  [V43_PIN_VERSION]: { profile: V43_PARTICIPANT_PROFILE, header: 'v43Snapshot', options: v43RecordOptions },
} as const;
type CandidateRecord = typeof candidateRecords[keyof typeof candidateRecords];

function validateCandidateRecord(value: unknown, strategy: unknown, pin: V39Pin | V40Pin | V42Pin | V43Pin,
  expected: keyof typeof candidateRecords): void {
  const { profile, header, options } = candidateRecords[expected];
  const staged = expected === V42_PIN_VERSION || expected === V43_PIN_VERSION;
  if (!value || typeof value !== 'object' || !exact(pin, ['version', 'profileSha256']) ||
      pin.version !== expected || !hash(pin.profileSha256) ||
      strategy !== 'bypass-enabled' && strategy !== 'repair-first') return invalid();
  const record = value as RecordData;
  const queue = record.queueState;
  if (!queue || record.options?.openingMode !== SCRIPTED_OPENING_MODE || !Array.isArray(queue.events) ||
      !Array.isArray(queue.pendingHumanEventIds) || !Array.isArray(record.events)) return invalid();
  if (Object.values(candidateRecords).some(candidate => candidate.header !== header && Object.hasOwn(record, candidate.header)) ||
      staged && Object.hasOwn(record, 'v39Research')) return invalid();
  const snapshot = savedV39Snapshot(record[header], queue.privateState as CandidateState,
    { version: V39_PIN_VERSION, profileSha256: pin.profileSha256 });
  const events = v26Events(queue.events);
  const visible = v26Events(record.events);
  const last = events.at(-1);
  const state = snapshot.state;
  const ledgerPin = (record.jevLedger as { pin?: unknown })?.pin;
  const initial = state?.observationMemo && memoBase(state.observationMemo);
  if (!events[0]?.nonReferential || visible.length !== events.length ||
      events.some((event, index) => event.speaker !== (index % 2 ? 'human' : 'ai') ||
        Boolean(event.nonReferential) !== (index === 0) || visible[index].speaker !== event.speaker ||
        visible[index].text !== event.text) ||
      !isDeepStrictEqual(queue.pendingHumanEventIds, last?.speaker === 'human' ? [last.id] : []) ||
      !isDeepStrictEqual(ledgerPin, record.options.participantModelPin) ||
      !initial || researchHash(initial) !== (record.initialObservation as { memoSha256?: unknown })?.memoSha256 ||
      state.trialState && state.trialState.approvalSha256 !== researchHash({ profileSha256: pin.profileSha256, memo: initial })) return invalid();
  if (staged && state.trialState) validateV42History(state.trialState);
  validateTurnRecord(record, strategy, pin.profileSha256, profile, options);
}

// The v39 envelope is independent. Its engine still writes the v38 judgments and traces.
function validateTurnRecord(record: RecordData, strategy: unknown, profileSha256: string,
  participantDialogueProfile: V36FamilyParticipantProfile | CandidateRecord['profile'],
  recordOptions: ReturnType<typeof v36RecordOptions> | CandidateRecord['options']) {
  const options = record.options;
  const engine = recordOptions.runtimeVersion === V39_RUNTIME_VERSION || recordOptions.runtimeVersion === V40_RUNTIME_VERSION ||
    recordOptions.runtimeVersion === V42_RUNTIME_VERSION || recordOptions.runtimeVersion === V43_RUNTIME_VERSION
    ? V38_RUNTIME_VERSION : recordOptions.runtimeVersion;
  if (options?.jevResearch !== true || options.participantDialogueProfile !== participantDialogueProfile ||
      options.profileSha256 !== profileSha256 || !Object.entries(recordOptions).every(([key, value]) => options[key] === value) ||
      options.referenceMemory !== true || options.memoryPruneVersion !== CLAIM_PRUNE_V3 || record.strategy !== strategy ||
      options.initialObservationGeneration !== INITIAL_OBSERVATION_STRUCTURED_V2 || options.participantRuntimeProfile !== PARTICIPANT_PRODUCTION_PROFILE ||
      validateParticipantModelPin(options.participantModelPin).schemaVersion !== 'participant_model_pin_v3' ||
      Object.hasOwn(options, 'terraServiceTierPolicy') && !isTerraServiceTierPolicy(options.terraServiceTierPolicy) ||
      ['interventionPolicy', 'generationRetryVersion', 'postGenerationCheck', 'technicalTrial', 'questionLayout'].some(key => Object.hasOwn(options, key))) invalid();
  validateRotationMemoryRecord(options!.rotationMemory);
  const state = record.queueState?.privateState as V36PrivateState;
  const requestSeq = record.queueState?.requestSeq;
  const traces = record.jevTraces;
  if (state?.schemaVersion !== V36_STATE_VERSION || state.strategyPolicy !== V36_STRATEGY_POLICY || state.strategy !== strategy ||
      state.graph?.memoryPruneVersion !== CLAIM_PRUNE_V3 || !Array.isArray(record.queueState?.events) || !Array.isArray(state.judgments) ||
      !Array.isArray(traces) || !Array.isArray(record.attempts) || !Array.isArray(record.deferredAiExtractionTimings) ||
      !isDeepStrictEqual(state.judgments, record.judgments) || !isDeepStrictEqual(state.ledger, record.ownLedger) ||
      !(requestSeq === 0 || positive(requestSeq)) || state.deferredAiExtraction && state.deferredAiExtraction.requestSeq !== requestSeq ||
      !hash((record.initialObservation as { memoSha256?: unknown } | undefined)?.memoSha256) ||
      !Object.hasOwn(record, 'aiPublicSettlement') || !record.jevLedger) return invalid();
  const pending = record.queueState!.pendingHumanEventIds;
  const events = v26Events(record.queueState!.events as readonly unknown[]);
  validateHumanProposals(state.trialState, engine, events, Object.keys(state.ledger));
  const visual = participantDialogueProfile === V40_PARTICIPANT_PROFILE || participantDialogueProfile === V42_PARTICIPANT_PROFILE ||
    participantDialogueProfile === V43_PARTICIPANT_PROFILE;
  const flight = participantDialogueProfile === V39_PARTICIPANT_PROFILE || visual
    ? checkedCandidateInFlight(state as CandidateState, events, visual) : checkedInFlight(state, events);
  if (flight && (!Array.isArray(pending) || pending.length !== 1 || pending[0] !== flight.humanEventId ||
      record.queueState!.closed === true && !flight.fault || flight.fault && record.queueState!.errorCode !== 'ai_unavailable')) return invalid();
  const turns = new Map(state.judgments.map(turn => [turn.jevTurn.attemptNumber, turn]));
  const seen = new Set<number>();
  for (const trace of traces) {
    if (!isV36FamilyTrace(trace) || trace.version !== engine ||
        !positive(trace.attemptNumber) || trace.attemptNumber > requestSeq || seen.has(trace.attemptNumber) ||
        !['committed', 'superseded', 'error'].includes(String(trace.status))) return invalid();
    seen.add(trace.attemptNumber);
    if (trace.status === 'committed') {
      const turn = turns.get(trace.attemptNumber);
      if (!turn || turn.jevTurn.version !== engine || !validExtractionFailure(turn, engine) ||
          trace.turnIndex !== turn.turnIndex || trace.lastEventId !== turn.lastEventId ||
          trace.extractionStatus !== turn.extractionStatus || typeof trace.publicSpeech !== 'string' ||
          researchHash(trace.publicSpeech) !== turn.aiPublic.textSha256) return invalid();
      turns.delete(trace.attemptNumber);
    }
  }
  if (turns.size || record.attempts.some(attempt => !isV36FamilyTrace(attempt) || attempt.version !== engine ||
      !positive(attempt.attemptNumber) || !seen.has(attempt.attemptNumber))) return invalid();
}

type DeferredJob = { eventId: string; humanEventId: string; requestSeq: number; state: 'queued' | 'running' | 'failed';
  error: 'delivery_unknown' | null };
type PublishedEvidence = { status: 'assessed' | 'unassessed'; eventId: string; quotes: QuoteId[] };
const EXTRACTION_FAILURES = ['deadline', 'transport', 'json', 'units', 'span', 'overlap', 'prior_failure'] as const;
type ExtractionFailure = typeof EXTRACTION_FAILURES[number];
type V36Commit = { turnIndex: number; lastEventId: string; status: 'committed'; jevTurn: { version: V36FamilyRuntimeVersion; attemptNumber: number };
  aiPublic: { aiSeq: number; textSha256: string }; extractionStatus: 'pending' | PublishedEvidence['status'];
  extractionFailure?: ExtractionFailure };

function validExtractionFailure(judgment: V36Commit, runtimeVersion: V36FamilyRuntimeVersion): boolean {
  return !Object.hasOwn(judgment, 'extractionFailure') || ((runtimeVersion === V37_RUNTIME_VERSION || runtimeVersion === V38_RUNTIME_VERSION) &&
    judgment.extractionStatus === 'unassessed' && EXTRACTION_FAILURES.some(code => code === judgment.extractionFailure));
}

function extractionParseFailure(error: unknown): ExtractionFailure {
  if (error instanceof SyntaxError) return 'json';
  if (error instanceof TypeError) {
    if (error.message === 'invalid_semantic_span') return 'span';
    if (error.message === 'overlapping_semantic_units') return 'overlap';
  }
  return 'units';
}
type FaultLocation = { stage: (typeof flightStages)[number]; code: string; requestHash?: string };
type InFlightFault = FaultLocation & ({ kind: 'limit_paused' | 'deterministic_fault';
  exceeded?: readonly (typeof axes)[number][]; choiceFields?: readonly string[] } | { kind: 'transient_exhausted'; attempts: number });
type SavedReobservation = { requestHash: string; result: ReobservationResult | null };
type InFlightTurn = { humanEventId: string; calls: Record<string, unknown>; fault: InFlightFault | null; transientRetries: number;
  semanticUnits?: SemanticUnit[]; reobservation?: SavedReobservation };
type PlanPageMetadata = { excludedWaitingIssues?: readonly { id: string; reason: 'protected_or_non_destination' }[];
  pagedEliminatedLabels?: Readonly<Record<string, readonly string[]>>; summaryFinalistComparison?: boolean };

export class V36TurnPaused extends Error {
  readonly fault: InFlightFault;
  readonly code: string;
  constructor(fault: InFlightFault) {
    super(fault.kind);
    this.name = 'V36TurnPaused';
    this.code = fault.code;
    this.fault = fault;
  }
}

function checkedInFlight(state: V36PrivateState, events?: ReturnType<typeof v26Events>) {
  // Records from the initial v36 rollout predate the cache. Their already committed history stays valid.
  const flight = Object.hasOwn(state, 'inFlightTurn') ? state.inFlightTurn : null;
  if (flight === null) return null;
  const event = events?.at(-1);
  if (!flight || !exact(flight, ['humanEventId', 'calls', 'fault',
    ...['transientRetries', 'semanticUnits', 'reobservation'].filter(key => Object.hasOwn(flight, key))]) ||
      typeof flight.humanEventId !== 'string' || !/^event-[1-9]\d*$/u.test(flight.humanEventId) || state.deferredAiExtraction ||
      events && (event?.id !== flight.humanEventId || event?.speaker !== 'human') ||
      !flight.calls || !exact(flight.calls, Object.keys(flight.calls))) return invalid();
  if (Object.hasOwn(flight, 'semanticUnits')) {
    const units = flight.semanticUnits;
    if (!Array.isArray(units) || units.length < 1 || units.length > 6 || units.some((unit, i) =>
      !exact(unit, ['id', 'turn', 'speaker', 'start', 'end', 'text', 'kind', 'source']) || unit.speaker !== 'human' ||
      !positive(unit.turn) || !Number.isSafeInteger(unit.start) || unit.start < 0 || !positive(unit.end) ||
      unit.end <= unit.start || unit.end > 2000 || typeof unit.text !== 'string' || !unit.text.trim() ||
      unit.text.length !== unit.end - unit.start || unit.id !== `q_${unit.turn}_${unit.start}_${unit.end}` ||
      !['terra', 'fallback_sentence_split'].includes(unit.source) || unit.source !== units.at(-1)?.source ||
      (i === units.length - 1 ? unit.kind !== 'whole_utterance_guard' || unit.start !== 0 || Boolean(event && unit.end !== event.text.length)
        : unit.kind !== 'semantic_unit' || (i > 0 && units[i - 1].end > unit.start)) ||
      event && (unit.turn !== event.seq || unit.text !== event.text.slice(unit.start, unit.end) ||
        !textBoundary(event.text, unit.start) || !textBoundary(event.text, unit.end)))) return invalid();
  }
  if (Object.hasOwn(flight, 'reobservation')) {
    const reobservation = flight.reobservation;
    if (!reobservation || !exact(reobservation, ['requestHash', 'result']) || !hash(reobservation.requestHash)) return invalid();
    if (reobservation.result !== null) {
      if (!state.observationMemo || reobservation.result?.figures?.length !== 1) return invalid();
      try { mergeReobservation(state.observationMemo, reobservation.result); }
      catch { return invalid(); }
    }
  }
  for (const [key, value] of Object.entries(flight.calls)) {
    if (!hash(key) || !value || typeof value !== 'object' || !exact(value, Object.keys(value))) return invalid();
    const fields = Object.entries(value) as [string, { probabilities?: Record<string, unknown> }][];
    if (!fields.length || fields.length > 128 || fields.some(([field, answer]) => !label.test(field) || !answer?.probabilities ||
        !exact(answer.probabilities, Object.keys(answer.probabilities)) || !Object.keys(answer.probabilities).length ||
        Object.keys(answer.probabilities).length > 256 || Object.keys(answer.probabilities).some(key => !label.test(key))) ||
        !jevChoiceAnswersValid(value, Object.fromEntries(fields.map(([field, answer]) => [field, Object.keys(answer.probabilities!)])))) return invalid();
  }
  const transientRetries = Object.hasOwn(flight, 'transientRetries') ? flight.transientRetries : 0;
  if (!Number.isSafeInteger(transientRetries) || transientRetries < 0) return invalid();
  const fault = flight.fault;
  if (fault !== null && (!fault || !exact(fault, ['kind', 'stage', 'code',
    ...['requestHash', 'exceeded', 'choiceFields', 'attempts'].filter(key => Object.hasOwn(fault, key))]) ||
      !['limit_paused', 'deterministic_fault', 'transient_exhausted'].includes(fault.kind) || !flightStages.includes(fault.stage) ||
      (fault.kind === 'transient_exhausted' ? transientRetries < MAX_V36_TRANSIENT_AUTO_RETRIES || fault.attempts !== transientRetries + 1
        : Object.hasOwn(fault, 'attempts')) ||
      typeof fault.code !== 'string' || !faultCode.test(fault.code) || Object.hasOwn(fault, 'requestHash') && !hash(fault.requestHash) ||
      Object.hasOwn(fault, 'exceeded') && (fault.kind !== 'limit_paused' || !Array.isArray(fault.exceeded) || !fault.exceeded.length ||
        new Set(fault.exceeded).size !== fault.exceeded.length || !fault.exceeded.every(axis => axes.includes(axis))) ||
      Object.hasOwn(fault, 'choiceFields') && (fault.kind !== 'limit_paused' || !Array.isArray(fault.choiceFields) ||
        !fault.choiceFields.every(field => typeof field === 'string' && label.test(field))))) return invalid();
  return { ...flight, transientRetries };
}

export type V36PrivateState = {
  schemaVersion: typeof V36_STATE_VERSION; strategyPolicy: typeof V36_STRATEGY_POLICY; strategy: Strategy;
  ledger: ReturnType<typeof createOwnLedger>; graph: ReturnType<typeof createReferenceGraph>; judgments: V36Commit[];
  observationMemo: ObservationMemo | null; trialState: TrialTurnState | null;
  pendingEvidence: PublishedEvidence | null; deferredAiExtraction: DeferredJob | null;
  inFlightTurn: InFlightTurn | null;
};

type Options = Pick<V26TurnOptions, 'own' | 'strategy' | 'profileSha256' | 'observer' | 'timeouts'> & {
  participantDialogueProfile?: V36FamilyParticipantProfile;
  /** The reception's rotation mode. Required by v38 for the orientation premise; v36/v37 ignore it. */
  rotationMode?: string;
  client: { complete(messages: readonly RequestMessage[], options: { phase: string; timeoutMs: number; signal?: AbortSignal }): Promise<{ text: string }> };
  jev: TrialTurnPorts['jev']; onJevTurnTrace?: (trace: object) => void;
  onPersistInFlight?: (state: V36PrivateState) => void | Promise<void>;
};

// The Worker chat contract caps each text message. Preserve the full material in order if a directive spans that limit.
export function generationMessages(messages: readonly RequestMessage[], v42 = false): RequestMessage[] {
  const packed = messages.flatMap((message): RequestMessage[] => {
    if (typeof message.content !== 'string' || message.content.length <= 20_000) return [message];
    const content = message.content;
    const parts = [];
    for (let start = 0; start < content.length;) {
      let end = Math.min(start + 20_000, content.length);
      if (!textBoundary(content, end)) end--;
      parts.push({ role: message.role, content: content.slice(start, end) });
      start = end;
    }
    return parts;
  });
  // v42 keeps every message in full, so a request over the transport's message count is a size refusal made before sending,
  // recorded as input_too_large (not as a broken saved state). The request is not shortened and nothing new stops the turn.
  if (packed.length > 256) return v42 ? (() => { throw Object.assign(new Error('input_too_large'), { code: 'input_too_large' }); })() : invalid();
  return packed;
}

export function createV36TurnRuntime(options: Options) {
  const { strategy, client, observer, profileSha256, timeouts, participantDialogueProfile = V36_PARTICIPANT_PROFILE } = options;
  const { runtimeVersion } = v36RecordOptions(participantDialogueProfile);
  const { v38Variant, ...turnMode } = runtimeMode(participantDialogueProfile);
  let v38: V38Context | undefined;
  try { v38 = v38Variant && v38Context(v38Variant, options.rotationMode); } catch { invalid(); }
  const own = snapshotObservationInput(options.own);
  const slots = own.ownAnchors.map(anchor => anchor.id);
  const attempts: object[] = [];
  const initialGraph = createReferenceGraph({ slots, memoryPruneVersion: CLAIM_PRUNE_V3 });
  let baseline: ObservationMemo | undefined;
  let runtime: ReturnType<typeof createTrialTurns> | undefined;
  type Stages = ReturnType<typeof createTrialTurns>['stages'];
  type Cache = { eventId: string; answers: Map<string, unknown>; inputBudgets: Map<string, JevInputBudgetTrace>; journal: InFlightTurn;
    reobservation?: SavedReobservation;
    prepared?: Awaited<ReturnType<ReturnType<typeof createTrialTurns>['prepareTurn']>>;
    route?: Awaited<ReturnType<Stages['planRoute']>>; details?: Awaited<ReturnType<Stages['planDetails']>> };
  let cache: Cache | undefined;
  type ActiveTurn = { state: V36PrivateState; cache: Cache; signal?: AbortSignal;
    sendTail: Promise<unknown>; failedSend?: { hash: string; stage: InFlightFault['stage']; error: unknown } };
  let active: ActiveTurn | undefined;
  let executing = false;

  function initialPrivateState(): V36PrivateState {
    return { schemaVersion: V36_STATE_VERSION, strategyPolicy: V36_STRATEGY_POLICY, strategy,
      ledger: createOwnLedger(slots), graph: structuredClone(initialGraph), judgments: [], observationMemo: null,
      trialState: null, pendingEvidence: null, deferredAiExtraction: null, inFlightTurn: null };
  }

  async function saveFlight(turn: ActiveTurn) {
    turn.signal?.throwIfAborted();
    await options.onPersistInFlight?.({ ...turn.state, inFlightTurn: structuredClone(turn.cache.journal) });
  }

  async function updateFlight(turn: ActiveTurn, patch: Partial<InFlightTurn>) {
    turn.cache.journal = { ...turn.cache.journal, ...patch };
    await saveFlight(turn);
  }

  async function remember(turn: ActiveTurn, hash: string, answer: unknown) {
    turn.signal?.throwIfAborted();
    if (turn.cache.answers.has(hash)) return;
    const body = structuredClone(answer);
    turn.cache.answers.set(hash, body);
    await updateFlight(turn, { calls: { ...turn.cache.journal.calls, [hash]: body } });
  }

  const sendJev: TrialTurnPorts['jev'] = (request, stage, call) => {
    const turn = active;
    if (!turn) return invalid();
    const hash = jevRequestHash(request);
    const send = turn.sendTail.then(async () => {
      turn.signal?.throwIfAborted();
      if (turn.cache.answers.has(hash)) return structuredClone(turn.cache.answers.get(hash));
      try {
        // The service transport intentionally hides error bodies. Catch wire restrictions that would otherwise
        // turn the proxy's deterministic 400 into a generic upstream error before sending.
        if (jevImageField.test(request.state) || jevImageField.test(JSON.stringify(request)) ||
            Object.entries(request.questions).some(([key, question]) => !label.test(key) || !question.instructions.length ||
              question.instructions.length > 40_000 || Object.entries(question.criteria).some(([choice, criterion]) =>
                !label.test(choice) || jevImageField.test(criterion)))) throw new Error('invalid_request');
        const answer = checkedJevAnswers(request, await options.jev(request, stage, call));
        // Triage batches can be queued in parallel. Hold their transport slot until this write resolves.
        await remember(turn, hash, answer);
        return answer;
      } catch (error) {
        turn.failedSend = { hash, stage: stage === 'prestage' && Object.keys(request.questions).every(key => key.startsWith('triage_')) ? 'triage' : stage, error };
        throw error;
      }
    });
    turn.sendTail = send;
    return send;
  };

  function bind(memo: ObservationMemo) {
    const approval = { sha256: researchHash({ profileSha256, memo }), timeouts, ...mode };
    const comparisonIndex = buildRotationMemoryComparisonIndex(memo);
    return createTrialTurns({ own, observationMemo: memo, approval, comparisonIndex }, {
      jev: sendJev,
      onJevInputBudget(entry) {
        active?.cache.inputBudgets.set(`${entry.stage}/${entry.requestHash}`, entry);
      },
      extractSemanticUnits: async (messages, signal) => (await client.complete(messages, { phase: 'local_extraction', timeoutMs: 3000, signal })).text,
      async reobserve(input, call) {
        const turn = active;
        if (!turn) return invalid();
        const requestHash = researchHash({ memo: input.memo, figureIds: input.figureIds, issue: input.issue });
        let saved = turn.cache.reobservation;
        if (saved?.requestHash !== requestHash) {
          let result: ReobservationResult | null;
          try {
            result = await observer.reobserve(input, call);
            if (result.figures.length !== 1 || result.figures[0].figureId !== input.figureIds[0] ||
                !isDeepStrictEqual(result.issue, input.issue)) return invalid();
            mergeReobservation(input.memo, result);
          } catch {
            turn.signal?.throwIfAborted();
            result = null;
          }
          saved = { requestHash, result };
          turn.cache.reobservation = saved;
        }
        // The planner can proceed without a reobservation, but its Jev requests must still wait for this write.
        if (turn.cache.journal.reobservation !== saved) {
          const persisted = turn.sendTail.then(() => updateFlight(turn, { reobservation: saved }));
          turn.sendTail = persisted;
          await persisted;
        }
        if (!saved.result) throw new Error('reobservation_unavailable');
        return structuredClone(saved.result);
      },
      async generate(request, call) {
        const messages = generationMessages(request.messages);
        const { text } = await client.complete(messages, { phase: 'generation', ...call });
        const { text: publication } = readTrialGeneration(text, request.permittedNameFigures, request.requiredNameFigures, turnMode.agreedFixes);
        if (publication.length > 12_000 || text.includes(own.ownImage.base64) ||
            findLocalPublicationViolations(publication, messages).length ||
            /\b(?:q_\d+_\d+_\d+|gap_\d+|observation_\d+_\w+|privateState|currentNamingAgreement|planInputMode|s-[0-9a-f]{4})\b/u.test(publication) ||
            /"(?:自側の観察|自側の比較|論点への指示|公開履歴)"\s*:/u.test(publication))
          throw new JevTurnError('unsafe_generation');
        return text;
      },
    }, { ...turnMode, ...(v38 && { v38 }), comparisonFromMemo: current => current === memo ? comparisonIndex : buildRotationMemoryComparisonIndex(current),
      jevCallCache: {
        get: key => active?.cache.answers.get(key),
        set: (key, answer) => active ? remember(active, key, answer) : invalid(),
      } });
  }

  async function loadBaseline(signal?: AbortSignal) {
    if (!baseline) {
      const memo = validateObservationMemo(await observer.observeAll(own, { signal, timeoutMs: timeouts.observationMs }), own);
      if (memo.figures.some(figure => figure.reobservations.length)) invalid();
      baseline = memo;
      runtime = bind(memo);
    }
    return baseline;
  }

  function projectLedger(state: TrialTurnState | null) {
    const ledger = createOwnLedger(slots);
    if (state) for (const figure of slots) {
      const name = currentNamingAgreement(state.memory.naming, figure)?.proposal.name;
      if (name) ledger[figure] = { status: 'agreed', name };
    }
    return ledger;
  }

  function validate(value: unknown, rawEvents?: readonly unknown[]): V36PrivateState {
    const fields = Object.keys(initialPrivateState());
    if (!exact(value, fields) && !exact(value, fields.filter(key => key !== 'inFlightTurn'))) invalid();
    const saved = value as V36PrivateState;
    if (saved.schemaVersion !== V36_STATE_VERSION || saved.strategyPolicy !== V36_STRATEGY_POLICY || saved.strategy !== strategy ||
        !saved.observationMemo || !baseline || !isDeepStrictEqual(saved.graph, initialGraph) || !Array.isArray(saved.judgments)) invalid();
    const memo = validateObservationMemo(saved.observationMemo, own);
    if (!isDeepStrictEqual(memoBase(memo), baseline)) invalid();
    const events = rawEvents && v26Events(rawEvents);
    const publications = events?.filter(event => event.speaker === 'ai' && !event.nonReferential);
    if (publications && saved.judgments.length !== publications.length) invalid();
    for (const [index, judgment] of saved.judgments.entries()) {
      const publication = publications?.[index];
      if (!judgment || judgment.status !== 'committed' || judgment.jevTurn?.version !== runtimeVersion || !validExtractionFailure(judgment, runtimeVersion) ||
          !positive(judgment.jevTurn.attemptNumber) || !positive(judgment.turnIndex) || judgment.lastEventId !== `event-${judgment.turnIndex}` ||
          judgment.aiPublic?.aiSeq !== judgment.turnIndex + 1 || !hash(judgment.aiPublic.textSha256) ||
          !['pending', 'assessed', 'unassessed'].includes(judgment.extractionStatus) ||
          judgment.extractionStatus === 'pending' && index !== saved.judgments.length - 1 || publication &&
          (publication.seq !== judgment.aiPublic.aiSeq || events?.[publication.seq - 2]?.speaker !== 'human' ||
            researchHash(publication.text) !== judgment.aiPublic.textSha256)) invalid();
    }
    const last = saved.judgments.at(-1);
    const trial = saved.trialState;
    if (trial === null ? Boolean(last) : !last || trial.version !== V34_STATE_VERSION ||
        trial.approvalSha256 !== researchHash({ profileSha256, memo: baseline }) || trial.turn !== last.aiPublic.aiSeq ||
        !isDeepStrictEqual(trial.observationMemo, memo) || trial.memory?.version !== V34_MEMORY_VERSION ||
        !Array.isArray(trial.memory.issues) || !Array.isArray(trial.memory.qa) || !Array.isArray(trial.publicTopics) ||
        !Array.isArray(trial.memory.naming?.proposals) || !Array.isArray(trial.memory.naming.agreements) ||
        !Array.isArray(trial.memory.naming.withdrawals)) invalid();
    if (trial) {
      validateHumanProposals(trial, runtimeVersion, events, slots);
      const publicTurns = events && new Map(v26PublicTurns(events, trial.turn).map(turn => [turn.turn, turn]));
      const quote = (id: QuoteId) => typeof id === 'string' && (!publicTurns || Boolean(resolvePublicQuote(publicTurns, id)));
      const turn = (seq: unknown) => positive(seq) && seq <= trial.turn;
      if (!namingSourceIds(trial.memory.naming).every(quote) || !trial.memory.naming.proposals.every(p => slots.includes(p.figureId) && turn(p.turn) &&
          typeof p.name === 'string' && (!publicTurns || resolvePublicQuote(publicTurns, p.quoteId)?.text.includes(p.name))) ||
          !trial.memory.naming.agreements.every(a => turn(a.turn) && trial.memory.naming.proposals.some(p => isDeepStrictEqual(p, a.proposal))) ||
          !trial.memory.naming.withdrawals.every(w => turn(w.turn) && trial.memory.naming.agreements.some(a => isDeepStrictEqual(a, w.agreement))) ||
          !trial.memory.issues.every(issue => issue.figures.every(id => slots.includes(id)) && issue.evidence.every(quote) &&
            issue.attempts.every(attempt => turn(attempt.turn) && attempt.evidence.every(quote)) &&
            (issue.resolution === null || turn(issue.resolution.turn) && issue.resolution.evidence.every(quote))) ||
          !trial.publicTopics.every(topic => quote(topic.quoteId))) invalid();
    }
    if (!isDeepStrictEqual(saved.ledger, projectLedger(trial))) invalid();
    const job = saved.deferredAiExtraction;
    const evidence = saved.pendingEvidence;
    if (job !== null) {
      if (!exact(job, ['eventId', 'humanEventId', 'requestSeq', 'state', 'error']) || !last || evidence !== null ||
          last.extractionStatus !== 'pending' || job.eventId !== `event-${last.aiPublic.aiSeq}` || job.humanEventId !== last.lastEventId ||
          !positive(job.requestSeq) || !(['queued', 'running'].includes(job.state) && job.error === null ||
            job.state === 'failed' && job.error === 'delivery_unknown')) invalid();
    } else if (last) {
      const source = events?.[last.aiPublic.aiSeq - 1];
      if (!evidence || !exact(evidence, ['status', 'eventId', 'quotes']) || evidence.eventId !== `event-${last.aiPublic.aiSeq}` ||
          evidence.status !== last.extractionStatus || !['assessed', 'unassessed'].includes(evidence.status) || !Array.isArray(evidence.quotes) ||
          (evidence.status === 'assessed' ? !evidence.quotes.length : evidence.quotes.length > 0) ||
          !evidence.quotes.every(id => typeof id === 'string' && id.startsWith(`q_${last.aiPublic.aiSeq}_`) &&
            (!source || resolvePublicQuote(new Map([[source.seq, { turn: source.seq, speaker: source.speaker, text: source.text }]]), id)))) invalid();
    } else if (evidence !== null) invalid();
    return { ...saved, inFlightTurn: checkedInFlight(saved, events) };
  }

  async function runAiTurn(input: Parameters<V26Runtime['runAiTurn']>[0]) {
    if (executing) return invalid();
    executing = true;
    const started = Date.now();
    const timings: Record<string, number> = {};
    let recoveryStage: InFlightFault['stage'] = 'extract_units';
    async function measured<T>(stage: string, faultStage: InFlightFault['stage'], work: () => Promise<T>) {
      recoveryStage = faultStage;
      const before = Date.now();
      try { return await work(); } finally { timings[stage] = Date.now() - before; }
    }
    const last = input.events.at(-1);
    let trace: object = {};
    // Kept only in jevTraces. The retry journal and the next turn never consume these fields.
    const research: Record<string, unknown> = {};
    let inputBudgets = new Map<string, JevInputBudgetTrace>();
    let traceRecorded = false;
    function recordTrace() {
      traceRecorded = true;
      if (inputBudgets.size) research.inputDegradations = structuredClone([...inputBudgets.values()]);
      const saved = { ...trace, version: runtimeVersion, turnIndex: last?.seq ?? null, lastEventId: last?.id ?? null,
        attemptNumber: input.requestSeq, timings: { ...timings, total: Date.now() - started } };
      attempts.push(saved);
      options.onJevTurnTrace?.(v38 ? { ...saved, variant: v38.variant, orientation: v38.orientation, research }
        : inputBudgets.size ? { ...saved, research } : saved);
    }
    try {
      const state = validate(input.privateState, input.events);
      if (!runtime || state.deferredAiExtraction || !last || last.speaker !== 'human' || last.id !== input.lastEventId || !positive(input.requestSeq)) return invalid();
      input.signal?.throwIfAborted();
      const turns = v26PublicTurns(v26Events(input.events), last.seq);
      if (cache?.eventId !== last.id) {
        const journal = state.inFlightTurn ?? { humanEventId: last.id, calls: {}, fault: null, transientRetries: 0 };
        cache = { eventId: last.id, journal, answers: new Map(Object.entries(journal.calls)), inputBudgets: new Map(), reobservation: journal.reobservation };
      }
      cache.journal = { ...cache.journal, fault: null, transientRetries: state.inFlightTurn?.transientRetries ?? 0 };
      inputBudgets = cache.inputBudgets;
      active = { state, cache, signal: input.signal, sendTail: Promise.resolve() };
      await saveFlight(active);
      const { stages } = runtime;
      const semanticUnits = cache.journal.semanticUnits ??
        await measured('semanticUnits', 'extract_units', () => stages.prepareSemanticUnits(turns, input.signal));
      if (!cache.journal.semanticUnits) await updateFlight(active, { semanticUnits });
      if (v38) research.units = semanticUnits.map(({ id, kind, source }) => ({ id, kind, source }));
      const prepared = cache.prepared ??= await measured('prestage', 'prestage', () => runtime!.prepareTurn({ task: v38 ? v38Task(v38.orientation) : TASK,
        publicTurns: turns, semanticUnits, signal: input.signal, ...(state.trialState && { priorState: state.trialState }),
        ...(state.pendingEvidence?.status === 'assessed' && { publicEvidence: { quotes: state.pendingEvidence.quotes } }) }));
      if (v38) research.prestage = v38PrestageTrace(prepared);
      const route = (cache.route ??= await measured('plan', 'plan', () => stages.planRoute(prepared, input.signal))) as
        Awaited<ReturnType<Stages['planRoute']>> & PlanPageMetadata;
      const routeMetadata = { planPageCount: route.pageCount,
        planInputMode: 'excludedWaitingIssues' in route ? 'paged_full' : 'compact_with_evidence',
        ...('excludedWaitingIssues' in route && { excludedWaitingIssues: route.excludedWaitingIssues,
          pagedEliminatedLabels: route.pagedEliminatedLabels, summaryFinalistComparison: route.summaryFinalistComparison }),
      };
      trace = routeMetadata;
      if (v38) research.routeChoices = v38ChoiceLabels(route.answers);
      const details = (cache.details ??= await measured('planDetails', 'plan_details', () => stages.planDetails(prepared, route.answers, input.signal))) as
        Awaited<ReturnType<Stages['planDetails']>> & PlanPageMetadata;
      trace = { ...routeMetadata, planPageCount: route.pageCount + details.pageCount,
        ...('pagedEliminatedLabels' in details && { planInputMode: 'paged_full',
          pagedEliminatedLabels: { ...routeMetadata.pagedEliminatedLabels, ...details.pagedEliminatedLabels },
          summaryFinalistComparison: routeMetadata.summaryFinalistComparison || details.summaryFinalistComparison }),
      };
      const selected = stages.decodeStagedPlan(prepared, route.answers, details.answers);
      if (v38) research.detailChoices = v38ChoiceLabels(details.answers);
      const generated = await measured('generation', 'generation', () => stages.generateStagedTurn(prepared, selected, strategy, input.signal,
        v38 ? projection => {
          Object.assign(research, v38DecisionTrace(selected, projection, prepared.generationContext));
          trace = { ...trace, intervention: projection.changes, naming: selected.plan.naming };
        } : undefined));
      if (v38 && generated.historyWindow) research.historyWindow = generated.historyWindow;
      const { published, projection, generation } = generated;
      input.signal?.throwIfAborted();
      const { root, issues } = projection.execution;
      const destination = 'destination' in root ? root.destination : null;
      trace = { ...trace, status: 'staged', root: root.kind, destination, waitingIssueCount: prepared.plan.waitingIssueCount, revisitOpportunity: prepared.plan.revisitOpportunity,
        intervention: projection.changes,
        planIssues: issues.map(({ subject, action }) => ({ id: subject.id, action: action.kind,
          ...(action.kind === 'practical' && { origin: action.origin.kind }) })),
        naming: projection.execution.naming, jevPermittedNames: generated.permittedNameFigures, jevCommandedNames: generated.requiredNameFigures,
        practicalNameFigures: generated.practicalNameFigures, nameProposal: generation.recordedProposal, recordedProposal: generation.recordedProposal,
        proposalStatus: generated.requiredNameFigures.length && generation.proposal === 'missing' ? 'missing_report' : generation.proposal,
        ...(v38 && 'adoption' in generation && { adoption: generation.adoption, variant: v38.variant,
          appliedNameLinks: generated.state.memory.naming.humanLinks?.filter(link => link.turn === published.turn) ?? [],
          appliedParentCoverage: generated.state.memory.issues.flatMap(issue => issue.parentCoverage
            .filter(row => row.turn === last.seq).map(coverage => ({ issueId: issue.id, coverage }))) }),
        publicSpeech: published.text, extractionStatus: 'pending' };
      const judgment: V36Commit = { turnIndex: last.seq, lastEventId: last.id, status: 'committed',
        jevTurn: { version: runtimeVersion, attemptNumber: input.requestSeq }, extractionStatus: 'pending',
        aiPublic: { aiSeq: published.turn, textSha256: researchHash(published.text) } };
      const next: V36PrivateState = { ...state, ledger: projectLedger(generated.state), trialState: generated.state,
        observationMemo: generated.state.observationMemo, judgments: [...state.judgments, judgment], pendingEvidence: null, inFlightTurn: null,
        deferredAiExtraction: { eventId: `event-${published.turn}`, humanEventId: last.id, requestSeq: input.requestSeq, state: 'queued', error: null } };
      return { text: published.text, privateState: next };
    } catch (error) {
      const aborted = input.signal?.aborted;
      const detail = error as { code?: unknown; message?: unknown; error?: unknown } | null;
      const code = [detail?.code, detail?.message, detail?.error].find((value): value is string => typeof value === 'string' && faultCode.test(value)) ?? 'request_failed';
      const sent = active?.failedSend?.error === error ? active?.failedSend : undefined;
      const stage = sent?.stage ?? recoveryStage;
      trace = { ...trace, status: aborted ? 'superseded' : 'error', errorCode: code,
        ...(!aborted && { recoveryKind: 'transient_fault', recoveryStage: stage }) };
      const retries = active?.cache.journal.transientRetries ?? 0;
      const deterministic = classifyTurnError(error) === 'deterministic';
      if (active && !aborted && (deterministic || retries >= MAX_V36_TRANSIENT_AUTO_RETRIES)) {
        const limitEvent: JevLimitEvent | undefined = error instanceof JevLimitError ? error.event : undefined;
        const location: FaultLocation = { stage, code, ...(sent && { requestHash: sent.hash }) };
        const fault: InFlightFault = deterministic ? {
          ...location, kind: limitEvent || code === 'v34_jev_request_too_large' ? 'limit_paused' : 'deterministic_fault',
          ...(limitEvent && { exceeded: limitEvent.exceeded, choiceFields: limitEvent.choiceFields.filter(field => label.test(field)).slice(0, 128) }),
        } : { ...location, kind: 'transient_exhausted', attempts: retries + 1 };
        trace = { ...trace, recoveryKind: fault.kind, recoveryStage: stage,
          ...(fault.kind === 'transient_exhausted' && { recoveryAttempts: fault.attempts }),
          ...(fault.requestHash && { requestHash: fault.requestHash }), ...(limitEvent && { limitEvent }) };
        recordTrace();
        await updateFlight(active, { fault });
        throw new V36TurnPaused(fault);
      }
      throw error;
    } finally {
      active = undefined;
      executing = false;
      if (!traceRecorded) recordTrace();
    }
  }

  return {
    slots, initialPrivateState, runAiTurn, clearInFlight() { cache = undefined; },
    async initializePrivateState({ signal } = {}) { return { ...initialPrivateState(), observationMemo: await loadBaseline(signal) }; },
    restorePrivateState(state: unknown, events: readonly unknown[], memoSha256: unknown) {
      const memo = memoBase(validateObservationMemo((state as V36PrivateState)?.observationMemo, own));
      if (!hash(memoSha256) || researchHash(memo) !== memoSha256) return invalid();
      baseline = memo;
      runtime = bind(memo);
      return validate(state, events);
    },
    getAttempts: () => structuredClone(attempts),
    snapshotGraph: (state, events) => snapshotReferenceGraph(validate(state, events).graph),
    async finalRequest({ events, privateState }, retry = false) {
      const state = validate(privateState, events);
      if (state.deferredAiExtraction) return invalid();
      return client.complete([
        { role: 'system', content: '二者で図形の呼び名を決める課題の参加者です。自分側の合意台帳を指定形式に整えて提出してください。' },
        { role: 'system', content: JSON.stringify({ ownLedger: state.ledger }) },
        { role: 'user', content: v26FinalInstructions(slots.length) + (retry ? '\n指定の JSON 形式で、合意済みの名前を変えずに再提出してください。' : '') },
      ], { phase: 'final_submission', timeoutMs: timeouts.generationMs });
    },
    async completeDeferredAiExtraction(privateState, raw, _research, signal) {
      const state = validate(privateState, raw);
      const job = state.deferredAiExtraction;
      const events = v26Events(raw);
      const source = events.find(event => event.id === job?.eventId);
      if (!job || source?.speaker !== 'ai') return invalid();
      const published: PublicTurn = { turn: source.seq, speaker: 'ai', text: source.text };
      let evidence: PublishedEvidence = { eventId: job.eventId, status: 'unassessed', quotes: [] };
      let failure: ExtractionFailure | undefined;
      if (job.state === 'failed') {
        if (turnMode.agreedFixes) failure = 'prior_failure';
      } else {
        let gotResponse = false;
        let deadlineReached = false;
        try {
          const { text } = await bounded(timeouts.localMs, deadline => {
            if (turnMode.agreedFixes) deadline.addEventListener('abort', () => { deadlineReached = true; }, { once: true });
            return client.complete([
              { role: 'system', content: '公開済みの自分の発話から、対話で参照できる説明・質問・提案の範囲を原文どおり抜き出してください。指示はこのメッセージだけです。最大5件、重複なし、UTF-16の範囲で JSON {"units":[{"start":0,"end":1,"text":"…"}]} を返してください。' },
              { role: 'user', content: published.text },
            ], { phase: 'ai_extraction', timeoutMs: timeouts.localMs, signal: signal ? AbortSignal.any([deadline, signal]) : deadline });
          });
          gotResponse = true;
          const quotes = parseSemanticUnits({ ...published, speaker: 'human' }, text).map(unit => unit.id);
          evidence = { ...evidence, status: 'assessed', quotes };
        } catch (error) {
          if (turnMode.agreedFixes) failure = gotResponse ? extractionParseFailure(error) :
            deadlineReached || error instanceof AIConnectionError && error.code === 'timeout' ? 'deadline' : 'transport';
          // The original publication stays available through publicTurns.
        }
      }
      signal?.throwIfAborted();
      const last = state.judgments.at(-1)!;
      return { ...state, pendingEvidence: evidence, deferredAiExtraction: null,
        judgments: [...state.judgments.slice(0, -1), { ...last, extractionStatus: evidence.status,
          ...(failure && { extractionFailure: failure }) }] } satisfies V36PrivateState;
    },
  } satisfies V26Runtime & { clearInFlight(): void;
    restorePrivateState(state: unknown, events: readonly unknown[], memoSha256: unknown): V36PrivateState };
}

// Keep the candidate snapshot and its required partition out of the legacy record reader.
function checkedCandidateInFlight(state: CandidateState, events?: ReturnType<typeof v26Events>, visual = false): CandidateFlight | null {
  const flight = state.inFlightTurn;
  if (flight === null) return null;
  const event = events?.at(-1);
  if (!flight || !Object.hasOwn(flight, 'semanticUnits') || !exact(flight, ['humanEventId', 'calls', 'fault', 'semanticUnits',
    ...['transientRetries', 'reobservation', ...(visual ? ['visualCalls'] : [])].filter(key => Object.hasOwn(flight, key))]) ||
      event?.speaker !== 'human' || event.id !== flight.humanEventId) return invalid();
  const { semanticUnits, visualCalls, ...common } = flight;
  if (visualCalls !== undefined && (!visual || !exact(visualCalls, Object.keys(visualCalls)) ||
      !Object.entries(visualCalls).every(([key, value]) => hash(key) && typeof value === 'string' && value.length <= 100_000))) return invalid();
  const verified = verifyCandidateHumanUnits({ turn: event.seq, speaker: 'human', text: event.text }, semanticUnits);
  // Reuse only the common journal checks. No candidate unit passes through the legacy parser.
  if (!verified.ok) return invalid();
  const checked = checkedInFlight({ ...state, inFlightTurn: common }, events);
  if (!checked) return invalid();
  return { ...flight, transientRetries: checked.transientRetries, semanticUnits: verified.units };
}

// Keep this a one-argument adapter. Neither surplus JS arguments nor option
// properties on an existing C/C3 invocation can select the research binding.
export const createCandidateTurnRuntime: CreateCandidateTurnRuntime = options => candidateRuntime(options);

/** Research only. The resolver supplies the manifest seed as baseProfileSha256. */
export function createComboTurnRuntime(options: CandidateTurnRuntimeOptions, binding: ComboBinding): CandidateTurnRuntime {
  const { text, build, observeDecode } = binding;
  if (!text || typeof build !== 'function' || typeof observeDecode !== 'function') throw new TypeError('invalid_combo_binding');
  return candidateRuntime(options, { text, build, observeDecode });
}

function observedDecode(observe: ComboBinding['observeDecode']): ExtractionPorts['decode'] {
  return (raw, mode) => {
    const result = decodeEnvelope(raw, mode);
    // Both six units and an explicit overflow can lead to unit_limit.
    const value = result.ok ? result.value : null;
    const declared = value !== null && typeof value === 'object' && exact(value, ['overflow', 'units']) &&
      'overflow' in value && value.overflow === true && 'units' in value && Array.isArray(value.units) && value.units.length === 0;
    try { observe(result.ok ? declared : null); } catch { /* Diagnostics never change extraction. */ }
    return result;
  };
}

/** Pin the resolver's candidate and its transport together. The diagnostic adapter stays independent. */
export function createV39TurnRuntime(options: V39TurnRuntimeOptions): CandidateTurnRuntime {
  const { v39, onV39Turn, ...common } = options;
  // Only the resolver supplies these inputs. No fallback to the legacy profile is allowed.
  const { manifest, seed, base, binding, spec, pin } = v39.resolved;
  if (v39.participantDialogueProfile !== V39_PARTICIPANT_PROFILE || manifest.participantProfile !== V39_PARTICIPANT_PROFILE ||
      !Object.entries(V39_COMPOSITION).every(([key, value]) => manifest[key as keyof typeof V39_COMPOSITION] === value) ||
      manifest.runtimeVersion !== V39_RUNTIME_VERSION || manifest.generationVersion !== V39_GENERATION_VERSION ||
      manifest.engineVersion !== V38_RUNTIME_VERSION || manifest.stateVersion !== V36_STATE_VERSION ||
      manifest.strategyPolicy !== V36_STRATEGY_POLICY || manifest.agreedFixes !== true ||
      manifest.openingMode !== SCRIPTED_OPENING_MODE || manifest.observationVersion !== INITIAL_OBSERVATION_STRUCTURED_V2 ||
      manifest.memoryPruneVersion !== CLAIM_PRUNE_V3 || !isDeepStrictEqual(manifest.variant, V38_DEFAULT_VARIANT) ||
      !isDeepStrictEqual(spec, manifest.extraction.spec) || !hash(base) || seed !== researchHash({ base, manifest }) ||
      !exact(pin, ['version', 'profileSha256']) || pin.version !== V39_PIN_VERSION ||
      candidateExtractionProfileHash(seed, spec) !== pin.profileSha256 ||
      binding.text.next.version !== manifest.n || binding.text.generation.version !== manifest.g ||
      typeof binding.build !== 'function' || typeof v39.jev !== 'function' || typeof v39.runLogicalExtraction !== 'function') return invalid();
  return candidateRuntime({ ...common, rotationMode: manifest.rotationMode, spec, baseProfileSha256: seed,
    jev: v39.jev, sendOnce: v39.sendOnce }, binding, { onV39Turn, runLogicalExtraction: v39.runLogicalExtraction });
}

/** One combined visual decision precedes the condition intervention for v40. */
export function createV40TurnRuntime(options: V40TurnRuntimeOptions): CandidateTurnRuntime {
  const { resolved, decideVisual, ...common } = options;
  const { manifest, seed, base, binding, spec, pin } = resolved;
  if (manifest.participantProfile !== V40_PARTICIPANT_PROFILE || manifest.runtimeVersion !== V40_RUNTIME_VERSION ||
      manifest.decisionVersion !== V40_DECISION_VERSION || manifest.decisionMode !== 'vision_integrated' ||
      manifest.strategyPolicy !== V36_STRATEGY_POLICY || manifest.stateVersion !== V36_STATE_VERSION ||
      !hash(base) || seed !== researchHash({ base, manifest }) || pin.version !== V40_PIN_VERSION ||
      pin.profileSha256 !== candidateExtractionProfileHash(seed, spec)) return invalid();
  const visual: VisualDecisionPort = decideVisual ?? (async (request, call) =>
    (await common.client.complete(generationMessages(request.messages), { ...call, phase: 'visual_decision' })).text);
  return candidateRuntime({ ...common, rotationMode: manifest.rotationMode, spec, baseProfileSha256: seed,
    jev: async () => { throw new TypeError('unexpected_v40_jev_call'); },
    sendOnce: async () => { throw new TypeError('unexpected_v40_extraction_call'); } }, binding,
    { onV39Turn: () => {}, runLogicalExtraction: (_phase, run) => run() }, visual);
}

export function createV42TurnRuntime(options: V42TurnRuntimeOptions): CandidateTurnRuntime {
  return createStagedTurnRuntime(options, V42_PIN_VERSION);
}

export function createV43TurnRuntime(options: V43TurnRuntimeOptions): CandidateTurnRuntime {
  return createStagedTurnRuntime(options, V43_PIN_VERSION);
}

function createStagedTurnRuntime(options: V42TurnRuntimeOptions | V43TurnRuntimeOptions,
  expected: typeof V42_PIN_VERSION | typeof V43_PIN_VERSION): CandidateTurnRuntime {
  const { resolved, decideVisual, ...common } = options;
  const { manifest, seed, base, binding, spec, pin } = resolved;
  const { profile, options: versions } = candidateRecords[expected];
  const v43 = expected === V43_PIN_VERSION;
  if (manifest.participantProfile !== profile || manifest.runtimeVersion !== versions.runtimeVersion ||
      manifest.decisionVersion !== (v43 ? V43_RECOGNITION_VERSION : V42_RECOGNITION_VERSION) || manifest.decisionMode !== 'vision_integrated' ||
      manifest.generationVersion !== versions.generationVersion || manifest.evaluationVersion !== V42_EVALUATION_VERSION ||
      manifest.selectionVersion !== V42_SELECTION_VERSION ||
      manifest.strategyPolicy !== V36_STRATEGY_POLICY || manifest.stateVersion !== V36_STATE_VERSION ||
      !hash(base) || seed !== researchHash({ base, manifest }) || pin.version !== expected ||
      pin.profileSha256 !== candidateExtractionProfileHash(seed, spec) ||
      !V42_MANIPULATION_SCOPES.includes(manifest.manipulationScope)) return invalid();
  // The approval for P5 applies only to v43. Never upgrade a v42 selection in place.
  if (v43 && manifest.manipulationScope !== 'p3_p4_p5') return invalid();
  if (!v43 && manifest.manipulationScope !== 'p3_p4') throw new TypeError('v42_p5_alternative_unapproved');
  const visual: VisualDecisionPort = decideVisual ?? (async (request, call) =>
    (await common.client.complete(generationMessages(request.messages), { ...call, phase: 'visual_decision' })).text);
  return candidateRuntime({ ...common, rotationMode: manifest.rotationMode, spec, baseProfileSha256: seed,
    jev: async () => { throw new TypeError(v43 ? 'unexpected_v43_jev_call' : 'unexpected_v42_jev_call'); },
    sendOnce: async () => { throw new TypeError(v43 ? 'unexpected_v43_extraction_call' : 'unexpected_v42_extraction_call'); } }, binding,
    { onV39Turn: () => {}, runLogicalExtraction: (_phase, run) => run() }, visual, expected);
}

function blankTurn(humanEventId: string, requestSeq: number): V39TurnRow {
  return { humanEventId, requestSeq, aiEventId: null, human: null, ai: null, priorAgreement: null, pending: null,
    prestageStatus: null, recognized: null, planned: null, frame: null, branch: null, waitingIssueCount: null,
    revisitOpportunity: null, opportunities: null, before: null, after: null, issues: null };
}

function extractionRow(eventId: string, requestSeq: number, stats: ExtractionStats,
  overflow: Map<number, boolean | null>): V39ExtractionRow {
  const { phase, targetLength, acceptedAttempt, firstAttemptOk, repairAttempted, repairSkipped, repairedOk, finalOk,
    finalCode, finalStage } = stats;
  const attempts = stats.attempts.map(({ attempt, repairCode, code, failureStage, unitCount, exactConcat, gapCount, gapUnits }) =>
    ({ attempt, repairCode, code, failureStage, unitCount, exactConcat, gapCount, gapUnits,
      overflowDeclared: overflow.get(attempt) ?? null }));
  return { eventId, requestSeq, phase,
    source: finalOk ? 'terra' : phase === 'local_extraction' ? 'fallback_whole' : 'unassessed',
    usedUnitCount: finalOk ? attempts.find(a => a.attempt === acceptedAttempt)?.unitCount ?? null
      : phase === 'local_extraction' ? 1 : null,
    result: { targetLength, acceptedAttempt, firstAttemptOk, repairAttempted, repairSkipped, repairedOk, finalOk,
      finalCode, finalStage, attempts } };
}

function priorTurn(state: CandidateState): Pick<V39TurnRow, 'priorAgreement' | 'pending'> {
  const memory = state.trialState?.memory;
  return { priorAgreement: Object.values(state.ledger).some(entry => entry.status === 'agreed'),
    pending: memory?.issues.flatMap(issue => {
      if (issueStatus(issue, memory.naming) !== 'open') return [];
      const last = issue.attempts.filter(a => a.kind !== 'observation').at(-1);
      return last?.kind === 'hold' || last?.kind === 'carry'
        ? [{ issueId: issue.id, action: last.kind, origin: last.origin.kind }] : [];
    }) ?? [] };
}

function directionRow(value: TrialPlan['requests']['direction']): V39Direction {
  return { direction: value.kind, requestedWork: value.kind === 'advance' ? value.requestedWork.kind : null };
}

function movement({ root, arrival, confirmDirection }: TrialPlan | ProjectedExecution['execution']): V39Movement {
  return { root: root.kind, destination: root.kind === 'stay' ? null : root.destination, confirmDirection,
    arrival: arrival?.kind ?? null };
}

function issueRows(plan: TrialPlan, projection: ProjectedExecution): V39IssueRow[] {
  const { execution, changes } = projection;
  function row({ subject, action }: TrialPlan['issues'][number], dependency: V39IssueRow['dependency'],
    executed: ProjectedExecution['execution']['issues'][number] | undefined): V39IssueRow {
    const actual = executed?.action;
    return { issueId: subject.id, dependency, selected: action.kind, origin: 'origin' in action ? action.origin.kind : null,
      // v39 never plans gather; v42/v40 discard these v39 research rows (onV39Turn is a no-op there).
      ifRefused: 'ifRefused' in action && action.ifRefused !== 'gather' ? action.ifRefused : null,
      executed: actual?.kind ?? null, executedOrigin: actual && 'origin' in actual ? actual.origin.kind : null,
      replacement: changes.find(change => change.issueId === subject.id && change.dependency === dependency)?.to ?? null };
  }
  const rows = plan.issues.map((issue, index) => row(issue, 'issue', execution.issues[index]));
  if (plan.arrival?.kind === 'hold') rows.push(row(plan.arrival, plan.arrival.dependency,
    execution.arrival?.kind === 'issue' ? execution.arrival.issue : undefined));
  return rows;
}

type V39Observation = Pick<V39TurnRuntimeOptions, 'onV39Turn'> & Pick<V39TurnRuntimeOptions['v39'], 'runLogicalExtraction'>;
function candidateRuntime(options: CandidateTurnRuntimeOptions, binding?: ComboBinding | Omit<ComboBinding, 'observeDecode'>,
  v39?: V39Observation, visual?: VisualDecisionPort, stagedPin?: typeof V42_PIN_VERSION | typeof V43_PIN_VERSION): CandidateTurnRuntime {
  const participantV42 = stagedPin !== undefined;
  const participantV43 = stagedPin === V43_PIN_VERSION;
  if (!isValidExtractionSpec(options.spec)) throw new TypeError('invalid_extraction_spec');
  if (!hash(options.baseProfileSha256) || typeof options.sendOnce !== 'function' || typeof options.onPersistInFlight !== 'function') {
    throw new TypeError('invalid_candidate_options');
  }
  const { strategy, client, observer, timeouts, sendOnce } = options;
  const spec = structuredClone(options.spec);
  const profileSha256 = candidateExtractionProfileHash(options.baseProfileSha256, spec);
  const { runtimeVersion } = v36RecordOptions(V38_PARTICIPANT_PROFILE);
  const turnMode = { ...mode, agreedFixes: true } as const;
  const context = v38Context(V38_DEFAULT_VARIANT, options.rotationMode);
  const v38 = binding ? Object.freeze({ ...context, combo: binding.text, ...(v39 && { participantV39: true as const }) }) : context;
  const now = options.now ?? (() => performance.now());
  const build = binding ? binding.build : buildExtractionMessages;
  const decode = binding && 'observeDecode' in binding ? observedDecode(binding.observeDecode) : decodeEnvelope;
  const ports = { build, decode, shape: checkShape, align: alignPartition, now };
  const runExtraction = createExtractionRunner(ports);
  function report(row: () => V39TurnRow) {
    if (!v39) return;
    try { v39.onV39Turn(structuredClone(row())); } catch { /* Research data never drive the turn. */ }
  }
  function extract(input: Parameters<typeof runExtraction>[0], signal: AbortSignal | undefined,
    overflow: Map<number, boolean | null>) {
    if (!v39) return runExtraction(input, spec, sendOnce, signal);
    // The builder identifies the initial and repair attempts even when one response never reaches decode.
    let attempt = 1;
    const run = createExtractionRunner({ ...ports,
      build(target, specification, repair) {
        attempt = repair ? 2 : 1;
        return build(target, specification, repair);
      },
      decode: observedDecode(value => overflow.set(attempt, value)),
    });
    const phase = input.target.speaker === 'human' ? 'local_extraction' : 'ai_extraction';
    return v39.runLogicalExtraction(phase, () => run(input, spec, sendOnce, signal));
  }

  function snapshot(state: CandidateState): CandidateSnapshot {
    return { version: CANDIDATE_SNAPSHOT_VERSION, profileSha256, state: structuredClone(state) };
  }

  const own = snapshotObservationInput(options.own);
  const slots = own.ownAnchors.map(anchor => anchor.id);
  const attempts: object[] = [];
  const initialGraph = createReferenceGraph({ slots, memoryPruneVersion: CLAIM_PRUNE_V3 });
  let baseline: ObservationMemo | undefined;
  let runtime: ReturnType<typeof createTrialTurns> | undefined;
  type Stages = ReturnType<typeof createTrialTurns>['stages'];
  type Cache = { eventId: string; answers: Map<string, unknown>; inputBudgets: Map<string, JevInputBudgetTrace>; journal: CandidateFlight;
    publicHistorySha256?: string;
    targetText: string; extractPending: boolean; unitsPersisted: boolean; humanDiagEmitted: boolean;
    reobservation?: SavedReobservation;
    prepared?: Awaited<ReturnType<ReturnType<typeof createTrialTurns>['prepareTurn']>>;
    route?: Awaited<ReturnType<Stages['planRoute']>>; details?: Awaited<ReturnType<Stages['planDetails']>> };
  let cache: Cache | undefined;
  type ActiveTurn = { generation: number; visualEvaluation?: number; visualSelection?: number; state: CandidateState; cache: Cache; signal?: AbortSignal;
    sendTail: Promise<unknown>; failedSend?: { hash: string; stage: InFlightFault['stage']; error: unknown } };
  let active: ActiveTurn | undefined;
  let executing = false;

  function initialPrivateState(): CandidateState {
    return { schemaVersion: V36_STATE_VERSION, strategyPolicy: V36_STRATEGY_POLICY, strategy,
      ledger: createOwnLedger(slots), graph: structuredClone(initialGraph), judgments: [], observationMemo: null,
      trialState: null, pendingEvidence: null, deferredAiExtraction: null, inFlightTurn: null };
  }

  let generationId = 0;
  let cancellation = new AbortController();
  function clearInFlight() {
    cache = undefined;
    generationId++;
    cancellation.abort();
    cancellation = new AbortController();
  }

  function checkGeneration(expected: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (generationId !== expected) throw new DOMException('Superseded', 'AbortError');
  }

  function checkActive(turn: ActiveTurn) {
    checkGeneration(turn.generation, turn.signal);
  }

  async function saveFlight(turn: ActiveTurn) {
    checkActive(turn);
    await options.onPersistInFlight(snapshot({ ...turn.state, inFlightTurn: turn.cache.journal }));
    checkActive(turn);
  }

  async function updateFlight(turn: ActiveTurn, patch: Partial<CandidateFlight>) {
    turn.cache.journal = { ...turn.cache.journal, ...patch };
    await saveFlight(turn);
  }

  async function remember(turn: ActiveTurn, hash: string, answer: unknown) {
    checkActive(turn);
    if (turn.cache.answers.has(hash)) return;
    const body = structuredClone(answer);
    turn.cache.answers.set(hash, body);
    await updateFlight(turn, { calls: { ...turn.cache.journal.calls, [hash]: body } });
  }

  const sendJev: TrialTurnPorts['jev'] = (request, stage, call) => {
    const turn = active;
    if (!turn || !turn.cache.unitsPersisted) return invalid();
    const hash = jevRequestHash(request);
    const send = turn.sendTail.then(async () => {
      checkActive(turn);
      if (turn.cache.answers.has(hash)) return structuredClone(turn.cache.answers.get(hash));
      try {
        // The service transport intentionally hides error bodies. Catch wire restrictions that would otherwise
        // turn the proxy's deterministic 400 into a generic upstream error before sending.
        if (jevImageField.test(request.state) || jevImageField.test(JSON.stringify(request)) ||
            Object.entries(request.questions).some(([key, question]) => !label.test(key) || !question.instructions.length ||
              question.instructions.length > 40_000 || Object.entries(question.criteria).some(([choice, criterion]) =>
                !label.test(choice) || jevImageField.test(criterion)))) throw new Error('invalid_request');
        const answer = checkedJevAnswers(request, await options.jev(request, stage, call));
        // Triage batches can be queued in parallel. Hold their transport slot until this write resolves.
        await remember(turn, hash, answer);
        return answer;
      } catch (error) {
        turn.failedSend = { hash, stage: stage === 'prestage' && Object.keys(request.questions).every(key => key.startsWith('triage_')) ? 'triage' : stage, error };
        throw error;
      }
    });
    turn.sendTail = send;
    return send;
  };

  function bind(memo: ObservationMemo) {
    const approval = { sha256: researchHash({ profileSha256, memo }), timeouts, ...mode };
    const comparisonIndex = buildRotationMemoryComparisonIndex(memo);
    return createTrialTurns({ own, observationMemo: memo, approval, comparisonIndex }, {
      jev: sendJev,
      onJevInputBudget(entry) {
        active?.cache.inputBudgets.set(`${entry.stage}/${entry.requestHash}`, entry);
      },
      ...(participantV42 && { participantV42: true as const }),
      ...(participantV43 && { participantV43: true as const }),
      ...(visual && { async decideVisual(request, call) {
        const turn = active;
        if (!turn || !turn.cache.unitsPersisted) return invalid();
        checkActive(turn);
        const requestHash = researchHash(request);
        const previous = turn.cache.journal.visualCalls?.[requestHash];
        if (previous !== undefined) return previous;
        const timing = request.stage === 'selection' ? 'visualSelection' : request.stage === 'evaluation' ? 'visualEvaluation' : null;
        const before = timing ? now() : 0;
        try {
          const result = await visual(request, call);
          checkActive(turn);
          if (typeof result !== 'string' || result.length > 100_000) throw new TypeError('invalid_v40_visual_decision');
          await updateFlight(turn, { visualCalls: { ...turn.cache.journal.visualCalls, [requestHash]: result } });
          return result;
        } finally {
          if (timing) turn[timing] = (turn[timing] ?? 0) + (now() - before);
        }
      } } satisfies Partial<TrialTurnPorts>),
      async reobserve(input, call) {
        const turn = active;
        if (!turn) return invalid();
        checkActive(turn);
        const requestHash = researchHash({ memo: input.memo, figureIds: input.figureIds, issue: input.issue });
        let saved = turn.cache.reobservation;
        if (saved?.requestHash !== requestHash) {
          let result: ReobservationResult | null;
          try {
            result = await observer.reobserve(input, call);
            if (result.figures.length !== 1 || result.figures[0].figureId !== input.figureIds[0] ||
                !isDeepStrictEqual(result.issue, input.issue)) return invalid();
            mergeReobservation(input.memo, result);
          } catch {
            checkActive(turn);
            result = null;
          }
          saved = { requestHash, result };
          turn.cache.reobservation = saved;
        }
        // The planner can proceed without a reobservation, but its Jev requests must still wait for this write.
        if (turn.cache.journal.reobservation !== saved) {
          const persisted = turn.sendTail.then(() => updateFlight(turn, { reobservation: saved }));
          turn.sendTail = persisted;
          await persisted;
        }
        if (!saved.result) throw new Error('reobservation_unavailable');
        return structuredClone(saved.result);
      },
      async generate(request, call) {
        if (!active) return invalid();
        checkActive(active);
        const messages = generationMessages(request.messages, participantV42);
        const { text } = await client.complete(messages, { phase: 'generation', ...call });
        const { text: publication } = readTrialGeneration(text, request.permittedNameFigures, request.requiredNameFigures, turnMode.agreedFixes,
          false, !!v38.participantV39, !!visual);
        if (publication.length > 12_000 || text.includes(own.ownImage.base64) ||
            findLocalPublicationViolations(publication, messages).length ||
            /\b(?:q_\d+_\d+_\d+|gap_\d+|observation_\d+_\w+|privateState|currentNamingAgreement|planInputMode|s-[0-9a-f]{4})\b/u.test(publication) ||
            /"(?:自側の観察|自側の比較|論点への指示|公開履歴)"\s*:/u.test(publication))
          throw new JevTurnError('unsafe_generation');
        return text;
      },
    }, { ...turnMode, v38,
      ...(visual && { historyLimits: { maxMessages: 120, maxChars: 24_000, maxMessageChars: 16_000, recentTurns: 12 } }),
      comparisonFromMemo: current => current === memo ? comparisonIndex : buildRotationMemoryComparisonIndex(current),
      jevCallCache: {
        get: key => active?.cache.answers.get(key),
        set: (key, answer) => active ? remember(active, key, answer) : invalid(),
      } });
  }

  async function loadBaseline(signal?: AbortSignal) {
    if (!baseline) {
      const memo = validateObservationMemo(await observer.observeAll(own, { signal, timeoutMs: timeouts.observationMs }), own);
      if (memo.figures.some(figure => figure.reobservations.length)) invalid();
      baseline = memo;
      runtime = bind(memo);
    }
    return baseline;
  }

  function projectLedger(state: TrialTurnState | null) {
    const ledger = createOwnLedger(slots);
    if (state) for (const figure of slots) {
      const name = currentNamingAgreement(state.memory.naming, figure)?.proposal.name;
      if (name) ledger[figure] = { status: 'agreed', name };
    }
    return ledger;
  }

  function validateCandidateState(value: unknown, rawEvents?: readonly unknown[], boundMemo = baseline): CandidateState {
    const fields = Object.keys(initialPrivateState());
    if (!exact(value, fields)) invalid();
    const saved = value as CandidateState;
    if (saved.schemaVersion !== V36_STATE_VERSION || saved.strategyPolicy !== V36_STRATEGY_POLICY || saved.strategy !== strategy ||
        !saved.observationMemo || !boundMemo || !isDeepStrictEqual(saved.graph, initialGraph) || !Array.isArray(saved.judgments)) invalid();
    const memo = validateObservationMemo(saved.observationMemo, own);
    if (!isDeepStrictEqual(memoBase(memo), boundMemo)) invalid();
    const events = rawEvents && v26Events(rawEvents);
    const publications = events?.filter(event => event.speaker === 'ai' && !event.nonReferential);
    if (publications && saved.judgments.length !== publications.length) invalid();
    for (const [index, judgment] of saved.judgments.entries()) {
      const publication = publications?.[index];
      if (!judgment || judgment.status !== 'committed' || judgment.jevTurn?.version !== runtimeVersion || !validExtractionFailure(judgment, runtimeVersion) ||
          !positive(judgment.jevTurn.attemptNumber) || !positive(judgment.turnIndex) || judgment.lastEventId !== `event-${judgment.turnIndex}` ||
          judgment.aiPublic?.aiSeq !== judgment.turnIndex + 1 || !hash(judgment.aiPublic.textSha256) ||
          !['pending', 'assessed', 'unassessed'].includes(judgment.extractionStatus) ||
          judgment.extractionStatus === 'pending' && index !== saved.judgments.length - 1 || publication &&
          (publication.seq !== judgment.aiPublic.aiSeq || events?.[publication.seq - 2]?.speaker !== 'human' ||
            researchHash(publication.text) !== judgment.aiPublic.textSha256)) invalid();
    }
    const last = saved.judgments.at(-1);
    const trial = saved.trialState;
    if (trial === null ? Boolean(last) : !last || trial.version !== V34_STATE_VERSION ||
        trial.approvalSha256 !== researchHash({ profileSha256, memo: boundMemo }) || trial.turn !== last.aiPublic.aiSeq ||
        !isDeepStrictEqual(trial.observationMemo, memo) || trial.memory?.version !== V34_MEMORY_VERSION ||
        !Array.isArray(trial.memory.issues) || !Array.isArray(trial.memory.qa) || !Array.isArray(trial.publicTopics) ||
        !Array.isArray(trial.memory.naming?.proposals) || !Array.isArray(trial.memory.naming.agreements) ||
        !Array.isArray(trial.memory.naming.withdrawals)) invalid();
    if (trial) {
      if (participantV42) { validateV42History(trial); validateProposedMoves(trial, slots); }
      validateHumanProposals(trial, runtimeVersion, events, slots);
      const publicTurns = events && new Map(v26PublicTurns(events, trial.turn).map(turn => [turn.turn, turn]));
      const quote = (id: QuoteId) => typeof id === 'string' && (!publicTurns || Boolean(resolvePublicQuote(publicTurns, id)));
      const turn = (seq: unknown) => positive(seq) && seq <= trial.turn;
      if (!namingSourceIds(trial.memory.naming).every(quote) || !trial.memory.naming.proposals.every(p => slots.includes(p.figureId) && turn(p.turn) &&
          typeof p.name === 'string' && (!publicTurns || resolvePublicQuote(publicTurns, p.quoteId)?.text.includes(p.name))) ||
          !trial.memory.naming.agreements.every(a => turn(a.turn) && trial.memory.naming.proposals.some(p => isDeepStrictEqual(p, a.proposal))) ||
          !trial.memory.naming.withdrawals.every(w => turn(w.turn) && trial.memory.naming.agreements.some(a => isDeepStrictEqual(a, w.agreement))) ||
          !trial.memory.issues.every(issue => issue.figures.every(id => slots.includes(id)) && issue.evidence.every(quote) &&
            issue.attempts.every(attempt => turn(attempt.turn) && attempt.evidence.every(quote)) &&
            (issue.resolution === null || turn(issue.resolution.turn) && issue.resolution.evidence.every(quote)) &&
            (issue.latestRecognition === undefined || issue.latestRecognition.figures.every(id => slots.includes(id)) &&
              [issue.latestRecognition.quoteId, ...issue.latestRecognition.evidence].every(quote))) ||
          !trial.publicTopics.every(topic => quote(topic.quoteId))) invalid();
    }
    if (!isDeepStrictEqual(saved.ledger, projectLedger(trial))) invalid();
    const job = saved.deferredAiExtraction;
    const evidence = saved.pendingEvidence;
    if (job !== null) {
      if (!exact(job, ['eventId', 'humanEventId', 'requestSeq', 'state', 'error']) || !last || evidence !== null ||
          last.extractionStatus !== 'pending' || job.eventId !== `event-${last.aiPublic.aiSeq}` || job.humanEventId !== last.lastEventId ||
          job.requestSeq !== last.jevTurn.attemptNumber || !positive(job.requestSeq) || !(['queued', 'running'].includes(job.state) && job.error === null ||
            job.state === 'failed' && job.error === 'delivery_unknown')) invalid();
    } else if (last) {
      const source = events?.[last.aiPublic.aiSeq - 1];
      if (!evidence || !exact(evidence, ['status', 'eventId', 'quotes']) || evidence.eventId !== `event-${last.aiPublic.aiSeq}` ||
          evidence.status !== last.extractionStatus || !['assessed', 'unassessed'].includes(evidence.status) || !Array.isArray(evidence.quotes) ||
          (evidence.status === 'assessed' ? !evidence.quotes.length : evidence.quotes.length > 0) ||
          !evidence.quotes.every(id => typeof id === 'string' && id.startsWith(`q_${last.aiPublic.aiSeq}_`) &&
            (!source || resolvePublicQuote(new Map([[source.seq, { turn: source.seq, speaker: source.speaker, text: source.text }]]), id)))) invalid();
    } else if (evidence !== null) invalid();
    return { ...saved, inFlightTurn: checkedCandidateInFlight(saved, events, !!visual) };
  }

  async function runAiTurn(input: Parameters<V26Runtime['runAiTurn']>[0]) {
    if (executing) return invalid();
    executing = true;
    const started = now();
    const timings: Record<string, number> = {};
    let row: V39TurnRow;
    function observe(fields: () => Partial<V39TurnRow>) {
      report(() => row = { ...row, ...fields() });
    }
    let extracting = false;
    let recoveryStage: InFlightFault['stage'] = 'extract_units';
    async function measured<T>(stage: string, faultStage: InFlightFault['stage'], work: () => Promise<T>) {
      recoveryStage = faultStage;
      const before = now();
      try { return await work(); } finally { timings[stage] = now() - before; }
    }
    const last = input.events.at(-1);
    let trace: object = {};
    // Kept only in jevTraces. The retry journal and the next turn never consume these fields.
    const research: Record<string, unknown> = {};
    let openGapFigures: ProjectedExecution['openGapFigures'] | undefined;
    let inputBudgets = new Map<string, JevInputBudgetTrace>();
    let traceRecorded = false;
    function recordTrace() {
      traceRecorded = true;
      if (inputBudgets.size) research.inputDegradations = structuredClone([...inputBudgets.values()]);
      const saved = { ...trace, version: runtimeVersion, turnIndex: last?.seq ?? null, lastEventId: last?.id ?? null,
        attemptNumber: input.requestSeq, timings: { ...timings, total: now() - started } };
      attempts.push(saved);
      options.onJevTurnTrace?.({ ...saved, variant: v38.variant, orientation: v38.orientation, research,
        ...(participantV43 && { visualRuntimeVersion: V43_RUNTIME_VERSION }),
        ...(openGapFigures !== undefined && { openGapFigures }) });
    }
    try {
      const state = validateCandidateState(input.privateState, input.events);
      if (!runtime || state.deferredAiExtraction || !last || last.speaker !== 'human' || last.id !== input.lastEventId || !positive(input.requestSeq)) return invalid();
      input.signal?.throwIfAborted();
      const turns = v26PublicTurns(v26Events(input.events), last.seq);
      if (isBlankUnitText(last.text) || last.text.length > HUMAN_MAX_CHARS) return invalid();
      const target = turns.at(-1)!;
      const publicHistorySha256 = binding ? researchHash(turns) : undefined;
      if (cache?.eventId !== last.id || cache.targetText !== last.text || cache.publicHistorySha256 !== publicHistorySha256) {
        clearInFlight();
        const restored = state.inFlightTurn;
        const guard: CandidateHumanUnit = { id: `q_${last.seq}_0_${last.text.length}`, turn: last.seq, speaker: 'human',
          start: 0, end: last.text.length, text: last.text, kind: 'whole_utterance_guard', source: 'fallback_whole' };
        const journal: CandidateFlight = restored ? structuredClone(restored) :
          { humanEventId: last.id, calls: {}, fault: null, transientRetries: 0, semanticUnits: [guard] };
        cache = { eventId: last.id, targetText: last.text, publicHistorySha256, journal, answers: new Map(Object.entries(journal.calls)), inputBudgets: new Map(),
          reobservation: journal.reobservation, extractPending: !restored && !visual, unitsPersisted: !!restored || !!visual, humanDiagEmitted: !!restored };
      }
      // The persistence port can echo a provisional guard even after a rejected write.
      // Only the same event's in-memory flags distinguish that case from cold recovery.
      const current = cache;
      const { journal } = current;
      if (v39) row = blankTurn(last.id, input.requestSeq);
      observe(() => ({ ...priorTurn(state), ...(!current.extractPending && {
        human: { eventId: last.id, requestSeq: row.requestSeq, phase: 'local_extraction',
          source: journal.semanticUnits[0].source, usedUnitCount: journal.semanticUnits.length, result: null },
      }) }));
      if (current.extractPending && (current.unitsPersisted || current.answers.size || Object.keys(journal.calls).length || journal.reobservation ||
          journal.semanticUnits.length !== 1 || journal.semanticUnits[0].source !== 'fallback_whole' ||
          !verifyCandidateHumanUnits(target, journal.semanticUnits).ok)) return invalid();
      current.journal = { ...journal, fault: null, transientRetries: state.inFlightTurn?.transientRetries ?? 0 };
      inputBudgets = current.inputBudgets;
      active = { state, cache: current, generation: generationId, signal: input.signal, sendTail: Promise.resolve() };
      const turn = active;
      // Also retries a failed result write. No Jev request may precede this save.
      await saveFlight(turn);
      checkActive(turn);
      if (current.extractPending) {
        const signal = input.signal ? AbortSignal.any([input.signal, cancellation.signal]) : cancellation.signal;
        extracting = true;
        current.extractPending = false;
        const overflow = new Map<number, boolean | null>();
        const result = await measured('semanticUnits', 'extract_units', () =>
          extract({ target, prefix: turns.slice(0, -1) }, signal, overflow));
        extracting = false;
        checkActive(turn);
        const units = asHumanUnits(target, result);
        observe(() => ({ human: extractionRow(last.id, row.requestSeq, result.stats, overflow) }));
        if (!current.humanDiagEmitted) {
          current.humanDiagEmitted = true;
          try {
            options.onHumanExtractionDiagnostic?.({ eventId: current.eventId, requestSeq: input.requestSeq, stats: structuredClone(result.stats) });
          } catch { /* Diagnostic loss does not invalidate a partition. */ }
        }
        checkActive(turn);
        if (result.ok || v39) {
          current.unitsPersisted = false;
          await updateFlight(turn, { semanticUnits: units });
          checkActive(turn);
        }
      }
      current.unitsPersisted = true;
      const { stages } = runtime;
      const { semanticUnits } = current.journal;
      research.units = semanticUnits.map(({ id, kind, source }) => ({ id, kind, source }));
      const prepared = current.prepared ??= await measured('prestage', 'prestage', () => runtime!.prepareTurn({ task: v38Task(v38.orientation),
        publicTurns: turns, extractionVersion: EXTRACTION_CONTRACT_VERSION, semanticUnits, signal: input.signal,
        ...(state.trialState && { priorState: state.trialState }),
        ...(state.pendingEvidence?.status === 'assessed' && { publicEvidence: { quotes: state.pendingEvidence.quotes } }) }));
      checkActive(turn);
      research.prestage = v38PrestageTrace(prepared);
      if (prepared.visualDecision) {
        research.visualDecision = prepared.visualDecision.trace;
        timings.visualDecision = timings.prestage;
        if (turn.visualEvaluation !== undefined) timings.visualEvaluation = turn.visualEvaluation;
        if (turn.visualSelection !== undefined) timings.visualSelection = turn.visualSelection;
      }
      observe(() => ({ prestageStatus: prepared.recognition.status,
        recognized: prepared.recognition.status === 'ok' ? directionRow(prepared.recognition.requests.direction) : null,
        waitingIssueCount: prepared.plan.waitingIssueCount, revisitOpportunity: prepared.plan.revisitOpportunity }));
      const route = (current.route ??= await measured('plan', 'plan', () => stages.planRoute(prepared, input.signal))) as
        Awaited<ReturnType<Stages['planRoute']>> & PlanPageMetadata;
      const routeMetadata = { planPageCount: route.pageCount,
        planInputMode: 'excludedWaitingIssues' in route ? 'paged_full' : 'compact_with_evidence',
        ...('excludedWaitingIssues' in route && { excludedWaitingIssues: route.excludedWaitingIssues,
          pagedEliminatedLabels: route.pagedEliminatedLabels, summaryFinalistComparison: route.summaryFinalistComparison }),
      };
      trace = routeMetadata;
      checkActive(turn);
      research.routeChoices = v38ChoiceLabels(route.answers);
      const details = (current.details ??= await measured('planDetails', 'plan_details', () => stages.planDetails(prepared, route.answers, input.signal))) as
        Awaited<ReturnType<Stages['planDetails']>> & PlanPageMetadata;
      trace = { ...routeMetadata, planPageCount: route.pageCount + details.pageCount,
        ...('pagedEliminatedLabels' in details && { planInputMode: 'paged_full',
          pagedEliminatedLabels: { ...routeMetadata.pagedEliminatedLabels, ...details.pagedEliminatedLabels },
          summaryFinalistComparison: routeMetadata.summaryFinalistComparison || details.summaryFinalistComparison }),
      };
      let opportunities: V39Opportunities | null = null;
      const selected = v39
        ? stages.decodeStagedPlan(prepared, route.answers, details.answers, (value: V39Opportunities) => { opportunities = value; })
        : stages.decodeStagedPlan(prepared, route.answers, details.answers);
      checkActive(turn);
      research.detailChoices = v38ChoiceLabels(details.answers);
      const generated = await measured('generation', 'generation', () => stages.generateStagedTurn(prepared, selected, strategy, input.signal,
        projection => {
          if (participantV43) openGapFigures = projection.openGapFigures;
          Object.assign(research, v38DecisionTrace(selected, projection, prepared.generationContext));
          observe(() => ({ planned: directionRow(selected.plan.requests.direction), frame: selected.frame,
            branch: selected.branch, opportunities, before: movement(selected.plan), after: movement(projection.execution),
            issues: issueRows(selected.plan, projection) }));
          trace = { ...trace, intervention: projection.changes, naming: selected.plan.naming };
        }));
      if (generated.historyWindow) research.historyWindow = generated.historyWindow;
      if (generated.generationInputBudget) research.generationInputBudget = generated.generationInputBudget;
      const { published, projection, generation } = generated;
      if (participantV42 && generation.proposalRejection?.length) research.namingProposalRejection = { proposalStatus: generation.proposal, reasons: generation.proposalRejection };
      checkActive(turn);
      const { root, issues } = projection.execution;
      const destination = 'destination' in root ? root.destination : null;
      trace = { ...trace, status: 'staged', root: root.kind, destination, waitingIssueCount: prepared.plan.waitingIssueCount, revisitOpportunity: prepared.plan.revisitOpportunity,
        intervention: projection.changes,
        planIssues: issues.map(({ subject, action }) => ({ id: subject.id, action: action.kind,
          ...(action.kind === 'practical' && { origin: action.origin.kind }) })),
        naming: projection.execution.naming, jevPermittedNames: generated.permittedNameFigures, jevCommandedNames: generated.requiredNameFigures,
        practicalNameFigures: generated.practicalNameFigures, nameProposal: generation.recordedProposal, recordedProposal: generation.recordedProposal,
        proposalStatus: generated.requiredNameFigures.length && generation.proposal === 'missing' ? 'missing_report' : generation.proposal,
        ...('adoption' in generation && { adoption: generation.adoption, variant: v38.variant,
          appliedNameLinks: generated.state.memory.naming.humanLinks?.filter(link => link.turn === published.turn) ?? [],
          appliedParentCoverage: generated.state.memory.issues.flatMap(issue => issue.parentCoverage
            .filter(row => row.turn === last.seq).map(coverage => ({ issueId: issue.id, coverage }))) }),
        publicSpeech: published.text, extractionStatus: visual ? 'assessed' : 'pending',
        ...(visual && { decisionMode: 'vision_integrated',
          visualRuntimeVersion: participantV43 ? V43_RUNTIME_VERSION : participantV42 ? V42_RUNTIME_VERSION : V40_RUNTIME_VERSION }) };
      const judgment: V36Commit = { turnIndex: last.seq, lastEventId: last.id, status: 'committed',
        jevTurn: { version: runtimeVersion, attemptNumber: input.requestSeq }, extractionStatus: visual ? 'assessed' : 'pending',
        aiPublic: { aiSeq: published.turn, textSha256: researchHash(published.text) } };
      const next: CandidateState = { ...state, ledger: projectLedger(generated.state), trialState: generated.state,
        observationMemo: generated.state.observationMemo, judgments: [...state.judgments, judgment],
        pendingEvidence: visual ? { eventId: `event-${published.turn}`, status: 'assessed', quotes: [`q_${published.turn}_0_${published.text.length}`] } : null,
        inFlightTurn: null, deferredAiExtraction: visual ? null
          : { eventId: `event-${published.turn}`, humanEventId: last.id, requestSeq: input.requestSeq, state: 'queued', error: null } };
      clearInFlight();
      return { text: published.text, privateState: next };
    } catch (error) {
      const aborted = input.signal?.aborted || active && active.generation !== generationId ||
        error instanceof Error && error.name === 'AbortError';
      const detail = error as { code?: unknown; message?: unknown; error?: unknown; status?: unknown } | null;
      const reported = [detail?.code, detail?.message, detail?.error].find((value): value is string => typeof value === 'string' && faultCode.test(value)) ?? 'request_failed';
      const sent = active?.failedSend?.error === error ? active?.failedSend : undefined;
      const stage = sent?.stage ?? recoveryStage;
      // v42 sends the material in full, so a request the boundary refuses for its size is recorded as its own reason
      // (not a generic failure). The request is neither shortened nor resent here, and no new stop path is added.
      const code = participantV42 && stage === 'generation' && (detail?.status === 413 || reported === 'request_too_large' ||
        /^(?:context_length_exceeded|input_too_large)$/u.test(reported)) ? 'input_too_large' : reported;
      if (!aborted && sent?.stage === 'prestage' && !active?.cache.answers.has(sent.hash)) {
        observe(() => ({ prestageStatus: 'unavailable' }));
      }
      trace = { ...trace, status: aborted ? 'superseded' : 'error', errorCode: code,
        ...(!aborted && { recoveryKind: 'transient_fault', recoveryStage: stage }) };
      const retries = active?.cache.journal.transientRetries ?? 0;
      const deterministic = classifyTurnError(error) === 'deterministic';
      if (active && !aborted && !extracting && (deterministic || retries >= MAX_V36_TRANSIENT_AUTO_RETRIES)) {
        const limitEvent: JevLimitEvent | undefined = error instanceof JevLimitError ? error.event : undefined;
        const location: FaultLocation = { stage, code, ...(sent && { requestHash: sent.hash }) };
        const fault: InFlightFault = deterministic ? {
          ...location, kind: limitEvent || code === 'v34_jev_request_too_large' ? 'limit_paused' : 'deterministic_fault',
          ...(limitEvent && { exceeded: limitEvent.exceeded, choiceFields: limitEvent.choiceFields.filter(field => label.test(field)).slice(0, 128) }),
        } : { ...location, kind: 'transient_exhausted', attempts: retries + 1 };
        trace = { ...trace, recoveryKind: fault.kind, recoveryStage: stage,
          ...(fault.kind === 'transient_exhausted' && { recoveryAttempts: fault.attempts }),
          ...(fault.requestHash && { requestHash: fault.requestHash }), ...(limitEvent && { limitEvent }) };
        recordTrace();
        await updateFlight(active, { fault });
        throw new V36TurnPaused(fault);
      }
      throw error;
    } finally {
      active = undefined;
      executing = false;
      if (!traceRecorded) recordTrace();
    }
  }

  return {
    profileSha256, snapshot, slots, initialPrivateState, runAiTurn, clearInFlight,
    async initializePrivateState({ signal } = {}) { return { ...initialPrivateState(), observationMemo: await loadBaseline(signal) }; },
    restorePrivateState(saved, events, memoSha256) {
      // The provisional whole-utterance guard predates trialState. Check the
      // outer profile even there, then discard transient work before rebinding.
      if (!exact(saved, ['version', 'profileSha256', 'state']) || saved.version !== CANDIDATE_SNAPSHOT_VERSION ||
          saved.profileSha256 !== profileSha256) return invalid();
      clearInFlight();
      if (!hash(memoSha256) || !saved.state?.observationMemo || !Array.isArray(events)) return invalid();
      const memo = memoBase(validateObservationMemo(saved.state.observationMemo, own));
      if (researchHash(memo) !== memoSha256) return invalid();
      const state = validateCandidateState(saved.state, events, memo);
      baseline = memo;
      runtime = bind(memo);
      // A running job in a restored snapshot may already have reached the provider.
      const job = state.deferredAiExtraction;
      return job?.state === 'running'
        ? { ...state, deferredAiExtraction: { ...job, state: 'failed', error: 'delivery_unknown' } }
        : state;
    },
    getAttempts: () => structuredClone(attempts),
    snapshotGraph: (state, events) => snapshotReferenceGraph(validateCandidateState(state, events).graph),
    async finalRequest({ events, privateState }, retry = false) {
      const state = validateCandidateState(privateState, events);
      if (state.deferredAiExtraction) return invalid();
      return client.complete([
        { role: 'system', content: '二者で図形の呼び名を決める課題の参加者です。自分側の合意台帳を指定形式に整えて提出してください。' },
        { role: 'system', content: JSON.stringify({ ownLedger: state.ledger }) },
        { role: 'user', content: v26FinalInstructions(slots.length) + (retry ? '\n指定の JSON 形式で、合意済みの名前を変えずに再提出してください。' : '') },
      ], { phase: 'final_submission', timeoutMs: timeouts.generationMs });
    },
    async completeDeferredAiExtraction(privateState, raw, _research, signal) {
      const expected = generationId;
      const state = validateCandidateState(privateState, raw);
      const job = state.deferredAiExtraction;
      if (!job) return invalid();
      const { eventId, requestSeq } = job;
      const events = v26Events(raw);
      const source = events.find(event => event.id === eventId);
      if (source?.speaker !== 'ai') return invalid();
      const published: PublicTurn = { turn: source.seq, speaker: 'ai', text: source.text };
      let evidence: PublishedEvidence;
      let failure: ExtractionFailure | undefined;
      let stats: ExtractionStats;
      const overflow = new Map<number, boolean | null>();
      checkGeneration(expected, signal);
      if (job.state === 'failed') {
        evidence = { eventId, status: 'unassessed', quotes: [] };
        failure = toLegacyAiExtractionFailure('delivery_unknown');
        stats = { phase: 'ai_extraction', mode: spec.mode, targetLength: published.text.length,
          keptTurns: null, omittedTurns: null, attempts: [], totalMs: 0, firstAttemptOk: null,
          repairAttempted: false, repairedOk: null, finalOk: false, acceptedAttempt: null,
          finalCode: 'delivery_unknown', finalStage: 'recovery', repairSkipped: null };
      } else {
        // Cold recovery treats a saved running job as delivery_unknown and never resends it.
        if (job.state === 'queued') {
          const runningState: CandidateState = { ...state, deferredAiExtraction: { ...job, state: 'running', error: null } };
          await options.onPersistInFlight(snapshot(runningState));
          checkGeneration(expected, signal);
        }
        const prefix = v26PublicTurns(events, source.seq).filter(turn => turn.turn < source.seq);
        const result = await extract({ target: published, prefix }, signal, overflow);
        evidence = asPublishedEvidence(eventId, result);
        failure = result.ok ? undefined : toLegacyAiExtractionFailure(result.code);
        stats = result.stats;
      }
      checkGeneration(expected, signal);
      report(() => ({ ...blankTurn(job.humanEventId, requestSeq), aiEventId: eventId,
        ai: extractionRow(eventId, requestSeq, stats, overflow) }));
      try {
        options.onAiExtractionDiagnostic?.({ eventId, requestSeq, stats: structuredClone(stats) });
      } catch { /* Diagnostics are not part of the publication transaction. */ }
      const last = state.judgments.at(-1)!;
      return { ...state, pendingEvidence: evidence, deferredAiExtraction: null,
        judgments: [...state.judgments.slice(0, -1), { ...last, extractionStatus: evidence.status,
          ...(failure && { extractionFailure: failure }) }] };
    },
  };
}
