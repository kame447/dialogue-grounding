import { isDeepStrictEqual } from 'node:util';
import { createOwnLedger, validateOwnLedger } from '../judgment/schema.mjs';
import type { AiPublicState } from '../local-grounding/contract.ts';
import { initialAiPublicState, validateAiPublicState } from '../local-grounding/verify-ai.ts';
import { CLAIM_PRUNE_V3, createReferenceGraph, REFERENCE_LIMITS, snapshotReferenceGraph } from '../memory/reference-graph.mjs';
import type { ObservationInput, ObservationMemo } from '../observation/contract.ts';
import { validateObservationMemo } from '../observation/observe.ts';
import { extractionDigest, validDeferredAiPublicJob } from '../v2/deferred-ai-extraction.ts';
import type { DeferredAiExtractionJob } from '../v2/deferred-ai-extraction.ts';
import { JevTurnError } from '../v2/jev-turn.ts';
import { V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V26_MEMORY_VERSION,
  V26_PARTICIPANT_PROFILE, V27_RUNTIME_VERSION, V27_STATE_VERSION, V26_RUNTIME_VERSION, V26_STATE_VERSION,
  V26_STRATEGY_POLICY, V28_MEMORY_VERSION, V28_RUNTIME_VERSION, V28_STATE_VERSION, V29_RUNTIME_VERSION, V30_RUNTIME_VERSION } from './contract.ts';
import type { PublicTurn, QuestionAnswer, Strategy, V26Memory, V26ParticipantProfileId, V26RuntimeVersion,
  V26StateVersion, V26StrategyPolicy, V26TurnRecord } from './contract.ts';
import { applyQuestionAnswers, createV26Memory, validateV26Memory } from './memory.ts';
import { hasV26RecordOptions, isV26ParticipantProfile, v26ProfileVersions, v26RecordOptions, v26RuntimeVersion } from './profile.ts';

export type V26Event = { id: string; seq: number; speaker: 'human' | 'ai'; text: string; nonReferential?: boolean };
export type V26PublicTurn = PublicTurn & { nonReferential?: true };
export type V26Graph = ReturnType<typeof createReferenceGraph>;
export type V26DeferredQaAnswer = Readonly<{ aiSeq: number } & ({ questionId: string } | { questionIds: readonly string[] })>;
export type V26CommittedTurn = {
  turnIndex: number;
  lastEventId: string;
  status: 'committed';
  generationGuard: V26TurnRecord['generationGuard'];
  jevTurn: Pick<V26TurnRecord, 'version' | 'attemptNumber' | 'plan' | 'intervention' | 'executed'>;
  /** v28 adds nameProposal (the key is ABSENT before v28): the name proposal the program recorded for this publication (Terra's
   * declaration on a permitted figure, the name in the published text), recorded as an AI claim at the next human turn; else null. */
  aiPublic: { aiSeq: number; textSha256: string; nameProposal?: { figureId: string; name: string } | null };
};
export type V26PrivateState = {
  schemaVersion: V26StateVersion;
  strategyPolicy: V26StrategyPolicy;
  strategy: Strategy;
  ledger: ReturnType<typeof createOwnLedger>;
  graph: V26Graph;
  judgments: V26CommittedTurn[];
  observationMemo: ObservationMemo | null;
  aiPublic: AiPublicState;
  deferredAiExtraction?: DeferredAiExtractionJob;
  pendingQaAnswer?: V26DeferredQaAnswer;
  memory: V26Memory;
};
type StateBinding = {
  slots: readonly string[];
  strategy: Strategy;
  profileSha256: string;
  own?: Pick<ObservationInput, 'ownAnchors' | 'ownParts'>;
  strategyPolicy?: V26StrategyPolicy;
  /** v27: the runtime / state versions pinned by the profile. Absent = 1.x / 2.0 (derived from the policy, state v1) as before. */
  runtimeVersion?: V26RuntimeVersion;
  stateVersion?: V26StateVersion;
};

const invalid = (): never => { throw new JevTurnError('invalid_state'); };
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
const digest = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/u.test(s);
const stateKeys = ['schemaVersion', 'strategyPolicy', 'strategy', 'ledger', 'graph', 'judgments', 'observationMemo', 'aiPublic', 'memory'];
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}
function exact(value: unknown, keys: readonly string[]): boolean {
  if (!object(value) || Reflect.ownKeys(value).length !== keys.length) return false;
  const fields = Object.getOwnPropertyDescriptors(value);
  return keys.every(key => fields[key]?.enumerable && Object.hasOwn(fields[key], 'value'));
}

export function v26PublicTurns(events: readonly V26Event[], through: number): V26PublicTurn[] {
  return events.filter(e => e.seq <= through).map(e => ({ turn: e.seq, speaker: e.speaker, text: e.text,
    ...(e.nonReferential ? { nonReferential: true as const } : {}) }));
}

export function v26DeferredPublicTurns(events: readonly V26Event[], through: number) {
  return v26PublicTurns(events, through).slice(-REFERENCE_LIMITS.publicTurns);
}

export function v26Events(value: readonly unknown[]): readonly V26Event[] {
  if (!Array.isArray(value) || !value.every((e, index) => object(e) && e.seq === index + 1 &&
      e.id === `event-${index + 1}` && (e.speaker === 'human' || e.speaker === 'ai') &&
      typeof e.text === 'string' && e.text.trim().length > 0 && e.text.length <= 12000 &&
      (!Object.hasOwn(e, 'nonReferential') || (e.nonReferential === true && e.speaker === 'ai')))) invalid();
  return value as readonly V26Event[];
}

export function createV26PrivateState(slots: readonly string[], strategy: Strategy, observationMemo: ObservationMemo | null,
  strategyPolicy: V26StrategyPolicy = V26_STRATEGY_POLICY, stateVersion: V26StateVersion = V26_STATE_VERSION): V26PrivateState {
  return {
    schemaVersion: stateVersion, strategyPolicy, strategy,
    ledger: createOwnLedger([...slots]), graph: createReferenceGraph({ slots: [...slots], memoryPruneVersion: CLAIM_PRUNE_V3 }),
    judgments: [], observationMemo, aiPublic: initialAiPublicState(),
    memory: createV26Memory({ slots, observationMemo, version: v26MemoryVersionOf(stateVersion) }),
  };
}

/** v28 states keep the v28 memory; every earlier state keeps v26_memory_v1. */
export const v26MemoryVersionOf = (stateVersion: V26StateVersion) =>
  stateVersion === V28_STATE_VERSION ? V28_MEMORY_VERSION : V26_MEMORY_VERSION;

/** The common ledger is the agreed-name projection. Proposals stay in C. */
export function v26Ledger(slots: readonly string[], memory: V26Memory) {
  const ledger = createOwnLedger([...slots]);
  for (const name of memory.common.names) {
    if (name.status === 'agreed') ledger[name.figureId] = { status: 'agreed', name: name.name };
  }
  return validateOwnLedger(ledger);
}

function checkMemoryEvidence(memory: V26Memory, events: readonly V26Event[], max: number) {
  const publicEvent = (turn: number, speaker: V26Event['speaker']) => {
    const event = events[turn - 1];
    return turn <= max && event?.speaker === speaker && !event.nonReferential ? event : undefined;
  };
  const quote = (turn: number, speaker: V26Event['speaker'], text: string) => publicEvent(turn, speaker)?.text.includes(text) === true;
  for (const claim of memory.partner) if (!quote(claim.turn, 'human', claim.quote)) invalid();
  for (const pair of memory.qa) {
    if (!quote(pair.questionTurn, pair.askedBy, pair.questionQuote) ||
        pair.answer && !quote(pair.answer.turn, pair.askedBy === 'ai' ? 'human' : 'ai', pair.answer.quote)) invalid();
  }
  for (const construal of memory.own) {
    if (construal.triggerTurn !== null && !publicEvent(construal.triggerTurn, 'human')) invalid();
    if (construal.publiclyStated !== null && !publicEvent(construal.publiclyStated, 'ai')) invalid();
  }
  for (const issue of memory.common.issues) {
    if (issue.evidence.some(e => !quote(e.turn, e.speaker, e.quote))) invalid();
  }
  for (const name of memory.common.names) {
    if (name.agreementTurn !== null && !publicEvent(name.agreementTurn, 'ai')) invalid();
    if (name.proposalTurn !== null && !['human', 'ai'].some(speaker => publicEvent(name.proposalTurn!, speaker as V26Event['speaker']))) invalid();
  }
  // v28: an unresolved classification quotes a public human turn; a parent-coverage judgment names public agreements up to its turn.
  for (const claim of memory.unresolvedClaims ?? []) if (!quote(claim.turn, 'human', claim.quote)) invalid();
  for (const issue of memory.common.issues) {
    const coverage = issue.parentCoverage;
    if (coverage && (!publicEvent(coverage.turn, 'ai') || coverage.parents.some(parent => !publicEvent(parent.agreementTurn, 'ai')))) invalid();
  }
}

function deferredQaQuestions(state: V26PrivateState, events?: readonly V26Event[]): { questions: QuestionAnswer[]; aiSeq: number } {
  const answer = state.pendingQaAnswer;
  const pending = state.aiPublic.pending;
  if (!object(answer) || !positive(answer.aiSeq) || !pending || pending.aiSeq !== answer.aiSeq ||
      !['ready', 'partial', 'empty'].includes(pending.status) || Object.hasOwn(state, 'deferredAiExtraction')) return invalid();
  let ids: readonly string[];
  if ('questionId' in answer && exact(answer, ['aiSeq', 'questionId'])) ids = [answer.questionId];
  else if ((state.schemaVersion === V27_STATE_VERSION || state.schemaVersion === V28_STATE_VERSION) && 'questionIds' in answer &&
      exact(answer, ['aiSeq', 'questionIds']) && Array.isArray(answer.questionIds) && answer.questionIds.length > 1) {
    ids = [...answer.questionIds];
  } else return invalid();
  if (new Set(ids).size !== ids.length) return invalid();
  const questions = ids.map(id => {
    const question = state.memory.qa.find(pair => pair.id === id);
    if (!question || question.askedBy !== 'human' || question.status !== 'open' || question.questionTurn >= answer.aiSeq ||
        question.answer && question.answer.turn >= answer.aiSeq) return invalid();
    return question;
  });
  if (events) {
    const publication = events[answer.aiSeq - 1];
    if (publication?.speaker !== 'ai' || publication.nonReferential || extractionDigest(publication.text) !== pending.textSha256 ||
        questions.some(question => {
          const source = events[question.questionTurn - 1];
          return source?.speaker !== 'human' || !source.text.includes(question.questionQuote);
        })) return invalid();
  }
  return { questions, aiSeq: answer.aiSeq };
}

export function consumeV26DeferredQaAnswer(state: V26PrivateState, inputEvents: readonly unknown[]): V26PrivateState {
  if (!Object.hasOwn(state, 'pendingQaAnswer')) return state;
  const events = v26Events(inputEvents);
  const { questions, aiSeq } = deferredQaQuestions(state, events);
  const latest = events.at(-1);
  if (latest?.speaker !== 'human' || latest.seq <= aiSeq) return state;
  const { pendingQaAnswer: _, ...next } = state;
  const { seq: turn, text: quote } = events[aiSeq - 1];
  const answered: QuestionAnswer[] = questions.map(question => ({ ...question, status: 'answered', answer: { turn, quote, polarity: 'content' } }));
  return { ...next, memory: applyQuestionAnswers(state.memory, answered) };
}

export function validateV26PrivateState(value: unknown, binding: StateBinding, eventsInput?: readonly unknown[]): V26PrivateState {
  try {
    const events = eventsInput === undefined ? undefined : v26Events(eventsInput);
    if (!object(value) || !exact(value, [...stateKeys,
      ...['deferredAiExtraction', 'pendingQaAnswer'].filter(field => Object.hasOwn(value, field))])) invalid();
    const state = value as V26PrivateState;
    const { slots, strategy, profileSha256, own, strategyPolicy = V26_STRATEGY_POLICY, stateVersion = V26_STATE_VERSION } = binding;
    const runtimeVersion = binding.runtimeVersion ?? v26RuntimeVersion(strategyPolicy);
    if (state.schemaVersion !== stateVersion || state.strategyPolicy !== strategyPolicy || state.strategy !== strategy) invalid();
    const memory = validateV26Memory(state.memory, slots, v26MemoryVersionOf(stateVersion));
    const v28 = stateVersion === V28_STATE_VERSION;
    if (!isDeepStrictEqual(validateOwnLedger(state.ledger), state.ledger) || !isDeepStrictEqual(v26Ledger(slots, memory), state.ledger)) invalid();
    const graph = snapshotReferenceGraph(state.graph);
    if (state.graph.memoryPruneVersion !== CLAIM_PRUNE_V3 || !isDeepStrictEqual(state.graph.slots, slots) ||
        !Array.isArray(state.judgments)) invalid();
    const memo = state.observationMemo === null ? null : validateObservationMemo(state.observationMemo, own);
    if (memo && !isDeepStrictEqual(memo.figures.map(figure => figure.id).sort(), [...slots].sort())) invalid();
    if (!memo && (state.judgments.length || events?.length)) invalid();

    let lastTurn = 0, lastAttempt = 0;
    for (const turn of state.judgments) {
      if (!exact(turn, ['turnIndex', 'lastEventId', 'status', 'generationGuard', 'jevTurn', 'aiPublic']) ||
          turn.status !== 'committed' || !positive(turn.turnIndex) || turn.turnIndex <= lastTurn ||
          turn.lastEventId !== `event-${turn.turnIndex}` ||
          !exact(turn.jevTurn, ['version', 'attemptNumber', 'plan', 'intervention', 'executed']) ||
          turn.jevTurn.version !== runtimeVersion || !positive(turn.jevTurn.attemptNumber) ||
          turn.jevTurn.attemptNumber <= lastAttempt || !validGuard(turn.generationGuard) ||
          !validPlanFields(turn.jevTurn, strategy, strategyPolicy, turn.turnIndex + 1, events) ||
          !exact(turn.aiPublic, v28 ? ['aiSeq', 'textSha256', 'nameProposal'] : ['aiSeq', 'textSha256']) ||
          turn.aiPublic.aiSeq !== turn.turnIndex + 1 || !digest(turn.aiPublic.textSha256) ||
          v28 && !validNameProposal(turn.aiPublic.nameProposal, slots)) invalid();
      if (events) {
        const human = events[turn.turnIndex - 1], publication = events[turn.turnIndex];
        if (human?.speaker !== 'human' || human.id !== turn.lastEventId || publication?.speaker !== 'ai' ||
            publication.nonReferential || extractionDigest(publication.text) !== turn.aiPublic.textSha256 ||
            turn.aiPublic.nameProposal && !publication.text.includes(turn.aiPublic.nameProposal.name)) invalid();
      }
      lastTurn = turn.turnIndex;
      lastAttempt = turn.jevTurn.attemptNumber;
    }
    if (graph.lastTurn !== lastTurn) invalid();
    const aiSeq = lastTurn === 0 ? 0 : lastTurn + 1;
    if (events) {
      const publications = events.filter(e => e.speaker === 'ai' && !e.nonReferential);
      if (publications.length !== state.judgments.length) invalid();
      checkMemoryEvidence(memory, events, aiSeq);
    }
    const aiPublic = validateAiPublicState(state.aiPublic, slots, aiSeq, state.graph);
    if (aiPublic.log.some(log => !state.judgments.some(turn => turn.aiPublic.aiSeq === log.aiSeq))) invalid();
    const job = state.deferredAiExtraction;
    const latest = state.judgments.at(-1);
    const source = job ?? aiPublic.pending;
    if (latest ? !source || source.aiSeq !== aiSeq || source.textSha256 !== latest.aiPublic.textSha256 : source !== null) invalid();
    if (Object.hasOwn(state, 'deferredAiExtraction')) {
      if (!job || !validDeferredAiPublicJob(job, slots, false) || !latest || aiPublic.pending !== null ||
          aiPublic.log.some(log => log.aiSeq === aiSeq) || job.humanEventId !== latest.lastEventId ||
          job.requestSeq !== latest.jevTurn.attemptNumber || job.profileSha256 !== profileSha256 ||
          job.graphRevision !== graph.revision || !memo ||
          job.memoSha256 !== extractionDigest(JSON.stringify(state.observationMemo)) ||
          events && job.publicTurnsSha256 !== extractionDigest(JSON.stringify(v26DeferredPublicTurns(events, latest.turnIndex)))) invalid();
    }
    if (Object.hasOwn(state, 'pendingQaAnswer')) deferredQaQuestions(state, events);
    return structuredClone(state);
  } catch {
    return invalid();
  }
}

function validNameProposal(value: unknown, slots: readonly string[]) {
  return value === null || exact(value, ['figureId', 'name']) && slots.includes((value as { figureId: string }).figureId) &&
    typeof (value as { name: unknown }).name === 'string' && (value as { name: string }).name.trim().length > 0;
}

function validGuard(value: V26TurnRecord['generationGuard']) {
  return exact(value, ['violations', 'regenerated', 'fallback']) && typeof value.regenerated === 'boolean' &&
    value.fallback === false && Array.isArray(value.violations) && value.violations.every(code => typeof code === 'string');
}

function validPlanFields(value: Pick<V26TurnRecord, 'version' | 'plan' | 'intervention' | 'executed'>, strategy: Strategy,
  strategyPolicy: V26StrategyPolicy, aiTurn: number, events?: readonly V26Event[]) {
  const scoped = strategyPolicy === V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY;
  return object(value.plan) && !Object.hasOwn(value, 'decisions') && Array.isArray(value.plan.troubles) &&
    (!scoped || value.plan.troubles.every(trouble => {
      if (!exact(trouble, ['source', 'handling', 'ifRefused', 'humanRequest'])) return false;
      const request = trouble.humanRequest;
      return request === null || exact(request, ['kind', 'turn']) && request !== undefined &&
        (request.kind === 'hold' || request.kind === 'move_on') && positive(request.turn) &&
        (events === undefined || request.turn < aiTurn && events[request.turn - 1]?.speaker === 'human');
    })) &&
    Array.isArray(value.plan.naming) && typeof value.plan.close === 'boolean' &&
    (value.version === V28_RUNTIME_VERSION || value.version === V29_RUNTIME_VERSION || value.version === V30_RUNTIME_VERSION
      ? Array.isArray(value.plan.parentCoverage) && [...value.plan.parentCoverage].every(
      decision => exact(decision, ['issueId', 'decision']) && typeof decision.issueId === 'string' &&
        (decision.decision === 'covered' || decision.decision === 'keep')) : !Object.hasOwn(value.plan, 'parentCoverage')) &&
    ['none', 'move_on', 'hold', 'close'].includes(value.plan.humanLead) &&
    (value.plan.revisitIssueId === null || typeof value.plan.revisitIssueId === 'string') &&
    object(value.intervention) && value.intervention.strategy === strategy && Array.isArray(value.intervention.replaced) &&
    Array.isArray(value.intervention.humanLedKept) &&
    typeof value.intervention.destinationDropped === 'boolean' && Array.isArray(value.executed);
}

function hasV26TraceVersion(value: unknown, expected?: V26RuntimeVersion) {
  return object(value) && (expected === undefined
    ? value.version === V26_RUNTIME_VERSION || value.version === V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION ||
      value.version === V27_RUNTIME_VERSION || value.version === V28_RUNTIME_VERSION || value.version === V29_RUNTIME_VERSION ||
      value.version === V30_RUNTIME_VERSION
    : value.version === expected);
}

/** Also reject partial/mixed v26 markers at the entry to the legacy restore. */
export function hasV26RecordMarker(record: {
  options?: unknown; queueState?: unknown; jevTraces?: unknown; judgments?: unknown; attempts?: unknown;
}) {
  const state = object(record.queueState) ? record.queueState.privateState : undefined;
  const options = record.options;
  return object(options) && (isV26ParticipantProfile(options.participantDialogueProfile) ||
    Object.keys(v26RecordOptions()).some(key => Object.hasOwn(options, key))) ||
    object(state) && (state.schemaVersion === V26_STATE_VERSION || state.schemaVersion === V27_STATE_VERSION ||
      state.schemaVersion === V28_STATE_VERSION ||
      state.strategyPolicy === V26_STRATEGY_POLICY ||
      state.strategyPolicy === V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY) ||
    [record.jevTraces, record.attempts].some(list => Array.isArray(list) && list.some(row => hasV26TraceVersion(row))) ||
    [record.judgments, object(state) ? state.judgments : null].some(list => Array.isArray(list) &&
      list.some(row => object(row) && hasV26TraceVersion(row.jevTurn)));
}

export function validateV26Record(value: unknown, strategy: Strategy, profileSha256: string,
  profile: V26ParticipantProfileId = V26_PARTICIPANT_PROFILE) {
  if (!object(value) || !object(value.options) || !hasV26RecordOptions(value.options) ||
      value.options.participantDialogueProfile !== profile || value.options.profileSha256 !== profileSha256 ||
      value.options.jevResearch !== true || value.options.referenceMemory !== true || value.strategy !== strategy ||
      !object(value.queueState) || !Array.isArray(value.queueState.events) || !Array.isArray(value.jevTraces) ||
      !Array.isArray(value.attempts) || !object(value.initialObservation) || !digest(value.initialObservation.memoSha256) ||
      !Object.hasOwn(value, 'aiPublicSettlement') || !object(value.jevLedger)) return invalid();
  const { events, requestSeq } = value.queueState;
  const rawState = value.queueState.privateState;
  if (!object(rawState) || !object(rawState.graph) || !Array.isArray(rawState.graph.slots) ||
      !Number.isSafeInteger(requestSeq) || (requestSeq as number) < 0) return invalid();
  const { runtimeVersion, strategyPolicy } = v26RecordOptions(profile);
  const { stateVersion } = v26ProfileVersions(profile);
  const state = validateV26PrivateState(rawState, { slots: rawState.graph.slots, strategy, profileSha256, strategyPolicy, runtimeVersion,
    stateVersion }, events);
  if (!state.observationMemo || !isDeepStrictEqual(state.judgments, value.judgments) ||
      !isDeepStrictEqual(state.ledger, value.ownLedger) ||
      state.deferredAiExtraction && state.deferredAiExtraction.requestSeq !== requestSeq) return invalid();
  const committed = new Map(state.judgments.map(turn => [turn.jevTurn.attemptNumber, turn]));
  const latestJob = state.deferredAiExtraction;
  const seen = new Set<number>();
  for (const trace of value.jevTraces as V26TurnRecord[]) {
    if (!hasV26TraceVersion(trace, runtimeVersion) || !positive(trace.turnIndex) || trace.aiTurn !== trace.turnIndex + 1 ||
        trace.lastEventId !== `event-${trace.turnIndex}` || !positive(trace.attemptNumber) ||
        trace.attemptNumber > (requestSeq as number) || seen.has(trace.attemptNumber) || trace.strategy !== strategy ||
        !['committed', 'superseded', 'error', 'aborted'].includes(trace.status) || !validGuard(trace.generationGuard) ||
        // As in v1, an error / aborted attempt (e.g. a generation failure after the plan) is not checked for plan fields: it is never
        // restored, and a stricter check here would only stop a trial whose committed state is valid.
        trace.status !== 'error' && trace.status !== 'aborted' && !validPlanFields(trace, strategy, strategyPolicy, trace.aiTurn, events)) return invalid();
    seen.add(trace.attemptNumber);
    if (trace.status === 'committed') {
      const turn = committed.get(trace.attemptNumber);
      if (!turn || trace.turnIndex !== turn.turnIndex || trace.lastEventId !== turn.lastEventId ||
          typeof trace.publicSpeech !== 'string' || extractionDigest(trace.publicSpeech) !== turn.aiPublic.textSha256 ||
          !isDeepStrictEqual(trace.generationGuard, turn.generationGuard) ||
          !isDeepStrictEqual(trace.plan, turn.jevTurn.plan) ||
          !isDeepStrictEqual(trace.intervention, turn.jevTurn.intervention) ||
          !isDeepStrictEqual(trace.executed, turn.jevTurn.executed) || !object(trace.aiPublic) ||
          latestJob?.requestSeq === trace.attemptNumber && trace.aiPublic.pending !== null) return invalid();
      committed.delete(trace.attemptNumber);
    }
  }
  if (committed.size || value.attempts.some(attempt => !hasV26TraceVersion(attempt, runtimeVersion) || !object(attempt) ||
      !positive(attempt.attemptNumber) || !seen.has(attempt.attemptNumber))) return invalid();
  return state;
}
