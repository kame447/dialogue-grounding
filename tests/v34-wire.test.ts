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
    generationVersion: "terra_generation_v34_jev_strategy_v1", strategyPolicy: "v34_scoped_hold_carry_intervention_v1",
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
        source_advance_1: "s0_carry_else_consult", row_advance_1_1: "hold_else_repair_now",
      } : {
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
  assert.deepEqual(wire.slice(0, 2), wire.slice(2, 4));
  assert.equal(wire.length, 4);
  assert.equal(sha256(wire[0]), "8e6adc916cfc314f9154ffa02223236237e1ae48cbbf2657ff1d0dcd9a65e859");
  assert.equal(sha256(wire[1]), "601cbd9c09e74a8a611e172e48050f85d19336cc27ba81af545ef07357e9a3dc");
  const front = JSON.parse(wire[0]) as JevChoiceInput;
  for (const [name, question] of Object.entries(front.questions)) {
    if (!name.startsWith("hold_binding_")) continue;
    question.instructions = "";
    question.criteria = Object.fromEntries(Object.keys(question.criteria).map(label => [label, ""]));
  }
  // The same projection of the frozen 79ff1537 request keeps the question IDs and labels.
  assert.equal(sha256(JSON.stringify(front)), "4ea272b7e257e139eae3e5ceae5b920cb7f92bb67593613652c1213a751906da");
  assert.equal(bypass.prepared.progress.qa[0].change, "updated");
  assert.equal(bypass.prepared.progress.qa[0].answer?.polarity, "yes");
  assert.match(wire[1], /後ろに長い台/);
  assert.doesNotMatch(wire.join(""), /test fixture|test projection|bypass-enabled|repair-first|base64/);
  assert.equal(bypass.published.text, repair.published.text);
  const carried = bypass.state.memory.issues.find(issue => issue.id === "i")?.attempts.at(-1);
  assert.ok(carried?.kind === "carry");
  assert.deepEqual(carried.destination, { kind: "figure", figureId: figures[1] });
  assert.equal(repair.state.memory.issues.find(issue => issue.id === "i")?.attempts.at(-1)?.kind, "consult");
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
  assert.equal(wire.length, 5);
});

test("prestage failure still captures one plan; failed observation and invalid generation are separate", async () => {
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
  assert.deepEqual(calls, ["prestage", "plan", "generation"]);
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
  assert.deepEqual(reobserveCalls, ["prestage", "observe", "plan", "generation"]);
});

test("a selected public topic reaches Terra and remains addressable without opening a local issue", async () => {
  const publicText = "次は胴の部分を見ましょう。";
  const citation = `q_2_0_${publicText.length}` as const;
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      if (stage === "plan") return choices(request, { row_human_0_0: "carry_requested" });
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

test("Terra receives the new destination issue's figure selected by Jev", async () => {
  function withDestinationFigure(index: number) {
    return createTrialTurns(trial, {
      jev: async (request, stage) => {
        if (stage === "prestage") {
          return choices(request, { new_kind_local_1: "shape", new_target_local_1: `figures_${2 ** index}` });
        }
        const branch = Object.entries(request.questions.advance_destination.criteria)
          .find(([, criterion]) => criterion.includes("論点 issue_2_local_1"))![0];
        return choices(request, {
          turn_plan: "advance", advance_destination: branch,
          [`source_${branch}`]: "s0_carry_else_consult",
          [`at_${branch}`]: "on_arrival_work",
        });
      },
      generate: async () => "では、そちらの形を先に見てみましょう。",
    });
  }

  const runs = await Promise.all([0, 1].map(index => withDestinationFigure(index).runTurn(input, "bypass-enabled")));
  for (const [index, result] of runs.entries()) {
    assert.equal(result.status, "published");
    assert.deepEqual(result.projection.execution.root, { kind: "advance", destination: { kind: "issue", issueId: "issue_2_local_1" } });
    assert.deepEqual(result.projection.execution.arrival, { kind: "work" });
    assert.deepEqual(result.projection.execution.destinationSubject?.figures, [figures[index]]);
    const message = result.generationRequest.messages.find(message => message.role === "user" && typeof message.content === "string");
    assert.ok(typeof message?.content === "string");
    const body = JSON.parse(message.content);
    assert.deepEqual(body.次の作業.行き先.figures, [figures[index]]);
  }
  assert.equal(runs[0].status, "published");
  assert.equal(runs[1].status, "published");
  assert.notDeepEqual(runs[0].generationRequest.messages, runs[1].generationRequest.messages);

  const declined = await withDestinationFigure(0).runTurn(input, "repair-first");
  assert.equal(declined.status, "published");
  assert.equal(declined.projection.execution.destinationSubject, undefined);
  assert.equal(declined.projection.execution.arrival, null);
});

test("the continuation keeps the published hold, attention and references when the original seed is present", async () => {
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => choices(request, stage === "prestage" ? { attention: "single_2" } : { row_stay_0: "hold_else_consult" }),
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

test("post-publication extraction adds a new question and preserves a confirmed answer across turns", async () => {
  const originalQuestion = prior.qa[0];
  const publishedText = "台の高さはどうですか？";
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      const state = JSON.parse(request.state);
      if (stage !== "prestage" || !state.currentHuman.some((id: string) => state.quotes[id].turn === 2)) return choices(request);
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

test("an invalid plan ends that request with no substitute decision and no Terra call", async () => {
  const calls: string[] = [];
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      calls.push(stage);
      return stage === "prestage" ? choices(request) : {};
    },
    generate: async () => { calls.push("generation"); return "既定の応答です。"; },
  });
  const result = await runtime.runTurn(input, "bypass-enabled");
  assert.equal(result.status, "failed");
  assert.equal(result.stage, "plan");
  assert.equal(result.kind, "invalid_response");
  assert.deepEqual(calls, ["prestage", "plan"]);
  assert.equal(result.prepared.recognition.status, "ok");
  assert.equal(result.selected, undefined);
});
