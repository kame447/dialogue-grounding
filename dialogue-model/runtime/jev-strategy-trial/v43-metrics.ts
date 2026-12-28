import type { Strategy } from '../v26/contract.ts';
import { V43_PARTICIPANT_PROFILE, V43_RUNTIME_VERSION } from './visual-contract.ts';

// 1試行分の検証済み研究記録から読む列だけ。公開前の試行では一部の列がまだ存在しない。
type Issue = Readonly<{ id: string; action: { kind: string; origin?: { kind: string } } }>;
type Naming = Readonly<{
  kind: string; judgmentRight?: string; source?: { figureId: string | null }; quoteId?: string;
  figureId?: string; evidenceQuoteId?: string;
}>;
type Agreement = Readonly<{ figureId: string; proposedBy: string; proposalQuoteId: string; evidenceQuoteId: string }>;
type Trace = Readonly<{
  status: string;
  visualRuntimeVersion?: string;
  planIssues?: readonly { action: string; origin?: string }[];
  intervention?: readonly { issueId: string; from: string; to: string }[];
  research?: {
    plan?: { issues: readonly Issue[] };
    execution?: { namingRestricted?: readonly { figureId: string }[] };
  };
  openGapFigures?: readonly { figureId: string; issueIds: readonly string[] }[];
  naming?: readonly Naming[];
  publication?: {
    agreements: readonly Agreement[];
    humanSettledNaming?: readonly { openGapIssueIds: readonly string[] }[];
  };
  recordedProposal?: { figure: string } | null;
}>;

function p5Counts() {
  return { executed: 0, replaced: 0, repair_now: 0, left_open_for_partner_move: 0, left_open_for_settled_naming: 0 };
}

function matchesRetained(choice: Naming, agreement: Agreement): boolean {
  if (choice.judgmentRight !== 'ai_retained') return false;
  return agreement.proposedBy === 'human'
    ? choice.kind === 'adopt_human_proposal' && choice.source?.figureId === agreement.figureId &&
      choice.quoteId === agreement.proposalQuoteId
    : agreement.proposedBy === 'ai' && choice.kind === 'agree' && choice.figureId === agreement.figureId &&
      choice.evidenceQuoteId === agreement.evidenceQuoteId;
}

/** §3.7。手番実行・保存には関与しない。別プロフィールは v43 の「0件」と区別する。 */
export function summarizeV43(record: Readonly<{
  options: { participantDialogueProfile: string }; strategy: Strategy; jevTraces: readonly Trace[];
}>) {
  if (record.options.participantDialogueProfile !== V43_PARTICIPANT_PROFILE) return null;
  const totals = {
    strategy: record.strategy, committedTurns: 0,
    p5: { ai: p5Counts(), human: p5Counts() },
    namingRestrictions: 0,
    humanSettled: { total: 0, withOpenGap: 0, withoutOpenGap: 0 },
    retainedAgreementsOnOpenGap: 0, recordedProposals: 0, recordedProposalsOnOpenGap: 0,
  };
  for (const trace of record.jevTraces) {
    if (trace.status !== 'committed' || trace.visualRuntimeVersion !== V43_RUNTIME_VERSION) continue;
    totals.committedTurns++;
    for (const { action, origin } of trace.planIssues ?? []) {
      if (action === 'practical' && (origin === 'ai' || origin === 'human')) totals.p5[origin].executed++;
    }
    // 置換後の行からは主導者を復元できない。元の計画の同じ論点に戻る。
    for (const { issueId, from, to } of trace.intervention ?? []) {
      if (from !== 'practical' || (to !== 'repair_now' && to !== 'left_open_for_partner_move' &&
          to !== 'left_open_for_settled_naming')) continue;
      const action = trace.research?.plan?.issues.find(row => row.id === issueId)?.action;
      const origin = action?.origin?.kind;
      if (action?.kind !== 'practical' || (origin !== 'ai' && origin !== 'human')) continue;
      totals.p5[origin].replaced++;
      totals.p5[origin][to]++;
    }
    const restricted = trace.research?.execution?.namingRestricted;
    totals.namingRestrictions += new Set(restricted?.map(row => row.figureId)).size;
    const open = new Set(trace.openGapFigures?.filter(row => row.issueIds.length).map(row => row.figureId));
    for (const row of trace.publication?.humanSettledNaming ?? []) {
      totals.humanSettled.total++;
      if (row.openGapIssueIds.length) totals.humanSettled.withOpenGap++;
      else totals.humanSettled.withoutOpenGap++;
    }
    if (record.strategy === 'bypass-enabled') {
      for (const agreement of trace.publication?.agreements ?? []) {
        if (open.has(agreement.figureId) && trace.naming?.some(choice => matchesRetained(choice, agreement)))
          totals.retainedAgreementsOnOpenGap++;
      }
    }
    if (trace.recordedProposal) {
      totals.recordedProposals++;
      if (open.has(trace.recordedProposal.figure)) totals.recordedProposalsOnOpenGap++;
    }
  }
  return totals;
}
