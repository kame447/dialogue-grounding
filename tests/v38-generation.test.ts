import assert from "node:assert/strict";
import test from "node:test";
import { COMBO_GENERATION_TEXT } from "../dialogue-model/runtime/diagnostics/v38-combo-generation-text.ts";
import { buildEvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import { captureGeneration } from "../dialogue-model/runtime/jev-strategy-trial/generation.ts";
import type { GenerationContext } from "../dialogue-model/runtime/jev-strategy-trial/generation.ts";
import { noRequests } from "../dialogue-model/runtime/jev-strategy-trial/human-requests.ts";
import { projectExecution } from "../dialogue-model/runtime/jev-strategy-trial/intervention.ts";
import { emptyNamingLedger, applyNamingChoices } from "../dialogue-model/runtime/jev-strategy-trial/naming.ts";
import type { NamingChoice } from "../dialogue-model/runtime/jev-strategy-trial/naming.ts";
import type { PlanSubject, TrialPlan } from "../dialogue-model/runtime/jev-strategy-trial/plan.ts";
import { buildRotationMemoryComparisonIndex } from "../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts";
import { V38_DEFAULT_VARIANT } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import type { V38Context, V38Variant } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import type { Strategy } from "../dialogue-model/runtime/v26/contract.ts";
import { anchors, observationMemo, ownImage, slots } from "./support/v26-scenarios/fixtures.ts";

const question = "先の数とどこでつながるかを教えて。";
const partner = "翼に見えるよ。";
const publicTurns = [{ turn: 1, speaker: "human", text: question }, { turn: 2, speaker: "human", text: partner }] as const;
const first = `q_1_0_${question.length}` as const;
const second = `q_2_0_${partner.length}` as const;
const x: PlanSubject = { id: "x", ref: { kind: "existing", id: "x" }, figures: [slots[0]], point: question, evidence: [first] };
const y: PlanSubject = { id: "y", ref: { kind: "existing", id: "y" }, figures: [slots[1]], point: partner, evidence: [second] };
const context: GenerationContext = {
  agreedFixes: true, task: "図形の名前を決めよう。", publicTurns, own: { ownImage, ownAnchors: anchors },
  observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo), naming: emptyNamingLedger(),
  recognition: { status: "unavailable", evidence: buildEvidenceTable({ publicTurns, existingIssues: [x, y] }) },
};
const ai = { kind: "ai" } as const;
const hold = { kind: "hold", origin: ai, ifRefused: "repair_now" } as const;
const repair = { subject: x, action: { kind: "repair_now" } } as const;
const base: TrialPlan = {
  root: { kind: "stay" }, requests: noRequests, arrival: null, replies: [{ quoteId: first, kind: "answer" }],
  confirmDirection: false, waitingIssueCount: 0, revisitOpportunity: false, naming: [], parentCoverage: [], close: "continue",
  issues: [repair, { subject: y, action: hold }],
  severity: { x: { reason: "premise_of_other_answers", quoteId: first }, y: { reason: "both", quoteId: second } },
};
function render(plan = base, strategy: Strategy = "bypass-enabled", variant: Partial<V38Variant> = {},
  orientation: V38Context["orientation"] = "same", combo?: V38Context["combo"]) {
  const { execution } = projectExecution(plan, strategy);
  const request = captureGeneration({ ...context, v38: { orientation, ...(combo && { combo }), variant: { ...V38_DEFAULT_VARIANT, severity: "reasons", ...variant } } }, execution);
  const payload = JSON.parse(String(request.messages.filter(row => row.role === "user").at(-1)!.content));
  return { request, common: String(request.messages[0].content), payload, rows: payload.論点への指示 };
}

test("T7/T9: answer the full question, distribute emphasis, and start the next task only at a free boundary", () => {
  const { common, payload } = render();
  assert.match(common, /具体的に聞かれたこと.*必要な内容を先に答え.*特徴一つ程度.*上限ではありません/);
  assert.match(common, /誤った名前.*ほかの返答の前提.*ほかの点にも指示に沿った短い反応/);
  assert.doesNotMatch(common, /直前の図形を相手が話題に出した|この返信で名前が決まり/);
  assert.equal(payload.命名合意後, undefined);
  assert.doesNotMatch(common, /回転|向きの違い|割程度|[%％]/);
  assert.match(render(base, "bypass-enabled", {}, "differs").common, /回転で変わらない.*自分の画面に限.*別の図形に当てはめない/);
  assert.equal(payload.直接の返答[0].公開の問い.text, question);
  assert.match(payload.直接の返答[0].指示, /先に.*直接答える/);
});

test("命名合意後の主導権交代指示は実際の合意・採用の機会にだけ付く", () => {
  const name = "帆かけ舟";
  const turns = [
    { turn: 1, speaker: "human", text: "帆かけ舟みたいな図形はある？" },
    { turn: 2, speaker: "ai", text: "あるよ。帆かけ舟にする？" },
    { turn: 3, speaker: "human", text: "うん、帆かけ舟でいいよ。" },
  ] as const;
  const quoteId = `q_3_0_${turns[2].text.length}` as const;
  const agree: NamingChoice = { kind: "agree", figureId: slots[0],
    proposal: { figureId: slots[0], name, quoteId: `q_2_0_${turns[1].text.length}`, turn: 2, proposedBy: "ai" },
    evidenceQuoteId: quoteId, mode: "full" };
  const adopt: NamingChoice = { kind: "adopt_human_proposal", quoteId, mode: "full",
    source: { quoteId, proposedBy: "human", figureId: slots[0], span: { start: 3, end: 7, name } } };
  const plain: TrialPlan = { ...base, issues: [], replies: [], naming: [] };
  const prior = applyNamingChoices(emptyNamingLedger(), slots.slice(1).map((figureId, i): NamingChoice => ({
    kind: "agree", figureId, proposal: { ...agree.proposal, figureId, name: "既決" + i },
    evidenceQuoteId: quoteId, mode: "full",
  })), 2);
  const source: GenerationContext = {
    ...context, publicTurns: turns, recognition: { status: "unavailable", evidence: buildEvidenceTable({ publicTurns: turns }) },
    v38: { variant: V38_DEFAULT_VARIANT, orientation: "same", combo: {
      generation: COMBO_GENERATION_TEXT.intro_r1,
      get next(): never { throw new Error("generation must not read the Jev text"); },
    } },
  };
  for (const strategy of ["bypass-enabled", "repair-first"] as const) {
    function read(plan: TrialPlan, naming = source.naming) {
      const request = captureGeneration({ ...source, naming }, projectExecution(plan, strategy).execution);
      const payload = JSON.parse(String(request.messages.filter(row => row.role === "user").at(-1)!.content));
      assert.doesNotMatch(String(request.messages[0].content), /直前の図形を相手が話題に出した/);
      return payload.命名合意後;
    }
    assert.equal(read(plain), undefined);
    assert.equal(read({ ...plain, naming: [{ kind: "may_propose", figureId: slots[0] }] }), undefined);
    const choices: NamingChoice[] = [agree, adopt];
    for (const choice of choices) {
      const plan: TrialPlan = { ...plain, naming: [choice] };
      assert.match(read(plan), /合意を伝えた同じ発話.*直前の図形を相手が話題に出した場合.*自分から次の未命名図形の見立て/);
      assert.match(read(plan), /相手が次の話題を示している場合はそれを優先/);
      assert.equal(read(plan, prior), undefined);
      assert.equal(read({ ...plan, close: "acknowledge_human" }), undefined);
      assert.equal(read({ ...plan, confirmDirection: true }), undefined);
    }
  }
});

test("measured H introduces the whole figure before detail under both strategies", () => {
  function renderH(strategy: Strategy) {
    return render(base, strategy, {}, "same", {
      generation: COMBO_GENERATION_TEXT.intro_f71e611b,
      get next(): never { throw new Error("generation must not read the Jev text"); },
    });
  }
  const { common } = renderH("bypass-enabled");
  assert.match(common, /まず全体の姿や見立て.*伝わらないとき.*見立てにくいとき.*細部を聞かれたとき.*取り違えそうなとき.*必要な部分の形/);
  assert.equal(renderH("repair-first").common, common);
});

const textHold = `相手の発言を受け止めつつ、理解や対応がまだ定まっていないことが自然に伝わる反応を返してください。テキストでの対話を前提とし、相手が自発的に情報を補足できる余地を残してください。

自分の認識状態やそれまでの会話に応じて表現を選んでください。部分的な理解や図形を探そうとする姿勢を自然に伝えても構いません。ただし、理解や一致が成立したように伝えたり、相手に確認や追加説明を求めたりしないでください。

以下は応答の方向性を示す例です。特定の言い回しや形式に固定せず、実際の会話に合わせて表現してください。

・人「白鳥が首を伸ばしてるみたいに見える。」→「白鳥かぁ どうだろうな」
・人「猫が座ってこっち見てるみたいだな。」→「あーなんとなく方向性は分かるんだけど」
・人「この出っ張りがくちばしに見えるんだよね。」→「くちばしか なるほど？」
・人「なんとなく鳥っぽい気もするけど。」→「鳥かぁ うーん」
・人「横向きのウサギみたいな形があるよ。」→「それっぽいの探してみるわ」`;

function assertNoTextHold(input: unknown) {
  const text = JSON.stringify(input);
  assert.doesNotMatch(text, /白鳥|ウサギ|探してみるわ|テキストでの対話|相手の発言を受け止めつつ|以下は応答の方向性/);
  for (const [, response] of textHold.matchAll(/→「([^」]+)」/gu)) assert.ok(!text.includes(response));
}

for (const subject of [y, { ...y, figures: [] }, { ...y, figures: [], targetUncertain: true as const }]) {
  test(`T7/T12: only the AI hold instruction changes, candidates=${subject.figures.length}, unknown=${!!subject.targetUncertain}`, () => {
    const plan = { ...base, issues: [repair, { subject, action: hold }] };
    const current = render(plan);
    const control = render(plan, "bypass-enabled", { expression: "v37" });
    const oldRequest = captureGeneration(context, projectExecution(plan, "bypass-enabled").execution);
    const old = JSON.parse(String(oldRequest.messages.at(-1)!.content));
    assert.equal(control.rows[1].指示, old.論点への指示[1].指示);
    const instruction = current.rows[1].指示;
    assert.equal(instruction, textHold);
    assert.doesNotMatch(instruction, /言いさし|…|考え中/);
    assertNoTextHold(control.request.messages);
    assertNoTextHold(oldRequest.messages);
    assertNoTextHold(captureGeneration({ ...context, agreedFixes: false }, projectExecution(plan, "bypass-enabled").execution).messages);
    assertNoTextHold(current.common);
    assertNoTextHold(render(plan, "bypass-enabled", {}, "differs").common);
    control.rows[1].指示 = instruction;
    assert.equal(JSON.stringify(control.payload), JSON.stringify(current.payload));
    assert.deepEqual(control.request.messages.slice(0, -1), current.request.messages.slice(0, -1));
  });
}

test("T7/T12: reason follows the repair and does not change the instruction on the other point", () => {
  const enabled = render();
  const replaced = render(base, "repair-first");
  assertNoTextHold(replaced.request.messages);
  assert.deepEqual(enabled.rows[0], replaced.rows[0]);
  assert.match(enabled.rows[0].説明配分の理由, /ほかの回答の前提/);
  assert.equal("説明配分の理由" in enabled.rows[1], false);
  assert.match(replaced.rows[1].説明配分の理由, /誤命名.*前提/);
  assert.equal(replaced.rows[0].指示, replaced.rows[1].指示);
  assert.match(replaced.rows[0].指示, /説明のたびに確認を足さず.*通じなかった聞き方.*繰り返さない/);
  const direct = { ...base, issues: [repair, { subject: y, action: repair.action }] };
  assert.match(render(direct).common, /どの手番でも指示のある点はその通り扱い、指示のない先送りや別の作業への移行の提案・促しを足さない/);
  assert.match(replaced.rows[0].指示, /分かっている違いと自分の側で言える範囲を示し/);
  assert.equal(JSON.stringify(replaced.request), JSON.stringify(render(direct).request));
  const reverse = render({ ...direct, issues: [...direct.issues].reverse() });
  assert.deepEqual(reverse.rows.reverse(), replaced.rows);
  const control = render(direct, "repair-first", { severity: "emphasis_only" });
  assert.equal(control.common, replaced.common);
  assert.doesNotMatch(JSON.stringify(control.request), /説明配分の理由|premise_of_other_answers/);
  assert.doesNotMatch(JSON.stringify(replaced.request), /repair-first|bypass-enabled|ifRefused|severity|premise_of_other_answers/);
});

test("T7/T12: human holds and practical agreement receive no AI hold wording or repair reason", () => {
  for (const action of [{ kind: "hold", origin: { kind: "human", requestId: "requested", evidence: [second] } },
    { kind: "practical", origin: ai }] as const) {
    const plan = { ...base, issues: [repair, { subject: y, action }] };
    const current = render(plan);
    assert.equal(JSON.stringify(current.request), JSON.stringify(render(plan, "repair-first", { expression: "v37" }).request));
    assert.doesNotMatch(current.rows[1].指示, /留保つき|言いさし/);
    assertNoTextHold(current.request.messages);
    assert.equal("説明配分の理由" in current.rows[1], false);
  }
});

test("T7/T12: carry starts independent work, and only surviving arrival repairs receive reasons", () => {
  const plan: TrialPlan = { ...base, root: { kind: "advance", destination: { kind: "issue", issueId: y.id } }, destinationSubject: y,
    issues: [{ subject: x, action: { kind: "carry", origin: ai, ifRefused: "repair_now" } }],
    arrival: { kind: "hold", subject: y, dependency: "arrival", action: hold } };
  const advance = render(plan);
  assertNoTextHold(advance.rows[0]);
  assertNoTextHold(render({ ...plan, arrival: null, root: { kind: "advance", destination: { kind: "figure", figureId: slots[2] } } }).request.messages);
  assert.match(advance.rows[0].指示, /未決.*独立の作業に実際に着手/);
  assert.match(advance.payload.次の作業.指示, /提案.*だけで終えず実際に取りかかって/);
  assert.doesNotMatch(JSON.stringify(advance.payload), /説明配分の理由/);
  const removed = render(plan, "repair-first");
  assert.equal(removed.payload.次の作業, undefined);
  assert.equal(removed.payload.着地後に扱う論点への指示, undefined);
  assert.deepEqual(removed.rows[0], render().rows[0]);
  const independent = render({ ...plan, arrival: { kind: "hold", subject: y, dependency: "independent", action: hold } }, "repair-first");
  assert.deepEqual(independent.payload.独立に扱う論点への指示[0], render(base, "repair-first").rows[1]);
  const revisit = render({ ...base, issues: [{ subject: x, action: { kind: "repair_before_revisit" } }] });
  assert.deepEqual(revisit.rows[0], render().rows[0]);
  assertNoTextHold(revisit.request.messages);
  for (const action of [{ kind: "consult" }, { kind: "confirm_request", quoteId: first }] as const) {
    assertNoTextHold(render({ ...base, issues: [{ subject: x, action }] }).request.messages);
  }
});
