import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chooseBaseline, parseChanges, selectTests, stateProjectionOnly, reusableRun } from "./test-scope.ts";
import { discoverTestFiles, selectedTestFiles, buildShards, validateShards } from "./test-shards.ts";

const files = discoverTestFiles(fileURLToPath(new URL("../../", import.meta.url)));
const change = (path: string, status = "M") => ({ path, status });
const ui = "dialogue-model/runtime/web/app.js";
const opening = "dialogue-model/runtime/v2/opening-mode.ts";
const gen = "dialogue-model/runtime/v26/generation.ts";

test("participant UI selects its UI and start/reload boundaries, not unrelated model tests", () => {
  const plan = selectTests([change(ui)], files);
  assert.equal(plan.mode, "focused");
  for (const file of ["tests/i139-explicit-start.test.mjs", "tests/web-v2-chat-ux.test.mjs",
    "tests/reception-tab-session-client.test.ts", "tests/web-v2-survey-flow.test.mjs"]) assert.ok(plan.files.includes(file), file);
  assert.ok(!plan.files.includes("tests/jev-decision-eval.test.ts"));
  assert.deepEqual(plan.checks, ["assets"]);
  assert.ok(plan.files.length < files.length / 4);
});
test("admin rendering selects record, privacy, reception and authorization boundaries", () => {
  const plan = selectTests([change("workers/tangram-experiment/src/admin/render.ts")], files);
  assert.equal(plan.mode, "focused");
  for (const file of ["tests/admin-log-ui.test.ts", "tests/participant-records.test.ts", "tests/participant-privacy-ablation.test.mjs",
    "tests/s5-base-admin-auth.test.ts", "tests/i139-reception-worker.test.ts", "tests/grounding-no-name.test.ts"]) {
    assert.ok(plan.files.includes(file), file);
  }
  assert.ok(!plan.files.includes("tests/jev-decision-eval.test.ts"));
  assert.deepEqual(plan.checks, ["worker"]);
  assert.ok(plan.files.length < files.length / 4);
});
test("greeting and generation scopes include persistence, parity and participant integration boundaries", () => {
  for (const path of [opening, gen]) {
    const plan = selectTests([change(path)], files);
    assert.equal(plan.mode, "focused");
    for (const file of ["tests/parity-failure-fixture.test.ts", "tests/participant-terra-worker-integration.test.ts",
      "tests/v26-participant-runtime.test.ts"]) assert.ok(plan.files.includes(file), file);
    assert.deepEqual(plan.checks, ["runtime", "worker"]);
    assert.ok(plan.files.length < files.length / 4);
  }
  // v27 and v28 reuse the v26 handling wording for Terra.
  const generationTests = selectTests([change(gen)], files).files;
  assert.ok(generationTests.includes("tests/v27-role-history-replay.test.ts"));
  assert.ok(generationTests.includes("tests/v28-unified-judgment-admin.test.ts"));
});
test("scopes are unioned, and changed or new tests always run", () => {
  const added = "tests/synthetic-new.test.ts";
  const plan = selectTests([change(ui), change(opening), change(added, "A"), change("tests/config.test.mjs")], [...files, added]);
  for (const file of [added, "tests/config.test.mjs", "tests/v2-opening.test.mjs", "tests/web-chat-follow.test.ts"]) {
    assert.ok(plan.files.includes(file), file);
  }
  assert.deepEqual(plan.checks, ["assets", "runtime", "worker"]);
  const shards = buildShards(plan.files, 4);
  validateShards(plan.files, shards, 4);
  assert.deepEqual(shards.flat().sort(), plan.files);
});
test("docs only run planner tests; test-only changes run those tests; new parity captures run the consumer", () => {
  assert.deepEqual(selectTests([change("AGENTS.md"), change("docs/development-operations.md")], files).files, []);
  const selected = selectTests([change("tests/config.test.mjs")], files);
  assert.deepEqual(selected.files, ["tests/config.test.mjs"]);
  assert.deepEqual(selected.checks, []);
  assert.deepEqual(selectTests([change("tests/fixtures/parity-verify/failure-path-new/capture-metadata.json", "A")], files).files,
    ["tests/parity-failure-fixture.test.ts"]);
});
test("unknown, shared, deleted, dependency, data and CI changes fall back to all tests", () => {
  for (const path of ["dialogue-model/runtime/v2/naming-task-v2.mjs", "dialogue-model/runtime/web/human-message-queue.mjs",
    "workers/tangram-experiment/src/index.ts", "workers/tangram-experiment/src/admin/auth.ts", "package-lock.json",
    ".github/workflows/dialogue-runtime-tests.yml", "tests/support/helper.ts", "docs/review/results.json",
    "dialogue-model/runtime/v26/state.ts", "tests/fixtures/parity-verify/failure-path-old/capture-metadata.json"]) {
    assert.deepEqual(selectTests([change(ui), change(path)], files).files, files, path);
  }
  assert.equal(selectTests([change(ui, "D")], files).mode, "full");
  assert.equal(selectTests([change(ui)], files, true).mode, "full");
});
test("push comparison spans unverified predecessors; PR uses its actual base; absent evidence means full", () => {
  const head = "a".repeat(40), old = "b".repeat(40), divergent = "c".repeat(40);
  const valid = (sha: unknown): sha is string => sha === old || sha === head;
  assert.equal(chooseBaseline("push", undefined, head, [head, divergent, old], valid), old);
  assert.equal(chooseBaseline("push", undefined, head, [head, divergent], valid), undefined);
  assert.equal(chooseBaseline("pull_request", old, head, [], valid), old);
  assert.equal(chooseBaseline("pull_request", divergent, head, [], valid), undefined);
  assert.equal(chooseBaseline("workflow_dispatch", old, head, [old], valid), undefined);
});
test("git parsing and shard subset checks reject malformed or silently omitted tests", () => {
  assert.deepEqual(parseChanges("M\0path with space\0A\0new\0"), [change("path with space"), change("new", "A")]);
  assert.throws(() => parseChanges("R100\0a\0b\0"));
  assert.throws(() => parseChanges("M\0a"));
  assert.deepEqual(selectedTestFiles(files, JSON.stringify(["tests/config.test.mjs"])), ["tests/config.test.mjs"]);
  for (const raw of ["[]", '["not-a-test"]', '["tests/config.test.mjs","tests/config.test.mjs"]']) {
    assert.throws(() => selectedTestFiles(files, raw));
  }
});


test("only reply-waiting display metadata can use the narrow server scope", () => {
  const path = "dialogue-model/runtime/v2/naming-task-v2.mjs";
  const before = `    getState() {
      scheduleRecovery();
      const thinking = true;
      const visibleResult = null;
      return clone({
        events: [],
        busy: thinking,
      });
    },
    async submitHuman({ names }) {
      await persist();
    },`;
  const after = before.replace("      const visibleResult", "      // Presentation only.\n      const replyPending = !closedDurable && (openingUnavailable || pendingPublicationId !== null || snapshot.pendingHumanEventIds.length > 0);\n      const visibleResult")
    .replace("busy: thinking,", "busy: thinking, replyPending,");
  assert.equal(stateProjectionOnly(before, after), true);
  assert.equal(stateProjectionOnly(after, after.replace("!closedDurable", "!thinking")), true);
  for (const changed of [after.replace("events: []", "events: secret"), after.replace("await persist();", "return;"),
    after.replace("scheduleRecovery();", "stopRecovery();"), after.replace("const thinking = true", "const thinking = false"),
    after.replace("!closedDurable", "secret"), after.replace("!closedDurable", "thinking()"),
    after.replace("!closedDurable", "pendingPublicationId"), after.replace("!closedDurable", "cutoff"), after + "\nextra",
    after.replace("busy: thinking, replyPending,", "busy: thinking,")]) assert.equal(stateProjectionOnly(before, changed), false, changed);
  const plan = selectTests([change(path), change(ui)], files, false, true);
  assert.equal(plan.mode, "focused");
  for (const file of ["tests/web-chat-follow.test.ts", "tests/participant-terra-worker-integration.test.ts", "tests/v26-participant-runtime.test.ts",
    "tests/participant-privacy-ablation.test.mjs", "tests/v2-durable-restore.test.mjs", "tests/i206-stall-server-confirmed.test.mjs",
    "tests/human-message-queue.test.mjs", "tests/parity-failure-fixture.test.ts"]) assert.ok(plan.files.includes(file), file);
  assert.deepEqual(plan.checks, ["assets", "runtime", "worker"]);
  assert.ok(plan.files.length < files.length / 2);
  assert.equal(selectTests([change(path), change("package-lock.json")], files, false, true).mode, "full");
});

test("reuse requires the exact merge tree, successful same-repository PR run and validated base", () => {
  const repo = "owner/repo", base = "a".repeat(40), head = "b".repeat(40), tree = "c".repeat(40);
  const expected = { base, baseline: base, head, tree };
  const run = { id: 123, run_attempt: 2, event: "pull_request", status: "completed", conclusion: "success",
    path: ".github/workflows/dialogue-runtime-tests.yml", head_sha: head, head_repository: { full_name: repo }, repository: { full_name: repo } };
  const proof = { schema: 1, ...expected, runId: "123", attempt: "2" };
  assert.equal(reusableRun([run], expected, repo, (id, attempt) => { assert.equal(id, "123"); assert.equal(attempt, "2"); return proof; }), "123");
  for (const bad of [{ ...run, conclusion: "failure" }, { ...run, status: "in_progress" }, { ...run, event: "push" },
    { ...run, path: "other.yml" }, { ...run, head_sha: base }, { ...run, head_repository: { full_name: "fork/repo" } },
    { ...run, repository: { full_name: "fork/repo" } }, { ...run, run_attempt: 1 }]) {
    assert.equal(reusableRun([bad], expected, repo, () => proof), undefined);
  }
  for (const bad of [null, {}, { ...proof, schema: 2 }, { ...proof, tree: head }, { ...proof, base: tree },
    { ...proof, head: base }, { ...proof, baseline: tree }, { ...proof, runId: "456" }, { ...proof, attempt: "1" }]) {
    assert.equal(reusableRun([run], expected, repo, () => bad), undefined);
  }
  assert.equal(reusableRun([run], { ...expected, baseline: tree }, repo, () => proof), undefined);
  assert.equal(reusableRun([run], expected, repo, () => { throw Error("missing artifact"); }), undefined);
});
