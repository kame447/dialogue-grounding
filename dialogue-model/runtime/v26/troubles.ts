import { literalSpan } from "../judgment/public-evidence.mjs";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V28_MEMORY_VERSION } from "./contract.ts";
import type { BuildTroubleCandidates, FigureId, HumanSignalKind, LocalIssue, PartnerClaimInput, QuestionAnswer, Quote, TroubleCandidate, TroubleKind } from "./contract.ts";

const shapeAspects = new Set(["referent", "part", "contour", "orientation", "position", "construal", "name"]);
const freshConflict = new Set<TroubleKind>(["explicit_mismatch", "denial_or_retraction", "naming_conflict"]);
const signalKinds: Readonly<Record<HumanSignalKind, TroubleKind | null>> = {
  none: null,
  difficulty: "understanding_difficulty",
  mismatch: "explicit_mismatch",
  retraction: "denial_or_retraction",
  unidentified: "unidentified_referent",
};

function pieces(...groups: readonly (readonly Quote[])[]): Quote[] {
  const quotes = groups.flat();
  return quotes.filter((q, i) => quotes.findIndex(other =>
    other.turn === q.turn && other.speaker === q.speaker && other.quote === q.quote) === i);
}

function questionEvidence(q: QuestionAnswer): Quote[] {
  return [{ turn: q.questionTurn, speaker: q.askedBy, quote: q.questionQuote }];
}

function answerEvidence(q: QuestionAnswer): Quote[] {
  return q.answer ? [{ turn: q.answer.turn, speaker: q.askedBy === "ai" ? "human" : "ai", quote: q.answer.quote }] : [];
}

function asQuote(claim: PartnerClaimInput): Quote {
  return { turn: claim.turn, speaker: claim.speaker, quote: claim.quote };
}

const normalizeName = (name: string) => name.normalize("NFKC").trim();
const compatible = (a: readonly FigureId[], b: readonly FigureId[]) => !a.length || !b.length || a.some(f => b.includes(f));

export const buildTroubleCandidates: BuildTroubleCandidates = ({ memory, claims, qa, publicTurns, signals, agreedNames, slots, latestTurn, strategyPolicy }) => {
  const unified = memory.version === V28_MEMORY_VERSION;
  const previousAi = publicTurns.reduce((latest, turn) =>
    turn.speaker === "ai" && turn.turn <= latestTurn ? Math.max(latest, turn.turn) : latest, 0);
  const recentHuman = new Map(publicTurns.filter(t => t.speaker === "human" && t.turn > previousAi && t.turn <= latestTurn).map(t => [t.turn, t]));
  const evidence = claims.flatMap(claim => {
    const turn = recentHuman.get(claim.turn);
    if (!turn || claim.speaker !== "human" || claim.verified === false) return [];
    const quote = literalSpan(turn.text, claim.quote)?.text;
    if (!quote) return [];
    return [{ ...claim, quote, targets: [...new Set(claim.targets.filter(f => slots.includes(f)))] }];
  });
  const agreed = new Set(slots.filter(f => Object.hasOwn(agreedNames, f)));
  const remaining = slots.filter(f => !agreed.has(f));
  const activeIssues = memory.common.issues.filter(i => i.state === "open" || i.state === "held" || i.state === "carried");
  const currentAnswers = qa.filter(q => q.askedBy === "ai" && q.answer && recentHuman.has(q.answer.turn));
  const answered = currentAnswers.filter(q => q.status === "answered");
  const identityQuestions = qa.filter(q => q.askedBy === "ai" && claims.some(c => c.verified !== false &&
    c.act === "ask" && c.speaker === "ai" && c.turn === q.questionTurn && c.aspect === "referent" &&
    literalSpan(q.questionQuote, c.quote) !== null));
  const signalByTurn = new Map(signals.flatMap(signal => {
    const turn = recentHuman.get(signal.turn);
    const kind = signal.status === "ok" && signal.signal !== null ? signalKinds[signal.signal] : null;
    return turn?.text.trim() && kind ? [[signal.turn, { kind, quote: turn.text }] as const] : [];
  }));
  const candidates: Omit<TroubleCandidate, "id">[] = [];
  const consumed = new Set<PartnerClaimInput>();

  function add(kind: TroubleKind, figures: readonly FigureId[], point: string, quotes: readonly Quote[],
    issueId: string | null = null, fresh = freshConflict.has(kind)) {
    const scoped = [...new Set(figures.filter(f => slots.includes(f) && (unified || fresh || !agreed.has(f))))];
    const existing = candidates.find(c => c.issueId === issueId && c.kind === kind && c.point === point &&
      c.figures.length === scoped.length && c.figures.every(f => scoped.includes(f)));
    if (!existing) candidates.push({ kind, figures: scoped, point, evidence: quotes, issueId, judgmentRelevant: true });
  }

  function concerningIssue(claim: PartnerClaimInput, issue: LocalIssue) {
    if (claim.act === "acknowledge" || claim.act === "unknown" || !compatible(claim.targets, issue.figures)) return false;
    if (claim.issueId === issue.id) return true;
    return claim.answersTurn !== null && qa.some(q => q.issueId === issue.id && q.questionTurn === claim.answersTurn &&
      (strategyPolicy !== V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY || claim.answersQuote == null ||
        literalSpan(q.questionQuote, claim.answersQuote) !== null));
  }

  const negativesToIdentity = answered.filter(q => q.answer?.polarity === "no" && identityQuestions.includes(q));
  const answeredBy = (c: PartnerClaimInput) => answered.find(q => q.answer?.turn === c.turn &&
    (q.answer.quote === c.quote || (c.answersTurn === q.questionTurn && q.answer.quote.includes(c.quote))));

  function kindOf(claim: PartnerClaimInput): TroubleKind | null {
    const { act, aspect, targets, name } = claim;
    const [figure] = targets;
    const directAnswer = answeredBy(claim);
    if (act === "name_reject") return "naming_conflict";
    if (act === "name_propose" && name !== null && targets.length === 1) {
      const priorNames = [
        Object.hasOwn(agreedNames, figure) ? agreedNames[figure] : null,
        ...memory.common.names.filter(n => n.figureId === figure && n.status !== "withdrawn").map(n => n.name),
      ];
      if (priorNames.some(known => known !== null && normalizeName(known) !== normalizeName(name))) return "naming_conflict";
    }
    if (act === "withdraw" || (act === "deny" && !directAnswer)) return "denial_or_retraction";
    const requestsJudgment = (aspect === "referent" && (act === "agree" || act === "name_accept")) || act === "name_propose";
    if (!directAnswer && requestsJudgment && targets.filter(f => !agreed.has(f)).length !== 1) return "unidentified_referent";
    return null;
  }

  const kinds = new Map(evidence.map(claim => [claim, kindOf(claim)]));
  const newConflicts = evidence.filter(claim => {
    const kind = kinds.get(claim);
    return kind != null && freshConflict.has(kind);
  });
  for (const issue of activeIssues) {
    const replies = currentAnswers.filter(q => q.issueId === issue.id);
    const related = evidence.filter(c => concerningIssue(c, issue));
    const recent = pieces(replies.flatMap(answerEvidence), related.map(asQuote));
    if (!recent.length) continue;
    const scoped = issue.figures.length ? issue.figures : [...replies.flatMap(q => q.figures), ...related.flatMap(c => c.targets)];
    const fresh = related.some(c => {
      const signaled = signalByTurn.get(c.turn);
      return newConflicts.includes(c) || (signaled && freshConflict.has(signaled.kind));
    }) || replies.some(q => negativesToIdentity.includes(q));
    add(issue.kind, scoped, issue.point, pieces(issue.evidence, replies.flatMap(questionEvidence), recent), issue.id, fresh);
    related.forEach(c => consumed.add(c));
  }

  for (const claim of evidence) {
    if (consumed.has(claim)) continue;
    const { targets, quote } = claim;
    const kind = kinds.get(claim);
    const signaled = signalByTurn.get(claim.turn)?.kind;
    if (signaled && (signaled === kind || (signaled === "explicit_mismatch" && kind === "denial_or_retraction" && claim.act === "deny"))) continue;
    if (kind && (unified || !targets.length || targets.some(f => !agreed.has(f)) || freshConflict.has(kind))) {
      add(kind, targets, quote, [asQuote(claim)]);
    }
  }

  for (const [turn, { kind, quote }] of signalByTurn) {
    const sources = evidence.filter(c => c.turn === turn);
    if (sources.length && sources.every(c => consumed.has(c))) continue;
    add(kind, sources.flatMap(c => c.targets), quote, [{ turn, speaker: "human", quote }]);
  }

  for (const question of negativesToIdentity) {
    if (activeIssues.some(i => i.id === question.issueId) ||
        candidates.some(c => c.kind === "explicit_mismatch" &&
          c.evidence.some(quote => quote.turn === question.answer?.turn &&
            literalSpan(quote.quote, question.answer.quote) !== null))) continue;
    add("explicit_mismatch", question.figures, question.questionQuote, pieces(questionEvidence(question), answerEvidence(question)));
  }

  const [lastFigure] = remaining;
  const narrowedToLast = (targets: readonly FigureId[]) => targets.includes(lastFigure) && targets.some(f => agreed.has(f));
  const eliminationIdentified = remaining.length === 1 && (
    evidence.some(c => shapeAspects.has(c.aspect) && c.act !== "acknowledge" && c.act !== "ask" && narrowedToLast(c.targets)) ||
    identityQuestions.some(q => q.questionTurn === previousAi && narrowedToLast(q.figures) && currentAnswers.includes(q))
  ) && !candidates.some(c => freshConflict.has(c.kind) && (!c.figures.length || c.figures.includes(lastFigure))) &&
    !newConflicts.some(c => compatible(c.targets, [lastFigure])) &&
    ![...signalByTurn].some(([turn, signal]) => freshConflict.has(signal.kind) &&
      compatible(evidence.filter(c => c.turn === turn).flatMap(c => c.targets), [lastFigure]))
    ? lastFigure : null;

  for (const question of qa) {
    if (question.askedBy !== "ai" || question.questionTurn !== previousAi || question.status !== "open" ||
        activeIssues.some(i => i.id === question.issueId)) continue;
    const partial = question.answer && recentHuman.has(question.answer.turn) ? answerEvidence(question) : [];
    const attempts = evidence.filter(c => c.answersTurn === question.questionTurn && c.answersChecked === "no" &&
      c.act !== "ask" && c.act !== "acknowledge" && c.act !== "unknown" && compatible(c.targets, question.figures));
    if (!partial.length && !attempts.length) continue;
    if (!unified && (
      eliminationIdentified && identityQuestions.includes(question) && question.figures.includes(eliminationIdentified) ||
      question.figures.length && question.figures.every(f => agreed.has(f))
    )) continue;
    const replyQuotes = pieces(partial, attempts.map(asQuote));
    if (candidates.some(c => c.evidence.some(q => replyQuotes.some(r => r.turn === q.turn &&
      r.speaker === q.speaker && literalSpan(q.quote, r.quote) !== null)))) continue;
    add("insufficient_answer", question.figures, question.questionQuote, pieces(questionEvidence(question), replyQuotes));
  }

  const applicable = candidates.filter(c => unified || c.issueId !== null || c.kind !== "unidentified_referent" ||
    !eliminationIdentified || !c.figures.includes(eliminationIdentified));
  return { candidates: applicable.map((candidate, index) => ({ ...candidate, id: `trouble:${latestTurn}:${index + 1}` })), eliminationIdentified };
};
