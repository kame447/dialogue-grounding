import assert from "node:assert/strict";
import test from "node:test";
import { aggregate, aggregateReport, dialogueMetrics, outcomeMetrics } from "../dialogue-model/runtime/diagnostics/grounding-metrics.mjs";
import { aggregateRepairRuns, repairRunSummary } from "../dialogue-model/runtime/diagnostics/repair-runs.ts";
import { V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE, V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
  V26_PARTICIPANT_PROFILE, V26_RUNTIME_VERSION, V26_STATE_VERSION } from "../dialogue-model/runtime/v26/contract.ts";
import { summarizeLatency } from "../workers/tangram-experiment/src/admin/latency.ts";
import { escapeHtml } from "../workers/tangram-experiment/src/admin/render.ts";
import { buildTurnSheet, renderTurnSheet } from "../workers/tangram-experiment/src/admin/turn-sheet.ts";

const figure = "own-x";
const events = [
  { id: "event-1", seq: 1, speaker: "human", text: "細い端が分かりません。次は別の形に移りましょう。", at: "2026-01-01T00:00:01Z" },
  { id: "event-2", seq: 2, speaker: "ai", text: "別の形を見てみましょう。", at: "2026-01-01T00:00:03Z" },
];
const identity = { turnIndex: 1, lastEventId: "event-1", attemptNumber: 3, status: "committed" };
const evidence = [{ turn: 1, speaker: "human", quote: "細い端が分かりません" }];
const destination = { kind: "other_figure", figureId: "own-y", issueId: null, issuePoint: null };
const plan = { troubles: [{ source: "issue-1", handling: "practical", ifRefused: "repair_now" },
  { source: "issue-2", handling: "carry", ifRefused: "consult" }], destination, revisitIssueId: null, humanLead: "move_on",
  naming: [{ figureId: figure, move: "agree", name: "折り端", mode: "practical", evidenceTurn: 1 },
    { figureId: "own-y", move: "may_propose", name: null, mode: null, evidenceTurn: null }], close: false };
const intervention = { strategy: "repair-first", humanLedKept: ["issue-2"], replaced: [], destinationDropped: false };
const executed = [{ source: "issue-1", handling: "practical", figures: [figure], point: "細い端", evidence, destination: null, name: "折り端", humanLed: false },
  { source: "issue-2", handling: "carry", figures: [figure], point: "別の形へ移行", evidence, destination, name: null, humanLed: true }];
const trace = {
  ...identity, version: V26_RUNTIME_VERSION, aiTurn: 2, publicSpeech: events[1].text,
  local: { localStatus: "ok", research: [{ classifier: { status: "ok", verdicts: [{ segmentId: "test-segment", act: "assert" }] },
    extractor: { segments: [{ segmentId: "test-segment", quote: "細い端", aspect: "contour" }] } }] },
  uptake: { status: "ok", updates: [{ figureId: figure, noun: "旗", description: "<内側>を見直す", relation: "also_fits", triggerTurn: 1 }], undecidable: [] },
  prestage: { referent: { status: "ok", scores: { [figure]: 0.8 } }, signals: [{ turn: 1, status: "ok", signal: "difficulty" }] },
  reobservationNeed: { status: "ok", needed: true, figureId: figure, point: "端のつながり" },
  reobservation: { status: "ok" }, reobserved: { figures: [{ figureId: figure, supports: ["細い部分がつながる"], contradicts: [], unknown: [] }] },
  troubles: [{ id: "issue-1", kind: "understanding_difficulty", figures: [figure], point: "細い端", evidence },
    { id: "issue-2", kind: "unidentified_referent", figures: [figure], point: "別の形へ移行", evidence }],
  plan, planEvidence: { status: "ok", resolutions: [] }, intervention, executed,
  generation: { proposedName: { figure: "own-y", name: "折り旗" }, proposalRecorded: true },
  generationGuard: { regenerated: true, violations: ["invalid_json"] },
  timings: { local: 19, uptake: 6, prestage: 4, reobservation: 8, plan: 11, generation: 32, total: 67 },
};
const judgment = { ...identity, jevTurn: { version: V26_RUNTIME_VERSION, attemptNumber: 3, plan, intervention, executed }, aiPublic: { aiSeq: 2 } };
const displayRecord = {
  events, turnTimings: [{ requestSeq: 3, lastEventId: "event-1", outcome: "returned", pendingEventIds: ["event-1"] }],
  queueState: { privateState: { schemaVersion: V26_STATE_VERSION, judgments: [judgment] } }, jevTraces: [trace],
};
const render = (record: Record<string, unknown>) => renderTurnSheet(record, summarizeLatency(record), { escape: escapeHtml, time: escapeHtml });

test("the v26 turn sheet puts recognition on the input and planning, intervention, naming and timing on the linked reply", () => {
  const html = render(displayRecord);
  const input = html.split('<tr id="utterance-1">')[1].split("</tr>")[0];
  const reply = html.split('<tr id="utterance-2">')[1].split("</tr>")[0];
  assert.match(input, /人間の参照先（上位3・未校正）：<\/span>own-x: 0.8/u);
  assert.match(input, /見立ての更新：<\/span>own-x \/ also_fits \/ 旗 \/ &lt;内側&gt;を見直す/u);
  assert.doesNotMatch(input, /<内側>/u);
  assert.match(input, /人間発話の信号：<\/span>1 \/ difficulty/u);
  assert.match(input, /再観察の要否：<\/span>ok \/ 必要 \/ own-x \/ 端のつながり/u);
  assert.match(input, /再観察の結果：<\/span>own-x \/ 細い部分がつながる/u);
  assert.match(input, /機能：<\/span>細い端 \/ assert \/ contour/u);
  assert.match(reply, /トラブル源の候補：<\/span>issue-1 \/ understanding_difficulty \/ 細い端/u);
  assert.match(reply, /計画した扱い：<\/span>issue-1 \/ practical \/ repair_now/u);
  assert.match(reply, /方略介入・人の主導で維持：<\/span>issue-2/u);
  assert.match(reply, /実行した扱い：<\/span>issue-2 \/ carry \/ own-x \/ 人間が主導 \/ other_figure \/ own-y/u);
  assert.match(reply, /命名の判断：<\/span>own-x \/ agree \/ 折り端 \/ practical \/ 1/u);
  assert.match(reply, /生成の名前の提案：<\/span>own-y \/ 折り旗 \/ 記録済み/u);
  assert.match(reply, /再観察の時間：<\/span>8 ms/u);
  assert.match(reply, /合計の時間：<\/span>67 ms/u);
  assert.match(reply, /invalid_json/u);
  assert.match(reply, /href="#utterance-1"/u);
});

test("a distinct v26 turn shows a strategy replacement and the initiator of an ending consultation", () => {
  const closingPlan = { ...plan, humanLead: "close", destination: null, naming: [],
    troubles: [{ source: "issue-1", handling: "hold", ifRefused: "repair_now" }] };
  const closingTrace = { ...trace, plan: closingPlan, troubles: [trace.troubles[0]],
    intervention: { ...intervention, humanLedKept: [], replaced: [{ source: "issue-1", from: "hold", to: "repair_now" }] },
    executed: [{ ...executed[0], name: null, handling: "repair_now" }], generation: { proposedName: null, proposalRecorded: false } };
  const html = render({ ...displayRecord, queueState: undefined, jevTraces: [closingTrace] });
  assert.match(html, /方略介入・置き換え：<\/span>issue-1 \/ hold \/ repair_now/u);
  assert.match(html, /終了の相談：<\/span>人間/u);
});

test("v26 state supplies committed judgments without traces and a trace with a conflicting AI turn stays unlinked", () => {
  const fromState = { ...displayRecord, jevTraces: [] };
  assert.match(render(fromState), /計画した扱い：<\/span>issue-1 \/ practical/u);
  const conflict = { ...displayRecord, jevTraces: [{ ...trace, aiTurn: 4 }] };
  const { rows } = buildTurnSheet(conflict, summarizeLatency(conflict));
  assert.equal(rows[1].responseTo, null);
  assert.ok(rows[0].entries.some(entry => entry.label === "AI応答試行（未公開・対応未確定）"));
  assert.match(render(conflict), /AI応答試行：<\/span>committed/u);
});

const legacy = {
  strategy: "repair-first", options: { referenceMemory: true }, seed: 7, status: "completed",
  publicHistory: [{ role: "user", content: "端は尖っていますか？" }, { role: "assistant", content: "はい。" }],
  judgments: [{ turnIndex: 1, status: "committed", judgment: { action: "confirm", targetSlot: figure } }],
  jevTraces: [{ turnIndex: 1, executed: { action: "confirm" }, repairHistory: [{ turn: 1, issueId: "r1", progress: "unchanged" }] }],
  scoring: { result: { matchedCount: 1, total: 1, success: true } },
};
const v26 = [
  { ...legacy, seed: 8, options: { ...legacy.options, participantDialogueProfile: V26_PARTICIPANT_PROFILE }, jevTraces: [] },
  { ...legacy, seed: 9, queueState: displayRecord.queueState },
  { ...legacy, seed: 10, jevTraces: [{ ...legacy.jevTraces[0], version: V26_RUNTIME_VERSION }] },
  { ...legacy, seed: 11, judgments: [{ ...legacy.judgments[0], jevTurn: judgment.jevTurn }] },
];

test("legacy grounding metrics explicitly report excluded v26 runs and keep legacy heads and outcomes", () => {
  for (const record of v26) {
    assert.throws(() => dialogueMetrics(record), { message: "v26_excluded_from_legacy_action_metrics" });
    assert.deepEqual(outcomeMetrics(record), { matchedCount: 1, total: 1, success: true });
  }
  const report = aggregateReport([legacy, ...v26]);
  assert.equal(report.records, 1);
  assert.equal(report.excludedV26, 4);
  assert.deepEqual(report.conditions, aggregate([legacy]));
  assert.deepEqual(aggregate([legacy, ...v26]), aggregate([legacy]));
  assert.deepEqual(aggregateReport(v26), { records: 0, excludedV26: 4, conditions: {} });
});

test("legacy repair runs count v26 exclusions separately from other input skipped", () => {
  for (const record of v26) assert.equal(repairRunSummary(record), null);
  const result = aggregateRepairRuns([legacy, ...v26, {}]);
  assert.equal(result.records, 1);
  assert.equal(result.skipped, 5);
  assert.equal(result.excludedV26, 4);
  assert.deepEqual(result.groups, aggregateRepairRuns([legacy]).groups);
  assert.equal(Object.values(result.groups)[0].clarificationSteps, 1);
});

test("each v26 issue-scoped marker excludes a run from the legacy action and repair counts", () => {
  const v2Records = [
    { ...legacy, options: { participantDialogueProfile: V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE } },
    { ...legacy, options: { runtimeVersion: V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION } },
    { ...legacy, options: { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY } },
    { ...legacy, queueState: { privateState: { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY } } },
    { ...legacy, jevTraces: [{ version: V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION }] },
    { ...legacy, judgments: [{ jevTurn: { version: V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION } }] },
  ];
  for (const record of v2Records) {
    assert.throws(() => dialogueMetrics(record), { message: "v26_excluded_from_legacy_action_metrics" });
    assert.equal(repairRunSummary(record), null);
  }
  assert.deepEqual(aggregateReport([legacy, ...v2Records]), {
    records: 1, excludedV26: v2Records.length, conditions: aggregate([legacy]),
  });
  const repairRuns = aggregateRepairRuns([legacy, ...v2Records]);
  assert.equal(repairRuns.excludedV26, v2Records.length);
  assert.deepEqual(repairRuns.groups, aggregateRepairRuns([legacy]).groups);
});
