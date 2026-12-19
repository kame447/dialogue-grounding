import type { FigureId } from '../v26/contract.ts';
import type { WorkTarget } from './attention.ts';
import { V34_MEMORY_VERSION } from './contract.ts';
import type { EvidenceIssue, QuoteId, VerifiedQa } from './evidence.ts';
import { currentNamingAgreement, emptyNamingLedger } from './naming.ts';
import type { NamingLedger } from './naming.ts';
import type { V38Judgment } from './transition-v38.ts';
import type { V41Evaluation, V41SavedRecognition } from './visual-contract.ts';

export type TrialOrigin =
  | Readonly<{ kind: 'ai' }>
  | Readonly<{ kind: 'human'; requestId: string; evidence: readonly QuoteId[] }>;
type AttemptRecord = Readonly<{
  id: string; turn: number; evidence: readonly QuoteId[];
  /** The legacy repair bucket also contains confirmations of the scope of a human request. */
  executedAs?: 'confirm_request' | 'repair_before_revisit';
}>;
export type TrialAttempt = AttemptRecord & (
  | Readonly<{ kind: 'observation' }>
  | Readonly<{ kind: 'in_progress'; origin?: TrialOrigin }>
  | Readonly<{ kind: 'repair_now' | 'consult' | 'revisit' }>
  // v41: information gathering on an undetermined issue (not a repair; it never discloses a gap).
  | Readonly<{ kind: 'gather' }>
  // Older trial records predate origin attribution. New turns always record it.
  | Readonly<{ kind: 'practical'; origin?: TrialOrigin }>
  | Readonly<{ kind: 'hold'; origin: TrialOrigin }>
  | Readonly<{ kind: 'carry'; origin: TrialOrigin; destination: WorkTarget }>
);
/**
 * v41: the AI only proposed or consulted about moving to other work (the partner leads the current work). This is not an
 * attempt: it is not a carry, not a revisit, and not a move that took place, so it stays outside `attempts`, which C reads
 * as the work done. Whether it was accepted, refused or started is settled by the next public reply and A's next recognition.
 */
export type ProposedMove = Readonly<{
  id: string; turn: number; evidence: readonly QuoteId[]; kind: 'carry' | 'revisit'; destination: WorkTarget;
}>;
export type IssueResolution = Readonly<{ turn: number; evidence: readonly [QuoteId, ...QuoteId[]] }>;
export type ParentAgreementRef = Readonly<{ figureId: FigureId; name: string; agreementTurn: number }>;
export type ParentCoverage = Readonly<{
  turn: number;
  decision: 'covered' | 'keep_open';
  parents: readonly ParentAgreementRef[];
}>;
/** Where the gap came from. A suspected gap is the AI's own unspoken noticing, tied to the partner's quote that prompted it. */
export type IssueAspect = 'whole' | 'contrast' | 'orientation' | 'naming' | 'other';
export type GapLabel = 'explicit' | 'unnarrowed' | 'mismatch' | 'doubtful' | 'undetermined';
export type IssueGap = Readonly<{
  origin: 'explicit' | 'suspected';
  /** v38 preserves the original choice and distinguishes an unknown target from an empty set. */
  gapLabel?: GapLabel;
  targetUncertain?: true;
  quoteId: QuoteId;
  aspect: IssueAspect;
  /** Turn of the first published AI hold or repair on this gap. Absent until the gap has been raised in public. */
  publiclyDisclosedTurn?: number;
}>;
export type SavedEvaluation = V41Evaluation & Readonly<{
  turn: number;
  attempt: Readonly<Pick<TrialAttempt, 'kind' | 'turn'>> | null;
}>;
export type TrialIssue = EvidenceIssue & Readonly<{
  evaluations?: readonly SavedEvaluation[];
  /** v41: A's latest recognition of this issue. Turns where A did not recognize it leave it unchanged. */
  latestRecognition?: V41SavedRecognition;
  targetCorrections?: readonly Readonly<{ turn: number; before: readonly FigureId[]; after: readonly FigureId[]; evidence: readonly QuoteId[] }>[];
  attempts: readonly TrialAttempt[];
  /** Proposals to move away from or back to this issue. Only records written before researcher policy #31614 carry it (read, never written). */
  proposedMoves?: readonly ProposedMove[];
  adjustments?: readonly V38Judgment[];
  resolution: IssueResolution | null;
  parentCoverage: readonly ParentCoverage[];
  gap?: IssueGap;
}>;
export type TrialMemory = Readonly<{
  version: typeof V34_MEMORY_VERSION;
  issues: readonly TrialIssue[];
  qa: readonly VerifiedQa[];
  naming: NamingLedger;
}>;
export type TrialUpdates = Readonly<{
  evaluations?: readonly (V41Evaluation & { turn: number })[];
  recognitions?: readonly (V41SavedRecognition & Readonly<{ issueId: string }>)[];
  targetCorrections?: readonly Readonly<{ issueId: string; figures: readonly FigureId[]; evidence: readonly QuoteId[]; turn: number }>[];
  adjustments?: readonly V38Judgment[];
  newIssues?: readonly (EvidenceIssue & Readonly<{ gap?: IssueGap }>)[];
  /** First public raising of a suspected gap (published hold or repair). */
  disclosures?: readonly Readonly<{ issueId: string; turn: number }>[];
  evidence?: readonly Readonly<{ issueId: string; quoteIds: readonly QuoteId[] }>[];
  attempts?: readonly Readonly<{ issueId: string; attempt: TrialAttempt }>[];
  proposedMoves?: readonly Readonly<{ issueId: string; move: ProposedMove }>[];
  resolutions?: readonly Readonly<{ issueId: string; resolution: IssueResolution }>[];
  parentCoverage?: readonly Readonly<{ issueId: string; coverage: ParentCoverage }>[];
  qa?: readonly VerifiedQa[];
  naming?: NamingLedger;
}>;

export function createTrialMemory(updates: TrialUpdates = {}): TrialMemory {
  return applyTrialUpdates({ version: V34_MEMORY_VERSION, issues: [], qa: [], naming: emptyNamingLedger() }, updates);
}

function copyOrigin(origin: TrialOrigin): TrialOrigin {
  return origin.kind === 'human'
    ? Object.freeze({ ...origin, evidence: Object.freeze([...origin.evidence]) })
    : Object.freeze({ kind: 'ai' });
}

function copyAttempt(attempt: TrialAttempt): TrialAttempt {
  const base = { id: attempt.id, turn: attempt.turn, evidence: Object.freeze([...attempt.evidence]),
    ...(attempt.executedAs && { executedAs: attempt.executedAs }) };
  if (attempt.kind === 'carry') {
    return Object.freeze({ ...base, kind: attempt.kind, origin: copyOrigin(attempt.origin), destination: Object.freeze({ ...attempt.destination, ...(attempt.destination.kind === 'ai_choice' && { figures: Object.freeze([...attempt.destination.figures]) }) }) });
  }
  if (attempt.kind === 'hold') return Object.freeze({ ...base, kind: attempt.kind, origin: copyOrigin(attempt.origin) });
  if ((attempt.kind === 'practical' || attempt.kind === 'in_progress') && attempt.origin) {
    return Object.freeze({ ...base, kind: attempt.kind, origin: copyOrigin(attempt.origin) });
  }
  return Object.freeze({ ...base, kind: attempt.kind });
}

/** Apply records from explicit actions. Evidence, observations, answering, coverage and resolution are independent. */
export function applyTrialUpdates(memory: TrialMemory, updates: TrialUpdates): TrialMemory {
  const issues = new Map(memory.issues.map(issue => [issue.id, issue]));
  function update(issueId: string, changes: (issue: TrialIssue) => Partial<TrialIssue>): void {
    const issue = issues.get(issueId);
    if (!issue) throw new TypeError('unknown_v34_trial_issue');
    issues.set(issueId, Object.freeze({ ...issue, ...changes(issue) }));
  }
  for (const issue of updates.newIssues ?? []) {
    if (issues.has(issue.id)) continue;
    issues.set(issue.id, Object.freeze({
      ...issue, figures: Object.freeze([...issue.figures]), evidence: Object.freeze([...new Set(issue.evidence)]),
      ...(issue.unlocatedEvidence && { unlocatedEvidence: Object.freeze(issue.unlocatedEvidence.map(group => Object.freeze({
        source: Object.freeze({ ...group.source }), candidates: Object.freeze([...group.candidates]),
      }))) }),
      attempts: Object.freeze([]), resolution: null, parentCoverage: Object.freeze([]),
      ...(issue.gap && { gap: Object.freeze({ ...issue.gap }) }),
    }));
  }
  for (const { issueId, turn } of updates.disclosures ?? []) {
    update(issueId, issue => issue.gap && issue.gap.publiclyDisclosedTurn === undefined
      ? { gap: Object.freeze({ ...issue.gap, publiclyDisclosedTurn: turn }) } : {});
  }
  for (const { issueId, quoteIds } of updates.evidence ?? []) {
    update(issueId, issue => ({ evidence: Object.freeze([...new Set([...issue.evidence, ...quoteIds])]) }));
  }
  for (const correction of updates.targetCorrections ?? []) {
    update(correction.issueId, issue => {
      if (!correction.figures.length || !correction.evidence.length ||
          issue.figures.length === correction.figures.length && issue.figures.every((f, i) => f === correction.figures[i])) return {};
      const after = Object.freeze([...correction.figures]);
      const evidence = Object.freeze([...correction.evidence]);
      return { figures: after, evidence: Object.freeze([...new Set([...issue.evidence, ...evidence])]),
        targetCorrections: Object.freeze([...(issue.targetCorrections ?? []), Object.freeze({
          turn: correction.turn, before: Object.freeze([...issue.figures]), after, evidence,
        })]) };
    });
  }
  for (const { issueId, ...saved } of updates.recognitions ?? []) {
    update(issueId, () => ({ latestRecognition: Object.freeze({ ...saved,
      figures: Object.freeze([...saved.figures]), evidence: Object.freeze([...saved.evidence]) }) }));
  }
  // Pair only a previously published action, before appending the actions of this publication.
  for (const row of updates.evaluations ?? []) {
    update(row.id, issue => {
      const attempt = lastAiAttempt(issue);
      const saved = Object.freeze({ ...row, attempt });
      const previous = (issue.evaluations ?? []).filter(other => other.turn !== row.turn);
      return { evaluations: Object.freeze([...previous.slice(-1), saved]) };
    });
  }
  for (const row of updates.adjustments ?? []) {
    const { attempt } = row;
    if (!attempt) continue;
    update(row.issueId, issue => {
      if (!issue.attempts.some(a => a.id === attempt.id && a.turn === attempt.turn)) return {};
      const saved = Object.freeze({ ...row, attempt: Object.freeze({ ...attempt }),
        response: Object.freeze({ ...row.response, links: Object.freeze(row.response.links.map(link => Object.freeze({ ...link }))) }) });
      const previous = (issue.adjustments ?? []).filter(other => other.attempt?.id !== attempt.id);
      return { adjustments: Object.freeze([...previous.slice(-1), saved]) };
    });
  }
  for (const { issueId, attempt } of updates.attempts ?? []) {
    update(issueId, issue => issue.attempts.some(item => item.id === attempt.id)
      ? {} : { attempts: Object.freeze([...issue.attempts, copyAttempt(attempt)]) });
  }
  for (const { issueId, move } of updates.proposedMoves ?? []) {
    update(issueId, issue => (issue.proposedMoves ?? []).some(item => item.id === move.id) ? {} : { proposedMoves: Object.freeze([
      ...(issue.proposedMoves ?? []), Object.freeze({ ...move, evidence: Object.freeze([...move.evidence]),
        destination: Object.freeze({ ...move.destination,
          ...(move.destination.kind === 'ai_choice' && { figures: Object.freeze([...move.destination.figures]) }) }) })]) });
  }
  for (const { issueId, resolution } of updates.resolutions ?? []) {
    update(issueId, () => ({
      resolution: Object.freeze({ turn: resolution.turn, evidence: Object.freeze([...resolution.evidence] as [QuoteId, ...QuoteId[]]) }),
    }));
  }
  for (const { issueId, coverage } of updates.parentCoverage ?? []) {
    update(issueId, issue => {
      if (issue.parentCoverage.some(row => row.turn === coverage.turn)) return {};
      const parents = Object.freeze(coverage.parents.map(parent => Object.freeze({ ...parent })));
      return { parentCoverage: Object.freeze([...issue.parentCoverage, Object.freeze({ ...coverage, parents })]) };
    });
  }
  const qa = new Map(memory.qa.map(row => [row.id, row]));
  for (const row of updates.qa ?? []) {
    qa.set(row.id, Object.freeze({
      ...row, figures: Object.freeze([...row.figures]), answer: row.answer && Object.freeze({ ...row.answer }),
      ...(row.previousAnswers && { previousAnswers: Object.freeze(row.previousAnswers.map(answer => Object.freeze({ ...answer }))) }),
    }));
  }
  return Object.freeze({
    version: memory.version,
    issues: Object.freeze([...issues.values()]),
    qa: Object.freeze([...qa.values()]),
    naming: updates.naming ?? memory.naming,
  });
}

export function buildParentCoverageBasis(ledger: NamingLedger, figures: readonly FigureId[]): readonly ParentAgreementRef[] | null {
  const parents: ParentAgreementRef[] = [];
  for (const figureId of new Set(figures)) {
    const agreement = currentNamingAgreement(ledger, figureId);
    if (!agreement) return null;
    parents.push(Object.freeze({ figureId, name: agreement.proposal.name, agreementTurn: agreement.turn }));
  }
  return parents.length ? Object.freeze(parents) : null;
}

/** Preserve the original decision when an upper-level name changes and expose its current applicability. */
export function currentParentCoverage(issue: TrialIssue, ledger: NamingLedger): ParentCoverage | null {
  const latest = issue.parentCoverage.at(-1);
  return latest?.parents.length && latest.parents.every(parent => {
    const agreement = currentNamingAgreement(ledger, parent.figureId);
    return agreement?.turn === parent.agreementTurn && agreement.proposal.name === parent.name;
  }) ? latest : null;
}

/** Neutral entries record no selected action and cannot be the first half of a repair pair. */
export function lastAiAttempt(issue: TrialIssue): SavedEvaluation['attempt'] {
  for (let i = issue.attempts.length - 1; i >= 0; i--) {
    const attempt = issue.attempts[i];
    if (attempt.kind === 'in_progress' || attempt.kind === 'observation' ||
        'origin' in attempt && attempt.origin?.kind === 'human') continue;
    return Object.freeze({ kind: attempt.kind, turn: attempt.turn });
  }
  return null;
}

/** An AI-initiated hold has already been used on this issue. */
export function aiHoldUsed(issue: TrialIssue): boolean {
  return issue.attempts.some(attempt => attempt.kind === 'hold' && attempt.origin.kind === 'ai');
}

export type IssueStatus = 'resolved' | 'covered' | 'open';
/**
 * Closing by public evidence and closing by an agreed upper-level name are different reasons. Coverage follows the
 * current name ledger, so a retracted name returns its lower issues to 'open' without touching a public resolution.
 */
export function issueStatus(issue: TrialIssue, ledger: NamingLedger): IssueStatus {
  if (issue.resolution !== null) return 'resolved';
  return currentParentCoverage(issue, ledger)?.decision === 'covered' ? 'covered' : 'open';
}

export type TrialAttemptFact = Readonly<{
  attempt: TrialAttempt;
  questions: readonly Readonly<{ id: string; status: VerifiedQa['status'] }>[];
}>;
export type IssueTrialFacts = Readonly<{
  issueId: string;
  gap?: IssueGap;
  adjustments?: readonly V38Judgment[];
  attempts: readonly TrialAttemptFact[];
  lastWork: TrialAttempt | null;
  otherWorkSinceLast: readonly Readonly<{ issueId: string; attemptId: string; turn: number }>[];
  parentCoverage: ParentCoverage | null;
}>;

/** Bind QA to the exact attempt (be66eb79: v26/memory.ts). Later work is visible as a fact of its own (f67f441b: v26/scope-progress-revisit.ts). */
export function issueTrialFacts(memory: TrialMemory, issueId: string, qa: readonly VerifiedQa[] = memory.qa): IssueTrialFacts | null {
  const issue = memory.issues.find(row => row.id === issueId);
  if (!issue) return null;
  const lastWork = issue.attempts.filter(row => row.kind !== 'observation').at(-1) ?? null;
  const attempts = issue.attempts.map(attempt => ({
    attempt,
    questions: qa.filter(row => row.issueId === issueId && row.attemptId === attempt.id)
      .map(({ id, status }) => ({ id, status })),
  }));
  const otherWorkSinceLast = lastWork ? memory.issues.flatMap(row => row.id === issueId ? [] : row.attempts
    .filter(attempt => attempt.kind !== 'observation' && attempt.kind !== 'hold' && attempt.kind !== 'carry' && attempt.turn > lastWork.turn)
    .map(attempt => ({ issueId: row.id, attemptId: attempt.id, turn: attempt.turn }))) : [];
  return { issueId, attempts, lastWork, otherWorkSinceLast, parentCoverage: currentParentCoverage(issue, memory.naming),
    ...(issue.gap?.gapLabel && { gap: issue.gap }), ...(issue.adjustments && { adjustments: issue.adjustments }) };
}
