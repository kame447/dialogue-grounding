import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import type { TrialAttempt } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import { DEFAULT_BUNDLE_DIR, DEFAULT_POSITIONS } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/board.ts";
import { blindTerraReport } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/multi-turn-engine.ts";
import type { DialogueRecord, TurnRecord } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/multi-turn-engine.ts";
import { MULTI_TURN_SCENES } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/multi-turn-scenes.ts";
import { runOffline } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/multi-turn.ts";

// The prepared boards live in the researcher's private runs directory, so this runs only where they exist.
const available = existsSync(DEFAULT_POSITIONS) && existsSync(DEFAULT_BUNDLE_DIR);

const p20 = MULTI_TURN_SCENES.find(scene => scene.id === "P20")!;
const emptyTurn: TurnRecord = {
  aiTurn: 1, status: "published", branch: null, root: "stay", destination: null, actions: [], waiting: [], waitingIssueCount: 0,
  revisitOpportunity: false, advanceOffered: false, practicalOffered: false,
  namingAuthority: "jev_permit", planInputMode: "compact_with_evidence", planPageCount: 0,
  jevPermittedNames: [], jevCommandedNames: [], practicalNameFigures: [], terraProposalStatus: null, terraProposedName: null,
  practicalOrigins: [], issueStatuses: {}, planIssues: [], text: null, proposal: null, agreed: [], agreementModes: {},
  holdUsed: false, retracted: 0, jev: [], humanReply: null, generationBytes: "",
};

function observeP20Second(record: DialogueRecord) {
  const observation = p20.observe(record).find(({ name }) => name.startsWith("2 手番目："));
  assert.ok(observation);
  return observation;
}

function observeP20Fixture(overrides: Partial<TurnRecord>) {
  return observeP20Second({
    scene: p20.id, strategy: "bypass-enabled", namingAuthority: "jev_permit", failure: null, publicTurns: [],
    turns: [emptyTurn, { ...emptyTurn, aiTurn: 2, ...overrides }],
  });
}

test("P20 は通常行で o0 を修復した手番を通過と判定する", () => {
  const observed = observeP20Fixture({ planIssues: [{ id: "o0", action: "repair_now" }] });
  assert.equal(observed.ok, true);
  assert.equal(observed.detail, "repair_now");
});

test("P20 は人が求めた行き先 o0 を通常行と同様に扱い、試行を記録する", { skip: !available }, async () => {
  let attempt: TrialAttempt | undefined;
  const [report] = await runOffline([{
    ...p20,
    offline: {
      ...p20.offline,
      choose(turn, stage, request) {
        const defaults = p20.offline.choose(turn, stage, request);
        if (turn !== 2) return defaults;
        if (stage === "prestage" && request.questions.request_direction) {
          const direction = Object.entries(request.questions.request_direction.criteria).find(([label, criterion]) =>
            label.startsWith("advance_") && criterion.includes("論点 o0へ移るか"));
          assert.ok(direction);
          return { ...defaults, request_direction: direction[0] };
        }
        if (stage === "plan") return { turn_plan: "human" };
        if (stage === "plan_details") return { at_human_0: "on_arrival_work" };
        return defaults;
      },
    },
    respond(context) {
      if (context.aiTurns === 2) attempt = context.memory.issues.find(issue => issue.id === "o0")?.attempts.at(-1);
      return p20.respond(context);
    },
  }]);
  const [record] = report.records;
  const second = record.turns[1];
  assert.equal(record.failure, null);
  assert.equal(second.root, "human");
  assert.equal(second.destination, "o0");
  assert.ok(!second.planIssues.some(row => row.id === "o0"));
  assert.equal(attempt?.kind, "in_progress");
  assert.equal(attempt.turn, record.publicTurns.at(-1)?.turn);
  const observed = observeP20Second(record);
  assert.equal(observed.ok, true);
  assert.equal(observed.detail, "human→o0");
});

test("P20 は待機中、未処理、未公開の手番を通過と判定しない", () => {
  for (const [reason, overrides] of [
    ["待機中", { waiting: ["o0"], root: "human", destination: "o0" }],
    ["未処理", { planIssues: [{ id: "o1", action: "repair_now" }] }],
    ["対象外の通常行", { planIssues: [{ id: "o0", action: "unrelated_this_turn" }] }],
    ["未公開", { status: "failed", root: "human", destination: "o0" }],
  ] satisfies [string, Partial<TurnRecord>][]) {
    assert.equal(observeP20Fixture(overrides).ok, false, reason);
  }
});

test("M1 の応答器は実測の丁寧語と連用形から見立てを拾う", () => {
  for (const [id, expected] of [
    ["M1", "私のほうも、座ったラクダみたいに見えます。同じ形です。"],
    ["M1_unshared", "私のほうは座ったラクダに見える図形が二つあって、どちらか分かりません。"],
  ]) {
    const scene = MULTI_TURN_SCENES.find(candidate => candidate.id === id)!;
    for (const ai of [
      "縦長の形はあとで確認しましょう。次は、座ったラクダに見えます。",
      "縦長の形はあとで確認しましょう。次は、座ったラクダのようで、こぶが二つあります。",
      "縦長の形はあとで確認しましょう。次は、座ったラクダのように見え、こぶが二つあります。",
    ]) {
      assert.equal(scene.respond({ ai, proposal: null, memory: scene.prior, aiTurns: 1, agreed: [], retracted: 0, history: scene.seed }), expected);
    }
  }
});

test("複数ターン通し対話（オフライン）：状態の引き継ぎ、相手応答器、命名の合意・撤回、20論点の分割統合、送信上限", { skip: !available }, async () => {
  const reports = await runOffline();
  assert.deepEqual(reports.map(({ id }) => id), ["M1", "M1_unshared", "M1n", "M2", "M2_aspect_p4", "M2n", "M3a_human", "M3a_ai", "M3b", "M4a", "M4b", "M4c", "P20"]);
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
  const permission = turns("M1", "bypass-enabled").find(turn => turn.terraProposedName);
  assert.deepEqual(permission?.jevPermittedNames, ["s-0004"]);
  assert.deepEqual(permission.jevCommandedNames, []);
  assert.deepEqual(permission.practicalNameFigures, []);
  const practical = turns("M3a_ai", "repair-first")[0];
  assert.deepEqual(practical.jevPermittedNames, ["s-0002"]);
  assert.deepEqual(practical.jevCommandedNames, ["s-0002"]);
  assert.deepEqual(practical.practicalNameFigures, ["s-0002"]);
  assert.equal(turns("M4c", "bypass-enabled")[1].retracted, 1);
  // The crowded probe is sorted in full, every call fits, and the old held issue is waiting and then worked on.
  const [first, second] = turns("P20", "bypass-enabled");
  assert.ok(first.jev.some(call => call.kind === "triage"));
  assert.ok(first.waiting.includes("o0") && !second.waiting.includes("o0"));
  assert.equal(byId.P20.records.length, 1);

  const blind = blindTerraReport(byId.M1.records);
  assert.doesNotMatch(blind.markdown, /bypass-enabled|repair-first|jev_permit|M1|##提案/);
  assert.ok(blind.markdown.includes(turns("M1", "bypass-enabled")[0].text!));
  assert.deepEqual(blind.key.map(({ scene, strategy, namingAuthority }) => [scene, strategy, namingAuthority]).sort(), [
    ["M1", "bypass-enabled", "jev_permit"], ["M1", "repair-first", "jev_permit"],
  ]);
  assert.ok(blind.key.every(({ label }) => blind.markdown.includes(`### 対話 ${label}`)));
});
