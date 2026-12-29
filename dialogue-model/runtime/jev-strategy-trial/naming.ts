import type { ChoiceQuestion } from '../local-grounding/jev-local-test.ts';
import type { AgreementMode, FigureId, PublicTurn } from '../v26/contract.ts';
import type { EvidenceTable, NamingGround, QuoteId, QuoteRef } from './evidence.ts';
import type { HumanNameSource, HumanNameLink, RelatedNameDecision } from './naming-v38.ts';

export type NamingAuthority = "jev_permit" | "jev_command";
/**
 * v43 (A): whether the decision to settle on this name is still open to the AI too, or the partner conveyed it as settled.
 * It is research data and the condition's input. It never enters the ledger, a saved recognition, or what B, C and D read.
 */
export type JudgmentRight = 'ai_retained' | 'human_settled';
export type NamingProposal = Readonly<NamingGround & { turn: number; proposedBy: 'ai' | 'human' }>;
export type HumanAdoptionReport = Readonly<{ figure: FigureId; name: string; quoteId?: QuoteId }>;
export type NamingPublicationReport = Readonly<{
  kind: 'agree' | 'retract'; figure: FigureId; name: string; quoteId: QuoteId;
}>;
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
  unadoptedHumanProposalQuoteIds?: readonly QuoteId[];
  humanSources?: readonly HumanNameSource[];
  humanLinks?: readonly HumanNameLink[];
}>;
export type HumanProposalChoice = Readonly<{
  source?: HumanNameSource;
  related?: RelatedNameDecision;
  coverIfAdopted?: readonly { issueId: string; figureId: FigureId }[];
}> & (
  | Readonly<{ kind: 'keep_human_proposal' | 'drop_human_proposal'; quoteId: QuoteId }>
  | Readonly<{ kind: 'adopt_human_proposal'; quoteId: QuoteId; mode: AgreementMode; judgmentRight?: JudgmentRight }>);
export type NamingChoice =
  | Readonly<{ kind: 'none' | 'may_propose' | 'propose_now'; figureId: FigureId }>
  | Readonly<{ kind: 'agree'; figureId: FigureId; proposal: NamingProposal; evidenceQuoteId: QuoteId; mode: AgreementMode;
      judgmentRight?: JudgmentRight }>
  | Readonly<{ kind: 'retract'; figureId: FigureId; agreement: NamingAgreement; evidenceQuoteId: QuoteId }>
  | HumanProposalChoice;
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
    ...ledger.unadoptedHumanProposalQuoteIds ?? [],
    ...(ledger.humanSources?.flatMap(source => [source.quoteId, ...(source.correctedBy ? [source.correctedBy] : []),
      ...(source.corrections?.map(correction => correction.quoteId) ?? [])]) ?? []),
  ])];
}

/** The figure a naming operation is about. An operation without a figure is never held back per figure. */
function operationFigure(choice: NamingChoice): FigureId | null {
  return choice.kind === 'adopt_human_proposal' ? choice.source?.figureId ?? null
    : choice.kind === 'agree' || choice.kind === 'retract' || choice.kind === 'may_propose' ? choice.figureId : null;
}

/**
 * Hold back the naming operations on these figures that `applies` selects. The unit is the figure, not a quote, so no
 * citation form (this turn's quote, the original proposal's quote) can slip one through. An operation that is one half of a
 * pair (a rename's retraction and adoption; a target correction's retraction of the agreement on the old figure and
 * adoption on the new one) goes with its other half. An unadopted partner proposal stays as it was (keep); an adoption that
 * would have moved an established agreement's proposal to another figure is dropped without a keep, so the established
 * agreement and its proposal are not rewritten (the correction stays in the public history and the research record).
 *
 * `perAct` (v43) also pairs a rename to an earlier AI proposal (retraction and agreement on one figure from one quote), and
 * pairs an operation only with its own act's retractions, so that a name the partner settled is not held back with another
 * act that gives up the same agreement. `held` maps the index of each operation to the figure it was held back for.
 */
export function holdNamingOperations(naming: readonly NamingChoice[], figures: ReadonlySet<string>,
  applies: (choice: NamingChoice) => boolean, perAct = false,
): Readonly<{ naming: readonly NamingChoice[]; held: ReadonlyMap<number, FigureId> }> {
  const held = new Map<number, FigureId>();
  naming.forEach((choice, index) => {
    const figure = operationFigure(choice);
    if (figure !== null && figures.has(figure) && applies(choice)) held.set(index, figure);
  });
  if (!held.size) return { naming, held };
  const pairs: [number, number][] = [];
  naming.forEach((settling, at) => {
    naming.forEach((retraction, index) => {
      if (retraction.kind !== 'retract') return;
      // An act puts its retractions just before the operation that settles the name.
      const own = index < at && naming.slice(index + 1, at).every(other => other.kind === 'retract');
      if (settling.kind === 'adopt_human_proposal') {
        // A correction's displaced retraction is the agreement made from the very proposal that the adoption moves.
        const displaced = retraction.agreement.proposal.quoteId === settling.quoteId && (own || !perAct);
        const rename = own && retraction.figureId === settling.source?.figureId;
        if (displaced || rename) pairs.push([index, at]);
      } else if (perAct && settling.kind === 'agree' && own && retraction.figureId === settling.figureId &&
          retraction.evidenceQuoteId === settling.evidenceQuoteId) pairs.push([index, at]);
    });
  });
  for (let changed = true; changed;) {
    changed = false;
    for (const [retract, settle] of pairs) {
      const figure = held.get(retract) ?? held.get(settle);
      if (figure === undefined || held.has(retract) && held.has(settle)) continue;
      held.set(retract, figure);
      held.set(settle, figure);
      changed = true;
    }
  }
  const established = (quoteId: QuoteId) => naming.some(choice => choice.kind === 'retract' && choice.agreement.proposal.quoteId === quoteId);
  return { held, naming: naming.flatMap((choice, index): NamingChoice[] => !held.has(index) ? [choice]
    : choice.kind === 'adopt_human_proposal' && !established(choice.quoteId)
      ? [{ kind: 'keep_human_proposal', quoteId: choice.quoteId, source: choice.source }] : []) };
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
const V39_GROUNDED = '公開対話から、相手と同じ図形を指していると分かり、共同命名に進める基盤が成立している。特徴や見立ての完全な一致は要らないが、名前を求められたことだけでは対象共有の根拠にならない。名前の内容と、いつ提案するかはTerraに委ねる。';
export const nameKey = (name: string) => name.normalize('NFKC').trim();

function afterWithdrawal(quote: QuoteRef, withdrawal: NamingWithdrawal, source: QuoteRef | undefined): boolean {
  return source ? quote.turn > source.turn || quote.turn === source.turn && quote.start >= source.end
    : quote.turn > withdrawal.turn;
}

export function buildHumanProposalMenu(evidence: EvidenceTable, ledger: NamingLedger, participantV39 = false) {
  const rows: { field: string; instructions: string; choices: Record<string, HumanProposalChoice | null>; criteria: Record<string, string> }[] = [];
  const modes = Object.keys(MODES) as AgreementMode[];
  const instruction = '呼び名として出された案だけを扱う。見立てや特徴の説明に同じ語が出ただけなら案ではない。対象を区別できないなら採用せず残す。' +
    (participantV39 ? '採用の選択肢では、その案で共同命名に進める基盤が成立しているかを判断する。実際に採るかと応答の仕方はTerraに委ね、申告された採用だけを記録する。' : '');
  const current = evidence.currentHuman.filter(id => evidence.quotes[id]?.speaker === 'human');
  if (current.length) {
    const choices: Record<string, HumanProposalChoice | null> = { none: null };
    const criteria: Record<string, string> = { none: '相手が今回出した呼び名の案はない。' };
    for (const quoteId of current) {
      choices[`keep_${quoteId}`] = { kind: 'keep_human_proposal', quoteId };
      criteria[`keep_${quoteId}`] = `${quoteId} は相手の呼び名の案。今回は採用せず残す。`;
      for (const mode of modes) {
        choices[`adopt_${mode}_${quoteId}`] = { kind: 'adopt_human_proposal', quoteId, mode };
        criteria[`adopt_${mode}_${quoteId}`] = `${quoteId} は相手の呼び名の案。${MODES[mode]}`;
      }
    }
    rows.push({ field: 'partner_name_proposal', instructions: `今回の相手の発話から、呼び名の案を一つ判断する。${instruction}`, choices, criteria });
  }

  for (const quoteId of ledger.unadoptedHumanProposalQuoteIds ?? []) {
    if (evidence.quotes[quoteId]?.speaker !== 'human') continue;
    const choices: Record<string, HumanProposalChoice | null> = {
      keep: { kind: 'keep_human_proposal', quoteId }, drop: { kind: 'drop_human_proposal', quoteId },
    };
    const criteria: Record<string, string> = {
      keep: 'まだ採用しない。案は残す。', drop: '相手が取り下げたか、別の案に置き換えた。',
    };
    for (const mode of modes) {
      choices[`adopt_${mode}`] = { kind: 'adopt_human_proposal', quoteId, mode };
      criteria[`adopt_${mode}`] = MODES[mode];
    }
    rows.push({ field: `partner_proposal_${quoteId}`, instructions: `以前の相手の呼び名の案 ${quoteId} を今回どう扱うか。${instruction}`, choices, criteria });
  }

  const questions = Object.fromEntries(rows.map(({ field, instructions, criteria }) =>
    [field, { type: 'choice', instructions, criteria } satisfies ChoiceQuestion]));
  return { questions, decode(take: (field: string) => string): readonly HumanProposalChoice[] {
    return rows.flatMap(({ field, choices }) => {
      const choice = choices[take(field)];
      return choice ? [choice] : [];
    });
  } };
}

/**
 * Retain v30's Jev decisions (33935443: v26/plan.ts, turn.ts, naming-gate.ts). Validate the public
 * name, speaker, and order while building the menu. Fresh evidence after a withdrawal can support reuse.
 */
export function buildNamingMenu(input: Readonly<{
  figures: readonly FigureId[];
  evidence: EvidenceTable;
  ledger: NamingLedger;
  namingAuthority?: NamingAuthority;
  agreedFixes?: boolean;
  publicTurns?: readonly PublicTurn[];
  participantV39?: boolean;
}>): NamingMenu {
  const { evidence, ledger, figures } = input;
  const proposals = recordNamingGrounds(emptyNamingLedger(), evidence, [...ledger.proposals, ...evidence.namingGrounds]).proposals;
  const publicHuman = Object.values(evidence.quotes).filter((quote): quote is QuoteRef => quote?.speaker === 'human');
  const aiTurns = input.agreedFixes ? input.publicTurns?.filter(turn => turn.speaker === 'ai') ?? [] : [];
  return Object.freeze([...new Set(figures)].map(figureId => {
    const byLabel: Record<string, NamingChoice> = { none: Object.freeze({ kind: 'none', figureId }) };
    const criteria: Record<string, string> = { none: input.participantV39
      ? '共同命名に十分な対象共有や、受諾・撤回の新たな公開根拠がまだそろっていない。対象の照合中や、既存の合意をそのまま維持する場合を含む。'
      : 'この図形の命名について、今回追加で決めることはない。まだ全体の見立てや特徴で対象を共有している段階や、共有前の初めて話題に出す図形を含む。' };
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
      if (input.participantV39) {
        add('may_propose', V39_GROUNDED, { kind: 'may_propose', figureId });
      } else if (input.namingAuthority === 'jev_command') {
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
        const nextAi = aiTurns.find(turn => turn.turn > proposal.turn)?.turn ?? Infinity;
        for (const reply of publicHuman) {
          const sameProposal = proposal.proposedBy === 'human' && reply.id === proposal.quoteId;
          const laterReply = reply.turn > proposal.turn && (isWithdrawnProposal || proposal.proposedBy === 'ai' &&
            (!input.agreedFixes || reply.turn < nextAi || nameKey(reply.text).includes(name)));
          if (!sameProposal && !laterReply) continue;
          if (lastWithdrawal && reply.turn <= lastWithdrawal.agreement.turn) continue;
          if (withdrawal && !afterWithdrawal(reply, withdrawal, withdrawnSource)) continue;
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

/** v39: a selected agreement or withdrawal is committed only with Terra's matching publication report. */
export function publishedNamingChoices(choices: readonly NamingChoice[], reports: readonly NamingPublicationReport[] = []): readonly NamingChoice[] {
  const byFigure = new Map<FigureId, NamingPublicationReport[]>();
  for (const report of reports) {
    const rows = byFigure.get(report.figure) ?? [];
    if (!rows.some(row => row.kind === report.kind && row.quoteId === report.quoteId && nameKey(row.name) === nameKey(report.name))) rows.push(report);
    byFigure.set(report.figure, rows);
  }
  const committed = new Set<string>();
  return choices.filter(choice => {
    if (choice.kind !== 'agree' && choice.kind !== 'retract') return true;
    const rows = byFigure.get(choice.figureId);
    const paired = choices.filter(other => (other.kind === 'agree' || other.kind === 'retract') && other.figureId === choice.figureId);
    const replacing = paired.length === 2 && paired.some(other => other.kind === 'agree') && paired.some(other => other.kind === 'retract');
    // Accepting a replacement AI proposal commits its withdrawal and agreement together.
    const validPair = replacing && rows?.length === 2 && paired.every(other => {
      if (other.kind !== 'agree' && other.kind !== 'retract') return false;
      const name = other.kind === 'agree' ? other.proposal.name : other.agreement.proposal.name;
      return rows.some(row => row.kind === other.kind && row.quoteId === other.evidenceQuoteId && nameKey(row.name) === nameKey(name));
    });
    const report = replacing ? validPair ? rows!.find(row => row.kind === choice.kind) : undefined
      : rows?.length === 1 ? rows[0] : undefined;
    const name = choice.kind === 'agree' ? choice.proposal.name : choice.agreement.proposal.name;
    const key = choice.figureId + ':' + choice.kind;
    if (!report || committed.has(key) || report.kind !== choice.kind ||
        report.quoteId !== choice.evidenceQuoteId || nameKey(report.name) !== nameKey(name)) return false;
    committed.add(key);
    return true;
  });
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
  return Object.freeze({ ...ledger, proposals: Object.freeze([...proposals.values()]), agreements: Object.freeze(agreements), withdrawals: Object.freeze(withdrawals) });
}

export function availableHumanAdoptionFigures(figures: readonly FigureId[], prior: NamingLedger, next: NamingLedger): readonly FigureId[] {
  return figures.filter(figureId => {
    if (currentNamingAgreement(next, figureId)) return false;
    const previous = currentNamingAgreement(prior, figureId);
    return !previous || next.withdrawals.some(({ agreement }) => agreement.turn === previous.turn &&
      proposalKey(agreement.proposal) === proposalKey(previous.proposal));
  });
}

export function recordHumanProposalChoices(input: Readonly<{
  prior: NamingLedger;
  ledger: NamingLedger;
  choices: readonly NamingChoice[];
  evidence: EvidenceTable;
  publishedTurn: number;
  figures: readonly FigureId[];
  adoption?: HumanAdoptionReport | null;
  v38?: boolean;
}>): NamingLedger {
  const { prior, choices, evidence, publishedTurn, figures, adoption } = input;
  let { ledger } = input;
  const pending = new Set(ledger.unadoptedHumanProposalQuoteIds);
  const selected: { quote: QuoteRef; mode: AgreementMode; source?: HumanNameSource }[] = [];
  const sources = new Map(input.v38 ? ledger.humanSources?.map(source => [source.quoteId, source]) : []);
  for (const choice of choices) {
    if (choice.kind === 'drop_human_proposal') {
      pending.delete(choice.quoteId);
    } else if (choice.kind === 'keep_human_proposal' || choice.kind === 'adopt_human_proposal') {
      const quote = evidence.quotes[choice.quoteId];
      if (quote?.speaker !== 'human' || quote.turn >= publishedTurn) continue;
      pending.add(quote.id);
      if (input.v38 && choice.source) sources.set(quote.id, choice.source);
      if (choice.kind === 'adopt_human_proposal') selected.push({ quote, mode: choice.mode, source: sources.get(quote.id) });
    }
  }

  if (adoption && availableHumanAdoptionFigures(figures, prior, ledger).includes(adoption.figure)) {
    const { figure: figureId, name, quoteId } = adoption;
    const withdrawals = ledger.withdrawals.filter(row => row.agreement.proposal.figureId === figureId);
    const previous = withdrawals.at(-1);
    const sameName = withdrawals.filter(row => nameKey(row.agreement.proposal.name) === nameKey(name)).at(-1);
    const withdrawnSource = sameName && evidence.quotes[sameName.evidenceQuoteId];
    const candidates = selected.filter(({ quote, source }) =>
      (quoteId === undefined || quote.id === quoteId) && (input.v38
        ? source?.span && nameKey(source.span.name) === nameKey(name) && (!source.figureId || source.figureId === figureId)
        : quote.text.includes(name)) &&
      (!previous || quote.turn > previous.agreement.turn) && (!sameName || afterWithdrawal(quote, sameName, withdrawnSource)));
    const source = candidates.length === 1 ? candidates[0] : undefined;
    const proposal = source && verifiedProposal(evidence, { figureId, name: source.source?.span?.name ?? name, quoteId: source.quote.id });
    if (source && proposal) {
      if (input.v38 && source.source) sources.set(proposal.quoteId, { ...source.source, figureId });
      ledger = applyNamingChoices(ledger, [{ kind: 'agree', figureId, proposal, evidenceQuoteId: proposal.quoteId, mode: source.mode }], publishedTurn);
      pending.delete(proposal.quoteId);
    }
  }

  if (input.v38 && sources.size) ledger = { ...ledger, humanSources: [...sources.values()] };
  if (!pending.size && !ledger.unadoptedHumanProposalQuoteIds) return ledger;
  return Object.freeze({ ...ledger, unadoptedHumanProposalQuoteIds: Object.freeze([...pending]) });
}

export function repeatsHumanProposal(ledger: NamingLedger, evidence: EvidenceTable, name: string, figureId?: FigureId): boolean {
  const normalized = nameKey(name);
  if (figureId !== undefined) {
    const pending = new Set(ledger.unadoptedHumanProposalQuoteIds);
    return ledger.proposals.some(p => p.proposedBy === 'human' && p.figureId === figureId && nameKey(p.name) === normalized) ||
      !!ledger.humanSources?.some(source => pending.has(source.quoteId) && (!source.figureId || source.figureId === figureId) &&
        source.span && nameKey(source.span.name) === normalized);
  }
  return ledger.proposals.some(proposal => proposal.proposedBy === 'human' && nameKey(proposal.name) === normalized) ||
    (ledger.unadoptedHumanProposalQuoteIds ?? []).some(quoteId => {
      const quote = evidence.quotes[quoteId];
      return quote?.speaker === 'human' && [...quote.text.matchAll(/「([^」]*)」|『([^』]*)』/gu)]
        .some(([, plain, nested]) => nameKey(plain ?? nested) === normalized);
    });
}
