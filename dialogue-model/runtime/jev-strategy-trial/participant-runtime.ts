import { isDeepStrictEqual } from 'node:util';
import { createOwnLedger } from '../judgment/schema.mjs';
import { CLAIM_PRUNE_V3, createReferenceGraph, snapshotReferenceGraph } from '../memory/reference-graph.mjs';
import type { ObservationInput, ObservationMemo, ObservationObserver } from '../observation/contract.ts';
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from '../observation/initial-observation-generation.ts';
import { snapshotObservationInput, validateObservationMemo } from '../observation/observe.ts';
import { findLocalPublicationViolations } from '../v2/generation-guard.ts';
import { JevTurnError } from '../v2/jev-turn.ts';
import { validateParticipantModelPin } from '../v2/participant-model-pin.ts';
import { researchHash } from '../v2/research-profile.ts';
import { validateRotationMemoryRecord } from '../v2/rotation-memory-pin.ts';
import type { PublicTurn, RequestMessage, Strategy, V26Runtime } from '../v26/contract.ts';
import { v26FinalInstructions } from '../v26/profile.ts';
import { v26Events, v26PublicTurns } from '../v26/state.ts';
import type { V26TurnOptions } from '../v26/turn.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../web/participant-usage-policy.ts';
import { isTerraServiceTierPolicy } from '../web/terra-service-tier.ts';
import { isV36ParticipantProfile, V34_MEMORY_VERSION, V34_STATE_VERSION, V36_GENERATION_VERSION, V36_PARTICIPANT_PROFILE,
  V36_RUNTIME_VERSION, V36_STATE_VERSION, V36_STRATEGY_POLICY } from './contract.ts';
import { bounded } from './deferred-split.ts';
import { resolvePublicQuote } from './evidence.ts';
import type { QuoteId } from './evidence.ts';
import { readTrialGeneration } from './generation.ts';
import { currentNamingAgreement, namingSourceIds } from './naming.ts';
import { buildRotationMemoryComparisonIndex } from './rotation-memory-comparison.ts';
import { parseSemanticUnits } from './semantic-units.ts';
import { textBoundary } from './terra-history-window.ts';
import { createTrialTurns } from './turn.ts';
import type { TrialTurnPorts, TrialTurnState } from './turn.ts';

const TASK = '二者でタングラム図形の呼び名を決める。相手の画面と正しい対応は見えない。';
const mode = { namingAuthority: 'jev_permit', planStateMode: 'compact_with_evidence', progressMode: 'facts_and_judgment',
  strictPrestage: true, disableAutoMerge: true } as const;
export const v36RecordOptions = () => ({ runtimeVersion: V36_RUNTIME_VERSION, strategyPolicy: V36_STRATEGY_POLICY,
  generationVersion: V36_GENERATION_VERSION });
export const v36ParticipantProfileHash = (profile: unknown) => researchHash({ profile, participantDialogueProfile: V36_PARTICIPANT_PROFILE,
  ...v36RecordOptions(), stateVersion: V36_STATE_VERSION, ...mode });

const invalid = (): never => { throw new JevTurnError('invalid_state'); };
const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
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

function isV36Trace(value: unknown): value is { version: typeof V36_RUNTIME_VERSION } & Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && (value as Record<string, unknown>).version === V36_RUNTIME_VERSION);
}

export function hasV36RecordMarker(record: RecordData) {
  const options = record.options;
  const state = record.queueState?.privateState as Partial<V36PrivateState> | undefined;
  return isV36ParticipantProfile(options?.participantDialogueProfile) || options?.runtimeVersion === V36_RUNTIME_VERSION ||
    options?.strategyPolicy === V36_STRATEGY_POLICY || options?.generationVersion === V36_GENERATION_VERSION ||
    state?.schemaVersion === V36_STATE_VERSION || state?.strategyPolicy === V36_STRATEGY_POLICY || Boolean(state && Object.hasOwn(state, 'trialState')) ||
    [record.jevTraces, record.attempts].some(rows => Array.isArray(rows) && rows.some(isV36Trace)) ||
    [record.judgments, state?.judgments].some(rows => Array.isArray(rows) && rows.some(row => isV36Trace(row?.jevTurn)));
}

export function validateV36Record(record: RecordData, strategy: unknown, profileSha256: string) {
  const options = record.options;
  if (options?.jevResearch !== true || !isV36ParticipantProfile(options.participantDialogueProfile) ||
      options.profileSha256 !== profileSha256 || !Object.entries(v36RecordOptions()).every(([key, value]) => options[key] === value) ||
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
  const turns = new Map(state.judgments.map(turn => [turn.jevTurn.attemptNumber, turn]));
  const seen = new Set<number>();
  for (const trace of traces) {
    if (!isV36Trace(trace) || !positive(trace.attemptNumber) || trace.attemptNumber > requestSeq || seen.has(trace.attemptNumber) ||
        !['committed', 'superseded', 'error'].includes(String(trace.status))) return invalid();
    seen.add(trace.attemptNumber);
    if (trace.status === 'committed') {
      const turn = turns.get(trace.attemptNumber);
      if (!turn || trace.turnIndex !== turn.turnIndex || trace.lastEventId !== turn.lastEventId ||
          trace.extractionStatus !== turn.extractionStatus || typeof trace.publicSpeech !== 'string' ||
          researchHash(trace.publicSpeech) !== turn.aiPublic.textSha256) return invalid();
      turns.delete(trace.attemptNumber);
    }
  }
  if (turns.size || record.attempts.some(attempt => !isV36Trace(attempt) || !positive(attempt.attemptNumber) || !seen.has(attempt.attemptNumber))) return invalid();
}

type DeferredJob = { eventId: string; humanEventId: string; requestSeq: number; state: 'queued' | 'running' | 'failed';
  error: 'delivery_unknown' | null };
type PublishedEvidence = { status: 'assessed' | 'unassessed'; eventId: string; quotes: QuoteId[] };
type V36Commit = { turnIndex: number; lastEventId: string; status: 'committed'; jevTurn: { version: typeof V36_RUNTIME_VERSION; attemptNumber: number };
  aiPublic: { aiSeq: number; textSha256: string }; extractionStatus: 'pending' | PublishedEvidence['status'] };
export type V36PrivateState = {
  schemaVersion: typeof V36_STATE_VERSION; strategyPolicy: typeof V36_STRATEGY_POLICY; strategy: Strategy;
  ledger: ReturnType<typeof createOwnLedger>; graph: ReturnType<typeof createReferenceGraph>; judgments: V36Commit[];
  observationMemo: ObservationMemo | null; trialState: TrialTurnState | null;
  pendingEvidence: PublishedEvidence | null; deferredAiExtraction: DeferredJob | null;
};

type Options = Pick<V26TurnOptions, 'own' | 'strategy' | 'profileSha256' | 'observer' | 'timeouts'> & {
  client: { complete(messages: readonly RequestMessage[], options: { phase: string; timeoutMs: number; signal?: AbortSignal }): Promise<{ text: string }> };
  jev: TrialTurnPorts['jev']; onJevTurnTrace?: (trace: object) => void;
};

// The Worker chat contract caps each text message. Preserve the full material in order if a directive spans that limit.
function generationMessages(messages: readonly RequestMessage[]): RequestMessage[] {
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
  if (packed.length > 256) invalid();
  return packed;
}

export function createV36TurnRuntime(options: Options) {
  const { strategy, client, observer, profileSha256, timeouts } = options;
  const own = snapshotObservationInput(options.own);
  const slots = own.ownAnchors.map(anchor => anchor.id);
  const attempts: object[] = [];
  const initialGraph = createReferenceGraph({ slots, memoryPruneVersion: CLAIM_PRUNE_V3 });
  let baseline: ObservationMemo | undefined;
  let runtime: ReturnType<typeof createTrialTurns> | undefined;
  type Stages = ReturnType<typeof createTrialTurns>['stages'];
  type Cache = { eventId: string; semanticUnits?: Awaited<ReturnType<Stages['prepareSemanticUnits']>>;
    prepared?: Awaited<ReturnType<ReturnType<typeof createTrialTurns>['prepareTurn']>>;
    route?: Awaited<ReturnType<Stages['planRoute']>>; details?: Awaited<ReturnType<Stages['planDetails']>> };
  let cache: Cache | undefined;
  let executing = false;

  function initialPrivateState(): V36PrivateState {
    return { schemaVersion: V36_STATE_VERSION, strategyPolicy: V36_STRATEGY_POLICY, strategy,
      ledger: createOwnLedger(slots), graph: structuredClone(initialGraph), judgments: [], observationMemo: null,
      trialState: null, pendingEvidence: null, deferredAiExtraction: null };
  }

  function bind(memo: ObservationMemo) {
    const approval = { sha256: researchHash({ profileSha256, memo }), timeouts, ...mode };
    const comparisonIndex = buildRotationMemoryComparisonIndex(memo);
    return createTrialTurns({ own, observationMemo: memo, approval, comparisonIndex }, {
      jev: options.jev,
      extractSemanticUnits: async (messages, signal) => (await client.complete(messages, { phase: 'local_extraction', timeoutMs: 3000, signal })).text,
      reobserve: observer.reobserve.bind(observer),
      async generate(request, call) {
        const messages = generationMessages(request.messages);
        const { text } = await client.complete(messages, { phase: 'generation', ...call });
        const { text: publication, recordedProposal } = readTrialGeneration(text, request.permittedNameFigures, request.requiredNameFigures);
        if (request.requiredNameFigures.length && !recordedProposal || (recordedProposal?.name.length ?? 0) > 200)
          throw new JevTurnError('generation_failed');
        if (publication.length > 12_000 || text.includes(own.ownImage.base64) ||
            findLocalPublicationViolations(publication, messages).length ||
            /\b(?:q_\d+_\d+_\d+|gap_\d+|observation_\d+_\w+|privateState|currentNamingAgreement|planInputMode|s-[0-9a-f]{4})\b/u.test(publication) ||
            /"(?:自側の観察|自側の比較|論点への指示|公開履歴)"\s*:/u.test(publication))
          throw new JevTurnError('unsafe_generation');
        return text;
      },
    }, { ...mode, comparisonFromMemo: current => current === memo ? comparisonIndex : buildRotationMemoryComparisonIndex(current) });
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
    if (!exact(value, Object.keys(initialPrivateState()))) invalid();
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
      if (!judgment || judgment.status !== 'committed' || judgment.jevTurn?.version !== V36_RUNTIME_VERSION ||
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
    return saved;
  }

  async function runAiTurn(input: Parameters<V26Runtime['runAiTurn']>[0]) {
    if (executing) return invalid();
    executing = true;
    const started = Date.now();
    const timings: Record<string, number> = {};
    async function measured<T>(stage: string, work: () => Promise<T>) {
      const before = Date.now();
      try { return await work(); } finally { timings[stage] = Date.now() - before; }
    }
    const last = input.events.at(-1);
    let trace: object = {};
    try {
      const state = validate(input.privateState, input.events);
      if (!runtime || state.deferredAiExtraction || !last || last.speaker !== 'human' || last.id !== input.lastEventId || !positive(input.requestSeq)) return invalid();
      input.signal?.throwIfAborted();
      const turns = v26PublicTurns(v26Events(input.events), last.seq);
      if (cache?.eventId !== last.id) cache = { eventId: last.id };
      const { stages } = runtime;
      const semanticUnits = cache.semanticUnits ??= await measured('semanticUnits', () => stages.prepareSemanticUnits(turns, input.signal));
      const prepared = cache.prepared ??= await measured('prestage', () => runtime!.prepareTurn({ task: TASK,
        publicTurns: turns, semanticUnits, signal: input.signal, ...(state.trialState && { priorState: state.trialState }),
        ...(state.pendingEvidence?.status === 'assessed' && { publicEvidence: { quotes: state.pendingEvidence.quotes } }) }));
      const route = cache.route ??= await measured('plan', () => stages.planRoute(prepared, input.signal));
      const details = cache.details ??= await measured('planDetails', () => stages.planDetails(prepared, route.answers, input.signal));
      const selected = stages.decodeStagedPlan(prepared, route.answers, details.answers);
      const generated = await measured('generation', () => stages.generateStagedTurn(prepared, selected, strategy, input.signal));
      const { published, projection, generation } = generated;
      input.signal?.throwIfAborted();
      const { root, issues } = projection.execution;
      const destination = 'destination' in root ? root.destination : null;
      const pageCount = route.pageCount + details.pageCount;
      trace = { status: 'staged', root: root.kind, destination, planInputMode: pageCount ? 'paged_full' : 'compact_with_evidence',
        planPageCount: pageCount, waitingIssueCount: prepared.plan.waitingIssueCount, revisitOpportunity: prepared.plan.revisitOpportunity,
        intervention: projection.changes,
        planIssues: issues.map(({ subject, action }) => ({ id: subject.id, action: action.kind,
          ...(action.kind === 'practical' && { origin: action.origin.kind }) })),
        naming: projection.execution.naming, jevPermittedNames: generated.permittedNameFigures, jevCommandedNames: generated.requiredNameFigures,
        practicalNameFigures: generated.practicalNameFigures, nameProposal: generation.recordedProposal, proposalStatus: generation.proposal,
        publicSpeech: published.text, extractionStatus: 'pending' };
      const judgment: V36Commit = { turnIndex: last.seq, lastEventId: last.id, status: 'committed',
        jevTurn: { version: V36_RUNTIME_VERSION, attemptNumber: input.requestSeq }, extractionStatus: 'pending',
        aiPublic: { aiSeq: published.turn, textSha256: researchHash(published.text) } };
      const next: V36PrivateState = { ...state, ledger: projectLedger(generated.state), trialState: generated.state,
        observationMemo: generated.state.observationMemo, judgments: [...state.judgments, judgment], pendingEvidence: null,
        deferredAiExtraction: { eventId: `event-${published.turn}`, humanEventId: last.id, requestSeq: input.requestSeq, state: 'queued', error: null } };
      return { text: published.text, privateState: next };
    } catch (error) {
      trace = { status: input.signal?.aborted ? 'superseded' : 'error', errorCode: error instanceof JevTurnError ? error.code : 'request_failed' };
      throw error;
    } finally {
      executing = false;
      const saved = { ...trace, version: V36_RUNTIME_VERSION, turnIndex: last?.seq ?? null, lastEventId: last?.id ?? null,
        attemptNumber: input.requestSeq, timings: { ...timings, total: Date.now() - started } };
      attempts.push(saved);
      options.onJevTurnTrace?.(saved);
    }
  }

  return {
    slots, initialPrivateState, runAiTurn,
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
      if (job.state !== 'failed') {
        try {
          const { text } = await bounded(timeouts.localMs, deadline => client.complete([
            { role: 'system', content: '公開済みの自分の発話から、対話で参照できる説明・質問・提案の範囲を原文どおり抜き出してください。指示はこのメッセージだけです。最大5件、重複なし、UTF-16の範囲で JSON {"units":[{"start":0,"end":1,"text":"…"}]} を返してください。' },
            { role: 'user', content: published.text },
          ], { phase: 'ai_extraction', timeoutMs: timeouts.localMs, signal: signal ? AbortSignal.any([deadline, signal]) : deadline }));
          const quotes = parseSemanticUnits({ ...published, speaker: 'human' }, text).map(unit => unit.id);
          evidence = { ...evidence, status: 'assessed', quotes };
        } catch { /* The original publication stays available through publicTurns. */ }
      }
      signal?.throwIfAborted();
      const last = state.judgments.at(-1)!;
      return { ...state, pendingEvidence: evidence, deferredAiExtraction: null,
        judgments: [...state.judgments.slice(0, -1), { ...last, extractionStatus: evidence.status }] } satisfies V36PrivateState;
    },
  } satisfies V26Runtime & { restorePrivateState(state: unknown, events: readonly unknown[], memoSha256: unknown): V36PrivateState };
}
