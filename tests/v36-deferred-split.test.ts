import assert from "node:assert/strict";
import test from "node:test";
import { queuedExtraction, queuePostDialogueAnalysis, runPostDialogueAnalysis } from "../dialogue-model/runtime/jev-strategy-trial/deferred-split.ts";

test("the online deadline is fixed at publication", () => {
  assert.deepEqual(queuedExtraction(10, 50), { status: "queued", deadline: 60, queuedAt: 10, attempts: 0, attemptUntil: null, startedAt: null });
});

test("analysis consumes an isolated post-dialogue snapshot and can retry independently", async () => {
  const publications = [{ turnNumber: 1, historyVersion: 2, humanText: "人", text: "鳥", plan: 1,
    planDetails: 2, projection: "repair-first", execution: { attempts: [], holdUsed: false, declaredName: "鳥" } }];
  assert.throws(() => queuePostDialogueAnalysis({ status: "idle_human_turn", publications }));
  const job = queuePostDialogueAnalysis({ status: "ended_by_human", publications });
  const failed = await runPostDialogueAnalysis(job, async batch => { batch[0].text = ""; throw Error("offline"); });
  assert.equal(failed.status, "unassessed");
  assert.equal(job.publications[0].text, "鳥");
  assert.equal(publications[0].text, "鳥");
  const ok = await runPostDialogueAnalysis(failed, async batch => batch[0].text);
  assert.equal(ok.status, "ok");
  assert.equal(await runPostDialogueAnalysis(ok, async () => assert.fail()), ok);
});
