import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { createJevChoiceTransport } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import type { JevChoiceInput } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import { V34_RUNTIME_VERSION } from "../dialogue-model/runtime/jev-strategy-trial/contract.ts";
import type { PreparedLocalJevStrategyTrial } from "../dialogue-model/runtime/jev-strategy-trial/local-trial.ts";
import { createTrialMemory } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import { createTrialTurns } from "../dialogue-model/runtime/jev-strategy-trial/turn.ts";
import type { TrialTurnInput } from "../dialogue-model/runtime/jev-strategy-trial/turn.ts";
import { rotationMemoryPin } from "../dialogue-model/runtime/stimuli/rotation-memory.ts";
import { anchors, observationMemo, ownImage } from "./support/v26-scenarios/fixtures.ts";

const figures = anchors.map(({ id }) => id);
const trial: PreparedLocalJevStrategyTrial = {
  approval: {
    schemaVersion: "v34_local_trial_approval_v1", participantDialogueProfile: "participant_dialogue_v34_jev_strategy_trial",
    runtimeVersion: V34_RUNTIME_VERSION, stateVersion: "dialogue_v34_state_v1", memoryVersion: "v34_memory_v1",
    generationVersion: "terra_generation_v34_jev_strategy_v2", strategyPolicy: "v34_scoped_hold_carry_intervention_v2",
    comparisonProjectionVersion: "v34_comparison_projection_v1", approvedAt: observationMemo.observedAt,
    rotationMemory: rotationMemoryPin(),
    comparisonPin: { version: "tangram_comparison_memory_v1", digest: "test bundle", fileSha256: "test file" },
    comparisonProjectionSha256: "test projection", observationMemoSha256: "test memo", ownAssetsSha256: "test assets",
    syntheticMaterialSha256: "test fixture", sha256: "test approval",
    modelPin: { schemaVersion: "participant_model_pin_v3", terraModelId: "gpt-6.1-terra-2026-11-01", jevModelId: "typesafe/jev-1.14-20261014" },
    terraServiceTierPolicy: null, progressMode: "facts_and_judgment",
    timeouts: { localMs: 1000, observationMs: 1000, decisionMs: 1000, generationMs: 1000 },
  },
  own: { ownAnchors: anchors, ownImage },
  observationMemo,
  comparisonIndex: {
    recognition: {
      guide: "合成比較の資料", figures: Object.fromEntries(figures.map(id => [id, { outline: [["b", "幅が違う"]] }])),
      pairDifferences: [], differenceTexts: ["後ろに長い台"],
    },
    groups: [], featureSources: {}, relations: {},
  },
};
const dialogue = [{ turn: 1, speaker: "ai", text: "頭は丸いですか？" }, { turn: 2, speaker: "human", text: "はい。肩は広い？" }] as const;
const question = `q_1_0_${dialogue[0].text.length}` as const;
const firstIssue = { id: "i", point: "頭の形", figures: [figures[0]], evidence: [question] } as const;
const prior = createTrialMemory({
  newIssues: [firstIssue, { id: "j", point: "肩の幅", figures: [figures[0]], evidence: [] }],
  attempts: [{ issueId: "i", attempt: { id: "first_check", turn: 1, evidence: [question], kind: "repair_now" } }],
  qa: [{ id: "qa1", issueId: "i", attemptId: "first_check", questionQuoteId: question,
    figures: [figures[0]], status: "open", answer: null }],
});
const input: TrialTurnInput = { task: "図形の呼び名", publicTurns: dialogue, prior };
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Mark every existing issue as touched by the current human quotes, so that planning is not skipped. */
function touching(request: JevChoiceInput, relation = "continues"): Record<string, string> {
  const current = new Set<string>((JSON.parse(request.state) as { currentHuman: string[] }).currentHuman);
  return Object.fromEntries(Object.keys(request.questions).filter(field => {
    const quote = /^link_\d+_(q_.+)$/.exec(field)?.[1];
    return quote !== undefined && current.has(quote);
  }).map(field => [field, relation]));
}

function choices(request: JevChoiceInput, overrides: Readonly<Record<string, string>> = {}) {
  return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
    const labels = Object.keys(question.criteria);
    const choice = overrides[field] ?? labels[0];
    assert.ok(labels.includes(choice), `${field}=${choice}`);
    return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(label => [label, label === choice ? 1 : 0])) }];
  }));
}

test("the same Jev payloads enter both conditions and the planned destination survives into the next local turn", async t => {
  const wire: string[] = [];
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const serialized = Buffer.concat(chunks).toString("utf8");
      wire.push(serialized);
      const payload = JSON.parse(serialized) as JevChoiceInput & { model: string };
      assert.equal(payload.model, "typesafe/jev-1.14");
      const program: Record<string, string> = payload.questions.turn_plan ? {
        turn_plan: "advance", advance_destination: "advance_1",
      } : payload.questions.source_advance_1 ? {
        source_advance_1: "s0_carry_else_repair_now", row_advance_1_1: "hold",
      } : {
        ...touching(payload),
        qa_0: Object.keys(payload.questions.qa_0?.criteria ?? {}).find(label => label.startsWith("yes_")) ?? "none", reply_0: "answer",
      };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ model: "typesafe/jev-1.14-20261014", usage: { cost: 0.00001 }, id: "gen-local",
        answers: choices(payload, program) }));
    } catch {
      response.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const transport = createJevChoiceTransport({
    readKey: async () => "sk-or-" + "0".repeat(32),
    fetchImpl: (_url, init) => fetch(`http://127.0.0.1:${address.port}/local`, init),
  });
  const runtime = createTrialTurns(trial, {
    jev: (request, _stage, options) => transport.request(request, options),
    generate: async () => "肩は広めに見えます。横の台も見てみます。",
    extractPublished: async () => { throw new Error("mock failure"); },
    leaks: transport.leaks,
  });
  const bypass = await runtime.runTurn(input, "bypass-enabled");
  const repair = await runtime.runTurn(input, "repair-first");
  assert.equal(bypass.status, "published");
  assert.equal(repair.status, "published");
  assert.deepEqual(wire.slice(0, 3), wire.slice(3, 6));
  assert.equal(wire.length, 6);
  assert.equal(sha256(wire[0]), "c9ba19c906a93ca301d05d55b2c03f11fd0f728dc8d6f999313ab9d3e0b0e3ff");
  const route = JSON.parse(wire[1]) as JevChoiceInput;
  const detail = JSON.parse(wire[2]) as JevChoiceInput;
  assert.equal(route.state, bypass.prepared.planRequest.state);
  assert.deepEqual(route.questions, bypass.prepared.plan.routeRequest.questions);
  assert.equal(route.questions.source_advance_1, undefined);
  assert.equal(detail.questions.turn_plan, undefined);
  assert.deepEqual(Object.keys(detail.questions), [
    "source_advance_1", "row_advance_1_0", "row_advance_1_1", "at_advance_1",
    "correction_basis_0", "correction_basis_1",
  ]);
  assert.deepEqual(JSON.parse(detail.state).selectedPlan.root, bypass.selected.plan.root);
  const front = JSON.parse(wire[0]) as JevChoiceInput;
  for (const [name, question] of Object.entries(front.questions)) {
    if (!name.startsWith("hold_binding_")) continue;
    question.instructions = "";
    question.criteria = Object.fromEntries(Object.keys(question.criteria).map(label => [label, ""]));
  }
  // Compare the projected recognition body with the C3 fixture.
  assert.equal(sha256(JSON.stringify(front)), "c3ddb53754e6abb1119f56a1ecad284489db05b5486b25ecbe9779b7d5852be5");
  assert.equal(bypass.prepared.progress.qa[0].change, "updated");
  assert.equal(bypass.prepared.progress.qa[0].answer?.polarity, "yes");
  assert.match(wire[1], /後ろに長い台/);
  assert.doesNotMatch(wire.join(""), /test fixture|test projection|bypass-enabled|repair-first|base64/);
  assert.equal(bypass.published.text, repair.published.text);
  const carried = bypass.state.memory.issues.find(issue => issue.id === "i")?.attempts.at(-1);
  assert.ok(carried?.kind === "carry");
  assert.deepEqual(carried.destination, { kind: "figure", figureId: figures[1] });
  assert.equal(repair.state.memory.issues.find(issue => issue.id === "i")?.attempts.at(-1)?.kind, "repair_now");
  assert.equal(repair.state.memory.issues.find(issue => issue.id === "j")?.attempts.at(-1)?.kind, "repair_now");
  const generation = JSON.stringify(bypass.generationRequest);
  assert.ok(generation.includes(ownImage.base64));
  assert.match(generation, /肩は広い？|後ろに長い台/);
  assert.doesNotMatch(generation, /bypass-enabled|repair-first|test fixture/);
  assert.deepEqual(await runtime.completeDeferredExtraction(bypass), { status: "failed" });
  assert.equal(bypass.published.text, "肩は広めに見えます。横の台も見てみます。");
  const following = await runtime.prepareTurn({
    task: input.task,
    publicTurns: [...dialogue, bypass.published, { turn: 4, speaker: "human", text: "台は細いです。" }],
    priorState: bypass.state,
  });
  assert.equal(following.progress.issueFacts[0].trial?.attempts.at(-1)?.attempt.kind, "carry");
  assert.equal(wire.length, 7);
});

test("prestage failure still permits planning; failed observation and invalid generation are separate", async () => {
  const calls: string[] = [];
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      calls.push(stage);
      if (stage === "prestage") return {};
      return choices(request, { request_frame: "hold_0_0", frame_1_turn_plan: "stay", row_stay_1: "practical" });
    },
    generate: async () => { calls.push("generation"); return "今の点は置きましょう。"; },
  });
  const held = await runtime.runTurn(input, "repair-first");
  assert.equal(held.status, "published");
  assert.deepEqual(calls, ["prestage", "plan", "plan_details", "generation"]);
  assert.equal(held.prepared.recognition.status, "unavailable");
  assert.equal(held.state.memory.issues[0].attempts.at(-1)?.kind, "hold");
  assert.equal(held.state.memory.issues[1].attempts.at(-1)?.kind, "practical");

  const reobserveCalls: string[] = [];
  const reobserve = createTrialTurns(trial, {
    jev: async (request, stage) => {
      reobserveCalls.push(stage);
      return stage === "prestage" ? choices(request, { reobserve: figures[0], hold_binding_0: "hold_0" }) : choices(request);
    },
    reobserve: async () => { reobserveCalls.push("observe"); throw new Error("mock observation unavailable"); },
    generate: async () => { reobserveCalls.push("generation"); return "   "; },
  });
  const failed = await reobserve.runTurn(input, "repair-first");
  assert.equal(failed.status, "failed");
  assert.equal(failed.stage, "generation");
  assert.equal(failed.kind, "invalid_response");
  assert.equal(failed.prepared.recognition.status, "ok");
  assert.equal(failed.prepared.observation.status, "unavailable");
  assert.equal(failed.projection?.execution.issues[0].action.kind, "hold");
  assert.deepEqual(reobserveCalls, ["prestage", "observe", "plan", "plan_details", "generation"]);
});

test("a selected public topic reaches Terra and remains addressable without opening a local issue", async () => {
  const publicText = "次は胴の部分を見ましょう。";
  const citation = `q_2_0_${publicText.length}` as const;
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      if (stage !== "prestage") return choices(request, { row_human_0_0: "carry_requested" });
      const direction = Object.entries(request.questions.request_direction.criteria)
        .find(([, criterion]) => criterion.includes(`公開の主題 ${citation}`))?.[0];
      return direction ? choices(request, { request_direction: direction, affected_scope_0: "included" }) : choices(request);
    },
    generate: async () => "では胴の部分を見ましょう。",
  });
  const publicTurns = [dialogue[0], { turn: 2, speaker: "human", text: publicText }] as const;
  const result = await runtime.runTurn({ ...input, publicTurns }, "repair-first");
  assert.equal(result.status, "published");
  const target = { kind: "public_topic", topicId: "issue_2_local_1", quoteId: citation };
  assert.equal(result.projection.execution.root.kind, "human");
  assert.deepEqual(result.projection.execution.root.destination, target);
  assert.deepEqual(result.state.publicTopics, [target]);
  assert.deepEqual(result.state.memory.issues.map(issue => issue.id), ["i", "j"]);
  assert.match(JSON.stringify(result.generationRequest), /public_topic/);
  const subsequent = await runtime.prepareTurn({
    task: input.task, publicTurns: [...publicTurns, result.published, { turn: 4, speaker: "human", text: "ここが横に長いです。" }],
    priorState: result.state,
  });
  const state = JSON.parse(subsequent.planRequest.state);
  assert.deepEqual(state.priorPublicTopics, [target]);
  assert.equal(state.evidence.quotes[citation].text, publicText);
});

test("an issue opened by this turn and the figures it concerns are not offered as an advance destination", async () => {
  let offered: Record<string, string> = {};
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      if (stage === "prestage") return choices(request, { new_gap_local_1: "unnarrowed", new_target_local_1: "figures_1" });
      if (request.questions.advance_destination) offered = request.questions.advance_destination.criteria;
      return choices(request, { turn_plan: "stay" });
    },
    generate: async () => "では、そちらの形をもう少し見比べます。",
  });
  const result = await runtime.runTurn(input, "bypass-enabled");
  assert.equal(result.status, "published");
  assert.ok(Object.keys(offered).length > 0, "他の図形への移行は残る");
  const texts = Object.values(offered).join("\n");
  assert.doesNotMatch(texts, /issue_2_local_1/);
  assert.ok(!texts.includes(`図形 ${figures[0]}（`), "今扱っている論点の図形は他の図形への移行先に出ない（同じ図形の別の観点は残る）");
  assert.ok(figures.slice(1).some(id => texts.includes(id)));
});

test("the continuation keeps the published hold, attention and references when the original seed is present", async () => {
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => choices(request, stage === "prestage"
      ? { attention: "single_2", ...touching(request) }
      : { row_stay_0: "hold" }),
    generate: async () => "その点の判断は少し置きましょう。",
  });
  const seeded: TrialTurnInput = {
    ...input,
    previousAttention: { mode: "global", figures, center: null },
    previousReferents: { status: "recorded", throughTurn: 1, values: {}, unknown: [] },
  };
  const first = await runtime.runTurn(seeded, "bypass-enabled");
  assert.equal(first.status, "published");
  const held = first.state.memory.issues[0].attempts.at(-1);
  assert.equal(held?.kind, "hold");
  const second = await runtime.runTurn({
    ...seeded, priorState: first.state,
    publicTurns: [...dialogue, first.published, { turn: 4, speaker: "human", text: "分かりました。幅はどうですか？" }],
  }, "bypass-enabled");
  assert.equal(second.status, "published");
  assert.deepEqual(second.prepared.previousAttention, first.state.attention);
  assert.deepEqual(second.prepared.previousReferents, first.state.referents);
  const prompt = JSON.parse(second.prepared.planRequest.state);
  assert.deepEqual(prompt.progress.issueFacts[0].trial.attempts.at(-1).attempt, held);
  assert.deepEqual(second.state.memory.issues[0].attempts.slice(0, -1), first.state.memory.issues[0].attempts);
});

test("a human reintroduction and the ensuing continuation carry distinct public and recorded context to Jev", async () => {
  const publicTurns = [
    dialogue[0],
    { turn: 2, speaker: "human", text: "頭はあとで確認したいです。" },
    { turn: 3, speaker: "ai", text: "では頭は置いて、肩の幅を先に見ます。" },
    { turn: 4, speaker: "human", text: "肩の幅は？" },
    { turn: 5, speaker: "ai", text: "肩は台と同じ幅です。" },
    { turn: 6, speaker: "human", text: "そういえば、頭は丸いですか？" },
  ] as const;
  const holdQuote = `q_2_0_${publicTurns[1].text.length}` as const;
  const human = { kind: "human", requestId: `${holdQuote}:hold:i`, evidence: [holdQuote] } as const;
  const memory = createTrialMemory({
    newIssues: prior.issues,
    attempts: [
      { issueId: "i", attempt: prior.issues[0].attempts[0] },
      { issueId: "i", attempt: { id: "placed", turn: 3, kind: "hold", evidence: [holdQuote], origin: human } },
      { issueId: "i", attempt: { id: "moved", turn: 3, kind: "carry", evidence: [holdQuote], origin: { kind: "ai" },
        destination: { kind: "issue", issueId: "j" } } },
      { issueId: "j", attempt: { id: "worked_elsewhere", turn: 5, kind: "in_progress", evidence: [] } },
    ],
  });
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      const state = JSON.parse(request.state);
      if (stage === "prestage") {
        const quoteId: string = state.currentHuman[0];
        return choices(request, {
          [`link_0_${quoteId}`]: "continues",
          [`referent_m_${quoteId.slice(2)}`]: "figures_1",
          reply_0: "answer",
        });
      }
      assert.ok(state.evidence.links.some(({ issue, quoteId, relation }: { issue: { id: string }; quoteId: string; relation: string }) =>
        issue.id === "i" && state.evidence.currentHuman.includes(quoteId) && relation === "continues"));
      const mention = `m_${state.evidence.currentHuman[0].slice(2)}`;
      assert.deepEqual(state.referents.values[mention], [figures[0]]);
      if (stage === "plan") {
        assert.match(state.revisitContext.guide, /いったん離れ/);
        assert.match(state.revisitContext.guide, /比較の物差し/);
      } else {
        assert.equal(state.revisitContext.guide, undefined, "詳細段には再訪の案内を渡さない");
      }
      const attempts = state.progress.issueFacts[0].trial;
      assert.deepEqual(state.revisitContext.turns.slice(0, publicTurns.length), publicTurns);
      assert.equal(state.revisitContext.earlierTurnsOmitted, 0);
      assert.ok(Object.keys(request.questions).length <= 128);
      assert.ok(Object.values(request.questions).every(({ criteria }) => Object.keys(criteria).length <= 256));
      assert.ok(request.state.length <= 40_000);
      assert.ok(Buffer.byteLength(JSON.stringify({ model: "typesafe/jev-1.14", ...request })) <= 1_048_576);
      if (stage === "plan_details") return choices(request);
      if (state.evidence.throughTurn === 6) {
        assert.deepEqual(attempts.attempts.map(({ attempt }: { attempt: { kind: string } }) => attempt.kind), ["repair_now", "hold", "carry"]);
        assert.equal(attempts.lastDepartureId, "moved");
        assert.deepEqual(attempts.attempts.find(({ attempt }: { attempt: { id: string } }) =>
          attempt.id === attempts.lastDepartureId).attempt.destination, { kind: "issue", issueId: "j" });
        assert.deepEqual(attempts.otherWorkSinceLast, { count: 1, issueIds: ["j"], latestTurn: 5 });
        assert.equal(state.evidence.quotes[holdQuote].text, publicTurns[1].text);
        const destination = Object.entries(request.questions.revisit_destination.criteria).find(([, text]) =>
          text.includes("論点 i "))?.[0];
        assert.ok(destination);
        assert.match(request.questions.revisit_destination.instructions, /revisitContext\.guide/);
        return choices(request, { turn_plan: "revisit", revisit_destination: destination });
      }
      assert.equal(attempts.attempts.find(({ attempt }: { attempt: { id: string } }) =>
        attempt.id === attempts.lastRevisitId).attempt.kind, "revisit");
      assert.deepEqual(attempts.otherWorkSinceLast, { count: 0, issueIds: [], latestTurn: null });
      assert.equal(state.revisitContext.turns.at(-1).text, "丸みは上の方ですか？");
      return choices(request, { turn_plan: "stay", row_stay_0: "repair_now" });
    },
    generate: async () => "はい、上の方が丸く見えます。",
  });
  const returned = await runtime.runTurn({ ...input, prior: memory, publicTurns }, "repair-first");
  assert.equal(returned.status, "published");
  assert.deepEqual(returned.projection.execution.root, { kind: "revisit", destination: { kind: "issue", issueId: "i" } });
  assert.deepEqual(returned.state.memory.issues[0].attempts.map(({ kind }) => kind), ["repair_now", "hold", "carry", "revisit"]);
  assert.equal(returned.projection.execution.replies[0].kind, "answer");
  const continued = await runtime.runTurn({ ...input, priorState: returned.state,
    publicTurns: [...publicTurns, returned.published, { turn: 8, speaker: "human", text: "丸みは上の方ですか？" }],
  }, "repair-first");
  assert.equal(continued.status, "published");
  assert.deepEqual(continued.projection.execution.root, { kind: "stay" });
  assert.equal(continued.projection.execution.issues[0].action.kind, "repair_now");
  assert.equal(continued.projection.execution.replies[0].kind, "answer");
});

test("all Jev stages distinguish older destinations requested by the human after an AI carry", async () => {
  const seed = createTrialMemory({ newIssues: [{
    id: "i", point: "二つの頭の幅の比較", figures: figures.slice(1), evidence: [],
  }] });
  async function replay(index: number, description: string) {
    const requestText = `頭の幅は置いて、先に${description}の図形を見ましょう。`;
    const originalQuote = `q_1_0_${requestText.length}`;
    const publicTurns: Array<TrialTurnInput["publicTurns"][number]> = [];
    const replies = [
      `では、${description}から見ます。`,
      "ここは置いて、細い帯の図形を先に見ます。",
      "頭の端で幅を見ます。", "その角が基準ですね。", "角の向きも見ています。", "名前を考えましょう。",
    ];
    const humanTurns = [
      requestText, "台の向きも気になります。", "頭の幅の基準も合わせましょう。",
      "端の角を基準にします。", "その角の話を続けましょう。", "さっき私が先に見たいと言った図形の名前を決めませんか？",
    ];
    let hand = 0;
    let priorState: TrialTurnInput["priorState"];
    const bodies = new Map<string, string>();
    const runtime = createTrialTurns(trial, {
      jev: async (request, stage) => {
        if (hand === 0) return choices(request, stage === "prestage"
          ? { request_direction: `advance_0_${index}`, affected_scope_0: "included" }
          : { row_human_0_0: "carry_requested" });
        if (hand === 1) return choices(request, stage === "prestage" ? touching(request) : stage === "plan"
          ? { turn_plan: "advance", advance_destination: "advance_0" }
          : { source_advance_0: "s0_carry_else_repair_now" });
        if (hand === 5) bodies.set(stage, JSON.stringify(request));
        return choices(request, stage === "prestage" ? touching(request) : { turn_plan: "stay", row_stay_0: "repair_now" });
      },
      generate: async () => replies[hand],
    });
    for (const [index, text] of humanTurns.entries()) {
      hand = index;
      publicTurns.push({ turn: 2 * hand + 1, speaker: "human", text });
      const result = await runtime.runTurn({ task: "図形の呼び名", publicTurns, prior: seed, priorState }, "bypass-enabled");
      assert.equal(result.status, "published");
      publicTurns.push(result.published);
      priorState = result.state;
    }
    assert.deepEqual([...bodies.keys()], ["prestage", "plan", "plan_details"]);
    assert.equal(priorState?.memory.issues[0].attempts[0].kind, "carry");
    for (const [stage, body] of bodies) {
      const state = JSON.parse(JSON.parse(body).state);
      const projected = state.progress.issueFacts[0].trial;
      const carry = projected.attempts.find(({ attempt }: { attempt: { id: string } }) =>
        attempt.id === projected.lastHumanCarryId)?.attempt;
      assert.deepEqual(carry?.destination, { kind: "figure", figureId: figures[index] }, stage);
      assert.equal(carry.origin.kind, "human", stage);
      assert.ok(carry.origin.evidence.includes(originalQuote), stage);
      assert.equal((state.evidence?.quotes ?? state.quotes)[originalQuote].text, requestText, stage);
    }
    return bodies;
  }
  const corners = await replay(1, "二つの角");
  const wideBase = await replay(2, "広い台");
  for (const [stage, body] of corners) assert.notEqual(body, wideBase.get(stage), stage);
});

test("post-publication extraction adds a new question and preserves a confirmed answer across turns", async () => {
  const originalQuestion = prior.qa[0];
  const publishedText = "台の高さはどうですか？";
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      const state = JSON.parse(request.state);
      if (stage !== "prestage" || !state.currentHuman.some((id: string) => state.evidence.quotes[id].turn === 2)) return choices(request);
      const yes = Object.keys(request.questions.qa_0.criteria).find(label => label.startsWith("yes_"))!;
      return choices(request, { qa_0: yes });
    },
    generate: async () => publishedText,
    extractPublished: async (_material, published) => ({
      qa: [originalQuestion, {
        id: "new-question", questionQuoteId: `q_${published.turn}_0_${published.text.length}`,
        issueId: "j", figures: [figures[1]], status: "open", answer: null,
      }],
    }),
  });
  const first = await runtime.runTurn(input, "bypass-enabled");
  assert.equal(first.status, "published");
  const confirmed = first.state.memory.qa[0];
  assert.equal(confirmed.status, "answered");
  assert.equal(confirmed.answer?.polarity, "yes");
  const extracted = await runtime.completeDeferredExtraction(first);
  assert.equal(extracted.status, "ok");
  assert.equal(extracted.evidence.qa?.[0].status, "open");
  const second = await runtime.runTurn({
    task: input.task, priorState: first.state, publicEvidence: extracted.evidence,
    publicTurns: [...dialogue, first.published, { turn: 4, speaker: "human", text: "なるほど。" }],
  }, "bypass-enabled");
  assert.equal(second.status, "published");
  assert.deepEqual(second.prepared.progress.qa[0], { ...confirmed, change: "unchanged" });
  assert.deepEqual(second.state.memory.qa[0], confirmed);
  assert.equal(second.state.memory.qa.find(row => row.id === "new-question")?.status, "open");
  assert.equal(Object.keys(second.prepared.prestageRequest.questions).filter(name => name.startsWith("qa_")).length, 1);
});

test("a plan failure in either step uses the existing failure result without calling Terra", async () => {
  const cases = [
    { stage: "plan", kind: "request_failed" },
    { stage: "plan", kind: "invalid_response" },
    { stage: "plan_details", kind: "request_failed" },
    { stage: "plan_details", kind: "invalid_response" },
  ] as const;
  for (const failure of cases) {
    const calls: string[] = [];
    const runtime = createTrialTurns(trial, {
      jev: async (request, stage) => {
        calls.push(stage);
        if (stage !== failure.stage) return choices(request, stage === "prestage" ? touching(request) : {});
        if (failure.kind === "request_failed") throw new Error("mock plan transport failure");
        return {};
      },
      generate: async () => { calls.push("generation"); return "既定の応答です。"; },
    });
    const result = await runtime.runTurn(input, "bypass-enabled");
    assert.equal(result.status, "failed");
    assert.equal(result.stage, "plan");
    assert.equal(result.kind, failure.kind);
    assert.deepEqual(calls, failure.stage === "plan" ? ["prestage", "plan"] : ["prestage", "plan", "plan_details"]);
    assert.equal(result.prepared.recognition.status, "ok");
    assert.equal(result.selected, undefined);
  }
});

test("no open gap touches the utterance: Jev is not asked to plan and the turn stays ordinary", async () => {
  const calls: string[] = [];
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      calls.push(stage);
      return choices(request);
    },
    generate: async () => { calls.push("generation"); return "見比べましょう。"; },
  });
  const result = await runtime.runTurn({ ...input, prior: createTrialMemory() }, "bypass-enabled");
  assert.equal(result.status, "published");
  assert.deepEqual(calls, ["prestage", "generation"]);
  assert.deepEqual(result.selected.plan.root, { kind: "stay" });
  assert.deepEqual(result.selected.plan.issues, []);
  assert.equal(result.selected.branch, "ordinary");
  assert.deepEqual(result.planAnswers, {});
  assert.equal(result.state.memory.issues.length, 0);
});

test("an advance to an issue waiting in the background carries that issue's figures to Terra, and the repair-first projection drops the departure", async () => {
  const quote = question;
  const waitingPrior = createTrialMemory({
    newIssues: [firstIssue, { id: "w", point: "足の長さ", figures: [figures[2]], evidence: [],
      gap: { origin: "suspected", quoteId: quote, aspect: "whole" } }],
    attempts: [{ issueId: "i", attempt: { id: "first_check", turn: 1, evidence: [question], kind: "repair_now" } }],
  });
  const waitingInput: TrialTurnInput = { task: "図形の呼び名", publicTurns: dialogue, prior: waitingPrior };
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      if (stage === "prestage") {
        const touched = touching(request);
        // The current utterance concerns issue i only; w waits in the background.
        const waitingLinks = Object.fromEntries(Object.keys(touched).filter(field => field.startsWith("link_1_")).map(field => [field, "unrelated"]));
        return choices(request, { ...touched, ...waitingLinks });
      }
      const destinations = request.questions.advance_destination?.criteria ?? {};
      const target = Object.entries(destinations).find(([, text]) => text.includes("論点 w "))?.[0];
      if (request.questions.turn_plan) return choices(request, { turn_plan: "advance", ...(target && { advance_destination: target }) });
      return choices(request);
    },
    generate: async () => "では、足の長さの話に移りましょう。",
  });
  const bypass = await runtime.runTurn(waitingInput, "bypass-enabled");
  const repair = await runtime.runTurn(waitingInput, "repair-first");
  assert.equal(bypass.status, "published");
  assert.equal(repair.status, "published");
  assert.equal(bypass.projection.execution.root.kind, "advance");
  const next = (result: typeof bypass) => (JSON.parse(result.generationRequest.messages.at(2)!.content as string) as { 次の作業?: { 行き先?: { kind: string; figures: string[] } } }).次の作業;
  assert.deepEqual(next(bypass)?.行き先, { kind: "issue", figures: [figures[2]], point: "足の長さ" });
  assert.equal(next(repair), undefined, "辞退した条件では行き先も次の作業も Terra へ渡らない");
});
