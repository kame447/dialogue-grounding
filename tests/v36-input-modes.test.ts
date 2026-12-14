import assert from "node:assert/strict";
import { test } from "node:test";
import type { JevChoiceInput } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import { buildJevInputPages, JEV_COMPARISON_MODEL, runJevInputMode } from "../dialogue-model/runtime/jev-strategy-trial/jev-input-modes.ts";
import { jevLimitEvent, jevRequestSize, selectGroupedJevChoice } from "../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts";
import { compareInputModes, inputComparisonScenes } from "../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/input-modes-compare.ts";

const criteria = (count: number, description = "") => Object.fromEntries(Array.from({ length: count }, (_, index) => [`c${index}`, description]));
const question = (count: number, description = "") => ({ type: "choice" as const, criteria: criteria(count, description), instructions: "選ぶ" });
function answers(request: JevChoiceInput, choose: (field: string, labels: string[]) => string = (_, labels) => labels[0]) {
  return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
    const labels = Object.keys(criteria);
    const choice = choose(field, labels);
    return [field, { choice, type: "choice", probabilities: Object.fromEntries(labels.map(label => [label, label === choice ? 1 : 0])) }];
  }));
}

test("guard uses per-field choice counts, UTF-16 state and the complete UTF-8 wire envelope", () => {
  const valid = { state: "字".repeat(40_000), questions: { first: question(256), second: question(256) } };
  assert.equal(jevLimitEvent(valid), null);
  const invalid = {
    state: valid.state + "字",
    questions: Object.fromEntries(Array.from({ length: 129 }, (_, index) => [`q${index}`, index ? question(1) : question(257, "字".repeat(1300))])),
  };
  const event = jevLimitEvent(invalid);
  assert.deepEqual(event?.exceeded, ["stateChars", "questions", "maxChoices", "bodyBytes"]);
  assert.deepEqual(event?.choiceFields, ["q0"]);
  assert.equal(event?.size.bodyBytes, Buffer.byteLength(JSON.stringify({ model: "typesafe/jev-1.14", ...invalid })));
});

test("grouped naming and mixed-quote products preserve stage selections through more than 256 choices", async () => {
  for (const perGroup of [150, 300]) {
    const groups = ["first", "second"].map(id => ({ id, description: id, choices: criteria(perGroup) }));
    const calls: JevChoiceInput[] = [];
    const selected = await selectGroupedJevChoice("{}", "該当する組を選ぶ。", groups, async request => {
      calls.push(request);
      assert.equal(jevLimitEvent(request), null);
      return answers(request, (_, labels) => labels.at(-1)!);
    });
    assert.deepEqual(selected, { groupId: "second", choiceId: `c${perGroup - 1}` });
    assert.equal(calls[0].questions.selection.criteria.g1, "second");
    assert.equal(calls.length > 2, perGroup > 256);
  }
});

test("paged requests preserve exact ledger rows and stable cursors, reject an incomplete page, and do not send oversized full", async () => {
  const scene = inputComparisonScenes().at(-1)!;
  const original = structuredClone(scene.input);
  const pages = buildJevInputPages(scene.input);
  assert.ok(pages.length > 1);
  assert.deepEqual(pages.flatMap(page => JSON.parse(page.request.state).issues), scene.input.ledger);
  assert.deepEqual(pages.flatMap(page => page.issueIds), scene.input.ledger.map(row => row.issue.id));
  for (const [index, page] of pages.entries()) {
    assert.equal(page.cursor?.after, pages[index - 1]?.cursor?.through ?? null);
    assert.equal(page.cursor?.hasMore, index < pages.length - 1);
    assert.equal(jevLimitEvent(page.request), null);
  }
  let sent = 0;
  const full = await runJevInputMode(scene.input, "full", async () => { sent++; throw new Error("unexpected send"); });
  assert.equal(sent, 0);
  assert.equal(full.limitEvent?.kind, "limit_exceeded");
  assert.ok(full.stateChars > 40_000);
  assert.equal(full.requestCount, 0);
  assert.equal(full.error, null);
  assert.equal(full.selection, null);
  assert.deepEqual(Object.keys(full.assessments), []);
  assert.deepEqual(full.presentedQuoteIds, []);
  assert.deepEqual(full.unassessedIssueIds, scene.input.ledger.map(row => row.issue.id));
  const paged = await runJevInputMode(scene.input, "paged_full", async ({ request }, model) => {
    assert.equal(model, JEV_COMPARISON_MODEL);
    assert.deepEqual(request, pages[sent].request);
    assert.equal(jevLimitEvent(request), null);
    sent++;
    return { costUsd: 0, answers: sent === 1 ? answers(request) : {} };
  });
  assert.equal(sent, 2);
  assert.equal(paged.selection, null);
  assert.equal(paged.error, "invalid_or_failed_response");
  assert.ok(paged.unassessedIssueIds.includes(pages[1].issueIds[0]));
  assert.ok(!Object.hasOwn(paged.assessments, pages[1].issueIds[0]));
  assert.deepEqual(scene.input, original);
});

test("always compact waiting rows, exclude closed rows and fetch old revisit detail in summary phase two", async () => {
  const scene = inputComparisonScenes().at(-1)!;
  const input = { ...scene.input, ledger: [...scene.input.ledger, {
    ...scene.input.ledger[0], issue: { ...scene.input.ledger[0].issue, id: "closed" }, status: "resolved" as const,
  }] };
  for (const mode of ["compact", "summary_plus_detail"] as const) {
    let count = 0;
    const result = await runJevInputMode(input, mode, async ({ stage, request }) => {
      count++;
      const state = JSON.parse(request.state);
      assert.equal(state.issues.some((entry: { issue?: { id: string } }) => entry.issue?.id === "closed"), false);
      if (count === 1) {
        assert.equal(state.issues[0].lastDeparture.action, "carry");
        assert.equal(state.issues[0].attemptCount, 4);
        assert.equal(state.issues[0].aiHoldUsed, false);
        assert.equal(state.issues[0].publicQuote.id, input.ledger[0].publicEvidence.at(-1)?.id);
        assert.equal(state.issues[0].issue, undefined);
        assert.equal(state.assessedGroups.length, 1);
      } else {
        assert.equal(stage, "final");
        assert.deepEqual(state.issues, [input.ledger[0]]);
      }
      return { costUsd: 0, answers: answers(request, (field, labels) => field === "strategy" ? "revisit" :
        field === "arrival" ? "i_o0" : field.startsWith("issue_") ? "unrelated" : labels[0]) };
    });
    assert.equal(result.selection?.arrival, "o0");
    assert.equal(result.requestCount, mode === "compact" ? 1 : 2);
    assert.equal(result.presentedQuoteIds.includes(input.ledger[0].publicEvidence[0].id), mode !== "compact");
  }
});

test("bounds the serialized state in the six-scene offline comparison", async () => {
  const report = await compareInputModes(inputComparisonScenes());
  assert.equal(report.externalRequests, 0);
  assert.equal(report.failures, 0);
  assert.equal(report.rows.length, 24);
  assert.equal(report.rows.filter(row => row.expectedBlocked).length, 2);
  for (const row of report.rows) {
    if (row.expectedBlocked) {
      assert.equal(row.requestCount, 0);
      assert.equal(row.limitGuardPassed, false);
      assert.ok(row.stateChars > 40_000);
      assert.equal(row.stateChars, row.limitEvent?.size.stateChars);
    } else {
      assert.equal(row.requestCount, row.requests.length);
      assert.ok(row.requests.every(request => request.stateChars <= 40_000 && request.questions <= 128 &&
        request.maxChoices <= 256 && request.bodyBytes <= 1_048_576));
    }
  }
  assert.equal(report.agreementByMode.paged_full.compared, 4);
  assert.equal(jevRequestSize({ state: "{}", questions: {} }).maxChoices, 0);
});

test("the revisit scenes end at a naming agreement and use unlabeled advance and revisit criteria", async () => {
  const revisits = inputComparisonScenes().filter(scene => scene.arrival !== null);
  assert.equal(revisits.length, 2);
  for (const scene of revisits) {
    const { publicTurns, ledger } = scene.input;
    assert.equal(publicTurns.at(-2)?.speaker, "ai");
    assert.match(publicTurns.at(-2)?.text ?? "", /座るラクダ」?でどうですか/u);
    assert.equal(publicTurns.at(-1)?.speaker, "human");
    assert.equal(publicTurns.at(-1)?.text, "はい、座るラクダで決まりですね。");
    assert.equal(ledger.find(row => row.issue.id === scene.arrival)?.status, "waiting");
    const result = await runJevInputMode(scene.input, "compact", async ({ request }) => {
      const { criteria } = request.questions.strategy;
      assert.match(criteria.advance, /別の図形.*別の論点/u);
      assert.match(criteria.revisit, /いったん離れた未決の論点/u);
      for (const question of Object.values(request.questions)) {
        assert.ok(Object.values(question.criteria).every(label => !/\bP[1-5]\b/u.test(label)));
      }
      return { answers: answers(request), costUsd: 0 };
    });
    assert.equal(result.error, null);
  }
});

test("a live stop propagates unchanged and aborts the remaining mode comparisons", async () => {
  const stop = Object.assign(new Error("live_run_stopped:jev_limit"), { name: "Stop" });
  const scenes = inputComparisonScenes();
  let calls = 0;
  const comparing = compareInputModes(scenes, async ({ request }) => {
    if (++calls === 2) throw stop;
    return { answers: answers(request), costUsd: 0 };
  });
  await assert.rejects(comparing, failure => failure === stop);
  assert.equal(calls, 2);
});
