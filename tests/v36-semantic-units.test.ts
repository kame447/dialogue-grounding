import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSemanticPrompt, deduplicateSemanticFindings, extractSemanticUnits, fallbackSemanticUnits, parseSemanticUnits,
} from "../dialogue-model/runtime/jev-strategy-trial/semantic-units.ts";
import { windowTerraHistory } from "../dialogue-model/runtime/jev-strategy-trial/terra-history-window.ts";
import type { PublicTurn } from "../dialogue-model/runtime/v26/contract.ts";

const human = (text: string, turn = 5) => ({ turn, speaker: "human" as const, text });
const quote = (turn: PublicTurn, start: number, end: number) => ({
  id: `q_${turn.turn}_${start}_${end}` as const, turn: turn.turn, speaker: turn.speaker, start, end, text: turn.text.slice(start, end),
});

test("validates exact UTF-16 text spans, including out-of-order spans and duplicates", () => {
  const turn = human("鳥🐦、角です。別の話です。");
  const first = quote(turn, 0, 8);
  const second = quote(turn, 8, turn.text.length);
  assert.deepEqual(parseSemanticUnits(turn, { units: [second, first] }).map(unit => unit.id), [first.id, second.id]);
  for (const units of [
    [{ ...first, text: "鳥の角" }], [{ ...first, end: turn.text.length + 1 }], [first, first],
    [quote(turn, 2, 4)], [first, quote(turn, 6, 9)], [],
  ]) assert.throws(() => parseSemanticUnits(turn, { units }));
});

test("a timeout and invalid retry fall back to sentence units, with commas kept and the tail merged", async () => {
  const turn = human("一、二。三！四?五。");
  let calls = 0;
  let firstSignal: AbortSignal | undefined;
  const extracted = await extractSemanticUnits(turn, [], async (_messages, signal) => {
    if (++calls === 1) {
      firstSignal = signal;
      return new Promise(() => {});
    }
    return { units: [{ start: 0, end: 1, text: "改" }] };
  }, { retries: 1, timeoutMs: 5, maxUnits: 2 });
  assert.equal(firstSignal?.aborted, true);
  assert.equal(extracted.attempts, 2);
  assert.equal(extracted.source, "fallback_sentence_split");
  assert.deepEqual(extracted.units.map(unit => unit.text), ["一、二。", "三！四?五。"]);
  assert.equal(extracted.guard?.text, turn.text);
});

test("unpunctuated fallback pages preserve text and surrogate pairs", () => {
  const turn = human("玉🐦、🐦帆");
  const pages = fallbackSemanticUnits(turn, { maxUnitChars: 2 });
  assert.deepEqual(pages.map(page => page.text), ["玉", "🐦", "、", "🐦", "帆"]);
  assert.equal(pages.map(page => page.text).join(""), turn.text);
  assert.ok(pages.every(page => page.text.length <= 2));
});

test("whole-utterance guard preserves a missed request and prefers the individual unit for the same evidence", async () => {
  const turn = human("耳が違います。それは後でいいですか？");
  const individual = quote(turn, 0, 7);
  const request = quote(turn, 7, turn.text.length);
  const { units, guard } = await extractSemanticUnits(turn, [], async () => ({ units: [individual] }));
  assert.equal(guard?.kind, "whole_utterance_guard");
  const objection = { kind: "new_objection", point: "耳" } as const;
  const explicit = { unit: units[0], evidence: individual, judgment: objection };
  const missed = { unit: guard!, evidence: request, judgment: { kind: "direct_request", point: "延期" } } as const;
  assert.deepEqual(deduplicateSemanticFindings([{ ...explicit, unit: guard! }, missed, explicit]), [explicit, missed]);
  assert.throws(() => deduplicateSemanticFindings([{ ...explicit, evidence: { ...individual, text: "原文外" } }]));
});

test("Terra folds with speaker and verbatim content, retaining only bounded messages and logging omissions", () => {
  const turns = [human("最初の原文", 1), human("間にある長い発話".repeat(30), 2),
    { turn: 3, speaker: "ai" as const, text: "以前の返答" }, human("最近の発話", 4)];
  const required = quote(turns[0], 0, 2);
  const bounded = windowTerraHistory(turns, { maxMessages: 3, maxChars: 95, recentTurns: 1 }, [required]);
  assert.deepEqual(bounded.presented, [{ start: 3, end: 4 }]);
  assert.deepEqual(bounded.omitted, [{ start: 1, end: 2 }]);
  assert.deepEqual(bounded.restoredQuotes, [required]);
  assert.ok(bounded.messages.some(message => message.role === "system" && message.content.includes("【3・自分】\n以前の返答")));
  assert.ok(bounded.messages.some(message => message.role === "system" && message.content.includes("最初")));
  assert.ok(bounded.chars <= 95);
  assert.throws(() => windowTerraHistory(turns, { maxMessages: 3, maxChars: 95 }, [{ ...required, text: "改変" }]));
  const prompt = buildSemanticPrompt(human("最新", 5), turns, { maxPromptChars: 235, requiredQuotes: [required], recentTurns: 1 });
  assert.ok(prompt);
  assert.equal(prompt.messages.at(-1)?.content, "最新");
  assert.ok(prompt.messages.reduce((sum, message) => sum + message.content.length, 0) <= 235);
  assert.ok(!prompt.messages.some(message => message.content.includes("長い発話")));
});
