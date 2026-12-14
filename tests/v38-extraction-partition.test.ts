import assert from "node:assert/strict";
import { test } from "node:test";
import { alignPartition, checkShape, decodeEnvelope, hasDuplicateJsonKey, verifyCandidateHumanUnits }
  from "../dialogue-model/runtime/jev-strategy-trial/extraction-partition.ts";
import type { ExtractionPorts } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts";

const human = (text: string) => ({ turn: 7, speaker: "human", text } as const);
const decode = (raw: string) => decodeEnvelope(raw, "prompt_json");
const rawFlags = { fenceSeen: false, fenceStripped: false };
const stripped = { fenceSeen: true, fenceStripped: true, rawJsonOk: false };

test("raw JSON accepts RFC whitespace only and exactly one value", () => {
  for (const raw of ["{}", " \t\r\n{}\r\n "]) {
    assert.deepEqual(decodeEnvelope(raw, "proxy_strict"), { ...rawFlags, ok: true, rawJsonOk: true, value: {} });
  }
  for (const raw of ["", "{}{}", "text\n```\n{}\n```", ...["\ufeff", "　", "\xa0"].flatMap(w => [w+"{}", "{}"+w])]) {
    assert.deepEqual(decode(raw), { ...rawFlags, ok: false, rawJsonOk: false, syntaxCode: "json" });
  }
});

test("one prompt fence may be stripped even if the enclosed JSON fails", () => {
  for (const tag of ["", "json"]) for (const nl of ["\n", "\r\n"]) {
    const wrap = (s: string) => [" \t```" + tag, s, "```\t"].join(nl);
    assert.deepEqual(decode(wrap("{}")), { ...stripped, ok: true, value: {} });
    assert.deepEqual(decode(wrap("{")), { ...stripped, ok: false, syntaxCode: "json" });
    assert.deepEqual(decode(wrap('{"a":1,"a":2}')), { ...stripped, ok: false, syntaxCode: "duplicate_key" });
    assert.deepEqual(decodeEnvelope(wrap("{}"), "proxy_strict"), invalidWrapper);
  }
});
const invalidWrapper = { ok: false, syntaxCode: "invalid_wrapper", fenceSeen: true, fenceStripped: false, rawJsonOk: false };

test("no nested, tagged, malformed or incomplete wrapper", () => {
  for (const raw of ["```JSON\n{}\n```", "```js\n{}\n```", "``` \n{}\n```", "```\n{}", "```\r{}\r```",
    "```\n{}\n ```", "```\n \t```json\n{}\n```\n```", "```\n```\n```"]) assert.deepEqual(decode(raw), invalidWrapper);
});

test("decoded keys are unique within each object, including nested objects", () => {
  for (const raw of ['{"a":1,"a":2}', '{"\\u0061" :1,"a":2}', '{"x":[{"a":{},"a":null}]}',
    '{"😀":0,"\\ud83d\\ude00":1}', '{"a\\"":1,"a\\u0022":2}', '{"\\\\":1,"\\u005c":2}']) {
    assert.deepEqual(decode(raw), { ...rawFlags, ok: false, rawJsonOk: true, syntaxCode: "duplicate_key" });
  }
  assert.equal(hasDuplicateJsonKey('[{"a":1},{"a":{"a":"} \\"a\\":"}}]'), false);
  assert.equal(hasDuplicateJsonKey("[".repeat(10000) + '{"a":1,"a":2}' + "]".repeat(10000)), true);
});

test("unknown keys disqualify the contract clue before counting units", () => {
  for (const value of [{}, [], null, "str", { overflow: true, units: [], extra: 0 }]) {
    assert.deepEqual(checkShape(value), { ok: false, hasContractKey: false, code: "shape" });
  }
  const six = Array(6).fill("a");
  const cases: [unknown, string][] = [
    [{ units: ["声"] }, "shape"], [{ overflow: false }, "shape"], [{ overflow: false, units: [] }, "empty_units"],
    [{ overflow: true, units: [] }, "unit_limit"], [{ overflow: true, units: ["a"] }, "overflow_conflict"],
    [{ overflow: true }, "overflow_conflict"], [{ overflow: true, units: six }, "overflow_conflict"],
    [{ overflow: false, units: six }, "unit_limit"], [{ units: six }, "unit_limit"],
  ];
  for (const units of [Array(1), [1], [""], [" "], ["\ufeff"], ["\u0085"], ["声", null]]) {
    cases.push([{ overflow: false, units }, "shape"]);
  }
  for (const [value, code] of cases) assert.deepEqual(checkShape(value), { ok: false, hasContractKey: true, code });
  for (let n = 1; n <= 5; n++) {
    const units = Array(n).fill("声");
    const result = checkShape({ overflow: false, units });
    assert(result.ok);
    assert.deepEqual(result.units, units);
    assert.notEqual(result.units, units);
  }
});

const align: ExtractionPorts["align"] = alignPartition;
test("quotes use original UTF-16 spans, counting only omitted internal whitespace", () => {
  const cases: [string, string[], number[][], number, number][] = [
    ["はいはい", ["はい","はい"], [[0,2],[2,4]], 0,0],
    ["はい はい", ["はい","はい"], [[0,2],[3,5]], 1,1],
    ["耳が違うよ。\n次はどれ？", ["耳が違うよ。","次はどれ？"], [[0,6],[7,12]], 1,1],
    ["A\r\nB", ["A","B"], [[0,1],[3,4]], 1,2],
    ["A\t　B C", ["A","B","C"], [[0,1],[3,4],[5,6]], 2,3],
    ["👩‍💻が次", ["👩‍💻","が","次"], [[0,5],[5,7],[7,8]], 0,0],
    ["耳は左足も見て耳は長い", ["耳は左","足も見て","耳は長い"], [[0,3],[3,7],[7,11]], 0,0],
  ];
  for (const [text, units, spans, gapCount, gapUnits] of cases) {
    const target = { ...human(text), speaker: "ai" as const };
    const quotes = spans.map(([start,end], i) => ({ ...target, start, end, text: units[i], id: "q_7_"+start+"_"+end }));
    assert.deepEqual(align(target, units), { ok: true, quotes, gapCount, gapUnits });
  }
});

test("failed alignment never returns partial quotes", () => {
  const cases: [string, string[], string][] = [
    ["はいはい", ["はい"], "tail_missing"], ["A", [], "tail_missing"], ["A ", ["A"], "tail_missing"],
    ["A\r\nB", ["A\r","\nB"], "bad_boundary"], ["A \u3099B", ["A","\u3099B"], "bad_boundary"],
    ["A\u3099B", ["A","\u3099B"], "bad_boundary"], ["👩‍💻", ["👩","‍💻"], "bad_boundary"],
    ["A", ["\ud800"], "bad_boundary"], ["\udfff", ["A"], "bad_boundary"],
    ["A\xa0B", ["A","B"], "copy_mismatch"], ["A\ufeffB", ["A","B"], "copy_mismatch"],
    [" A ", ["A"], "copy_mismatch"], ["A  B", ["A ","B"], "copy_mismatch"],
    ["A  B", ["A"," B"], "copy_mismatch"], ["A B", ["A"," ","B"], "copy_mismatch"],
    ["A B", ["A","C"], "copy_mismatch"],
  ];
  for (const [text, units, code] of cases) assert.deepEqual(align(human(text), units), { ok: false, code });
  assert.deepEqual(alignPartition(human("A"), ["A"], { segmenterFactory: () => null }),
    { ok: false, code: "boundary_unavailable" });
});

function saved(text: string, start = 0, end = text.length, kind = "whole_utterance_guard") {
  return { ...human(text.slice(start,end)), start, end, id: "q_7_"+start+"_"+end, kind, source: "terra" };
}

test("only a fallback guard may retain invalid UTF-16", () => {
  for (const text of ["声", "声".repeat(2000), "\ud800", "\udfff"]) {
    assert.equal(verifyCandidateHumanUnits(human(text), [saved(text)]).ok, text.startsWith("声"));
    assert(verifyCandidateHumanUnits(human(text), [{ ...saved(text), source: "fallback_whole" }]).ok);
  }
  for (const text of ["", " ", "声".repeat(2001)]) assert(!verifyCandidateHumanUnits(human(text), [saved(text)]).ok);
  const guard = saved("声");
  for (const target of [{ ...human("声"), speaker: "ai" as const }, { ...human("声"), turn: 0 }]) {
    assert(!verifyCandidateHumanUnits(target, [guard]).ok);
  }
  const { source, ...missing } = guard;
  for (const unit of [missing, { ...guard, extra: true }, ...[{ source: "fallback_sentence_split" },
    { speaker: "ai" }, { turn: 8 }, { text: "別" }, { kind: "semantic_unit" }].map(change => ({ ...guard, ...change }))]) {
    assert(!verifyCandidateHumanUnits(human("声"), [unit]).ok);
  }
});

test("saved children must realign to identical positions before the final guard", () => {
  for (let n = 2; n <= 5; n++) {
    const text = Array(n).fill("耳").join(" ");
    const children = Array.from({ length: n }, (_, i) => saved(text, i*2, i*2+1, "semantic_unit"));
    const guard = saved(text);
    const verify = (units: unknown) => verifyCandidateHumanUnits(human(text), units);
    const valid = [...children, guard];
    assert.deepEqual(verify(valid), { ok: true, units: valid });
    const sparse = valid.slice();
    delete sparse[0];
    for (const units of [null, [], sparse, [children[0], guard], Array(7).fill(guard),
      [...children.reverse(), guard], [guard, ...valid.slice(0,-1)], [valid[0], valid[0], guard],
      [...valid.slice(0,-1), { ...guard, source: "fallback_whole" }],
      [{ ...valid[0], id: "q_7_1_2" }, ...valid.slice(1)],
      [{ ...valid[0], source: "fallback_whole" }, ...valid.slice(1)],
      [...valid.slice(0,-1), saved(text, 0, 2)]]) assert(!verify(units).ok);
  }
  const text = "A  B";
  assert(!verifyCandidateHumanUnits(human(text), [saved(text,0,2,"semantic_unit"),
    saved(text,3,4,"semantic_unit"), saved(text)]).ok);
});
