import assert from "node:assert/strict";
import { test } from "node:test";
import type { JevChoiceInput } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import type { ComparisonProjection } from "../dialogue-model/runtime/jev-strategy-trial/comparison.ts";
import { buildEvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import type { EvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import { createTrialMemory } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import { decodePlan, preparePlan } from "../dialogue-model/runtime/jev-strategy-trial/plan.ts";
import { prepareJevRecognition } from "../dialogue-model/runtime/jev-strategy-trial/prestage.ts";
import { buildProgressFacts } from "../dialogue-model/runtime/jev-strategy-trial/progress.ts";

const figures = ["s1", "s2", "s3", "s4"] as const;
const comparison: ComparisonProjection = {
  guide: "自側",
  figures: {
    s1: {
      profile: [["m1", "肩が低い"]],
      edge: [["m2", "鳥に似ている", "hypothesis"], ["m3", "右の端が尖る"]],
      base: [["m4", "下の辺が水平"]],
    },
    s2: {}, s3: {}, s4: {},
  },
  differenceTexts: ["s2には長い台"],
  pairDifferences: [],
  relations: [],
};
const previous = "台は長いと説明しました。";
const current = "肩の幅は？";
const old = `q_1_0_${previous.length}` as const;
const now = `q_2_0_${current.length}` as const;
const evidence = buildEvidenceTable({
  publicTurns: [{ turn: 1, speaker: "ai", text: previous }, { turn: 2, speaker: "human", text: current }],
  existingIssues: [
    { id: "i", point: "台の長さ", figures: ["s1"], evidence: [old] },
    { id: "j", point: "肩の幅", figures: ["s1"], evidence: [] },
    { id: "k", point: "別の土台", figures: ["s2"], evidence: [] },
  ],
});
const memory = createTrialMemory({
  newIssues: evidence.existingIssues,
  attempts: [{ issueId: "k", attempt: { id: "earlier", turn: 1, evidence: [], kind: "carry", origin: { kind: "ai" }, destination: { kind: "figure", figureId: "s2" } } }],
});

function answers(input: JevChoiceInput, supplied: Readonly<Record<string, string>> = {}) {
  for (const field of Object.keys(supplied)) assert.ok(input.questions[field], field);
  return Object.fromEntries(Object.entries(input.questions).map(([field, { criteria }]) => {
    const labels = Object.keys(criteria);
    const choice = supplied[field] ?? labels[0];
    assert.ok(labels.includes(choice), `${field}=${choice}`);
    return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(label => [label, label === choice ? 1 : 0])) }];
  }));
}

function recognize(supplied: Record<string, string> = {}, table: EvidenceTable = evidence, judgment = false) {
  const prepared = recognitionRequest(table, judgment);
  return prepared.decode(answers(prepared.request, supplied));
}

function recognitionRequest(table: EvidenceTable, judgment: boolean) {
  return prepareJevRecognition({
    task: "図形を呼び分ける", figures, evidence: table, comparison, previousAttention: null,
    progress: buildProgressFacts({ evidence: table, memory }), progressMode: judgment ? "facts_and_judgment" : "facts",
  });
}

function plan(recognition = recognize()) {
  return preparePlan({ task: "図形を呼び分ける", figures, recognition, memory, comparison,
    progress: buildProgressFacts({ evidence: recognition.evidence, memory }) });
}

test("前段が選んだ過去と現在の引用を、関係ごとに計画へ渡す", () => {
  const recognized = recognize({
    [`link_0_${old}`]: "possible_resolution",
    [`link_0_${now}`]: "continues",
    [`link_1_${now}`]: "raises_issue",
    progress_0: "own_only",
    outlook_0: "both__benefit",
    reply_0: "answer",
  }, evidence, true);
  const prepared = plan(recognized);
  const state = JSON.parse(prepared.request.state) as { evidence: EvidenceTable; resolutionBases: Readonly<Record<string, readonly string[]>>;
    progressJudgments: readonly unknown[]; comparison: ComparisonProjection };
  assert.deepEqual(state.evidence.links.map(({ issue, quoteId, relation }) => [issue.id, quoteId, relation]), [
    ["i", old, "possible_resolution"], ["i", now, "continues"], ["j", now, "raises_issue"],
  ]);
  assert.equal(state.evidence.quotes[old]?.speaker, "ai");
  assert.deepEqual(state.progressJudgments[0], { issueId: "i", actual: "own_only", continueHere: "both", benefitElsewhere: "benefit" });
  assert.deepEqual(state.comparison.differenceTexts, ["s2には長い台"]);
  assert.equal(prepared.request.questions.row_stay_0.criteria.unrelated_this_turn, undefined);
  assert.equal(prepared.request.questions.row_stay_1.criteria.unrelated_this_turn, undefined);
  assert.ok(prepared.request.questions.row_stay_2.criteria.unrelated_this_turn);
  const oldBasis = Object.entries(state.resolutionBases).find(([, ids]) => (ids as string[])[0] === old)![0];
  const selected = decodePlan(prepared, answers(prepared.request, { row_stay_0: "resolve", resolve_basis_0: oldBasis, row_stay_1: "in_progress" }));
  assert.deepEqual(selected.plan.issues[0].action, { kind: "resolve", evidence: [old] });
  assert.deepEqual(selected.plan.replies, [{ quoteId: now, kind: "answer" }]);
});

test("収録済みの旧引用を詳細段で当ターンの解消根拠と組み合わせる", () => {
  const publicTurns = [
    { turn: 1, speaker: "human", text: "台の右端は水平です。" },
    { turn: 2, speaker: "ai", text: "角は丸いです。端を見ましょう。" },
    { turn: 3, speaker: "human", text: "右端は私の図でも水平です。" },
  ] as const;
  const [first, second, current] = publicTurns.map(({ turn, text }) => `q_${turn}_0_${text.length}` as const);
  const mention = "q_3_0_2";
  const table = buildEvidenceTable({
    publicTurns,
    existingIssues: [
      { id: "i", point: "台の照合", figures: ["s1"], evidence: [first, second] },
      { id: "j", point: "別の論点", figures: ["s2"], evidence: [] },
    ],
    mentions: [mention],
  });
  const recognition = recognitionRequest(table, false);
  const front = recognition.request.questions;
  assert.equal(front[`link_0_${first}`], undefined);
  assert.equal(front.link_0_q_2_0_7, undefined);
  assert.ok(front[`link_0_${second}`]);
  assert.ok(front[`link_0_${mention}`]);
  assert.equal(front.relink_saved_0, undefined);
  assert.deepEqual(Object.keys(front.relink_saved_1.criteria), ["none", first]);
  const linked = recognition.decode(answers(recognition.request, { relink_saved_1: first }));
  assert.deepEqual(linked.evidence.links, [{
    issue: { kind: "existing", id: "j" }, quoteId: first, relation: "continues",
  }]);
  const recognized = recognition.decode(answers(recognition.request, { [`link_0_${current}`]: "possible_resolution" }));
  const prepared = plan(recognized);
  assert.equal(prepared.routeRequest.questions.resolve_saved_quote_0, undefined);
  const details = prepared.prepareDetails(answers(prepared.routeRequest, { turn_plan: "stay" }));
  assert.equal(prepared.routeRequest.questions.resolve_saved_exclude_0, undefined);
  assert.deepEqual(Object.keys(details.request.questions.resolve_saved_quote_0.criteria), ["none", first, second]);
  assert.deepEqual(Object.keys(details.request.questions.resolve_saved_exclude_0.criteria), ["none", first, second]);
  assert.equal(details.request.questions.resolve_saved_quote_1, undefined);

  const bases = JSON.parse(details.request.state).resolutionBases as Record<string, string[]>;
  const basisFor = (ids: string[]) => Object.keys(bases).find(key => JSON.stringify(bases[key]) === JSON.stringify(ids))!;
  const select = (primary: string[], saved: string, excluded = "none") => details.decode(answers(details.request, {
    row_stay_0: "resolve", resolve_basis_0: basisFor(primary), resolve_saved_quote_0: saved, resolve_saved_exclude_0: excluded,
  })).plan.issues[0].action;
  assert.deepEqual(select([current], first), { kind: "resolve", evidence: [current, first] });
  assert.deepEqual(select([first, second, current], "none"), { kind: "resolve", evidence: [first, second, current] });
  assert.deepEqual(select([first, second, current], first), { kind: "resolve", evidence: [first, second, current] });
  assert.deepEqual(select([first, second, current], "none", first), { kind: "resolve", evidence: [second, current] });
  assert.deepEqual(select([current], first, first), { kind: "resolve", evidence: [current, second] });
});

test("投影された旧引用だけでも選んだ論点に結び直せる", () => {
  const publicTurns = [
    { turn: 1, speaker: "human", text: "右に曲がっています。" },
    { turn: 2, speaker: "ai", text: "どちらの図形ですか。" },
    { turn: 3, speaker: "human", text: "二枚目についてです。" },
  ] as const;
  const quote = `q_1_0_${publicTurns[0].text.length}` as const;
  const prior = createTrialMemory({
    newIssues: [{ id: "i", point: "端の形", figures: ["s2"], evidence: [] }],
    attempts: [{ issueId: "i", attempt: { id: "previous", kind: "in_progress", turn: 2, evidence: [quote] } }],
  });
  const table = buildEvidenceTable({ publicTurns, existingIssues: prior.issues });
  assert.equal(table.quotes[quote], undefined);
  const recognition = prepareJevRecognition({
    task: "図形の照合", figures, evidence: table, comparison, previousAttention: null, publicTurns,
    progress: buildProgressFacts({ evidence: table, memory: prior }), progressMode: "facts",
  });
  const result = recognition.decode(answers(recognition.request, { relink_saved_0: quote }));
  assert.equal(result.evidence.quotes[quote]?.text, publicTurns[0].text);
  assert.deepEqual(result.evidence.links, [{ issue: { kind: "existing", id: "i" }, quoteId: quote, relation: "continues" }]);
});

test("一つの行き先、二つの起点、訂正と持ち越し、非適用の条件欄", () => {
  const prepared = plan(recognize({ reply_0: "answer" }));
  const labels = { turn_plan: "advance", advance_destination: "advance_6", source_advance_6: "s0_carry_else_repair_now",
    row_advance_6_1: "carry_else_consult_correct", at_advance_6: "on_arrival_hold_else_consult", correction_basis_1: old };
  const response = answers(prepared.request, labels);
  response.turn_plan.probabilities = { stay: 0.8, advance: 0.12, revisit: 0.08 };
  for (const label of Object.keys(response.advance_destination.probabilities)) {
    response.advance_destination.probabilities[label] = label === "advance_1" ? 1 : 0;
  }
  const chosen = decodePlan(prepared, response);
  const routeAnswers = Object.fromEntries(Object.keys(prepared.routeRequest.questions).map(field => [field, response[field]]));
  const details = prepared.prepareDetails(routeAnswers);
  const detailAnswers = Object.fromEntries(Object.keys(details.request.questions).map(field => [field, response[field]]));
  assert.deepEqual(details.decode(detailAnswers).plan, chosen.plan);
  assert.throws(() => details.decode({ ...detailAnswers, turn_plan: response.turn_plan }), /invalid_v34_plan_response/);
  assert.equal(details.request.questions.revisit_destination, undefined);
  assert.equal(details.request.questions.row_revisit_6_0, undefined);
  assert.equal(details.request.questions.correction_basis_1, prepared.request.questions.correction_basis_1);
  assert.deepEqual(Object.keys(prepared.request.questions.turn_plan.criteria), ["stay", "advance", "revisit"]);
  assert.equal(chosen.branch, "advance_6");
  assert.deepEqual(chosen.plan.root, { kind: "advance", destination: { kind: "issue", issueId: "k" } });
  assert.deepEqual(chosen.plan.issues.map(({ subject, action }) => [subject.id, action]), [
    ["i", { kind: "carry", origin: { kind: "ai" }, ifRefused: "repair_now" }],
    ["j", { kind: "carry", origin: { kind: "ai" }, ifRefused: "consult", correctBefore: old }],
  ]);
  assert.equal(chosen.plan.arrival?.kind, "hold");
  assert.ok(chosen.inactive.includes("row_advance_6_0"));
  assert.ok(chosen.inactive.includes("row_revisit_6_0"));
  assert.ok(chosen.inactive.includes("revisit_destination"));
  assert.ok(chosen.inactive.includes("row_stay_0_hold_alternative"));
  assert.ok(!chosen.inactive.includes("advance_destination"));
  const { rootDestinations } = JSON.parse(prepared.request.state);
  assert.deepEqual(rootDestinations.turn_plan, {
    advance: prepared.request.questions.advance_destination.criteria,
    revisit: prepared.request.questions.revisit_destination.criteria,
  });
  assert.match(prepared.request.questions.turn_plan.instructions, /rootDestinations\.turn_plan/);
  assert.match(prepared.request.questions.advance_destination.instructions, /turn_plan で advance/);
  assert.match(prepared.request.questions.advance_destination.criteria.advance_0, /図形 s1（自側の観察 肩が低い 右の端が尖る）/);
  assert.doesNotMatch(prepared.request.questions.advance_destination.criteria.advance_0, /鳥に似ている|下の辺が水平/);
  assert.match(prepared.request.questions.advance_destination.criteria.advance_1, /図形 s2 へ/);
  assert.match(prepared.request.questions.at_advance_6.instructions, /turn_plan で advance、対応する advance_destination で advance_6/);
  assert.equal(prepared.request.questions.row_advance_6_1.criteria.in_progress, undefined);
  assert.equal(prepared.request.questions.row_advance_6_1.criteria.repair_before_revisit, undefined);
  assert.ok(prepared.request.questions.row_revisit_6_1.criteria.repair_before_revisit);
  assert.deepEqual(decodePlan(prepared, answers(prepared.request, {
    ...labels, revisit_destination: "revisit_6", row_advance_6_0: "practical", row_revisit_6_0: "repair_before_revisit", row_stay_0: "consult",
  })).plan, chosen.plan);
  const stay = decodePlan(prepared, answers(prepared.request, {
    row_stay_0: "hold", row_stay_0_hold_alternative: "consult", row_stay_1: "consult", close: "consult",
  }));
  assert.deepEqual(stay.plan.issues[0].action, { kind: "hold", origin: { kind: "ai" }, ifRefused: "consult" });
  assert.equal(stay.plan.issues[1].action.kind, "consult");
  assert.ok(!stay.inactive.includes("row_stay_0_hold_alternative"));
  assert.ok(stay.inactive.includes("row_stay_1_hold_alternative"));
  assert.equal(stay.plan.close, "consult");
  assert.deepEqual(stay.plan.replies, chosen.plan.replies);
  assert.ok(stay.inactive.includes("advance_destination"));
  assert.ok(stay.inactive.includes("revisit_destination"));
  assert.ok(prepared.request.questions.advance_destination.criteria.advance_1, "以前に試した未命名の s2");
  assert.ok(prepared.request.questions.advance_destination.criteria.advance_5, "同じ図形の別論点 j");
});

test("人の保留とAIの追加の持ち越し、AIへの委任と人の選択を区別する", () => {
  const protectedPlan = plan(recognize({ hold_binding_0: "hold_0", hold_binding_1: "uncertain_0" }));
  const stay = decodePlan(protectedPlan, answers(protectedPlan.request, { row_stay_1: "practical" }));
  assert.deepEqual(stay.plan.issues[0].action, {
    kind: "hold", origin: { kind: "human", requestId: `${now}:hold:i`, evidence: [now] },
  });
  assert.equal(stay.plan.issues[1].action.kind, "practical");
  assert.equal(protectedPlan.request.questions.row_stay_0_hold_alternative, undefined);
  assert.ok(protectedPlan.request.questions.row_stay_1.criteria.confirm_request);
  assert.equal(protectedPlan.request.questions.revisit_destination.criteria.revisit_4, undefined);
  const carry = decodePlan(protectedPlan, answers(protectedPlan.request, {
    turn_plan: "advance", advance_destination: "advance_5", source_advance_5: "s0_carry_keep_requested_hold",
    at_advance_5: "independent_hold_else_consult",
  }));
  assert.deepEqual(carry.plan.issues[0].action, { kind: "carry", origin: { kind: "ai" },
    ifRefused: "keep_requested_hold", requestedHold: stay.plan.issues[0].action.origin });
  assert.equal(carry.plan.arrival?.kind === "hold" && carry.plan.arrival.dependency, "independent");

  const directions = recognitionRequest(evidence, false).request.questions.request_direction.criteria;
  const choiceFor = (fragment: string) => Object.entries(directions).find(([, text]) => text.includes(fragment))![0];
  const delegated = plan(recognize({ request_direction: choiceFor("AIに明示的に委任"), affected_scope_0: "included" }));
  assert.equal(delegated.request.questions.turn_plan.criteria.stay, undefined);
  assert.deepEqual(Object.keys(delegated.request.questions.turn_plan.criteria), ["human"]);
  assert.equal(Object.keys(delegated.request.questions.human_destination.criteria).length, 6);
  const delegatedPlan = decodePlan(delegated, answers(delegated.request, { row_human_0_0: "keep_requested_hold" }));
  assert.equal(delegatedPlan.plan.issues[0].action.kind, "hold");
  assert.equal(delegatedPlan.plan.issues[0].action.origin.kind, "human");
  const humanChooses = plan(recognize({ request_direction: choiceFor("相手が自分で選ぶ") }));
  assert.deepEqual(Object.keys(humanChooses.request.questions.turn_plan.criteria), ["human"]);
  assert.match(humanChooses.request.questions.human_destination.criteria.human_0, /相手が自分で/);
  const assent = plan(recognize({ request_direction: "assent_0" }));
  assert.ok(assent.request.questions.turn_plan.criteria.stay);
  const close = plan(recognize({ request_direction: "close_0", reply_0: "answer" }));
  assert.deepEqual(Object.keys(close.request.questions.turn_plan.criteria), ["stay"]);
  assert.equal(decodePlan(close, answers(close.request)).plan.close, "acknowledge_human");
});

test("前段の形式失敗では既存の保留依頼と直接応答を同じ計画で選ぶ", () => {
  const prepared = preparePlan({ task: "図形を呼び分ける", figures, recognition: { status: "unavailable", evidence },
    memory, comparison, progress: buildProgressFacts({ evidence, memory }) });
  assert.equal(JSON.parse(prepared.request.state).requestRecognition.status, "unavailable");
  const decoded = decodePlan(prepared, answers(prepared.request, {
    request_frame: "hold_0_0", reply_0: "answer", frame_1_turn_plan: "stay", row_stay_1: "consult",
  }));
  assert.equal(decoded.plan.issues[0].action.kind, "hold");
  assert.equal(decoded.plan.issues[0].action.origin.kind, "human");
  assert.equal(decoded.plan.issues[1].action.kind, "consult");
  assert.ok(decoded.inactive.includes("frame_open_turn_plan"));
  assert.ok(decoded.inactive.includes("frame_1_advance_destination"));
  assert.ok(decoded.inactive.includes("row_stay_0"));
  assert.ok(Object.keys(prepared.request.questions).length <= 128);
  assert.deepEqual(decoded.plan.replies, [{ quoteId: now, kind: "answer" }]);
  assert.throws(() => decodePlan(prepared, {}), /invalid_v34_plan_response/);
});

test("比較の言及は、論点の作業対象に混ざらない", () => {
  const text = "一枚目の先端は二枚目より細く見えます。";
  const start = text.indexOf("二枚目");
  const table = buildEvidenceTable({
    publicTurns: [{ turn: 2, speaker: "human", text }],
    existingIssues: [{ id: "i", point: "先端の位置", figures: ["s1"], evidence: [] }],
    mentions: [{ turn: 2, speaker: "human", start, end: start + 3 }],
  });
  const local = table.localIssues[0];
  const recognized = recognize({
    [`new_kind_${local.id}`]: "shape",
    [`new_target_${local.id}`]: "figures_1",
    [`referent_m_${local.quoteId.slice(2)}`]: "figures_1",
    [`referent_m_2_${start}_${start + 3}`]: "figures_2",
  }, table);
  const prepared = plan(recognized);
  const state = JSON.parse(prepared.request.state);
  assert.deepEqual(state.subjects[1].figures, ["s1"]);
  assert.deepEqual(recognized.referents.values[`m_2_${start}_${start + 3}`], ["s2"]);
  assert.equal(prepared.request.questions.advance_destination.criteria.advance_0, undefined);
  assert.match(prepared.request.questions.advance_destination.criteria.advance_1, /図形 s2/);
  assert.ok(prepared.request.questions.source_advance_1.criteria.s1_carry_else_consult);
  assert.ok(prepared.request.questions.advance_destination.criteria.advance_4, "同じ図形でも別論点への移行は残る");
});

test("二枚を比較する論点を残し、片方だけの作業へ移れる", () => {
  const table = buildEvidenceTable({
    publicTurns: [{ turn: 2, speaker: "human", text: "台の高さは二枚で同じでしょうか。" }],
    existingIssues: [{ id: "comparison", point: "一枚目と二枚目の台の高さの比較", figures: ["s1", "s2"], evidence: [] }],
  });
  const prepared = plan(recognize({}, table));
  for (const index of [0, 1]) {
    const branch = `advance_${index}`;
    const figureId = figures[index];
    assert.match(prepared.request.questions.advance_destination.criteria[branch], new RegExp(`図形 ${figureId}`));
    const decoded = decodePlan(prepared, answers(prepared.request, {
      turn_plan: "advance", advance_destination: branch, [`source_${branch}`]: "s0_carry_else_consult",
    }));
    assert.deepEqual(decoded.plan.root, { kind: "advance", destination: { kind: "figure", figureId } });
    assert.equal(decoded.plan.issues[0].action.kind, "carry");
    assert.deepEqual(decoded.plan.issues[0].subject.figures, ["s1", "s2"]);
  }
});

test("人が指定した公開の主題は新規論点を起票せずに着地できる", () => {
  const text = "次は胴の部分を見ましょう。";
  const table = buildEvidenceTable({
    publicTurns: [{ turn: 2, speaker: "human", text }],
    existingIssues: [{ id: "i", point: "先端の位置", figures: ["s1"], evidence: [] }],
  });
  const local = table.localIssues[0];
  const directions = recognitionRequest(table, false).request.questions.request_direction.criteria;
  const direction = Object.entries(directions).find(([, choice]) => choice.includes(`公開の主題 ${local.quoteId}`))![0];
  const prepared = plan(recognize({ request_direction: direction, [`new_kind_${local.id}`]: "none" }, table));
  const decoded = decodePlan(prepared, answers(prepared.request));
  const state = JSON.parse(prepared.request.state) as {
    evidence: EvidenceTable; subjects: readonly { id: string }[]; destinations: readonly unknown[];
  };
  assert.equal(decoded.plan.root.kind, "human");
  assert.equal(decoded.plan.root.destination?.kind, "public_topic");
  assert.deepEqual(decoded.plan.root.destination, { kind: "public_topic", topicId: "issue_2_local_1", quoteId: local.quoteId });
  assert.deepEqual(state.destinations, [decoded.plan.root.destination]);
  assert.equal(state.evidence.quotes[decoded.plan.root.destination.quoteId]?.text, text);
  assert.deepEqual(state.subjects.map(subject => subject.id), ["i"]);
  const raised = plan(recognize({ request_direction: direction, [`new_kind_${local.id}`]: "shape" }, table));
  assert.deepEqual(decodePlan(raised, answers(raised.request)).plan.root, decoded.plan.root);
  assert.ok(JSON.parse(raised.request.state).subjects.some(({ id }: { id: string }) => id === "issue_2_local_1"));
});
