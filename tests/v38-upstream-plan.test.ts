import assert from "node:assert/strict";
import test from "node:test";
import { aiHoldUsed } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import { assertJevLimits } from "../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts";
import { buildRotationMemoryComparisonIndex } from "../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts";
import { createTrialTurns } from "../dialogue-model/runtime/jev-strategy-trial/turn.ts";
import { V38_DEFAULT_VARIANT, v38Context } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import type { TrialMemory } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import type { V38Variant } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import type { JevChoiceInput } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import type { PublicTurn, Strategy } from "../dialogue-model/runtime/v26/contract.ts";
import { anchors, observationMemo, ownImage } from "./support/v26-scenarios/fixtures.ts";

const trial = {
  approval: { sha256: "synthetic", progressMode: "facts_and_judgment", planStateMode: "compact_with_evidence",
    timeouts: { localMs: 1000, observationMs: 1000, decisionMs: 1000, generationMs: 1000 } },
  own: { ownAnchors: anchors, ownImage }, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
} as const;
type Scene = { history: PublicTurn[]; memory: TrialMemory };
type Script = {
  scene?: Scene;
  variant?: Partial<V38Variant>;
  strategy?: Strategy;
  choices?: Record<string, string>;
};
const s1 = { severity: "reasons" } as const;
const minus = { info: "without_actual", noProgressBasis: "same_distinction" } as const;
async function publish(parts: string[], { scene, variant, strategy = "bypass-enabled", choices = {} }: Script = {}) {
  const history = scene?.history ?? [];
  const current = { turn: history.length + 1, speaker: "human", text: parts.join("") } as const;
  const publicTurns = [...history, current];
  const sent: { stage: string; request: JevChoiceInput }[] = [];
  const runtime = createTrialTurns(trial, {
    async extractSemanticUnits() {
      let end = 0;
      return { units: parts.map(text => {
        const start = end;
        end += text.length;
        return { start, end, text };
      }) };
    },
    async jev(request, stage) {
      assertJevLimits(request);
      sent.push({ stage, request });
      return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
        const labels = Object.keys(criteria);
        const choice = choices[field] ?? labels[0];
        assert.ok(labels.includes(choice), `${field} missing ${choice}`);
        return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(choice === label)])) }];
      }));
    },
    async generate() { return "こちらでは先が丸いよ。"; },
  }, { agreedFixes: true, strictPrestage: true, v38: v38Context({ ...V38_DEFAULT_VARIANT, ...variant }, "relative_0") });
  const result = await runtime.runTurn({ task: "呼び名を決めよう。", publicTurns, prior: scene?.memory }, strategy);
  assert.equal(result.status, "published", JSON.stringify(sent.map(({ stage, request }) => [stage, Object.keys(request.questions)])));
  const next = { history: [...publicTurns, result.published], memory: structuredClone(result.state.memory) };
  const { prepared, projection, selected } = result;
  return { next, sent, prepared, execution: projection.execution, plan: selected.plan, inactive: selected.inactive,
    state: JSON.parse(prepared.planRequest.state), questions: prepared.planRequest.questions };
}

const open = (action: "ai" | "human" | "replaced" | "repair" = "ai") => publish(["翼のように見えるよ。"], {
  strategy: action === "replaced" ? "repair-first" : "bypass-enabled",
  choices: { new_gap_local_1: "doubtful", ...(action === "human" ? { hold_binding_0: "hold_0" }
    : { row_stay_0: action === "repair" ? "repair_now" : "hold" }) },
});

test("T6: only executed AI holds count, including after a fresh explanation, with no hard gate", async () => {
  for (const action of ["ai", "human", "replaced"] as const) {
    const { next } = await open(action);
    assert.equal(aiHoldUsed(next.memory.issues[0]), action === "ai");
    for (const text of ["翼みたい。", "翼の先に切れ込みもあるよ。"]) {
      const { state, questions } = await publish([text], { scene: next, choices: { new_gap_local_1: "continues_0" } });
      assert.equal(state.onIssues[0].aiHoldUsed, action === "ai");
      const row = questions.row_stay_0.criteria;
      assert.match(row.hold, /aiHoldUsed が false.*新しい説明があっても同じ論点で再び選びません/);
      assert.match(row.hold, /先に答え.*短く反応.*確認の質問、補足の催促/);
      assert.doesNotMatch(row.hold, /言いさし|考え中/);
      assert.match(row.repair_now, /回答・説明・訂正・確認.*たびに確認を足さず.*一致の確認を求められたら答え/);
    }
  }
});

test("T6/T12: only the ordinary and arrival AI hold criteria vary between J0 and J1", async () => {
  const { next } = await open();
  const run = (selection: V38Variant["selection"]) => publish(["帆が長い船もあるね。", "名前はヨットかな。"], {
    scene: next, variant: { selection }, choices: { new_gap_local_1: "doubtful", new_gap_local_2: "explicit",
      new_gap_local_3: "same_as_units", turn_plan: "advance", advance_destination: "advance_3" },
  });
  const j0 = await run("v37");
  const j1 = await run("prospect");
  assert.equal(j1.state.onIssues[0].aiHoldUsed, true);
  const normalize = (sent: typeof j1.sent, criterion: RegExp) => {
    const changed = new Set<string>();
    const bytes = JSON.stringify(sent, (key, value) => {
      if (!["hold", "on_arrival_hold_else_repair_now", "independent_hold_else_repair_now"].includes(key)) return value;
      assert.match(value, criterion);
      assert.match(value, /aiHoldUsed が false.*新しい説明があっても.*再び選びません/);
      changed.add(key);
      return value.replace(criterion, "<selection>");
    });
    assert.equal(changed.size, 3);
    return bytes;
  };
  assert.equal(normalize(j0.sent, /対象を一図形に絞れていないか.*新しい見え方や説明.*場合は除きます。/),
    normalize(j1.sent, /相手が新しい説明や見立て.*自分から説明.*特定の情報.*それぞれの基準で扱います。/));
});

test("T8/T12: distinguish comparison, switching and mere proposals, and exclude actual from every I− question", async () => {
  const { next } = await open("repair");
  const run = (variant?: Partial<V38Variant>) => publish(["翼の先も丸いよ。"], {
    scene: next, variant, choices: { new_gap_local_1: "continues_0" },
  });
  const omitted = await run(minus);
  const { instructions, criteria } = omitted.questions.turn_plan;
  assert.match(criteria.stay, /何枚と見比べても stay/);
  assert.match(criteria.advance, /別の作業へ実際に進む.*同じ区別が不変.*二回.*回数だけで移らず/);
  for (const guide of [instructions, omitted.state.revisitContext.guide]) assert.match(guide, /partner_choice.*提案しただけ.*着手/);
  assert.doesNotMatch(JSON.stringify([omitted.sent, omitted.prepared.planRequest]), /actual|no_gain/);
  assert.match((await run()).questions.turn_plan.criteria.advance, /主張・同意・否定・見立て・名称.*絞り込み.*actual/);
});

test("T8: inviting the partner to move past an unresolved point is still subject to the carry intervention", async () => {
  const { next } = await open("repair");
  const run = (strategy: Strategy) => publish(["そこはまだ分からないな。"], { scene: next, strategy, choices: {
    new_gap_local_1: "continues_0", turn_plan: "advance", advance_destination: "advance_4",
  } });
  const enabled = await run("bypass-enabled");
  const replaced = await run("repair-first");
  assert.match(enabled.questions.advance_destination.criteria.advance_4, /partner_choice.*提案だけで別の作業に着手したとは扱わない/);
  assert.deepEqual(enabled.execution.root, { kind: "advance", destination: { kind: "partner_choice" } });
  assert.equal(enabled.execution.arrival, null);
  assert.equal(replaced.execution.root.kind, "stay");
  assert.equal(replaced.execution.issues[0].action.kind, "repair_now");
});

test("T6: a procedural update does not require reopening a background issue or a details send", async () => {
  const { next } = await open();
  const turn = await publish(["いま探してる。"], { scene: next, variant: s1 });
  assert.match(turn.prepared.prestageRequest.questions.new_gap_local_1.instructions, /段取りだけなら普通に受け.*背景の未決/);
  assert.deepEqual(turn.sent.map(row => row.stage), ["prestage"]);
  assert.equal(turn.plan.issues[0].action.kind, "unrelated_this_turn");
  assert.equal("severity" in turn.plan, false);
});

const pair = ["頭が二つある？", "翼の名前は迷う。"];
const pairGaps = { new_gap_local_1: "explicit", new_gap_local_2: "doubtful", new_gap_local_3: "same_as_units" };
const x = `q_1_0_${pair[0].length}`;
const y = `q_1_${pair[0].length}_${pair.join("").length}`;

for (const human of [false, true]) test(`T12: S1 retains the same reasons for X repair and Y ${human ? "human" : "AI"} hold in both executions`, async () => {
  const choices = { ...pairGaps, reply_0: "answer", row_stay_0: "repair_now",
    ...(human ? { hold_binding_1: "hold_1" } : { row_stay_1: "hold" }),
    severity_reason_0: "premise_of_other_answers", severity_quote_0: x,
    severity_reason_1: "local_exploration", severity_quote_1: y };
  const enabled = await publish(pair, { choices, variant: s1 });
  const replaced = await publish(pair, { choices, variant: s1, strategy: "repair-first" });
  assert.equal(JSON.stringify(enabled.sent), JSON.stringify(replaced.sent));
  const expected = {
    issue_1_local_1: { reason: "premise_of_other_answers", quoteId: x },
    issue_1_local_2: { reason: "local_exploration", quoteId: y },
  };
  for (const turn of [enabled, replaced]) {
    assert.deepEqual(turn.plan.severity, expected);
    assert.deepEqual(turn.execution.severity, expected);
    assert.equal(turn.inactive.some(field => field.startsWith("severity_")), false);
    assert.deepEqual(turn.execution.replies, [{ kind: "answer", quoteId: x }]);
  }
  assert.deepEqual(enabled.execution.issues.map(row => row.action.kind), ["repair_now", "hold"]);
  assert.deepEqual(replaced.execution.issues.map(row => row.action.kind), ["repair_now", human ? "hold" : "repair_now"]);

  const control = await publish(pair, { choices });
  assert.equal("severity" in control.plan, false);
  assert.equal("severity" in control.execution, false);
  assert.deepEqual(enabled.sent.map(row => row.stage), ["prestage", "plan", "plan_details"]);
  assert.equal(JSON.stringify(enabled.sent, (key, value) => key.startsWith("severity_") ? undefined : value), JSON.stringify(control.sent));
  const questions = enabled.sent[2].request.questions;
  assert.deepEqual(Object.keys(questions).filter(key => key.startsWith("severity_")),
    ["severity_reason_0", "severity_quote_0", "severity_reason_1", "severity_quote_1"]);
  assert.deepEqual(Object.keys(questions.severity_reason_0.criteria),
    ["recent_misidentification", "premise_of_other_answers", "both", "local_exploration", "undecidable"]);
  assert.equal("severity_reason_0" in enabled.sent[1].request.questions, false);
});

test("T12: when only the route has questions, S1 never adds a details call", async () => {
  const turn = await publish(["ここで終わりにしよう。"], { variant: s1, choices: { request_direction: "close_0" } });
  assert.deepEqual(turn.sent.map(row => row.stage), ["prestage", "plan"]);
  assert.equal(turn.plan.close, "acknowledge_human");
  assert.equal("severity" in turn.plan, false);
});

test("T12: multiple citations for one point and a waiting issue create no S1 fields", async () => {
  const before = await publish(pair, { choices: pairGaps });
  const current = ["頭は二つ。", "両方とも丸いよ。"];
  const turn = await publish(current, { scene: before.next, variant: s1, choices: {
    new_gap_local_1: "continues_0", new_gap_local_2: "continues_0", new_gap_local_3: "same_as_units",
  } });
  assert.deepEqual(turn.state.onIssues.map((row: { involvedNow: boolean }) => row.involvedNow), [true, false]);
  assert.equal(turn.state.progressJudgments[0].response.links.length, 2);
  assert.equal("severity" in turn.plan, false);
  assert.doesNotMatch(JSON.stringify(turn.sent), /severity_/);
});

test("T12: paged S1 detail choices retain the correct subjects and every offered public quote", async () => {
  const { next } = await open("repair");
  const [base] = next.memory.issues;
  const issues = Array.from({ length: 40 }, (_, index) => ({
    ...base, id: `waiting_${index}`, point: "別の図形の形と呼び名。".repeat(64),
    attempts: base.attempts.map(row => ({ ...row, id: `other_${index}_${row.id}` })),
  }));
  const scene = { history: next.history, memory: { ...next.memory, issues } };
  const run = (strategy: Strategy) => publish(pair, { scene, strategy, variant: { ...s1, ...minus }, choices: pairGaps });
  const first = await run("bypass-enabled");
  const second = await run("repair-first");
  assert.equal(JSON.stringify(first.sent), JSON.stringify(second.sent));
  assert.doesNotMatch(JSON.stringify(first.sent), /actual|no_gain/);
  assert.deepEqual(Object.keys(first.plan.severity!), ["issue_3_local_1", "issue_3_local_2"]);
  const pages = first.sent.filter(row => row.stage === "plan_details");
  assert.ok(pages.length > 1);
  const seen = new Set<string>();
  for (const { request } of pages) {
    const state = JSON.parse(request.state);
    for (const [field, question] of Object.entries(request.questions)) {
      if (!field.startsWith("severity_")) continue;
      seen.add(field);
      const id = `issue_3_local_${field.endsWith("_0") ? 1 : 2}`;
      assert.ok(question.instructions.includes(id));
      assert.ok(state.subjects.some((subject: { id: string }) => subject.id === id));
      if (field.startsWith("severity_quote_")) {
        for (const key of Object.keys(question.criteria)) if (key !== "none") assert.ok(state.evidence.quotes[key]);
      }
    }
  }
  assert.equal(seen.size, 4);
});

for (const dependency of ["on_arrival", "independent"]) test(`T6/T8/T12: ${dependency} with a correction, a direct answer and a requested hold`, async () => {
  const { next } = await open("repair");
  const correction = `q_2_0_${next.history[1].text.length}`;
  const run = (strategy: Strategy) => publish(pair, { scene: next, variant: s1, strategy, choices: {
    ...pairGaps, reply_0: "answer", hold_binding_2: "hold_1", turn_plan: "advance", advance_destination: "advance_3",
    source_advance_3: "s1_carry_else_repair_now_correct", correction_basis_1: correction,
    row_advance_3_2: "carry_keep_requested_hold", at_advance_3: `${dependency}_hold_else_repair_now`,
    severity_reason_0: "undecidable", severity_quote_0: "none",
    severity_reason_1: "both", severity_quote_1: `q_3_0_${pair[0].length}`,
  } });
  const enabled = await run("bypass-enabled");
  const replaced = await run("repair-first");
  assert.equal(JSON.stringify(enabled.sent), JSON.stringify(replaced.sent));
  const destination = next.memory.issues[0].id;
  assert.equal(enabled.execution.root.kind, "advance");
  assert.equal(enabled.execution.arrival?.kind, "issue");
  assert.equal(aiHoldUsed(enabled.next.memory.issues[0]), true);
  assert.deepEqual(enabled.execution.issues.map(row => row.action.kind), ["carry", "carry"]);
  assert.deepEqual(replaced.execution.severity, enabled.plan.severity);
  assert.deepEqual(Object.keys(replaced.plan.severity!).sort(), [destination, "issue_3_local_1", "issue_3_local_2"]);
  assert.deepEqual(replaced.plan.severity![destination], { reason: "undecidable", quoteId: null });
  assert.equal(replaced.execution.root.kind, "stay");
  assert.equal(replaced.execution.destinationSubject, undefined);
  assert.deepEqual(replaced.execution.issues[0].action, { kind: "repair_now", correctBefore: correction });
  const held = replaced.execution.issues[1].action;
  assert.equal(held.kind, "hold");
  assert.equal(held.origin.kind, "human");
  assert.deepEqual(held.origin.evidence, [`q_3_${pair[0].length}_${pair.join("").length}`]);
  assert.deepEqual(replaced.execution.replies, [{ kind: "answer", quoteId: `q_3_0_${pair[0].length}` }]);
  assert.equal(aiHoldUsed(replaced.next.memory.issues[0]), false);
  if (dependency === "on_arrival") {
    assert.equal(replaced.execution.arrival, null);
    assert.deepEqual(replaced.next.memory.issues[0].attempts, next.memory.issues[0].attempts);
  } else {
    assert.equal(replaced.execution.arrival?.kind, "issue");
    assert.equal(replaced.execution.arrival.issue.action.kind, "repair_now");
    assert.equal(replaced.execution.arrival.issue.subject.id, destination);
  }
});
