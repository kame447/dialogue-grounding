import type { AgreementMode, FigureId } from '../v26/contract.ts';
import type { EvidenceTable, NamingGround, QuoteId, QuoteRef } from './evidence.ts';

export type NamingAuthority = "jev_permit" | "jev_command";
export type NamingProposal = Readonly<NamingGround & { turn: number; proposedBy: 'ai' | 'human' }>;
export type NamingAgreement = Readonly<{
  proposal: NamingProposal;
  evidenceQuoteId: QuoteId;
  turn: number;
  mode: AgreementMode;
  eliminationDependencies?: readonly Readonly<{ figureId: FigureId; name: string; mode: AgreementMode; turn: number }>[];
}>;
export type NamingWithdrawal = Readonly<{
  agreement: NamingAgreement;
  evidenceQuoteId: QuoteId;
  turn: number;
}>;
export type NamingLedger = Readonly<{
  proposals: readonly NamingProposal[];
  agreements: readonly NamingAgreement[];
  withdrawals: readonly NamingWithdrawal[];
}>;
export type NamingChoice =
  | Readonly<{ kind: 'none' | 'may_propose' | 'propose_now'; figureId: FigureId }>
  | Readonly<{ kind: 'agree'; figureId: FigureId; proposal: NamingProposal; evidenceQuoteId: QuoteId; mode: AgreementMode }>
  | Readonly<{ kind: 'retract'; figureId: FigureId; agreement: NamingAgreement; evidenceQuoteId: QuoteId }>;
export type NamingMenu = readonly Readonly<{
  figureId: FigureId;
  byLabel: Readonly<Record<string, NamingChoice>>;
  criteria: Readonly<Record<string, string>>;
}>[];

export function emptyNamingLedger(): NamingLedger {
  return Object.freeze({ proposals: Object.freeze([]), agreements: Object.freeze([]), withdrawals: Object.freeze([]) });
}

export function currentNamingAgreement(ledger: NamingLedger, figureId: FigureId): NamingAgreement | undefined {
  const agreement = ledger.agreements.filter(row => row.proposal.figureId === figureId).at(-1);
  return agreement && !ledger.withdrawals.some(row => row.agreement.turn === agreement.turn && row.agreement.proposal.figureId === figureId)
    ? agreement : undefined;
}

export function namingSourceIds(ledger: NamingLedger): readonly QuoteId[] {
  return [...new Set([
    ...ledger.proposals.map(proposal => proposal.quoteId),
    ...ledger.agreements.flatMap(({ proposal, evidenceQuoteId }) => [proposal.quoteId, evidenceQuoteId]),
    ...ledger.withdrawals.map(({ evidenceQuoteId }) => evidenceQuoteId),
  ])];
}

function proposalKey({ figureId, name, quoteId }: NamingGround): string {
  return JSON.stringify([figureId, name, quoteId]);
}

function verifiedProposal(evidence: EvidenceTable, ground: NamingGround): NamingProposal | null {
  const quote = evidence.quotes[ground.quoteId];
  return quote && ground.name.trim() && quote.text.includes(ground.name)
    ? Object.freeze({ ...ground, proposedBy: quote.speaker, turn: quote.turn })
    : null;
}

/** Record explicitly supplied proposals independently of dialogue actions or their publication. */
export function recordNamingGrounds(ledger: NamingLedger, evidence: EvidenceTable, grounds: readonly NamingGround[]): NamingLedger {
  const proposals = new Map(ledger.proposals.map(proposal => [proposalKey(proposal), proposal]));
  for (const ground of grounds) {
    const proposal = verifiedProposal(evidence, ground);
    if (proposal) proposals.set(proposalKey(proposal), proposal);
  }
  return Object.freeze({ ...ledger, proposals: Object.freeze([...proposals.values()]) });
}

const MODES = {
  full: '対象と呼び名の理解がそろい、その名前を採る。',
  practical: '食い違いが残っても作業に足りる呼び名として採る。',
  elimination: '他の名前・対象との区別から、この対象の呼び名として採る。',
} satisfies Record<AgreementMode, string>;
const MAY_PROPOSE = '対話の文脈から、相手とこの図形の対象共有が十分に成立している（同じ特徴や見立てを相手が受け止めた、消去法で対象を絞って共有できた、相手から呼び名やまとめを求められた等）ため、見立ての説明にとどまらず呼び名の提案へ進んでよい。完全な一致は要らず、消去法・相手の明示・実用上の呼び名も含む。初めて話題に出す図形や、対象共有がまだの段階ではこれを選ばず none を選ぶ。名前の内容はここでは決めない。';
const COMMAND_PROPOSAL = MAY_PROPOSE.replace('呼び名の提案へ進んでよい', 'この手番でこの図形の呼び名を提案する');
const nameKey = (name: string) => name.normalize('NFKC').trim();

/**
 * Retain v30's Jev decisions (33935443: v26/plan.ts, turn.ts, naming-gate.ts). Validate the public
 * name, speaker, and order while building the menu. Fresh evidence after a withdrawal can support reuse.
 */
export function buildNamingMenu(input: Readonly<{
  figures: readonly FigureId[];
  evidence: EvidenceTable;
  ledger: NamingLedger;
  namingAuthority?: NamingAuthority;
}>): NamingMenu {
  const { evidence, ledger, figures } = input;
  const proposals = recordNamingGrounds(emptyNamingLedger(), evidence, [...ledger.proposals, ...evidence.namingGrounds]).proposals;
  const publicHuman = Object.values(evidence.quotes).filter((quote): quote is QuoteRef => quote?.speaker === 'human');
  return Object.freeze([...new Set(figures)].map(figureId => {
    const byLabel: Record<string, NamingChoice> = { none: Object.freeze({ kind: 'none', figureId }) };
    const criteria: Record<string, string> = { none: 'この図形の命名について、今回追加で決めることはない。まだ全体の見立てや特徴で対象を共有している段階や、共有前の初めて話題に出す図形を含む。' };
    function add(label: string, criterion: string, choice: NamingChoice): void {
      byLabel[label] = Object.freeze(choice);
      criteria[label] = criterion;
    }
    const agreement = currentNamingAgreement(ledger, figureId);
    if (agreement) {
      for (const quoteId of evidence.currentHuman) {
        const quote = evidence.quotes[quoteId];
        if (quote?.speaker === 'human' && quote.turn > agreement.turn) {
          add(`retract_${quoteId}`, `公開引用 ${quoteId} の明示的な取り消しか、新たに示された食い違いに基づき、「${agreement.proposal.name}」の合意を撤回する。`,
            { kind: 'retract', figureId, agreement, evidenceQuoteId: quoteId });
        }
      }
    } else {
      if (input.namingAuthority === 'jev_command') {
        add('propose_now', COMMAND_PROPOSAL, { kind: 'propose_now', figureId });
      } else {
        add('may_propose', MAY_PROPOSE, { kind: 'may_propose', figureId });
      }
      const withdrawals = ledger.withdrawals.filter(row => row.agreement.proposal.figureId === figureId);
      const lastWithdrawal = withdrawals.at(-1);
      proposals.forEach((proposal, index) => {
        if (proposal.figureId !== figureId) return;
        const name = nameKey(proposal.name);
        const withdrawal = withdrawals.filter(row => nameKey(row.agreement.proposal.name) === name).at(-1);
        const withdrawnSource = withdrawal && evidence.quotes[withdrawal.evidenceQuoteId];
        const isWithdrawnProposal = withdrawals.some(row => proposalKey(row.agreement.proposal) === proposalKey(proposal));
        for (const reply of publicHuman) {
          const sameProposal = proposal.proposedBy === 'human' && reply.id === proposal.quoteId;
          const laterReply = (proposal.proposedBy === 'ai' || isWithdrawnProposal) && reply.turn > proposal.turn;
          if (!sameProposal && !laterReply) continue;
          if (lastWithdrawal && reply.turn <= lastWithdrawal.agreement.turn) continue;
          if (withdrawal) {
            const isFresh = withdrawnSource
              ? reply.turn > withdrawnSource.turn || (reply.turn === withdrawnSource.turn && reply.start >= withdrawnSource.end)
              : reply.turn > withdrawal.turn;
            if (!isFresh) continue;
          }
          const basis = sameProposal ? '相手自身の公開の提案'
            : proposal.proposedBy === 'human' ? '相手が以前の自分の案を再び採ることを求めた発話'
            : '相手がAIの公開の提案を受け入れた発話';
          for (const mode of Object.keys(MODES) as AgreementMode[]) {
            add(`agree_${mode}_${index + 1}_${reply.id}`, `提案 ${proposal.quoteId} の「${proposal.name}」への合意。根拠 ${reply.id} は${basis}であり、${MODES[mode]}`,
              { kind: 'agree', figureId, proposal, evidenceQuoteId: reply.id, mode });
          }
        }
      });
    }
    return Object.freeze({ figureId, byLabel: Object.freeze(byLabel), criteria: Object.freeze(criteria) });
  }));
}

export function decodeNamingChoice(menu: NamingMenu, figureId: FigureId, label: string): NamingChoice | undefined {
  const row = menu.find(item => item.figureId === figureId);
  return row && Object.hasOwn(row.byLabel, label) ? row.byLabel[label] : undefined;
}

/** Save the named actions of a published turn directly from the offers Jev selected. */
export function applyNamingChoices(ledger: NamingLedger, choices: readonly NamingChoice[], publishedTurn: number): NamingLedger {
  const proposals = new Map(ledger.proposals.map(proposal => [proposalKey(proposal), proposal]));
  const agreements = [...ledger.agreements];
  const withdrawals = [...ledger.withdrawals];
  for (const choice of choices) {
    if (choice.kind === 'retract') {
      withdrawals.push(Object.freeze({ agreement: choice.agreement, evidenceQuoteId: choice.evidenceQuoteId, turn: publishedTurn }));
    }
  }
  // Only prior agreements still in force after this turn's withdrawals can have supported elimination.
  const prior: NamingLedger = { ...ledger, withdrawals, agreements: ledger.agreements.filter(row => row.turn < publishedTurn) };
  for (const choice of choices) {
    if (choice.kind === 'agree') {
      const { proposal, evidenceQuoteId, mode } = choice;
      proposals.set(proposalKey(proposal), proposal);
      const eliminationDependencies = mode === 'elimination' ? Object.freeze([
        ...new Set(prior.agreements.map(row => row.proposal.figureId)),
      ].flatMap(figureId => {
        if (figureId === choice.figureId) return [];
        const priorAgreement = currentNamingAgreement(prior, figureId);
        return priorAgreement ? [Object.freeze({
          figureId, name: priorAgreement.proposal.name, mode: priorAgreement.mode, turn: priorAgreement.turn,
        })] : [];
      })) : undefined;
      agreements.push(Object.freeze({ proposal, evidenceQuoteId, mode, turn: publishedTurn,
        ...(eliminationDependencies && { eliminationDependencies }) }));
    }
  }
  return Object.freeze({ proposals: Object.freeze([...proposals.values()]), agreements: Object.freeze(agreements), withdrawals: Object.freeze(withdrawals) });
}
