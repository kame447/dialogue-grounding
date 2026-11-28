import { literalSpan } from "../judgment/public-evidence.mjs";
import type { BuildTroubleCandidates, FigureId, LocalIssue, PartnerClaimInput, QuestionAnswer, Quote, TroubleCandidate, TroubleKind } from "./contract.ts";

const shapeAspects = new Set(["referent", "part", "contour", "orientation", "position", "construal", "name"]);
const freshConflict = new Set<TroubleKind>(["explicit_mismatch", "denial_or_retraction", "naming_conflict"]);
const difficulty = /^(?:う[うー〜]*ん+|(?:えーと[、,\s]*)?(?:(?:説明|意味)(?:が|は)[、,\s]*)?(?:よく)?(?:分かりません|わかりません|分からない|わからない|分かんない|わかんない|判断できません|判断できない|難しいです))[、,。．.!！…\s]*$/u;
const unidentified = /(?:どの図形(?:か|のことか)|どれ(?:か|のことか)|指している図形が)[、,\s]*(?:よく)?(?:分から|わから|特定でき|判断でき)/u;
const explicitMismatch = /(?:別の図形(?:です|だと思)|同じ図形(?:では|じゃ)(?:ない|ありません)|(?:形|向き|位置|見え方)が違(?:う|います)|食い違(?:う|います|って)|一致(?:しない|しません))/u;
const retraction = /(?:取り消(?:します|したい)|撤回(?:します|したい)|(?:前|さっき)の(?:説明|案)(?:は|を)やめ)/u;
const identityQuestion = /(?:同じ(?:図形|形)|どの図形|どの形|どれ|どちら|指して(?:いる|います)|その図形で)/u;
const sameFigureCheck = /(?:同じ(?:図形|形)|その図形)(?:のこと)?(?:ですか|でしょうか)[?？。\s]*$/u;

function statedTrouble(quote: string): TroubleKind | null {
  if (/(?:[?？]|(?:です|ます|でしょう|ません|ない)か)[。．.\s]*$/u.test(quote)) return null;
  if (explicitMismatch.test(quote)) return "explicit_mismatch";
  if (retraction.test(quote)) return "denial_or_retraction";
  if (unidentified.test(quote)) return "unidentified_referent";
  return difficulty.test(quote) ? "understanding_difficulty" : null;
}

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

export const buildTroubleCandidates: BuildTroubleCandidates = ({ memory, claims, qa, publicTurns, agreedNames, slots, latestTurn }) => {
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
  const judgmentQuestions = qa.filter(q => q.askedBy === "ai" && q.questionTurn === previousAi &&
    (identityQuestion.test(q.questionQuote) || claims.some(c => c.verified !== false && c.act === "ask" &&
      c.speaker === "ai" && c.turn === q.questionTurn && c.aspect === "referent" && q.questionQuote.includes(c.quote))));
  const candidates: Omit<TroubleCandidate, "id">[] = [];
  const consumed = new Set<PartnerClaimInput>();

  function add(kind: TroubleKind, figures: readonly FigureId[], point: string, quotes: readonly Quote[],
    issueId: string | null = null, fresh = freshConflict.has(kind)) {
    const scoped = [...new Set(figures.filter(f => slots.includes(f) && (fresh || !agreed.has(f))))];
    const existing = candidates.find(c => c.issueId === issueId && c.kind === kind && c.point === point &&
      c.figures.length === scoped.length && c.figures.every(f => scoped.includes(f)));
    if (!existing) candidates.push({ kind, figures: scoped, point, evidence: quotes, issueId, judgmentRelevant: true });
  }

  function concerningIssue(claim: PartnerClaimInput, issue: LocalIssue) {
    if (claim.act === "acknowledge" || claim.act === "unknown" || !compatible(claim.targets, issue.figures)) return false;
    if (claim.issueId === issue.id) return true;
    return claim.answersTurn !== null && qa.some(q => q.issueId === issue.id && q.questionTurn === claim.answersTurn);
  }

  const negativesToIdentity = answered.filter(q => q.answer?.polarity === "no" && sameFigureCheck.test(q.questionQuote));
  const answeredBy = (c: PartnerClaimInput) => answered.find(q => q.answer?.turn === c.turn &&
    (q.answer.quote === c.quote || (c.answersTurn === q.questionTurn && q.answer.quote.includes(c.quote))));

  function kindOf(claim: PartnerClaimInput): TroubleKind | null {
    const { act, aspect, targets, quote, name } = claim;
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
    const stated = act === "ask" ? null : statedTrouble(quote);
    if (stated) return stated;
    if (act === "withdraw" || (act === "deny" && !directAnswer)) return "denial_or_retraction";
    if (act === "difficulty") return "understanding_difficulty";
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
    const fresh = related.some(c => newConflicts.includes(c)) || replies.some(q => negativesToIdentity.includes(q));
    add(issue.kind, scoped, issue.point, pieces(issue.evidence, replies.flatMap(questionEvidence), recent), issue.id, fresh);
    related.forEach(c => consumed.add(c));
  }

  for (const claim of evidence) {
    if (consumed.has(claim)) continue;
    const { targets, quote } = claim;
    const kind = kinds.get(claim);
    if (kind && (!targets.length || targets.some(f => !agreed.has(f)) || freshConflict.has(kind))) {
      add(kind, targets, quote, [asQuote(claim)]);
    }
  }

  for (const turn of recentHuman.values()) {
    const text = turn.text.trim();
    if (!text || evidence.some(c => c.turn === turn.turn && c.quote === text)) continue;
    const kind = statedTrouble(text);
    if (kind && !currentAnswers.some(q => q.answer?.turn === turn.turn && q.status === "open")) {
      add(kind, [], text, [{ turn: turn.turn, speaker: "human", quote: text }]);
    }
  }

  for (const question of negativesToIdentity) {
    if (activeIssues.some(i => i.id === question.issueId) ||
        candidates.some(c => c.kind === "explicit_mismatch" &&
          c.evidence.some(quote => quote.turn === question.answer?.turn && quote.quote === question.answer.quote))) continue;
    add("explicit_mismatch", question.figures, question.questionQuote, pieces(questionEvidence(question), answerEvidence(question)));
  }

  const [lastFigure] = remaining;
  const narrowedToLast = (targets: readonly FigureId[]) => targets.includes(lastFigure) && targets.some(f => agreed.has(f));
  const eliminationIdentified = remaining.length === 1 && (
    evidence.some(c => shapeAspects.has(c.aspect) && c.act !== "acknowledge" && c.act !== "ask" &&
      (narrowedToLast(c.targets) || (compatible(c.targets, [lastFigure]) && /(?:残り|最後)の(?:図形|形)/u.test(c.quote)))) ||
    judgmentQuestions.some(q => narrowedToLast(q.figures) && currentAnswers.includes(q))
  ) && !candidates.some(c => freshConflict.has(c.kind) && (!c.figures.length || c.figures.includes(lastFigure))) &&
    !newConflicts.some(c => compatible(c.targets, [lastFigure]))
    ? lastFigure : null;

  for (const question of qa) {
    if (question.askedBy !== "ai" || question.questionTurn !== previousAi || question.status !== "open" ||
        activeIssues.some(i => i.id === question.issueId)) continue;
    const partial = question.answer && recentHuman.has(question.answer.turn) ? answerEvidence(question) : [];
    const attempts = evidence.filter(c => c.answersTurn === question.questionTurn && c.answersChecked === "no" &&
      c.act !== "ask" && c.act !== "acknowledge" && c.act !== "unknown" && compatible(c.targets, question.figures));
    if (!partial.length && !attempts.length) continue;
    if (eliminationIdentified && judgmentQuestions.includes(question) && question.figures.includes(eliminationIdentified)) continue;
    if (question.figures.length && question.figures.every(f => agreed.has(f))) continue;
    const replyQuotes = pieces(partial, attempts.map(asQuote));
    if (candidates.some(c => c.evidence.some(q => replyQuotes.some(r => r.turn === q.turn && r.quote === q.quote)))) continue;
    add("insufficient_answer", question.figures, question.questionQuote, pieces(questionEvidence(question), replyQuotes));
  }

  const applicable = candidates.filter(c => c.issueId !== null || c.kind !== "unidentified_referent" ||
    !eliminationIdentified || !c.figures.includes(eliminationIdentified));
  return { candidates: applicable.map((candidate, index) => ({ ...candidate, id: `trouble:${latestTurn}:${index + 1}` })), eliminationIdentified };
};
