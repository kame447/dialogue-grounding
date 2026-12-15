import assert from "node:assert/strict";
import { test } from "node:test";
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
import { buildHumanRequestQuestions } from "../dialogue-model/runtime/jev-strategy-trial/human-requests.ts";
import { buildEvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import { callAll, fitsOneCall, JEV_WIRE, mergeAnswers, sendJev, splitRequest } from "../dialogue-model/runtime/jev-strategy-trial/jev-batch.ts";

function choices(request: JevChoiceInput, overrides: Readonly<Record<string, string>> = {}) {
  return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
    const labels = Object.keys(question.criteria);
    const choice = overrides[field] ?? labels[0];
    assert.ok(labels.includes(choice), `${field}=${choice}`);
    return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(label => [label, label === choice ? 1 : 0])) }];
  }));
}
const bigRequest = (count: number, state = "s"): JevChoiceInput => ({
  state,
  questions: Object.fromEntries(Array.from({ length: count }, (_, index) => [`q_${index}`, { type: "choice", instructions: "x", criteria: { a: "A", b: "B" } }])),
});

test("a request that fits is sent whole and unchanged", async () => {
  const request = bigRequest(128);
  assert.ok(fitsOneCall(request));
  const sent: JevChoiceInput[] = [];
  const answers = await sendJev(request, async part => { sent.push(part); return choices(part); });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], request);
  assert.deepEqual(Object.keys(answers as object), Object.keys(request.questions));
});

test("an oversize request is split, never trimmed, and the merge restores every answer in the original order whatever finishes first", async () => {
  const request = bigRequest(300);
  const parts = splitRequest(request);
  assert.equal(parts.length, 3);
  assert.ok(parts.every(part => Object.keys(part.questions).length <= JEV_WIRE.questions && part.state === request.state));
  assert.deepEqual(parts.flatMap(part => Object.keys(part.questions)), Object.keys(request.questions));
  let inFlight = 0, peak = 0;
  const call = (delays: Record<string, number>) => async (part: JevChoiceInput) => {
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise(resolve => setTimeout(resolve, delays[Object.keys(part.questions)[0]] ?? 0));
    inFlight--;
    return choices(part, { q_5: "b", q_200: "b" });
  };
  const forward = await sendJev(request, call({ q_0: 20, q_128: 10, q_256: 0 }));
  const backward = await sendJev(request, call({ q_0: 0, q_128: 10, q_256: 20 }));
  assert.deepEqual(forward, backward);
  assert.deepEqual(Object.keys(forward as object), Object.keys(request.questions));
  assert.equal((forward as Record<string, { choice: string }>).q_200.choice, "b");
  assert.ok(peak <= 4);
  const many = bigRequest(128 * 6);
  peak = 0;
  await sendJev(many, call({}));
  assert.ok(peak <= 4 && peak > 1, `peak ${peak}`);
});

test("a missing, repeated or foreign answer, a failed part, or an oversize state fails the whole call and invents nothing", async () => {
  const request = bigRequest(200);
  const parts = splitRequest(request);
  const good = parts.map(part => choices(part));
  assert.throws(() => mergeAnswers(parts, [good[0]]), /incomplete/);
  const missing = { ...good[1] } as Record<string, unknown>;
  delete missing[Object.keys(parts[1].questions)[0]];
  assert.throws(() => mergeAnswers(parts, [good[0], missing]), /mismatch/);
  assert.throws(() => mergeAnswers(parts, [good[0], { ...good[1], extra: good[0].q_0 }]), /mismatch/);
  assert.throws(() => mergeAnswers(parts, [good[0], good[0]]), /mismatch/);
  assert.throws(() => mergeAnswers(parts, [good[0], null]), /invalid/);
  const repeated: JevChoiceInput[] = [{ state: "s", questions: { q_0: parts[0].questions.q_0 } }, { state: "s", questions: { q_0: parts[0].questions.q_0 } }];
  assert.throws(() => mergeAnswers(repeated, [choices(repeated[0]), choices(repeated[1])]), /duplicate/);
  await assert.rejects(sendJev(request, async part => {
    if (Object.keys(part.questions)[0] === "q_128") throw new Error("part failed");
    return choices(part);
  }), /part failed/);
  await assert.rejects(callAll([bigRequest(1), bigRequest(1)], async () => { throw new Error("x"); }), /x/);
  assert.throws(() => splitRequest(bigRequest(200, "x".repeat(JEV_WIRE.stateChars + 1))), /too_large/);
  const wide = bigRequest(1);
  wide.questions.q_0 = { type: "choice", instructions: "x", criteria: Object.fromEntries(Array.from({ length: 257 }, (_, i) => [`c${i}`, "c"])) };
  assert.throws(() => splitRequest(wide), /too_large/);
});

const utterance = "右端は尖っています。下は水平です。同じ形ですか？足は短いです。";
const history = (count: number) => createTrialMemory({
  newIssues: Array.from({ length: count }, (_, index) => ({ id: `o${index}`, point: `端${index}`, figures: [figures[index % 2]], evidence: [] })),
  attempts: [{ issueId: "o0", attempt: { id: "held", turn: 1, evidence: [], kind: "hold", origin: { kind: "ai" } } }],
});
const twoTurns = [{ turn: 1, speaker: "ai", text: "どんな形ですか。" }, { turn: 2, speaker: "human", text: utterance }] as const;

function recording(program: (request: JevChoiceInput, stage: string) => Record<string, string>) {
  const calls: { stage: string; request: JevChoiceInput }[] = [];
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      calls.push({ stage, request });
      return choices(request, program(request, stage));
    },
    generate: async () => "そうですね。",
  });
  return { runtime, calls };
}
const withinLimits = (calls: readonly { request: JevChoiceInput }[]) => calls.every(({ request }) =>
  Object.keys(request.questions).length <= JEV_WIRE.questions && request.state.length <= JEV_WIRE.stateChars);

test("20 open issues and a four-part utterance: all are sorted, every call fits, and the old held issue stays waiting", async () => {
  // Triage is answered by choosing the first label, which is "unrelated".
  const { runtime, calls } = recording(() => ({}));
  const result = await runtime.runTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: history(20) }, "bypass-enabled");
  assert.equal(result.status, "published");
  assert.ok(withinLimits(calls));
  const sorted = result.prepared.triage;
  assert.ok(sorted);
  assert.deepEqual(sorted.requests.flatMap(request => Object.keys(request.questions)), Array.from({ length: 20 }, (_, index) => `triage_o${index}`));
  assert.equal(result.prepared.recognition.status, "ok");
  const issues = result.selected.plan.issues;
  assert.ok(issues.some(({ subject, action }) => subject.id === "o0" && action.kind === "unrelated_this_turn"), "held issue is still waiting");
  const o0 = result.state.memory.issues.find(issue => issue.id === "o0");
  assert.equal(o0?.resolution, null);
  assert.equal(o0?.attempts.at(-1)?.kind, "hold");
});

test("a single-call turn keeps its stage and question names", async () => {
  const { runtime, calls } = recording(() => ({}));
  const result = await runtime.runTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: history(2) }, "bypass-enabled");
  assert.equal(result.prepared.triage, undefined);
  assert.deepEqual(calls.filter(({ stage }) => stage === "prestage").length, 1);
  assert.ok(Object.keys(calls[0].request.questions).some(name => /^link_0_/.test(name)));
});

test("135 open issues are sorted in several calls, none dropped", async () => {
  const { runtime, calls } = recording(() => ({}));
  const prepared = await runtime.prepareTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: history(135) });
  assert.ok(prepared.triage && prepared.triage.requests.length >= 2);
  assert.deepEqual(prepared.triage.requests.flatMap(request => Object.keys(request.questions)).length, 135);
  assert.ok(withinLimits(calls));
  assert.equal(prepared.recognition.status, "ok");
});

test("active and uncertain issues alone can exceed one call: the detail is split, not cut, and merged", async () => {
  const { runtime, calls } = recording((request, stage) => stage === "prestage" && request.questions.triage_o0
    ? Object.fromEntries(Object.keys(request.questions).map((name, index) => [name, index % 2 ? "uncertain" : "active"])) : {});
  const prepared = await runtime.prepareTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: history(20) });
  const detail = calls.filter(({ request }) => !request.questions.triage_o0 && request.questions.attention);
  assert.ok(Object.keys(prepared.prestageRequest.questions).length > JEV_WIRE.questions, "the whole detail does not fit one call");
  assert.ok(calls.filter(({ stage, request }) => stage === "prestage" && !request.questions.triage_o0).length >= 3);
  assert.ok(withinLimits(calls));
  assert.ok(detail.length <= 1, "the shared questions are asked once");
  assert.deepEqual(Object.keys(prepared.prestageAnswers as object), Object.keys(prepared.prestageRequest.questions));
  assert.equal(prepared.recognition.status, "ok");
  const links = Object.keys(prepared.prestageRequest.questions).filter(name => name.startsWith("link_"));
  assert.ok(links.length >= 20 * 3, `${links.length}`);
});

test("one failed part of the detail makes the whole first stage unavailable: nothing is read as unrelated or resolved", async () => {
  let seen = 0;
  const runtime = createTrialTurns(trial, {
    jev: async (request, stage) => {
      if (stage === "prestage" && !request.questions.triage_o0 && ++seen === 2) throw new Error("part failed");
      return choices(request, request.questions.triage_o0 ? Object.fromEntries(Object.keys(request.questions).map(name => [name, "active"])) : {});
    },
    generate: async () => "そうですね。",
  });
  const prepared = await runtime.prepareTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: history(20) });
  assert.equal(prepared.recognition.status, "unavailable");
  assert.equal(prepared.prestageAnswers, null);
});

test("a later turn that touches the old held issue brings it back: sorted active, linked, and acted on", async () => {
  const first = recording(() => ({}));
  const one = await first.runtime.runTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: history(20) }, "bypass-enabled");
  assert.equal(one.status, "published");
  const followUp = "さっきの端0の点ですが、やはり尖って見えます。";
  const publicTurns = [...twoTurns, one.published, { turn: 4, speaker: "human", text: followUp }] as const;
  const { runtime, calls } = recording((request, stage) => {
    if (request.questions.triage_o0) return { triage_o0: "active" };
    if (stage === "prestage") {
      const state = JSON.parse(request.state) as { currentHuman: string[] };
      return Object.fromEntries(Object.keys(request.questions).filter(name => name.startsWith("link_0_") && state.currentHuman.some(id => name.endsWith(id))).map(name => [name, "continues"]));
    }
    return request.questions.turn_plan ? { turn_plan: "stay" } : {};
  });
  const two = await runtime.runTurn({ task: "図形の呼び名", publicTurns, priorState: one.state }, "bypass-enabled");
  assert.ok(withinLimits(calls));
  assert.equal(two.prepared.recognition.status, "ok");
  const action = two.status === "published" ? two.selected.plan.issues.find(({ subject }) => subject.id === "o0")?.action.kind : undefined;
  assert.ok(action && action !== "unrelated_this_turn" && action !== "no_issue", `o0 action ${action}`);
});

test("both conditions send the same Jev payloads when the first stage is split", async () => {
  const sent: string[][] = [[], []];
  for (const [index, strategy] of (["bypass-enabled", "repair-first"] as const).entries()) {
    const runtime = createTrialTurns(trial, {
      jev: async (request, stage) => { sent[index].push(`${stage}:${JSON.stringify(request)}`); return choices(request); },
      generate: async () => "そうですね。",
    });
    await runtime.runTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: history(20) }, strategy);
  }
  assert.ok(sent[0].length >= 2);
  assert.deepEqual(sent[0], sent[1]);
  assert.doesNotMatch(sent[0].join(""), /bypass-enabled|repair-first/);
});

test("45 issues all active: the human-request direction passes one question's choice limit, so its destination gets its own question", async () => {
  const { runtime, calls } = recording((request, stage) => stage === "prestage" && request.questions.triage_o0
    ? Object.fromEntries(Object.keys(request.questions).map(name => [name, "active"])) : {});
  const prepared = await runtime.prepareTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: history(45) });
  assert.equal(prepared.recognition.status, "ok");
  assert.ok(withinLimits(calls));
  assert.ok(calls.every(({ request }) => Object.values(request.questions).every(({ criteria }) => Object.keys(criteria).length <= JEV_WIRE.choices)));
  assert.ok(prepared.prestageRequest.questions.request_destination_0, "行き先は別の設問");
  const lookup = (label: string) => Object.keys(prepared.prestageRequest.questions.request_direction.criteria).includes(label);
  assert.ok(lookup("advance_0_specified"));
});

test("a request whose shared state passes the limit continues with a marked projection: 80 issues all active", async () => {
  const { runtime, calls } = recording((request, stage) => stage === "prestage" && request.questions.triage_o0
    ? Object.fromEntries(Object.keys(request.questions).map(name => [name, "active"])) : {});
  const prepared = await runtime.prepareTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: history(80) });
  assert.equal(prepared.recognition.status, "ok");
  assert.ok(prepared.prestageAnswers);
  assert.ok(withinLimits(calls));
  assert.ok(calls.some(({ request }) => JSON.parse(request.state).inputBudget?.judgmentIncomplete));
  assert.equal(prepared.prior.issues.length, 80, "only the outgoing view is pruned");
});

test("the overflow layout of the direction question decodes a specified destination exactly like the single layout", () => {
  const decodeWith = (count: number) => {
    const memory = history(count);
    const table = buildEvidenceTable({ publicTurns: twoTurns, existingIssues: memory.issues, quotes: [] });
    const asked = buildHumanRequestQuestions(table, figures);
    const quote = table.currentHuman[0];
    const target = `論点 o${count - 1}へ移るか`;
    const single = Object.entries(asked.questions.request_direction.criteria).find(([label, text]) => label.startsWith("advance_0_") && text.includes(target));
    const answers: Record<string, string> = Object.fromEntries(Object.keys(asked.questions).map(name => [name, Object.keys(asked.questions[name].criteria)[0]]));
    if (single) {
      answers.request_direction = single[0];
    } else {
      answers.request_direction = "advance_0_specified";
      const destination = Object.entries(asked.questions.request_destination_0.criteria).find(([, text]) => text === `論点 o${count - 1}`)![0];
      answers.request_destination_0 = destination;
    }
    return { quote, direction: asked.decode(answers).direction, layout: single ? "single" : "overflow" };
  };
  const small = decodeWith(5), large = decodeWith(60);
  assert.equal(small.layout, "single");
  assert.equal(large.layout, "overflow");
  for (const [row, id] of [[small, "o4"], [large, "o59"]] as const) {
    assert.deepEqual(row.direction, { kind: "advance", initiator: "human", quoteId: row.quote,
      requestedWork: { kind: "specified", destination: { kind: "issue", issueId: id } } });
  }
});

// A long record: every issue has been worked several times over several turns.
const worked = (count: number) => createTrialMemory({
  newIssues: Array.from({ length: count }, (_, index) => ({ id: `o${index}`, point: `端${index}`, figures: [figures[index % 2]], evidence: [] })),
  attempts: Array.from({ length: count }, (_, index) => ([
    { issueId: `o${index}`, attempt: { id: `a${index}_r`, turn: 1, evidence: [], kind: "repair_now" as const } },
    { issueId: `o${index}`, attempt: { id: `a${index}_h`, turn: 1, evidence: [], kind: "hold" as const, origin: { kind: "ai" as const } } },
    { issueId: `o${index}`, attempt: { id: `a${index}_v`, turn: 1, evidence: [], kind: "revisit" as const } },
    { issueId: `o${index}`, attempt: { id: `a${index}_c`, turn: 1, evidence: [], kind: "carry" as const, origin: { kind: "ai" as const }, destination: { kind: "figure" as const, figureId: figures[0] } } },
  ])).flat(),
});

for (const count of [20, 35]) {
  test(`${count} open issues with accumulated attempts: plan and plan_details stay within the state limit and keep every waiting issue`, async () => {
    // Only o0 is touched by the utterance; the rest wait. The plan goes through its route and detail stages.
    const { runtime, calls } = recording((request, stage) => {
      if (request.questions.triage_o0) return { triage_o0: "active" };
      if (stage === "prestage") return Object.fromEntries(Object.keys(request.questions).filter(name => name.startsWith("link_0_")).map(name => [name, "continues"]));
      return {};
    });
    const result = await runtime.runTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: worked(count) }, "bypass-enabled");
    assert.equal(result.status, "published");
    const planCalls = calls.filter(({ stage }) => stage === "plan" || stage === "plan_details");
    assert.deepEqual([...new Set(planCalls.map(({ stage }) => stage))].sort(), ["plan", "plan_details"]);
    assert.ok(planCalls.every(({ request }) => request.state.length <= JEV_WIRE.stateChars), planCalls.map(({ request }) => request.state.length).join());
    const route = planCalls.find(({ stage }) => stage === "plan")!;
    const state = JSON.parse(route.request.state) as { subjects: { id: string }[]; onIssues: { id: string }[] };
    const ids = Array.from({ length: count }, (_, index) => `o${index}`);
    assert.deepEqual(state.subjects.map(({ id }) => id), ids);
    assert.deepEqual(state.onIssues.map(({ id }) => id), ids);
    assert.equal(route.request.questions.revisit_destination, undefined);
    assert.equal(result.selected.plan.waitingIssueCount, count - 1);
    const actions = new Map(result.selected.plan.issues.map(({ subject, action }) => [subject.id, action.kind]));
    assert.ok(ids.slice(1).every(id => actions.get(id) === "unrelated_this_turn"), "every waiting issue is kept as waiting");
  });
}

test("a normal-sized plan state keeps its usual form", async () => {
  const { runtime, calls } = recording((request): Record<string, string> => request.questions.triage_o0 ? { triage_o0: "active" } : {});
  await runtime.runTurn({ task: "図形の呼び名", publicTurns: twoTurns, prior: worked(2) }, "bypass-enabled");
  const route = calls.find(({ stage }) => stage === "plan");
  if (route) assert.ok(Array.isArray((JSON.parse(route.request.state) as { relationAssessment: { assessed: unknown } }).relationAssessment.assessed));
});
