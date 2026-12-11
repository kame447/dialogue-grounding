import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { createTurnExecutor, DeterministicTurnError, migrateLegacyLimitExceededSession, newTurnSession, openLocalTurnStore, TurnLimitExceeded } from "../dialogue-model/runtime/jev-strategy-trial/turn-session.ts";
import { createAutoRecoveryRunner } from "../dialogue-model/runtime/jev-strategy-trial/trial-session-adapter.ts";
import type { JevLimitEvent } from "../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts";
import type { TurnPorts, SessionState, TurnStore } from "../dialogue-model/runtime/jev-strategy-trial/turn-session.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function setup(condition: SessionState["condition"] = "repair-first", overrides: Partial<TurnPorts> = {}, maxAttempts = 1, maxHumanChars?: number) {
  let state = newTurnSession(condition);
  let failPublish = false;
  const store: TurnStore = {
    read: () => structuredClone(state),
    transact(change) {
      const draft = structuredClone(state);
      change(draft);
      if (failPublish && draft.publications.length > state.publications.length) throw Error("disk");
      state = JSON.parse(JSON.stringify(draft));
    },
  };
  const policy = { ...(maxHumanChars !== undefined && { maxHumanChars }), maxAttempts, backoffMs: 1, retryWindowMs: 1000, attemptTimeoutMs: 500, onlineTimeoutMs: 40, onlineMaxAttempts: 1 };
  const generated = { text: "鳥ですね", projection: condition, execution: { attempts: [], holdUsed: false, declaredName: "鳥" } };
  const calls = { plan: 0, details: 0, generation: 0 };
  const ports: TurnPorts = { extract_units: async () => [], prestage: async () => ({ status: "ok" }),
    plan: async () => ++calls.plan, plan_details: async () => ++calls.details,
    generation: async () => { calls.generation++; return generated; }, leaks: () => false,
    extractPublished: async () => ({}), ...overrides };
  const restore = () => createTurnExecutor(store, ports, policy);
  const session = restore();
  assert.equal(session.submit("a", 1, "こんにちは"), "accepted");
  return { session, restore, store, calls, ports, generated, failPublish: (value: boolean) => { failPublish = value; } };
}

for (const condition of ["bypass-enabled", "repair-first"] as const) {
  test(condition + " restores the saved Jev decisions after Terra disconnects", async () => {
    const f = setup(condition);
    f.ports.generation = async () => { throw Error("disconnect"); };
    await f.session.resume();
    assert.equal(f.store.read().status, "awaiting_recovery");
    assert.equal(f.store.read().recoveryKind, "transient_fault");
    assert.equal(f.session.submit("a", 1, "こんにちは"), "duplicate");
    assert.equal(f.session.submit("b", 2, "次"), "rejected");
    f.ports.generation = async ({ turn }) => {
      assert.deepEqual([turn.results.plan, turn.results.plan_details], [1, 1]);
      return f.generated;
    };
    await f.restore().resume();
    const s = f.store.read();
    assert.equal(s.status, "idle_human_turn");
    assert.deepEqual(s.summary, { started: 1, completed: 1, endedDuringRecovery: false });
    assert.equal(s.publications[0].text, f.generated.text);
    assert.equal(s.turns[0].retryCount, 1);
    assert.equal(f.calls.plan, 1);
    assert.equal(f.calls.details, 1);
  });
}

test("atomic publish retry reuses Terra and publishes once", async () => {
  const f = setup();
  f.failPublish(true);
  await f.session.resume();
  assert.equal(f.store.read().turns[0].stage, "publish");
  assert.deepEqual(f.store.read().online, {});
  f.failPublish(false);
  const session = f.restore();
  await Promise.all([session.resume(), session.resume()]);
  assert.equal(f.calls.generation, 1);
  assert.equal(f.store.read().publications.length, 1);
});

test("prestage unavailable retries before planning", async () => {
  let count = 0;
  const f = setup("repair-first", { prestage: async () => ({ status: ++count === 1 ? "unavailable" : "ok" }) }, 2);
  await f.session.resume();
  assert.equal(count, 2);
  assert.equal(f.store.read().turns[0].retryCount, 1);
  assert.equal(f.calls.plan, 1);
});

test("next submission locks immediately and can use prior text after evidence expires", async () => {
  const late = deferred<{}>();
  const f = setup("repair-first", { extractPublished: () => late.promise });
  await f.session.resume();
  assert.equal(f.store.read().online[1].status, "queued");
  assert.equal(f.session.submit("b", 2, "次"), "accepted");
  assert.equal(f.session.submit("b", 2, "次"), "duplicate");
  assert.equal(f.session.submit("x", 2, "違う"), "rejected");
  f.ports.plan = async context => {
    assert.equal(context.previous?.status, "unassessed");
    assert.equal(context.history.at(-1)?.text, f.generated.text);
    return 2;
  };
  await f.session.resume();
  assert.equal(f.store.read().publications.length, 2);
  late.resolve({});
  await f.session.resume();
  assert.equal(f.store.read().online[1].status, "unassessed");
});

test("ending invalidates in-flight generation and extraction", async () => {
  const started = deferred<void>();
  const release = deferred<void>();
  const f = setup();
  f.ports.generation = async () => { started.resolve(); await release.promise; return f.generated; };
  const done = f.session.resume();
  await started.promise;
  f.session.end();
  release.resolve();
  await done;
  assert.equal(f.store.read().publications.length, 0);
  assert.equal(f.store.read().status, "ended_by_human");
});

const limit: JevLimitEvent = {
  kind: "limit_exceeded", exceeded: ["stateChars"], choiceFields: [],
  size: { stateChars: 40_001, questions: 1, maxChoices: 2, bodyBytes: 40_100 },
};

for (const [kind, fault] of [
  ["limit_paused", new TurnLimitExceeded(limit)],
  ["deterministic_fault", new DeterministicTurnError("invalid_options")],
] as const) {
  test(kind + " waits without auto-retry and resumes the saved stage exactly once", async () => {
    const f = setup("repair-first", {}, 3);
    let repaired = false;
    let calls = 0;
    f.ports.plan_details = async ({ callCache }) => {
      if (callCache.get("page-one") === undefined) {
        calls++;
        callCache.set("page-one", { choice: "first" });
      }
      if (!repaired) throw fault;
      return callCache.get("page-one")!;
    };
    const target = {
      status: () => f.store.read().status,
      recoveryKind: () => f.store.read().recoveryKind,
      resume: f.session.resume,
    };
    const runner = createAutoRecoveryRunner(target, { schedule() { return assert.fail("a deterministic fault scheduled a retry"); } });
    await runner.resume();
    const paused = f.store.read();
    assert.equal(paused.status, "awaiting_recovery");
    assert.equal(paused.recoveryKind, kind);
    assert.equal(paused.turns[0].recoveryKind, kind);
    assert.equal(paused.turns[0].recoveryStage, "plan_details");
    assert.equal(paused.turns[0].attempts.plan_details, 1);
    assert.equal(paused.turns[0].results.plan, 1);
    if (kind === "limit_paused") assert.deepEqual(paused.turns[0].limit, limit);
    repaired = true;
    await Promise.all([runner.resume(), runner.resume()]);
    const completed = f.store.read();
    assert.equal(calls, 1);
    assert.equal(f.calls.plan, 1);
    assert.equal(completed.recoveryKind, undefined);
    assert.equal(completed.publications.length, 1);
    assert.deepEqual(completed.publications[0].planDetails, { choice: "first" });
    assert.equal(completed.turns[0].callCache, undefined);
  });
}

test("end preserves the limit event and the stage where recovery began", async () => {
  const f = setup("repair-first", { plan: async () => { throw new TurnLimitExceeded(limit); } });
  await f.session.resume();
  f.session.end();
  const s = f.store.read();
  assert.equal(s.status, "ended_by_human");
  assert.equal(s.summary.endedDuringRecovery, true);
  assert.equal(s.turns[0].recoveryStage, "plan");
  assert.deepEqual(s.turns[0].limit, limit);
});

test("legacy migration preserves prior publications, evidence and successful stages", async () => {
  const f = setup();
  await f.session.resume();
  f.session.submit("b", 2, "次");
  f.ports.plan_details = async () => { throw new TurnLimitExceeded(limit); };
  await f.session.resume();
  f.store.transact(s => {
    Object.assign(s, { status: "limit_exceeded" });
    delete s.recoveryKind;
    delete s.turns[1].recoveryKind;
    delete s.turns[1].recoveryStage;
  });
  const old = f.store.read();
  migrateLegacyLimitExceededSession(f.store);
  const migrated = f.store.read();
  assert.equal(migrated.status, "awaiting_recovery");
  assert.equal(migrated.recoveryKind, "limit_paused");
  assert.deepEqual(migrated.turns[1].results, old.turns[1].results);
  assert.deepEqual(migrated.turns[1].limit, limit);
  assert.deepEqual(migrated.publications, old.publications);
  migrateLegacyLimitExceededSession(f.store);
  assert.deepEqual(f.store.read(), migrated);
  f.ports.plan_details = async () => ({});
  await f.restore().resume();
  assert.equal(f.store.read().publications.length, 2);
  assert.equal(f.calls.plan, 2);
});

for (const configured of [undefined, 4_000]) {
  test("human input boundary is measured in UTF-16 units: " + (configured ?? 2_000), async () => {
    const f = setup("repair-first", {}, 1, configured);
    await f.session.resume();
    await f.session.resume();
    const before = f.store.read();
    const allowed = "🐦".repeat((configured ?? 2_000) / 2);
    assert.equal(f.session.submit("b", 2, allowed + "字"), "rejected");
    assert.deepEqual(f.store.read(), before);
    assert.equal(f.session.submit("b", 2, allowed), "accepted");
    await f.session.resume();
    assert.equal(f.store.read().publications.length, 2);
  });
}

for (const stage of ["extract_units", "prestage", "plan", "plan_details", "generation"] as const) {
  test(stage + " retries null and undefined results without checkpointing either", async () => {
    const responses = [null, undefined];
    const f = setup("repair-first", {}, 2);
    // Inject invalid runtime responses across the typed adapter boundary.
    f.ports[stage] = async () => responses.shift() as never;
    await f.session.resume();
    const state = f.store.read();
    assert.equal(state.status, "awaiting_recovery");
    assert.equal(state.turns[0].stage, stage);
    assert.equal(state.turns[0].attempts[stage], 2);
    assert.equal(Object.hasOwn(state.turns[0].results, stage), false);
    assert.equal(state.publications.length, 0);

    if (stage === "generation") f.ports.generation = async () => f.generated;
    else f.ports[stage] = async () => ({});
    await f.session.resume();
    const recovered = f.store.read();
    assert.equal(recovered.publications.length, 1);
    if (stage !== "generation") assert.deepEqual(recovered.turns[0].results[stage], {});
  });
}

test("empty and image-bearing outputs stay private until generation succeeds", async () => {
  const f = setup("repair-first");
  f.ports.ownImageBody = "private-image";
  for (const text of [" ", "private-image"]) {
    f.ports.generation = async () => ({ ...f.generated, text });
    await f.session.resume();
    assert.equal(f.store.read().status, "awaiting_recovery");
    assert.equal(f.store.read().publications.length, 0);
  }
  f.ports.generation = async () => { throw Error("disconnected"); };
  await f.session.resume();
  assert.equal(f.store.read().turns[0].leakRegenerationCount, 1);
  f.session.end();
  assert.equal(f.store.read().summary.endedDuringRecovery, true);
});

test("late online success after explicit end cannot revise the record", async () => {
  const late = deferred<{}>();
  const f = setup("repair-first", { extractPublished: () => late.promise });
  await f.session.resume();
  f.session.end();
  const snapshot = f.store.read();
  late.resolve({});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.store.read(), snapshot);
});

test("a following human message preserves a pending successful assessment", async () => {
  const late = deferred<{}>();
  const f = setup("repair-first", { extractPublished: () => late.promise });
  await f.session.resume();
  assert.equal(f.session.submit("b", 2, "続き"), "accepted");
  const work = f.session.resume();
  f.ports.plan = async ctx => {
    assert.equal(ctx.previous?.status, "ok");
    return 2;
  };
  late.resolve({ qa: [] });
  await work;
  assert.equal(f.store.read().publications.length, 2);
  assert.equal(f.store.read().online[1].attempts, 1);
});

test("restoring while generation is in flight fences the previous executor", async () => {
  const entered = deferred<void>();
  const late = deferred<void>();
  const f = setup();
  f.ports.generation = async () => { entered.resolve(); await late.promise; return { ...f.generated, text: "旧" }; };
  const old = f.session.resume();
  await entered.promise;
  f.ports.generation = async () => f.generated;
  await f.restore().resume();
  late.resolve();
  await old;
  const s = f.store.read();
  assert.deepEqual(s.publications.map(p => p.text), [f.generated.text]);
  assert.equal(f.calls.plan, 1);
});

test("disk reopen retains checkpoints and the first matching display acknowledgement", async t => {
  const dir = mkdtempSync(join(tmpdir(), "v36-turn-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.json");
  const f = setup();
  const store = openLocalTurnStore(path, "repair-first");
  const open = () => createTurnExecutor(openLocalTurnStore(path, "repair-first"), f.ports, {
    maxAttempts: 1, attemptTimeoutMs: 1000, retryWindowMs: 1000, onlineTimeoutMs: 1000, onlineMaxAttempts: 1, backoffMs: 1,
  });
  open().submit("saved", 1, "人");
  const generated = f.ports.generation;
  f.ports.generation = async () => { throw Error("offline"); };
  await open().resume();
  assert.equal(store.read().status, "awaiting_recovery");
  f.ports.generation = generated;
  await open().resume();
  await open().resume();
  const checkpoint = store.read().turns[0];
  const displayedAt = checkpoint.publishedAt! + 4;
  assert.equal(checkpoint.participantWaitMs, null);
  const session = open();
  session.recordDisplayed(1, 99, displayedAt);
  assert.equal(store.read().turns[0].displayedAt, null);
  session.recordDisplayed(1, 2, displayedAt);
  session.recordDisplayed(1, 2, displayedAt + 100);
  assert.equal(store.read().turns[0].participantWaitMs, displayedAt - checkpoint.submittedAt);
  assert.equal(f.calls.plan, 1);
});

test("an explicit port limit outcome pauses before generation result validation", async () => {
  const f = setup("repair-first", { generation: async () => ({ status: "limit_exceeded" }) as never }, 3);
  await f.session.resume();
  const s = f.store.read();
  assert.equal(s.status, "awaiting_recovery");
  assert.equal(s.recoveryKind, "limit_paused");
  assert.equal(s.turns[0].attempts.generation, 1);
  assert.equal(s.publications.length, 0);
});
