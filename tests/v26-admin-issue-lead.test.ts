import assert from "node:assert/strict";
import test from "node:test";
import { V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V26_RUNTIME_VERSION, V26_STATE_VERSION } from "../dialogue-model/runtime/v26/contract.ts";
import { summarizeLatency } from "../workers/tangram-experiment/src/admin/latency.ts";
import { escapeHtml } from "../workers/tangram-experiment/src/admin/render.ts";
import { renderTurnSheet } from "../workers/tangram-experiment/src/admin/turn-sheet.ts";

const events = [
  { id: "event-1", seq: 1, speaker: "human", text: "幅の話はいったん置いてください。", at: "2026-01-01T00:00:01Z" },
  { id: "event-2", seq: 2, speaker: "human", text: "欠け方の話からは別の図形へ進みたいです。", at: "2026-01-01T00:00:02Z" },
  { id: "event-3", seq: 3, speaker: "ai", text: "幅は後で確かめて、次の図形に移りましょう。", at: "2026-01-01T00:00:03Z" },
];
const record = { events, turnTimings: [{ requestSeq: 4, lastEventId: "event-2", outcome: "returned", pendingEventIds: ["event-1", "event-2"] }] };
const committed = { turnIndex: 2, lastEventId: "event-2", status: "committed", aiPublic: { aiSeq: 3 } };
const plan = {
  humanLead: "move_on",
  troubles: [{ source: "width", handling: "hold", ifRefused: "repair_now" },
    { source: "notch", handling: "carry", ifRefused: "consult" },
    { source: "angle", handling: "repair_now", ifRefused: "consult" }],
};
const issueLeadPlan = { ...plan, troubles: [
  { ...plan.troubles[0], humanRequest: { kind: "hold", turn: 1 } },
  { ...plan.troubles[1], humanRequest: { kind: "move_on", turn: 2 } },
  { ...plan.troubles[2], humanRequest: null },
] };
const render = (data: Record<string, unknown>) => renderTurnSheet(data, summarizeLatency(data), { escape: escapeHtml, time: escapeHtml });

test("the v2 trace shows the kind and public turn of each trouble's own human request", () => {
  const html = render({ ...record, jevTraces: [{ ...committed, attemptNumber: 4, version: V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION,
    aiTurn: 3, publicSpeech: events[2].text, plan: issueLeadPlan }] });
  const reply = html.split('<tr id="utterance-3">')[1].split("</tr>")[0];
  assert.match(reply, /width \/ hold \/ repair_now<\/div><div><span class="muted">人の求め：<\/span>保留（手番 1）/u);
  assert.match(reply, /notch \/ carry \/ consult<\/div><div><span class="muted">人の求め：<\/span>移行（手番 2）/u);
  assert.match(reply, /angle \/ repair_now \/ consult<\/div><div><span class="muted">人の求め：<\/span>なし/u);
  assert.match(reply, /人間の主導（手番の判断・保留と移行は記録のみ）：<\/span>move_on/u);
  assert.match(reply, /href="#utterance-2"/u);
});

test("a saved v2 judgment renders the per-trouble request without a trace, while v1 has no request row", () => {
  const fromState = (version: string, savedPlan: Record<string, unknown>) => render({ ...record,
    queueState: { privateState: { schemaVersion: V26_STATE_VERSION,
      ...(version === V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION ? { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY } : {}),
      judgments: [{ ...committed, jevTurn: { version, attemptNumber: 4, plan: savedPlan } }],
    } },
  });
  const v2 = fromState(V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, issueLeadPlan);
  assert.match(v2, /人の求め：<\/span>移行（手番 2）/u);
  assert.match(v2, /人間の主導（手番の判断・保留と移行は記録のみ）：<\/span>move_on/u);
  const legacy = fromState(V26_RUNTIME_VERSION, plan);
  assert.match(legacy, /計画した扱い：<\/span>notch \/ carry \/ consult/u);
  assert.match(legacy, /人間の主導：<\/span>move_on/u);
  assert.doesNotMatch(legacy, /人の求め|記録のみ/u);
});
