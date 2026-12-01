import assert from "node:assert/strict";
import test from "node:test";
import { handleRequest } from "../workers/research-ai-proxy/src/index.mjs";
import { ownImageMessage } from "../dialogue-model/runtime/judgment/instructions.mjs";
import type { ObservationMemo } from "../dialogue-model/runtime/observation/contract.ts";
import { createWorkerTerraObserver } from "../dialogue-model/runtime/observation/worker-terra-observer.ts";
import type { OwnRotationMemory } from "../dialogue-model/runtime/stimuli/rotation-memory-shape.ts";
import { rotationMemoryPin } from "../dialogue-model/runtime/stimuli/rotation-memory.ts";
import { CLAIM_PRUNE_V3 } from "../dialogue-model/runtime/memory/reference-graph.mjs";
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from "../dialogue-model/runtime/observation/initial-observation-generation.ts";
import { validateParticipantModelPin } from "../dialogue-model/runtime/v2/participant-model-pin.ts";
import { approveReception, canonicalReceptionProtocolV2, createReception, isParticipantDialogueProfile, PILOT012_V30_PARTICIPANT_PROFILE,
  receptionProtocolSha256, validateReceptionPlan } from "../dialogue-model/runtime/v2/reception.ts";
import type { ReceptionProtocolV2 } from "../dialogue-model/runtime/v2/reception.ts";
import { SCRIPTED_OPENING_MODE } from "../dialogue-model/runtime/v2/opening-mode.ts";
import type { UptakeUpdate } from "../dialogue-model/runtime/v26/contract.ts";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V28_MEMORY_VERSION, V28_STATE_VERSION, V29_PARTICIPANT_PROFILE, V29_RUNTIME_VERSION,
  V30_GENERATION_VERSION, V30_PARTICIPANT_PROFILE, V30_RUNTIME_VERSION } from "../dialogue-model/runtime/v26/contract.ts";
import { buildGenerationContext } from "../dialogue-model/runtime/v26/memo-view.ts";
import { createV26Memory } from "../dialogue-model/runtime/v26/memory.ts";
import { requestPlan } from "../dialogue-model/runtime/v26/plan.ts";
import { hasPerceptualParts, hasUnifiedJudgment, isV29Runtime, isV30Runtime, v26ProfileVersions } from "../dialogue-model/runtime/v26/profile.ts";
import { buildTerraGenerationMessages } from "../dialogue-model/runtime/v26/terra-generation.ts";
import { buildTerraMemo } from "../dialogue-model/runtime/v26/terra-memo.ts";
import { PARTICIPANT_PRODUCTION_PROFILE } from "../dialogue-model/runtime/web/participant-usage-policy.ts";
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 } from "../dialogue-model/runtime/web/terra-service-tier.ts";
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
const latestHuman = [{ turn: 2, speaker: "human" as const, text: "首の先の頭は四角いですか？" }];
const pin = validateParticipantModelPin({ schemaVersion: "participant_model_pin_v3", terraModelId: "gpt-6.1-terra-2026-11-01",
  jevModelId: "typesafe/jev-1.14-20261014" });
const MEMO_ONLY_BASIS = "自分側の図形についてはメモの見え方を根拠にし、根拠がなければ分からないと伝えてください。";
const IMAGE_AND_MEMO_BASIS = "自分側の図形については、提示された図形画像とメモの両方を根拠にし、画像を直接確認して答えてください。どちらからも判断できなければ分からないと伝えてください。";
const ownDataUrl = `data:${ownImage.mimeType};base64,${ownImage.base64}`;
const imageParts = (body: unknown) => JSON.stringify(body).split('"type":"image_url"').length - 1;

test("v30 registers its own profile, runtime and generation versions on v29's state, memory and strategy policy", () => {
  assert.deepEqual(v26ProfileVersions(V30_PARTICIPANT_PROFILE), { runtimeVersion: V30_RUNTIME_VERSION, generationVersion: V30_GENERATION_VERSION,
    strategyPolicy: v26ProfileVersions(V29_PARTICIPANT_PROFILE).strategyPolicy, stateVersion: V28_STATE_VERSION, memoryVersion: V28_MEMORY_VERSION });
  assert.equal(PILOT012_V30_PARTICIPANT_PROFILE, V30_PARTICIPANT_PROFILE);
  assert.ok(isParticipantDialogueProfile(V30_PARTICIPANT_PROFILE));
  assert.ok(isV30Runtime(V30_RUNTIME_VERSION) && !isV30Runtime(V29_RUNTIME_VERSION) && !isV29Runtime(V30_RUNTIME_VERSION));
  assert.ok(hasPerceptualParts(V29_RUNTIME_VERSION) && hasPerceptualParts(V30_RUNTIME_VERSION) && hasUnifiedJudgment(V30_RUNTIME_VERSION));
});

function terraInput() {
  const context = buildGenerationContext({ events: latestHuman, memory, agreedNames: {}, observationMemo: memo, canPropose: [], aiTurn: 3 });
  const projected = buildTerraMemo({ events: latestHuman, memory, figures: context.memo.figures, canPropose: [], aiTurn: 3, observationMemo: memo });
  return { figureCount: slots.length, publicTurns: projected.publicTurns, memo: projected.memo, handlings: [], agreements: [],
    retractions: [], close: null };
}

test("Terra's v30 request presents only the AI's own image with its memo IDs' positions and answers from both; v29 keeps its bytes", () => {
  const v29 = buildTerraGenerationMessages(terraInput());
  const v30 = buildTerraGenerationMessages({ ...terraInput(), ownView: { image: ownImage, anchors } });
  assert.ok(v29[0].content.includes(MEMO_ONLY_BASIS));
  assert.equal(imageParts(v29), 0, "v29 sends no image");
  const common = v30[0];
  assert.ok(typeof common.content === "string");
  assert.equal(common.content, v29[0].content.replace(MEMO_ONLY_BASIS, IMAGE_AND_MEMO_BASIS), "only the first sentence of the basis changes");
  assert.ok(!common.content.includes(MEMO_ONLY_BASIS));
  const [shared] = ownImageMessage(ownImage) as Array<{ content: Array<{ type: string; text?: string; image_url?: { url: string } }> }>;
  const view = v30[1] as { role: string; content: Array<{ type: string; text?: string; image_url?: { url: string } }> };
  assert.equal(view.role, "user");
  assert.equal(view.content.length, 2);
  assert.equal(view.content[0].text, shared.content[0].text + " メモの図形IDとこの画像の対応（bboxは画像左上を原点とするx,y,w,h、centroidは中心の座標）: " +
    JSON.stringify(anchors.map(({ id, bbox, centroid }) => ({ id, bbox, centroid }))) +
    "。この情報は会話相手の発話ではありません。内部ID・座標は相手に出さず、自分の画面で見える形・大きさ・接続を答える参考にしてください。");
  assert.deepEqual(view.content[1], { type: "image_url", image_url: { url: ownDataUrl } });
  assert.equal(imageParts(v30), 1, "exactly one image: the AI's own");
  assert.deepEqual(v30.slice(2), v29.slice(1), "the history, memo and directives are v29's");
  assert.ok(!JSON.stringify(v30).includes("partner"), "no partner view is part of the request");
  // A trial whose rotation memory is missing (the projection fell back) keeps the own image and the basis sentence: only the memo changes.
  const context = buildGenerationContext({ events: latestHuman, memory, agreedNames: {}, observationMemo: memo, canPropose: [], aiTurn: 3 });
  const plain = buildTerraMemo({ events: latestHuman, memory, figures: context.memo.figures, canPropose: [], aiTurn: 3 });
  const plainInput = { figureCount: slots.length, publicTurns: plain.publicTurns, memo: plain.memo, handlings: [], agreements: [], retractions: [], close: null };
  const earlier = buildTerraGenerationMessages(plainInput);
  const fallback = buildTerraGenerationMessages({ ...plainInput, ownView: { image: ownImage, anchors } });
  assert.equal(fallback[0].content, earlier[0].content.replace(MEMO_ONLY_BASIS, IMAGE_AND_MEMO_BASIS));
  assert.ok(typeof fallback[0].content === "string" && fallback[0].content.includes(IMAGE_AND_MEMO_BASIS) && !fallback[0].content.includes(MEMO_ONLY_BASIS));
  assert.deepEqual(fallback[1], v30[1], "the same own image message");
  assert.deepEqual(fallback.slice(2), earlier.slice(1));
});

async function planQuestions(featureNaming: boolean) {
  const captured: Array<{ questions: Record<string, unknown> }> = [];
  await requestPlan({ async choose(input) { captured.push(structuredClone(input)); throw new Error("captured"); } }, {
    troubles: [], memoState: "{}", openIssues: [], eliminationIdentified: null, slots, agreedNames: {}, namedIssues: [],
    publicTurns: [{ turn: 1, speaker: "ai", text: "首の長い恐竜のような形があります。" }, { turn: 2, speaker: "human", text: "首の先の頭が四角い恐竜ですね。恐竜と呼びましょう。" }],
    namingCandidates: [{ figureId: a, name: "恐竜", proposalTurn: 2, proposedBy: "human" }],
    strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, unifiedJudgment: true, ...(featureNaming ? { featureNaming: true as const } : {}),
  }, { timeoutMs: 1000 });
  assert.equal(captured.length, 1);
  return captured[0].questions;
}

test("Jev's v30 naming question says when a proposal is natural, keeps the other grounds and agreement; v29 keeps its question", async () => {
  const v29 = await planQuestions(false), v30 = await planQuestions(true);
  assert.deepEqual(Object.keys(v30), Object.keys(v29), "the same questions");
  // The transport receives each question as one prompt: the instructions, then one "label：criterion" line per choice.
  const parse = (value: unknown) => {
    const { prompt, ...rest } = value as { prompt: string };
    const [instructions, ...lines] = prompt.split("\n");
    return { instructions, rest, criteria: Object.fromEntries(lines.map(line => [line.slice(0, line.indexOf("：")), line.slice(line.indexOf("：") + 1)])) };
  };
  for (const key of Object.keys(v29)) {
    if (!key.startsWith("naming_")) { assert.deepEqual(v30[key], v29[key], key); continue; }
    const [before, after] = [parse(v29[key]), parse(v30[key])];
    assert.deepEqual(after.rest, before.rest, "the same non-prompt fields");
    assert.deepEqual(Object.keys(after.criteria), Object.keys(before.criteria), "the same choices");
    for (const choice of Object.keys(before.criteria)) {
      if (choice !== "may_propose") assert.equal(after.criteria[choice], before.criteria[choice], `${key}/${choice} unchanged`);
    }
    assert.equal(before.criteria.may_propose, "対象が共有されていて命名に進めるか、食い違いを残したままでも使える呼び名を持ちかけられる。名前の内容はここでは決めない。");
    for (const phrase of ["特徴（形・位置関係・大きさ・突出・接続など）が対応し", "他の候補と区別できる十分な根拠", "消去法", "食い違いを残したまま",
      "相手が対象や名前をはっきり示している", "似た名詞や見立てが出ただけでは足りない", "すべて一致している必要はない", "首の長い恐竜", "名前の内容はここでは決めない"]) {
      assert.ok(after.criteria.may_propose.includes(phrase), phrase);
    }
    assert.ok(after.instructions.includes("提案は合意ではありません") && after.instructions.includes("完全な一致を待たずに"));
    assert.equal(after.instructions.replace(/名前の提案（may_propose）は.*?提案は合意ではありません。/u, ""), before.instructions);
  }
  // Agreement stays tied to the public proposal (the human's turn 2), never to the feature correspondence.
  const naming0 = parse(v30.naming_0);
  assert.ok(Object.keys(naming0.criteria).some(choice => choice.startsWith("agree_full_0_2")));
  assert.match(naming0.criteria.agree_full_0_2, /相手の公開の提案/u);
});

const question = "首の先の頭は四角いですか？";
const update: UptakeUpdate = { figureId: a, noun: "頭が四角い動物", description: "P1を頭と見る。",
  fits: ["右上のP1が正方形。"], misfits: [], relation: "also_fits", triggerTurn: 2 };
const workerObserver = (transport: ReplayTransport) => createWorkerTerraObserver({ modelPin: pin, own: { ownImage, ownAnchors: anchors },
  now: () => new Date(memo.observedAt), async visual(payload) {
    const text = await transport.send("terra", "observation_targeted", JSON.stringify(payload), () => JSON.stringify({
      figures: [{ figureId: a, supports: ["右上に突き出た部分は正方形に見える。"], contradicts: [], unknown: [] }] }));
    return { status: 200, data: { model: pin.terraModelId, choices: [{ finish_reason: "stop", message: { content: text } }] } };
  } });
const headQuestion: Scenario = { id: "own-image-head-question", turns: [{
  human: [question], claims: [claim(question, "part", [a], "ask")], reobservation: "ok",
  uptake: humanTurn => ({ status: "ok", updates: [{ ...update, triggerTurn: humanTurn }],
    undecidable: [{ figureId: a, point: "右上の部分の外形が正方形に見えるか" }] }),
  generated: generation("はい、首の先の頭は四角く見えます。"),
}] };
const published = (turn: ReplayedTurn) => { assert.equal(turn.status, "published"); return turn; };
const stages = (turn: ReplayedTurn) => turn.requests.map(call => `${call.provider}/${call.phase}`).sort();

test("on the production path v30 adds the own image only to the generation, in both conditions, with v29's other requests", async () => {
  const runs = new Map<string, Awaited<ReturnType<typeof replayScenario>>>();
  for (const runtimeVersion of [V29_RUNTIME_VERSION, V30_RUNTIME_VERSION] as const) {
    runs.set(runtimeVersion, await replayScenario(headQuestion,
      rotationMemoAdapter(runtimeVersion, { memo, chat: scriptedChat, observer: workerObserver })));
  }
  const generations: string[] = [];
  for (const strategy of ["bypass-enabled", "repair-first"] as const) {
    const v29 = published(runs.get(V29_RUNTIME_VERSION)![0][strategy]), v30 = published(runs.get(V30_RUNTIME_VERSION)![0][strategy]);
    assert.equal(v30.record.version, V30_RUNTIME_VERSION);
    assert.deepEqual(stages(v30), stages(v29), "no added or removed request");
    for (const call of v30.requests) {
      const counterpart = v29.requests.find(other => other.provider === call.provider && other.phase === call.phase);
      assert.ok(counterpart, `${call.provider}/${call.phase}`);
      if (call.phase === "generation") {
        const { messages } = JSON.parse(call.body) as { messages: Array<{ role: string; content: unknown }> };
        assert.equal(imageParts(messages), 1, "the generation carries the own image once");
        assert.ok(call.body.includes(ownImage.base64) && (messages[0].content as string).includes(IMAGE_AND_MEMO_BASIS));
        generations.push(JSON.stringify(messages.slice(0, 2)));
      } else if (call.provider === "jev" && call.phase === "plan") {
        assert.notEqual(call.body, counterpart.body, "v30's plan carries the naming criterion");
        assert.ok(call.body.includes("他の候補と区別できる十分な根拠"));
      } else {
        assert.equal(call.body, counterpart.body, `${call.provider}/${call.phase} keeps v29's bytes`);
        assert.equal(imageParts(call.body) > 0 && call.phase !== "observation_targeted", false, "no other text request gains an image");
      }
    }
  }
  assert.equal(generations[0], generations[1], "both conditions present the same basis and image");
  // A v30 trial whose rotation memory projection is missing still presents the own image with the image-and-memo basis.
  const fallback = await replayScenario({ ...headQuestion, turns: [{ ...headQuestion.turns[0], reobservation: undefined }] },
    rotationMemoAdapter(V30_RUNTIME_VERSION, { memo: structuredClone(observationMemo), chat: scriptedChat, observer: workerObserver }));
  for (const strategy of ["bypass-enabled", "repair-first"] as const) {
    const turn = fallback[0][strategy];
    const call = turn.requests.find(request => request.phase === "generation");
    assert.ok(call, `${strategy}: a generation was sent`);
    const { messages } = JSON.parse(call.body) as { messages: Array<{ role: string; content: unknown }> };
    assert.equal(imageParts(messages), 1);
    assert.ok((messages[0].content as string).includes(IMAGE_AND_MEMO_BASIS));
  }
});

const env = { RESEARCH_PROXY_TOKEN: "synthetic-proxy-token-for-v30-tests-0001", UPSTREAM_API_KEY: "synthetic-upstream-key-v30",
  DIALOGUE_MODEL: "gpt-6-luna", VISION_MODEL: "gpt-6.1-terra", MAX_COMPLETION_TOKENS: "8192" };
const imageTurn = { purpose: "dialogue_turn", messages: [{ role: "system", content: "synthetic" },
  { role: "user", content: [{ type: "text", text: "synthetic own image" }, { type: "image_url", image_url: { url: ownDataUrl } }] }] };
async function proxied(expected: string, exact: boolean) {
  const sent: string[] = [];
  const response = await handleRequest(new Request("https://proxy.invalid/v1/chat/completions", { method: "POST",
    headers: { Authorization: "Bearer " + env.RESEARCH_PROXY_TOKEN, "Content-Type": "application/json" }, body: JSON.stringify(imageTurn) }),
  env, (async (_url: unknown, init?: RequestInit) => {
    sent.push(String(init?.body));
    return Response.json({ model: expected, choices: [{ message: { content: "synthetic" }, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 2 } });
  }) as typeof fetch, expected, true, undefined, exact);
  return { status: response.status, sent };
}

test("the research proxy lets only the exact-Terra generation route carry the own image; a Luna dialogue turn stays text only", async () => {
  const generationRoute = await proxied(pin.terraModelId, true);
  assert.equal(generationRoute.status, 200);
  assert.equal(imageParts(JSON.parse(generationRoute.sent[0]).messages), 1);
  const lunaRoute = await proxied("gpt-6-luna-2026-10-01", false);
  assert.equal(lunaRoute.status, 400);
  assert.equal(lunaRoute.sent.length, 0);
});

test("a new v30 reception freezes the profile together with the tier policy; a v29 plan stays valid without it", async () => {
  const protocol: ReceptionProtocolV2 = { schemaVersion: "reception_protocol_v2", protocolId: "86858e4e-93d2-42f9-90ac-f47ccb8fc431", revision: 1,
    allowedOrders: [["repair-first", "bypass-enabled"]], seedPolicy: "shared", referenceMemory: true, betweenTrials: "none",
    receptionNumberFormat: "daily_seq3", rotationMode: "relative_pm90" };
  const date = "2026-01-01T00:00:00.000Z";
  const approval = { expectedRevision: 0, order: 0, protocol, approvedAt: date, randomSeed: () => 211,
    expected: { protocolId: protocol.protocolId, revision: 1, sha256: receptionProtocolSha256(canonicalReceptionProtocolV2(protocol)) },
    participantModelPin: pin, participantRuntimeProfile: PARTICIPANT_PRODUCTION_PROFILE, initialObservationGeneration: INITIAL_OBSERVATION_STRUCTURED_V2,
    memoryPruneVersion: CLAIM_PRUNE_V3, openingMode: SCRIPTED_OPENING_MODE, rotationMemory: rotationMemoryPin() } as const;
  const pending = () => createReception({ receptionId: "1cf03261-d957-43ca-bbef-20d991cae6e0", objectId: "a".repeat(64), createdAt: date, number: null });
  for (const profile of [V30_PARTICIPANT_PROFILE, V29_PARTICIPANT_PROFILE] as const) {
    const { plan } = await approveReception(pending(), { ...approval, participantDialogueProfile: profile, terraServiceTierPolicy: TERRA_TIER_PRE_PUBLICATION_FAST_V1 });
    if (plan?.schemaVersion !== "reception_plan_v2") throw new Error("expected a reception_plan_v2");
    assert.equal(plan.participantDialogueProfile, profile);
    assert.equal(plan.terraServiceTierPolicy, TERRA_TIER_PRE_PUBLICATION_FAST_V1);
    assert.deepEqual(validateReceptionPlan(structuredClone(plan)), plan);
  }
  const { rotationMemory: _rotation, ...withoutRotation } = approval;
  await assert.rejects(approveReception(pending(), { ...withoutRotation, participantDialogueProfile: V30_PARTICIPANT_PROFILE }),
    { code: "reception_unavailable" }, "a v30 plan needs the rotation memory like v29");
});
