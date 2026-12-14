import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { comboExtractionBuild } from "../dialogue-model/runtime/diagnostics/v38-combo-extraction.ts";
import { buildC3Messages } from "../dialogue-model/runtime/diagnostics/v38-speaker-c3.ts";
import { MAC_CANDIDATE_EXTRACTION_SPEC as spec } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts";
import { buildExtractionMessages, EXTRACTION_REPAIR_SENTENCES as repairs } from "../dialogue-model/runtime/jev-strategy-trial/extraction-prompt.ts";

for (const [version, original, hash] of [
  ["c_v1", buildExtractionMessages, "4ce770e6eea1ac1d1e9bda36b51dfc0ac1f61abb9fef5831d9816767eb5da87a"],
  ["c3_29812452", buildC3Messages, "079cacdf41f2ad0c8757ae60dd8f06edb080101f3cb680b0791c88b6a9a943a9"],
] as const) {
  const build = comboExtractionBuild(version);
  for (const speaker of ["human", "ai"] as const) {
    const target = { speaker, turn: 2, text: "🐈　左  \t右\nかな" };
    const prefix = [{ speaker, turn: 1, text: "前の発話" }, target];
    const input = { target, prefix };
    for (const repair of [undefined, "json", "shape", "copy_mismatch", "tail_missing", "boundary"] as const) {
      test(`${version} ${speaker} ${repair ?? "initial"}`, () => {
        const initial = original(input, spec);
        const result = build(input, spec, repair);
        assert.ok(initial.ok && result.ok);
        const system = initial.messages[0].content;
        assert.equal(createHash("sha256").update(system).digest("hex"), hash);
        assert.deepEqual(result, original(input, spec, repair));
        assert.equal(result.messages[0].content, system + (repair ? "\n" + repairs[repair] : ""));
        assert.deepEqual(result.messages[1], initial.messages[1]);
        assert.equal(JSON.parse(result.messages[1].content).targetText, target.text);
        assert.deepEqual(result.context, [prefix[0]]);
      });
    }
    test(`${version} ${speaker} malformed UTF-16`, () => {
      const malformed = { ...target, text: "\ud800" };
      const failure = { ok: false, code: "invalid_unicode" };
      assert.deepEqual(build({ target: malformed, prefix }, spec), failure);
      assert.deepEqual(build({ target, prefix: [{ ...malformed, turn: 1 }] }, spec), failure);
    });
  }
}
test("Q1 remains unavailable", () => {
  assert.throws(() => comboExtractionBuild("split_r1"), /unregistered/);
  assert.equal(comboExtractionBuild("c_v1"), buildExtractionMessages);
});
