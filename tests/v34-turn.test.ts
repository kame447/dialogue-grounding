import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import { captureGeneration, readTrialGeneration } from "../dialogue-model/runtime/jev-strategy-trial/generation.ts";
import type { GenerationContext } from "../dialogue-model/runtime/jev-strategy-trial/generation.ts";
import { noRequests } from "../dialogue-model/runtime/jev-strategy-trial/human-requests.ts";
import { projectExecution } from "../dialogue-model/runtime/jev-strategy-trial/intervention.ts";
import { emptyNamingLedger } from "../dialogue-model/runtime/jev-strategy-trial/naming.ts";
import type { PlanSubject, TrialPlan } from "../dialogue-model/runtime/jev-strategy-trial/plan.ts";
import type { AgreementMode, PublicTurn } from "../dialogue-model/runtime/v26/contract.ts";

const subject: PlanSubject = { id: "i", point: "台の長さ", ref: { kind: "existing", id: "i" }, figures: ["s1"], evidence: ["q_1_0_7"] };
const other: PlanSubject = { id: "j", point: "肩の幅", ref: { kind: "existing", id: "j" }, figures: ["s2"], evidence: [] };
const last = "前の台は長い。";
const current = "肩の幅は？";
const utterances: readonly PublicTurn[] = [{ turn: 1, speaker: "ai", text: last }, { turn: 2, speaker: "human", text: current }];
const correction = `q_1_0_${last.length}` as const;
const question = `q_2_0_${current.length}` as const;
const evidence = buildEvidenceTable({ publicTurns: utterances, existingIssues: [subject, other] });
const context: GenerationContext = {
  task: "図形の呼び名",
  publicTurns: utterances,
  own: { ownImage: { mimeType: "image/png", base64: "YWJj" }, ownAnchors: [] },
  observationMemo: { observedAt: "2026-12-04T00:00:00.000Z", figures: [] },
  comparisonIndex: {
    recognition: { guide: "回転に注意", figures: {}, pairDifferences: [], differenceTexts: ["台の長さが違う"] },
    groups: [], relations: {}, featureSources: {},
  },
  recognition: { status: "unavailable", evidence },
  naming: emptyNamingLedger(),
};
const human = { kind: "human", requestId: `${question}:hold:i`, evidence: [question] } as const;
const plain: TrialPlan = {
  root: { kind: "stay" },
  waitingIssueCount: 0,
  revisitOpportunity: false,
  requests: noRequests,
  issues: [],
  arrival: null,
  replies: [{ kind: "answer", quoteId: question }],
  naming: [],
  parentCoverage: [],
  close: "continue",
  confirmDirection: false,
};
const rework = {
  subject,
  action: { kind: "carry", origin: { kind: "ai" }, ifRefused: "repair_now", correctBefore: correction },
} as const;

test("AIの移行だけが除かれたとき、その着地の調整は相談へ変わることもなく外れる", () => {
  const plan: TrialPlan = {
    ...plain,
    root: { kind: "advance", destination: { kind: "issue", issueId: "j" } },
    issues: [rework],
    arrival: { kind: "hold", dependency: "arrival", subject: other, action: { kind: "hold", origin: { kind: "ai" }, ifRefused: "repair_now" } },
  };
  const allowed = projectExecution(plan, "bypass-enabled");
  const restricted = projectExecution(plan, "repair-first");
  assert.equal(allowed.execution.root.kind, "advance");
  assert.equal(allowed.execution.arrival?.kind, "issue");
  assert.equal(restricted.execution.root.kind, "stay");
  assert.deepEqual(restricted.execution.issues[0].action, { kind: "repair_now", correctBefore: correction });
  assert.equal(restricted.execution.arrival, null);
  assert.deepEqual(restricted.changes.map(({ to }) => to), ["repair_now", "without_arrival"]);
  assert.strictEqual(allowed.execution.replies, restricted.execution.replies);
  const request = captureGeneration(context, restricted.execution);
  const modelData = JSON.stringify(request.messages);
  assert.equal(modelData.split("先に訂正").length, 2);
  assert.match(modelData, /肩の幅は？/);
  assert.match(modelData, /台の長さが違う/);
  assert.doesNotMatch(modelData, /bypass-enabled|repair-first|ifRefused/);
});

test("独立再訪、独立の着地先の扱い、人からの保留は移行の代替と別に投影する", () => {
  const root = { kind: "revisit", destination: { kind: "issue", issueId: "j" } } as const;
  const plan: TrialPlan = { ...plain, root,
    issues: [{ subject, action: { kind: "carry", origin: { kind: "ai" }, ifRefused: "keep_requested_hold", requestedHold: human } }],
    arrival: { kind: "hold", dependency: "independent", subject: other, action: { kind: "hold", origin: { kind: "ai" }, ifRefused: "repair_now" } },
  };
  const restricted = projectExecution(plan, "repair-first");
  assert.deepEqual(restricted.execution.root, { kind: "stay" });
  const standalone = projectExecution({ ...plan, issues: [] }, "repair-first");
  assert.strictEqual(standalone.execution.root, root);
  assert.deepEqual(restricted.execution.issues[0].action, { kind: "hold", origin: human });
  assert.deepEqual(restricted.execution.arrival, { kind: "issue", dependency: "independent", issue: { subject: other, action: { kind: "repair_now" } } });
  const independent = projectExecution({ ...plan, root: { ...root, kind: "advance" } }, "repair-first");
  assert.deepEqual(independent.execution.root, { kind: "stay" });
  assert.deepEqual(independent.execution.arrival, restricted.execution.arrival);

  const requested: TrialPlan = { ...plan, root: { kind: "human", destination: root.destination, origin: human },
    issues: [{ subject, action: { kind: "hold", origin: human } }], arrival: null };
  const a = projectExecution(requested, "bypass-enabled");
  const b = projectExecution(requested, "repair-first");
  assert.deepEqual(captureGeneration(context, a.execution), captureGeneration(context, b.execution));
});

test("通常進行の追加指示はなく、私用の命名報告を欠いても自然文を変えない", () => {
  const ordinary = projectExecution(plain, "bypass-enabled").execution;
  const continuing = projectExecution({ ...plain, issues: [{ subject, action: { kind: "in_progress" } }] }, "repair-first").execution;
  const request = captureGeneration(context, ordinary);
  assert.deepEqual(request, captureGeneration(context, continuing));
  assert.match(String(request.messages[0].content), /命名の許可や提案指示がない手番では、新しい呼び名を提案しない/);
  assert.deepEqual(request.permittedNameFigures, []);
  const proposed = "こちらでは細長いです。「横台」と呼ぶのはどうですか。";
  assert.deepEqual(readTrialGeneration(proposed, ["s1"]), { text: proposed, proposal: "missing", recordedProposal: null });
  assert.deepEqual(readTrialGeneration(`${proposed}\n##提案 フォーマット不備`, ["s1"]),
    { text: proposed, proposal: "malformed", recordedProposal: null });
  assert.deepEqual(readTrialGeneration(`${proposed}\n##提案 s1 横台`, ["s1"]),
    { text: proposed, proposal: "named", recordedProposal: { figure: "s1", name: "横台" } });
  assert.deepEqual(readTrialGeneration(`${proposed}\n##提案 s2 横台`, ["s1"]),
    { text: proposed, proposal: "named", recordedProposal: null });
});

test("直接回答する公開引用に結び付いた図形だけを QA から比較の手がかりにする", () => {
  const selectedText = "肩の幅は？";
  const text = selectedText + "台の長さは？";
  const selectedQuote = `q_2_0_${selectedText.length}` as const;
  const otherQuote = `q_2_${selectedText.length}_${text.length}` as const;
  const publicTurns: readonly PublicTurn[] = [{ turn: 2, speaker: "human", text }];
  const table = buildEvidenceTable({ publicTurns, qa: [
    { id: "selected", questionQuoteId: selectedQuote, issueId: null, figures: ["s2"], status: "open", answer: null },
    { id: "other", questionQuoteId: otherQuote, issueId: null, figures: ["s4"], status: "open", answer: null },
  ] });
  const selectedGroup = { figures: ["s2", "s3"], claims: { width: ["identifies", "observed", "二枚目の肩が広い", [], "s2"] } } as const;
  const unrelatedGroup = { figures: ["s1", "s4"], claims: { base: ["identifies", "observed", "四枚目の台が長い", [], "s4"] } } as const;
  const source: GenerationContext = {
    ...context, publicTurns, recognition: { status: "unavailable", evidence: table },
    comparisonIndex: { ...context.comparisonIndex, groups: [selectedGroup, unrelatedGroup] },
  };
  const projected = projectExecution({ ...plain, replies: [{ kind: "answer", quoteId: selectedQuote }] }, "repair-first");
  const message = captureGeneration(source, projected.execution).messages[2].content;
  assert.ok(typeof message === "string");
  const data = JSON.parse(message);
  assert.deepEqual(data.自側の比較.relations, [selectedGroup]);
  assert.equal(data.直接の返答[0].公開の問い.text, selectedText);
});

test("命名の合意の種類と公開根拠が Terra の要求で区別される", () => {
  const proposalText = "この図形を帆と呼びましょうか。";
  const replyText = "見え方は違いますが、帆と呼びましょう。";
  const proposalId = `q_1_0_${proposalText.length}` as const;
  const replyId = `q_2_0_${replyText.length}` as const;
  const publicTurns: readonly PublicTurn[] = [
    { turn: 1, speaker: "ai", text: proposalText },
    { turn: 2, speaker: "human", text: replyText },
  ];
  const table = buildEvidenceTable({ publicTurns, quotes: [proposalId, replyId] });
  const source: GenerationContext = { ...context, publicTurns, recognition: { status: "unavailable", evidence: table } };
  const expected: Record<AgreementMode, RegExp> = { full: /理解がそろった/, practical: /食い違いが残る/, elimination: /他の候補との区別/ };
  for (const mode of ["full", "practical", "elimination"] as const) {
    const plan: TrialPlan = { ...plain, replies: [], naming: [{
      kind: "agree", figureId: "s2", mode, evidenceQuoteId: replyId,
      proposal: { figureId: "s2", name: "帆", quoteId: proposalId, proposedBy: "ai", turn: 1 },
    }] };
    const allowed = captureGeneration(source, projectExecution(plan, "bypass-enabled").execution);
    const repaired = captureGeneration(source, projectExecution(plan, "repair-first").execution);
    assert.deepEqual(allowed, repaired);
    const body = allowed.messages[2].content;
    assert.ok(typeof body === "string");
    const [naming] = JSON.parse(body).名前への指示;
    assert.equal(naming.mode, mode);
    assert.match(naming.instruction, expected[mode]);
    assert.equal(naming.提案の公開引用.text, proposalText);
    assert.equal(naming.合意の公開根拠.text, replyText);
  }
});

test("命名の許可は見送れ、指示では提案行の欠落や形式違いを記録しても公開文を保つ", () => {
  const plan: TrialPlan = { ...plain, naming: [{ kind: "may_propose", figureId: "s1" }] };
  const execution = projectExecution(plan, "repair-first").execution;
  const permit = captureGeneration(context, execution);
  const command = captureGeneration(context, execution, "jev_command");
  assert.deepEqual(permit.permittedNameFigures, ["s1"]);
  assert.deepEqual(permit.requiredNameFigures, []);
  assert.deepEqual(command.requiredNameFigures, ["s1"]);
  assert.match(String(permit.messages.at(-1)?.content), /##提案 なし/);
  assert.doesNotMatch(String(command.messages.at(-1)?.content), /##提案 なし|対象の共有/);
  assert.match(String(command.messages.at(-1)?.content), /この手番で提案/);

  const text = "「横台」と呼びましょう。";
  const read = (raw: string) => readTrialGeneration(raw, command.permittedNameFigures, command.requiredNameFigures);
  assert.equal(readTrialGeneration(`${text}\n##提案 なし`, permit.permittedNameFigures).proposal, "none");
  assert.deepEqual(read(text), { text, proposal: "missing", recordedProposal: null });
  assert.deepEqual(read(`${text}\n##提案 なし`), { text, proposal: "malformed", recordedProposal: null });
  assert.deepEqual(read(`${text}\n##提案 s2 横台`), { text, proposal: "malformed", recordedProposal: null });
  assert.deepEqual(read(`${text}\n##提案 s1 横台`), { text, proposal: "named", recordedProposal: { figure: "s1", name: "横台" } });
});

test("命名済みの図形は P5 で今の名前を使えると伝え、新しい提案の対象に加えない", () => {
  const proposal = { figureId: "s1", name: "横台", quoteId: question, turn: 2, proposedBy: "human" } as const;
  const naming = { ...emptyNamingLedger(), agreements: [{ proposal, evidenceQuoteId: question, turn: 2, mode: "full" }] } as const;
  const plan: TrialPlan = { ...plain, issues: [{
    subject,
    action: { kind: "practical", origin: human },
  }] };
  const request = captureGeneration({ ...context, naming }, projectExecution(plan, "repair-first").execution);
  assert.deepEqual(request.permittedNameFigures, []);
  assert.deepEqual(request.practicalNameFigures, []);
  assert.match(String(request.messages[2].content), /相手が求めた折り合いを受け止め.*今の名前「横台」のままで作業に足りる/);
});
