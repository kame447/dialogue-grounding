import assert from "node:assert/strict";
import test from "node:test";
import { assertJevLimits } from "../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts";
import { aiHoldUsed, applyTrialUpdates } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import { buildRotationMemoryComparisonIndex } from "../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts";
import { createTrialTurns } from "../dialogue-model/runtime/jev-strategy-trial/turn.ts";
import { V38_DEFAULT_VARIANT, V38_COMPARISON_BASE_VARIANT, v38Context } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import { v38AdvanceCriterion } from "../dialogue-model/runtime/jev-strategy-trial/transition-v38.ts";
import type { JevChoiceInput } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import type { TrialMemory } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import type { PublicTurn, Strategy } from "../dialogue-model/runtime/v26/contract.ts";
import type { V38Variant } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import { anchors, observationMemo, ownImage } from "./support/v26-scenarios/fixtures.ts";

const withActual: V38Variant = { ...V38_COMPARISON_BASE_VARIANT, noProgressBasis: "same_distinction" };
const withoutActual: V38Variant = { ...withActual, info: "without_actual" };
type Scene = { history: PublicTurn[]; memory?: TrialMemory };
type Step = {
  variant?: V38Variant;
  strategy?: Strategy;
  choices?: Record<string, string>;
  speech?: string;
};
const task = "一緒に名前を決めよう。";
const comparisonIndex = buildRotationMemoryComparisonIndex(observationMemo);
async function step(scene: Scene, text: string, { variant = V38_DEFAULT_VARIANT, strategy = "bypass-enabled",
  choices = {}, speech = "根元に切れ込みはある？" }: Step = {}) {
  const human = { turn: scene.history.length + 1, speaker: "human", text } as const;
  const publicTurns = [...scene.history, human];
  const requests: { stage: string; request: JevChoiceInput }[] = [];
  const runtime = createTrialTurns({
    approval: { sha256: "synthetic", progressMode: "facts_and_judgment", planStateMode: "compact_with_evidence",
      timeouts: { localMs: 1000, observationMs: 1000, decisionMs: 1000, generationMs: 1000 } },
    own: { ownAnchors: anchors, ownImage }, observationMemo, comparisonIndex,
  }, {
    async extractSemanticUnits() { return { units: [{ text, start: 0, end: text.length }] }; },
    async jev(request, stage) {
      assertJevLimits(request);
      requests.push({ stage, request });
      return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
        const labels = Object.keys(criteria);
        const choice = choices[field] ?? labels[0];
        assert.ok(labels.includes(choice), `${field} missing ${choice}`);
        return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
      }));
    },
    async generate() { return speech; },
  }, { strictPrestage: true, agreedFixes: true, v38: v38Context(variant, "relative_90_180_270") });
  const result = await runtime.runTurn({ task, publicTurns, prior: scene.memory }, strategy);
  assert.equal(result.status, "published");
  const { recognition, prestageRequest, planRequest } = result.prepared;
  assert.equal(recognition.status, "ok");
  const next = { history: [...publicTurns, result.published], memory: structuredClone(result.state.memory) };
  return { next, result, requests, recognition, front: prestageRequest, plan: JSON.parse(planRequest.state) };
}

const open = (action = "repair_now", strategy: Strategy = "bypass-enabled") => step({ history: [] }, "鳥みたいに見える。", {
  choices: { new_gap_local_1: "unnarrowed", new_target_local_1: "figures_7", row_stay_0: action }, strategy,
});
const continues = { new_gap_local_1: "continues_0", outlook_0: "new_angle__benefit" };
const repeat = { ...continues, transition_0: "unchanged", progress_0: "no_gain" };

for (const [text, transition, gain] of [
  ["切れ込みのない一枚は除けるね。", "narrowed", "shared"],
  ["どちらも角が三つあるよ。", "unchanged", "shared"],
  ["根元はないよ。別の図形かも。", "widened", "shared"],
  ["まだ分からない。", "unchanged", "no_gain"],
  ["見づらいな。", "unknown", "unknown"],
] as const) test(`T5: ${transition} / ${gain} is about the preceding repair only`, async () => {
  const before = await open();
  assert.deepEqual(before.recognition.judgments, []);
  const { recognition, plan, next, front } = await step(before.next, text, {
    choices: { ...continues, transition_0: transition, progress_0: gain },
  });
  assert.equal(JSON.parse(front.state).progress.issueFacts[0].trial.gap.gapLabel, "unnarrowed");
  const prev = before.next.memory.issues[0].attempts[0];
  const pair = next.memory.issues[0].adjustments![0];
  assert.equal(pair.attempt?.id, prev.id);
  assert.equal(pair.attempt.kind, "repair_now");
  assert.equal(pair.attempt.origin, "ai");
  assert.equal(plan.evidence.quotes[pair.attempt.aiQuoteId].text, before.result.published.text);
  assert.deepEqual(pair.response, { status: "linked", links: [{ quoteId: recognition.evidence.currentHuman[0], relation: "continues" }] });
  assert.equal(pair.transition, transition);
  assert.equal(pair.actual, gain);
  assert.equal(pair.continueHere, "new_angle");
  assert.equal(pair.benefitElsewhere, "benefit");
  assert.deepEqual(plan.progressJudgments, [pair]);
  assert.notEqual(pair.attempt.id, next.memory.issues[0].attempts.at(-1)!.id);
});

test("T5: unclear response to multiple questions and an unrelated reply cannot count as a failed repair", async () => {
  const first = await step({ history: [] }, "二つとも気になる。", {
    choices: { new_gap_local_1: "explicit" }, speech: "先は二本？　根元も割れてる？",
  });
  const text = "そうだね。";
  const unclear = await step(first.next, text, { choices: {
    [`link_0_q_3_0_${text.length}`]: "uncertain", transition_0: "unknown", progress_0: "unknown",
  } });
  const uncertain = unclear.next.memory.issues[0].adjustments![0];
  assert.equal(uncertain.response.status, "unknown");
  assert.equal(uncertain.actual, "unknown");
  const other = await step(first.next, "船を先に見ているよ。", {
    choices: { transition_0: "not_applicable", progress_0: "not_applicable" },
  });
  assert.equal(other.next.memory.issues[0].adjustments![0].response.status, "absent");
  assert.equal(other.next.memory.issues[0].adjustments![0].transition, "not_applicable");
  assert.equal(other.plan.progress.issueFacts[0].trial.attemptCounts.total, 1);
});

test("T5: a reply to one of two points on the same turn is not a reply to the other", async () => {
  const first = await open();
  const original = first.next.memory.issues[0];
  const other = { ...original, id: "second", point: "根元の形", attempts: [{ ...original.attempts[0], id: "another" }] };
  const memory = { ...first.next.memory, issues: [original, other] };
  const { plan } = await step({ ...first.next, memory }, "先は二本。", { choices: {
    ...continues, transition_0: "narrowed", progress_0: "shared", transition_1: "not_applicable", progress_1: "not_applicable",
  } });
  const [one, two] = plan.progressJudgments;
  assert.equal(one.attempt.turn, two.attempt.turn);
  assert.equal(one.response.status, "linked");
  assert.equal(two.attempt.id, "another");
  assert.deepEqual(two.response, { status: "absent", links: [] });
});

test("T5: an explicit answer to an older question uses its exact attempt and quote", async () => {
  const first = await open();
  const issue = first.next.memory.issues[0];
  const second = await step(first.next, "いま別のところを見ているよ。", { speech: "先の形は？" });
  const questionQuoteId = `q_2_0_${first.result.published.text.length}` as const;
  const memory = applyTrialUpdates(second.next.memory, { qa: [{
    id: "first", issueId: issue.id, attemptId: issue.attempts[0].id, questionQuoteId, status: "open", answer: null, figures: issue.figures,
  }] });
  const reply = "さっきの根元にはあるよ。";
  const quoteId = `q_5_0_${reply.length}`;
  const { plan } = await step({ ...second.next, memory }, reply, { choices: { qa_0: `yes_${quoteId}` } });
  const [pair] = plan.progressJudgments;
  assert.equal(pair.attempt.id, issue.attempts[0].id);
  assert.equal(pair.attempt.aiQuoteId, questionQuoteId);
  assert.deepEqual(pair.response, { status: "linked", links: [{ quoteId, relation: "answer" }] });
});

test("T5: a missing archived AI quote cannot support a linked adjustment", async () => {
  const first = await open();
  const second = await step(first.next, "分からない。", { choices: repeat });
  const missing = second.next.memory.issues[0].adjustments![0].attempt!.aiQuoteId;
  const history = second.next.history.map(row => row.turn === 2 ? { ...row, text: "短" } : row);
  const { plan } = await step({ ...second.next, history }, "まだ難しい。", { choices: repeat });
  const prior = plan.progress.issueFacts[0].trial.adjustments[0];
  assert.equal(prior.response.status, "unknown");
  assert.equal("attempt" in prior, false);
  assert.equal(plan.evidence.quotes[missing], undefined);
});

test("T5: repeated replies remain paired, AI hold survives the window, and two no-gain repairs never force a move", async () => {
  let { next } = await open("hold");
  for (let i = 0; i < 4; i++) ({ next } = await step(next, "分からない。", { choices: repeat }));
  const { result, plan, front } = await step(next, "やっぱり分からない。", { choices: repeat });
  assert.equal(result.selected.plan.root.kind, "stay");
  assert.equal(plan.onIssues[0].aiHoldUsed, true);
  const history = plan.progress.issueFacts[0].trial.adjustments;
  assert.equal(history.length, 2);
  assert.deepEqual(JSON.parse(front.state).progress.issueFacts[0].trial.adjustments, history);
  assert.deepEqual([...history, ...plan.progressJudgments].map(row =>
    [row.attempt.turn, row.throughTurn, row.attempt.kind, row.actual, row.response.status]), [
    [6, 7, "repair_now", "no_gain", "linked"], [8, 9, "repair_now", "no_gain", "linked"], [10, 11, "repair_now", "no_gain", "linked"],
  ]);
  assert.equal(result.state.memory.issues[0].attempts.length, 6);
  assert.equal(aiHoldUsed(result.state.memory.issues[0]), true);
  assert.match(v38AdvanceCriterion(V38_DEFAULT_VARIANT), /絞り込み.*二回.*反復.*回数だけで移らず/);
  const replay = applyTrialUpdates(result.state.memory, { adjustments: result.state.memory.issues[0].adjustments });
  assert.deepEqual(replay, result.state.memory);
});

test("T5: replaced hold is a repair, request confirmation is kept distinct", async () => {
  const before = await open("hold", "repair-first");
  const middle = await step(before.next, "ここは後かな。", { choices: {
    ...continues, transition_0: "unknown", progress_0: "unknown", hold_binding_0: "uncertain_0", row_stay_0: "confirm_request",
  }, speech: "その点はいったん置く？" });
  const { next } = await step(middle.next, "まだ決めていない。", { choices: repeat });
  assert.deepEqual(next.memory.issues[0].adjustments?.map(row => row.attempt?.kind), ["repair_now", "confirm_request"]);
  assert.equal(aiHoldUsed(next.memory.issues[0]), false);
});

test("T12: I− omits the independent question, value and prior values but retains the same outlook, transition and quotes", async () => {
  const first = await open();
  const second = await step(first.next, "分からない。", { choices: repeat, variant: withActual });
  const run = (variant: V38Variant, strategy: Strategy) => step(second.next, "まだ分からない。", { choices: repeat, variant, strategy });
  const plus = await run(withActual, "repair-first");
  const minus = await run(withoutActual, "repair-first");
  assert.ok(plus.front.questions.progress_0);
  assert.ok(!minus.front.questions.progress_0);
  for (const field of ["transition_0", "outlook_0"]) assert.deepEqual(plus.front.questions[field], minus.front.questions[field]);
  assert.deepEqual(plus.plan.evidence, minus.plan.evidence);
  assert.equal(plus.plan.progress.issueFacts[0].trial.adjustments[0].actual, "no_gain");
  assert.equal("actual" in minus.recognition.judgments[0], false);
  assert.doesNotMatch(JSON.stringify(minus.plan), /actual|no_gain/);
  assert.doesNotMatch(JSON.stringify(minus.front), /actual|no_gain/);
  assert.equal(minus.plan.progressJudgments[0].continueHere, "new_angle");
  assert.equal(minus.plan.progressJudgments[0].benefitElsewhere, "benefit");
  assert.equal(minus.plan.progressJudgments[0].transition, "unchanged");
  for (const variant of [withActual, withoutActual]) assert.match(v38AdvanceCriterion(variant), /不変.*二回.*縮小・拡大・不明/);
  assert.doesNotMatch(v38AdvanceCriterion(withoutActual), /actual|no_gain/);
  assert.equal(JSON.stringify(plus.result.generationRequest), JSON.stringify(minus.result.generationRequest));
  const other = await run(withoutActual, "bypass-enabled");
  assert.equal(JSON.stringify(minus.requests), JSON.stringify(other.requests));
  assert.equal(JSON.stringify(minus.result.generationRequest), JSON.stringify(other.result.generationRequest));
});

test("T11/T12: compact waiting rows and the paged shortlist retain both adjustments and their cited turns", async () => {
  const first = await open("hold");
  const second = await step(first.next, "分からない。", { choices: repeat });
  const third = await step(second.next, "やっぱり分からない。", { choices: repeat });
  const original = third.next.memory.issues[0];
  const issues = [original, ...Array.from({ length: 32 }, (_, i) => {
    const id = `waiting_${i}`;
    const attempts = original.attempts.map(a => ({ ...a, id: `${id}_${a.id}` }));
    const adjustments = original.adjustments!.map(row => ({ ...row, issueId: id,
      attempt: { ...row.attempt!, id: `${id}_${row.attempt!.id}` } }));
    return { ...original, id, attempts, adjustments };
  })];
  const scene = { history: third.next.history, memory: { ...third.next.memory, issues } };
  const choices = { ...repeat, [`triage_${original.id}`]: "active" };
  const run = (strategy: Strategy) => step(scene, "まだ難しい。", { choices, strategy, variant: withoutActual });
  const { result, requests, plan } = await run("repair-first");
  assert.ok(result.planPageCount);
  const other = await run("bypass-enabled");
  assert.equal(JSON.stringify(requests), JSON.stringify(other.requests));
  assert.equal(JSON.stringify(result.generationRequest), JSON.stringify(other.result.generationRequest));
  const seen = new Set<string>();
  function verify(state: typeof plan) {
    for (const { issue, trial } of state.progress.issueFacts) {
      if (!issue.id.startsWith("waiting_")) continue;
      assert.equal(trial.adjustments.length, 2);
      assert.equal(trial.gap.gapLabel, "unnarrowed");
      for (const pair of trial.adjustments) {
        assert.equal("actual" in pair, false);
        assert.equal(pair.issueId, issue.id);
        assert.equal(state.evidence.quotes[pair.attempt.aiQuoteId].speaker, "ai");
        assert.equal(state.evidence.quotes[pair.response.links[0].quoteId].speaker, "human");
      }
      seen.add(issue.id);
    }
  }
  verify(plan);
  assert.equal(seen.size, 32);
  seen.clear();
  for (const { stage, request } of requests) {
    assert.doesNotMatch(request.state, /actual|no_gain/);
    if (stage === "plan") verify(JSON.parse(request.state));
  }
  assert.equal(seen.size, 32);
});

test("T11: a transition page retains prior quotations even with three long AI turns", async () => {
  const speech = "先端".repeat(6000);
  let { next } = await step({ history: [] }, "翼が二つ。", {
    choices: { new_gap_local_1: "doubtful", new_target_local_1: "figures_1" }, speech,
  });
  for (let i = 0; i < 2; i++) ({ next } = await step(next, "不明".repeat(1000), {
    choices: { ...repeat, triage_issue_1_local_1: "active" }, speech,
  }));
  const { requests } = await step(next, "まだ".repeat(1000), {
    choices: { ...repeat, triage_issue_1_local_1: "active" },
  });
  const page = requests.find(({ request }) => request.questions.transition_0);
  assert.ok(page);
  const state = JSON.parse(page.request.state);
  assert.equal(state.evidence.quotes[state.latestAi].text, speech);
  assert.equal(state.progress.issueFacts[0].trial.adjustments.length, 2);
  for (const { attempt, response } of state.progress.issueFacts[0].trial.adjustments) {
    const quote = state.evidence.quotes[attempt.aiQuoteId];
    assert.ok(quote.text || quote.anchoredExcerpt);
    assert.ok(state.evidence.quotes[response.links[0].quoteId]);
  }
});
