import assert from "node:assert/strict";
import test from "node:test";
import type {
  BuildTroubleCandidates, LocalIssue, PartnerClaimInput, PublicTurn, QuestionAnswer, TroubleCandidate,
} from "../dialogue-model/runtime/v26/contract.ts";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY } from "../dialogue-model/runtime/v26/contract.ts";
import { applyQuestionAnswers, createV26Memory } from "../dialogue-model/runtime/v26/memory.ts";
import { linkQuestionsAndAnswers } from "../dialogue-model/runtime/v26/qa-link.ts";
import { buildTroubleCandidates } from "../dialogue-model/runtime/v26/troubles.ts";

type ScopedClaim = PartnerClaimInput;
type ScopedInput = Parameters<BuildTroubleCandidates>[0];

const slots = ["own-a", "own-b", "own-c"];
const widthQuestion = "上側の幅は同じですか？";
const appearance = "全体は折りたたんだ台に見えます。";
const denialQuote = "台のようには見えません。";
const partialQuote = "幅は左側しか見えていません。";
const earlier: PublicTurn = { turn: 1, speaker: "human", text: "上側の幅と先端の角度がまだよく分かりません。" };
const ai: PublicTurn = { turn: 2, speaker: "ai", text: widthQuestion + appearance };
const denialTurn: PublicTurn = { turn: 3, speaker: "human", text: denialQuote };

const width: LocalIssue = {
  id: "issue-width", kind: "understanding_difficulty", figures: [slots[0]], point: "上側の幅",
  sourceTurn: earlier.turn, evidence: [{ turn: earlier.turn, speaker: "human", quote: earlier.text }],
  state: "open", tried: [{ turn: ai.turn, what: "repair_now", answered: false }],
};
const baseMemory = createV26Memory({ slots, observationMemo: null });
const memory = { ...baseMemory, common: { ...baseMemory.common, issues: [width] } };
const awaitingWidth: QuestionAnswer = {
  id: "q:2:1", askedBy: "ai", questionTurn: ai.turn, questionQuote: widthQuestion, figures: width.figures,
  issueId: width.id, answer: null, status: "open",
};

const denial: ScopedClaim = {
  turn: denialTurn.turn, speaker: "human", quote: denialQuote, act: "deny", aspect: "construal",
  targets: [slots[0]], name: null, answersTurn: ai.turn, verified: true, answersChecked: "no",
  issueId: "graph-appearance",
};
const partialWidth: ScopedClaim = {
  turn: denialTurn.turn, speaker: "human", quote: partialQuote, act: "assert", aspect: "part",
  targets: [slots[0]], name: null, answersTurn: ai.turn, verified: true, answersChecked: "unknown",
  issueId: "graph-width", answersQuote: "幅は同じですか",
};

function candidates(claims: readonly ScopedClaim[], overrides: Partial<ScopedInput> = {}) {
  const input: ScopedInput = {
    memory, claims, qa: [awaitingWidth], publicTurns: [earlier, ai, denialTurn],
    signals: [], agreedNames: {}, slots, latestTurn: denialTurn.turn, ...overrides,
  };
  return buildTroubleCandidates(input).candidates;
}

function continuedIssue(quote: string): Omit<TroubleCandidate, "id"> {
  return {
    issueId: width.id, kind: width.kind, figures: width.figures, point: width.point,
    evidence: [...width.evidence, { turn: denialTurn.turn, speaker: "human", quote }], judgmentRelevant: true,
  };
}

const independentDenial: Omit<TroubleCandidate, "id"> = {
  issueId: null, kind: "denial_or_retraction", figures: [slots[0]], point: denialQuote,
  evidence: [{ turn: denialTurn.turn, speaker: "human", quote: denialQuote }], judgmentRelevant: true,
};
const semantics = (items: readonly TroubleCandidate[]) => items.map(({ id: _id, ...item }) => item);

test("F1 v2 keeps a denial of a distinct claim in the same AI turn separate from an open repair", () => {
  const result = candidates([{ ...denial, answersQuote: appearance }], { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY });
  assert.deepEqual(semantics(result), [independentDenial]);
  assert.doesNotMatch(JSON.stringify(result), /answersQuote|strategyPolicy/u);
});

test("F1 v2 separates a partial answer and an unrelated denial in the same human utterance", () => {
  const combined = { ...denialTurn, text: partialQuote + denialQuote };
  const result = candidates([partialWidth, { ...denial, answersQuote: appearance }], {
    strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, publicTurns: [earlier, ai, combined],
  });
  assert.deepEqual(new Map(semantics(result).map(item => [item.issueId, item])), new Map([
    [width.id, continuedIssue(partialQuote)], [null, independentDenial],
  ]));
  assert.equal(result.length, 2);
});

test("F1 v2 recognizes partial answers whose antecedent quote is contained in the question", () => {
  const partialTurn = { ...denialTurn, text: partialQuote };
  assert.deepEqual(semantics(candidates([partialWidth], {
    strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, publicTurns: [earlier, ai, partialTurn],
  })), [continuedIssue(partialQuote)]);
});

test("F1 v2 falls back to the turn when the antecedent quote is unavailable", () => {
  for (const row of [denial, { ...denial, answersQuote: null }]) {
    assert.deepEqual(semantics(candidates([row], { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY })), [continuedIssue(denialQuote)]);
  }
});

test("F1 v2 retains a verified link to the issue itself even if the antecedent quote differs", () => {
  const tied = { ...denial, issueId: width.id, answersQuote: appearance };
  assert.deepEqual(semantics(candidates([tied], { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY })), [continuedIssue(denialQuote)]);
});

test("F1 v1 preserves the turn-level result and its bytes when no scoped policy is set", () => {
  const old = candidates([denial]);
  assert.deepEqual(semantics(old), [continuedIssue(denialQuote)]);
  assert.equal(JSON.stringify(candidates([{ ...denial, answersQuote: appearance }])), JSON.stringify(old));
});

const tipQuestion = "もう一つの図形は先端が斜めですか？";
const bothQuestions: PublicTurn = { ...ai, text: widthQuestion + tipQuestion };
const tip: LocalIssue = { ...width, id: "issue-tip", figures: [slots[1]], point: "先端の角度" };
const ask = (quote: string, figures: readonly string[], issueId: string | null): PartnerClaimInput => ({
  turn: bothQuestions.turn, speaker: "ai", quote, act: "ask", aspect: "part",
  targets: figures, name: null, answersTurn: null, issueId,
});
const checkedWidth: PartnerClaimInput = {
  turn: denialTurn.turn, speaker: "human", quote: "幅は同じです。", act: "agree", aspect: "part",
  targets: width.figures, name: null, answersTurn: bothQuestions.turn, verified: true, answersChecked: "yes",
};
const questionMemory = { ...memory, common: { ...memory.common, issues: [width, tip] } };

function rememberQuestions(questions: readonly PartnerClaimInput[], reply: PartnerClaimInput) {
  const publicTurns = [earlier, bothQuestions, { ...denialTurn, text: reply.quote }];
  const pairs = linkQuestionsAndAnswers({ publicTurns, claims: [...questions, reply], previous: [], latestTurn: reply.turn });
  return applyQuestionAnswers(questionMemory, pairs).qa;
}

test("F3 Q and memory preserve two pre-linked questions from one AI turn and answer only the referenced one", () => {
  const pairs = rememberQuestions([ask(widthQuestion, width.figures, width.id), ask(tipQuestion, tip.figures, tip.id)], checkedWidth);
  assert.deepEqual(pairs, [
    { ...awaitingWidth, status: "answered", answer: { turn: checkedWidth.turn, quote: checkedWidth.quote, polarity: "yes" } },
    { id: "q:2:2", askedBy: "ai", questionTurn: bothQuestions.turn, questionQuote: tipQuestion,
      figures: tip.figures, issueId: tip.id, answer: null, status: "open" },
  ]);
});

test("F3 Q and memory keep ambiguous pre-projected questions unlinked and unexpanded", () => {
  for (const figures of [width.figures, []]) {
    const reply = { ...checkedWidth, quote: "はい。", targets: [] };
    const pairs = rememberQuestions([ask(widthQuestion, figures, null), ask(tipQuestion, figures, null)], reply);
    assert.deepEqual(pairs.map(({ questionQuote, issueId, figures, answer, status }) => ({ questionQuote, issueId, figures, answer, status })),
      [widthQuestion, tipQuestion].map(questionQuote => ({ questionQuote, issueId: null, figures, answer: null, status: "open" })));
  }
});
