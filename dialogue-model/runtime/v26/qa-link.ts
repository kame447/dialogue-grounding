import { literalSpan } from "../judgment/public-evidence.mjs";
import type { AnswerPolarity, LinkQuestionsAndAnswers, PartnerClaimInput, PublicTurn, QuestionAnswer } from "./contract.ts";

type Answer = NonNullable<QuestionAnswer["answer"]>;

const completeAnswers = new Set<AnswerPolarity>(["yes", "no", "content"]);
const contentActs = new Set(["assert", "construe", "name_propose"]);
const questionEnding = /(?:[？?]|(?:です|ます|でしょう|ません|ない)か)[。．.\s]*$/u;
const openQuestion = /(?:どの|どれ|どんな|どこ|どちら|どう|どっち|なぜ|何|なん(?:と|の|個|枚)|いくつ)/u;

function replyPolarity(quote: string): AnswerPolarity | null {
  const text = quote.normalize("NFKC").trim();
  if (/[?？]/u.test(text)) return null;
  const reply = text.replace(/[。.!！、,\s]+$/u, "");
  if (/^(?:(?:はい|ええ|うん)[、,。\s]*)?(?:あります|見えます|います|そうです|合っています|同じです)(?:ね|よ)?$|^(?:はい|ええ|うん)$/u.test(reply)) return "yes";
  if (/^(?:(?:いいえ|いえ)[、,。\s]*)?(?:ありません|ないです|見えません|違います|違う)(?:ね|よ)?$|^(?:いいえ|いえ)$/u.test(reply)) return "no";
  if (/^(?:よく)?(?:分かりません|わかりません|分からない|わからない|判断できません|判断できない|分かんない|わかんない)(?:ね|よ|です)?$/u.test(reply)) return "unknown";
  if (/^(?:一部|半分|そこ)だけ(?:は)?(?:分かります|わかります|分かる|わかる|見えます|合っています)(?:ね|よ)?$/u.test(reply)) return "partial";
  return null;
}

function isPolar(question: QuestionAnswer): boolean {
  const text = question.questionQuote.replace(/「[^」]*」|何か|どこか|なんとなく/gu, "");
  return !openQuestion.test(text) || /(?:で(?:は)?どうですか|ってどうですか)[?？。\s]*$/u.test(text);
}

function addQuestions(questions: Map<string, QuestionAnswer>, turn: PublicTurn, claims: readonly PartnerClaimInput[]) {
  const typed = claims.filter(c => c.verified !== false &&
    (c.act === "ask" || (c.act === "name_propose" && questionEnding.test(c.quote))));
  const found = typed.map(c => ({
    quote: c.quote, figures: c.targets, issueId: c.issueId ?? null,
  }));
  // Keep clear public questions even when deferred extraction has supplied no claim.
  for (const part of turn.text.match(/[^。．!?！？\n]+[。．!?！？]?/gu) ?? []) {
    const quote = part.trim();
    if (questionEnding.test(quote) && !typed.some(c => quote.includes(c.quote) || c.quote.includes(quote))) {
      found.push({ quote, figures: [], issueId: null });
    }
  }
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
  const possible = (nearbyOnly ? adjacent : open)
    .filter(q => claim.answersTurn === null || q.questionTurn === claim.answersTurn);
  const compatible = possible.filter(q => !q.figures.length || !claim.targets.length || q.figures.some(f => claim.targets.includes(f)));
  const sameIssue = claim.verified !== false && claim.issueId ? compatible.filter(q => q.issueId === claim.issueId) : [];
  const matches = sameIssue.length ? sameIssue : compatible;
  return matches.length === 1 ? matches[0] : undefined;
}

function classifiedPolarity(claim: PartnerClaimInput, question: QuestionAnswer): AnswerPolarity | null {
  if (claim.answersChecked === "no") return null;
  const explicit = claim.answersTurn !== null || claim.answersChecked === "yes";
  const spoken = replyPolarity(claim.quote);
  if (spoken === "partial" || spoken === "unknown") return spoken;
  if (claim.act === "name_accept" || claim.act === "name_reject") {
    if (explicit && isPolar(question)) return claim.act === "name_accept" ? "yes" : "no";
    return null;
  }
  if (claim.act === "agree" || claim.act === "deny") {
    const polarity = claim.act === "agree" ? "yes" : "no";
    return isPolar(question) && (spoken === polarity || (spoken === null && explicit)) ? polarity : null;
  }
  if (contentActs.has(claim.act) && explicit) {
    if (spoken === null) return "content";
    return isPolar(question) ? spoken : null;
  }
  return null;
}

function recordAnswers(questions: Map<string, QuestionAnswer>, turn: PublicTurn, previous: PublicTurn | undefined, claims: readonly PartnerClaimInput[]) {
  const earlier = [...questions.values()].filter(q => q.askedBy !== turn.speaker && q.questionTurn < turn.turn);
  const open = earlier.filter(q => q.status === "open" && (!q.answer || q.answer.turn < turn.turn));
  const onPrevious = earlier.filter(q => q.questionTurn === previous?.turn);
  const adjacent = open.filter(q => onPrevious.includes(q));
  const answers = new Map<string, Answer[]>();
  for (const claim of claims) {
    const question = chooseQuestion(claim, open, adjacent);
    const polarity = question && classifiedPolarity(claim, question);
    if (question && polarity) {
      const options = answers.get(question.id) ?? [];
      options.push({ turn: turn.turn, quote: claim.quote, polarity });
      answers.set(question.id, options);
    }
  }
  const [question] = adjacent;
  if (onPrevious.length === 1 && question && !answers.size && !claims.some(c =>
    (c.answersTurn !== null && c.answersTurn !== question.questionTurn) || c.answersChecked === "no" ||
    (c.act !== "unknown" && c.act !== "acknowledge"))) {
    const polarity = replyPolarity(turn.text);
    if (polarity && (isPolar(question) || !completeAnswers.has(polarity))) {
      answers.set(question.id, [{ turn: turn.turn, quote: turn.text.trim(), polarity }]);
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
