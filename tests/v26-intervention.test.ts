import assert from "node:assert/strict";
import test from "node:test";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V26_STRATEGY_POLICY } from "../dialogue-model/runtime/v26/contract.ts";
import type { Handling, TroubleCandidate, V26Plan } from "../dialogue-model/runtime/v26/contract.ts";
import { applyStrategy } from "../dialogue-model/runtime/v26/intervention.ts";

const handlings: readonly Handling[] = ["hold", "carry", "repair_now", "revisit", "practical", "consult", "none", "carry"];
const candidates: readonly TroubleCandidate[] = handlings.map((_, index) => ({
  id: `candidate-${index}`,
  kind: "explicit_mismatch",
  figures: index === 0 ? [] : [index === 4 ? "own-c" : "own-a"],
  point: `図形の比較点 ${index}`,
  evidence: [{ turn: index + 1, speaker: "human", quote: `違いが残る点 ${index}` }],
  judgmentRelevant: true,
  issueId: null,
}));
const plan: V26Plan = {
  troubles: handlings.map((handling, index) => ({
    source: candidates[index].id,
    handling,
    ifRefused: index === 0 ? "consult" : "repair_now",
  })),
  destination: { kind: "other_figure", figureId: "own-b", issueId: null, issuePoint: null },
  naming: [{ figureId: "own-c", move: "agree", name: "折り目", evidenceTurn: 5, mode: "practical" }],
  close: true,
  revisitIssueId: null,
  humanLead: "none",
};

test("only hold and carry change, preserving their sources, scopes, points, and evidence", () => {
  const before = structuredClone({ plan, candidates });
  const bypass = applyStrategy(plan, candidates, "bypass-enabled");
  const repair = applyStrategy(plan, candidates, "repair-first");
  assert.deepEqual(bypass.record, { strategy: "bypass-enabled", humanLedKept: [], replaced: [], destinationDropped: false });
  assert.deepEqual(repair.record, {
    strategy: "repair-first", humanLedKept: [], destinationDropped: true, replaced: [
      { source: "candidate-0", from: "hold", to: "consult" },
      { source: "candidate-1", from: "carry", to: "repair_now" },
      { source: "candidate-7", from: "carry", to: "repair_now" },
    ],
  });
  assert.deepEqual(bypass.executed.map(item => item.handling), ["hold", "carry", "repair_now", "revisit", "practical", "consult", "carry"]);
  assert.deepEqual(repair.executed.map(item => item.handling), ["consult", "repair_now", "repair_now", "revisit", "practical", "consult", "repair_now"]);
  for (const output of [bypass, repair]) {
    for (const item of output.executed) {
      const candidate = candidates.find(value => value.id === item.source);
      assert.ok(candidate);
      assert.deepEqual(item.figures, candidate.figures);
      assert.equal(item.point, candidate.point);
      assert.deepEqual(item.evidence, candidate.evidence);
      assert.deepEqual(Object.keys(item), ["source", "handling", "figures", "point", "evidence", "destination", "name", "humanLed"]);
      assert.equal(item.humanLed, false);
      assert.deepEqual(item.destination, item.handling === "carry" ? plan.destination : null);
    }
    assert.deepEqual(output.executed[0].figures, []);
    assert.deepEqual(output.executed[1].figures, ["own-a"]);
    assert.deepEqual(output.naming, plan.naming);
    assert.equal(output.close, plan.close);
    assert.doesNotMatch(JSON.stringify(output.executed), /repair-first|bypass-enabled|ifRefused|replaced|strategy/);
  }
  assert.deepEqual(repair.executed.slice(2, 6), bypass.executed.slice(2, 6));
  assert.equal(bypass.executed.find(item => item.handling === "practical")?.name, "折り目");
  assert.deepEqual({ plan, candidates }, before);
});

test("a hold replacement alone does not record a destination drop", () => {
  const output = applyStrategy({ ...plan, destination: null, troubles: plan.troubles.slice(0, 1) }, candidates, "repair-first");
  assert.equal(output.record.destinationDropped, false);
  assert.equal(output.executed[0].destination, null);
});

test("v1 preserves the turn-wide human-lead behavior of approved receptions", () => {
  for (const humanLead of ["move_on", "hold"] as const) {
    const ledPlan = { ...plan, humanLead };
    const bypass = applyStrategy(ledPlan, candidates, "bypass-enabled");
    const repair = applyStrategy(ledPlan, candidates, "repair-first");
    assert.equal(JSON.stringify(repair), JSON.stringify(applyStrategy(ledPlan, candidates, "repair-first", V26_STRATEGY_POLICY)));
    assert.deepEqual(repair.executed, bypass.executed);
    assert.deepEqual(repair.naming, bypass.naming);
    for (const output of [bypass, repair]) {
      assert.deepEqual(output.record.humanLedKept, ["candidate-0", "candidate-1", "candidate-7"]);
      assert.deepEqual(output.record.replaced, []);
      assert.equal(output.record.destinationDropped, false);
      assert.deepEqual(output.executed.map(item => item.humanLed), [true, true, false, false, false, false, true]);
      assert.deepEqual(output.executed[0].figures, []);
      assert.deepEqual(output.executed[1].destination, ledPlan.destination);
    }
  }
});

test("v2 keeps only the scoped human carry and its destination when it replaces another carry", () => {
  const scoped: V26Plan = { ...plan, humanLead: "move_on", troubles: plan.troubles.map((trouble, index) => ({
    ...trouble,
    humanRequest: index === 1 ? { kind: "move_on", turn: 8 } : index === 2 ? { kind: "hold", turn: 8 } : null,
  })) };
  const bypass = applyStrategy(scoped, candidates, "bypass-enabled", V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY);
  const repair = applyStrategy(scoped, candidates, "repair-first", V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY);
  assert.deepEqual(bypass.record.humanLedKept, ["candidate-1"]);
  assert.deepEqual(bypass.record.replaced, []);
  assert.deepEqual(repair.record, {
    strategy: "repair-first", humanLedKept: ["candidate-1"], replaced: [
      { source: "candidate-0", from: "hold", to: "consult" },
      { source: "candidate-7", from: "carry", to: "repair_now" },
    ], destinationDropped: false,
  });
  assert.deepEqual(repair.executed[1], bypass.executed[1]);
  assert.equal(repair.executed[1].destination, scoped.destination);
  assert.equal(repair.executed.at(-1)?.destination, null);
  assert.deepEqual(repair.executed.at(-1)?.figures, repair.executed[1].figures);
  assert.deepEqual(repair.executed[2], bypass.executed[2]);
  assert.equal(repair.executed[2].handling, "repair_now");
  assert.equal(repair.executed[2].humanLed, false);
  assert.equal(repair.executed.find(item => item.handling === "practical")?.name, "折り目");
});

test("both strategies honor human closing when Jev does not propose it on the AI's behalf", () => {
  for (const strategy of ["repair-first", "bypass-enabled"] as const) {
    const output = applyStrategy({ ...plan, close: false, humanLead: "close" }, candidates, strategy);
    assert.equal(output.close, true);
    assert.deepEqual(output.record.humanLedKept, []);
  }
});
