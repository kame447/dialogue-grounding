import type { AgreementMode, FigureId, HumanSignal, NamingGateDecision, NamingMove, PartnerClaimInput, PublicTurn, Quote,
  RequestPlan, Turn, V26Memory } from "./contract.ts";

export type NamingEvidence = Readonly<{
  humanClaims: readonly PartnerClaimInput[];
  signals: readonly HumanSignal[];
  offered?: Parameters<RequestPlan>[1]["namingCandidates"];
}>;

type GroundedNamingMove =
  | (NamingMove & { move: "may_propose" })
  | (NamingMove & { move: "retract"; name: string })
  | (NamingMove & { move: "agree"; name: string; mode: AgreementMode; proposalTurn: Turn });

export function matchesEliminationScope(targets: readonly FigureId[], figureId: FigureId, agreed: ReadonlySet<FigureId>) {
  return targets.length === 0 || targets.includes(figureId) &&
    targets.every(target => target === figureId || agreed.has(target));
}

export function gateNamingMoves(
  memory: V26Memory, naming: readonly NamingMove[], publicTurns: readonly PublicTurn[], aiTurn: Turn,
  { humanClaims, signals }: NamingEvidence = { humanClaims: [], signals: [] },
): GroundedNamingMove[] {
  const sources = new Map(publicTurns.filter(turn => turn.turn < aiTurn).map(turn => [turn.turn, turn]));
  const previousAi = publicTurns.reduce((latest, turn) => turn.speaker === "ai" && turn.turn < aiTurn
    ? Math.max(latest, turn.turn) : latest, 0);
  const hasQuote = ({ turn, speaker, quote }: Quote) => {
    const source = sources.get(turn);
    return source?.speaker === speaker && quote.trim().length > 0 && source.text.includes(quote);
  };
  const names = new Map(memory.common.names.map(entry => [entry.figureId, entry]));
  const agreed = new Set(memory.common.names.filter(entry => entry.status === "agreed").map(entry => entry.figureId));
  const confirmed: GroundedNamingMove[] = [];

  for (const move of naming) {
    const { figureId, evidenceTurn, name, mode } = move;
    const previous = names.get(figureId);
    const evidence = memory.partner.filter(claim => claim.turn === evidenceTurn && hasQuote({ ...claim, speaker: "human" }));
    const entailsFigure = (targets: readonly FigureId[]) => targets.length === 1 && targets[0] === figureId;
    const scoped = evidence.filter(claim => entailsFigure(claim.candidateFigures));

    if (move.move === "retract") {
      // The signal covers the utterance. Multiple possible figures cannot scope it to one name.
      const contradictsFigure = scoped.length > 0 && evidence.every(claim => claim.candidateFigures.every(target => target === figureId)) &&
        signals.some(signal => signal.turn === evidenceTurn &&
        signal.status === "ok" && (signal.signal === "mismatch" || signal.signal === "retraction"));
      if (previous?.status === "agreed" && evidenceTurn !== null && evidenceTurn > (previous.agreementTurn ?? 0) &&
          (name === null || name === previous.name) &&
          (scoped.some(claim => claim.kind === "rejection") || contradictsFigure)) {
        confirmed.push({ ...move, move: "retract", name: previous.name });
      }
      continue;
    }
    if (previous?.status === "agreed") continue;

    const proposals = mode === "elimination"
      ? evidence.filter(claim => matchesEliminationScope(claim.candidateFigures, figureId, agreed)) : scoped;
    const humanProposal = !!name?.trim() && proposals.some(claim => claim.kind === "name_proposal" && claim.quote.includes(name));
    if (move.move === "may_propose") {
      confirmed.push({ ...move, move: "may_propose", name: humanProposal ? name : null,
        evidenceTurn: humanProposal ? evidenceTurn : null });
      continue;
    }
    if (move.move !== "agree" || !name?.trim() || mode === null || evidenceTurn === null ||
        previous?.status === "withdrawn" && evidenceTurn <= previousAi) continue;
    if (humanProposal) {
      confirmed.push({ ...move, move: "agree", name, mode, proposalTurn: evidenceTurn });
      continue;
    }

    if (previous?.status !== "proposed_by_ai" || previous.name !== name || previous.proposalTurn === null ||
        evidenceTurn <= previous.proposalTurn) continue;
    const proposalTurn = previous.proposalTurn;
    const prompt = sources.get(proposalTurn);
    const linkedAcceptance = prompt?.speaker === "ai" && prompt.text.includes(name) &&
      humanClaims.some(claim => claim.speaker === "human" && claim.turn === evidenceTurn && claim.answersChecked !== "no" && hasQuote(claim) &&
        (claim.act === "name_accept" || claim.act === "agree" && claim.aspect === "name") &&
        (claim.targets.length === 0 || entailsFigure(claim.targets)) && (claim.name === null || claim.name === name) &&
        (claim.answersTurn === proposalTurn ||
          claim.answersTurn === previousAi && previousAi < evidenceTurn && sources.get(previousAi)?.text.includes(name)));
    const answeredYes = memory.qa.some(pair => pair.askedBy === "ai" && pair.questionTurn === proposalTurn &&
      entailsFigure(pair.figures) && pair.questionQuote.includes(name) && pair.status === "answered" &&
      hasQuote({ turn: pair.questionTurn, speaker: "ai", quote: pair.questionQuote }) &&
      pair.answer?.turn === evidenceTurn && pair.answer.polarity === "yes" && hasQuote({ ...pair.answer, speaker: "human" }));
    if (linkedAcceptance || answeredYes || scoped.some(claim => claim.kind === "acceptance" && claim.quote.includes(name))) {
      confirmed.push({ ...move, move: "agree", name, mode, proposalTurn });
    }
  }
  return confirmed;
}

export function gateUnifiedNamingMoves(
  memory: V26Memory, naming: readonly NamingMove[], publicTurns: readonly PublicTurn[], aiTurn: Turn,
  offered: NonNullable<NamingEvidence["offered"]>,
): { confirmed: GroundedNamingMove[]; decisions: NamingGateDecision[] } {
  const sources = new Map(publicTurns.filter(turn => turn.turn < aiTurn).map(turn => [turn.turn, turn]));
  const previousAi = publicTurns.reduce((latest, turn) => turn.speaker === "ai" && turn.turn < aiTurn
    ? Math.max(latest, turn.turn) : latest, 0);
  const names = new Map(memory.common.names.map(entry => [entry.figureId, entry]));
  const confirmed: GroundedNamingMove[] = [];
  const decisions: NamingGateDecision[] = [];

  function check(move: NamingMove): GroundedNamingMove | string {
    const { figureId, name, evidenceTurn, mode } = move;
    const previous = names.get(figureId);
    if (move.move === "retract") {
      if (previous?.status !== "agreed") return "not_agreed";
      if (name !== null && name !== previous.name) return "retraction_name_mismatch";
      if (evidenceTurn === null || sources.get(evidenceTurn)?.speaker !== "human") return "evidence_not_public_human";
      if (evidenceTurn <= (previous.agreementTurn ?? 0)) return "evidence_before_agreement";
      return { ...move, move: "retract", name: previous.name };
    }
    if (previous?.status === "agreed") return "already_agreed";
    if (move.move === "may_propose") return { ...move, move: "may_propose", name: null, evidenceTurn: null };
    if (move.move !== "agree" || !name?.trim() || mode === null || evidenceTurn === null) return "missing_fields";
    if (previous?.status === "withdrawn") {
      // Agreeing again on the withdrawn name needs evidence after the previous AI turn. Another name the partner made public after
      // the withdrawn agreement (for example in the very turn that withdrew it) may be agreed; a proposal from before that agreement
      // is not revived.
      const sameName = name.normalize("NFKC").trim() === previous.name.normalize("NFKC").trim();
      if (sameName && evidenceTurn <= previousAi) return "withdrawn_evidence_before_ai_turn";
      if (!sameName && evidenceTurn <= (previous.agreementTurn ?? 0)) return "evidence_before_withdrawn_agreement";
    }
    const candidate = offered.find(proposal => proposal.figureId === figureId && proposal.name === name &&
      proposal.proposalTurn === move.proposalTurn && proposal.proposedBy === move.proposedBy &&
      (proposal.proposedBy === "human" ? evidenceTurn === proposal.proposalTurn : evidenceTurn > proposal.proposalTurn));
    if (!candidate) return "not_offered";
    const proposal = sources.get(candidate.proposalTurn);
    if (proposal?.speaker !== candidate.proposedBy || !proposal.text.includes(name)) return "proposal_not_public";
    if (sources.get(evidenceTurn)?.speaker !== "human") return "evidence_not_public_human";
    return { ...move, move: "agree", name, mode, proposalTurn: candidate.proposalTurn };
  }

  for (const move of naming) {
    if (move.move === "none") continue;
    const result = check(move);
    const reason = typeof result === "string" ? result : null;
    const { figureId, name, evidenceTurn, mode } = move;
    decisions.push({ figureId, move: move.move, name, evidenceTurn, mode, result: reason === null ? "confirmed" : "dropped", reason });
    if (typeof result !== "string") confirmed.push(result);
  }
  return { confirmed, decisions };
}
