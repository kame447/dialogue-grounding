import assert from "node:assert/strict";
import test from "node:test";
import type { ObservationMemo } from "../dialogue-model/runtime/observation/contract.ts";
import { buildReobservationMessages } from "../dialogue-model/runtime/observation/observe.ts";
import { buildPerceptualReobservationMessages, PERCEPTUAL_REOBSERVATION_USE } from "../dialogue-model/runtime/observation/perceptual-reobservation.ts";
import { createWorkerTerraObserver } from "../dialogue-model/runtime/observation/worker-terra-observer.ts";
import type { OwnRotationMemory } from "../dialogue-model/runtime/stimuli/rotation-memory-shape.ts";
import { validateParticipantModelPin } from "../dialogue-model/runtime/v2/participant-model-pin.ts";
import type { RunUptake, UptakeUpdate } from "../dialogue-model/runtime/v26/contract.ts";
import { V28_MEMORY_VERSION, V28_PARTICIPANT_PROFILE, V28_RUNTIME_VERSION, V28_STATE_VERSION, V29_GENERATION_VERSION,
  V29_PARTICIPANT_PROFILE, V29_RUNTIME_VERSION } from "../dialogue-model/runtime/v26/contract.ts";
import { buildGenerationContext } from "../dialogue-model/runtime/v26/memo-view.ts";
import { applyUptake, createV26Memory, validateV26Memory } from "../dialogue-model/runtime/v26/memory.ts";
import { hasUnifiedJudgment, isV29Runtime, v26ProfileVersions } from "../dialogue-model/runtime/v26/profile.ts";
import { buildReobservationNeedQuestion } from "../dialogue-model/runtime/v26/reobservation-need.ts";
import { buildTerraGenerationMessages } from "../dialogue-model/runtime/v26/terra-generation.ts";
import { buildTerraMemo } from "../dialogue-model/runtime/v26/terra-memo.ts";
import { runUptake } from "../dialogue-model/runtime/v26/uptake.ts";
import { anchors, claim, generation, observationMemo, ownImage, slots } from "./support/v26-scenarios/fixtures.ts";
import type { Scenario } from "./support/v26-scenarios/fixtures.ts";
import { scriptedChat } from "./support/v26-scenarios/provisional.ts";
import { replayScenario } from "./support/v26-scenarios/replay.ts";
import type { ReplayedTurn } from "./support/v26-scenarios/replay.ts";
import { rotationMemoAdapter } from "./support/v26-scenarios/role-history.ts";
import type { ReplayTransport } from "./support/v26-scenarios/transport.ts";

// Synthetic material only: the shared three-figure fixture whose first figure carries a rotation memory with a square "head" region.
const rotation: OwnRotationMemory = {
  regions: [
    { id: "P1", shapeName: "正方形", areaPercent: 25, at: "右上寄り", adjacent: ["P2"] },
    { id: "P2", shapeName: "直角三角形", areaPercent: 75, at: "下寄り", tip: "上", adjacent: ["P1"] },
  ],
  current: { whole: [{ noun: "首の長い動物", posture: "立った姿", direction: "右上", roles: { P1: "頭", P2: "胴" } }], parts: {} },
  turned: [{ rel: 90, whole: [], parts: {} }, { rel: 180, whole: [], parts: {} }, { rel: 270, whole: [], parts: {} }],
  wholeAnywhere: true,
};
const memo: ObservationMemo = structuredClone(observationMemo);
(memo.figures[0] as ObservationMemo["figures"][number] & { rotation?: OwnRotationMemory }).rotation = rotation;
const [a] = slots;
const memory = createV26Memory({ slots, observationMemo: memo, version: V28_MEMORY_VERSION });
const input: Parameters<RunUptake>[1] = {
  latestHuman: [{ turn: 2, speaker: "human", text: "頭は正方形に見えますか？" }],
  recent: [{ turn: 1, speaker: "ai", text: "首が長い動物に見えます。" }],
  rotationMemory: memo, memory, slots, aiTurn: 3,
};
const update: UptakeUpdate = { figureId: a, noun: "頭が四角い動物", description: "P1を頭と見る。",
  fits: ["右上のP1が正方形。"], misfits: [], relation: "also_fits", triggerTurn: 2 };
const options = { timeoutMs: 1000 };
const pin = validateParticipantModelPin({ schemaVersion: "participant_model_pin_v3", terraModelId: "gpt-6.1-terra-2026-11-01",
  jevModelId: "typesafe/jev-1.14-20261014" });
const PERCEPTUAL_UPTAKE = /図形は一色で塗った影絵です。領域（regions）は、その輪郭の出っ張りや折れ目から見分けた部分で/u;
const PERCEPTUAL_GENERATION = /その形や大きさは自分の見え方として答えてかまいません/u;
const EARLIER_LINE_SENTENCE = "分割された領域の内部境界を、画像に見える線として扱わないでください。";
const EARLIER_TERRA_CLAUSE = "補助上の分け方を画像に見える境界とせず、";
const systemOf = (body: string) => (JSON.parse(body) as { messages: { role: string; content: string }[] }).messages[0].content;

test("v29 registers its own profile, runtime and generation versions on v28's state, memory and strategy policy", () => {
  assert.deepEqual(v26ProfileVersions(V29_PARTICIPANT_PROFILE), { runtimeVersion: V29_RUNTIME_VERSION,
    generationVersion: V29_GENERATION_VERSION, strategyPolicy: v26ProfileVersions(V28_PARTICIPANT_PROFILE).strategyPolicy,
    stateVersion: V28_STATE_VERSION, memoryVersion: V28_MEMORY_VERSION });
  assert.equal(isV29Runtime(V29_RUNTIME_VERSION), true);
  assert.equal(isV29Runtime(V28_RUNTIME_VERSION), false);
  assert.equal(hasUnifiedJudgment(V28_RUNTIME_VERSION), true);
  assert.equal(hasUnifiedJudgment(V29_RUNTIME_VERSION), true);
});

test("the v29 uptake reads the regions perceptually and keeps an empty misfits list; without the v29 flag the earlier request stays", async () => {
  const sent: string[] = [];
  const client = (reply: object): Parameters<RunUptake>[0] => ({ async complete(messages) {
    sent.push(messages[0].content as string);
    return { text: JSON.stringify(reply) };
  } });
  const perceptual = await runUptake(client({ status: "ok", updates: [update], undecidable: [] }), { ...input, perceptualParts: true }, options);
  assert.equal(perceptual.status, "ok");
  assert.match(sent[0], PERCEPTUAL_UPTAKE);
  // Written out in full: the sentences that required a misfit and that named internal lines are gone, not left beside the new ones.
  assert.ok(!sent[0].includes("どちらも合う点と合わない点を一つ以上書いてください。"));
  assert.ok(!sent[0].includes(EARLIER_LINE_SENTENCE));
  assert.doesNotMatch(sent[0], /境界|実線|内部線/u);
  assert.match(sent[0], /合わない点は、相手が述べた特徴と領域の値や輪郭が実際に違うときだけ書き、なければ空の配列にしてください。/u);
  assert.match(sent[0], /自分の画像の輪郭を見直せば決まるものだけを undecidable に入れてください（updates の根拠にはしません）。輪郭を見直しても決まらない点は、どこにも書きません。/u);
  assert.match(sent[0], /上の説明で仮説としているのは見立て（whole・parts）で、regions の値は含みません。/u);
  assert.match(sent[0], /初めて出た名詞での命名は、新しい見立てとして検討してください。/u);
  const next = applyUptake(memory, perceptual, 3);
  assert.ok(next.own.some(entry => entry.noun === update.noun && entry.misfits.length === 0));
  assert.doesNotThrow(() => validateV26Memory(next, slots, V28_MEMORY_VERSION));
  // A reading that does not fit still has to say why.
  assert.equal((await runUptake(client({ status: "ok", updates: [{ ...update, relation: "does_not_fit", fits: [] }], undecidable: [] }),
    { ...input, perceptualParts: true }, options)).status, "failed");
  // v28 (no flag) keeps its request and still requires a misfit.
  assert.equal((await runUptake(client({ status: "ok", updates: [update], undecidable: [] }), input, options)).status, "failed");
  assert.ok(sent.at(-1)!.includes(EARLIER_LINE_SENTENCE));
  assert.doesNotMatch(sent.at(-1)!, PERCEPTUAL_UPTAKE);
});

test("Terra's v29 memo shows the perceived parts and says a part may look square without a drawn line", () => {
  const context = buildGenerationContext({ events: input.latestHuman, memory, agreedNames: {}, observationMemo: memo, canPropose: [], aiTurn: 3 });
  const terraMessages = (observation?: ObservationMemo) => {
    const projected = buildTerraMemo({ events: input.latestHuman, memory, figures: context.memo.figures, canPropose: [], aiTurn: 3,
      ...(observation ? { observationMemo: observation } : {}) });
    return buildTerraGenerationMessages({ figureCount: slots.length, publicTurns: projected.publicTurns, memo: projected.memo,
      handlings: [], agreements: [], retractions: [], close: null });
  };
  const messages = terraMessages(memo);
  assert.match(messages[0].content, PERCEPTUAL_GENERATION);
  assert.ok(!messages[0].content.includes(EARLIER_TERRA_CLAUSE));
  // No instruction about voicing a disagreement: the turn directive keeps the weight it had (the bypass condition's hold and carry).
  assert.doesNotMatch(messages[0].content, /違うなら|異なる点を/u);
  assert.match(messages.at(-1)!.content, /\n部分：P1：右上寄りの正方形/u);
  assert.match(messages.at(-1)!.content, /接する部分：P2/u);
  // Without the v29 memo (v27 / v28) Terra keeps the earlier instructions and shape line.
  const earlier = terraMessages();
  assert.doesNotMatch(earlier[0].content, PERCEPTUAL_GENERATION);
  assert.ok(earlier[0].content.includes(EARLIER_TERRA_CLAUSE));
  assert.match(earlier.at(-1)!.content, /形：補助メモ上の分け方では/u);
  // Apart from the one common line, v29 and v28 send the same instruction messages.
  assert.deepEqual(messages[0].content.split("\n").filter(line => !PERCEPTUAL_GENERATION.test(line)),
    earlier[0].content.split("\n").filter(line => !line.includes(EARLIER_TERRA_CLAUSE)));
});

test("the v29 re-observation need question skips what the memo values answer and inner-line-only points, and keeps outline points", () => {
  const candidate = [{ figureId: a, point: "頭の見え方を確認する" }];
  const perceptual = buildReobservationNeedQuestion(candidate, slots, true)!.prompt;
  assert.match(perceptual, /メモの値だけで答えられる候補と、内側の線の有無だけを問う候補は選ばないでください（相手が内側の線そのものを尋ねているときは選べます）。/u);
  assert.match(perceptual, /輪郭の見え方（長さの比、角の鋭さ、出っ張り方など）を問う候補は、画像で確かめられる点です。/u);
  assert.doesNotMatch(buildReobservationNeedQuestion(candidate, slots)!.prompt, /影絵|内側の線/u);
});

test("the worker observer sends the perceptual request only for a v29 re-observation and the earlier bytes otherwise", async () => {
  const sent: unknown[] = [];
  const observer = createWorkerTerraObserver({ modelPin: pin, own: { ownImage, ownAnchors: anchors }, now: () => new Date(memo.observedAt),
    async visual(payload) {
      sent.push(payload.messages);
      const figureId = (JSON.parse((payload.messages[1] as { content: string }).content) as { figureIds: string[] }).figureIds[0];
      return { status: 200, data: { model: pin.terraModelId, choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
        figures: [{ figureId, supports: ["右上の部分は正方形に見える。"], contradicts: [], unknown: [] }] }) } }] } };
    } });
  const target = { ownImage, ownAnchors: anchors, memo, figureIds: [a],
    issue: { aspect: "construal" as const, question: "頭が正方形に見えるか", partnerConstrual: null } };
  const earlier = await observer.reobserve(target);
  const perceptual = await observer.reobserve({ ...target, perceptualParts: true });
  assert.deepEqual(sent[0], buildReobservationMessages(target));
  assert.deepEqual(sent[1], buildPerceptualReobservationMessages(target));
  assert.notDeepEqual(sent[1], sent[0]);
  assert.deepEqual(perceptual.figures, earlier.figures);
  const [system, context] = sent[1] as { content: string }[];
  assert.ok(system.content.endsWith("\n" + PERCEPTUAL_REOBSERVATION_USE));
  const state = JSON.parse(context.content);
  assert.match(state.figures[0].rotation.regions[0], /^P1 右上寄りの正方形/u);
  assert.match(state.figures[0].rotation.current.whole[0], /P1 頭/u);
  assert.deepEqual(state.figures.map((row: { id: string }) => row.id), [a]);
  // A figure without a rotation memory keeps the earlier request even on a v29 turn.
  const plain = { ...target, memo: observationMemo, figureIds: [slots[1]] };
  await observer.reobserve({ ...plain, perceptualParts: true });
  assert.deepEqual(sent[2], buildReobservationMessages(plain));
});

// ---- the production turn path (createV26TurnRuntime) with the production worker observer ----

const question = "頭の部分は正方形に見えますか？";
const answer = "頭は四角く見えます。";
const workerObserver = (transport: ReplayTransport) => createWorkerTerraObserver({ modelPin: pin, own: { ownImage, ownAnchors: anchors },
  now: () => new Date(memo.observedAt), async visual(payload) {
    const text = await transport.send("terra", "observation_targeted", JSON.stringify(payload), () => JSON.stringify({
      figures: [{ figureId: a, supports: ["右上に突き出た部分は正方形に見える。"], contradicts: [], unknown: [] }] }));
    return { status: 200, data: { model: pin.terraModelId, choices: [{ finish_reason: "stop", message: { content: text } }] } };
  } });
const headQuestion = (misfits: readonly string[]): Scenario => ({ id: "perceptual-head-question", turns: [{
  human: [question], claims: [claim(question, "part", [a], "ask")], reobservation: "ok",
  uptake: humanTurn => ({ status: "ok", updates: [{ ...update, misfits, triggerTurn: humanTurn }],
    undecidable: [{ figureId: a, point: "右上の部分の外形が正方形に見えるか" }] }),
  generated: generation(answer),
}, {
  human: ["なるほど。"], claims: [claim("なるほど。", "part", [a], "acknowledge")], generated: generation("はい。"),
}] });
const published = (turn: ReplayedTurn) => {
  assert.equal(turn.status, "published");
  return turn;
};
const stages = (turn: ReplayedTurn) => turn.requests.map(call => `${call.provider}/${call.phase}`).sort();

test("on the production path v29 sends the perceptual uptake, re-observation and memo in both conditions; v28 keeps its requests", async () => {
  const runs = new Map<string, Awaited<ReturnType<typeof replayScenario>>>();
  for (const runtimeVersion of [V28_RUNTIME_VERSION, V29_RUNTIME_VERSION] as const) {
    runs.set(runtimeVersion, await replayScenario(headQuestion(["尾の側は見ていない。"]),
      rotationMemoAdapter(runtimeVersion, { memo, chat: scriptedChat, observer: workerObserver })));
  }
  for (const [runtimeVersion, turns] of runs) {
    const v29 = runtimeVersion === V29_RUNTIME_VERSION;
    for (const strategy of ["bypass-enabled", "repair-first"] as const) {
      const first = published(turns[0][strategy]);
      const uptake = first.requests.find(call => call.phase === "uptake");
      const observation = first.requests.find(call => call.phase === "observation_targeted");
      const terra = first.requests.find(call => call.phase === "generation");
      assert.ok(uptake && observation && terra);
      assert.equal(PERCEPTUAL_UPTAKE.test(systemOf(uptake.body)), v29);
      assert.equal(systemOf(observation.body).includes(PERCEPTUAL_REOBSERVATION_USE), v29);
      assert.equal(PERCEPTUAL_GENERATION.test(systemOf(terra.body)), v29);
      assert.equal(first.record.reobservation.status, "ok");
      assert.equal(first.record.version, runtimeVersion);
      // No added request: the same stages and counts as v28 (the selective uptake routing of 656c380 was removed).
      assert.deepEqual(stages(first), stages(published(runs.get(V28_RUNTIME_VERSION)![0][strategy])));
    }
  }
});

test("a v29 partner reading with no real misfit is kept and the next turn restores the state that holds it", async () => {
  const turns = await replayScenario(headQuestion([]), rotationMemoAdapter(V29_RUNTIME_VERSION, { memo, chat: scriptedChat, observer: workerObserver }));
  for (const strategy of ["bypass-enabled", "repair-first"] as const) {
    const lens = published(turns[0][strategy]).memory.own.find(entry => entry.source === "partner_reinterpretation");
    assert.ok(lens);
    assert.deepEqual(lens.misfits, []);
    const next = published(turns[1][strategy]);
    assert.equal(next.record.version, V29_RUNTIME_VERSION);
    assert.ok(next.memory.own.some(entry => entry.id === lens.id && entry.misfits.length === 0));
  }
});

test("on a hold turn the v29 turn directive is byte-identical to v28's in both conditions (no new instruction weighs against it)", async () => {
  const difficulty = "今の説明だけだと形が思い浮かびません。";
  const hold = { kind: "understanding_difficulty", figures: [], handling: "hold", ifRefused: "repair_now" } as const;
  const scenario: Scenario = { id: "perceptual-hold", turns: [{
    human: [difficulty], claims: [claim(difficulty, "construal", [], "assert")], humanSignals: ["difficulty"], plan: { trouble: hold },
    generated: generation({ "bypass-enabled": "まだ重ならない感じですね。", "repair-first": "細い帯の端に三角が接しています。" }),
  }] };
  const directives = (turn: ReplayedTurn) => {
    const request = published(turn).requests.find(call => call.phase === "generation");
    assert.ok(request);
    return (JSON.parse(request.body) as { messages: { role: string; content: string }[] }).messages
      .filter(message => message.role === "system" && message.content.startsWith("【この手番の指示】")).map(message => message.content);
  };
  // The pairing helper masks only the S3 generation body; the v27+ role-history body is compared here directly instead.
  const [v28, v29] = await Promise.all(([V28_RUNTIME_VERSION, V29_RUNTIME_VERSION] as const).map(runtimeVersion =>
    replayScenario(scenario, rotationMemoAdapter(runtimeVersion, { memo, chat: scriptedChat, observer: workerObserver }), { assertPair() {} })));
  for (const strategy of ["bypass-enabled", "repair-first"] as const) {
    assert.ok(directives(v28[0][strategy]).length > 0);
    assert.deepEqual(directives(v29[0][strategy]), directives(v28[0][strategy]));
    assert.deepEqual(published(v29[0][strategy]).record.executed, published(v28[0][strategy]).record.executed);
  }
  // The intervention itself still differs between the conditions (hold is replaced only under repair-first).
  assert.notDeepEqual(directives(v29[0]["bypass-enabled"]), directives(v29[0]["repair-first"]));
});
