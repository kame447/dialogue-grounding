import { isDeepStrictEqual } from 'node:util';
import type { FigureId, OwnConstrual, PublicTurn } from '../v26/contract.ts';
import type { Referents } from './attention.ts';
import { resolvePublicQuote } from './evidence.ts';
import type { EvidenceTable, IssueRef, MentionId, QuoteId, UnlocatedQuote, VerifiedQa } from './evidence.ts';
import { issueTrialFacts } from './memory.ts';
import type { IssueTrialFacts, TrialAttempt, TrialMemory } from './memory.ts';
import { currentNamingAgreement, recordNamingGrounds } from './naming.ts';
import type { NamingAgreement, NamingProposal, NamingWithdrawal } from './naming.ts';
import type { V38Context } from './v38-variant.ts';
import { projectV38Judgment } from './transition-v38.ts';

export type ReferentSnapshot =
  | Readonly<{ status: 'unavailable' | 'not_applicable' }>
  | Readonly<{ status: 'recorded'; throughTurn: number; values: Referents; unknown: readonly MentionId[] }>;
type MentionReading =
  | Readonly<{ status: 'unavailable' | 'not_applicable' | 'unknown' }>
  | Readonly<{ status: 'recorded'; throughTurn: number; figures: readonly FigureId[] }>;
export type ReferentFact = Readonly<{
  id: MentionId;
  quoteId: QuoteId;
  before: MentionReading;
  after: MentionReading;
  change: 'changed' | 'unchanged' | 'unavailable' | 'not_applicable' | 'unknown';
}>;
export type OwnObservationFact =
  | Readonly<{ status: 'unavailable' | 'not_applicable' | 'unchanged' }>
  | Readonly<{ status: 'updated'; updates: readonly Readonly<{
    id: string;
    before: OwnConstrual | null;
    after: OwnConstrual;
    triggerQuoteIds: readonly QuoteId[];
  }>[] }>;
export type ProgressQaFact = VerifiedQa & Readonly<{ change: 'new' | 'updated' | 'unchanged' | 'unavailable' }>;
export type ProgressNamingFact = Readonly<{
  figureId: FigureId;
  proposals: readonly NamingProposal[];
  agreement: NamingAgreement | null;
  lastWithdrawal: NamingWithdrawal | null;
}>;
export type IssueProgressFact = Readonly<{
  issue: IssueRef;
  quoteIds: readonly QuoteId[];
  unlocatedEvidence?: readonly UnlocatedQuote[];
  questionIds: readonly string[];
  namingFigureIds: readonly FigureId[];
  mentionIds: readonly MentionId[];
  latestAiQuoteIds: readonly QuoteId[];
  trial: IssueTrialFacts | null;
}>;
export type ProgressFacts = Readonly<{
  qa: readonly ProgressQaFact[];
  naming: readonly ProgressNamingFact[];
  referents: readonly ReferentFact[];
  ownObservation: OwnObservationFact;
  latestAi: QuoteId | null;
  issueFacts: readonly IssueProgressFact[];
}>;
export type ProgressInput = Readonly<{
  evidence: EvidenceTable;
  memory: TrialMemory;
  previousQa?: readonly VerifiedQa[] | null;
  figures?: readonly FigureId[];
  referents?: Readonly<{ before: ReferentSnapshot; after: ReferentSnapshot }>;
  ownObservation?: OwnObservationFact;
}>;

function readMention(snapshot: ReferentSnapshot, id: MentionId, quoteTurn: number): MentionReading {
  if (snapshot.status !== 'recorded') return { status: snapshot.status };
  if (snapshot.throughTurn < quoteTurn) return { status: 'not_applicable' };
  if (snapshot.unknown.includes(id)) return { status: 'unknown' };
  const figures = Object.hasOwn(snapshot.values, id) ? snapshot.values[id] : undefined;
  return figures ? { status: 'recorded', throughTurn: snapshot.throughTurn, figures: [...figures] } : { status: 'unavailable' };
}

function sameFigureSet(first: readonly FigureId[], second: readonly FigureId[]): boolean {
  const previous = new Set(first);
  const current = new Set(second);
  return previous.size === current.size && [...previous].every(figure => current.has(figure));
}

function mentionChange(before: MentionReading, after: MentionReading): ReferentFact['change'] {
  if (before.status === 'not_applicable' || after.status === 'not_applicable') return 'not_applicable';
  if (before.status === 'unavailable' || after.status === 'unavailable') return 'unavailable';
  if (before.status !== 'recorded' || after.status !== 'recorded') return 'unknown';
  return sameFigureSet(before.figures, after.figures) ? 'unchanged' : 'changed';
}

function answerSignature(answer: VerifiedQa['answer']): readonly string[] {
  if (!answer) return [];
  return answer.polarity === 'mixed'
    ? [answer.polarity, answer.yesQuoteId, answer.noQuoteId]
    : [answer.polarity, answer.quoteId];
}

/** Material for the separate judgment questions; a change in recorded facts carries no judgment of shared progress. */
export function buildProgressFacts(input: ProgressInput): ProgressFacts {
  const { evidence, memory, referents, ownObservation = { status: 'unavailable' } } = input;
  const previousQa = input.previousQa === undefined ? memory.qa : input.previousQa;
  const prior = new Map(previousQa?.map(row => [row.id, row]));
  const qa = evidence.qa.map((row): ProgressQaFact => {
    const before = prior.get(row.id);
    if (previousQa === null) return { ...row, change: 'unavailable' };
    if (!before) return { ...row, change: 'new' };
    const same = before.status === row.status && before.questionQuoteId === row.questionQuoteId &&
      before.issueId === row.issueId && before.attemptId === row.attemptId && sameFigureSet(before.figures, row.figures) &&
      JSON.stringify([answerSignature(before.answer), ...(before.previousAnswers ?? []).map(answerSignature)]) ===
      JSON.stringify([answerSignature(row.answer), ...(row.previousAnswers ?? []).map(answerSignature)]);
    return { ...row, change: same ? 'unchanged' : 'updated' };
  });

  const figureIds = new Set(input.figures ?? [
    ...evidence.existingIssues.flatMap(issue => issue.figures),
    ...evidence.namingGrounds.map(ground => ground.figureId),
    ...memory.naming.proposals.map(proposal => proposal.figureId),
  ]);
  // Current public grounds are part of this hand's facts. The stored ledger still determines agreement and withdrawal.
  const { proposals } = recordNamingGrounds(memory.naming, evidence, evidence.namingGrounds);
  const naming = [...figureIds].map((figureId): ProgressNamingFact => ({
    figureId,
    proposals: proposals.filter(proposal => proposal.figureId === figureId),
    agreement: currentNamingAgreement(memory.naming, figureId) ?? null,
    lastWithdrawal: memory.naming.withdrawals.filter(row => row.agreement.proposal.figureId === figureId).at(-1) ?? null,
  }));

  const mentionFacts = Object.entries(evidence.mentions).flatMap(([key, quoteId]): ReferentFact[] => {
    const quote = quoteId && evidence.quotes[quoteId];
    if (!quoteId || !quote) return [];
    const id = key as MentionId;
    const before = readMention(referents?.before ?? { status: 'unavailable' }, id, quote.turn);
    const after = readMention(referents?.after ?? { status: 'unavailable' }, id, quote.turn);
    return [{ id, quoteId, before, after, change: mentionChange(before, after) }];
  });

  function issueFacts(issue: IssueRef, sources: readonly QuoteId[], figures: readonly FigureId[], unlocatedEvidence?: readonly UnlocatedQuote[]): IssueProgressFact {
    const related = evidence.links.filter(link => link.issue.kind === issue.kind && link.issue.id === issue.id && link.relation !== 'unrelated');
    const quoteIds = [...new Set([...sources, ...related.map(link => link.quoteId)])];
    const latestAiTurn = evidence.latestAi && evidence.quotes[evidence.latestAi]?.turn;
    const latestAiQuoteIds = quoteIds.filter(id => {
      const quote = evidence.quotes[id];
      return quote?.speaker === 'ai' && quote.turn === latestAiTurn;
    });
    return {
      issue, quoteIds, ...(unlocatedEvidence && { unlocatedEvidence }),
      questionIds: issue.kind === 'existing' ? qa.filter(row => row.issueId === issue.id).map(row => row.id) : [],
      namingFigureIds: figures.filter(id => figureIds.has(id)),
      mentionIds: mentionFacts.filter(fact => quoteIds.includes(fact.quoteId)).map(fact => fact.id),
      latestAiQuoteIds,
      trial: issue.kind === 'existing' ? issueTrialFacts(memory, issue.id, qa) : null,
    };
  }
  return {
    qa, naming, referents: mentionFacts, ownObservation, latestAi: evidence.latestAi,
    issueFacts: [
      ...evidence.existingIssues.map(issue => issueFacts({ kind: 'existing', id: issue.id }, issue.evidence, issue.figures, issue.unlocatedEvidence)),
      ...evidence.localIssues.map(issue => issueFacts({ kind: 'local', id: issue.id }, [issue.quoteId], [])),
    ],
  };
}

function projectTrialFacts(trial: IssueTrialFacts, includeQuote: (id: QuoteId) => boolean, v38?: V38Context) {
  const attempts = trial.attempts.map(row => row.attempt);
  const recentAttemptIds = attempts.filter(row => row.kind !== 'observation').slice(-3).map(row => row.id);
  const byKind: Partial<Record<TrialAttempt['kind'], number>> = {};
  const lastByKind: Partial<Record<TrialAttempt['kind'], string>> = {};
  const lastHumanByKind: Partial<Record<'carry' | 'hold', string>> = {};
  let lastDepartureId: string | null = null;
  let lastRepairOrConsultId: string | null = null;
  for (const attempt of attempts) {
    const { kind, id } = attempt;
    byKind[kind] = (byKind[kind] ?? 0) + 1;
    lastByKind[kind] = id;
    if (kind === 'hold' || kind === 'carry') {
      lastDepartureId = id;
      if (attempt.origin.kind === 'human') lastHumanByKind[kind] = id;
    }
    if (kind === 'repair_now' || kind === 'consult') lastRepairOrConsultId = id;
  }
  const milestones = {
    lastDepartureId,
    ...(lastByKind.carry && lastByKind.carry !== lastDepartureId && { lastCarryId: lastByKind.carry }),
    ...(lastByKind.hold && lastByKind.hold !== lastDepartureId && { lastHoldId: lastByKind.hold }),
    ...(lastHumanByKind.carry && lastHumanByKind.carry !== lastByKind.carry && { lastHumanCarryId: lastHumanByKind.carry }),
    ...(lastHumanByKind.hold && lastHumanByKind.hold !== lastByKind.hold && { lastHumanHoldId: lastHumanByKind.hold }),
    lastRepairOrConsultId,
    lastRevisitId: lastByKind.revisit ?? null,
  };
  const retainedIds = new Set([...recentAttemptIds, ...Object.values(milestones)]);

  return {
    issueId: trial.issueId,
    ...(v38 && trial.gap && includeQuote(trial.gap.quoteId) && { gap: trial.gap }),
    ...(v38 && trial.adjustments && {
      adjustments: trial.adjustments.slice(-2).map(row => projectV38Judgment(row, v38.variant, includeQuote)),
    }),
    attempts: trial.attempts.filter(({ attempt }) => retainedIds.has(attempt.id)).map(({ attempt, questions }) => ({
      attempt: {
        ...attempt,
        evidence: attempt.evidence.filter(includeQuote),
        ...('origin' in attempt && attempt.origin?.kind === 'human' && {
          origin: { ...attempt.origin, evidence: attempt.origin.evidence.filter(includeQuote) },
        }),
      },
      questions,
    })),
    recentAttemptIds,
    ...milestones,
    otherWorkSinceLast: {
      count: trial.otherWorkSinceLast.length,
      issueIds: [...new Set(trial.otherWorkSinceLast.map(row => row.issueId))],
      latestTurn: trial.otherWorkSinceLast.reduce<number | null>((latest, { turn }) => Math.max(latest ?? turn, turn), null),
    },
    attemptCounts: { total: attempts.length, firstTurn: attempts[0]?.turn ?? null, byKind },
    parentCoverage: trial.parentCoverage,
  };
}

/** Project established facts for Jev. Archived citations are available only in the public prefix. */
export function projectProgressInput(progress: ProgressFacts, evidence: EvidenceTable, publicTurns: readonly PublicTurn[],
  planReferents?: ReferentSnapshot, v38?: V38Context) {
  const turns = new Map(publicTurns.filter(turn => turn.turn <= evidence.throughTurn).map(turn => [turn.turn, turn]));
  const quotes = { ...evidence.quotes };
  function includeQuote(id: QuoteId): boolean {
    if (Object.hasOwn(quotes, id)) return true;
    const quote = resolvePublicQuote(turns, id);
    if (!quote) return false;
    quotes[id] = quote;
    return true;
  }

  const { latestAi: _latestAi, ...facts } = progress;
  const projected = {
    ...facts,
    naming: facts.naming.map(row => {
      const projectAgreement = (agreement: NamingAgreement) => {
        const { proposal, ...rest } = agreement;
        const proposalIndex = row.proposals.findIndex(candidate => isDeepStrictEqual(proposal, candidate));
        return proposalIndex === -1 ? agreement : { ...rest, proposalIndex };
      };
      return {
        ...row,
        agreement: row.agreement && projectAgreement(row.agreement),
        lastWithdrawal: row.lastWithdrawal && { ...row.lastWithdrawal, agreement: projectAgreement(row.lastWithdrawal.agreement) },
      };
    }),
    referents: facts.referents.flatMap(({ after, ...fact }): (Omit<ReferentFact, 'after'> & { after?: MentionReading })[] => {
      if (fact.before.status === 'unavailable' && after.status === 'unavailable') return [];
      const quote = evidence.quotes[fact.quoteId];
      return [planReferents && quote && isDeepStrictEqual(after, readMention(planReferents, fact.id, quote.turn)) ? fact : { ...fact, after }];
    }),
    issueFacts: facts.issueFacts.filter(({ issue }) => issue.kind === 'existing').map(row => ({
      ...row, trial: row.trial && projectTrialFacts(row.trial, includeQuote, v38),
    })),
  };
  return { progress: projected, quotes };
}
