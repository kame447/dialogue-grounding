import assert from "node:assert/strict";
import test from "node:test";
import { V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V26_ROLE_HISTORY_RUNTIME_VERSION } from "../dialogue-model/runtime/v26/contract.ts";
import { summarizeLatency } from "../workers/tangram-experiment/src/admin/latency.ts";
import { escapeHtml } from "../workers/tangram-experiment/src/admin/render.ts";
import { renderTurnSheet } from "../workers/tangram-experiment/src/admin/turn-sheet.ts";

const events = [
  { id: "event-1", seq: 1, speaker: "human", text: "細い帯の先に三角があります。", at: "2026-01-01T00:00:01Z" },
  { id: "event-2", seq: 2, speaker: "ai", text: "こちらにも似た形があります。", at: "2026-01-01T00:00:02Z" },
];
const record = { events, turnTimings: [{ requestSeq: 1, lastEventId: "event-1", outcome: "returned", pendingEventIds: ["event-1"] }] };
const trace = (version: string, generation: Record<string, unknown>) => ({ turnIndex: 1, lastEventId: "event-1", status: "committed",
  aiPublic: { aiSeq: 2 }, attemptNumber: 1, version, aiTurn: 2, publicSpeech: events[1].text,
  plan: { humanLead: "none", troubles: [], naming: [{ figureId: "s-0001", move: "may_propose", name: null, mode: null, evidenceTurn: null }] },
  generation: { proposedName: null, proposalRecorded: false, violations: [], regenerated: false, requestSha256: null, ...generation } });
const reply = (html: string) => html.split('<tr id="utterance-2">')[1].split("</tr>")[0];
const render = (data: Record<string, unknown>) => renderTurnSheet(data, summarizeLatency(data), { escape: escapeHtml, time: escapeHtml });

test("the v26.3 reply row shows a missing or empty naming declaration, declared construals and folded history", () => {
  const missing = reply(render({ ...record, jevTraces: [trace(V26_ROLE_HISTORY_RUNTIME_VERSION, {
    privateRecord: { proposal: "missing", proposedRaw: null, construalLabels: ["s-0001-1"] }, foldedTurns: 3 })] }));
  assert.match(missing, /命名の申告：<\/span>欠落（記録しない）/u);
  assert.match(missing, /伝えた見立ての申告：<\/span>s-0001-1/u);
  assert.match(missing, /履歴の退避（公開発話の数）：<\/span>3/u);
  const none = reply(render({ ...record, jevTraces: [trace(V26_ROLE_HISTORY_RUNTIME_VERSION, {
    privateRecord: { proposal: "none", proposedRaw: null, construalLabels: [] }, foldedTurns: 0 })] }));
  assert.match(none, /命名の申告：<\/span>なし/u);
  assert.doesNotMatch(none, /伝えた見立ての申告|履歴の退避/u);
  // A recorded proposal keeps the existing row, and a turn without a permission shows no declaration row.
  const named = reply(render({ ...record, jevTraces: [trace(V26_ROLE_HISTORY_RUNTIME_VERSION, {
    proposedName: { figure: "s-0001", name: "細旗" }, proposalRecorded: true,
    privateRecord: { proposal: "named", proposedRaw: { figure: "s-0001", name: "細旗" }, construalLabels: [] }, foldedTurns: 0 })] }));
  assert.match(named, /生成の名前の提案：<\/span>s-0001 \/ 細旗 \/ 記録済み/u);
  assert.doesNotMatch(named, /命名の申告/u);
  const quiet = reply(render({ ...record, jevTraces: [trace(V26_ROLE_HISTORY_RUNTIME_VERSION, {
    privateRecord: { proposal: "not_requested", proposedRaw: null, construalLabels: [] }, foldedTurns: 0 })] }));
  assert.doesNotMatch(quiet, /命名の申告/u);
});

test("a 2.0 reply row has no v26.3 declaration rows", () => {
  const html = reply(render({ ...record, jevTraces: [trace(V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, {})] }));
  assert.match(html, /命名の判断：<\/span>s-0001 \/ may_propose/u);
  assert.doesNotMatch(html, /命名の申告|伝えた見立ての申告|履歴の退避/u);
});
