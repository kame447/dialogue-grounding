import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { captureScenes } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/capture.ts";
import { DEFAULT_BUNDLE_DIR, DEFAULT_POSITIONS } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/board.ts";

// The prepared board lives in the researcher's private runs directory, so this runs only where it exists.
const available = existsSync(DEFAULT_POSITIONS) && existsSync(DEFAULT_BUNDLE_DIR);

test("初回4場面の capture：①ズレ判定、②③の到達、条件同値性、送信上限、③の除外、プライバシー境界", { skip: !available }, async () => {
  const reports = await captureScenes();
  assert.deepEqual(reports.map(({ id }) => id), ["A", "B", "C1", "C2"]);
  for (const report of reports) {
    const failed = report.checks.filter(check => !check.ok).map(check => `${report.id}: ${check.name} ${check.detail ?? ""}`);
    assert.deepEqual(failed, []);
    assert.ok(report.checks.length > 20, report.id);
  }
  const byId = Object.fromEntries(reports.map(report => [report.id, report]));
  // A reaches all three Jev stages and holds; B is answered without the plan stages; C1 and C2 repair.
  assert.deepEqual(byId.A.conditions[0].actions, ["hold"]);
  assert.deepEqual(byId.A.conditions[1].actions, ["repair_now"]);
  assert.deepEqual(byId.B.conditions[0].stages, ["prestage"]);
  assert.equal(byId.B.conditions[0].generationBytes, byId.B.conditions[1].generationBytes);
  assert.deepEqual(byId.C1.conditions.map(row => row.actions), [["repair_now"], ["repair_now"]]);
  assert.deepEqual(byId.C2.conditions.map(row => row.actions), [["repair_now"], ["repair_now"]]);
});
