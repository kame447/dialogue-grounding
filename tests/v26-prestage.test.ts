import assert from "node:assert/strict";
import test from "node:test";
import type { LocalGroundingOptions, LocalOwnAnchor, LocalOwnImage } from "../dialogue-model/runtime/local-grounding/contract.ts";
import { createReferenceGraph } from "../dialogue-model/runtime/memory/reference-graph.mjs";
import type { HumanBatchTurn, PlanTransport, PublicTurn } from "../dialogue-model/runtime/v26/contract.ts";
import { extractHumanBatch, runPrestageJev } from "../dialogue-model/runtime/v26/prestage.ts";

const slots = ["own-a", "own-b", "own-c"];
const ownImage: LocalOwnImage = { mimeType: "image/png", base64: "c3ludGhldGlj" };
const ownAnchors: LocalOwnAnchor[] = slots.map((id, x) => ({ id, bbox: { x, y: 0, w: 1, h: 1 }, centroid: { x, y: 0 } }));
const turns: readonly HumanBatchTurn[] = [
  { id: "event-a", turn: 3, text: "下側が広がっています。" },
  { id: "event-b", turn: 4, text: "上側には短い突起があります。" },
];
const publicTurns: readonly PublicTurn[] = [
  { turn: 2, speaker: "ai", text: "どんな形に見えますか？" },
  ...turns.map(({ turn, text }) => ({ turn, speaker: "human" as const, text })),
  { turn: 5, speaker: "ai", text: "FUTURE_CANARY" },
];

function mockGrounding(calls: string[], failTurn?: number): LocalGroundingOptions & { ownImage: LocalOwnImage; ownAnchors: LocalOwnAnchor[] } {
  return { ownImage, ownAnchors, timeoutMs: 1000,
    extractor: { async extract(input) {
      calls.push(`extract:${input.turn}`);
      assert.ok(input.publicTurns.every(turn => turn.turn <= input.turn));
      if (input.turn === failTurn) throw new Error("synthetic extraction failure");
      const quote = input.publicTurns.find(turn => turn.turn === input.turn && turn.speaker === "human")!.text;
      return [{ segmentId: "s1", quote, targets: [slots[0]], aspect: "contour", proposition: quote,
        name: null, linkedIssueId: null, respondsToTurn: null }];
    } },
    classifier: { async classify(input, options) {
      calls.push(`classify:${input.turn}`);
      assert.equal(options?.answerField, true);
      if (input.turn === 4) assert.ok(input.priorClaims.some(claim => claim.sourceTurn === 3));
      return input.segments.map(segment => ({ segmentId: segment.segmentId, act: "assert", respondsToClaimId: null, rawScore: 0.6, answersChecked: "no" }));
    } },
  };
}

test("every human turn goes through the existing local stages once, with earlier claims visible and a detached graph preview", async () => {
  const graph = createReferenceGraph({ slots });
  const before = structuredClone(graph);
  const calls: string[] = [];
  const result = await extractHumanBatch({ localGrounding: mockGrounding(calls) }, {
    batch: turns, publicTurns, graph, observationMemo: null, slots,
  });
  assert.equal(result.status, "ok");
  assert.deepEqual(calls, ["extract:3", "classify:3", "extract:4", "classify:4"]);
  assert.deepEqual(result.claims.map(({ turn, quote, verified }) => ({ turn, quote, verified })), turns.map(turn => ({ turn: turn.turn, quote: turn.text, verified: true })));
  assert.deepEqual(result.research.map(row => (row as { lastEventId: string }).lastEventId), turns.map(turn => turn.id));
  const preview = result.graphUpdate as { revision: number; lastTurn: number; records: { sourceTurn: number }[] };
  assert.equal(preview.revision, 2);
  assert.equal(preview.lastTurn, 4);
  assert.deepEqual(preview.records.map(record => record.sourceTurn), [3, 4]);
  assert.deepEqual(graph, before);
});

test("a single human turn preserves a rejected reply for QA, including opaque segment IDs shared with the classifier", async () => {
  const graph = createReferenceGraph({ slots });
  const human = { id: "answer-a", turn: 3, text: "ええ、下側にあります。" };
  const question = "突起は下側にありますか？";
  const issue = "3:pub1";
  const initialUpdate = { turn: human.turn, expectedRevision: graph.revision, operations: [
    { id: issue, kind: "claim", issueId: issue, targets: [slots[0]], aspect: "part", act: "ask", proposition: question,
      name: null, speaker: "ai", sourceTurn: 2, quote: question, respondsTo: null, source: "ai_hypothesis" },
  ] };
  const calls: string[] = [];
  const local = mockGrounding(calls);
  local.extractor.extract = async () => {
    calls.push("extract");
    return ["checked", "unrelated-target"].map((segmentId, index) => ({ segmentId, quote: human.text, targets: [slots[index]],
      aspect: "part", proposition: human.text, name: null, linkedIssueId: issue, respondsToTurn: 2 }));
  };
  local.classifier.classify = async (input, options) => {
    calls.push("classify");
    assert.equal(options?.answerField, true);
    assert.deepEqual(input.segments.map(segment => segment.segmentId), ["checked", "unrelated-target"]);
    return input.segments.map(segment => ({ segmentId: segment.segmentId, act: "agree", respondsToClaimId: issue, rawScore: 0.7, answersChecked: "yes" }));
  };
  const result = await extractHumanBatch({ localGrounding: { ...local, initialUpdate } }, {
    batch: [human], publicTurns: [{ turn: 2, speaker: "ai", text: question }, { turn: 3, speaker: "human", text: human.text }],
    graph, observationMemo: null, slots,
  });
  assert.equal(result.status, "ok");
  assert.deepEqual(calls, ["extract", "classify"]);
  assert.deepEqual(result.claims, [true, false].map((verified, index) => ({ turn: 3, speaker: "human", quote: human.text,
    act: "agree", aspect: "part", targets: [slots[index]], name: null, answersTurn: 2, verified, answersChecked: "yes", issueId: issue })));
  assert.deepEqual((result.graphUpdate as { records: { id: string }[] }).records.map(record => record.id), [issue, "3:local1"]);
});

test("a local failure preserves the earlier batch work and records the failed turn", async () => {
  const graph = createReferenceGraph({ slots });
  const calls: string[] = [];
  const result = await extractHumanBatch({ localGrounding: mockGrounding(calls, 4) }, {
    batch: turns, publicTurns, graph, observationMemo: null, slots,
  });
  assert.equal(result.status, "partial");
  assert.deepEqual(calls, ["extract:3", "classify:3", "extract:4"]);
  assert.deepEqual(result.claims.map(claim => claim.turn), [3]);
  assert.deepEqual(result.research.map(row => (row as { localStatus: string }).localStatus), ["ok", "error"]);
});

test("a short checked answer rewritten as a backchannel keeps its original classification for QA", async () => {
  const graph = createReferenceGraph({ slots });
  const human = { id: "answer-a", turn: 3, text: "はい。" };
  const question = "下側に切れ込みがありますか？";
  const issue = "3:pub1";
  const initialUpdate = { turn: 3, expectedRevision: graph.revision, operations: [
    { id: issue, kind: "claim", issueId: issue, targets: [slots[0]], aspect: "part", act: "ask", proposition: question,
      name: null, speaker: "ai", sourceTurn: 2, quote: question, respondsTo: null, source: "ai_hypothesis" },
  ] };
  const local = mockGrounding([]);
  local.extractor.extract = async () => [{ segmentId: "s1", quote: human.text, targets: [slots[0]], aspect: "part",
    proposition: human.text, name: null, linkedIssueId: issue, respondsToTurn: 2 }];
  let answersChecked: "yes" | "no" = "yes";
  local.classifier.classify = async () => [{ segmentId: "s1", act: "agree", respondsToClaimId: issue, rawScore: 0.7, answersChecked }];
  const run = () => extractHumanBatch({ localGrounding: { ...local, initialUpdate } }, {
    batch: [human], publicTurns: [{ turn: 2, speaker: "ai", text: question }, { turn: 3, speaker: "human", text: human.text }],
    graph, observationMemo: null, slots,
  });
  const result = await run();
  assert.equal(result.status, "ok");
  assert.deepEqual(result.claims.map(({ quote, act, verified, answersTurn, answersChecked, targets }) =>
    ({ quote, act, verified, answersTurn, answersChecked, targets })), [
    { quote: human.text, act: "acknowledge", verified: true, answersTurn: null, answersChecked: "yes", targets: [] },
    { quote: human.text, act: "agree", verified: false, answersTurn: 2, answersChecked: "yes", targets: [slots[0]] },
  ]);
  assert.equal(result.claims[1].issueId, issue);
  assert.deepEqual((result.graphUpdate as { records: { act: string }[] }).records.map(record => record.act), ["ask", "acknowledge"]);
  answersChecked = "no";
  assert.deepEqual((await run()).claims.map(({ act, verified }) => ({ act, verified })), [{ act: "acknowledge", verified: true }]);
});

const undecidable = [{ figureId: slots[1], point: "突起の外周が途中で折れているか。" }];
const prestageInput = { latestHuman: turns[1], publicTurns, batch: turns, memoState: "検証済みの局所主張", slots, undecidable };
const options = { timeoutMs: 1000 };
const humanReferent = { figure_0: 0.03, figure_1: 0.05, figure_2: 0.02, none: 0.4, multiple: 0.5 };
const difficulty = { none: 0.11, difficulty: 0.3, mismatch: 0.28, retraction: 0.12, unidentified: 0.19 };
const noSignal = { none: 1, difficulty: 0, mismatch: 0, retraction: 0, unidentified: 0 };
const signalScores = { human_signal_0: difficulty, human_signal_1: noSignal };
const failedSignal = (turn: number) => ({ turn, status: "failed", signal: null, scores: null });

test("one Jev request carries referent, observation need and a signal question for every utterance", async () => {
  const requests: Parameters<PlanTransport["choose"]>[0][] = [];
  const transport: PlanTransport = { async choose(request, callOptions) {
    requests.push(request);
    assert.equal(callOptions.timeoutMs, options.timeoutMs);
    return { scores: { human_referent: humanReferent, reobservation_need: { none: 0.2, candidate_0: 0.8 }, ...signalScores },
      choices: null, model: "mock-jev" };
  } };
  const result = await runPrestageJev(transport, prestageInput, options);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].questions.human_referent.choices, ["figure_0", "figure_1", "figure_2", "none", "multiple"]);
  assert.deepEqual(requests[0].questions.reobservation_need.choices, ["none", "candidate_0"]);
  assert.deepEqual(Object.keys(requests[0].questions), ["human_referent", "reobservation_need", "human_signal_0", "human_signal_1"]);
  for (const [index, key] of Object.keys(signalScores).entries()) {
    const question = requests[0].questions[key];
    assert.deepEqual(question.choices, Object.keys(noSignal));
    assert.ok(question.prompt.includes(`humanBatch[${index}]`));
    assert.doesNotMatch(question.prompt, /M[0-4]|P[1-6]|repair-first|bypass-enabled|やり過ごし|ハト|ペンギン/u);
    // A filler or a backchannel alone is not an understanding difficulty (the program never maps fillers to a signal).
    assert.match(question.prompt, /相づちやフィラー/u);
    assert.match(question.prompt, /フィラーだけで difficulty にしないでください。/u);
  }
  const state = JSON.parse(requests[0].state);
  assert.deepEqual(state.latestHuman, { turn: turns[1].turn, text: turns[1].text });
  assert.deepEqual(state.humanBatch, turns.map(({ turn, text }) => ({ turn, text })));
  assert.doesNotMatch(requests[0].state, /FUTURE_CANARY|event-a|event-b/u);
  assert.deepEqual(result.referent, { status: "ok", turn: 4, choice: "multiple",
    scores: { "own-a": 0.03, "own-b": 0.05, "own-c": 0.02, none: 0.4, multiple: 0.5 } });
  assert.deepEqual(result.reobservationNeed, { status: "ok", needed: true, ...undecidable[0] });
  assert.deepEqual(result.signals, [
    { turn: 3, status: "ok", signal: "difficulty", scores: difficulty },
    { turn: 4, status: "ok", signal: "none", scores: noSignal },
  ]);
  assert.equal(result.model, "mock-jev");
});

test("authoritative Jev choices take precedence over the highest scores in all three question types", async () => {
  const result = await runPrestageJev({ async choose() {
    return { scores: { human_referent: humanReferent, reobservation_need: { none: 0.8, candidate_0: 0.2 }, ...signalScores },
      choices: { human_referent: "figure_1", reobservation_need: "candidate_0", human_signal_0: "retraction", human_signal_1: "mismatch" }, model: "mock-jev" };
  } }, prestageInput, options);
  assert.deepEqual(result.referent, { status: "ok", turn: 4, choice: slots[1],
    scores: { "own-a": 0.03, "own-b": 0.05, "own-c": 0.02, none: 0.4, multiple: 0.5 } });
  assert.deepEqual(result.reobservationNeed, { status: "ok", needed: true, ...undecidable[0] });
  assert.deepEqual(result.signals, [
    { turn: 3, status: "ok", signal: "retraction", scores: difficulty },
    { turn: 4, status: "ok", signal: "mismatch", scores: noSignal },
  ]);
});

test("Jev omits the observation question with no candidates and reports a failed signal per utterance on transport failure", async () => {
  const without = await runPrestageJev({ async choose(request) {
    assert.deepEqual(Object.keys(request.questions), ["human_referent", "human_signal_0", "human_signal_1"]);
    return { scores: { human_referent: humanReferent, ...signalScores }, choices: null, model: null };
  } }, { ...prestageInput, undecidable: [] }, options);
  assert.equal(without.referent.status, "ok");
  assert.deepEqual(without.reobservationNeed, { status: "ok", needed: false, figureId: null, point: null });
  const failed = await runPrestageJev({ async choose() { throw new Error("synthetic Jev failure"); } }, prestageInput, options);
  assert.deepEqual(failed.referent, { status: "failed", turn: 4, choice: null, scores: null });
  assert.deepEqual(failed.reobservationNeed, { status: "failed", needed: false, figureId: null, point: null });
  assert.deepEqual(failed.signals, [failedSignal(3), failedSignal(4)]);
});

test("malformed individual answers preserve a usable referent and signal for another utterance", async () => {
  const result = await runPrestageJev({ async choose() {
    return { scores: { human_referent: humanReferent, reobservation_need: { none: 0, unoffered: 1 },
      human_signal_0: { ...difficulty, none: difficulty.difficulty }, human_signal_1: { ...noSignal, none: NaN } },
      choices: { human_referent: "unoffered", human_signal_0: "unoffered" }, model: "mock-jev" };
  } }, prestageInput, options);
  assert.equal(result.referent.status, "ok");
  assert.equal(result.referent.choice, "multiple");
  assert.deepEqual(result.reobservationNeed, { status: "failed", needed: false, figureId: null, point: null });
  assert.deepEqual(result.signals, [{ turn: 3, status: "ok", signal: "none", scores: { ...difficulty, none: difficulty.difficulty } }, failedSignal(4)]);
});
