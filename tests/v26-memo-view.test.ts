import assert from "node:assert/strict";
import test from "node:test";
import type { OwnRotationMemory } from "../dialogue-model/runtime/stimuli/rotation-memory-shape.ts";
import type { LocalIssue, PublicTurn, V26Memory } from "../dialogue-model/runtime/v26/contract.ts";
import { applyPartnerClaims, applyUptake, createV26Memory } from "../dialogue-model/runtime/v26/memory.ts";
import { buildGenerationContext } from "../dialogue-model/runtime/v26/memo-view.ts";
import { REFERENCE_EVIDENCE_MAX_CHARS } from "../dialogue-model/runtime/local-grounding/reference-evidence.ts";

const figureId = "own-a";
const otherFigureId = "own-b";
const slots = [figureId, otherFigureId];
const human = (turn: number, text: string): PublicTurn => ({ turn, speaker: "human", text });
const ai = (turn: number, text: string): PublicTurn => ({ turn, speaker: "ai", text });
const history = (count: number): PublicTurn[] => Array.from({ length: count }, (_, i) =>
  (i % 2 === 0 ? human : ai)(i + 1, `発話 ${i + 1}`));
const blank = () => createV26Memory({ slots, observationMemo: null });

test("the public window holds the most recent twenty events and preserves the entire human burst", () => {
  const events = history(24);
  const input = { memory: blank(), agreedNames: {}, canPropose: [], observationMemo: null };
  assert.deepEqual(buildGenerationContext({ ...input, events, aiTurn: 25 }).window, events.slice(-20));

  const burst = Array.from({ length: 27 }, (_, i) => human(25 + i, `続き ${i + 1}`));
  assert.deepEqual(buildGenerationContext({ ...input, events: [...events, ...burst, ai(52, "生成後の発話")], aiTurn: 52 }).window, burst);
  assert.deepEqual(buildGenerationContext({ ...input, events: burst, aiTurn: 52 }).window, burst);
});

test("outside quotes omit forged, resolved, and in-window references and obey both limits", () => {
  const events = history(60);
  const qa: V26Memory["qa"] = [{ id: "qa-a", askedBy: "ai", questionTurn: 2, questionQuote: events[1].text,
    figures: slots, issueId: null, status: "open", answer: null }];
  const issues: LocalIssue[] = events.slice(4, 34).map(event => ({
    id: `issue-${event.turn}`, kind: "explicit_mismatch", figures: [figureId], point: "接し方", state: "held", tried: [],
    sourceTurn: event.turn, evidence: [{ turn: event.turn, speaker: event.speaker, quote: event.text }],
  }));
  issues.push({ ...issues[0], id: "forged", evidence: [{ turn: 5, speaker: "human", quote: "公開されていない部分" }] });
  issues.push({ ...issues[0], id: "settled", sourceTurn: 35, state: "resolved", evidence: [{ turn: 35, speaker: "human", quote: events[34].text }] });
  issues.push({ ...issues[0], id: "recent", sourceTurn: 41, evidence: [{ turn: 41, speaker: "human", quote: events[40].text }] });
  events[2] = human(3, "名前は三つ折りにしますか？");
  events[3] = ai(4, "三つ折りに決まりですね。");
  const memory: V26Memory = { ...blank(), qa, common: { currentFigure: figureId, issues, names: [{ figureId, name: "三つ折り",
    status: "agreed", proposalTurn: 3, agreementTurn: 4, mode: "full", residualMismatch: null }] } };
  const input = { events, memory, agreedNames: { [figureId]: "三つ折り" }, canPropose: [], observationMemo: null, aiTurn: 61 };
  const { outsideQuotes, memo, window } = buildGenerationContext(input);
  assert.equal(outsideQuotes.length, 16);
  assert.deepEqual(outsideQuotes.slice(0, 3).map(ref => ref.turn), [2, 3, 4]);
  assert.ok(outsideQuotes.every(ref => ref.turn < window[0].turn && ref.turn !== 35 && events[ref.turn - 1].text.includes(ref.quote)));
  assert.deepEqual(memo.awaitingAiQuestions, [{ turn: 2, quote: events[1].text }]);
  assert.equal(memo.figures[0].name?.turn, 4);

  const longEvents = events.map(event => ({ ...event, text: "角".repeat(600) + event.text }));
  const longIssues = issues.map(issue => ({ ...issue, evidence: issue.evidence.map(quote => ({ ...quote, quote: "角".repeat(600) + quote.quote })) }));
  const extended = buildGenerationContext({ ...input, events: longEvents, memory: { ...memory, common: { ...memory.common, issues: longIssues } } });
  assert.ok(extended.outsideQuotes.length > 3 && extended.outsideQuotes.length < 16);
  assert.ok(JSON.stringify(extended.outsideQuotes).length <= REFERENCE_EVIDENCE_MAX_CHARS);
});

test("the memo reads invariant geometry and exposes the current view, scoped quotes, and proposal status", () => {
  const rotation: OwnRotationMemory = {
    regions: [
      { id: "P1", shapeName: "三角形", areaPercent: 25, at: "上寄り", tip: "左", adjacent: ["P2"] },
      { id: "P2", shapeName: "五角形", areaPercent: 75, at: "下寄り", adjacent: ["P1"], concave: true },
    ],
    current: { whole: [{ noun: "現在の候補", posture: "折れ曲がっている", direction: "横向き", roles: { P1: "端" } }], parts: {} },
    turned: [90, 180, 270].map(rel => ({ rel: rel as 90 | 180 | 270, whole: [{ noun: `別向きの候補${rel}`,
      posture: "折れている", direction: "縦向き", roles: { P1: "上端" } }], parts: {} })), wholeAnywhere: true,
  };
  const observationMemo = { figures: [{ id: figureId, rotation }, { id: otherFigureId }] };
  const oldMemory = createV26Memory({ slots, observationMemo });
  assert.ok(!Object.hasOwn(oldMemory, "geometry"));
  const events = [ai(1, "どんな形ですか？"), human(2, "折れた旗に見えます。端は尖っていますか？")];
  const heard = applyPartnerClaims(oldMemory, [{ turn: 2, speaker: "human", quote: "折れた旗に見えます", act: "construe", aspect: "construal",
    targets: [figureId], name: null, answersTurn: 1 }]);
  const updated = applyUptake(heard, { status: "ok", updates: [{ figureId, noun: "折れた旗", description: "端が折れて見える",
    fits: ["端の形が合う"], misfits: ["長い柄はない"], relation: "also_fits", triggerTurn: 2 }], undecidable: [], latencyMs: 1 }, 3);
  const memory: V26Memory = { ...updated, qa: [{ id: "human-question", askedBy: "human", questionTurn: 2, questionQuote: "端は尖っていますか？",
    figures: [figureId], issueId: null, answer: null, status: "open" }] };
  const { memo } = buildGenerationContext({ events, memory, observationMemo, agreedNames: { [figureId]: "折り角" }, canPropose: slots, aiTurn: 3 });
  assert.equal(memo.figures.length, 2);
  const [first, other] = memo.figures;
  assert.deepEqual(first.construals.map(({ noun, updatedThisTurn }) => [noun, updatedThisTurn]), [["現在の候補", false], ["折れた旗", true]]);
  assert.ok(first.shape.some(line => line.includes("くぼみ")));
  assert.ok(first.shape.some(line => line.includes("辺で接する")));
  assert.ok(!/上寄り|下寄り|頂点|P[12]|別向き/u.test(first.shape.join("\n")));
  assert.ok(!JSON.stringify(memo).includes("別向きの候補"));
  assert.deepEqual(first.partnerClaims, [{ turn: 2, quote: "折れた旗に見えます", kind: "construal" }]);
  assert.equal(first.name?.name, "折り角");
  assert.equal(first.canPropose, false);
  assert.deepEqual(other.partnerClaims, []);
  assert.equal(other.canPropose, true);
  assert.deepEqual(memo.unansweredPartnerQuestions, [{ turn: 2, quote: "端は尖っていますか？" }]);
});
