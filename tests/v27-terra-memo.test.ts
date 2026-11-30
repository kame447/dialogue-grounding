import assert from "node:assert/strict";
import test from "node:test";
import type { OwnConstrual, PartnerClaim, PublicTurn, TerraFigureView, V26Memory } from "../dialogue-model/runtime/v26/contract.ts";
import { buildTerraMemo } from "../dialogue-model/runtime/v26/terra-memo.ts";

const a = "own-a";
const b = "own-b";
const c = "own-c";
const human = (turn: number, text: string): PublicTurn => ({ turn, speaker: "human", text });
const ai = (turn: number, text: string): PublicTurn => ({ turn, speaker: "ai", text });
const construal = (id: string, status: OwnConstrual["status"], updatedTurn: number, publiclyStated: number | null = null): OwnConstrual => ({
  id, figureId: b, noun: id, description: `${id}の説明`, fits: ["端の形が合う"], misfits: ["柄はない"], status,
  source: "partner_reinterpretation", triggerTurn: updatedTurn - 1, publiclyStated, updatedTurn,
});
const claim = (turn: number, quote: string, candidateFigures: readonly string[]): PartnerClaim => ({
  id: `${turn}:${quote}`, turn, quote, candidateFigures, kind: "feature",
  linkState: candidateFigures.length === 1 ? "linked" : candidateFigures.length ? "ambiguous" : "unlinked",
});
const memory: V26Memory = {
  version: "v26_memory_v1", own: [], partner: [], qa: [], common: { currentFigure: a, names: [], issues: [] },
};
const figures: TerraFigureView[] = [a, b, c].map(figureId => ({
  figureId,
  shape: ["補助メモ上の分け方では、三角形と四角形が辺で接する"],
  construals: [],
  partnerClaims: [{ turn: 2, quote: "旧メモ内の相手の主張", kind: "feature" }],
  name: null,
  canPropose: false,
}));
const project = (overrides: Partial<Parameters<typeof buildTerraMemo>[0]> = {}) =>
  buildTerraMemo({ events: [], memory, figures, canPropose: [], aiTurn: 12, ...overrides });

test("Terra receives every prior public turn once in order with its speaker and original text", () => {
  const history = Array.from({ length: 28 }, (_, i) =>
    (i % 2 ? ai : human)(i + 1, `  発話 ${i + 1}。\n 次の行  `));
  const recovery = { ...ai(29, "もう一度お願いします。"), nonReferential: true, privateNote: "内部情報" };
  const burst = [human(30, "同じ文"), human(31, "同じ文")];
  const events = [ai(32, "生成中の応答"), ...burst, recovery, ...history].reverse();
  const context = project({ events, aiTurn: 32 });
  assert.deepEqual(context.publicTurns, [...history, ai(29, recovery.text), ...burst]);
  assert.deepEqual(Object.keys(context).sort(), ["memo", "publicTurns"]);
});

test("Terra's memo carries current and updated construals, the latest partner lens, and disclosure status", () => {
  const own = [construal("古い見方", "previous", 7), construal("古い別の見方", "partner_lens", 8),
    construal("最新の別の見方", "partner_lens", 10), construal("前の見方", "previous", 12, 9), construal("今の見方", "current", 12),
    construal("退けた見方", "rejected", 12), { ...construal("別図形の見方", "current", 9, 10), figureId: c }];
  const materials = [
    { ...figures[0], name: { name: "折り角", status: "agreed", turn: 4, mode: "practical" } },
    { ...figures[1], name: { name: "折り旗", status: "proposed_by_human", turn: 8, mode: null } },
    figures[2],
  ] satisfies TerraFigureView[];
  const qa: V26Memory["qa"] = [{ id: "question-1", askedBy: "ai", questionTurn: 5,
    questionQuote: "旧メモ内の未回答の問い", figures: [a], issueId: null, status: "open", answer: null }];
  const { memo } = project({ memory: { ...memory, own, qa }, figures: materials, canPropose: [a, c] });
  const [first, second, third] = memo.figures;
  assert.deepEqual(first, { figureId: a, shape: figures[0].shape, construals: [],
    name: { name: "折り角", status: "agreed" }, canPropose: false });
  assert.deepEqual(second.name, { name: "折り旗", status: "proposed_by_human" });
  assert.equal(second.canPropose, false);
  assert.equal(third.canPropose, true);
  assert.deepEqual(second.construals.map(({ id, status, updatedThisTurn, stated }) =>
    [id, status, updatedThisTurn, stated]), [
    ["最新の別の見方", "partner_lens", undefined, false],
    ["前の見方", "previous", true, true], ["今の見方", "current", true, false],
    ["退けた見方", "rejected", true, false],
  ]);
  assert.deepEqual(third.construals, [{ id: "別図形の見方", noun: "別図形の見方", description: "別図形の見方の説明",
    status: "current", fits: ["端の形が合う"], misfits: ["柄はない"], stated: true }]);
  assert.ok(!Object.hasOwn(memo, "topicFigureCandidate"));
  assert.doesNotMatch(JSON.stringify(memo), /相手の主張|未回答の問い|triggerTurn|updatedTurn|"source"/u);
});

test("the latest grounded figure takes precedence over the saved topic and earlier human turns", () => {
  const events = [human(9, "前に話した図形"), ai(10, "そうですね"), human(11, "端が尖ったもの。横に長い形です")];
  const partner = [claim(9, "前に話した図形", [a]), claim(11, "端が尖った", [b]), claim(11, "横に長い", [b])];
  assert.equal(project({ events, memory: { ...memory, partner } }).memo.topicFigureCandidate, b);
});

test("missing, forged, ambiguous or competing latest references leave the topic unspecified", () => {
  const latest = human(11, "端が尖ったものと細いもの");
  const prior = [claim(9, "前に話した図形", [a]), claim(10, "端が尖った", [a])];
  const cases: readonly PartnerClaim[][] = [
    [], [claim(11, "発話にない引用", [b])], [claim(11, "", [b])],
    [claim(11, "端が尖った", [b, c])], [claim(11, "端が尖った", [b]), claim(11, "細いもの", [c])],
    [claim(11, "端が尖った", ["unlisted"])],
  ];
  for (const claims of cases) {
    const { memo } = project({ events: [human(9, "前に話した図形"), human(10, "端が尖った"), latest],
      memory: { ...memory, partner: [...prior, ...claims] } });
    assert.ok(!Object.hasOwn(memo, "topicFigureCandidate"));
  }
});
