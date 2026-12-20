import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { V36_PARTICIPANT_PROFILE, V37_PARTICIPANT_PROFILE, V38_PARTICIPANT_PROFILE, V36_RUNTIME_VERSION,
  V37_RUNTIME_VERSION, V38_RUNTIME_VERSION } from "../dialogue-model/runtime/jev-strategy-trial/contract.ts";
import { V39_PARTICIPANT_PROFILE } from "../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts";
import { V40_PARTICIPANT_PROFILE, V40_DECISION_VERSION, V40_RUNTIME_VERSION, V42_PARTICIPANT_PROFILE,
  V42_RECOGNITION_VERSION, V42_RUNTIME_VERSION } from "../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts";
import { buildTurnSheet, renderTurnSheet } from "../workers/tangram-experiment/src/admin/turn-sheet.ts";
import { escapeHtml } from "../workers/tangram-experiment/src/admin/render.ts";
import { summarizeLatency } from "../workers/tangram-experiment/src/admin/latency.ts";

const events = [
  { id: "opening", seq: 1, speaker: "ai", text: "開始", at: "2026-11-24T00:00:00Z", origin: "scripted_opening" },
  { id: "h1", seq: 2, speaker: "human", text: "一つ目", at: "2026-11-24T00:00:01Z" },
  { id: "h2", seq: 3, speaker: "human", text: "補足", at: "2026-11-24T00:00:02Z" },
  { id: "a1", seq: 4, speaker: "ai", text: "応答", at: "2026-11-24T00:00:04Z" },
  { id: "h3", seq: 5, speaker: "human", text: "次", at: "2026-11-24T00:00:05Z" },
];
const record = {
  events,
  turnTimings: [
    { requestSeq: 7, lastEventId: "h1", outcome: "superseded", pendingEventIds: ["h1"] },
    { requestSeq: 8, lastEventId: "h2", outcome: "returned", pendingEventIds: ["h1","h2"] },
    { requestSeq: 9, lastEventId: "h3", outcome: "error" },
  ],
  jevTraces: [
    { turnIndex: 2, lastEventId: "h1", attemptNumber: 7, status: "superseded", decisions: [] },
    { turnIndex: 3, lastEventId: "h2", attemptNumber: 8, status: "committed",
      humanReferent: { scores: { f1: 0.8, f2: 0.2 } }, decisions: [{ action: "defer", target: { kind: "single", figureId: "f1" } }],
      executed: { action: "repair", target: { kind: "single", figureId: "f2" }, name: null, feature: "特徴" },
      intervention: { disposition: "rejected", reasonCode: "vetoed_bypass_action" }, generationGuard: { violations: ["memory_unsupported_name"] },
      local: { localStatus: "ok", verification: { accepted: ["c1"], rejected: [] } } },
    { turnIndex: 5, lastEventId: "h3", attemptNumber: 9, status: "error", errorCode: "generation_failed" },
  ],
  requests: [
    { requestSeq: 7, kind: "generation", model: "FIRST", status: "ok", latencyMs: 100 },
    { requestSeq: 8, kind: "generation", model: "SECOND", status: "ok", latencyMs: 200 },
    { requestSeq: 9, kind: "generation", status: "error", errorCode: "timeout", latencyMs: 300 },
    { requestSeq: null, kind: "final_submission", status: "ok", latencyMs: 1 },
  ],
  jevLedger: { sends: [{ turn: 8, phase: "decision", model: "JEV", status: "observed_response" }] },
};
const summary = summarizeLatency(record);
const render = (r: Record<string,unknown>) => renderTurnSheet(r, summarizeLatency(r), { escape: escapeHtml, time: escapeHtml });

test("links requests, failed and superseded attempts to the exact input; links response only to the returned attempt", () => {
  const { rows, unmatched } = buildTurnSheet(record, summary);
  assert.equal(rows.length, events.length);
  assert.equal(rows[0].entries.length, 0);
  assert.equal(rows[1].entries.find(e => e.label === "外部要求")?.value.model, "FIRST");
  assert.equal(rows[3].entries.find(e => e.label === "外部要求")?.value.model, "SECOND");
  assert.ok(rows[2].entries.every(e => e.value.model !== "SECOND"));
  assert.equal(rows[3].entries.find(e => e.label === "API送信記録")?.value.model, "JEV");
  assert.equal(rows[3].responseTo, 3);
  assert.equal(rows[4].entries.find(e => e.label === "外部要求")?.value.errorCode, "timeout");
  assert.equal(unmatched.length, 1);
  assert.equal(unmatched[0].value.kind, "final_submission");
});

test("does not attach conflicting identities or assume request sequence equals utterance sequence", () => {
  const { rows, unmatched } = buildTurnSheet({ ...record,
    judgments: [{ turnIndex: 2, lastEventId: "h2", jevTurn: { attemptNumber: 8 } }],
    requests: [{ requestSeq: 8, model: "conflict" }, { requestSeq: 5, model: "unmapped" }],
  }, summary);
  assert.equal(rows[3].responseTo, null);
  assert.ok(rows.every(r => r.entries.every(e => e.label !== "外部要求")));
  assert.equal(unmatched.filter(e => e.label === "外部要求").length, 2);
  assert.equal(unmatched.filter(e => e.label === "確定判断").length, 1);
});

test("renders selected vs executed action, uncalibrated referent, guard failures, details and AI source link", () => {
  const html = render(record);
  assert.match(html, /選択：<\/span>defer/);
  assert.match(html, /実行：<\/span>repair/);
  assert.match(html, /vetoed_bypass_action/);
  assert.match(html, /人間の参照先（上位3・未校正）：<\/span>f1: 0.8/);
  assert.match(html, /入力発話：<\/span>2, 3/);
  assert.match(html, /memory_unsupported_name/);
  assert.match(html, /href="#utterance-3"/);
  assert.match(html, /popovertarget="turn-detail-2"/);
  assert.match(html, /popovertarget="turn-detail-3"/);
  assert.match(html, /popover="auto" id="turn-detail-2"/);
  assert.match(html, /発話に対応づけられない処理/);
});

test("legacy records preserve known memory rejection and unknown detail; hostile trace data stays escaped", () => {
  const html = render({events, judgments:[{turnIndex: 2, judgment:{action:"confirm",note:"<script>bad</script>"}}],
    attempts:[{turnIndex: 2, status:"staged", memory:{opsApplied: 0, rejected:"memory_not_literal_in_public_text"}}]});
  assert.match(html, /確定行動：<\/span>confirm/);
  assert.match(html, /memory_not_literal_in_public_text/);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script/i);
});

test("separates human interpretation from actual AI action and attaches later classification to the AI utterance", () => {
  const traces = structuredClone(record.jevTraces) as any[];
  Object.assign(traces[1], {
    publicSpeech: "応答",
    humanReferent: { scores: { f1: .8 }, status: "ok", model: "jev-exact", latencyMs: 312 },
    local: { localStatus: "ok", extractor: { segments: [{ segmentId: "s1", quote: "補足", aspect: "shape" }] },
      classifier: { kind: "jev_local_test", model: "jev-exact", status: "ok", verdicts: [{ segmentId: "s1", act: "deny" }] },
      verification: { accepted: ["s1"], rejected: [] } },
    aiPublic: { pending: { aiSeq: 4, status: "ready", candidates: [{ quote: "応答", act: "ask", aspect: "shape" }] },
      stages: { ai_function: { status: "ok", calls: 1, model: "jev-exact", choices: [{ segmentId: "a1", act: "ask" }] } } },
  });
  traces[1].decisions[0].evidence = { stages: [{ stage: "action", model: "jev-exact", latencyMs: 432 }] };
  // A later uncommitted attempt cannot claim that it applied the preceding AI memory.
  traces[2].aiPublic = { application: { aiSeq: 4, status: "applied" } };
  const source = { ...record, jevTraces: traces, requests: [
    { requestSeq: 8, kind: "local_extraction", model: "terra-human", status: "ok", latencyMs: 12 },
    { requestSeq: 8, kind: "generation", model: "terra-ai", status: "ok", latencyMs: 34 },
    { requestSeq: 8, kind: "ai_extraction", model: "terra-post", status: "ok", latencyMs: 56 },
  ], deferredAiExtractionTimings: [{ eventId: "a1", requestSeq: 8, status: "complete", startedAtMs: 10, finishedAtMs: 30 }],
  aiPublicSettlement: { status: "ok", records: [{ turnIndex: 3, lastEventId: "h2", attemptNumber: 8, aiSeq: 4, status: "published_unapplied", sourceStatus: "ready" }] } };
  const html = render(source);
  const row = (n: number) => html.match(new RegExp('<tr id="utterance-' + n + '">([\\s\\S]*?)</tr>'))![1];
  const human = row(3), ai = row(4);
  assert.match(human, /人間の参照先/); assert.match(human, /補足 \/ deny \/ shape/); assert.match(human, /terra-human/);
  assert.doesNotMatch(human, /vetoed_bypass_action|terra-ai|terra-post|Jev・action/);
  assert.match(ai, /方略介入/); assert.match(ai, /実行：<\/span>repair/);
  assert.match(ai, /Jev・action \/ jev-exact \/ 432 ms/); assert.match(ai, /terra-ai/); assert.match(ai, /terra-post/);
  assert.match(ai, /公開発話の論点/); assert.match(ai, /分類時間：<\/span>20 ms/); assert.match(ai, /published_unapplied/);
  assert.doesNotMatch(ai, /人間の参照先|terra-human|前のAI発話のメモリ反映試行/);
  assert.match(row(5), /前のAI発話のメモリ反映試行（未確定）/);
  assert.equal(buildTurnSheet(source, summarizeLatency(source)).unmatched.length, 0);
});

test("shows the deferred classification as unfinished during an ongoing experiment, then on the same AI row when it settles", () => {
  const traces = structuredClone(record.jevTraces) as any[];
  traces[1].aiPublic = { pending: null, stages: { ai_function: { status: "not_called", calls: 0 } } };
  const running = { ...record, status: "dialogue", jevTraces: traces, deferredAiExtractionTimings: [
    { eventId: "a1", requestSeq: 8, status: "running", startedAtMs: 10, finishedAtMs: null },
  ] };
  assert.match(render(running).match(/<tr id="utterance-4">([\s\S]*?)<\/tr>/)![1], /発話後の分類：<\/span>running/);
  traces[1].aiPublic = { pending: { aiSeq: 4, status: "ready", candidates: [] }, stages: { ai_function: { status: "ok", calls: 1, model: "jev" } } };
  const complete = { ...running, deferredAiExtractionTimings: [{ eventId: "a1", requestSeq: 8, status: "complete", startedAtMs: 10, finishedAtMs: 20 }] };
  const ai = render(complete).match(/<tr id="utterance-4">([\s\S]*?)<\/tr>/)![1];
  assert.match(ai, /発話後の分類：<\/span>complete/);
  assert.match(ai, /Jev・ai_function/);
});

test("does not associate a contradictory publication with an unrelated AI utterance", () => {
  const traces = structuredClone(record.jevTraces) as any[];
  traces[1].publicSpeech = "別の発話";
  const r = { ...record, jevTraces: traces };
  const { rows } = buildTurnSheet(r, summarizeLatency(r));
  assert.equal(rows[3].responseTo, null);
  assert.ok(!rows[3].entries.length);
  assert.ok(rows[2].entries.some(e => e.label === "AI応答試行（未公開・対応未確定）"));
});

test("ambiguous event ids or sequence numbers do not gain a link from an indexed lookup", () => {
  for (const duplicate of [{ ...events[2], seq: 99 }, { ...events[2], id: "duplicate-id" }]) {
    const result = buildTurnSheet({ ...record, events: [...events, duplicate] }, summary);
    assert.equal(result.rows[3].responseTo, null);
    assert.ok(result.unmatched.some(e => e.label === "外部要求" && e.value.model === "SECOND"));
  }
});

test('v36 shows retry class, wire axes and page decisions while escaping stored diagnostics', () => {
  const human = { ...events[1], id: 'event-2' };
  const data = { events: [events[0], human], queueState: { requestSeq: 3, privateState: {
    schemaVersion: 'dialogue_v36_state_v1', inFlightTurn: { humanEventId: human.id, calls: { dontRender: '<cache-secret>' }, fault: {
      kind: 'deterministic_fault', stage: 'generation', code: '<bad-code>',
    } },
  } }, jevTraces: [{ version: 'dialogue_v36_jev_strategy_v1', turnIndex: 2, lastEventId: human.id, attemptNumber: 1,
    status: 'error', recoveryKind: 'transient_fault', recoveryStage: 'prestage' }, {
    version: 'dialogue_v36_jev_strategy_v1', turnIndex: 2, lastEventId: human.id, attemptNumber: 2,
    status: 'error', recoveryKind: 'limit_paused', recoveryStage: 'plan_details', limitEvent: { exceeded: ['stateChars', 'bodyBytes'], choiceFields: ['<field>'] },
    excludedWaitingIssues: [{ id: '<issue>', reason: 'protected_or_non_destination' }], pagedEliminatedLabels: { choice: ['a', 'b'] },
    summaryFinalistComparison: true,
  }, {
    version: 'dialogue_v36_jev_strategy_v1', turnIndex: 2, lastEventId: human.id, attemptNumber: 4,
    status: 'error', recoveryKind: 'transient_exhausted', recoveryStage: 'generation', recoveryAttempts: 9,
  }] };
  const html = renderTurnSheet(data, summarizeLatency(data), { escape: escapeHtml, time: String });
  for (const marker of ['一過性障害', '上限待機', '決定的失敗', '計画詳細', 'stateChars', 'bodyBytes', '&lt;field&gt;',
    '&lt;issue&gt;', '勝ち抜き落選件数：</span>2', '要約での最終比較：</span>実施', '&lt;bad-code&gt;',
    '一過性障害・自動再試行上限到達', '自動再試行上限までの試行回数：</span>9']) {
    assert.ok(html.includes(marker), marker);
  }
  assert.doesNotMatch(html, /<field>|<issue>|<bad-code>|cache-secret/u);
});

// v39, v40 and v42 share the v38 trace version. The record's profile survives a failed attempt.
function v42Sheet(strategy: string, trace: Record<string, unknown>) {
  const failed = trace.status === "error";
  return render({
    strategy, options: { participantDialogueProfile: V42_PARTICIPANT_PROFILE },
    events: events.slice(0, failed ? 3 : 4),
    turnTimings: [{ ...record.turnTimings[1], outcome: failed ? "error" : "returned" }],
    jevTraces: [{ version: V38_RUNTIME_VERSION, turnIndex: 3, lastEventId: "h2", attemptNumber: 8,
      ...(!failed && { status: "committed", visualRuntimeVersion: V42_RUNTIME_VERSION }), ...trace }],
  }).replace(/<details\b[\s\S]*?<\/details>/gu, "");
}

for (const strategy of ["repair-first", "bypass-enabled"]) {
  for (const gap of ["undetermined", "explicit", "suspected"]) {
    test("v42 shows the recorded discrepancy and measured stages for " + strategy + " / " + gap, () => {
      // B or C can fail without discarding A's gaps. A failed generation has no visualRuntimeVersion.
      for (const outcome of ["ok", "evaluation_failed", "selection_failed", "generation_failed"]) {
        const skipSelection = outcome === "evaluation_failed";
        const html = v42Sheet(strategy, {
          ...(outcome === "generation_failed" && { status: "error", recoveryStage: "generation" }),
          research: { visualDecision: { version: V42_RECOGNITION_VERSION, status: "ok",
            gaps: [{ gap, point: "論点", discrepancy: "判定の内容<例>" }],
            evaluation: { status: skipSelection ? "unavailable" : "ok" },
            selection: { status: skipSelection ? "not_called" : outcome === "selection_failed" ? "unavailable" : "ok" } } },
          timings: { prestage: 123, visualDecision: 123, visualEvaluation: 21, ...(!skipSelection && { visualSelection: 17 }),
            plan: 0, planDetails: 0, generation: 45, total: 180 },
        });
        const label = gap === "undetermined" ? "判断が未確定" : "認識のずれ";
        assert.ok(html.includes(label + "：</span>判定の内容&lt;例&gt;"), outcome);
        assert.doesNotMatch(html, /論点|<例>|前段のJev判断|意味単位抽出の時間|計画(?:詳細)?の時間/u);
        assert.doesNotMatch(html, gap === "undetermined" ? /認識のずれ/u : /判断が未確定/u);
        assert.equal(html.match(/123 ms/gu)?.length, 1);
        assert.match(html, /段階型の判断の時間：<\/span>123 ms/u);
        assert.match(html, /進展評価の時間：<\/span>21 ms/u);
        if (skipSelection) assert.doesNotMatch(html, /方略選択の時間/u);
        else assert.match(html, /方略選択の時間：<\/span>17 ms/u);
        assert.match(html, /発話生成の時間：<\/span>45 ms/u);
        assert.match(html, /合計の時間：<\/span>180 ms/u);
      }
    });
  }
}

test("v42 keeps the measured decision time when A is unavailable or interrupted and omits unmeasured stages", () => {
  const unavailable = v42Sheet("repair-first", {
    research: { visualDecision: { version: V42_RECOGNITION_VERSION, status: "unavailable", fallbackReason: "request_failed",
      gaps: [], evaluation: { status: "not_called" }, selection: { status: "not_called" } } },
    timings: { prestage: 22, visualDecision: 22, plan: 0, planDetails: 0, generation: 14, total: 38 },
  });
  assert.match(unavailable, /判断の不足：<\/span>request_failed/u);
  assert.match(unavailable, /段階型の判断の時間：<\/span>22 ms/u);
  const interrupted = v42Sheet("bypass-enabled", {
    status: "error", recoveryStage: "prestage", timings: { prestage: 19, total: 20 },
  });
  assert.match(interrupted, /障害の段階：<\/span>段階型の判断/u);
  assert.match(interrupted, /段階型の判断の時間：<\/span>19 ms/u);
  assert.doesNotMatch(interrupted, /発話生成の時間/u);
  assert.doesNotMatch(unavailable + interrupted, /前段のJev判断|進展評価の時間|方略選択の時間|認識のずれ|判断が未確定/u);
});

test("default and v36–v40 retain the complete turn sheet HTML from main at 5bda3399", () => {
  const profiles = [
    V36_PARTICIPANT_PROFILE, V37_PARTICIPANT_PROFILE, V38_PARTICIPANT_PROFILE, V39_PARTICIPANT_PROFILE, V40_PARTICIPANT_PROFILE,
  ];
  const samples = [record, ...profiles.map(participantDialogueProfile => {
    const version = participantDialogueProfile === V36_PARTICIPANT_PROFILE ? V36_RUNTIME_VERSION :
      participantDialogueProfile === V37_PARTICIPANT_PROFILE ? V37_RUNTIME_VERSION : V38_RUNTIME_VERSION;
    const visual = participantDialogueProfile === V40_PARTICIPANT_PROFILE;
    return { events: events.slice(0, 4), options: { participantDialogueProfile }, turnTimings: [record.turnTimings[1]],
      jevTraces: [{ version, turnIndex: 3, lastEventId: "h2", attemptNumber: 8, status: "committed",
        timings: { ...(visual ? { visualDecision: 17 } : { semanticUnits: 4 }), prestage: 17, plan: 3, planDetails: 2, generation: 13, total: 40 },
        ...(visual && { visualRuntimeVersion: V40_RUNTIME_VERSION, research: { visualDecision: { version: V40_DECISION_VERSION,
          status: "ok", gaps: [{ issueId: "gap-1", quoteId: "q_3_0_2", discrepancy: "記録上の差" }] } } }) }] };
  })];
  // Captured with turn-sheet.ts and its runtime imports at 5bda339979b6a3cc0bea72423be72bbe77c70e30.
  assert.deepEqual(samples.map(sample => createHash("sha256").update(render(sample)).digest("hex")), [
    "c40e69879b85e9f627d6489a7be211cc49a900e2fb23444363625d7ac94acfcc", // default
    "6c9eaacdef90f20e2c2a821c6b2452c038ad7cba34bab496e48e4de81f5280a6", // v36
    "f906dbe715aabe47d1f83d823a8c1d68ee6e5498e3b3be3d092d9e883cd9837a", // v37
    "179bc03a2b262c81ed9f5ea81fdc1b352760519b17ad56ca2322b0370f2414b3", // v38
    "152fdbe71be4db3a789595f3490f612ef8407318202f9747cfe4b34c5e09e717", // v39
    "025f96a77a21bd58b8ba7b8268410e036fd0dd056e89ba2467d9715ff5989b68", // v40
  ]);
});
