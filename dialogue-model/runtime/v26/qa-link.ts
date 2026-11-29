import { literalSpan } from "../judgment/public-evidence.mjs";
import type { AnswerPolarity, LinkQuestionsAndAnswers, PartnerClaimInput, PublicTurn, QuestionAnswer } from "./contract.ts";

type Answer = NonNullable<QuestionAnswer["answer"]>;

const completeAnswers = new Set<AnswerPolarity>(["yes", "no", "content"]);
const contentActs = new Set(["assert", "construe", "name_propose"]);

function addQuestions(questions: Map<string, QuestionAnswer>, turn: PublicTurn, claims: readonly PartnerClaimInput[]) {
  const found = claims.filter(c => c.verified !== false && c.act === "ask").map(c => ({
    quote: c.quote, figures: c.targets, issueId: c.issueId ?? null,
  }));
  const existing = [...questions.values()].filter(q => q.questionTurn === turn.turn && q.askedBy === turn.speaker);
  for (const { quote, figures, issueId } of found) {
    const question = existing.find(q => q.questionQuote === quote) ??
      (existing.length === 1 && found.length === 1 && (existing[0].questionQuote.includes(quote) || quote.includes(existing[0].questionQuote))
        ? existing[0] : undefined);
    if (question) {
      if ((question.figures.length === 0 && figures.length > 0) || (question.issueId === null && issueId !== null)) {
        questions.set(question.id, { ...question, figures: question.figures.length ? question.figures : [...new Set(figures)],
          issueId: question.issueId ?? issueId });
      }
      continue;
    }
    const id = `q:${turn.turn}:${existing.length + 1}`;
    const added: QuestionAnswer = { id, askedBy: turn.speaker, questionTurn: turn.turn, questionQuote: quote,
      figures: [...new Set(figures)], issueId, answer: null, status: "open" };
    questions.set(id, added);
    existing.push(added);
  }
}

function chooseQuestion(claim: PartnerClaimInput, open: readonly QuestionAnswer[], adjacent: readonly QuestionAnswer[]): QuestionAnswer | undefined {
  // A rejected legacy classification can only recover an adjacent answer.
  const nearbyOnly = claim.verified === false || claim.answersTurn === null;
  if (claim.verified === false && claim.answersChecked !== "yes") return undefined;
  if (claim.verified === false && adjacent.length !== 1) return undefined;
  const possible = (nearbyOnly ? open.filter(q => adjacent.includes(q)) : open)
    .filter(q => claim.answersTurn === null || q.questionTurn === claim.answersTurn);
  const compatible = possible.filter(q => !q.figures.length || !claim.targets.length || q.figures.some(f => claim.targets.includes(f)));
  const sameIssue = claim.verified !== false && claim.issueId ? compatible.filter(q => q.issueId === claim.issueId) : [];
  const matches = sameIssue.length ? sameIssue : compatible;
  return matches.length === 1 ? matches[0] : undefined;
}

function classifiedPolarity(claim: PartnerClaimInput): AnswerPolarity | null {
  if (claim.answersChecked === "no" || (claim.answersTurn === null && claim.answersChecked !== "yes")) return null;
  if (claim.act === "agree" || claim.act === "name_accept") return "yes";
  if (claim.act === "deny" || claim.act === "name_reject") return "no";
  if (claim.answersChecked === "unknown" && (contentActs.has(claim.act) || claim.act === "unknown")) return "unknown";
  if (contentActs.has(claim.act)) return "content";
  return null;
}

function recordAnswers(questions: Map<string, QuestionAnswer>, turn: PublicTurn, previous: PublicTurn | undefined, claims: readonly PartnerClaimInput[]) {
  const earlier = [...questions.values()].filter(q => q.askedBy !== turn.speaker && q.questionTurn < turn.turn);
  const open = earlier.filter(q => q.status === "open" && (!q.answer || q.answer.turn < turn.turn));
  const adjacent = earlier.filter(q => q.questionTurn === previous?.turn);
  const answers = new Map<string, Answer[]>();
  for (const claim of claims) {
    const question = chooseQuestion(claim, open, adjacent);
    const polarity = question && classifiedPolarity(claim);
    if (question && polarity) {
      const options = answers.get(question.id) ?? [];
      options.push({ turn: turn.turn, quote: claim.quote, polarity });
      answers.set(question.id, options);
    }
  }
  for (const [id, options] of answers) {
    const answer = options[0];
    if (answer && options.every(option => option.polarity === answer.polarity)) {
      questions.set(id, { ...questions.get(id)!, answer, status: completeAnswers.has(answer.polarity) ? "answered" : "open" });
    }
  }
}

export const linkQuestionsAndAnswers: LinkQuestionsAndAnswers = ({ publicTurns, claims, previous, latestTurn }) => {
  const questions = new Map(previous.filter(q => q.questionTurn <= latestTurn && (q.answer === null || q.answer.turn <= latestTurn))
    .map(q => [q.id, q]));
  const turns = publicTurns.filter(t => t.turn <= latestTurn).sort((a, b) => a.turn - b.turn);
  for (const [index, turn] of turns.entries()) {
    const current = claims.flatMap(claim => {
      if (claim.turn !== turn.turn || claim.speaker !== turn.speaker) return [];
      const quote = literalSpan(turn.text, claim.quote)?.text;
      return quote ? [{ ...claim, quote }] : [];
    });
    recordAnswers(questions, turn, turns[index - 1], current);
    addQuestions(questions, turn, current);
  }
  return [...questions.values()].sort((a, b) => a.questionTurn - b.questionTurn);
};
