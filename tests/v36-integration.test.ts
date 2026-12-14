import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PublicTurn } from "../dialogue-model/runtime/v26/contract.ts";
import type { JevChoiceInput } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import { V34_RUNTIME_VERSION } from "../dialogue-model/runtime/jev-strategy-trial/contract.ts";
import { runPostDialogueAnalysis } from "../dialogue-model/runtime/jev-strategy-trial/deferred-split.ts";
import type { TerraGenerationRequest } from "../dialogue-model/runtime/jev-strategy-trial/generation.ts";
import type { PreparedLocalJevStrategyTrial } from "../dialogue-model/runtime/jev-strategy-trial/local-trial.ts";
import type { TrialUpdates } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import { assertJevLimits, jevRequestHash } from "../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts";
import { createTrialMemory } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import { createAutoRecoveryRunner, createV36TurnSessionAdapter } from "../dialogue-model/runtime/jev-strategy-trial/trial-session-adapter.ts";
import { newTurnSession, openLocalTurnStore } from "../dialogue-model/runtime/jev-strategy-trial/turn-session.ts";
import type { SessionState, TurnStore } from "../dialogue-model/runtime/jev-strategy-trial/turn-session.ts";
import type { TrialTurnPorts } from "../dialogue-model/runtime/jev-strategy-trial/turn.ts";
import { rotationMemoryPin } from "../dialogue-model/runtime/stimuli/rotation-memory.ts";
import { compareInputModes, inputComparisonScenes } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/input-modes-compare.ts";
import { LiveStop } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/live-core.ts";
import { anchors, observationMemo, ownImage } from "./support/v26-scenarios/fixtures.ts";

const trial: PreparedLocalJevStrategyTrial = {
  approval: {
    schemaVersion: "v34_local_trial_approval_v1", participantDialogueProfile: "participant_dialogue_v34_jev_strategy_trial",
    runtimeVersion: V34_RUNTIME_VERSION, stateVersion: "dialogue_v34_state_v1", memoryVersion: "v34_memory_v1",
    generationVersion: "terra_generation_v34_jev_strategy_v2", strategyPolicy: "v34_scoped_hold_carry_intervention_v2",
    comparisonProjectionVersion: "v34_comparison_projection_v1", approvedAt: observationMemo.observedAt,
    rotationMemory: rotationMemoryPin(),
    comparisonPin: { version: "tangram_comparison_memory_v1", digest: "fixture", fileSha256: "fixture" },
    comparisonProjectionSha256: "fixture", observationMemoSha256: "fixture", ownAssetsSha256: "fixture",
    syntheticMaterialSha256: "fixture", sha256: "fixture",
    modelPin: { schemaVersion: "participant_model_pin_v3", terraModelId: "gpt-6.1-terra-2026-11-01", jevModelId: "typesafe/jev-1.14-20261014" },
    terraServiceTierPolicy: null, progressMode: "facts_and_judgment",
    timeouts: { localMs: 1000, observationMs: 1000, decisionMs: 1000, generationMs: 1000 },
  },
  own: { ownAnchors: anchors, ownImage },
  observationMemo,
  comparisonIndex: {
    recognition: { guide: "合成比較の資料", figures: {}, pairDifferences: [], differenceTexts: [] },
    groups: [], featureSources: {}, relations: {},
  },
};

function choiceAnswers(request: JevChoiceInput, overrides: Readonly<Record<string, string>> = {}) {
  return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
    const labels = Object.keys(question.criteria);
    const choice = overrides[field] ?? labels[0];
    assert.ok(labels.includes(choice), field + " / " + choice);
    return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
  }));
}

function storeFor(condition: SessionState["condition"]): TurnStore {
  let state = newTurnSession(condition);
  return {
    read: () => structuredClone(state),
    transact(update) {
      const draft = structuredClone(state);
      update(draft);
      state = JSON.parse(JSON.stringify(draft)) as SessionState;
    },
  };
}

function controlledTimer() {
  let pending: (() => void) | undefined;
  const delays: number[] = [];
  function schedule(callback: () => void, delay: number) {
    assert.equal(pending, undefined);
    delays.push(delay);
    pending = callback;
    return () => { pending = undefined; };
  }
  return {
    schedule, delays,
    active: () => !!pending,
    fire() {
      assert.ok(pending);
      const callback = pending;
      pending = undefined;
      callback();
    },
  };
}

type Options = Parameters<typeof createV36TurnSessionAdapter>[3];
function harness(
  ports: Partial<TrialTurnPorts> = {}, options: Partial<Options> = {}, condition: SessionState["condition"] = "repair-first",
) {
  const store = storeFor(condition);
  const clock = controlledTimer();
  const policy = { maxAttempts: 1, backoffMs: 0, retryWindowMs: 1_000, attemptTimeoutMs: 500, onlineTimeoutMs: 40, onlineMaxAttempts: 1 };
  const optionsWithTimer = { task: "図形の呼び名", policy,
    recovery: { initialDelayMs: 5, maxDelayMs: 10, schedule: clock.schedule }, ...options };
  const runtime = createV36TurnSessionAdapter(store, trial, {
    jev: async request => choiceAnswers(request),
    generate: async () => "同じ形ですね。",
    extractPublished: async () => ({}),
    ...ports,
  }, optionsWithTimer);
  return { store, runtime, clock, policy, options: optionsWithTimer };
}

const humanLine = "端は丸く見えますが、幅が違いますか？次の点も確かめます。";
const unitOne = "端は丸く見えますが、幅が違いますか？";
const selectedGap = { new_gap_local_1: "explicit", new_target_local_1: "figures_3", reply_0: "answer" };

for (const timeout of [false, true]) {
  test(`semantic units reach actual Jev planning and Terra (${timeout ? "timeout fallback" : "model spans"})`, async () => {
    const jevStages: string[] = [];
    let seenByTerra: TerraGenerationRequest | undefined;
    let signal: AbortSignal | undefined;
    const previous = createTrialMemory({
      newIssues: [{ id: "old", point: "同じ二候補にある別の点", figures: anchors.slice(0, 2).map(({ id }) => id), evidence: [] }],
    });
    const fixture = harness({
      async extractSemanticUnits(_messages, abort) {
        signal = abort;
        if (timeout) return new Promise(() => {});
        return { units: [
          { start: 0, end: unitOne.length, text: unitOne },
          { start: unitOne.length, end: humanLine.length, text: humanLine.slice(unitOne.length) },
        ] };
      },
      async jev(request, stage) {
        jevStages.push(stage);
        return choiceAnswers(request, stage === "prestage" ? selectedGap : {});
      },
      async generate(request) {
        seenByTerra = request;
        return "幅は今一度見比べましょう。";
      },
    }, { prior: previous, semanticOptions: { timeoutMs: 10, retries: 0 } });
    fixture.runtime.submit("one", 1, humanLine);
    await fixture.runtime.resume();
    const state = fixture.store.read();
    assert.equal(state.status, "idle_human_turn");
    assert.deepEqual(jevStages, ["prestage", "plan", "plan_details"]);
    if (timeout) assert.equal(signal?.aborted, true);
    const checkpoint = state.turns[0].results.prestage as { recognition: {
      evidence: { currentHuman: string[]; quotes: Record<string, { text: string }>; semanticUnits: Array<{ kind: string; source: string }> };
      newIssues: { id: string }[];
    } };
    const facts = checkpoint.recognition.evidence;
    assert.deepEqual(facts.currentHuman.map(id => facts.quotes[id].text),
      [unitOne, humanLine.slice(unitOne.length), humanLine]);
    assert.deepEqual(facts.semanticUnits.map(({ kind, source }) => [kind, source]), [
      ["semantic_unit", timeout ? "fallback_sentence_split" : "terra"],
      ["semantic_unit", timeout ? "fallback_sentence_split" : "terra"],
      ["whole_utterance_guard", timeout ? "fallback_sentence_split" : "terra"],
    ]);
    assert.equal(checkpoint.recognition.newIssues.length, 1, "the earlier issue has the same figures but is distinct");
    assert.ok(seenByTerra);
    assert.equal(seenByTerra.historyWindow, undefined);
    const payload = JSON.parse(String(seenByTerra.messages[2].content));
    assert.equal(payload.直接の返答[0].公開の問い.text, unitOne);
    assert.deepEqual(payload.公開履歴, [{ turn: 1, speaker: "human", text: humanLine }]);
    assert.equal(state.publications[0].execution.attempts.length, 1);
    fixture.runtime.end();
  });
}

for (const condition of ["repair-first", "bypass-enabled"] as const) test(`an oversized Jev state continues and preserves durable evidence (${condition})`, async () => {
  const sent: JevChoiceInput[] = [];
  const prior = createTrialMemory({ newIssues: [{ id: "oversized", point: "側".repeat(41_000), figures: [], evidence: [] }] });
  const original = structuredClone(prior);
  const fixture = harness({ jev: async request => {
    assertJevLimits(request);
    sent.push(request);
    return choiceAnswers(request);
  } }, { prior }, condition);
  fixture.runtime.submit("one", 1, "端が違います。");
  await fixture.runtime.resume();
  const reached = fixture.store.read();
  assert.equal(reached.status, "idle_human_turn");
  assert.equal(reached.recoveryKind, undefined);
  assert.equal(reached.publications.length, 1);
  assert.equal(reached.turns[0].attempts.prestage, 1);
  assert.ok(sent.length > 0);
  assert.ok(sent.some(request => JSON.parse(request.state).inputBudget?.judgmentIncomplete === true));
  assert.deepEqual(prior, original);
  const saved = reached.turns[0].results.prestage as unknown as { prior: typeof prior };
  assert.equal(saved.prior.issues.find(issue => issue.id === "oversized")?.point, original.issues[0].point);
  assert.equal(fixture.clock.active(), false);
  fixture.runtime.end();
  const ended = fixture.store.read();
  assert.equal(ended.status, "ended_by_human");
  assert.equal(ended.summary?.endedDuringRecovery, false);
});

test("a transient and an invalid prestage response retry in place before ordinary Jev planning", async () => {
  const calls: string[] = [];
  let tries = 0;
  const fixture = harness({
    async jev(request, stage) {
      calls.push(stage);
      if (stage === "prestage") {
        tries++;
        if (tries === 1) throw new Error("synthetic disconnect");
        if (tries === 2) return null;
      }
      assert.equal(Object.hasOwn(request.questions, "request_frame"), false);
      return choiceAnswers(request, stage === "prestage" ? selectedGap : {});
    },
  }, { policy: { maxAttempts: 3, backoffMs: 0, retryWindowMs: 1_000, attemptTimeoutMs: 500, onlineTimeoutMs: 40, onlineMaxAttempts: 1 } });
  fixture.runtime.submit("one", 1, humanLine);
  await fixture.runtime.resume();
  assert.equal(fixture.store.read().status, "idle_human_turn");
  assert.deepEqual(calls, ["prestage", "prestage", "prestage", "plan", "plan_details"]);
  assert.deepEqual(fixture.clock.delays, []);
  fixture.runtime.end();
});

test("generation resumes automatically from the saved plan, with the same inputs and history limits in both conditions", async () => {
  const traces: { jev: string[]; history: TerraGenerationRequest["historyWindow"]; delays: number[] }[] = [];
  for (const condition of ["bypass-enabled", "repair-first"] as const) {
    const jev: string[] = [];
    const render: TerraGenerationRequest[] = [];
    const fixture = harness({
      async jev(request, stage) {
        jev.push(JSON.stringify({ stage, request }));
        return choiceAnswers(request, stage === "prestage" ? selectedGap : {});
      },
      async generate(request) {
        render.push(request);
        if (render.length < 3) throw new Error("synthetic generation disconnect");
        return "幅をもう一度確かめましょう。";
      },
    }, {
      historyLimits: { maxMessages: 2, maxChars: 90, recentTurns: 1 },
      seed: [{ turn: 1, speaker: "human", text: "過去の長い説明。".repeat(20) },
        { turn: 2, speaker: "ai", text: "過去の説明を受け取りました。" }],
    }, condition);
    fixture.runtime.submit("one", 1, humanLine);
    await fixture.runtime.resume();
    const waiting = fixture.store.read();
    assert.equal(waiting.status, "awaiting_recovery");
    assert.equal(waiting.turns[0].stage, "generation");
    assert.ok(waiting.turns[0].results.plan);
    assert.ok(waiting.turns[0].results.plan_details);
    assert.throws(() => createV36TurnSessionAdapter(fixture.store, trial, {
      jev: async request => choiceAnswers(request),
    }, fixture.options), /executor_already_owned/);
    assert.deepEqual(fixture.clock.delays, [5]);
    fixture.clock.fire();
    await fixture.runtime.resume();
    assert.equal(fixture.store.read().status, "awaiting_recovery");
    assert.deepEqual(fixture.clock.delays, [5, 10]);
    fixture.clock.fire();
    await fixture.runtime.resume();
    const recovered = fixture.store.read();
    assert.equal(recovered.status, "idle_human_turn");
    assert.equal(recovered.publications.length, 1);
    assert.equal(jev.length, 3);
    assert.deepEqual(render[0], render[1]);
    assert.deepEqual(render[1], render[2]);
    assert.ok(render[0].historyWindow?.omitted.length);
    assert.ok(render[0].historyWindow.chars <= 90);
    assert.ok(render[0].messages.some(message => message.content === humanLine));
    assert.deepEqual(recovered.publications[0].plan, waiting.turns[0].results.plan);
    assert.deepEqual(recovered.publications[0].planDetails, waiting.turns[0].results.plan_details);
    assert.equal(fixture.clock.active(), false);
    traces.push({ jev, history: render[0].historyWindow, delays: fixture.clock.delays });
    fixture.runtime.end();
  }
  assert.deepEqual(traces[0], traces[1]);
});

test("the local store cannot acquire two executors through different paths", t => {
  const scratch = mkdtempSync(join(tmpdir(), "v36-executor-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const alias = join(scratch, "alias");
  symlinkSync(scratch, alias, "dir");
  const one = openLocalTurnStore(join(scratch, "session.json"), "repair-first");
  const two = openLocalTurnStore(join(alias, "session.json"), "repair-first");
  const policy = { maxAttempts: 1, backoffMs: 0, retryWindowMs: 1_000, attemptTimeoutMs: 500, onlineTimeoutMs: 40, onlineMaxAttempts: 1 };
  const ports: TrialTurnPorts = { jev: async request => choiceAnswers(request) };
  const adapter = createV36TurnSessionAdapter(one, trial, ports, { task: "図形の呼び名", policy });
  assert.throws(() => createV36TurnSessionAdapter(two, trial, ports, { task: "図形の呼び名", policy }), /executor_already_owned/);
  adapter.end();
  assert.equal(two.read().status, "ended_by_human");
});

test("explicit end cancels the scheduled recovery without another generation attempt", async () => {
  const fixture = harness({ generate: async () => { throw new Error("synthetic disconnect"); } });
  fixture.runtime.submit("one", 1, humanLine);
  await fixture.runtime.resume();
  assert.equal(fixture.clock.active(), true);
  fixture.runtime.end();
  assert.equal(fixture.clock.active(), false);
  await fixture.runtime.resume();
  const ended = fixture.store.read();
  assert.equal(ended.status, "ended_by_human");
  assert.equal(ended.turns[0].attempts.generation, 1);
  assert.ok(ended.summary.endedDuringRecovery);
});

test("publication unlocks the next input before online timeout and analysis runs independently after end", async () => {
  const aiLine = "肩は丸いですが、下の端は角ばっています。";
  let settleLate!: (value: { quotes: [] }) => void;
  const pending = new Promise<{ quotes: [] }>(resolve => { settleLate = resolve; });
  let extractorSignal: AbortSignal | undefined;
  const previousAiTexts: string[] = [];
  const fixture = harness({
    async extractPublished(material, published, { signal }) {
      assert.equal(material.publicTurns.at(-1)?.text, published.text);
      if (published.turn === 2) {
        extractorSignal = signal;
        return pending;
      }
      return { quotes: "bad-structure" } as never;
    },
    async jev(request, stage) {
      if (stage === "prestage") {
        const state = JSON.parse(request.state);
        if (state.latestAi) previousAiTexts.push(state.evidence.quotes[state.latestAi].text);
      }
      return choiceAnswers(request);
    },
    generate: async () => aiLine,
  }, { policy: { maxAttempts: 1, backoffMs: 0, retryWindowMs: 1_000, attemptTimeoutMs: 500, onlineTimeoutMs: 60, onlineMaxAttempts: 1 } });
  fixture.runtime.submit("one", 1, "肩の形はどうですか？");
  await fixture.runtime.resume();
  const shown = fixture.store.read();
  assert.equal(shown.status, "idle_human_turn");
  assert.equal(shown.publications[0].text, aiLine);
  assert.equal(shown.online[1].status, "queued");
  fixture.runtime.recordDisplayed(1, shown.publications[0].historyVersion);
  assert.equal(fixture.runtime.submit("two", 2, "その端の話を続けましょう。"), "accepted");
  await fixture.runtime.resume();
  const state = fixture.store.read();
  assert.equal(state.publications.length, 2);
  assert.equal(state.online[1].status, "unassessed");
  assert.equal(extractorSignal?.aborted, true);
  assert.deepEqual(previousAiTexts, [aiLine]);
  settleLate({ quotes: [] });
  await fixture.runtime.resume();
  assert.equal(fixture.store.read().online[1].status, "unassessed");
  assert.equal(fixture.store.read().online[2].status, "unassessed");
  assert.throws(() => fixture.runtime.queueAnalysis(), /dialogue_in_progress/);
  fixture.runtime.end();
  const beforeAnalysis = fixture.store.read();
  const analysis = await runPostDialogueAnalysis(fixture.runtime.queueAnalysis(), async publications => ({
    texts: publications.map(({ text }) => text),
  }));
  assert.equal(analysis.status, "ok");
  if (analysis.status === "ok") assert.deepEqual(analysis.result, { texts: [aiLine, aiLine] });
  assert.deepEqual(fixture.store.read(), beforeAnalysis);
});

test("the input-mode comparison returns completed rows when a later live transport stops", async () => {
  let calls = 0;
  const report = await compareInputModes(inputComparisonScenes().slice(0, 1), async ({ request }) => {
    if (++calls === 2) throw new LiveStop("fixture_stop");
    return { answers: choiceAnswers(request), costUsd: 0 };
  }, error => error instanceof LiveStop ? error.message : null);
  assert.equal(report.partial, true);
  assert.equal(report.stopReason, "live_run_stopped:fixture_stop");
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].scene, "stall-consult");
  assert.equal(report.rows[0].mode, "full");
});

function waitingFixture(count: number) {
  const seed: PublicTurn[] = [];
  const add = (speaker: PublicTurn["speaker"], text: string) => {
    const turn = seed.length + 1;
    seed.push({ turn, speaker, text });
    const id = `q_${turn}_0_${text.length}` as const;
    return { turn, id, text };
  };
  const newIssues: NonNullable<TrialUpdates["newIssues"]>[number][] = [];
  const attempts: NonNullable<TrialUpdates["attempts"]>[number][] = [];
  const expected = new Map<string, { anchor: ReturnType<typeof add>; departure?: ReturnType<typeof add> }>();
  for (let index = 0; index < count; index++) {
    const id = `waiting_${index}`;
    const point = `輪郭の${index + 1}番目の角と隣の辺`;
    const anchor = add("human", `${point}が違うようです。同じ向きで比べましょう。`);
    const a = add("ai", "短い辺から順に角の向きを確かめましょう。");
    const h = add("human", "私の図形の角からは、短くて斜めの辺が続きます。");
    const a2 = add("ai", "私の図形で比較すると、そこには長い辺があります。");
    const carried = index < 5;
    const last = add("ai", carried ? `${point}は未決のまま置き、別の図形に移りましょう。` : "向きをそろえて、その角の先から見てみましょう。");
    newIssues.push({ id, point, figures: [anchors[0].id], evidence: [anchor.id, a.id, h.id, a2.id, ...(carried ? [] : [last.id])],
      gap: { origin: "explicit", quoteId: anchor.id, aspect: "contrast" } });
    [a, h, a2].forEach(({ turn, id: evidence }, offset) => attempts.push({
      issueId: id, attempt: { id: `${id}_${offset}`, kind: "repair_now", turn, evidence: [evidence] },
    }));
    const fourth = { id: `${id}_3`, turn: last.turn, evidence: [carried ? anchor.id : last.id] };
    attempts.push({ issueId: id, attempt: carried
      ? { ...fourth, kind: "carry", origin: { kind: "ai" }, destination: { kind: "figure", figureId: anchors[1].id } }
      : { ...fourth, kind: "repair_now" } });
    expected.set(id, { anchor, ...(carried && { departure: last }) });
  }
  const settled = add("human", "向きが一致しました。");
  const lastAi = add("ai", "この点は解決しましたね。");
  newIssues.push({ id: "settled", point: "向きの確認", figures: [anchors[1].id], evidence: [settled.id] });
  const prior = createTrialMemory({ newIssues, attempts, resolutions: [{
    issueId: "settled", resolution: { turn: lastAi.turn, evidence: [settled.id] },
  }] });
  return { seed, prior, expected };
}

test("local v36 retains successful Jev pages across a transient plan retry", async () => {
  const { seed, prior } = waitingFixture(70);
  const planSends: string[] = [];
  let failed = false;
  const fixture = harness({ async jev(request, stage) {
    if (stage !== "plan") return choiceAnswers(request);
    planSends.push(jevRequestHash(request));
    if (!failed && planSends.length === 3) {
      failed = true;
      throw new Error("request_failed");
    }
    return choiceAnswers(request);
  } }, { seed, prior });
  fixture.runtime.submit("cache", 1, "その点は分かりました。");
  await fixture.runtime.resume();
  const failedTurn = fixture.store.read();
  assert.equal(failedTurn.recoveryKind, "transient_fault");
  assert.equal(failedTurn.turns[0].recoveryStage, "plan");
  assert.equal(planSends.length, 3);
  assert.ok(failedTurn.turns[0].callCache?.[planSends[0]] && failedTurn.turns[0].callCache?.[planSends[1]]);
  fixture.clock.fire();
  await fixture.runtime.resume();
  assert.equal(planSends[3], planSends[2]);
  assert.equal(planSends.slice(3).includes(planSends[0]), false);
  assert.equal(planSends.slice(3).includes(planSends[1]), false);
  const published = fixture.store.read();
  assert.equal(published.publications.length, 1);
  assert.equal(published.turns[0].callCache, undefined);
  fixture.runtime.end();
});

for (const count of [1, 50, 70]) {
  test(`v36 adapter uses the same adopted input mode in both conditions for ${count} waiting issues`, async () => {
    const { seed, prior, expected } = waitingFixture(count);
    const calls: string[][] = [];
    for (const condition of ["bypass-enabled", "repair-first"] as const) {
      const requests: JevChoiceInput[] = [];
      let routeCalls = 0;
      let detailCalls = 0;
      const seen = new Set<string>();
      const paged = count > 50;
      const fixture = harness({
        async jev(request, stage) {
          assertJevLimits(request);
          requests.push(request);
          if (stage === "plan_details") detailCalls++;
          if (stage !== "plan") return choiceAnswers(request);
          routeCalls++;
          const state = JSON.parse(request.state);
          for (const { id } of state.subjects as Array<{ id: string }>) {
            const original = expected.get(id)!;
            const fact = state.progress.issueFacts.find((row: { issue: { id: string } }) => row.issue.id === id);
            assert.ok(fact);
            assert.equal(state.evidence.quotes[original.anchor.id].text, original.anchor.text);
            if (original.departure) assert.equal(state.evidence.quotes[original.departure.id].text, original.departure.text);
            assert.equal(fact.trial.attemptCounts.total, 4);
            assert.equal(state.onIssues.find((row: { id: string }) => row.id === id).aiHoldUsed, false);
            if (!paged) {
              assert.deepEqual(fact.quoteIds, [original.anchor.id]);
              assert.deepEqual(fact.trial.lastDeparture, original.departure && {
                id: `${id}_3`, action: "carry", turn: original.departure.turn, source: id,
                destination: { kind: "figure", figureId: anchors[1].id }, origin: "ai", quoteId: original.departure.id,
              });
            }
            seen.add(id);
          }
          const destination = Object.entries(request.questions.revisit_destination?.criteria ?? {}).find(([, value]) =>
            value.includes("論点 waiting_0 "))?.[0];
          return choiceAnswers(request, {
            ...(request.questions.turn_plan && { turn_plan: "revisit" }),
            ...(destination && { revisit_destination: destination }),
          });
        },
      }, { seed, prior }, condition);
      fixture.runtime.submit("one", 1, "はい、そこは分かりました。");
      await fixture.runtime.resume();
      const status = fixture.store.read();
      assert.equal(status.status, "idle_human_turn", JSON.stringify({
        stage: status.turns[0].stage, limit: status.turns[0].limit, sent: requests.length,
      }));
      const record = status.turns[0];
      assert.equal(record.planInputMode, paged ? "paged_full" : "compact_with_evidence");
      assert.equal(status.publications[0].planInputMode, record.planInputMode);
      assert.equal(status.publications[0].planPageCount, record.planPageCount);
      if (paged) {
        assert.ok(routeCalls > 1 && detailCalls > 1);
        assert.equal(record.planPageCount, routeCalls - 1 + detailCalls);
      } else {
        assert.equal(routeCalls, 1);
        assert.equal(detailCalls, 1);
        assert.equal(record.planPageCount, 0);
      }
      assert.deepEqual(seen, new Set(expected.keys()), "every waiting issue was assessed with both quotes");
      const projection = status.publications[0].projection as { execution: { root: unknown; issues: unknown[] } };
      assert.deepEqual(projection.execution.root, { kind: "revisit", destination: { kind: "issue", issueId: "waiting_0" } });
      assert.equal(projection.execution.issues.length, count - 1);
      calls.push(requests.map(request => JSON.stringify(request)));
      fixture.runtime.end();
    }
    assert.deepEqual(calls[0], calls[1]);
  });
}

test("the recovery runner schedules another resume after the executor rejects during processing", async () => {
  const clock = controlledTimer();
  let count = 0;
  let status: SessionState["status"] = "processing_ai_turn";
  const runner = createAutoRecoveryRunner({
    status: () => status,
    async resume() {
      if (++count < 3) throw new Error("synthetic store interruption");
      status = "idle_human_turn";
    },
  }, { initialDelayMs: 4, maxDelayMs: 8, schedule: clock.schedule });
  await assert.rejects(runner.resume(), /synthetic store interruption/);
  assert.deepEqual(clock.delays, [4]);
  clock.fire();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(clock.delays, [4, 8]);
  clock.fire();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(status, "idle_human_turn");
  assert.equal(count, 3);
  assert.equal(clock.active(), false);
});
