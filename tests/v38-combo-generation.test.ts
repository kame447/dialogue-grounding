import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { COMBO_GENERATION_TEXT } from "../dialogue-model/runtime/diagnostics/v38-combo-generation-text.ts";
import { buildEvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import { captureGeneration } from "../dialogue-model/runtime/jev-strategy-trial/generation.ts";
import type { GenerationContext, TerraGenerationRequest } from "../dialogue-model/runtime/jev-strategy-trial/generation.ts";
import { noRequests } from "../dialogue-model/runtime/jev-strategy-trial/human-requests.ts";
import { projectExecution } from "../dialogue-model/runtime/jev-strategy-trial/intervention.ts";
import type { ExecutionPlan, InterventionChange } from "../dialogue-model/runtime/jev-strategy-trial/intervention.ts";
import { emptyNamingLedger } from "../dialogue-model/runtime/jev-strategy-trial/naming.ts";
import type { PlanSubject, TrialPlan } from "../dialogue-model/runtime/jev-strategy-trial/plan.ts";
import { buildRotationMemoryComparisonIndex } from "../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts";
import { V38_DEFAULT_VARIANT } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import type { V38Orientation } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import type { Strategy } from "../dialogue-model/runtime/v26/contract.ts";
import { anchors, observationMemo, ownImage, slots } from "./support/v26-scenarios/fixtures.ts";

const ai = { kind: "ai" } as const;
const hold = { kind: "hold", origin: ai, ifRefused: "repair_now" } as const;
const repair = { kind: "repair_now" } as const;
const stay = { kind: "stay" } as const;
const broad = "そっちどんなの？";
const question = "そっちも舟の帆は四角く見える？";
const other = "もう一つは羽根飾りっぽい。";
const pause = "台のほうは保留で。";
const first = `q_1_0_${question.length}` as const;
const second = `q_2_0_${other.length}` as const;
const third = `q_3_0_${pause.length}` as const;
const x: PlanSubject = { id: "x", ref: { kind: "existing", id: "x" }, figures: [slots[0]], point: question, evidence: [first] };
const y: PlanSubject = { id: "y", ref: { kind: "existing", id: "y" }, figures: [slots[1]], point: other, evidence: [second] };
const z: PlanSubject = { id: "z", ref: { kind: "existing", id: "z" }, figures: [slots[2]], point: pause, evidence: [third] };
const repairX = { subject: x, action: repair };
const humanHold = { subject: z, action: { kind: "hold", origin: { kind: "human", requestId: "pause", evidence: [third] } } } as const;
const base: TrialPlan = {
  root: stay, arrival: null, issues: [], requests: noRequests, replies: [{ quoteId: first, kind: "answer" }],
  confirmDirection: false, waitingIssueCount: 0, revisitOpportunity: false, naming: [], parentCoverage: [], close: "continue",
};

const plans = {
  P1: { ...base, replies: [{ quoteId: `q_1_0_${broad.length}`, kind: "answer" }] },
  P2: { ...base, issues: [repairX], naming: [{ kind: "may_propose", figureId: slots[0] }] },
  P3: { ...base, issues: [repairX, { subject: y, action: hold }, humanHold],
    requests: { ...noRequests, holds: [{ issue: z.ref, quoteId: third, kind: "hold" }] } },
  P4: { ...base, root: { kind: "advance", destination: { kind: "issue", issueId: y.id } }, destinationSubject: y,
    issues: [{ subject: x, action: { kind: "carry", origin: ai, ifRefused: "repair_now" } }],
    arrival: { kind: "hold", subject: y, dependency: "arrival", action: hold } },
} satisfies Record<string, TrialPlan>;
type Scenario = keyof typeof plans;

function material(id: Scenario, orientation: V38Orientation): GenerationContext {
  const lines = { P1: [broad], P2: [question], P3: [question, other, pause], P4: [question, other] }[id];
  const publicTurns = lines.map((text, index) => ({ text, speaker: "human" as const, turn: index + 1 }));
  const evidence = buildEvidenceTable({ publicTurns, existingIssues: [x, y, z].slice(0, id === "P1" ? 0 : lines.length) });
  return { task: "図形の名前を決めよう。", publicTurns, agreedFixes: true, v38: { variant: V38_DEFAULT_VARIANT, orientation },
    own: { ownImage, ownAnchors: anchors }, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
    recognition: { status: "unavailable", evidence }, naming: emptyNamingLedger() };
}

function wire(request: TerraGenerationRequest) {
  return Buffer.from(JSON.stringify({ purpose: "visual_observation", messages: request.messages }));
}

// Fix both outcomes independently of projectExecution, including dependent arrival removal.
function expected(id: Scenario, strategy: Strategy): { execution: ExecutionPlan; changes: InterventionChange[] } {
  const common = {
    root: stay, arrival: null, requestDirection: noRequests.direction,
    replies: plans[id].replies, naming: plans[id].naming, confirmDirection: false, close: "continue",
    waitingIssueCount: 0, revisitOpportunity: false, parentCoverage: [],
  } as const;
  const enabled = strategy === "bypass-enabled";
  const held = { subject: y, action: { kind: "hold", origin: ai } } as const;
  switch (id) {
    case "P1": return { execution: { ...common, issues: [] }, changes: [] };
    case "P2": return { execution: { ...common, issues: [repairX] }, changes: [] };
    case "P3": return {
      execution: { ...common, issues: [repairX, enabled ? held : { subject: y, action: repair }, humanHold] },
      changes: enabled ? [] : [{ issueId: y.id, from: "hold", to: "repair_now", dependency: "issue" }],
    };
    case "P4": {
      if (enabled) return { execution: { ...common, root: plans.P4.root, destinationSubject: y,
        issues: [{ subject: x, action: { kind: "carry", origin: ai } }],
        arrival: { kind: "issue", dependency: "arrival", issue: held } }, changes: [] };
      return { execution: { ...common, issues: [repairX] }, changes: [
        { issueId: x.id, from: "carry", to: "repair_now", dependency: "issue" },
        { issueId: y.id, from: "hold", to: "without_arrival", dependency: "arrival" },
      ] };
    }
  }
}

const original = "初めて話す図形は全体の姿や見立てから自然に伝え、部分の形は数・つながり・相対的な長さ・角や形の種類を優先してください。";
const measured = "図形を紹介するときは、まず全体の姿や見立てを伝えてください。伝わらないときや見立てにくいとき、細部を聞かれたときや取り違えそうなときは、必要な部分の形で説明してください。部分の形は数・つながり・相対的な長さ・角や形の種類を優先してください。";
const repairText = "同じ点の修復には必要な回答・説明・訂正・確認を使い分けてください。伝わらなかった聞き方は変え、説明を終えるたびに確認を足さないでください。保留する点には新しい特徴や質問を足さないでください。";

const versions = ["intro_532a5550", "intro_f71e611b", "intro_r1"] as const;
type Version = typeof versions[number];
const proposed = COMBO_GENERATION_TEXT.intro_r1;

test("G versions are immutable and the proposed pair matches design §1.4", () => {
  assert.deepEqual(COMBO_GENERATION_TEXT, {
    intro_532a5550: { version: "intro_532a5550", intro: original, repair: repairText },
    intro_f71e611b: { version: "intro_f71e611b", intro: measured, repair: repairText },
    intro_r1: { version: "intro_r1", intro: proposed.intro, repair: proposed.repair },
  });
  assert.ok(Object.isFrozen(COMBO_GENERATION_TEXT));
  for (const version of versions) assert.ok(Object.isFrozen(COMBO_GENERATION_TEXT[version]));
  const serialized = JSON.stringify(proposed);
  assert.equal(serialized.length, 476);
  assert.equal(Buffer.byteLength(serialized), 1338);
  assert.equal(createHash("sha256").update(serialized).digest("hex"),
    "fb0d231077da16641e0edb1506fbf147a1677a21b36232433dca5f0441fe7019");
});

function verifyGeneration(context: GenerationContext, version: Version, execution: ExecutionPlan, target: ExecutionPlan = execution) {
  assert.ok(context.v38);
  const combo = {
    generation: COMBO_GENERATION_TEXT[version],
    get next(): never { throw new Error("generation must not read the Jev text"); },
  };
  const actual = captureGeneration({ ...context, v38: { ...context.v38, combo } }, execution);
  const legacy = captureGeneration(context, target);
  const system = String(legacy.messages[0].content);
  assert.equal(system.split(original).length, 2);
  assert.equal(system.split(repairText).length, 2);
  assert.equal(system.includes("図形ごとに相手との向きの違い"), context.v38.orientation === "differs");
  const expectedSystem = version === "intro_532a5550" ? system : version === "intro_f71e611b"
    ? system.replace(original, measured)
    : system.replace(original, proposed.intro).replace(repairText, proposed.repair);
  const messages = [{ ...legacy.messages[0], content: expectedSystem }, ...legacy.messages.slice(1)];
  assert.deepEqual(wire(actual), wire({ ...legacy, messages }));
  assert.deepEqual(actual.permittedNameFigures, legacy.permittedNameFigures);
  assert.deepEqual(actual.requiredNameFigures, legacy.requiredNameFigures);
  assert.deepEqual(actual.practicalNameFigures, legacy.practicalNameFigures);
  return actual;
}

for (const id of ["P1", "P2", "P3", "P4"] as const) {
  for (const version of versions) {
    test(`${id} / ${version} projects only the planned strategy differences`, () => {
      const orientation = id === "P1" || id === "P3" ? "same" : "differs";
      const context = material(id, orientation);
      const plan = plans[id];
      const before = JSON.stringify(plan);
      function run(strategy: Strategy) {
        const target = expected(id, strategy);
        const projection = projectExecution(plan, strategy);
        assert.equal(JSON.stringify(plan), before);
        assert.deepEqual(projection, { strategy, ...target });
        const actual = verifyGeneration(context, version, projection.execution, target.execution);
        assert.deepEqual(actual.permittedNameFigures, id === "P2" ? [slots[0]] : []);
        assert.deepEqual(actual.requiredNameFigures, []);
        assert.deepEqual(actual.practicalNameFigures, []);
        const data = JSON.parse(String(actual.messages[2].content));
        assert.equal(data.直接の返答.length, 1);
        assert.equal(data.直接の返答[0].公開の問い.text, id === "P1" ? broad : question);
        assert.match(data.直接の返答[0].指示, /先に.*直接答える/);
        if (id === "P1") assert.deepEqual(data.論点への指示, []);
        if (id === "P2") {
          assert.equal(data.論点への指示.length, 1);
          assert.equal(data.論点への指示[0].要点, question);
          assert.match(data.論点への指示[0].指示, /すでに分かっている違い/);
        }
        return actual;
      }
      const enabled = run("bypass-enabled");
      const replaced = run("repair-first");
      if (id === "P1" || id === "P2") {
        assert.deepEqual(wire(enabled), wire(replaced));
        return;
      }
      assert.notDeepEqual(wire(enabled), wire(replaced));
      assert.deepEqual(enabled.messages.slice(0, 2), replaced.messages.slice(0, 2));
      const a = JSON.parse(String(enabled.messages[2].content));
      const b = JSON.parse(String(replaced.messages[2].content));
      const index = id === "P3" ? 1 : 0;
      assert.match(b.論点への指示[index].指示, /すでに分かっている違い/);
      if (id === "P3") {
        assert.match(a.論点への指示[0].指示, /すでに分かっている違い/);
        assert.match(a.論点への指示[1].指示, /理解や対応がまだ定まっていない/);
        assert.match(a.論点への指示[2].指示, /相手の求めに応じて/);
      } else {
        assert.match(a.論点への指示[0].指示, /未決のまま.*独立の作業/);
        assert.deepEqual(a.次の作業.行き先, { kind: "issue", figures: y.figures, point: y.point });
        assert.match(a.次の作業.指示, /実際に取りかかって/);
        assert.equal(a.着地後に扱う論点への指示.length, 1);
        assert.deepEqual(a.着地後に扱う論点への指示[0].対象, y.figures);
        assert.equal(a.着地後に扱う論点への指示[0].要点, other);
        assert.equal(a.着地後に扱う論点への指示[0].公開根拠[0].id, second);
        assert.match(a.着地後に扱う論点への指示[0].指示, /理解や対応がまだ定まっていない/);
        delete a.次の作業;
        delete a.着地後に扱う論点への指示;
      }
      // Compare all surviving fields, including the subject and quotes on the changed row.
      a.論点への指示[index].指示 = b.論点への指示[index].指示;
      assert.deepEqual(a, b);
    });
  }
}

// Jev has already chosen whether the human request has a destination.
for (const scenario of [
  { name: "delegated figure", text: "次の候補を一つ選んで。", kind: "delegate_to_ai", figure: slots[1],
    instruction: "次の別図形を選ぶよう任されています。指定された図形の見立てをこちらから具体的に話し始めてください。" },
  { name: "delegated without candidates", text: "次の候補を一つ選んで。", kind: "delegate_to_ai", figure: null,
    instruction: "未着手の候補が残っていません。既に決めた名前を保ち、次に何を見直すか相談してください。" },
  { name: "unidentified partner selection", text: "次は私が選んだこれ、どれか分かる？", kind: "unspecified", figure: null,
    instruction: "移るという相手の求めを受け止め、行き先を決めつけずに確認してください。" },
] as const) {
  test(`G preserves the next task for ${scenario.name}`, () => {
    const source = material("P2", "differs");
    const publicTurns = [...source.publicTurns, { turn: 2, speaker: "human" as const, text: scenario.text }];
    const evidence = buildEvidenceTable({ publicTurns, existingIssues: [x] });
    const context = { ...source, publicTurns, recognition: { status: "unavailable" as const, evidence } };
    const quoteId = `q_2_0_${scenario.text.length}` as const;
    const plan: TrialPlan = {
      ...plans.P2,
      root: { kind: "human", destination: scenario.figure ? { kind: "figure", figureId: scenario.figure } : null,
        origin: { kind: "human", requestId: `${quoteId}:advance`, evidence: [quoteId] } },
      requests: { ...noRequests, direction: { kind: "advance", initiator: "human", quoteId, requestedWork: { kind: scenario.kind } } },
      naming: [],
    };
    const { execution } = projectExecution(plan, "bypass-enabled");
    for (const version of versions) {
      const request = verifyGeneration(context, version, execution);
      const data = JSON.parse(String(request.messages[2].content));
      assert.deepEqual(data.次の作業, { 指示: scenario.instruction,
        ...(scenario.figure && { 行き先: { kind: "figure", figure: scenario.figure } }) });
      assert.equal(data.直接の返答[0].公開の問い.text, question);
      assert.equal(data.論点への指示[0].要点, question);
      assert.match(data.論点への指示[0].指示, /すでに分かっている違い/);
    }
  });
}
