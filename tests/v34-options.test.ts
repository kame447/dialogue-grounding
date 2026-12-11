import assert from "node:assert/strict";
import { test } from "node:test";
import type { JevChoiceInput } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import type { ComparisonProjection } from "../dialogue-model/runtime/jev-strategy-trial/comparison.ts";
import { buildEvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import type { EvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import { createTrialMemory } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import { decodePlan, preparePlan } from "../dialogue-model/runtime/jev-strategy-trial/plan.ts";
import { readNewIssues } from "../dialogue-model/runtime/jev-strategy-trial/options.ts";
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
    progress: buildProgressFacts({ evidence: table, memory }), progressMode: judgment ? "facts_and_judgment" : "facts", memory,
  });
}

function plan(recognition = recognize()) {
  return preparePlan({ task: "図形を呼び分ける", figures, recognition, memory, comparison,
    progress: buildProgressFacts({ evidence: recognition.evidence, memory }) });
}

test("前段が選んだ過去と現在の引用を、関係ごとに計画へ渡す。解消は前段で確定し、計画には残らない", () => {
  const front = recognitionRequest(evidence, true).request.questions;
  const oldBasis = Object.entries(front.resolve_0.criteria).find(([, text]) => text === old)![0];
  const recognized = recognize({
    [`link_0_${old}`]: "possible_resolution",
    [`link_0_${now}`]: "continues",
    [`link_1_${now}`]: "raises_issue",
    resolve_0: oldBasis,
    progress_0: "own_only",
    outlook_0: "both__benefit",
    reply_0: "answer",
  }, evidence, true);
  assert.deepEqual(recognized.resolutions, [{ issueId: "i", resolution: { turn: 3, evidence: [old] } }]);
  const prepared = plan(recognized);
  const state = JSON.parse(prepared.request.state) as { evidence: EvidenceTable; subjects: readonly { id: string }[];
    progressJudgments: readonly unknown[]; comparison: ComparisonProjection; resolutionBases?: unknown;
    onIssues: readonly { id: string; involvedNow: boolean; aiHoldUsed: boolean; progress: string }[] };
  assert.deepEqual(state.evidence.links.map(({ issue, quoteId, relation }) => [issue.id, quoteId, relation]), [
    ["i", old, "possible_resolution"], ["i", now, "continues"], ["j", now, "raises_issue"],
  ]);
  assert.equal(state.evidence.quotes[old]?.speaker, "ai");
  assert.deepEqual(state.progressJudgments[0], { issueId: "i", actual: "own_only", continueHere: "both", benefitElsewhere: "benefit" });
  assert.deepEqual(state.comparison.differenceTexts, ["s2には長い台"]);
  assert.equal(state.resolutionBases, undefined);
  // The resolved issue is no longer open; the remaining two are j (touched now) and k (waiting).
  assert.deepEqual(state.subjects.map(({ id }) => id), ["j", "k"]);
  assert.deepEqual(state.onIssues.map(({ id, involvedNow }) => [id, involvedNow]), [["j", true], ["k", false]]);
  assert.match(state.onIssues[1].progress, /持ち越し1回（手番1）/);
  assert.equal(prepared.request.questions.row_stay_0.criteria.unrelated_this_turn, undefined);
  assert.ok(prepared.request.questions.row_stay_1.criteria.unrelated_this_turn);
  for (const removed of ["in_progress", "consult", "resolve"]) assert.equal(prepared.request.questions.row_stay_0.criteria[removed], undefined);
  assert.deepEqual(Object.keys(prepared.request.questions.row_stay_0.criteria).slice(0, 3), ["repair_now", "hold", "practical"]);
  const selected = decodePlan(prepared, answers(prepared.request, { row_stay_0: "repair_now", row_stay_1: "unrelated_this_turn" }));
  assert.deepEqual(selected.plan.issues[0].action, { kind: "resolve", evidence: [old] });
  assert.deepEqual(selected.plan.issues.map(({ subject }) => subject.id), ["i", "j", "k"]);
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
  // Resolution, its old-quote additions and its exclusions are decided in the first stage, never in the plan.
  assert.deepEqual(Object.keys(front.resolve_saved_quote_0.criteria), ["none", first, second]);
  assert.deepEqual(Object.keys(front.resolve_saved_exclude_0.criteria), ["none", first, second]);
  assert.equal(front.resolve_saved_quote_1, undefined);
  const basisFor = (ids: string[]) => Object.entries(front.resolve_0.criteria).find(([, text]) => text === ids.join(" と "))![0];
  const select = (primary: string[], saved: string, excluded = "none") => recognition.decode(answers(recognition.request, {
    [`link_0_${current}`]: "possible_resolution",
    resolve_0: basisFor(primary), resolve_saved_quote_0: saved, resolve_saved_exclude_0: excluded,
  })).resolutions[0].resolution.evidence;
  assert.deepEqual(select([current], first), [current, first]);
  assert.deepEqual(select([first, second, current], "none"), [first, second, current]);
  assert.deepEqual(select([first, second, current], first), [first, second, current]);
  assert.deepEqual(select([first, second, current], "none", first), [second, current]);
  assert.deepEqual(select([current], first, first), [current, second]);
  const recognized = recognition.decode(answers(recognition.request, { [`link_0_${current}`]: "possible_resolution" }));
  const prepared = plan(recognized);
  for (const field of ["resolve_saved_quote_0", "resolve_saved_exclude_0", "resolve_0", "resolve_basis_0"]) {
    assert.equal(prepared.request.questions[field], undefined);
  }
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
    progress: buildProgressFacts({ evidence: table, memory: prior }), progressMode: "facts", memory: prior,
  });
  const result = recognition.decode(answers(recognition.request, { relink_saved_0: quote }));
  assert.equal(result.evidence.quotes[quote]?.text, publicTurns[0].text);
  assert.deepEqual(result.evidence.links, [{ issue: { kind: "existing", id: "i" }, quoteId: quote, relation: "continues" }]);
});

test("一つの行き先、二つの起点、訂正と持ち越し、非適用の条件欄", () => {
  const prepared = plan(recognize({ reply_0: "answer", [`link_0_${now}`]: "continues", [`link_1_${now}`]: "continues" }));
  const labels = { turn_plan: "advance", advance_destination: "advance_6", source_advance_6: "s0_carry_else_repair_now",
    row_advance_6_1: "carry_else_repair_now_correct", at_advance_6: "on_arrival_hold_else_repair_now", correction_basis_1: old };
  const response = answers(prepared.request, labels);
  response.turn_plan.probabilities = { stay: 0.8, advance: 0.2 };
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
  assert.deepEqual(Object.keys(prepared.request.questions.turn_plan.criteria), ["stay", "advance"]);
  assert.equal(prepared.revisitOpportunity, false);
  assert.equal(prepared.waitingIssueCount, 1);
  assert.equal(chosen.branch, "advance_6");
  assert.deepEqual(chosen.plan.root, { kind: "advance", destination: { kind: "issue", issueId: "k" } });
  assert.deepEqual(chosen.plan.issues.map(({ subject, action }) => [subject.id, action]), [
    ["i", { kind: "carry", origin: { kind: "ai" }, ifRefused: "repair_now" }],
    ["j", { kind: "carry", origin: { kind: "ai" }, ifRefused: "repair_now", correctBefore: old }],
  ]);
  assert.equal(chosen.plan.arrival?.kind, "hold");
  assert.ok(chosen.inactive.includes("row_advance_6_0"));
  assert.ok(!chosen.inactive.includes("advance_destination"));
  const { rootDestinations } = JSON.parse(prepared.request.state);
  assert.deepEqual(rootDestinations.turn_plan, {
    advance: prepared.request.questions.advance_destination.criteria,
  });
  assert.match(prepared.request.questions.turn_plan.instructions, /rootDestinations\.turn_plan/);
  assert.match(prepared.request.questions.advance_destination.instructions, /turn_plan で advance/);
  assert.equal(prepared.request.questions.advance_destination.criteria.advance_0, undefined, "今扱っている図形のままでは移行しない");
  assert.match(prepared.request.questions.advance_destination.criteria.advance_1, /図形 s2 へ/);
  assert.match(prepared.request.questions.at_advance_6.instructions, /turn_plan で advance、対応する advance_destination で advance_6/);
  assert.equal(prepared.request.questions.row_advance_6_1.criteria.in_progress, undefined);
  assert.equal(prepared.request.questions.row_advance_6_1.criteria.repair_before_revisit, undefined);
  assert.deepEqual(decodePlan(prepared, answers(prepared.request, {
    ...labels, row_advance_6_0: "practical", row_stay_0: "practical",
  })).plan, chosen.plan);
  const stay = decodePlan(prepared, answers(prepared.request, {
    row_stay_0: "hold", row_stay_1: "practical", close: "consult",
  }));
  assert.deepEqual(stay.plan.issues[0].action, { kind: "hold", origin: { kind: "ai" }, ifRefused: "repair_now" });
  assert.equal(stay.plan.issues[1].action.kind, "practical");
  // Hold needs no follow-up question and consulting is no longer a fallback anywhere.
  assert.equal(Object.keys(prepared.request.questions).some(field => field.endsWith("_hold_alternative")), false);
  const planned = Object.entries(prepared.request.questions).filter(([field]) => /^(row|source|at)_/.test(field));
  assert.ok(planned.length > 0);
  assert.ok(planned.every(([, { criteria }]) => Object.keys(criteria).every(label => !label.includes("consult"))));
  assert.ok(prepared.request.questions.close.criteria.consult, "終了の相談は残る");
  assert.equal(stay.plan.close, "consult");
  assert.deepEqual(stay.plan.replies, chosen.plan.replies);
  assert.ok(stay.inactive.includes("advance_destination"));
  assert.ok(prepared.request.questions.advance_destination.criteria.advance_1, "以前に試した未命名の s2");
  assert.equal(prepared.request.questions.advance_destination.criteria.advance_5, undefined, "今扱っている論点 j は移行先から外す");
  for (const { criteria } of Object.values(prepared.request.questions).filter(({ instructions }) => instructions.includes("起点と代替"))) {
    assert.ok(Object.keys(criteria).every(label => !label.startsWith("s2_")), "待機中の k はどの行き先でも起点にしない");
  }
});

test("人の保留とAIの追加の持ち越し、AIへの委任と人の選択を区別する", () => {
  const protectedPlan = plan(recognize({ hold_binding_0: "hold_0", hold_binding_1: "uncertain_0", [`link_0_${now}`]: "continues", [`link_1_${now}`]: "continues" }));
  const stay = decodePlan(protectedPlan, answers(protectedPlan.request, { row_stay_1: "practical" }));
  assert.deepEqual(stay.plan.issues[0].action, {
    kind: "hold", origin: { kind: "human", requestId: `${now}:hold:i`, evidence: [now] },
  });
  assert.equal(stay.plan.issues[1].action.kind, "practical");
  assert.ok(protectedPlan.request.questions.row_stay_1.criteria.confirm_request);
  assert.equal(protectedPlan.request.questions.revisit_destination, undefined);
  const carry = decodePlan(protectedPlan, answers(protectedPlan.request, {
    turn_plan: "advance", advance_destination: "advance_6", source_advance_6: "s0_carry_keep_requested_hold",
    at_advance_6: "independent_hold_else_repair_now",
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

test("同じ論点に人から保留と実用上の合意の求めがあるときは、詳細段でどちらも選べる", () => {
  const text = "肩の幅の細かい違いは気にせずこの形の呼び名を決めませんか。";
  const table = buildEvidenceTable({
    publicTurns: [{ turn: 1, speaker: "ai", text: previous }, { turn: 2, speaker: "human", text }],
    existingIssues: evidence.existingIssues,
  });
  const [quoteId] = table.currentHuman;
  const row = "row_stay_1";
  const chosen = plan(recognize({ hold_binding_1: "hold_0", practical_binding_1: "practical_0" }, table));
  const details = chosen.prepareDetails(answers(chosen.routeRequest, { turn_plan: "stay" }));
  assert.deepEqual(Object.keys(details.request.questions[row].criteria), ["keep_requested_hold", "practical"]);
  for (const [choice, kind] of [["keep_requested_hold", "hold"], ["practical", "practical"]] as const) {
    const selected = details.decode(answers(details.request, { [row]: choice })).plan.issues[1].action;
    assert.deepEqual(selected, { kind, origin: { kind: "human", requestId: `${quoteId}:${kind}:j`, evidence: [quoteId] } });
  }
  const holdOnly = plan(recognize({ hold_binding_1: "hold_0" }, table));
  assert.deepEqual(Object.keys(holdOnly.request.questions[row].criteria), ["keep_requested_hold"]);
});

test("前段の形式失敗では既存の保留依頼と直接応答を同じ計画で選ぶ", () => {
  const prepared = preparePlan({ task: "図形を呼び分ける", figures, recognition: { status: "unavailable", evidence },
    memory, comparison, progress: buildProgressFacts({ evidence, memory }) });
  assert.equal(JSON.parse(prepared.request.state).requestRecognition.status, "unavailable");
  const decoded = decodePlan(prepared, answers(prepared.request, {
    request_frame: "hold_0_0", reply_0: "answer", frame_1_turn_plan: "stay", row_stay_1: "practical",
  }));
  assert.equal(decoded.plan.issues[0].action.kind, "hold");
  assert.equal(decoded.plan.issues[0].action.origin.kind, "human");
  assert.equal(decoded.plan.issues[1].action.kind, "practical");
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
    [`new_gap_${local.id}`]: "unnarrowed",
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
  assert.ok(prepared.request.questions.source_advance_1.criteria.s1_carry_else_repair_now);
  assert.match(prepared.request.questions.advance_destination.criteria.advance_4, /図形 s1 の別の観点（他の図形との違い）/);
  assert.ok(prepared.request.questions.source_advance_4.criteria.s1_carry_else_repair_now, "同じ図形の別の問いへは、その図形の論点を持ち越して移れる");
  assert.equal(prepared.request.questions.source_advance_4.criteria.s0_carry_else_repair_now, undefined, "観点の分かる論点だけが起点になる");
});

test("二枚を比較する論点を残し、別の図形へ進める", () => {
  const table = buildEvidenceTable({
    publicTurns: [{ turn: 2, speaker: "human", text: "台の高さは二枚で同じでしょうか。" }],
    existingIssues: [{ id: "comparison", point: "一枚目と二枚目の台の高さの比較", figures: ["s1", "s2"], evidence: [] }],
  });
  const prepared = plan(recognize({ [`link_0_${table.currentHuman[0]}`]: "continues" }, table));
  assert.equal(prepared.request.questions.row_stay_0.criteria.practical, undefined);
  assert.equal(prepared.request.questions.advance_destination.criteria.advance_0, undefined);
  assert.equal(prepared.request.questions.advance_destination.criteria.advance_1, undefined);
  for (const index of [2, 3]) {
    const branch = `advance_${index}`;
    const figureId = figures[index];
    assert.match(prepared.request.questions.advance_destination.criteria[branch], new RegExp(`図形 ${figureId}`));
    const decoded = decodePlan(prepared, answers(prepared.request, {
      turn_plan: "advance", advance_destination: branch, [`source_${branch}`]: "s0_carry_else_repair_now",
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
  const prepared = plan(recognize({ request_direction: direction, [`new_gap_${local.id}`]: "none" }, table));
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
  const raised = plan(recognize({ request_direction: direction, [`new_gap_${local.id}`]: "unnarrowed" }, table));
  assert.deepEqual(decodePlan(raised, answers(raised.request)).plan.root, decoded.plan.root);
  assert.ok(JSON.parse(raised.request.state).subjects.some(({ id }: { id: string }) => id === "issue_2_local_1"));
});

test("広い明示的な食い違いが狭い一図形の部分句を吸収しても、論点は狭い候補を保つ", () => {
  const spoken = [
    { turn: 1, speaker: "ai", text: "右端が水平な形です。" },
    { turn: 2, speaker: "human", text: "私のほうは下から縦に張り出していて、右端は尖っています。同じ形ですか？" },
  ] as const;
  const table = buildEvidenceTable({ publicTurns: spoken, existingIssues: [], quotes: [] });
  const gaps = Object.fromEntries(table.localIssues.map(({ id }) => [id, "explicit"]));
  const aspects = Object.fromEntries(table.localIssues.map(({ id }) => [id, "whole"]));
  const [widest, ...parts] = [...table.localIssues].sort((a, b) =>
    (table.quotes[b.quoteId]!.end - table.quotes[b.quoteId]!.start) - (table.quotes[a.quoteId]!.end - table.quotes[a.quoteId]!.start));
  const ownTargets = Object.fromEntries([[widest.id, [...figures]], [parts[0].id, ["s4"]], ...parts.slice(1).map(({ id }) => [id, null])]);
  const found = readNewIssues(table, gaps, aspects, ownTargets);
  assert.equal(found.length, 1, "独立論点は一本のまま");
  assert.deepEqual(found[0].figures, ["s4"]);
  const unknown = readNewIssues(table, gaps, aspects, { ...ownTargets, [widest.id]: null });
  assert.deepEqual(unknown[0].figures, ["s4"], "親が図形を持たなくても子の候補を引き継ぐ");
});

test("広い明示的な食い違いが互いに素な狭い部分句を吸収したら、その候補の和集合を保つ", () => {
  const spoken = [
    { turn: 1, speaker: "ai", text: "右端が水平な形です。" },
    { turn: 2, speaker: "human", text: "私のほうは下から縦に張り出していて、右端は尖っています。同じ形ですか？" },
  ] as const;
  const table = buildEvidenceTable({ publicTurns: spoken, existingIssues: [], quotes: [] });
  const gaps = Object.fromEntries(table.localIssues.map(({ id }) => [id, "explicit"]));
  const aspects = Object.fromEntries(table.localIssues.map(({ id }) => [id, "whole"]));
  const [widest, first, second, ...rest] = [...table.localIssues].sort((a, b) =>
    (table.quotes[b.quoteId]!.end - table.quotes[b.quoteId]!.start) - (table.quotes[a.quoteId]!.end - table.quotes[a.quoteId]!.start));
  const targets = Object.fromEntries([[widest.id, [...figures]], [first.id, ["s4"]], [second.id, ["s1"]], ...rest.map(({ id }) => [id, null])]);
  const found = readNewIssues(table, gaps, aspects, targets);
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].figures, ["s1", "s4"]);
});

test("絞れていない疑いの親が図形未特定の明示的な子を吸収したら、明示的なズレへ上げて根拠を残す", () => {
  const spoken = [
    { turn: 1, speaker: "ai", text: "右端が水平な形です。" },
    { turn: 2, speaker: "human", text: "私のほうは下から縦に張り出していて、右端は尖っています。同じ形ですか？" },
  ] as const;
  const table = buildEvidenceTable({ publicTurns: spoken, existingIssues: [], quotes: [] });
  const [widest, child, ...rest] = [...table.localIssues].sort((a, b) =>
    (table.quotes[b.quoteId]!.end - table.quotes[b.quoteId]!.start) - (table.quotes[a.quoteId]!.end - table.quotes[a.quoteId]!.start));
  const gaps = Object.fromEntries([[widest.id, "unnarrowed"], [child.id, "explicit"], ...rest.map(({ id }) => [id, "none"])]);
  const aspects = Object.fromEntries(table.localIssues.map(({ id }) => [id, "whole"]));
  const targets = Object.fromEntries([[widest.id, ["s1", "s2"]], [child.id, null], ...rest.map(({ id }) => [id, null])]);
  const found = readNewIssues(table, gaps, aspects, targets);
  assert.equal(found.length, 1);
  assert.equal(found[0].gap, "explicit");
  assert.deepEqual(found[0].figures, ["s1", "s2"]);
  assert.ok(found[0].evidence.includes(widest.quoteId) && found[0].evidence.includes(child.quoteId));
  assert.equal(found[0].evidence[0], child.quoteId, "明示した引用が先頭");
});
