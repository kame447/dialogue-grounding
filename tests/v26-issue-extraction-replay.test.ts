import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V26_STRATEGY_POLICY } from "../dialogue-model/runtime/v26/contract.ts";
import type { LocalIssue, PartnerClaimInput, TroubleCandidate } from "../dialogue-model/runtime/v26/contract.ts";
import { claim, generation, slots } from "./support/v26-scenarios/fixtures.ts";
import { adapter } from "./support/v26-scenarios/integrated.ts";
import { descriptionDenial, twoRepairQuestions } from "./support/v26-scenarios/issue-extraction-cases.ts";
import { replayScenario, STRATEGIES } from "./support/v26-scenarios/replay.ts";
import type { ReplayedTurn } from "./support/v26-scenarios/replay.ts";

type PublishedTurn = Extract<ReplayedTurn, { status: "published" }>;
const [a, b] = slots;

function published(turn: ReplayedTurn): PublishedTurn {
  assert.ok(turn.status === "published");
  return turn;
}

function stateSentTo(turn: PublishedTurn, phase: "prestage" | "plan") {
  const calls = turn.requests.filter(call => call.provider === "jev" && call.phase === phase);
  assert.equal(calls.length, 1);
  return JSON.parse(JSON.parse(calls[0].body).state);
}

function issueAbout(turn: PublishedTurn, point: string): LocalIssue {
  const issue = turn.memory.common.issues.find(row => row.point === point);
  assert.ok(issue, point);
  return issue;
}

function questionAt(turn: PublishedTurn, source: PublishedTurn, quote: string) {
  const question = turn.memory.qa.find(row => row.questionQuote === quote && row.askedBy === "ai");
  assert.ok(question, quote);
  assert.equal(question.questionTurn, source.publication.turn);
  return question;
}

function checkedReply(turn: PublishedTurn, first: PublishedTurn, quote: string, act: "assert" | "deny", answersChecked: "yes" | "no") {
  const { claims } = JSON.parse(stateSentTo(turn, "prestage").memoState) as { claims: PartnerClaimInput[] };
  assert.equal(claims.length, 1);
  const [claim] = claims;
  assert.deepEqual({ quote: claim.quote, act: claim.act, answersChecked: claim.answersChecked, targets: claim.targets,
    answersTurn: claim.answersTurn, verified: claim.verified },
  { quote, act, answersChecked, targets: [a], answersTurn: first.publication.turn, verified: true });
  assert.ok(!Object.hasOwn(claim, "answersQuote"), "the internal antecedent quote stays out of the prestage request");
}

function planning(turn: PublishedTurn) {
  const { troubles } = stateSentTo(turn, "plan") as { troubles: TroubleCandidate[] };
  assert.deepEqual(troubles, turn.record.troubles);
  assert.ok(turn.record.plan);
  assert.deepEqual(turn.record.plan.troubles.map(({ source, handling }) => [source, handling]),
    troubles.map(({ id }) => [id, "none"]), "Jev selects none for each candidate in the reply turn");
  assert.deepEqual(turn.record.executed, []);
  return troubles;
}

function initialRepair(turn: PublishedTurn, point: string, figure: string) {
  const issue = issueAbout(turn, point);
  assert.equal(issue.state, "open");
  assert.deepEqual(issue.figures, [figure]);
  assert.deepEqual(issue.tried, [{ turn: turn.publication.turn, what: "repair_now", answered: false }]);
  return issue;
}

// Without hold/carry, replayScenario requires byte equality for all stages
// on both turns, including prestage and plan, before the assertions below.
test("v26 v2 extraction F1 keeps a denial of the description separate from the repair question", async () => {
  const { scenario, problem, question, denial } = descriptionDenial;
  const [firstPair, replyPair] = await replayScenario(scenario, adapter, { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY });
  const actual = STRATEGIES.map(strategy => {
    const first = published(firstPair[strategy]);
    const reply = published(replyPair[strategy]);
    const issue = initialRepair(first, problem, a);
    checkedReply(reply, first, denial, "deny", "no");
    const q = questionAt(reply, first, question);
    const candidates = planning(reply).map(({ kind, figures, point, issueId, evidence }) => ({ kind, figures, point, issueId, evidence }));
    return { strategy, question: { issueId: q.issueId, status: q.status, answer: q.answer }, candidates, issues: reply.memory.common.issues };
  });
  assert.deepEqual(actual, STRATEGIES.map(strategy => {
    const first = published(firstPair[strategy]);
    const reply = published(replyPair[strategy]);
    const issue = issueAbout(first, problem);
    return {
      strategy, question: { issueId: issue.id, status: "open", answer: null },
      candidates: [{ kind: "denial_or_retraction", figures: [a], point: denial, issueId: null,
        evidence: [{ turn: reply.record.turnIndex, speaker: "human", quote: denial }] }],
      issues: [issue],
    };
  }), "only the independent denial reaches Jev, and the unanswered repair stays open when Jev chooses none");
});

test("v26 v2 extraction F3 closes only the issue whose question was answered", async () => {
  const { scenario, problems: [problemA, problemB], questions: [questionA, questionB], answer } = twoRepairQuestions;
  const actual = [];
  const expected = [];
  const [firstPair, replyPair] = await replayScenario(scenario, adapter, { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY });
  for (const strategy of STRATEGIES) {
    const first = published(firstPair[strategy]);
    const reply = published(replyPair[strategy]);
    assert.equal(first.memory.common.issues.length, 2);
    assert.equal(reply.memory.common.issues.length, 2);
    const issueA = initialRepair(first, problemA, a);
    const issueB = initialRepair(first, problemB, b);
    checkedReply(reply, first, answer, "assert", "yes");
    const selectedQuestion = questionAt(reply, first, questionA);
    const otherQuestion = questionAt(reply, first, questionB);
    const recordedAnswer = { turn: reply.record.turnIndex, quote: answer, polarity: "content" };
    assert.deepEqual(selectedQuestion.answer, recordedAnswer);
    assert.deepEqual([selectedQuestion.figures, otherQuestion.figures], [[a], [b]]);
    assert.equal(selectedQuestion.status, "answered");
    assert.equal(otherQuestion.status, "open");
    assert.equal(otherQuestion.answer, null);
    assert.deepEqual(issueAbout(reply, problemB), issueB, "the unanswered issue keeps its evidence and history");
    const resolved = issueAbout(reply, problemA);
    actual.push({
      strategy, questionIssues: [selectedQuestion.issueId, otherQuestion.issueId],
      candidates: planning(reply).map(({ issueId, figures }) => ({ issueId, figures })),
      state: resolved.state, answered: resolved.tried, hasAnswerEvidence: resolved.evidence.some(row =>
        row.turn === recordedAnswer.turn && row.speaker === "human" && row.quote === answer),
    });
    expected.push({
      strategy, questionIssues: [issueA.id, issueB.id], candidates: [{ issueId: issueA.id, figures: [a] }],
      state: "resolved", answered: issueA.tried.map(row => ({ ...row, answered: true })), hasAnswerEvidence: true,
    });
  }
  assert.deepEqual(actual, expected, "each question links to its own issue, and only the answered repair reaches Jev and closes");
});

test("F3 leaves two questions for the same repair issue unlinked", async () => {
  const { scenario, question, problem } = descriptionDenial;
  const secondQuestion = "枝の先のへこみは深いですか？";
  const probe = { ...scenario, id: "f3-two-questions-for-one-issue", turns: [{
    ...scenario.turns[0],
    generated: generation(question + secondQuestion),
    aiClaims: [claim(question, "part", [a], "ask"), claim(secondQuestion, "part", [a], "ask")],
  }, twoRepairQuestions.scenario.turns[1]] };
  const [first, reply] = await replayScenario(probe, adapter, { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY });
  for (const strategy of STRATEGIES) {
    const before = published(first[strategy]), after = published(reply[strategy]);
    assert.equal(questionAt(after, before, question).issueId, null);
    assert.equal(questionAt(after, before, secondQuestion).issueId, null);
    assert.equal(issueAbout(after, problem).state, "open");
  }
});

test("F3 retains the v1 single-question link when the question has no figure", async () => {
  const { scenario, question, problem } = descriptionDenial;
  const probe = { ...scenario, id: "f3-single-unscoped-question", turns: [{
    ...scenario.turns[0],
    generated: generation(question),
    aiClaims: [claim(question, "part", [], "ask")],
  }, twoRepairQuestions.scenario.turns[1]] };
  for (const strategyPolicy of [V26_STRATEGY_POLICY, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY] as const) {
    const [first, reply] = await replayScenario(probe, adapter, { strategyPolicy });
    for (const strategy of STRATEGIES) {
      const before = published(first[strategy]), after = published(reply[strategy]);
      assert.equal(questionAt(after, before, question).issueId, issueAbout(before, problem).id);
    }
  }
});

const legacyFixtures = [
  { scenario: descriptionDenial.scenario, sha256: "0c62c41bd941e560bb140f2bfb0aa437a1ae6851393368d181f01765538491da" },
  { scenario: twoRepairQuestions.scenario, sha256: "9331324ef7bc9fc7f66bb1f6049ac3b14d73aaa64a96f01a2f06390ffabe7011" },
];

for (const { scenario, sha256 } of legacyFixtures) {
  test(`v26 v1 extraction preserves caeb033 bytes: ${scenario.id}`, async t => {
    // Time is pinned so the full record and settled state can be compared by
    // digest without deleting fields from the serialized legacy artifacts.
    t.mock.method(performance, "now", () => 100);
    const committed: string[] = [];
    const paired = await replayScenario(scenario, {
      ...adapter,
      async afterPublication(runtime, publishedState, events) {
        const settled = await adapter.afterPublication!(runtime, publishedState, events);
        committed.push(JSON.stringify(settled));
        return settled;
      },
    }, { strategyPolicy: V26_STRATEGY_POLICY });
    const turns = paired.flatMap(pair => STRATEGIES.map(strategy => {
      const turn = published(pair[strategy]);
      const requests = turn.requests.map(({ provider, phase, body }) => ({ provider, phase, body }))
        .sort((left, right) => left.phase.localeCompare(right.phase) || left.provider.localeCompare(right.provider));
      return { record: turn.record, requests };
    }));
    const actual = createHash("sha256").update(JSON.stringify({ turns, committed })).digest("hex");
    assert.equal(actual, sha256, "v1 request, turn record and settled state bytes");
  });
}
