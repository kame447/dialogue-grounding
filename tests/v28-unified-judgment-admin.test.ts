import assert from "node:assert/strict";
import test from "node:test";
import { aggregateReport } from "../dialogue-model/runtime/diagnostics/grounding-metrics.mjs";
import { aggregateRepairRuns } from "../dialogue-model/runtime/diagnostics/repair-runs.ts";
import { V27_RUNTIME_VERSION, V28_PARTICIPANT_PROFILE, V28_RUNTIME_VERSION, V28_STATE_VERSION } from "../dialogue-model/runtime/v26/contract.ts";
import type { NamingGateDecision, UnresolvedClaim, V26Plan } from "../dialogue-model/runtime/v26/contract.ts";
import { summarizeLatency } from "../workers/tangram-experiment/src/admin/latency.ts";
import { escapeHtml } from "../workers/tangram-experiment/src/admin/render.ts";
import { renderTurnSheet } from "../workers/tangram-experiment/src/admin/turn-sheet.ts";

const events = [
  { id: "event-1", seq: 1, speaker: "human", text: "折り旗にしましょう。", at: "2026-01-01T00:00:01Z" },
  { id: "event-2", seq: 2, speaker: "ai", text: "端の形も合いそうです。", at: "2026-01-01T00:00:02Z" },
];
const record = { events, turnTimings: [{ requestSeq: 1, lastEventId: "event-1", outcome: "returned", pendingEventIds: ["event-1"] }] };
const identity = { turnIndex: 1, lastEventId: "event-1", status: "committed", attemptNumber: 1 };
const namingGate: NamingGateDecision[] = [
  { figureId: "s-0001", move: "agree", name: "折り旗", mode: "full", evidenceTurn: 1, result: "dropped", reason: "not_offered" },
  { figureId: "s-0002", move: "may_propose", name: null, mode: null, evidenceTurn: null, result: "confirmed", reason: null },
];
const unresolved: UnresolvedClaim = {
  turn: 1, quote: "折り旗", act: "name_accept", aspect: "name", targets: ["s-0001"], name: "折り旗",
  classifierRespondsToTurn: null, extractedRespondsToTurn: null, answersChecked: null, reason: "inconsistent_claim_response",
};
const plan: V26Plan = {
  troubles: [{ source: "issue-3", handling: "hold", ifRefused: "repair_now", humanRequest: { kind: "hold", turn: 1 } }],
  destination: null, naming: [], close: false, revisitIssueId: null, humanLead: "none",
  parentCoverage: [{ issueId: "<issue-1>", decision: "covered" }, { issueId: "issue-2", decision: "keep" }],
};
const trace = {
  ...identity, version: V28_RUNTIME_VERSION, aiTurn: 2, publicSpeech: events[1].text,
  namingGate, unresolvedClaims: [unresolved, { ...unresolved, quote: "しましょう" }], plan,
};
const render = (data: Record<string, unknown>) => renderTurnSheet(data, summarizeLatency(data), { escape: escapeHtml, time: escapeHtml });
const reply = (data: Record<string, unknown>) => render(data).split('<tr id="utterance-2">')[1].split("</tr>")[0];

test("the v28 reply shows the dropped naming decision, unresolved count and each parent coverage outcome", () => {
  const html = reply({ ...record, jevTraces: [trace] });
  assert.match(html, /命名判断の除外：<\/span>s-0001 \/ agree \/ 根拠の手番 1 \/ not_offered/u);
  assert.doesNotMatch(html, /命名判断の除外：<\/span>s-0002/u);
  assert.match(html, /未確定の分類：<\/span>2件/u);
  assert.match(html, /上位課題の判断：<\/span>&lt;issue-1&gt; \/ 追及不要/u);
  assert.match(html, /上位課題の判断：<\/span>issue-2 \/ 維持/u);
  assert.match(html, /人の求め：<\/span>保留（手番 1）/u);
  assert.doesNotMatch(html, /<issue-1>/u);

  const quiet = reply({ ...record, jevTraces: [{ ...trace, namingGate: [], unresolvedClaims: [],
    plan: { ...plan, parentCoverage: [] } }] });
  assert.match(quiet, /未確定の分類：<\/span>0件/u);
  assert.doesNotMatch(quiet, /命名判断の除外|上位課題の判断/u);
  assert.doesNotMatch(reply({ ...record, jevTraces: [{ ...trace, version: V27_RUNTIME_VERSION }] }),
    /命名判断の除外|未確定の分類|上位課題の判断/u);
});

test("v28 committed state supplies the parent coverage judgment when the trace is absent", () => {
  const html = reply({ ...record, queueState: { privateState: {
    schemaVersion: V28_STATE_VERSION,
    judgments: [{ ...identity, aiPublic: { aiSeq: 2 }, jevTurn: { version: V28_RUNTIME_VERSION, attemptNumber: 1, plan } }],
  } } });
  assert.match(html, /上位課題の判断：<\/span>&lt;issue-1&gt; \/ 追及不要/u);
  assert.doesNotMatch(html, /未確定の分類/u);
});

test("each v28 version marker excludes the trial from legacy action and repair metrics", () => {
  const markers = [
    { options: { participantDialogueProfile: V28_PARTICIPANT_PROFILE } },
    { options: { runtimeVersion: V28_RUNTIME_VERSION } },
    { jevTraces: [{ version: V28_RUNTIME_VERSION }] },
    { attempts: [{ version: V28_RUNTIME_VERSION }] },
    { judgments: [{ jevTurn: { version: V28_RUNTIME_VERSION } }] },
    { queueState: { privateState: { schemaVersion: V28_STATE_VERSION } } },
  ];
  const trials = markers.map(marker => ({ strategy: "repair-first", ...marker }));
  assert.deepEqual(aggregateReport(trials), { records: 0, excludedV26: trials.length, conditions: {} });
  const repairRuns = aggregateRepairRuns(trials);
  assert.equal(repairRuns.records, 0);
  assert.equal(repairRuns.excludedV26, trials.length);
});
