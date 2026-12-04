import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import { captureGeneration, readTrialGeneration } from "../dialogue-model/runtime/jev-strategy-trial/generation.ts";
import type { GenerationContext } from "../dialogue-model/runtime/jev-strategy-trial/generation.ts";
import { noRequests } from "../dialogue-model/runtime/jev-strategy-trial/human-requests.ts";
import { projectExecution } from "../dialogue-model/runtime/jev-strategy-trial/intervention.ts";
import { emptyNamingLedger } from "../dialogue-model/runtime/jev-strategy-trial/naming.ts";
import type { PlanSubject, TrialPlan } from "../dialogue-model/runtime/jev-strategy-trial/plan.ts";
import type { PublicTurn } from "../dialogue-model/runtime/v26/contract.ts";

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
  action: { kind: "carry", origin: { kind: "ai" }, ifRefused: "consult", correctBefore: correction },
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
  assert.deepEqual(restricted.execution.issues[0].action, { kind: "consult", correctBefore: correction });
  assert.equal(restricted.execution.arrival, null);
  assert.deepEqual(restricted.changes.map(({ to }) => to), ["consult", "without_arrival"]);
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
  assert.strictEqual(restricted.execution.root, root);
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
  assert.deepEqual(captureGeneration(context, ordinary), captureGeneration(context, continuing));
  const proposed = "こちらでは細長いです。「横台」と呼ぶのはどうですか。";
  assert.deepEqual(readTrialGeneration(proposed, ["s1"]), { text: proposed, proposal: "missing", recordedProposal: null });
  assert.deepEqual(readTrialGeneration(`${proposed}\n##提案 フォーマット不備`, ["s1"]),
    { text: proposed, proposal: "malformed", recordedProposal: null });
  assert.deepEqual(readTrialGeneration(`${proposed}\n##提案 s1 横台`, ["s1"]),
    { text: proposed, proposal: "named", recordedProposal: { figure: "s1", name: "横台" } });
  assert.deepEqual(readTrialGeneration(`${proposed}\n##提案 s2 横台`, ["s1"]),
    { text: proposed, proposal: "named", recordedProposal: null });
});
