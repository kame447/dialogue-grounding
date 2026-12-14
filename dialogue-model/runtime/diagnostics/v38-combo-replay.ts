import { researchHash } from '../v2/research-profile.ts';
import type { CandidateSnapshot } from '../jev-strategy-trial/extraction-contract.ts';
import type { V26Event } from '../v26/state.ts';
import type { JevChoiceInput } from '../local-grounding/jev-local-test.ts';
import { JEV_LOCAL_TEST_MODEL } from '../local-grounding/jev-local-test.ts';
import { assertJevLimits } from '../jev-strategy-trial/jev-limit-guard.ts';
import type { ComboAbort, ComboAttempt, ComboCell, ComboExtraction, ComboPost, ComboQuote, ComboRequest,
  ComboStage, ComboTurn } from '../jev-strategy-trial/v38-combo-contract.ts';
import type { ExtractionDiagnostic, ExtractionPhase, ExtractionSendResult } from '../jev-strategy-trial/extraction-contract.ts';
import { MAC_CANDIDATE_EXTRACTION_SPEC } from '../jev-strategy-trial/extraction-contract.ts';
import { serializeComboRecord } from './v38-combo-records.ts';

// A snapshot alone cannot bind all earlier public turns, in particular before
// the first judgment exists. Retain the trial and exact public prefix outside it.
export function checkpoint(cell: ComboCell, events: readonly V26Event[], memoSha256: string, saved: CandidateSnapshot) {
  if (saved.profileSha256 !== cell.profileSha256 || saved.state.strategy !== cell.strategy) {
    throw new TypeError('invalid_combo_checkpoint');
  }
  const key = researchHash({ cell, memoSha256, events });
  const snapshot = structuredClone(saved);
  return (expected: ComboCell, history: readonly V26Event[], memo: string) => {
    if (researchHash({ cell: expected, memoSha256: memo, events: history }) !== key) {
      throw new TypeError('invalid_combo_checkpoint');
    }
    return structuredClone(snapshot);
  };
}

export function jevBytes({ state, questions }: JevChoiceInput) {
  assertJevLimits({ state, questions });
  return Buffer.from(JSON.stringify({ model: JEV_LOCAL_TEST_MODEL, state, questions }));
}
export function terraBytes(messages: readonly unknown[]) {
  return Buffer.from(JSON.stringify({ purpose: 'visual_observation', messages }));
}

type Sent = { post: ComboPost; body: Buffer; overflow: boolean | null };
export class ReplayAbort extends Error {
  constructor(reason: ComboAbort) { super(reason); }
}

// One exchange per human turn. Only the mock dispatch boundary issues post numbers.
// Bodies live solely in this comparison object and are never passed to the serializer.
export class ReplayExchange {
  readonly sent: Sent[] = [];
  readonly diagnostics: ExtractionDiagnostic[] = [];
  stopped: { reason: ComboAbort; phase: ExtractionPhase; attempt: 1 | 2 } | null = null;
  offset = 0;

  check() {
    if (this.stopped) throw new ReplayAbort(this.stopped.reason);
  }

  async settle<T>(work: () => Promise<T>): Promise<T> {
    this.check();
    try { return await work(); } finally { this.check(); }
  }

  send(stage: ComboStage, body: Buffer, attempt = 1) {
    this.check();
    const seq = this.offset + this.sent.length + 1;
    const post: ComboPost = { seq, attempt, stage, httpStatus: 200, modelMatched: true, late: false,
      hasFinishReason: null, hasUsage: null, transport: 'mock' };
    this.sent.push({ post, body, overflow: null });
  }

  extract(phase: ExtractionPhase, messages: readonly unknown[], deny: boolean,
    mock: (attempt: 1 | 2) => ExtractionSendResult): ExtractionSendResult {
    this.check();
    const attempt = this.sent.some(row => row.post.stage === phase) ? 2 : 1;
    if (deny) {
      this.stopped = { reason: 'budget', phase, attempt };
      // Model the client's catch path. Its synthetic postCount must never enter the ledger.
      return { kind: 'network', postCount: 1, httpStatus: null, usage: { inputTokens: null, outputTokens: null },
        serviceTier: { requested: null, served: null } };
    }
    this.send(phase, terraBytes(messages), attempt);
    const row = this.sent.at(-1)!;
    const result = mock(attempt);
    const ok = result.kind === 'ok';
    row.post = { ...row.post, httpStatus: result.httpStatus,
      modelMatched: ok ? result.model === 'gpt-6.1-terra' : result.kind === 'model_mismatch' ? false : null,
      hasFinishReason: ok ? result.finishReason !== null : null,
      hasUsage: ok ? result.usage.inputTokens !== null || result.usage.outputTokens !== null : null };
    if (result.kind === 'model_mismatch' || result.kind === 'aborted') this.stopped = { reason: result.kind, phase, attempt };
    return result;
  }

  observe(value: boolean | null) {
    const row = this.sent.at(-1);
    if (row && (row.post.stage === 'local_extraction' || row.post.stage === 'ai_extraction')) row.overflow = value;
  }

  requests(other?: ReplayExchange): ComboRequest[] {
    const pages = new Map<ComboStage, number>();
    return this.sent.map(({ post: { seq, stage }, body }, index) => {
      const reference = other?.sent[index];
      const page = ['prestage', 'plan', 'detail'].includes(stage) ? (pages.get(stage) ?? 0) + 1 : null;
      if (page) pages.set(stage, page);
      return { seq, stage, page, bytes: body.byteLength, equal: other ?
        !!reference && stage === reference.post.stage && body.equals(reference.body) : null };
    });
  }

  extraction(cell: ComboCell, diagnostic: ExtractionDiagnostic, turn: number, quotes: ComboQuote[]) {
    const { stats, eventId, requestSeq } = diagnostic;
    const { phase, targetLength, keptTurns, omittedTurns, firstAttemptOk, repairSkipped } = stats;
    const key = { cell, eventId, requestSeq, phase };
    const human = phase === 'local_extraction';
    const sent = this.sent.filter(row => row.post.stage === phase);
    const stop = this.stopped?.phase === phase ? this.stopped : null;
    const attempts: ComboAttempt[] = sent.map(({ post, overflow }) => {
      const data = stats.attempts.find(a => a.attempt === post.attempt);
      if (!data) throw new Error('missing_attempt_stats');
      const { attempt, repairCode, failureStage, code, elapsedMs, rawJsonOk, exactConcat, gapCount, gapUnits, unitCount } = data;
      return { ...key, attempt, repairCode, posts: [post.seq], failureStage, code, elapsedMs: Math.round(elapsedMs),
        overflowDeclared: overflow, rawJsonOk, exactConcat, gapCount, gapUnits, unitCount };
    });
    const accepted = quotes.filter(q => q.turn === turn && q.accepted);
    const coverage = new Uint8Array(targetLength);
    let overlap = 0;
    for (const { start, end } of accepted) {
      if (start < 0 || end > targetLength || end <= start) throw new Error('invalid_quote_range');
      for (let i = start; i < end; i++) if (coverage[i]++) overlap++;
    }
    const covered = coverage.filter(n => n > 0).length;
    const ok = stop ? null : stats.finalOk;
    const row: ComboExtraction = {
      ...key, turn, speaker: human ? 'human' : 'ai', targetLength, keptTurns, omittedTurns,
      deadlineMs: MAC_CANDIDATE_EXTRACTION_SPEC.limits[phase].totalMs, elapsedMs: Math.round(stats.totalMs),
      firstAttemptOk: stop?.attempt === 1 ? null : firstAttemptOk, finalOk: ok,
      acceptedAttempt: stop ? null : stats.acceptedAttempt, repairSkipped: stop ? null : repairSkipped,
      finalStage: stop ? null : stats.finalStage, finalCode: stop ? null : stats.finalCode,
      acceptedUnits: stop ? null : accepted.length, coveredLength: stop ? null : covered,
      missingLength: stop ? null : targetLength - covered, overlapLength: stop ? null : overlap,
      fallback: stop ? null : ok ? 'none' : human ? 'whole_utterance_guard' : 'unassessed',
      publishedStatus: human ? null : stop ? 'running' : ok ? 'assessed' : 'unassessed',
      logicalAttempts: stop?.attempt ?? sent.length, rejectedAttempt: stop?.attempt ?? null, rejection: stop?.reason ?? null,
    };
    return { row, attempts };
  }

  serialize(turn: ComboTurn, quotes: ComboQuote[]) {
    const result = [serializeComboRecord('cell', turn.cell), serializeComboRecord('turn', turn)];
    for (const { post } of this.sent) result.push(serializeComboRecord('post', post));
    for (const quote of quotes) result.push(serializeComboRecord('quote', quote));
    for (const diagnostic of this.diagnostics) {
      const { row, attempts } = this.extraction(turn.cell, diagnostic,
        diagnostic.stats.phase === 'local_extraction' ? turn.turn : turn.turn + 1, quotes);
      result.push(serializeComboRecord('extraction', row));
      for (const attempt of attempts) result.push(serializeComboRecord('attempt', attempt));
    }
    return result;
  }
}
