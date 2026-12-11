import assert from "node:assert/strict";
import test from "node:test";
import type { JevChoiceInput } from "../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import { narrowComparisonForIssue } from "../dialogue-model/runtime/jev-strategy-trial/comparison.ts";
import type { ComparisonProjection } from "../dialogue-model/runtime/jev-strategy-trial/comparison.ts";
import { readNewIssues } from "../dialogue-model/runtime/jev-strategy-trial/options.ts";
import { buildEvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import { aiHoldUsed, applyTrialUpdates, createTrialMemory, issueStatus } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import type { TrialMemory } from "../dialogue-model/runtime/jev-strategy-trial/memory.ts";
import { applyNamingChoices, emptyNamingLedger } from "../dialogue-model/runtime/jev-strategy-trial/naming.ts";
import type { NamingAgreement, NamingProposal } from "../dialogue-model/runtime/jev-strategy-trial/naming.ts";
import { preparePlan } from "../dialogue-model/runtime/jev-strategy-trial/plan.ts";
import { prepareJevRecognition } from "../dialogue-model/runtime/jev-strategy-trial/prestage.ts";
import { buildProgressFacts } from "../dialogue-model/runtime/jev-strategy-trial/progress.ts";

const figures = ["s1", "s2", "s3", "s4"] as const;
const comparison: ComparisonProjection = {
  guide: "自側",
  figures: {
    s1: { edge: [["m1", "右端が尖る"]] }, s2: { edge: [["m2", "右端が水平"]] },
    s3: { edge: [["m3", "下に張り出す"]] }, s4: { edge: [["m4", "下は水平"]] },
  },
  differenceTexts: ["端の形が違う"],
  pairDifferences: [["s1", "s2", [["r1", 0]]], ["s3", "s4", [["r2", 0]]], ["s1", "s3", [["r3", 0]]]],
  relations: [
    { figures: ["s1", "s2"], claims: { r1: ["difference", "observed", "端の形が違う", ["m1", "m2"]] } },
    { figures: ["s3", "s4"], claims: { r2: ["difference", "observed", "端の形が違う", ["m3", "m4"]] } },
    { figures: ["s1", "s3"], claims: { r3: ["difference", "observed", "端の形が違う", ["m1", "m3"]] } },
  ],
  measurements: { values: [], bases: [], features: { m1: [], m3: [] }, relations: [["r1", 0, ["s1", "s2"], "difference", "observed"], ["r2", 0, ["s3", "s4"], "difference", "observed"]] },
};

function answers(input: JevChoiceInput, supplied: Readonly<Record<string, string>> = {}) {
  for (const field of Object.keys(supplied)) assert.ok(input.questions[field], field);
  return Object.fromEntries(Object.entries(input.questions).map(([field, { criteria }]) => {
    const labels = Object.keys(criteria);
    const choice = supplied[field] ?? labels[0];
    assert.ok(labels.includes(choice), `${field}=${choice}`);
    return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(label => [label, label === choice ? 1 : 0])) }];
  }));
}

test("AI主導の保留の使用済みと公然化は記録から読め、公然化は最初の一回だけ残る", () => {
  const quote = "q_1_0_3" as const;
  const base = createTrialMemory({ newIssues: [{ id: "g", point: "端", figures: ["s1"], evidence: [], gap: { origin: "suspected", quoteId: quote, aspect: "whole" } }] });
  assert.equal(aiHoldUsed(base.issues[0]), false);
  const human = applyTrialUpdates(base, { attempts: [{ issueId: "g", attempt: { id: "a1", turn: 2, evidence: [], kind: "hold", origin: { kind: "human", requestId: "r", evidence: [quote] } } }] });
  assert.equal(aiHoldUsed(human.issues[0]), false, "人が求めた保留は AI 主導には数えない");
  const used = applyTrialUpdates(human, {
    attempts: [{ issueId: "g", attempt: { id: "a2", turn: 3, evidence: [], kind: "hold", origin: { kind: "ai" } } }],
    disclosures: [{ issueId: "g", turn: 3 }],
  });
  assert.equal(aiHoldUsed(used.issues[0]), true);
  assert.equal(used.issues[0].gap?.publiclyDisclosedTurn, 3);
  assert.equal(applyTrialUpdates(used, { disclosures: [{ issueId: "g", turn: 5 }] }).issues[0].gap?.publiclyDisclosedTurn, 3);
});

const proposal: NamingProposal = { figureId: "s1", name: "帆", quoteId: "q_1_0_9", proposedBy: "ai", turn: 1 };
function agreed(): { memory: TrialMemory; agreement: NamingAgreement } {
  const ledger = applyNamingChoices(emptyNamingLedger(), [{ kind: "agree", figureId: "s1", proposal, evidenceQuoteId: "q_2_0_5", mode: "full" }], 3);
  const memory = createTrialMemory({
    newIssues: [{ id: "g", point: "端", figures: ["s1"], evidence: [] }],
    naming: ledger,
    parentCoverage: [{ issueId: "g", coverage: { turn: 3, decision: "covered", parents: [{ figureId: "s1", name: "帆", agreementTurn: 3 }] } }],
  });
  return { memory, agreement: ledger.agreements[0] };
}

test("上位の名前の撤回は、名前の合意で閉じた論点だけを開き直し、公開根拠で解消した論点は戻さない", () => {
  const { memory, agreement } = agreed();
  assert.equal(issueStatus(memory.issues[0], memory.naming), "covered");
  const withdrawn = applyNamingChoices(memory.naming, [{ kind: "retract", figureId: "s1", agreement, evidenceQuoteId: "q_4_0_5" }], 5);
  assert.equal(issueStatus(memory.issues[0], withdrawn), "open");
  const resolved = applyTrialUpdates(memory, { resolutions: [{ issueId: "g", resolution: { turn: 4, evidence: ["q_4_0_5"] } }] });
  assert.equal(issueStatus(resolved.issues[0], memory.naming), "resolved");
  assert.equal(issueStatus(resolved.issues[0], withdrawn), "resolved");
});

const turns = [
  { turn: 1, speaker: "ai", text: "帆と呼びましょう。" },
  { turn: 2, speaker: "human", text: "はい、帆で。" },
  { turn: 3, speaker: "ai", text: "では帆で決まりですね。" },
  { turn: 4, speaker: "human", text: "やっぱり違います。" },
] as const;

test("前段は撤回を先に適用し、撤回された名前の合意では下位の論点を閉じない。撤回がなければ閉じる", () => {
  const { memory } = agreed();
  const table = buildEvidenceTable({ publicTurns: turns, existingIssues: memory.issues, quotes: ["q_1_0_9"] });
  const recognition = prepareJevRecognition({
    task: "呼び名", figures, evidence: table, comparison, previousAttention: null, publicTurns: turns, memory,
    progress: buildProgressFacts({ evidence: table, memory }), progressMode: "facts",
  });
  const retract = Object.keys(recognition.request.questions.naming_0.criteria).find(label => label.startsWith("retract_"))!;
  assert.ok(recognition.request.questions.parent_coverage_0, "撤回しうるので追及不要の判断も同じ呼び出しで求める");
  const kept = recognition.decode(answers(recognition.request, { parent_coverage_0: "covered" }));
  assert.equal(kept.parentCoverage.length, 1);
  const retracted = recognition.decode(answers(recognition.request, { naming_0: retract, parent_coverage_0: "covered" }));
  assert.deepEqual(retracted.naming.map(choice => choice.kind), ["retract", "none", "none", "none"]);
  assert.deepEqual(retracted.parentCoverage, []);
  assert.equal(retracted.namingLedger.withdrawals.length, 1);
  const subjectsOf = (recognized: typeof kept) => (JSON.parse(preparePlan({
    task: "呼び名", figures, recognition: recognized, memory, comparison, progress: buildProgressFacts({ evidence: recognized.evidence, memory }),
  }).request.state) as { subjects: { id: string }[] }).subjects.map(({ id }) => id);
  assert.deepEqual(subjectsOf(kept), [], "名前の合意で閉じた論点は計画に出ない");
  assert.deepEqual(subjectsOf(retracted), ["g"], "撤回した手番にその場で再評価できる");
});

test("名前の合意か論点の解消の直後に待機中の論点があれば、前段のあとも計画へ進む", () => {
  const waiting = createTrialMemory({ newIssues: [{ id: "w", point: "別の端", figures: ["s2"], evidence: [] }] });
  const settled = applyTrialUpdates(waiting, {
    naming: applyNamingChoices(emptyNamingLedger(), [{ kind: "agree", figureId: "s1", proposal, evidenceQuoteId: "q_2_0_5", mode: "full" }], 3),
  });
  const planFor = (memory: TrialMemory) => {
    const table = buildEvidenceTable({ publicTurns: turns, existingIssues: memory.issues, quotes: ["q_1_0_9"] });
    const recognition = prepareJevRecognition({
      task: "呼び名", figures, evidence: table, comparison, previousAttention: null, publicTurns: turns, memory,
      progress: buildProgressFacts({ evidence: table, memory }), progressMode: "facts",
    });
    const recognized = recognition.decode(answers(recognition.request));
    return preparePlan({ task: "呼び名", figures, recognition: recognized, memory, comparison, progress: buildProgressFacts({ evidence: recognized.evidence, memory }) });
  };
  assert.equal(planFor(waiting).ordinary?.branch, "ordinary", "待機中の論点があっても、区切りがなければ通常応答");
  assert.equal(planFor(settled).ordinary, null, "直前の命名合意と待機中の論点があれば再訪の機会を残す");
  assert.equal(planFor(createTrialMemory()).ordinary?.branch, "ordinary");
});

test("③の比較は候補の図形どうしに絞り、対象未特定なら関係を渡さず、全図形が候補なら観察だけを渡す", () => {
  const two = narrowComparisonForIssue(comparison, { candidates: ["s3", "s4"], allFigures: figures, publicClues: ["下に張り出す"] });
  assert.ok(!("scope" in two));
  assert.deepEqual(Object.keys(two.figures), ["s3", "s4"]);
  assert.deepEqual(two.pairDifferences.map(([first, second]) => [first, second]), [["s3", "s4"]]);
  assert.deepEqual(two.relations.map(group => group.figures), [["s3", "s4"]]);
  assert.deepEqual(two.measurements?.relations.map(([id]) => id), ["r2"]);
  assert.deepEqual(Object.keys(two.measurements?.features ?? {}), ["m3"]);
  assert.deepEqual(two.differenceTexts, ["端の形が違う"], "参照されない文は残さない");
  const one = narrowComparisonForIssue(comparison, { candidates: ["s3"], allFigures: figures, publicClues: [] });
  assert.ok(!("scope" in one));
  assert.deepEqual(one.pairDifferences.map(([first, second]) => [first, second]), [["s3", "s4"], ["s1", "s3"]], "単一候補は他の図形との区別を残す");
  assert.deepEqual(one.measurements?.relations.map(([id]) => id), ["r2"]);
  const lone = narrowComparisonForIssue({ ...comparison, pairDifferences: [["s1", "s2", [["r1", 0]]]] }, { candidates: ["s4"], allFigures: figures, publicClues: [] });
  assert.ok(!("scope" in lone));
  assert.deepEqual(lone.differenceTexts, []);
  assert.deepEqual(lone.pairDifferences, []);
  const none = narrowComparisonForIssue(comparison, { candidates: [], allFigures: figures, publicClues: ["端がある"] });
  assert.deepEqual(none, { scope: "target_unspecified", reason: (none as { reason: string }).reason, publicClues: ["端がある"] });
  assert.ok(!JSON.stringify(none).includes("pairDifferences") && !JSON.stringify(none).includes("relations"));
  const all = narrowComparisonForIssue(comparison, { candidates: [...figures], allFigures: figures, publicClues: [] });
  assert.ok("scope" in all && all.scope === "all_candidates");
  assert.deepEqual(Object.keys((all as { observations: object }).observations), [...figures]);
  assert.ok(!JSON.stringify(all).includes("pairDifferences"));
});

const twoTurns = [
  { turn: 1, speaker: "ai", text: "どんな形ですか。" },
  { turn: 2, speaker: "human", text: "端の形が二つありそうです。" },
] as const;

function recognize(memory: TrialMemory, supplied: Readonly<Record<string, string>>) {
  const table = buildEvidenceTable({ publicTurns: twoTurns, existingIssues: memory.issues, quotes: [] });
  const recognition = prepareJevRecognition({
    task: "呼び名", figures, evidence: table, comparison, previousAttention: null, publicTurns: twoTurns, memory,
    progress: buildProgressFacts({ evidence: table, memory }), progressMode: "facts",
  });
  const mask = (ids: readonly string[]) => `figures_${figures.reduce((sum, id, index) => ids.includes(id) ? sum + (1 << index) : sum, 0)}`;
  return { recognition, mask, decoded: (extra: Record<string, string>) => recognition.decode(answers(recognition.request, { ...supplied, ...extra })) };
}

test("今の論点の候補図形と論点自身は advance の行き先に出ず、未関与の図形だけが出る", () => {
  const memory = createTrialMemory();
  const { mask, decoded } = recognize(memory, {});
  const recognized = decoded({ new_gap_local_1: "unnarrowed", new_target_local_1: mask(["s1", "s2"]) });
  assert.equal(recognized.status === "ok" && recognized.newIssues.length, 1);
  const plan = preparePlan({ task: "呼び名", figures, recognition: recognized, memory, comparison, progress: buildProgressFacts({ evidence: recognized.evidence, memory }) });
  const offered = Object.values(plan.routeRequest.questions.advance_destination.criteria).join("\n");
  assert.ok(!offered.includes("図形 s1（") && !offered.includes("図形 s2（"), offered);
  assert.ok(offered.includes("図形 s3（") && offered.includes("図形 s4（"), offered);
  assert.ok(!/論点 issue_\d+_local/.test(offered), offered);
});

test("同じ二候補に割れた未決の論点が開いていれば、新しい論点を起こさず継続として合流し、保留済みの記録を保つ", () => {
  const quote = "q_1_0_6" as const;
  const memory = createTrialMemory({
    newIssues: [{ id: "g", point: "端", figures: ["s3", "s4"], evidence: [quote], gap: { origin: "suspected", quoteId: quote, aspect: "whole" } }],
    attempts: [{ issueId: "g", attempt: { id: "a1", turn: 1, evidence: [], kind: "hold", origin: { kind: "ai" } } }],
  });
  const { mask, decoded } = recognize(memory, {});
  const touched = Object.keys(recognize(memory, {}).recognition.request.questions).filter(field => /^link_\d+_q_2_/.test(field));
  const recognized = decoded({ ...Object.fromEntries(touched.map(field => [field, "unrelated"])), new_gap_local_1: "unnarrowed", new_target_local_1: mask(["s3", "s4"]) });
  assert.equal(recognized.status, "ok");
  if (recognized.status !== "ok") return;
  assert.deepEqual(recognized.newIssues, [], "第二の論点を起こさない");
  assert.ok(recognized.relations.quoteLinks.some(link => link.issue.kind === "existing" && link.issue.id === "g" && link.relation === "continues"));
  assert.equal(aiHoldUsed(memory.issues[0]), true);
  const plan = preparePlan({ task: "呼び名", figures, recognition: recognized, memory, comparison, progress: buildProgressFacts({ evidence: recognized.evidence, memory }) });
  assert.equal(plan.ordinary, null, "既存の論点が今の発話に関わるので計画へ進む");
});

test("比較の絞り込みは差の出所（hypothesis など）を番号の振り直し後も保つ", () => {
  const withSource: ComparisonProjection = { ...comparison, pairDifferences: [["s1", "s2", [["r1", 0, "hypothesis"]]], ["s3", "s4", [["r2", 0, "hypothesis"]]]] };
  const narrowed = narrowComparisonForIssue(withSource, { candidates: ["s3", "s4"], allFigures: figures, publicClues: [] });
  assert.ok(!("scope" in narrowed));
  assert.deepEqual(narrowed.pairDifferences, [["s3", "s4", [["r2", 0, "hypothesis"]]]]);
});

test("一つの発話の中の部分句は、全体が明示的な食い違いなら別の論点にならず、全体の根拠へまとまる", () => {
  const spoken = [
    { turn: 1, speaker: "ai", text: "右端が水平な形です。" },
    { turn: 2, speaker: "human", text: "私のほうは下から縦に張り出していて、右端は尖っています。同じ形ですか？" },
  ] as const;
  const table = buildEvidenceTable({ publicTurns: spoken, existingIssues: [], quotes: [] });
  const all = Object.fromEntries(table.localIssues.map(({ id }) => [id, "explicit"]));
  const aspects = Object.fromEntries(table.localIssues.map(({ id }) => [id, "whole"]));
  const found = readNewIssues(table, all, aspects, { local_1: ["s3"], local_2: ["s3"], local_3: null, local_4: null });
  assert.equal(found.length, 1);
  assert.equal(found[0].quoteId, "q_2_0_35");
  assert.deepEqual([...found[0].evidence].sort(), ["q_2_0_18", "q_2_0_35", "q_2_18_28", "q_2_28_35"].sort());
  // Without a flagged whole, parts that name figures of different candidates stay separate.
  const parts = readNewIssues(table, { local_1: "none", local_2: "unnarrowed", local_3: "unnarrowed", local_4: "none" }, aspects,
    { local_1: null, local_2: ["s1"], local_3: ["s2"], local_4: null });
  assert.equal(parts.length, 2);
});

test("名前の合意で閉じた論点が14本溜まっても、前段の設問は128問以内で、解消の設問は閉じた論点には出ない", () => {
  const ledger = applyNamingChoices(emptyNamingLedger(), [{ kind: "agree", figureId: "s1", proposal, evidenceQuoteId: "q_2_0_5", mode: "full" }], 3);
  const parents = [{ figureId: "s1", name: "帆", agreementTurn: 3 }];
  const ids = Array.from({ length: 14 }, (_, index) => `c${index}`);
  const memory = createTrialMemory({
    newIssues: ids.map(id => ({ id, point: `端${id}`, figures: ["s1"], evidence: [] })),
    naming: ledger,
    parentCoverage: ids.map(issueId => ({ issueId, coverage: { turn: 3, decision: "covered" as const, parents } })),
  });
  assert.ok(memory.issues.every(issue => issueStatus(issue, memory.naming) === "covered"));
  const table = buildEvidenceTable({ publicTurns: turns, existingIssues: memory.issues, quotes: ["q_1_0_9"] });
  const recognition = prepareJevRecognition({
    task: "呼び名", figures, evidence: table, comparison, previousAttention: null, publicTurns: turns, memory,
    progress: buildProgressFacts({ evidence: table, memory }), progressMode: "facts",
  });
  const fields = Object.keys(recognition.request.questions);
  assert.ok(fields.length <= 128, `${fields.length}`);
  assert.ok(!fields.some(field => /^resolve_/.test(field)), "閉じた論点の解消は毎手番は尋ねない");
  assert.ok(fields.some(field => /^parent_coverage_/.test(field)), "撤回しうるので追及不要の判断は残る");
});

test("前段が使えないときも、計画段が命名と追及不要の判断を代わりに求め、合意の記録機会を失わない", () => {
  const ledger = applyNamingChoices(emptyNamingLedger(), [{ kind: "agree", figureId: "s1", proposal, evidenceQuoteId: "q_2_0_5", mode: "full" }], 3);
  const memory = createTrialMemory({ newIssues: [{ id: "g", point: "端", figures: ["s1"], evidence: [] }], naming: ledger });
  assert.equal(issueStatus(memory.issues[0], memory.naming), "open");
  const table = buildEvidenceTable({ publicTurns: turns, existingIssues: memory.issues, quotes: ["q_1_0_9"] });
  const plan = preparePlan({
    task: "呼び名", figures, recognition: { status: "unavailable", evidence: table }, memory, comparison,
    progress: buildProgressFacts({ evidence: table, memory }),
  });
  const naming = Object.keys(plan.routeRequest.questions).filter(field => /^naming_\d+$/.test(field));
  assert.equal(naming.length, 4, "全図形の命名の設問が残る");
  assert.ok(plan.routeRequest.questions.parent_coverage_0, "追及不要の判断が残る");
  const decoded = plan.decode(answers(plan.request, { parent_coverage_0: "covered" }));
  assert.equal(decoded.plan.naming.length, 4);
  assert.deepEqual(decoded.plan.parentCoverage.map(row => [row.issueId, row.coverage.decision]), [["g", "covered"]]);
});

test("一図形に絞った③の比較は、他の図形との区別（difference / identifies）とその根拠の観察だけを残す", () => {
  const wide: ComparisonProjection = {
    ...comparison,
    figures: { ...comparison.figures, s3: { edge: [["m3", "下に張り出す"], ["m9", "上縁が水平"]], base: [["m5", "底が広い"]] } },
    relations: [
      ...comparison.relations,
      { figures: ["s1", "s3", "s4"], claims: { r4: ["shared", "observed", "三つとも上が低い", ["m5"]] } },
      { figures: ["s3", "s4"], claims: { r5: ["salient", "observed", "目立つ張り出し", ["m9"]] } },
    ],
  };
  const one = narrowComparisonForIssue(wide, { candidates: ["s3"], allFigures: figures, publicClues: [] });
  assert.ok(!("scope" in one));
  const kinds = one.relations.flatMap(group => Object.values(group.claims).map(claim => claim[0]));
  assert.ok(kinds.length > 0 && kinds.every(kind => kind === "difference" || kind === "identifies"), kinds.join());
  assert.ok(one.relations.every(group => group.figures.length === 2));
  const notes = Object.values(one.figures).flatMap(byAspect => Object.values(byAspect).flatMap(list => list.map(([id]) => id)));
  assert.ok(!notes.includes("m5") && !notes.includes("m9"), "差の根拠にならない観察は残さない");
  assert.ok(JSON.stringify(one).length < JSON.stringify(narrowComparisonForIssue(wide, { candidates: ["s3", "s4"], allFigures: figures, publicClues: [] })).length + 400);
});

test("名前の合意で閉じた論点が20本あり、発話が3断片でも、前段の設問は128問以内で閉じた論点に毎回は尋ねない", () => {
  const ledger = applyNamingChoices(emptyNamingLedger(), [{ kind: "agree", figureId: "s1", proposal, evidenceQuoteId: "q_2_0_5", mode: "full" }], 3);
  const parents = [{ figureId: "s1", name: "帆", agreementTurn: 3 }];
  const ids = Array.from({ length: 20 }, (_, index) => `c${index}`);
  const memory = createTrialMemory({
    newIssues: ids.map(id => ({ id, point: `端${id}`, figures: ["s1"], evidence: [] })),
    naming: ledger,
    parentCoverage: ids.map(issueId => ({ issueId, coverage: { turn: 3, decision: "covered" as const, parents } })),
  });
  const spoken = [...turns.slice(0, 3), { turn: 4, speaker: "human", text: "右端は尖っています。下は水平です。同じ形ですか？" }] as const;
  const table = buildEvidenceTable({ publicTurns: spoken, existingIssues: memory.issues, quotes: [] });
  const request = (current: typeof memory) => prepareJevRecognition({
    task: "呼び名", figures, evidence: table, comparison, previousAttention: null, publicTurns: spoken, memory: current,
    progress: buildProgressFacts({ evidence: table, memory: current }), progressMode: "facts_and_judgment",
  }).request;
  const fields = Object.keys(request(memory).questions);
  assert.ok(fields.length <= 128, `${fields.length}`);
  assert.ok(table.currentHuman.length >= 3, "三つ以上の断片");
  assert.deepEqual(fields.filter(field => /^(link_|resolve_|progress_|outlook_|relink_saved_)/.test(field)), [], "閉じた論点には尋ねない");
  assert.ok(fields.some(field => /^parent_coverage_/.test(field)), "撤回しうる上位合意に関わる論点の判断は残る");
});
