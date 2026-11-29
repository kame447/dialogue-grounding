import assert from "node:assert/strict";
import test from "node:test";
import type { PartnerClaimInput, PublicTurn, QuestionAnswer } from "../dialogue-model/runtime/v26/contract.ts";
import { linkQuestionsAndAnswers } from "../dialogue-model/runtime/v26/qa-link.ts";

const aiQuestion: PublicTurn = { turn: 1, speaker: "ai", text: "縁に切れ込みはありますか？" };
const claim = (turn: PublicTurn, changes: Partial<PartnerClaimInput> = {}): PartnerClaimInput => ({
  turn: turn.turn, speaker: turn.speaker, quote: turn.text, act: "ask", aspect: "part",
  targets: ["f1"], name: null, answersTurn: null, ...changes,
});
const aiClaim = claim(aiQuestion, { issueId: "edge" });

function link(publicTurns: PublicTurn[], claims: PartnerClaimInput[] = [], previous: readonly QuestionAnswer[] = [],
  latestTurn = publicTurns.at(-1)!.turn) {
  return linkQuestionsAndAnswers({ publicTurns, claims, previous, latestTurn });
}

test("short yes and no inherit the immediate polar question's target and issue", () => {
  for (const [quote, polarity] of [["はい。", "yes"], ["ええ、あります。", "yes"], ["いいえ。", "no"]] as const) {
    const human = { turn: 2, speaker: "human", text: quote } as const;
    const answer = claim(human, { act: polarity === "yes" ? "agree" : "deny", targets: [], answersChecked: "yes" });
    const qa = link([aiQuestion, human], [aiClaim, answer]);
    assert.deepEqual(qa, [{ id: "q:1:1", askedBy: "ai", questionTurn: 1, questionQuote: aiQuestion.text,
      figures: ["f1"], issueId: "edge", answer: { turn: 2, quote, polarity }, status: "answered" }]);
  }
});

test("a rejected classification can recover an adjacent answer without copying its extra targets", () => {
  const human = { turn: 2, speaker: "human", text: "はい、あります。" } as const;
  const answer = claim(human, { act: "agree", targets: ["f1", "f2"], answersTurn: 1, answersChecked: "yes", verified: false,
    issueId: "wrong-legacy-issue" });
  const qa = link([aiQuestion, human], [aiClaim, answer]);
  assert.equal(qa[0].status, "answered");
  assert.deepEqual(qa[0].figures, ["f1"]);
  assert.equal(qa[0].issueId, "edge");
  assert.equal(link([aiQuestion, human], [aiClaim, { ...answer, targets: ["f2"] }])[0].status, "open");
  assert.equal(link([aiQuestion, human], [aiClaim, { ...answer, quote: "ありません" }])[0].answer, null);
});

test("a verified acknowledgement and its original classification recover exactly one answer", () => {
  const ai = { ...aiQuestion, turn: 2 };
  const human = { turn: 3, speaker: "human", text: "はい。" } as const;
  const question = claim(ai, { issueId: "edge" });
  const acknowledged = claim(human, { act: "acknowledge", targets: [], answersChecked: "yes", verified: true });
  const original = claim(human, { act: "agree", targets: [], answersTurn: 2, answersChecked: "yes", verified: false });
  for (const projections of [[acknowledged, original], [original, acknowledged]]) {
    const qa = link([ai, human], [question, ...projections]);
    assert.deepEqual(qa, [{ id: "q:2:1", askedBy: "ai", questionTurn: 2, questionQuote: ai.text,
      figures: ["f1"], issueId: "edge", answer: { turn: 3, quote: "はい。", polarity: "yes" }, status: "answered" }]);
    assert.deepEqual(link([ai, human], [question, ...projections], qa), qa);
  }
});

test("a legacy downgrade cannot attach to the remaining open question of a multi-question turn", () => {
  const secondQuote = "中央に角がありますか？";
  const ai = { ...aiQuestion, text: `${aiQuestion.text} ${secondQuote}` };
  const human = { turn: 2, speaker: "human", text: "はい。" } as const;
  const questions = [aiClaim, claim(ai, { quote: secondQuote })];
  const [first, second] = link([ai], questions);
  const previous: QuestionAnswer[] = [{ ...first, status: "answered",
    answer: { turn: 2, quote: human.text, polarity: "yes" } }, second];
  const original = claim(human, { act: "agree", targets: [], answersTurn: 1, answersChecked: "yes", verified: false });
  assert.deepEqual(link([ai, human], [...questions, original], previous), previous);
});

test("a typed content answer addresses an ordinary human question; an unlinked reply leaves it open", () => {
  const human = { turn: 1, speaker: "human", text: "全体はどう見えますか？" } as const;
  const ai = { turn: 2, speaker: "ai", text: "折りたたんだ定規に見えます。" } as const;
  const open = link([human, ai], [claim(human, { aspect: "construal" })]);
  assert.equal(open[0].askedBy, "human");
  assert.equal(open[0].status, "open");
  const answered = link([human, ai], [claim(ai, { act: "construe", aspect: "construal", answersTurn: 1 })], open);
  assert.deepEqual(answered[0].answer, { turn: 2, quote: ai.text, polarity: "content" });
  assert.deepEqual(link([human, ai], [], answered), answered);
});

test("short agreement alone cannot resolve multiple questions, a wh-question or a delayed question", () => {
  const yes = { turn: 3, speaker: "human", text: "はい。" } as const;
  const combined = { ...aiQuestion, text: `${aiQuestion.text} 中央に角がありますか？` };
  const secondQuestion = claim(combined, { quote: "中央に角がありますか？" });
  const labelled = claim(yes, { act: "agree", answersChecked: "yes" });
  assert.deepEqual(link([combined, yes], [aiClaim, secondQuestion, labelled]).map(q => q.status), ["open", "open"]);
  const wh = { ...aiQuestion, text: "どの縁に切れ込みがありますか？" };
  assert.equal(link([wh, yes], [claim(wh), claim(yes, { act: "acknowledge", answersChecked: "no" })])[0].status, "open");
  const earlierHuman = { turn: 2, speaker: "human", text: "少し待ってください。" } as const;
  assert.equal(link([aiQuestion, earlierHuman, yes], [aiClaim])[0].status, "open");
  assert.equal(link([aiQuestion, earlierHuman, yes], [aiClaim, claim(yes, {
    act: "agree", answersTurn: 1, answersChecked: "yes", verified: false,
  })])[0].status, "open");
});

test("an explicit non-answer stays open and ambiguous judgment can retain the answer quote", () => {
  const ack = { turn: 2, speaker: "human", text: "はい。" } as const;
  assert.equal(link([aiQuestion, ack], [aiClaim, claim(ack, { act: "acknowledge", answersChecked: "no" })])[0].answer, null);
  const unsure = { ...ack, text: "よく分かりません。" };
  const [result] = link([aiQuestion, unsure], [aiClaim, claim(unsure, { act: "assert", answersTurn: 1, answersChecked: "unknown" })]);
  assert.equal(result.status, "open");
  assert.deepEqual(result.answer, { turn: 2, quote: unsure.text, polarity: "unknown" });
});

test("question records come from classified asks irrespective of punctuation", () => {
  const ask = { turn: 1, speaker: "human", text: "どの辺ですか" } as const;
  const unclassified = { turn: 2, speaker: "ai", text: "短い方？" } as const;
  assert.deepEqual(link([ask, unclassified], [claim(ask)]).map(q => [q.questionTurn, q.status]), [[1, "open"]]);
  assert.deepEqual(link([ask, unclassified], [claim(ask, { act: "assert" }), claim(unclassified, { act: "name_propose" })]), []);
});

test("retained public quotes and questions never include future or mismatched-speaker claims", () => {
  const human = { turn: 2, speaker: "human", text: "どの辺が長いですか？" } as const;
  const prior = link([aiQuestion, human], [aiClaim, claim(human)]);
  const qa = link([aiQuestion, human], [aiClaim, claim(human), claim(aiQuestion, { speaker: "human", quote: "存在しない問い" })], prior, 1);
  assert.equal(qa.length, 1);
  assert.equal(qa[0].questionQuote, aiQuestion.text);
});

test("a scoped answer closes only its own question in a two-question utterance", () => {
  const secondQuote = "中心に角はありますか？";
  const ai = { ...aiQuestion, text: `${aiQuestion.text}${secondQuote}` };
  const human = { turn: 2, speaker: "human", text: "切れ込みはあります。" } as const;
  const result = link([ai, human], [aiClaim, claim(ai, { quote: secondQuote, targets: ["f2"] }),
    claim(human, { act: "agree", targets: ["f1"], answersTurn: 1, answersChecked: "yes" })]);
  assert.deepEqual(result.map(pair => [pair.figures, pair.status, pair.answer]), [
    [["f1"], "answered", { turn: 2, quote: human.text, polarity: "yes" }],
    [["f2"], "open", null],
  ]);
});
