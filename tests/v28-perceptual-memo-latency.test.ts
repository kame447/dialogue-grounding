import assert from "node:assert/strict";
import test from "node:test";
import type { OwnRotationMemory } from "../dialogue-model/runtime/stimuli/rotation-memory-shape.ts";
import type { PlanTransport, RunUptake, UptakeUpdate } from "../dialogue-model/runtime/v26/contract.ts";
import { V28_MEMORY_VERSION } from "../dialogue-model/runtime/v26/contract.ts";
import { createV26Memory, applyUptake, validateV26Memory } from "../dialogue-model/runtime/v26/memory.ts";
import { runSelectiveUptake, runUptake } from "../dialogue-model/runtime/v26/uptake.ts";
import { buildGenerationContext } from "../dialogue-model/runtime/v26/memo-view.ts";
import { buildTerraMemo } from "../dialogue-model/runtime/v26/terra-memo.ts";
import { buildTerraGenerationMessages } from "../dialogue-model/runtime/v26/terra-generation.ts";
import { buildReobservationNeedQuestion } from "../dialogue-model/runtime/v26/reobservation-need.ts";
import { buildReobservationMessages } from "../dialogue-model/runtime/observation/observe.ts";
import { anchors, observationMemo, ownImage, slots } from "./support/v26-scenarios/fixtures.ts";

const rotation: OwnRotationMemory = {
  regions: [
    { id: "P1", shapeName: "正方形", areaPercent: 25, at: "右上寄り", adjacent: ["P2"] },
    { id: "P2", shapeName: "直角三角形", areaPercent: 75, at: "下寄り", tip: "上", adjacent: ["P1"] },
  ],
  current: { whole: [{ noun: "首の長い動物", posture: "立った姿", direction: "右上", roles: { P1: "頭", P2: "胴" } }], parts: {} },
  turned: [{ rel: 90, whole: [], parts: {} }, { rel: 180, whole: [], parts: {} }, { rel: 270, whole: [], parts: {} }],
  wholeAnywhere: true,
};
const memo = structuredClone(observationMemo);
memo.figures[0].rotation = rotation;
const memory = createV26Memory({ slots, observationMemo: memo, version: V28_MEMORY_VERSION });
const input: Parameters<RunUptake>[1] = {
  latestHuman: [{ turn: 2, speaker: "human", text: "頭は正方形に見えますか？" }],
  recent: [{ turn: 1, speaker: "ai", text: "首が長い動物に見えます。" }],
  rotationMemory: memo, memory, slots, aiTurn: 3,
};
const update: UptakeUpdate = { figureId: slots[0], noun: "頭が四角い動物", description: "P1を頭と見る。",
  fits: ["右上のP1が正方形。"], misfits: [], relation: "also_fits", triggerTurn: 2 };
const options = { timeoutMs: 1000, gateTimeoutMs: 30 };

test("v28 accepts a supported visual interpretation without fabricating a counterexample; old versions do not", async () => {
  const client: Parameters<RunUptake>[0] = { async complete(messages) {
    assert.match(messages[0].content, /内部に実線がないことだけを反証やundecidableにしない/u);
    return { text: JSON.stringify({ status: "ok", updates: [update], undecidable: [] }) };
  } };
  const result = await runUptake(client, input, options);
  assert.equal(result.status, "ok");
  const next = applyUptake(memory, result, 3);
  assert.ok(next.own.some(entry => entry.noun === update.noun && entry.misfits.length === 0));
  assert.doesNotThrow(() => validateV26Memory(next, slots, V28_MEMORY_VERSION));
  const unsupported = await runUptake({ async complete() { return { text: JSON.stringify({ status: "ok",
    updates: [{ ...update, relation: "does_not_fit", fits: [] }], undecidable: [] }) }; } }, input, options);
  assert.equal(unsupported.status, "failed");
  const legacy = createV26Memory({ slots, observationMemo: memo });
  assert.equal((await runUptake({ async complete() { return { text: JSON.stringify({ status: "ok", updates: [update], undecidable: [] }) }; } },
    { ...input, memory: legacy }, options)).status, "failed");
});

test("the fast route skips only an affirmative nonvisual selection; uncertainty and unavailable routing run uptake", async () => {
  let calls = 0;
  const client: Parameters<RunUptake>[0] = { async complete() { calls++; return { text: '{"status":"no_update"}' }; } };
  const transport = (label: string): PlanTransport => ({ async choose({ state, questions }) {
    assert.deepEqual(Object.keys(questions), ["visual_update_needed"]);
    assert.doesNotMatch(state, /rotation|strategy|repair-first|bypass-enabled|ownImage/u);
    assert.match(questions.visual_update_needed.prompt, /判断に迷う場合は visual_or_uncertain/u);
    return { choices: { visual_update_needed: label }, scores: {}, model: "synthetic-jev" };
  } });
  const nonvisual = { ...input, latestHuman: [{ turn: 2, speaker: "human" as const, text: "その名前でいいよ。" }] };
  assert.equal((await runSelectiveUptake(transport("no_visual_update"), client, nonvisual, options)).gate, "skipped");
  assert.equal(calls, 0);
  assert.equal((await runSelectiveUptake(transport("visual_or_uncertain"), client, input, options)).gate, "needed");
  assert.equal(calls, 1);
  assert.equal((await runSelectiveUptake({ async choose() { throw Error("synthetic error"); } }, client, input, options)).gate, "failed");
  assert.equal(calls, 2);
  assert.equal((await runSelectiveUptake({ async choose() { return new Promise(() => {}); } }, client, input, options)).gate, "failed");
  assert.equal(calls, 3);
});

test("generation receives aligned region IDs and perceived shapes, without requiring drawn internal edges", () => {
  const context = buildGenerationContext({ events: input.latestHuman, memory, agreedNames: {}, observationMemo: memo, canPropose: [], aiTurn: 3 });
  const projected = buildTerraMemo({ events: input.latestHuman, memory, figures: context.memo.figures, canPropose: [], aiTurn: 3, observationMemo: memo });
  const messages = buildTerraGenerationMessages({ figureCount: slots.length, publicTurns: projected.publicTurns, memo: projected.memo,
    handlings: [], agreements: [], retractions: [], close: null });
  assert.match(messages[0].content, /内部線が見えなくてもそのように見えると答えられます/u);
  const material = messages.at(-1)!.content;
  assert.match(material, /見た目の部分（実線ではないまとまり）：P1：右上寄りの正方形/u);
  assert.match(material, /接する部分：P2/u);
  assert.match(messages[0].content, /相手の見方と違うなら、実際に異なる点を自然に伝えてください/u);
});

test("a real visual check still receives the own geometry and distinguishes inferred regions from actual lines", () => {
  const candidate = [{ figureId: slots[0], point: "頭の見え方を確認する" }];
  const question = buildReobservationNeedQuestion(candidate, slots, true);
  assert.match(question!.prompt, /内部の境界線を実際に見る必要はありません/u);
  const messages = buildReobservationMessages({ ownImage, ownAnchors: anchors, memo, figureIds: [slots[0]],
    issue: { aspect: "construal", question: candidate[0].point, partnerConstrual: null }, perceptualParts: true });
  assert.match(messages[0].content as string, /線そのものの質問では、実際に見える線と推定した部分を区別/u);
  const state = JSON.parse(messages[1].content as string);
  assert.match(state.figures[0].rotation.regions[0], /P1 右上寄りの正方形/u);
  assert.deepEqual(state.figures.map((row: {id: string}) => row.id), [slots[0]]);
});
