import { isDeepStrictEqual } from 'node:util';
import { priorClaimViews, summarizeLocalIssues } from '../local-grounding/derive.ts';
import { AI_PUBLIC_ERROR_CODES, AiPublicError, createMemoAiExtractor, emptyAiEvidence, memoAiExtractionPrompt } from '../local-grounding/extract-ai.ts';
import { AI_FUNCTION_INSTRUCTIONS, AI_SUPPORT_INSTRUCTIONS, createJevAiFunctionClassifier, createJevAiSupportChecker } from '../local-grounding/jev-ai-public.ts';
import type { JevChoiceEvidence, JevChoiceTransportOptions } from '../local-grounding/jev-local-test.ts';
import type { AiPublicApplication, AiPublicPending, AiPublicResearch, AiStageEvidence } from '../local-grounding/contract.ts';
import { verifyAiPublicUpdate } from '../local-grounding/verify-ai.ts';
import { hasPartGeometry } from '../observation/part-consumers.ts';
import { hasRotationMemory } from '../decision/rotation-memory-guidance.ts';
import type { ObservationInput, ObservationMemo } from '../observation/contract.ts';
import { REFERENCE_LIMITS } from '../memory/reference-graph.mjs';
import { extractionDigest } from '../v2/deferred-ai-extraction.ts';
import { findLocalPublicationViolations } from '../v2/generation-guard.ts';
import { JevTurnError } from '../v2/jev-turn.ts';
import type { ChatClientLike } from './contract.ts';
import { v26DeferredPublicTurns } from './state.ts';
import type { V26Event, V26PrivateState } from './state.ts';

export function v26AiPublicResearch(memo: ObservationMemo, application: AiPublicApplication): AiPublicResearch {
  return {
    phase: 'ai_public_claims', application, pending: null, observationMemo: null,
    stages: { ai_extraction: emptyAiEvidence(), ai_function: emptyAiEvidence(), ai_support: emptyAiEvidence() },
    prompts: {
      extraction: { version: 1, sha256: extractionDigest(memoAiExtractionPrompt(undefined, false, hasPartGeometry(memo), hasRotationMemory(memo))) },
      function: { version: 1, sha256: extractionDigest(AI_FUNCTION_INSTRUCTIONS) },
      support: { version: 1, sha256: extractionDigest(AI_SUPPORT_INSTRUCTIONS) },
    },
  };
}

function stageEvidence(evidence: JevChoiceEvidence | null): AiStageEvidence {
  if (!evidence) return emptyAiEvidence();
  const { status, model, responseId, callIndex, costUsd, error } = evidence;
  return { status, calls: 1, model, responseId, callIndex, costUsd, error, choices: [] };
}

export function createV26DeferredExtraction(client: ChatClientLike, transport: JevChoiceTransportOptions,
  own: ObservationInput, timeoutMs: number) {
  const extractor = createMemoAiExtractor(client);
  const classifier = createJevAiFunctionClassifier(transport);
  const support = createJevAiSupportChecker(transport);
  const hasLeak = (value: unknown) => {
    const text = JSON.stringify(value);
    return text.includes(own.ownImage.base64) ||
      findLocalPublicationViolations(text, []).some(code => code === 'internal_image' || code === 'internal_credential');
  };

  return async (state: V26PrivateState, events: readonly V26Event[], research: AiPublicResearch,
    signal?: AbortSignal): Promise<AiPublicPending> => {
    const job = state.deferredAiExtraction, memo = state.observationMemo;
    const publication = events.find(e => e.id === job?.eventId);
    if (!job || job.state !== 'running' || !memo || !publication || !research?.application ||
        !isDeepStrictEqual(research.prompts, v26AiPublicResearch(memo, research.application).prompts)) {
      throw new JevTurnError('invalid_state');
    }
    const publicTurns = v26DeferredPublicTurns(events, job.aiSeq - 1);
    const input = {
      turn: job.aiSeq - 1, aiSeq: job.aiSeq, candidateText: publication.text, publicTurns,
      ownSlots: [...state.graph.slots!], ownAnchors: own.ownAnchors, observations: memo,
      issueSummary: summarizeLocalIssues(state.graph),
    };
    const pending: AiPublicPending = { aiSeq: job.aiSeq, textSha256: job.textSha256, candidates: [], status: 'empty', reasons: [] };
    research.observationMemo = { version: 1, sha256: job.memoSha256 };
    research.stages = { ai_extraction: emptyAiEvidence(), ai_function: emptyAiEvidence(), ai_support: emptyAiEvidence() };
    const timeLimit = AbortSignal.timeout(timeoutMs);
    const active = signal ? AbortSignal.any([signal, timeLimit]) : timeLimit;
    const deadline = performance.now() + timeoutMs;
    const options = () => {
      if (signal?.aborted) throw new JevTurnError('aborted');
      if (active.aborted || performance.now() >= deadline) throw new AiPublicError('timeout');
      return { timeoutMs: Math.max(1, Math.ceil(deadline - performance.now())), signal: active };
    };
    let stage: keyof AiPublicResearch['stages'] = 'ai_extraction';
    try {
      if (hasLeak(input)) throw new AiPublicError('invalid_input');
      const call = extractor.start(input, options());
      let segments;
      try { segments = await call.result; }
      finally { research.stages.ai_extraction = call.evidence; }
      options();
      pending.reasons.push(...call.diagnostics.rejected.map(entry => entry.reason));
      if (!segments.length) {
        pending.reasons.push('empty_extraction');
        research.stages.ai_function.status = 'skipped';
        research.stages.ai_support.status = 'skipped';
      } else {
        const functionInput = {
          turn: input.turn, aiSeq: input.aiSeq, candidateText: input.candidateText, publicTurns, segments,
          priorClaims: priorClaimViews(state.graph, { limit: REFERENCE_LIMITS.records }),
        };
        stage = 'ai_function';
        if (hasLeak(functionInput)) throw new AiPublicError('invalid_response');
        let verdicts;
        try { verdicts = await classifier.classify(functionInput, options()); }
        finally { research.stages.ai_function = stageEvidence(classifier.lastEvidence); }
        research.stages.ai_function.choices = verdicts.map((v, index) => ({
          segmentId: `segment_${index + 1}`, act: v.act as typeof research.stages.ai_function.choices[number]['act'],
          respondsToClaimId: v.respondsToClaimId, rawScore: v.rawScore,
        }));
        const checked = segments.filter(s => verdicts.some(v => v.segmentId === s.segmentId && !['acknowledge', 'unknown'].includes(v.act)));
        stage = 'ai_support';
        let supports: Awaited<ReturnType<typeof support.check>> = [];
        if (checked.length) {
          try { supports = await support.check({ ...functionInput, segments: checked, verdicts }, options()); }
          finally { research.stages.ai_support = stageEvidence(support.lastEvidence); }
          research.stages.ai_support.choices = supports.map(v => ({
            segmentId: `segment_${segments.findIndex(s => s.segmentId === v.segmentId) + 1}`, support: v.support, rawScore: v.rawScore,
          }));
        } else research.stages.ai_support.status = 'skipped';
        options();
        const verified = verifyAiPublicUpdate({ graph: state.graph, aiSeq: input.aiSeq, candidateText: input.candidateText,
          publicTurns, segments, verdicts, supports });
        pending.candidates = verified.candidates;
        pending.reasons.push(...verified.rejected.map(r => r.reason), ...verified.diagnostics);
        pending.status = pending.candidates.length ? pending.reasons.length ? 'partial' : 'ready' : 'empty';
      }
    } catch (error) {
      if (signal?.aborted) throw new JevTurnError('aborted');
      const code = timeLimit.aborted ? 'timeout' : error instanceof AiPublicError && AI_PUBLIC_ERROR_CODES.includes(error.code)
        ? error.code : research.stages[stage].error ?? 'unavailable';
      research.stages[stage] = { ...research.stages[stage], status: 'error', choices: [], error: code };
      pending.status = 'failed';
      pending.reasons.push(code);
    }
    pending.reasons = [...new Set(pending.reasons)];
    research.pending = pending;
    return pending;
  };
}
