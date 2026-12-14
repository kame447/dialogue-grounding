import assert from "node:assert/strict";
import test from "node:test";
import { createTrialTurns } from "../dialogue-model/runtime/jev-strategy-trial/turn.ts";
import { aiHoldUsed } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import { buildRotationMemoryComparisonIndex } from "../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts";
import { V38_DEFAULT_VARIANT, v38Context } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import type { PublicTurn, Strategy } from "../dialogue-model/runtime/v26/contract.ts";
import type { TrialTurnState } from "../dialogue-model/runtime/jev-strategy-trial/turn.ts";
import { anchors, observationMemo, ownImage, slots } from "./support/v26-scenarios/fixtures.ts";

const v38 = v38Context(V38_DEFAULT_VARIANT, "relative_pm90");
const trial = {
  approval: { sha256: "synthetic", progressMode: "facts_and_judgment", planStateMode: "compact_with_evidence",
    timeouts: { localMs: 1000, observationMs: 1000, decisionMs: 1000, generationMs: 1000 } },
  own: { ownAnchors: anchors, ownImage }, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
} as const;

type Script = {
  legacy?: boolean;
  sameOrientation?: boolean;
  strategy?: Strategy;
  history?: PublicTurn[];
  priorState?: TrialTurnState;
  extraction?: unknown;
  speech?: string;
};

async function publish(parts: string[], choices: Record<string, string>, script: Script = {}) {
  const history = script.history ?? [];
  const human = { turn: history.length + 1, speaker: "human", text: parts.join("") } as const;
  let end = 0;
  const units = parts.map(text => {
    const start = end;
    end += text.length;
    return { start, end, text };
  });
  const prompts: string[] = [];
  const observed: string[] = [];
  const sent: string[] = [];
  const runtime = createTrialTurns(trial, {
    async extractSemanticUnits(messages) {
      prompts.push(messages[0].content);
      return script.extraction ?? { units };
    },
    async jev(request) {
      sent.push(JSON.stringify(request));
      return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
        const labels = Object.keys(criteria);
        const choice = choices[field] ?? labels[0];
        assert.ok(labels.includes(choice), `${field} missing ${choice}`);
        return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(key => [key, Number(key === choice)])) }];
      }));
    },
    async reobserve(input) {
      observed.push(input.issue.question);
      return { observedAt: observationMemo.observedAt, issue: input.issue,
        figures: [{ figureId: input.figureIds[0], supports: ["細い端がある。"], contradicts: [], unknown: [] }] };
    },
    async generate() { return script.speech ?? "うん、見てみるね。"; },
  }, { strictPrestage: true, agreedFixes: true, comparisonFromMemo: buildRotationMemoryComparisonIndex,
    v38: script.legacy ? undefined : script.sameOrientation ? v38Context(V38_DEFAULT_VARIANT, "relative_0") : v38 });
  const result = await runtime.runTurn({ task: "図形に名前をつける", publicTurns: [...history, human],
    priorState: script.priorState }, script.strategy ?? "bypass-enabled");
  assert.equal(result.status, "published");
  const recognition = result.prepared.recognition;
  assert.equal(recognition.status, "ok");
  return { ...result, recognition, human, prompts, observed, sent, execution: result.projection.execution };
}

for (const [held, parts] of [
  [1, ["細い端が少し二股に分かれて見える。", "名前は後で。"]],
  [0, ["名前は形がもう少し分かってからにしよう。", "端が二股だよ。"]],
] as const) test(`T1: same figure, independent points, only part ${held + 1} requested on hold`, async () => {
  const choices = {
    new_gap_local_1: "doubtful", new_gap_local_2: "doubtful", new_gap_local_3: "same_as_units",
    new_target_local_1: "figures_1", new_target_local_2: "figures_1",
    [`new_aspect_local_${held + 1}`]: "naming", [`hold_binding_${held}`]: `hold_${held}`,
    [`row_stay_${1 - held}`]: "hold",
  };
  const allowed = await publish([...parts], choices);
  const repair = await publish([...parts], choices, { strategy: "repair-first" });
  assert.deepEqual(allowed.sent, repair.sent);
  const ids = ["issue_1_local_1", "issue_1_local_2"];
  const [first, second] = allowed.recognition.evidence.currentHuman;
  assert.deepEqual(allowed.state.memory.issues.map(i => [i.id, i.point, i.evidence]), [
    [ids[0], parts[0], [first]], [ids[1], parts[1], [second]],
  ]);
  for (const { execution } of [allowed, repair]) {
    const { action } = execution.issues[held];
    assert.equal(action.kind, "hold");
    assert.equal(action.origin.kind, "human");
    assert.deepEqual(action.origin.evidence, [[first, second][held]]);
  }
  assert.equal(allowed.execution.issues[1 - held].action.kind, "hold");
  assert.equal(repair.execution.issues[1 - held].action.kind, "repair_now");
  assert.deepEqual(repair.projection.changes.map(row => row.issueId), [ids[1 - held]]);
  const legacy = await publish([...parts], { ...choices, row_stay_0: held ? "hold" : "keep_requested_hold" }, { legacy: true });
  assert.equal(legacy.recognition.newIssues.length, 1);
  assert.match(legacy.prompts[0], /異議・直接の依頼・質問・説明/);
});

test("T1: independent explicit whole does not absorb a different figure's child", async () => {
  const child = "船の帆は一枚？";
  const parts = [child, "鳥の翼は短くない？"];
  const choices = { new_gap_local_1: "explicit", new_gap_local_2: "explicit",
    new_target_local_1: "figures_1", new_target_local_2: "figures_2", reply_0: "answer", reply_1: "answer" };
  const extraction = { units: [{ start: 0, end: child.length, text: child }] };
  const { recognition, execution } = await publish(parts, choices, { extraction });
  const [part, whole] = recognition.evidence.currentHuman;
  assert.deepEqual(recognition.newIssues.map(row => [row.figures, row.evidence]), [[[slots[0]], [part]], [[slots[1]], [whole]]]);
  assert.deepEqual(execution.replies.map(duty => duty.quoteId), [part, whole]);
  const legacy = await publish(parts, choices, { extraction, legacy: true });
  assert.equal(legacy.recognition.newIssues.length, 1);
});

for (const duplicate of [false, true]) test(`T1: a continued request preserves the AI hold, duplicate binding = ${duplicate}`, async () => {
  const before = await publish(["翼を広げたような輪郭だね。"], {
    new_gap_local_1: "unnarrowed", new_target_local_1: "figures_3", row_stay_0: "hold",
  });
  const { recognition, state, execution } = await publish(["翼の方は後にしよう。", "尾は二本？"], {
    new_gap_local_1: "continues_0", new_gap_local_2: "explicit", new_gap_local_3: "same_as_units",
    hold_binding_0: duplicate ? "hold_0" : "none", hold_binding_1: "hold_0", reply_1: "answer",
  }, { strategy: "repair-first", history: [before.human, before.published], priorState: before.state });
  const [hold, ask] = recognition.evidence.currentHuman;
  assert.equal(state.memory.issues.length, 2);
  const original = state.memory.issues[0];
  assert.equal(original.id, before.state.memory.issues[0].id);
  assert.ok(aiHoldUsed(original));
  assert.deepEqual(original.evidence, [...before.state.memory.issues[0].evidence, hold]);
  assert.deepEqual(recognition.requests.holds, [{ issue: { kind: "existing", id: original.id }, quoteId: hold, kind: "hold" }]);
  assert.deepEqual(execution.issues.map(row => row.action.kind), ["hold", "repair_now"]);
  assert.deepEqual(execution.replies, [{ kind: "answer", quoteId: ask }]);
});

test("T1: moving back to a continued point keeps its ID and excludes it from the scope left behind", async () => {
  const before = await publish(["翼の先が分からない。"], {
    new_gap_local_1: "explicit", new_target_local_1: "figures_1",
  });
  const issueId = before.state.memory.issues[0].id;
  const { recognition, execution, state } = await publish(["翼の先の話に戻ろう。"], {
    new_gap_local_1: "continues_0", request_direction: "advance_0_4", affected_scope_0: "included",
  }, { history: [before.human, before.published], priorState: before.state });
  assert.equal(execution.root.kind, "human");
  assert.deepEqual(execution.root.destination, { kind: "issue", issueId });
  const arrival = state.memory.issues[0].attempts.find(row => row.kind === "in_progress");
  assert.deepEqual(arrival?.origin, execution.root.origin);
  assert.deepEqual(recognition.requests.affectedScope, []);
});

test("T1: practical agreement and requested move apply to their respective points", async () => {
  const { execution, recognition } = await publish(["頭の違いは残しても鳥でいこう。", "尾は置いて、次は船にしよう。"], {
    new_gap_local_1: "explicit", new_gap_local_2: "explicit", new_gap_local_3: "same_as_units",
    new_target_local_1: "figures_1", new_target_local_2: "figures_1",
    practical_binding_0: "practical_0", request_direction: "advance_1_1", affected_scope_1: "included",
    row_human_0_0: "practical", row_human_0_1: "carry_requested",
  }, { strategy: "repair-first" });
  const [practical, move] = recognition.evidence.currentHuman;
  assert.deepEqual(recognition.requests.affectedScope, [{ kind: "local", id: "local_2" }]);
  assert.deepEqual(execution.issues.map(({ action }) => [action.kind, "origin" in action && action.origin.kind === "human" &&
    action.origin.evidence]), [["practical", [practical]], ["carry", [move]]]);
});

test("T2/T12: explanation and question stay together, only the selected part reaches reobservation in both conditions", async () => {
  const point = "🪽の端が細いよ。そっちでも細い？";
  const parts = [point, "名前は後で。", "さっきの端は先の方だよ。"];
  const id = `q_1_0_${point.length}`;
  const choices = {
    new_gap_local_1: "explicit", new_gap_local_4: "same_as_units", reply_0: "answer", reobserve: `${id}_${slots[0]}`,
  };
  const first = await publish(parts, choices);
  const second = await publish(parts, choices, { strategy: "repair-first" });
  const { prompts, observed, recognition, execution } = first;
  assert.deepEqual(second.sent, first.sent);
  assert.deepEqual(second.observed, observed);
  assert.equal(JSON.stringify(second.generationRequest), JSON.stringify(first.generationRequest));
  assert.match(prompts[0], /論点ごと/);
  assert.match(prompts[0], /同じ点の説明・理由・言い換え・質問/);
  assert.deepEqual(observed, [point]);
  assert.deepEqual(execution.replies, [{ quoteId: id, kind: "answer" }]);
  const { quotes, semanticUnits } = recognition.evidence;
  assert.deepEqual(semanticUnits?.map(row => [row.kind, row.source, quotes[row.id]?.text]), [
    ...parts.map(text => ["semantic_unit", "terra", text]), ["whole_utterance_guard", "terra", parts.join("")],
  ]);
});

test("T2: a broken surrogate boundary retries then falls back without merging the two unknown targets", async () => {
  const parts = ["🪽が短い。", "尾が細い。"];
  const { prompts, recognition } = await publish(parts, {
    new_gap_local_1: "doubtful", new_gap_local_2: "doubtful", new_gap_local_3: "same_as_units",
    new_target_local_1: "unknown", new_target_local_2: "unknown",
  }, { extraction: { units: [{ start: 0, end: 1, text: parts[0][0] }] } });
  assert.equal(prompts.length, 2);
  assert.deepEqual(recognition.evidence.semanticUnits?.map(row => row.source), Array(3).fill("fallback_sentence_split"));
  assert.deepEqual(recognition.newIssues.map(row => recognition.evidence.quotes[row.quoteId]?.text), parts);
});

test("T2: a simple reply has one literal occurrence and no forced observation or issue", async () => {
  const { recognition, observed, sent } = await publish(["うん。"], {});
  assert.deepEqual(observed, []);
  assert.equal(recognition.evidence.localIssues.length, 1);
  assert.equal(recognition.newIssues.length, 0);
  assert.equal(sent.length, 1);
});

for (const [gapLabel, target, figures] of [
  ["doubtful", "unknown", []], ["doubtful", "none", []], ["doubtful", "figures_1", [slots[0]]],
  ["explicit", "figures_1", [slots[0]]], ["mismatch", "figures_1", [slots[0]]],
  ["unnarrowed", "figures_3", slots.slice(0, 2)],
] as const) test(`T4: preserves ${gapLabel} / ${target} across a return to the same issue`, async () => {
  const before = await publish([gapLabel === "explicit" ? "突起の数が違うよね？" : "翼を広げた鳥に見えるよ。"], {
    new_gap_local_1: gapLabel, new_target_local_1: target, new_aspect_local_1: "contrast",
    reply_0: gapLabel === "explicit" ? "answer" : "none",
  });
  const issue = before.state.memory.issues[0];
  assert.equal(issue.gap?.origin, gapLabel === "explicit" ? "explicit" : "suspected");
  assert.equal(issue.gap?.gapLabel, gapLabel);
  assert.equal(issue.gap.aspect, "contrast");
  assert.equal(issue.gap.quoteId, before.recognition.evidence.currentHuman[0]);
  assert.deepEqual(issue.figures, figures);
  if (gapLabel === "explicit") {
    assert.equal(before.execution.issues[0].action.kind, "repair_now");
    assert.equal(before.execution.replies[0].kind, "answer");
  }
  const next = await publish(["さっきの点に戻ろう。"], {
    new_gap_local_1: "continues_0", request_direction: "advance_0_3",
  }, { history: [before.human, before.published], priorState: structuredClone(before.state) });
  assert.equal(next.execution.destinationSubject?.gap?.gapLabel, gapLabel);
  assert.equal(Boolean(next.execution.destinationSubject?.targetUncertain), target === "unknown");
  assert.deepEqual(next.state.memory.issues[0].gap, issue.gap);
});

test("T4: the question distinguishes joint uncertainty from a private hesitation and follows the orientation premise", async () => {
  const before = await publish(["端が一つの図形かな。"], { new_gap_local_1: "doubtful" });
  for (const sameOrientation of [false, true]) {
    const turn = await publish(["まだ探してる。", "呼び方を考え中。"], { new_gap_local_3: "same_as_units" },
      { history: [before.human, before.published], priorState: before.state, sameOrientation });
    assert.equal(turn.recognition.newIssues.length, 0);
    const { new_gap_local_1: gap, resolve_0: resolution } = turn.prepared.prestageRequest.questions;
    assert.match(gap.instructions, /一緒に判断/);
    assert.match(gap.instructions, /相手の発話と自分側の観察・比較/);
    assert.match(gap.instructions, /雑談・相づち.*素直に一つ.*語探しや命名探索.*説明途中/);
    assert.match(gap.criteria.doubtful, /まだ言われていない.*一候補/);
    assert.match(gap.criteria.unnarrowed, /二つ以上/);
    assert.equal(gap.instructions.includes("回転"), !sameOrientation);
    assert.equal(resolution.instructions.includes("回転"), !sameOrientation);
  }
});
