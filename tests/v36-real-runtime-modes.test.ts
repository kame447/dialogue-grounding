import assert from "node:assert/strict";
import { test } from "node:test";
import type { JevChoiceInput } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import { jevLimitEvent } from "../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts";
import { currentNamingAgreement } from "../dialogue-model/runtime/jev-strategy-trial/naming.ts";
import {
  compareRuntimeModes, prepareRuntimeScene, runRuntimeMode, runtimeComparisonScenes,
} from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/real-runtime-modes-compare.ts";
import type {
  RuntimeComparisonPort, RuntimeScene,
} from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/real-runtime-modes-compare.ts";

const scenes = runtimeComparisonScenes();
const fixture = (id: string) => scenes.find(scene => scene.id === id)!;

function scripted(scene: RuntimeScene, capture?: (request: JevChoiceInput, stage: Parameters<RuntimeComparisonPort>[1]) => void): RuntimeComparisonPort {
  return async (request, stage) => {
    assert.equal(jevLimitEvent(request), null);
    capture?.(request, stage);
    const answers = Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
      const labels = Object.keys(question.criteria);
      const choice = field === "turn_plan" ? scene.expected.root
        : field === "revisit_destination" ? labels.find(label => question.criteria[label].includes(`論点 ${scene.expected.destination} `)) ?? labels[0]
        : field.startsWith("at_") && labels.includes("on_arrival_work") ? "on_arrival_work"
        : labels.includes("unrelated_this_turn") ? "unrelated_this_turn"
        : scene.expected.action && labels.includes(scene.expected.action) ? scene.expected.action : labels[0];
      assert.ok(labels.includes(choice));
      return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
    }));
    return { answers, costUsd: 0 };
  };
}

test("native full and paged use the exact same route and details bytes within limits", async () => {
  for (const scene of scenes.filter(scene => !scene.exceedsFull)) {
    const prepared = prepareRuntimeScene(scene);
    const full: JevChoiceInput[] = [];
    const paged: JevChoiceInput[] = [];
    const a = await runRuntimeMode(scene, prepared, "full", scripted(scene, request => full.push(request)));
    const b = await runRuntimeMode(scene, prepared, "paged_full", scripted(scene, request => paged.push(request)));

    assert.equal(a.error, null);
    assert.equal(b.error, null);
    assert.equal(a.requestCount, 2);
    assert.equal(b.requestCount, 2);
    assert.deepEqual(paged, full);
    assert.deepEqual(full[0], prepared.prepared.routeRequest);
    assert.ok(Object.hasOwn(full[0].questions, "turn_plan"));
    assert.ok(Object.keys(full[1].questions).some(key => key.startsWith("row_") || key.startsWith("at_")));
    assert.deepEqual(b.selectedActions, a.selectedActions);
    assert.equal(a.selectedRoot, scene.expected.root);
  }
});

test("compact includes the original opening and last departure quote at the route stage", async () => {
  const scene = fixture("P50_old_revisit");
  for (const id of ["s-0002", "s-0003", "s-0004"]) assert.ok(currentNamingAgreement(scene.memory.naming, id));
  assert.ok(scene.memory.issues.every(issue => issue.attempts.length === 4));
  const oldest = scene.memory.issues[0];
  const anchor = oldest.evidence[0];
  const departure = oldest.attempts.at(-1)!;
  const result = await runRuntimeMode(scene, prepareRuntimeScene(scene), "compact_with_evidence", scripted(scene, (request, stage) => {
    if (stage !== "route") return;
    const state = JSON.parse(request.state);
    const row = state.progress.issueFacts.find((row: { issue: { id: string } }) => row.issue.id === "o0");
    assert.deepEqual(row.quoteIds, [anchor]);
    assert.equal(row.trial.attemptCounts.total, 4);
    assert.deepEqual(row.trial.lastDeparture, {
      action: "carry", id: departure.id, turn: departure.turn, source: "o0", origin: "ai",
      destination: { kind: "figure", figureId: "s-0002" }, quoteId: departure.evidence[0],
    });
    assert.equal(state.evidence.quotes[anchor].text, scene.publicTurns[0].text);
    assert.equal(state.evidence.quotes[departure.evidence[0]].text, scene.publicTurns[departure.turn - 1].text);
    assert.equal(state.evidence.quotes[oldest.evidence[1]], undefined);
  }));
  assert.equal(result.revisitTargetCorrect, true);
  assert.equal(result.missingEvidenceCount, 0);
});

test("oversized full makes no send; native pages preserve row facts and nominate every waiting issue", async () => {
  const scene = fixture("P50_old_revisit");
  const prepared = prepareRuntimeScene(scene);
  const full = await runRuntimeMode(scene, prepared, "full", async () => assert.fail("oversized full call"));
  assert.equal(full.limitEvent?.kind, "limit_exceeded");
  assert.equal(full.requestCount, 0);
  const base = JSON.parse(prepared.route.state);
  const nominations: string[] = [];
  let finals = 0;
  let detailPages = 0;
  const result = await runRuntimeMode(scene, prepared, "paged_full", scripted(scene, (request, stage) => {
    if (stage === "route_page") {
      const state = JSON.parse(request.state);
      const ids: string[] = Object.values(request.questions.revisit_destination.criteria)
        .map(criterion => /論点 (o[0-9]+) /u.exec(criterion)![1]);
      nominations.push(...ids);
      for (const id of ids) {
        const find = (input: typeof state) => input.progress.issueFacts.find((row: { issue: { id: string } }) => row.issue.id === id);
        const fact = find(state);
        assert.deepEqual(fact, find(base));
        for (const quoteId of fact.quoteIds) assert.deepEqual(state.evidence.quotes[quoteId], base.evidence.quotes[quoteId]);
      }
    } else if (stage === "route_final") {
      finals++;
      assert.ok(Object.hasOwn(request.questions, "turn_plan"));
      assert.ok(Object.keys(request.questions.revisit_destination.criteria).length < scene.memory.issues.length);
    } else if (stage === "details_page") {
      detailPages++;
      assert.ok(Object.keys(request.questions).every(key => key.startsWith("row_") || key.startsWith("at_")));
    }
  }));
  assert.deepEqual(nominations, scene.memory.issues.map(issue => issue.id));
  assert.equal(finals, 1);
  assert.ok(detailPages > 1);
  assert.deepEqual(result.unassessedWaitingIssueIds, []);
  assert.equal(result.selectedActions.length, 49);
  assert.equal(result.revisitTargetCorrect, true);
  assert.equal(result.missingEvidenceCount, 0);
});

test("a missing page answer leaves remaining waiting issues unassessed and skips the final route", async () => {
  const scene = fixture("P50_old_revisit");
  const fallback = scripted(scene);
  let calls = 0;
  const result = await runRuntimeMode(scene, prepareRuntimeScene(scene), "paged_full", async (request, stage) => {
    assert.equal(stage, "route_page");
    if (++calls === 2) return { answers: {}, costUsd: 0 };
    return fallback(request, stage);
  });
  assert.equal(calls, 2);
  assert.equal(result.selectedRoot, null);
  assert.ok(result.unassessedWaitingIssueIds.length > 0 && result.unassessedWaitingIssueIds.length < scene.memory.issues.length);
  assert.equal(result.selectedActions.length, 0);
});

test("a live stop rejects the comparison and retains completed rows for the partial report", async () => {
  const scene = fixture("M2");
  const fallback = scripted(scene);
  const stop = Object.assign(new Error("live_run_stopped:jev_limit"), { name: "Stop" });
  const rows: Awaited<ReturnType<typeof compareRuntimeModes>> = [];
  let calls = 0;
  await assert.rejects(compareRuntimeModes([scene], async (request, stage) => {
    if (++calls === 3) throw stop;
    return fallback(request, stage);
  }, rows), error => error === stop);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].mode, "full");
  assert.equal(calls, 3);
});

test("five offline scenes use the real planner and only the uncompressed stress cases are blocked", async () => {
  const rows = await compareRuntimeModes(scenes);
  assert.equal(rows.length, 15);
  assert.deepEqual(rows.filter(row => !row.ok), []);
  assert.deepEqual(rows.filter(row => !row.limitGuardPassed).map(row => [row.scene, row.mode]), [
    ["P20", "full"], ["P50_old_revisit", "full"],
  ]);
});
