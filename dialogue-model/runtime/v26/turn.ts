import { isDeepStrictEqual } from 'node:util';
import { jevChoiceAnswersValid } from '../decision/jev-choice-response.ts';
import { hasRotationMemory } from '../decision/rotation-memory-guidance.ts';
import { stageMemory } from '../judgment/memory.mjs';
import { literalSpan } from '../judgment/public-evidence.mjs';
import type { AiPublicResearch, LocalClaimView, LocalGroundingOptions } from '../local-grounding/contract.ts';
import { priorClaimViews } from '../local-grounding/derive.ts';
import { createMemoLocalExtractor } from '../local-grounding/extract.ts';
import { createJevChoiceTransport, JevLocalTestError } from '../local-grounding/jev-local-test.ts';
import type { JevChoiceTransportOptions } from '../local-grounding/jev-local-test.ts';
import { prependAiPublic } from '../local-grounding/verify-ai.ts';
import { previewReferenceUpdate, REFERENCE_LIMITS, snapshotReferenceGraph } from '../memory/reference-graph.mjs';
import type { ObservationInput, ObservationObserver } from '../observation/contract.ts';
import { mergeReobservation, ObservationError, validateObservationMemo } from '../observation/observe.ts';
import { extractionDigest } from '../v2/deferred-ai-extraction.ts';
import type { DeferredAiExtractionJob } from '../v2/deferred-ai-extraction.ts';
import { findLocalPublicationViolations } from '../v2/generation-guard.ts';
import { agreedNamesFromLedger, JevTurnError, normalizeGenerationErrorCode } from '../v2/jev-turn.ts';
import {
  V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V27_STATE_VERSION, V26_RUNTIME_VERSION,
  V26_STATE_VERSION, V26_STRATEGY_POLICY, V28_MEMORY_VERSION, V28_STATE_VERSION,
} from './contract.ts';
import type {
  ChatClientLike, ExecutedHandling, GenerationInput, GenerationResult, Message, NamingMove, PartnerClaimInput, PlanTransport, PublicTurn,
  Strategy, TroubleCandidate, V26Memory, V26Plan, V26Runtime, V26RuntimeVersion, V26StateVersion, V26StrategyPolicy, V26TurnRecord,
} from './contract.ts';
import { createV26DeferredExtraction, v26AiPublicResearch } from './deferred.ts';
import { requestGeneration } from './generation.ts';
import { applyStrategy } from './intervention.ts';
import {
  applyPartnerClaims, applyQuestionAnswers, applyReobservation, applyTurnOutcome, applyUnresolvedClaims, applyUptake,
} from './memory.ts';
import { buildGenerationContext } from './memo-view.ts';
import { gateNamingMoves, gateUnifiedNamingMoves, matchesEliminationScope } from './naming-gate.ts';
import { requestPlan } from './plan.ts';
import { extractHumanBatch, runPrestageJev, withVerifiedAnswerQuotes } from './prestage.ts';
import { hasPerceptualParts, hasUnifiedJudgment, isV27Runtime, isV30Runtime } from './profile.ts';
import { linkQuestionsAndAnswers } from './qa-link.ts';
import { createV26PrivateState, v26DeferredPublicTurns, v26Events, v26Ledger, v26PublicTurns, validateV26PrivateState } from './state.ts';
import type { V26CommittedTurn, V26Event, V26Graph, V26PrivateState } from './state.ts';
import { requestTerraGeneration } from './terra-generation.ts';
import { buildTerraMemo } from './terra-memo.ts';
import { buildTroubleCandidates } from './troubles.ts';
import { runUptake } from './uptake.ts';

export type V26TurnOptions = {
  own: ObservationInput;
  strategy: Strategy;
  profileSha256: string;
  client: ChatClientLike;
  observer: ObservationObserver;
  classifier: LocalGroundingOptions['classifier'];
  planTransport: PlanTransport;
  aiPublicTransport: JevChoiceTransportOptions;
  timeouts: { localMs: number; observationMs: number; decisionMs: number; generationMs: number };
  researchLimits?: NonNullable<LocalGroundingOptions['researchLimits']>;
  finalInstructions: string;
  onJevTurnTrace?: ((trace: V26TurnRecord) => unknown) | null;
  /** v2.0: the reception's v26-family spec (from its pinned profile). Absent = V26_STRATEGY_POLICY (v1, turn-wide human lead). */
  strategyPolicy?: V26StrategyPolicy;
  /** v27: the pinned runtime version (from the profile). Absent = the 1.x / 2.0 runtime named by strategyPolicy, as before.
   * V27_RUNTIME_VERSION (with 2.0's policy) selects the role-history Terra request; Jev's requests do not change.
   * V28_RUNTIME_VERSION (with 2.0's policy) keeps v27's Terra request and adds the v28 recognition and records (contract.ts).
   * V29_RUNTIME_VERSION (with 2.0's policy) is v28 plus the perceptual reading of the rotation memo's regions (decision 0009). */
  runtimeVersion?: V26RuntimeVersion;
};

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Prestage = Awaited<ReturnType<typeof runPrestageJev>>;
type Extraction = Awaited<ReturnType<typeof extractHumanBatch>>;
type Trace = Mutable<V26TurnRecord> & {
  aiPublic?: AiPublicResearch;
  prestage?: Prestage;
  generationErrorCode?: ReturnType<typeof normalizeGenerationErrorCode>;
  statedConstrualIds?: readonly string[];
  reobserved?: unknown;
};

export function createV26PlanTransport(options: JevChoiceTransportOptions): PlanTransport {
  const transport = createJevChoiceTransport(options);
  return {
    async choose(input, callOptions) {
      const labels = Object.fromEntries(Object.entries(input.questions).map(([key, question]) => [key, question.choices]));
      const questions = Object.fromEntries(Object.entries(input.questions).map(([key, { prompt, choices }]) => [key, {
        type: 'choice' as const, instructions: prompt, criteria: Object.fromEntries(choices.map(choice => [choice, choice])),
      }]));
      const decoded = await transport.request({ state: input.state, questions }, callOptions, raw => {
        if (!jevChoiceAnswersValid(raw, labels)) throw new JevLocalTestError('invalid_response');
        const answers = Object.entries(raw as Record<string, { choice: string; probabilities: Record<string, number> }>);
        return {
          choices: Object.fromEntries(answers.map(([key, answer]) => [key, answer.choice])),
          scores: Object.fromEntries(answers.map(([key, answer]) => [key, answer.probabilities])),
        };
      });
      if (!decoded) throw new JevLocalTestError('invalid_response');
      return { ...decoded, model: transport.lastEvidence?.model ?? null };
    },
  };
}

const abortIf = (signal?: AbortSignal) => { if (signal?.aborted) throw new JevTurnError('aborted'); };
const elapsed = (start: number) => Math.max(0, Math.round(performance.now() - start));

function projectedLocal(extraction: Extraction) {
  const rejected = extraction.research.flatMap(row => {
    const verification = (row as { verification?: { rejected?: unknown[] } } | null)?.verification;
    return verification?.rejected ?? [];
  });
  return { status: extraction.status, localStatus: extraction.status, research: extraction.research, verification: { rejected } };
}

function nextFocus(memory: V26Memory, claims: readonly PartnerClaimInput[], executed: readonly ExecutedHandling[], naming: readonly NamingMove[]) {
  const destination = executed.find(item => item.handling === 'carry')?.destination;
  if (destination?.figureId) return destination.figureId;
  if (destination?.issueId) {
    const issue = memory.common.issues.find(item => item.id === destination.issueId);
    if (issue?.figures.length === 1) return issue.figures[0];
  }
  const seen = new Set([...claims.filter(claim => claim.verified !== false && claim.targets.length === 1).flatMap(claim => claim.targets),
    ...executed.filter(item => item.figures.length === 1).flatMap(item => item.figures),
    ...naming.filter(move => move.move === 'agree' || move.move === 'retract').map(move => move.figureId)]);
  return seen.size === 1 ? [...seen][0] : memory.common.currentFigure;
}

function namingCandidates(memory: V26Memory, claims: readonly PartnerClaimInput[], eliminationIdentified: string | null,
  slots: readonly string[]) {
  type Candidate = Parameters<typeof requestPlan>[1]['namingCandidates'][number];
  const offered: Candidate[] = [];
  for (const { status, figureId, name, proposalTurn } of memory.common.names) {
    if (proposalTurn === null || (status !== 'proposed_by_ai' && status !== 'proposed_by_human')) continue;
    offered.push({ figureId, name, proposalTurn, proposedBy: status === 'proposed_by_ai' ? 'ai' : 'human' });
  }
  const agreed = new Set(memory.common.names.filter(entry => entry.status === 'agreed').map(entry => entry.figureId));
  for (const claim of claims) {
    if (claim.verified === false || claim.act !== 'name_propose' || !claim.name) continue;
    const figureId = claim.targets.length === 1 ? claim.targets[0]
      : eliminationIdentified !== null && matchesEliminationScope(claim.targets, eliminationIdentified, agreed)
        ? eliminationIdentified : null;
    if (figureId !== null) offered.push({ figureId, name: claim.name, proposalTurn: claim.turn, proposedBy: 'human' });
  }
  if (memory.version === V28_MEMORY_VERSION && memory.unresolvedClaims) {
    // An unresolved name is an option for Jev. It never enters the name ledger as a proposal.
    for (const { aspect, name, quote, targets, turn } of [...memory.unresolvedClaims].reverse()) {
      if (aspect !== 'name' || !name || !quote.includes(name)) continue;
      const figureId = targets.length === 1 ? targets[0]
        : eliminationIdentified !== null && matchesEliminationScope(targets, eliminationIdentified, agreed)
          ? eliminationIdentified : null;
      // Only an identical candidate (same figure, name, proposer and turn) is a duplicate: the partner's earlier unresolved proposal
      // stays a separate option beside the AI's later proposal of the same name, so Jev, not the classification, picks the source.
      if (figureId === null || !slots.includes(figureId) || agreed.has(figureId) ||
          offered.some(candidate => candidate.figureId === figureId && candidate.name === name && candidate.proposedBy === 'human' &&
            candidate.proposalTurn === turn)) continue;
      offered.push({ figureId, name, proposalTurn: turn, proposedBy: 'human' });
    }
  }
  return offered;
}

const compatibleFigures = (left: readonly string[], right: readonly string[]) =>
  left.length === 0 || right.length === 0 || left.some(figure => right.includes(figure));

function publicInputWindow(turns: readonly PublicTurn[], lastAi: number, outside: readonly { turn: number }[]) {
  const keep = new Set(outside.map(quote => quote.turn));
  const recentStart = turns.at(-REFERENCE_LIMITS.publicTurns)?.turn ?? 1;
  return turns.filter(turn => turn.turn >= recentStart || turn.turn > lastAi || keep.has(turn.turn));
}

function addRevisit(plan: V26Plan, troubles: readonly TroubleCandidate[], memory: V26Memory, issueScoped: boolean) {
  if (plan.revisitIssueId === null) return { plan, troubles };
  const issue = memory.common.issues.find(item => item.id === plan.revisitIssueId);
  if (!issue) throw new JevTurnError('decision_failed');
  const candidate: TroubleCandidate = {
    id: `revisit:${issue.id}`, kind: issue.kind, figures: issue.figures, point: issue.point,
    evidence: issue.evidence, issueId: issue.id, judgmentRelevant: false,
  };
  const handling: V26Plan['troubles'][number] = { source: candidate.id, handling: 'revisit', ifRefused: 'repair_now',
    ...(issueScoped ? { humanRequest: null } : {}) };
  return { troubles: [...troubles, candidate], plan: { ...plan, troubles: [...plan.troubles, handling] } };
}

export function createV26TurnRuntime(options: V26TurnOptions) {
  const { client, strategy, profileSha256, observer, timeouts } = options;
  const strategyPolicy = options.strategyPolicy ?? V26_STRATEGY_POLICY;
  const issueScoped = strategyPolicy === V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY;
  const policyRuntime = issueScoped ? V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION : V26_RUNTIME_VERSION;
  // v28 = v27 (2.0's Jev questions and intervention with the role-history Terra request) plus the unified-judgment recognition and
  // records; every v28 difference below is behind `unified`, so v27 keeps its bytes. v29 = v28 plus the perceptual reading of the
  // rotation memo's regions; every v29 difference is behind `perceptual`, so v28 keeps its bytes.
  const unified = hasUnifiedJudgment(options.runtimeVersion);
  const perceptualRuntime = hasPerceptualParts(options.runtimeVersion);
  // v30 = v29 plus the own image in Terra's generation request and the feature-based naming criterion in Jev's plan (decision 0011).
  const ownImageRuntime = isV30Runtime(options.runtimeVersion);
  const roleHistory = unified || isV27Runtime(options.runtimeVersion);
  // v27 / v28 / v29 use 2.0's strategy policy; any other runtime must match its policy.
  if (roleHistory ? !issueScoped : options.runtimeVersion !== undefined && options.runtimeVersion !== policyRuntime) {
    throw new JevTurnError('invalid_state');
  }
  const runtimeVersion: V26RuntimeVersion = roleHistory ? options.runtimeVersion! : policyRuntime;
  const stateVersion: V26StateVersion = unified ? V28_STATE_VERSION : roleHistory ? V27_STATE_VERSION : V26_STATE_VERSION;
  const own = structuredClone(options.own);
  const slots = Object.freeze(own.ownAnchors.map(anchor => anchor.id));
  const binding = { slots, strategy, profileSha256, own, strategyPolicy, ...(roleHistory ? { runtimeVersion, stateVersion } : {}) };
  const attempts: V26TurnRecord[] = [];
  const completeExtraction = createV26DeferredExtraction(client, options.aiPublicTransport, own, timeouts.localMs, { roleHistory });
  let initialized: Promise<V26PrivateState> | null = null;

  function initialPrivateState() { return createV26PrivateState(slots, strategy, null, strategyPolicy, stateVersion); }
  async function initializePrivateState({ signal }: { signal?: AbortSignal } = {}) {
    abortIf(signal);
    initialized ??= (async () => {
      try {
        const memo = validateObservationMemo(await observer.observeAll(own, { signal }), own);
        return createV26PrivateState(slots, strategy, memo, strategyPolicy, stateVersion);
      } catch (error) {
        initialized = null;
        abortIf(signal);
        throw new JevTurnError('observation_failed', {
          observationPhase: 'initial', observationErrorCode: error instanceof ObservationError ? error.code : 'unavailable',
        });
      }
    })();
    const state = await initialized;
    abortIf(signal);
    return structuredClone(state);
  }

  const sensitive = (text: string) => text.includes(own.ownImage.base64) ||
    findLocalPublicationViolations(text, []).some(code => code === 'internal_image' || code === 'internal_credential');
  function safeRecord(value: unknown): unknown {
    if (typeof value === 'string') return sensitive(value) ? '[redacted]' : value;
    if (Array.isArray(value)) return value.map(safeRecord);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, safeRecord(item)]));
  }

  async function runAiTurn(input: Parameters<V26Runtime['runAiTurn']>[0]): Promise<{ text: string; privateState: V26PrivateState }> {
    const { signal } = input;
    const events = v26Events(input.events);
    const latest = events.at(-1);
    if (latest?.speaker !== 'human' || input.lastEventId != null && input.lastEventId !== latest.id) throw new JevTurnError('invalid_state');
    const started = performance.now(), turnIndex = latest.seq, aiTurn = turnIndex + 1;
    const state = validateV26PrivateState(input.privateState, binding, events);
    const precedingAttempt = state.judgments.at(-1)?.jevTurn.attemptNumber ?? 0;
    const attemptNumber = input.requestSeq ?? Math.max(precedingAttempt, attempts.at(-1)?.attemptNumber ?? 0) + 1;
    if (!Number.isSafeInteger(attemptNumber) || attemptNumber <= precedingAttempt) throw new JevTurnError('invalid_state');
    const timings: Record<string, number> = {}, counts = { terra: 0, jev: 0 };
    const trace: Trace = {
      version: runtimeVersion, turnIndex, aiTurn, lastEventId: latest.id, attemptNumber, status: 'error', publicSpeech: null,
      generationGuard: { violations: [], regenerated: false, fallback: false }, local: null, strategy,
      uptake: { status: 'failed', updates: [], undecidable: [], latencyMs: null },
      reobservationNeed: { status: 'failed', needed: false, figureId: null, point: null },
      reobservation: { status: 'not_needed' }, troubles: [], plan: null,
      planEvidence: { status: 'failed', resolutions: [], scores: null, model: null, latencyMs: null },
      intervention: { strategy, humanLedKept: [], replaced: [], destinationDropped: false }, executed: [],
      generation: { proposedName: null, proposalRecorded: false, violations: [], regenerated: false, requestSha256: null },
      timings, requestCounts: counts,
    };
    const countedClient: ChatClientLike = { complete(messages, call) {
      counts.terra++;
      return client.complete(messages, call);
    } };
    const countedTransport: PlanTransport = { choose(message, call) {
      counts.jev++;
      return options.planTransport.choose(message, call);
    } };
    const sharedCall = { timeoutMs: timeouts.decisionMs, signal };
    try {
      abortIf(signal);
      let memo = state.observationMemo;
      if (!memo || state.deferredAiExtraction) throw new JevTurnError('invalid_state');
      const perceptual = perceptualRuntime && hasRotationMemory(memo);
      const lastAi = events.filter(event => event.speaker === 'ai').at(-1)?.seq ?? 0;
      const turns = v26PublicTurns(events, turnIndex);
      const humanBatch = events.filter(event => event.seq > lastAi && event.speaker === 'human')
        .map(event => ({ id: event.id, turn: event.seq, text: event.text }));
      const recent = turns.filter(turn => turn.turn > lastAi || turn.turn >= (turns.at(-REFERENCE_LIMITS.publicTurns)?.turn ?? 1));
      const first = humanBatch[0];
      const throughFirst = v26DeferredPublicTurns(events, first.turn);
      const previousPublication = unified ? state.judgments.at(-1)?.aiPublic : undefined;
      const proposal = previousPublication?.nameProposal;
      const priorAct = proposal && previousPublication ? { turn: previousPublication.aiSeq, action: 'propose_name' as const,
        targetSlot: proposal.figureId, candidateName: proposal.name, discriminatingFeature: null, publishedFallback: false } : undefined;
      const pre = await prependAiPublic({ graph: state.graph, update: stageMemory(state.graph, first.turn, null, throughFirst),
        state: state.aiPublic, events, publicTurns: throughFirst, ...(priorAct ? { priorAct } : {}) });
      const activeIssues = state.memory.common.issues.filter(issue => ['open', 'held', 'carried'].includes(issue.state));
      const appliedClaims = pre.application.claims.flatMap(row => {
        const claim = state.aiPublic.pending?.candidates.find(c => c.candidateKey === row.candidateKey);
        return claim ? [claim] : [];
      });
      const asks = appliedClaims.filter(claim => claim.act === 'ask');
      const issuesForQuestion = (claim: typeof asks[number]) => activeIssues.filter(issue =>
        compatibleFigures(claim.targets, issue.figures) && issue.tried.some(trial =>
          trial.turn === claim.sourceTurn && (trial.what === 'repair_now' || trial.what === 'revisit')));
      const issuesByQuestion = new Map(issueScoped ? asks.map(claim => [claim, issuesForQuestion(claim)] as const) : []);
      const questionsPerIssue = new Map<string, number>();
      for (const issues of issuesByQuestion.values()) {
        for (const issue of issues) questionsPerIssue.set(issue.id, (questionsPerIssue.get(issue.id) ?? 0) + 1);
      }
      const priorAi = appliedClaims.map(claim => {
        const previousSource = claim.respondsTo && (state.graph.records as LocalClaimView[]).find(r => r.id === claim.respondsTo);
        const relevant = issueScoped ? issuesByQuestion.get(claim) ?? []
          : claim.act === 'ask' && asks.length === 1 ? issuesForQuestion(claim) : [];
        const issue = relevant.length === 1 ? relevant[0] : undefined;
        // A single question links exactly as in v1. With several questions, a link needs a scoped question and a one-to-one match
        // (an unscoped question among several cannot establish one, even if only one issue is active).
        const linked = issue && (!issueScoped || asks.length === 1 ||
          (claim.targets.length > 0 && questionsPerIssue.get(issue.id) === 1));
        return { turn: claim.sourceTurn, speaker: 'ai' as const, quote: claim.quote, act: claim.act, aspect: claim.aspect,
          targets: claim.targets, name: null, issueId: linked ? issue.id : null,
          answersTurn: previousSource ? previousSource.sourceTurn ?? null : null };
      });
      let memory = applyQuestionAnswers(state.memory, linkQuestionsAndAnswers({
        publicTurns: turns.filter(turn => turn.turn <= lastAi && !turn.nonReferential), claims: priorAi,
        previous: state.memory.qa, latestTurn: lastAi,
      }));
      const localClassifier = options.classifier as LocalGroundingOptions['classifier'] & {
        metadata?: unknown; lastEvidence?: unknown; leaks?(text: string): boolean;
      };
      const classifier = {
        get metadata() { return localClassifier.metadata; },
        get lastEvidence() { return localClassifier.lastEvidence; },
        async classify(...args: Parameters<LocalGroundingOptions['classifier']['classify']>) {
          if (args[0].segments.length) counts.jev++;
          return localClassifier.classify(...args);
        },
        ...(localClassifier.leaks ? { leaks: (value: string) => localClassifier.leaks!(value) } : {}),
      };
      const local = {
        classifier, initialUpdate: pre.update, ownImage: own.ownImage, ownAnchors: own.ownAnchors,
        timeoutMs: timeouts.localMs, researchLimits: options.researchLimits,
        ...(unified ? { unresolvedEvidence: true } : {}),
        extractor: createMemoLocalExtractor({ complete(messages, call) {
          if (messages.some(message => typeof message.content !== 'string')) throw new JevTurnError('invalid_state');
          return countedClient.complete(messages as Message[], call);
        } }, {
          getMemo: () => memo!, timeoutMs: timeouts.localMs, researchLimits: options.researchLimits, holistic: true,
        }),
      };
      const uptakeInput = { latestHuman: recent.filter(turn => turn.turn > lastAi && turn.speaker === 'human'),
        recent, rotationMemory: memo, memory, slots, aiTurn, ...(perceptual ? { perceptualParts: true as const } : {}) };
      const uptakeOptions = { timeoutMs: timeouts.localMs, signal };
      const [extraction, uptake] = await Promise.all([
        extractHumanBatch({ localGrounding: local }, { batch: humanBatch, publicTurns: turns, observationMemo: memo, graph: state.graph, slots, signal }),
        runUptake(countedClient, uptakeInput, uptakeOptions),
      ]);
      trace.local = projectedLocal(extraction);
      trace.uptake = uptake;
      timings.local = extraction.latencyMs ?? 0;
      timings.uptake = uptake.latencyMs ?? 0;
      abortIf(signal);
      let graph = extraction.graphUpdate as V26Graph;
      if (graph.lastTurn < first.turn) graph = previewReferenceUpdate(graph, pre.update, { publicTurns: throughFirst });
      if (graph.lastTurn < turnIndex) {
        const tail = v26DeferredPublicTurns(events, turnIndex);
        graph = previewReferenceUpdate(graph, stageMemory(graph, turnIndex, null, tail), { publicTurns: tail });
      }
      const graphClaims = priorClaimViews(graph, { limit: REFERENCE_LIMITS.records });
      const extractedHumanClaims = extraction.claims.filter(claim => !sensitive(claim.quote) && !sensitive(claim.name ?? '') &&
        humanBatch.some(human => human.turn === claim.turn && literalSpan(human.text, claim.quote) && claim.speaker === 'human'))
        .map(claim => {
          if (claim.verified === false || claim.issueId == null) return claim;
          const prior = graphClaims.filter(row => row.issueId === claim.issueId && row.sourceTurn < claim.turn);
          const relevant = activeIssues.filter(issue => compatibleFigures(claim.targets, issue.figures) &&
            issue.evidence.some(evidence => prior.some(row => row.sourceTurn === evidence.turn &&
              row.speaker === evidence.speaker && literalSpan(evidence.quote, row.quote) !== null)));
          return { ...claim, issueId: relevant.length === 1 ? relevant[0].id : null };
        });
      const verifiedHuman = extractedHumanClaims.filter(claim => claim.verified !== false);
      // v28 gives the rejected classification only to Jev; earlier versions keep the QA recovery path.
      const humanClaims = unified ? verifiedHuman : extractedHumanClaims;
      memory = applyPartnerClaims(memory, verifiedHuman);
      if (unified) {
        const unresolved = applyUnresolvedClaims(memory, extractedHumanClaims);
        memory = unresolved.memory;
        trace.unresolvedClaims = unresolved.added;
      }
      memory = applyUptake(memory, uptake, aiTurn);
      const qa = linkQuestionsAndAnswers({ publicTurns: turns.filter(turn => !turn.nonReferential),
        claims: [...priorAi, ...humanClaims], previous: memory.qa, latestTurn: turnIndex });
      memory = applyQuestionAnswers(memory, qa);
      const agreedNames = agreedNamesFromLedger(state.ledger);
      const view = () => buildGenerationContext({ events: turns, memory, agreedNames, observationMemo: memo, canPropose: [], aiTurn });
      const prestage = await runPrestageJev(countedTransport, {
        latestHuman: humanBatch.at(-1)!, batch: humanBatch, publicTurns: recent,
        memoState: JSON.stringify({ memo: view().memo, claims: verifiedHuman, agreedNames }), slots, undecidable: uptake.undecidable,
        ...(perceptual ? { perceptualParts: true } : {}),
      }, sharedCall);
      trace.prestage = prestage;
      trace.reobservationNeed = prestage.reobservationNeed;
      timings.prestage = prestage.latencyMs ?? 0;
      abortIf(signal);
      const need = prestage.reobservationNeed;
      if (need.status === 'ok' && need.needed && need.figureId && need.point && slots.includes(need.figureId) &&
          uptake.undecidable.some(item => item.figureId === need.figureId && item.point === need.point)) {
        const reobserveStarted = performance.now();
        try {
          const issue = { aspect: 'construal' as const, question: need.point, partnerConstrual: null };
          const deadline = AbortSignal.timeout(timeouts.observationMs);
          counts.terra++;
          const result = await observer.reobserve({ ...own, memo: structuredClone(memo), figureIds: [need.figureId], issue, ...(perceptual ? { perceptualParts: true as const } : {}) }, {
            signal: signal ? AbortSignal.any([signal, deadline]) : deadline, timeoutMs: timeouts.observationMs,
          });
          abortIf(signal);
          if (deadline.aborted || result.figures.length !== 1 || result.figures[0].figureId !== need.figureId ||
              !isDeepStrictEqual(result.issue, issue) || sensitive(JSON.stringify(result))) throw new ObservationError('invalid_response');
          const nextMemo = validateObservationMemo(mergeReobservation(memo, result), own);
          memory = applyReobservation(memory, result, need.figureId, aiTurn);
          memo = nextMemo;
          trace.reobserved = result;
          trace.reobservation = { status: 'ok' };
        } catch {
          abortIf(signal);
          trace.reobservation = { status: 'failed' };
        } finally { timings.reobservation = elapsed(reobserveStarted); }
      }

      const { candidates, eliminationIdentified } = buildTroubleCandidates({
        memory, claims: [...priorAi, ...(issueScoped ? withVerifiedAnswerQuotes(verifiedHuman, graphClaims) : verifiedHuman)],
        qa, publicTurns: turns, signals: prestage.signals, agreedNames, slots, latestTurn: turnIndex, strategyPolicy,
      });
      trace.troubles = candidates;
      const inTurn = new Set(candidates.map(candidate => candidate.issueId));
      const earlierIssues = activeIssues.filter(issue => !inTurn.has(issue.id));
      const namedIssues = unified ? earlierIssues.flatMap(({ id, kind, point, figures, state, tried, parentCoverage }) => {
        const scope = figures.length ? figures : slots;
        if (parentCoverage !== null || !scope.length || !scope.every(figureId => Object.hasOwn(agreedNames, figureId))) return [];
        return [{ id, kind, point, figures, state, tried, parents: scope.map(figureId => ({ figureId, name: agreedNames[figureId] })) }];
      }) : [];
      const coverageEligible = new Set(namedIssues.map(issue => issue.id));
      const openIssues = earlierIssues.filter(issue => !unified || (
        !coverageEligible.has(issue.id) && issue.parentCoverage?.decision !== 'covered' &&
        (issue.tried.at(-1)?.turn ?? lastAi) < lastAi &&
        (issue.state === 'held' || issue.state === 'carried' || issue.parentCoverage?.decision === 'keep' ||
          memory.qa.some(pair => pair.issueId === issue.id && pair.askedBy === 'ai' && pair.status === 'open'))
      )).map(({ id, kind, point, figures, state, tried }) => ({ id, kind, point, figures, state, ...(unified ? { tried } : {}) }));
      const priorNames = namingCandidates(memory, verifiedHuman, eliminationIdentified, slots);
      const context = view();
      const planHistory = publicInputWindow(turns, lastAi, [...context.outsideQuotes,
        ...priorNames.map(candidate => ({ turn: candidate.proposalTurn }))]);
      const answeredQa = qa.filter(pair => pair.status === 'answered' && pair.answer !== null)
        .slice(-REFERENCE_LIMITS.publicTurns);
      const planResponse = await requestPlan(countedTransport, {
        troubles: candidates, memoState: JSON.stringify({ ...context.memo, answeredQa,
          ...(unified ? { unresolvedClaims: memory.unresolvedClaims } : {}) }), publicTurns: planHistory, openIssues,
        eliminationIdentified, namingCandidates: priorNames, slots, agreedNames, strategyPolicy,
        ...(unified ? { unifiedJudgment: true, namedIssues } : {}),
        ...(ownImageRuntime ? { featureNaming: true as const } : {}),
      }, sharedCall);
      timings.plan = planResponse.evidence.latencyMs ?? 0;
      trace.planEvidence = planResponse.evidence;
      abortIf(signal);
      if (!planResponse.plan || planResponse.evidence.status !== 'ok') throw new JevTurnError('decision_failed');
      trace.plan = planResponse.plan;
      const withRevisit = addRevisit(planResponse.plan, candidates, memory, issueScoped);
      trace.troubles = withRevisit.troubles;
      const namingEvidence = { humanClaims, signals: prestage.signals, ...(unified ? { offered: priorNames } : {}) };
      const gatedNaming = unified ? gateUnifiedNamingMoves(memory, withRevisit.plan.naming, turns, aiTurn, priorNames) : null;
      if (gatedNaming) trace.namingGate = gatedNaming.decisions;
      const naming = gatedNaming?.confirmed ?? gateNamingMoves(memory, withRevisit.plan.naming, turns, aiTurn, namingEvidence);
      const { executed, record, close } = applyStrategy({ ...withRevisit.plan, naming }, withRevisit.troubles, strategy, strategyPolicy);
      trace.intervention = record;
      trace.executed = executed;
      const canPropose = naming.filter(move => move.move === 'may_propose').map(move => move.figureId);
      const humanClose = planResponse.plan.humanLead === 'close';
      const namingByFigure = new Map(naming.map(move => [move.figureId, move.move]));
      const turnDirective = {
        figureCount: slots.length, handlings: executed,
        agreements: naming.flatMap(move => move.move === 'agree' && move.name && move.mode
          ? [{ figureId: move.figureId, name: move.name, mode: move.mode }] : []),
        retractions: naming.flatMap(move => move.move === 'retract' && move.name
          ? [{ figureId: move.figureId, name: move.name }] : []),
        close: close || humanClose ? { initiator: humanClose ? 'human' as const : 'ai' as const,
          unresolvedFigures: slots.filter(slot => {
            const move = namingByFigure.get(slot);
            return move === 'retract' || move !== 'agree' && !Object.hasOwn(agreedNames, slot);
          }) } : null,
      };
      const generationStarted = performance.now();
      let generation: GenerationResult;
      try {
        if (roleHistory) {
          // v27: Terra's own projection (the whole public history in roles and the latest compact memo). Jev's materials above are
          // the shared buildGenerationContext, unchanged; the topic cue reflects this turn's verified partner claims.
          const terra = buildTerraMemo({ events: turns, memory, figures: context.memo.figures, canPropose, aiTurn, ...(perceptual ? { observationMemo: memo } : {}) });
          generation = await requestTerraGeneration(countedClient, { ...turnDirective, publicTurns: terra.publicTurns, memo: terra.memo,
            // v30: the trial's own view only (the same image and anchors the observer is bound to). The runtime alone decides it:
            // a missing rotation memory changes only the memo, uptake and re-observation, never the image or the basis sentence.
            ...(ownImageRuntime ? { ownView: { image: own.ownImage, anchors: own.ownAnchors } } : {}) },
            { timeoutMs: timeouts.generationMs, signal });
        } else {
          const restrictions = buildGenerationContext({ events: turns, memory, agreedNames, observationMemo: memo, aiTurn, canPropose });
          const generationInput: GenerationInput = { ...restrictions, ...turnDirective, matchPartnerTone: issueScoped };
          generation = await requestGeneration(countedClient, generationInput, { timeoutMs: timeouts.generationMs, signal });
        }
      } catch (error) {
        abortIf(signal);
        throw new JevTurnError('generation_failed', undefined, { generationErrorCode: normalizeGenerationErrorCode(error) });
      } finally { timings.generation = elapsed(generationStarted); }
      abortIf(signal);
      trace.generationGuard = { violations: generation.violations, regenerated: generation.regenerated, fallback: false };
      trace.generation = { ...trace.generation, violations: generation.violations, regenerated: generation.regenerated,
        requestSha256: generation.requestSha256.at(-1) ?? null,
        ...(roleHistory ? { foldedTurns: generation.foldedTurns ?? 0 } : {}) };
      if (!generation.ok) {
        if (generation.code === 'unsafe_generation') throw new JevTurnError('unsafe_generation');
        throw new JevTurnError('generation_failed', undefined, { generationErrorCode: 'invalid_response' });
      }
      const { text, proposedName, proposalRecorded, statedConstrualIds, privateRecord } = generation.output;
      if (sensitive(text)) throw new JevTurnError('unsafe_generation');
      trace.generation = { ...trace.generation, proposedName, proposalRecorded,
        ...(roleHistory && privateRecord ? { privateRecord } : {}) };
      trace.statedConstrualIds = statedConstrualIds;
      const publication: V26Event = { id: `event-${aiTurn}`, seq: aiTurn, speaker: 'ai', text };
      const resolvedIssueIds = candidates.flatMap(candidate => candidate.issueId !== null && planResponse.plan!.troubles.some(item =>
        item.source === candidate.id && item.handling === 'none') ? [candidate.issueId] : []);
      const updated = applyTurnOutcome(memory, { aiTurn, publicTurns: [...turns, { turn: aiTurn, speaker: 'ai', text }],
        troubles: withRevisit.troubles, resolvedIssueIds, executed, naming: unified ? withRevisit.plan.naming : naming, namingEvidence, publishedText: text,
        ...(unified ? { parentCoverage: { slots, decisions: planResponse.plan.parentCoverage ?? [] } } : {}),
        proposal: proposedName, proposalRecorded, statedConstrualIds, currentFigure: nextFocus(memory, verifiedHuman, executed, naming),
      });
      const textSha256 = extractionDigest(text);
      const committed: V26CommittedTurn = {
        turnIndex, lastEventId: latest.id, status: 'committed', generationGuard: trace.generationGuard,
        jevTurn: { version: runtimeVersion, attemptNumber, plan: trace.plan, intervention: record, executed },
        // v28: the recorded proposal becomes an AI claim on the reference graph at the next human turn (prependAiPublic priorAct).
        aiPublic: { aiSeq: aiTurn, textSha256, ...(unified ? { nameProposal: proposalRecorded && proposedName
          ? { figureId: proposedName.figure, name: proposedName.name } : null } : {}) },
      };
      const job: DeferredAiExtractionJob = {
        schemaVersion: 'deferred_ai_extraction_v1', eventId: publication.id, aiSeq: aiTurn, humanEventId: latest.id, requestSeq: attemptNumber,
        textSha256, memoSha256: extractionDigest(JSON.stringify(memo)),
        publicTurnsSha256: extractionDigest(JSON.stringify(v26DeferredPublicTurns(events, turnIndex))), profileSha256,
        graphRevision: graph.revision, state: 'queued', error: null,
      };
      const next = validateV26PrivateState({ ...state, ledger: v26Ledger(slots, updated), graph, memory: updated, observationMemo: memo,
        judgments: [...state.judgments, committed], aiPublic: pre.state, deferredAiExtraction: job,
      }, binding, [...events, publication]);
      trace.aiPublic = v26AiPublicResearch(memo, pre.application);
      trace.status = 'staged';
      trace.publicSpeech = text;
      return { text, privateState: next };
    } catch (error) {
      const safe = signal?.aborted ? new JevTurnError('aborted') : error instanceof JevTurnError ? error : new JevTurnError('invalid_state');
      trace.status = safe.code === 'aborted' ? 'aborted' : 'error';
      trace.errorCode = safe.code;
      if (safe.generationErrorCode) trace.generationErrorCode = safe.generationErrorCode;
      throw safe;
    } finally {
      timings.total = elapsed(started);
      const saved = safeRecord(trace) as V26TurnRecord;
      attempts.push(saved);
      try { Promise.resolve(options.onJevTurnTrace?.(structuredClone(saved))).catch(() => {}); } catch {}
    }
  }

  async function finalRequest({ events, privateState }: Parameters<V26Runtime['finalRequest']>[0], retry = false) {
    const history = v26Events(events);
    const state = validateV26PrivateState(privateState, binding, history);
    if (!state.observationMemo || state.deferredAiExtraction) throw new JevTurnError('invalid_state');
    return client.complete([
      { role: 'system', content: '二者で図形の呼び名を決める課題の参加者です。自分側の合意台帳を指定形式に整えて提出してください。' },
      { role: 'system', content: JSON.stringify({ ownLedger: state.ledger }) },
      { role: 'user', content: options.finalInstructions + (retry ? '\n指定の JSON 形式で、合意済みの名前を変えずに再提出してください。' : '') },
    ], { phase: 'final_submission', timeoutMs: timeouts.generationMs });
  }

  return Object.freeze({
    slots, initialPrivateState, initializePrivateState, runAiTurn, finalRequest,
    completeDeferredAiExtraction(privateState: unknown, events: readonly unknown[], research: unknown, signal?: AbortSignal) {
      const history = v26Events(events);
      return completeExtraction(validateV26PrivateState(privateState, binding, history), history, research as AiPublicResearch, signal);
    },
    getAttempts: () => structuredClone(attempts),
    snapshotGraph: (state: unknown, events?: readonly unknown[]) =>
      snapshotReferenceGraph(validateV26PrivateState(state, binding, events).graph),
  }) satisfies V26Runtime;
}
