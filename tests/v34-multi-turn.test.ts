import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { DEFAULT_BUNDLE_DIR, DEFAULT_POSITIONS } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/board.ts";
import { runOffline } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/multi-turn.ts";

// The prepared boards live in the researcher's private runs directory, so this runs only where they exist.
const available = existsSync(DEFAULT_POSITIONS) && existsSync(DEFAULT_BUNDLE_DIR);

test("複数ターン通し対話（オフライン）：状態の引き継ぎ、相手応答器、命名の合意・撤回、20論点の分割統合、送信上限", { skip: !available }, async () => {
  const reports = await runOffline();
  assert.deepEqual(reports.map(({ id }) => id), ["M1", "M1n", "M2", "M2n", "M3a", "M3b", "M4a", "M4b", "M4c", "P20"]);
  for (const report of reports) {
    const failed = report.checks.filter(check => !check.ok).map(check => `${report.id}: ${check.name} ${check.detail ?? ""}`);
    assert.deepEqual(failed, []);
  }
  const byId = Object.fromEntries(reports.map(report => [report.id, report]));
  const turns = (id: string, strategy: string) => byId[id].records.find(record => record.strategy === strategy)!.turns;
  // The partner replies from what the AI published, and each turn builds on the previous turn's published text.
  assert.equal(turns("M1", "bypass-enabled")[0].root, "advance");
  assert.equal(turns("M1", "repair-first")[0].root, "stay");
  assert.ok(turns("M1", "bypass-enabled").at(-1)!.agreed.includes("s-0004"));
  assert.equal(turns("M4c", "bypass-enabled")[1].retracted, 1);
  // The crowded probe is sorted in full, every call fits, and the old held issue is waiting and then worked on.
  const [first, second] = turns("P20", "bypass-enabled");
  assert.ok(first.jev.some(call => call.kind === "triage"));
  assert.ok(first.waiting.includes("o0") && !second.waiting.includes("o0"));
  assert.equal(byId.P20.records.length, 1);
});
