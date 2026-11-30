import assert from "node:assert/strict";
import test from "node:test";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY } from "../dialogue-model/runtime/v26/contract.ts";
import type { BuildTroubleCandidates, HumanSignal, HumanSignalKind, PartnerClaimInput, PublicTurn, V26Memory } from "../dialogue-model/runtime/v26/contract.ts";
import { linkQuestionsAndAnswers } from "../dialogue-model/runtime/v26/qa-link.ts";
import { buildTroubleCandidates } from "../dialogue-model/runtime/v26/troubles.ts";

type Input = Parameters<BuildTroubleCandidates>[0];
const slots = ["f1", "f2", "f3"];
const memory: V26Memory = { version: "v26_memory_v1", own: [], partner: [], qa: [], common: { currentFigure: null, names: [], issues: [] } };
const claim = (turn: PublicTurn, changes: Partial<PartnerClaimInput> = {}): PartnerClaimInput => ({
  turn: turn.turn, speaker: turn.speaker, quote: turn.text, act: "assert", aspect: "part", targets: [], name: null, answersTurn: null,
  ...changes,
});
const signal = (turn: PublicTurn, kind: HumanSignalKind): HumanSignal =>
  ({ turn: turn.turn, status: "ok", signal: kind, scores: null });

function evaluate(publicTurns: PublicTurn[], claims: PartnerClaimInput[] = [], extra: Partial<Input> = {}) {
  const latestTurn = publicTurns.at(-1)!.turn;
  const qa = linkQuestionsAndAnswers({ publicTurns, claims, previous: [], latestTurn });
  return buildTroubleCandidates({ memory, claims, qa, publicTurns, signals: [], agreedNames: {}, slots, latestTurn, ...extra });
}

test("ordinary questions, their direct answers, descriptions and backchannels add no candidate", () => {
  const human = { turn: 1, speaker: "human", text: "角はいくつありますか？" } as const;
  const ai = { turn: 2, speaker: "ai", text: "三つあります。浅いくぼみもありますか？" } as const;
  const answer = { turn: 3, speaker: "human", text: "ありません。" } as const;
  const explanation = { turn: 4, speaker: "human", text: "端の辺が少し長くて。" } as const;
  assert.deepEqual(evaluate([human], [claim(human, { act: "ask" })]).candidates, []);
  assert.deepEqual(evaluate([human, ai, answer, explanation], [
    claim(human, { act: "ask" }), claim(ai, { act: "ask", quote: "浅いくぼみもありますか？" }),
    claim(answer, { act: "deny", answersTurn: 2, answersChecked: "yes" }), claim(explanation),
  ], { signals: [signal(answer, "none"), signal(explanation, "none")] }).candidates, []);
  const ack = { turn: 3, speaker: "human", text: "なるほど。" } as const;
  assert.deepEqual(evaluate([human, ai, ack], [claim(ack, { act: "acknowledge" })]).candidates, []);
  const ordinaryCheck = { turn: 1, speaker: "human", text: "別の図形ですか" } as const;
  assert.deepEqual(evaluate([ordinaryCheck], [claim(ordinaryCheck, { act: "ask", aspect: "referent" })],
    { signals: [signal(ordinaryCheck, "none")] }).candidates, []);
});

test("understanding difficulty is a candidate and an unscoped quote stays unscoped", () => {
  const human = { turn: 1, speaker: "human", text: "うーん。" } as const;
  const result = evaluate([human], [], { agreedNames: { f1: "標識" }, signals: [signal(human, "difficulty")] });
  assert.equal(result.candidates[0]?.kind, "understanding_difficulty");
  assert.deepEqual(result.candidates[0]?.figures, []);
  assert.deepEqual(result.candidates[0]?.evidence, [{ turn: 1, speaker: "human", quote: "うーん。" }]);
  assert.equal(result.eliminationIdentified, null);
});

test("Jev difficulty yields a scoped candidate even when the complete clause was classified as assert", () => {
  const human = { turn: 1, speaker: "human", text: "細い辺と出っ張りのつながり方がまだ分かりません。" } as const;
  const assertion = claim(human, { act: "assert", targets: ["f2"] });
  const result = evaluate([human], [assertion], { signals: [signal(human, "difficulty")] });
  assert.deepEqual(result.candidates.map(c => [c.kind, c.figures, c.point]),
    [["understanding_difficulty", ["f2"], human.text]]);
  for (const absent of [signal(human, "none"), { ...signal(human, "difficulty"), status: "failed" }] as const) {
    assert.deepEqual(evaluate([human], [assertion], { signals: [absent] }).candidates, []);
  }
});

test("named figures are removed from uncertain candidates and a uniquely remaining figure is recorded", () => {
  const human = { turn: 1, speaker: "human", text: "その形のことだと思います。" } as const;
  const multiple = claim(human, { act: "agree", aspect: "referent", targets: slots });
  assert.deepEqual(evaluate([human], [multiple], { agreedNames: { f1: "標識" } }).candidates[0]?.figures, ["f2", "f3"]);
  const last = evaluate([human], [multiple], { agreedNames: { f1: "標識", f2: "定規" } });
  assert.deepEqual(last, { candidates: [], eliminationIdentified: "f3" });
  assert.equal(evaluate([human], [], { agreedNames: { f1: "標識", f2: "定規" } }).eliminationIdentified, null);
});

test("new disagreement, denial, retraction and naming conflicts are candidates", () => {
  for (const [text, act, expected] of [
    ["同じ図形ではありません。", "deny", "explicit_mismatch"],
    ["短い辺はありません。", "deny", "denial_or_retraction"],
    ["前の説明を撤回します。", "withdraw", "denial_or_retraction"],
    ["「くさび」と呼びましょう。", "name_propose", "naming_conflict"],
  ] as const) {
    const human = { turn: 1, speaker: "human", text } as const;
    const result = evaluate([human], [claim(human, { act, targets: ["f1"], name: act === "name_propose" ? "くさび" : null })],
      { agreedNames: { f1: "標識" }, signals: expected === "explicit_mismatch" ? [signal(human, "mismatch")] : [] });
    assert.deepEqual(result.candidates.map(c => [c.kind, c.figures, c.issueId]), [[expected, ["f1"], null]]);
  }
});

test("an explicitly linked uncertain answer is considered once", () => {
  const ai = { turn: 1, speaker: "ai", text: "端に切れ込みはありますか？" } as const;
  const human = { turn: 2, speaker: "human", text: "一部だけ見えます。" } as const;
  const check = claim(ai, { act: "ask", targets: ["f2"] });
  const uncertain = claim(human, { answersTurn: 1, answersChecked: "unknown" });
  assert.deepEqual(evaluate([ai, human], [check, uncertain]).candidates.map(c => [c.kind, c.figures]), [["insufficient_answer", ["f2"]]]);
  const nextAi = { turn: 3, speaker: "ai", text: "全体は横長に見えます。" } as const;
  const nextHuman = { turn: 4, speaker: "human", text: "そうなんですね。" } as const;
  assert.deepEqual(evaluate([ai, human, nextAi, nextHuman], [check, uncertain],
    { signals: [signal(human, "difficulty"), signal(nextHuman, "none")] }).candidates, []);
});

test("an answer to an active issue preserves the existing issue and its kind for Jev", () => {
  const ai = { turn: 2, speaker: "ai", text: "下の縁はまっすぐですか？" } as const;
  const human = { turn: 3, speaker: "human", text: "はい。" } as const;
  const issue = { id: "edge", kind: "explicit_mismatch", figures: ["f2"], point: "下の縁の形", sourceTurn: 1,
    evidence: [], state: "held", tried: [] } as const;
  const claims = [claim(ai, { act: "ask", issueId: issue.id, targets: ["f2"] }),
    claim(human, { act: "agree", answersTurn: 2, answersChecked: "yes" })];
  const result = evaluate([ai, human], claims, { memory: { ...memory, common: { ...memory.common, issues: [issue] } } });
  assert.deepEqual(result.candidates, [{
    id: "trouble:3:1", issueId: "edge", kind: "explicit_mismatch", figures: ["f2"], judgmentRelevant: true, point: issue.point,
    evidence: [{ turn: 2, speaker: "ai", quote: ai.text }, { turn: 3, speaker: "human", quote: human.text }],
  }]);
  assert.deepEqual(evaluate([ai, human], claims, { memory: { ...memory, common: { ...memory.common, issues: [{ ...issue, state: "resolved" }] } } }).candidates, []);
});

test("a new explicit mismatch still blocks elimination on the last figure", () => {
  const description = { turn: 1, speaker: "human", text: "残りの形には切れ込みがあります。" } as const;
  const mismatch = { turn: 2, speaker: "human", text: "同じ図形ではありません。" } as const;
  const result = evaluate([description, mismatch], [
    claim(description, { targets: ["f1", "f3"] }), claim(mismatch, { act: "assert", aspect: "referent", targets: ["f3"] }),
  ], { agreedNames: { f1: "標識", f2: "定規" }, signals: [signal(mismatch, "mismatch")] });
  assert.equal(result.eliminationIdentified, null);
  assert.equal(result.candidates[0]?.kind, "explicit_mismatch");
});

test("a short no can answer and reject an identity check without losing its scope", () => {
  const question = { turn: 1, speaker: "ai", text: "同じ図形ですか？" } as const;
  const answer = { turn: 2, speaker: "human", text: "いいえ。" } as const;
  const questionClaim = claim(question, { act: "ask", aspect: "referent", targets: ["f2"] });
  const result = evaluate([question, answer], [questionClaim, claim(answer, { act: "deny", answersTurn: 1, answersChecked: "yes" })],
    { agreedNames: { f1: "標識", f2: "定規" } });
  assert.deepEqual(result.candidates.map(c => [c.kind, c.figures]), [["explicit_mismatch", ["f2"]]]);
  assert.equal(result.eliminationIdentified, null);
});

test("elimination suppresses an extra identity check when the reply remains incomplete", () => {
  const question = { turn: 1, speaker: "ai", text: "指しているのは同じ図形ですか？" } as const;
  const answer = { turn: 2, speaker: "human", text: "細部だけでは確かめきれません。" } as const;
  const claims = [
    claim(question, { act: "ask", aspect: "referent", targets: ["f1", "f3"] }),
    claim(answer, { answersTurn: 1, answersChecked: "unknown" }),
  ];
  assert.deepEqual(evaluate([question, answer], claims, { agreedNames: { f1: "標識", f2: "定規" } }),
    { candidates: [], eliminationIdentified: "f3" });
});

test("v2 preserves issue evidence with a matching or unavailable antecedent quote or an explicit issue link", () => {
  const original = { turn: 1, speaker: "human", text: "細い切れ込みの位置が分かりません。" } as const;
  const question = "切れ込みは上側にありますか？";
  const description = "こちらでは横向きです。";
  const ai = { turn: 2, speaker: "ai", text: description + question } as const;
  const reply = { turn: 3, speaker: "human", text: "上側の細部はまだ見分けられません。" } as const;
  const issue: V26Memory["common"]["issues"][number] = {
    id: "notch", kind: "understanding_difficulty", point: original.text, figures: ["f2"], state: "open", sourceTurn: 1,
    evidence: [{ turn: 1, speaker: "human", quote: original.text }],
    tried: [{ turn: 2, what: "repair_now", answered: false }],
  };
  const previous = { ...memory, common: { ...memory.common, issues: [issue] } };
  const ask = claim(ai, { act: "ask", quote: question, issueId: issue.id, targets: ["f2"] });
  for (const antecedent of [
    {},
    { answersQuote: null },
    { answersQuote: "切れ込みは上側にありますか?" },
    { answersQuote: description, issueId: issue.id },
  ]) {
    const response = claim(reply, { ...antecedent, targets: ["f2"], answersTurn: 2, answersChecked: "no" });
    const result = evaluate([original, ai, reply], [ask, response], {
      memory: previous, strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
    });
    assert.deepEqual(result.candidates.map(candidate => [candidate.issueId, candidate.evidence.at(-1)?.quote]), [[issue.id, reply.text]]);
  }

  const partial = claim(reply, { targets: ["f2"], answersTurn: 2, answersChecked: "unknown", answersQuote: question });
  const result = evaluate([original, ai, reply], [ask, partial], {
    memory: previous, strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
  });
  assert.deepEqual(result.candidates.map(candidate => [candidate.issueId, candidate.evidence.map(quote => quote.quote)]),
    [[issue.id, [original.text, question, reply.text]]]);
});
