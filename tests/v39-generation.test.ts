import assert from "node:assert/strict";
import test from "node:test";
import { captureGeneration, readTrialGeneration, type GenerationContext } from "../dialogue-model/runtime/jev-strategy-trial/generation.ts";
import { buildEvidenceTable } from "../dialogue-model/runtime/jev-strategy-trial/evidence.ts";
import { noRequests } from "../dialogue-model/runtime/jev-strategy-trial/human-requests.ts";
import { projectExecution } from "../dialogue-model/runtime/jev-strategy-trial/intervention.ts";
import { applyNamingChoices, emptyNamingLedger, currentNamingAgreement, publishedNamingChoices, type NamingChoice, type NamingLedger } from "../dialogue-model/runtime/jev-strategy-trial/naming.ts";
import { buildRotationMemoryComparisonIndex } from "../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts";
import { projectComparisonForGeneration } from "../dialogue-model/runtime/jev-strategy-trial/comparison.ts";
import { V38_DEFAULT_VARIANT } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import type { PlanSubject, TrialPlan } from "../dialogue-model/runtime/jev-strategy-trial/plan.ts";
import type { Strategy } from "../dialogue-model/runtime/v26/contract.ts";
import { resolveWorkerV39 } from "../workers/tangram-experiment/src/participant-runtime.ts";
import { anchors, observationMemo, ownImage, slots } from "./support/v26-scenarios/fixtures.ts";

const [a, b, c] = slots;
const name = "帆かけ舟";
const turns = [
  { turn: 1, speaker: "human", text: "帆かけ舟みたいな図形はある？" },
  { turn: 2, speaker: "ai", text: "あるよ。帆かけ舟にする？" },
  { turn: 3, speaker: "human", text: "うん、帆かけ舟でいいよ。" },
] as const;
const q = `q_3_0_${turns[2].text.length}` as const;
const agree = { kind: "agree", figureId: a, proposal: {
  figureId: a, name, quoteId: `q_2_0_${turns[1].text.length}`, turn: 2, proposedBy: "ai",
}, evidenceQuoteId: q, mode: "full" } as const satisfies NamingChoice;
const adopt = { kind: "adopt_human_proposal", quoteId: q, mode: "full",
  source: { quoteId: q, proposedBy: "human", figureId: a, span: { start: 3, end: 7, name } },
} as const satisfies NamingChoice;
const subject: PlanSubject = { id: "x", ref: { kind: "existing", id: "x" }, figures: [a], point: turns[2].text, evidence: [q] };
const plain: TrialPlan = {
  root: { kind: "stay" }, requests: noRequests, arrival: null, replies: [], confirmDirection: false,
  waitingIssueCount: 0, revisitOpportunity: false, naming: [], parentCoverage: [], close: "continue", issues: [],
};
const { binding } = resolveWorkerV39({
  modelPin: { schemaVersion: "participant_model_pin_v3", terraModelId: "gpt-6.1-terra", jevModelId: "typesafe/jev-1.14-20261014" },
  rotationMode: "relative_0",
});
const context: GenerationContext = {
  task: "図形の名前を決めよう。", publicTurns: turns, agreedFixes: true,
  own: { ownImage, ownAnchors: anchors }, observationMemo,
  comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
  naming: emptyNamingLedger(), recognition: { status: "unavailable", evidence: buildEvidenceTable({ publicTurns: turns, existingIssues: [subject] }) },
  v38: { variant: V38_DEFAULT_VARIANT, orientation: "same", combo: binding.text, participantV39: true },
};
const strategies = ["bypass-enabled", "repair-first"] as const;
function render(plan: TrialPlan = plain, strategy: Strategy = "bypass-enabled", naming: NamingLedger = context.naming, legacy = false) {
  const execution = projectExecution(plan, strategy).execution;
  const v38 = context.v38!;
  const request = captureGeneration({ ...context, naming, v38: legacy ? { ...v38, participantV39: undefined } : v38 }, execution);
  const payload = JSON.parse(String(request.messages.filter(row => row.role === "user").at(-1)!.content));
  return { request, payload, system: String(request.messages[0].content), naming: String(request.messages.at(-1)!.content) };
}
const settled = applyNamingChoices(emptyNamingLedger(), [agree], 4);
const otherAgreements = applyNamingChoices(emptyNamingLedger(), [b,c].map((figureId, i): NamingChoice => ({
  ...agree, figureId, proposal: { ...agree.proposal, figureId, name: "既決" + i },
})), 2);

test("v39: a joint task participant understands shared figures and perceptual parts", () => {
  for (const strategy of strategies) {
    const current = render(plain, strategy);
    const legacy = render(plain, strategy, context.naming, true);
    assert.match(current.system, /共同命名課題に取り組む対等な参加者/);
    assert.match(current.system, /同じ図形の集合.*相手の画面や図形の対応関係は分かりません/);
    assert.match(current.system, /個々の図形が回転している可能性/);
    assert.match(current.system, /二人の目標は、すべての図形に共通の呼び名/);
    assert.match(current.system, /仲介役ではなく.*当事者.*今までの会話/);
    assert.match(current.system, /説明する側と理解する側の双方の負担/);
    assert.match(current.system, /明確な境界線がなくても図形の一部を切り取ったり.*複数の部分を一つのまとまり/);
    assert.match(current.system, /境界線の有無は、それ自体が話題でない限り説明する必要はありません/);
    assert.match(current.system, /観察資料に記載されていない特徴が存在しないとは限りません/);
    assert.doesNotMatch(legacy.system, /共同命名課題|境界線の有無は、それ自体が話題でない限り/);
    assert.equal(current.payload.課題, undefined);
    assert.equal(legacy.payload.課題, context.task);
    assert.deepEqual(current.payload.自側の比較, projectComparisonForGeneration(context.comparisonIndex, { comparisonFigures: slots }));
    for (const key of ["公開履歴", "自側の観察", "合意済みの名前", "論点への指示"]) {
      assert.deepEqual(current.payload[key], legacy.payload[key]);
    }
  }
  const request = captureGeneration({
    ...context, v38: { ...context.v38!, orientation: "differs" },
  }, projectExecution(plain, "bypass-enabled").execution);
  assert.equal(String(request.messages[0].content), render().system);
  assert.doesNotMatch(render().system, /回転で変わらない特徴を優先|向きに依存する説明|指定された図形の全体/);
});

test("v39: every turn explicitly states naming permissions, without changing the authorized figures", () => {
  for (const strategy of strategies) {
    const none = render(plain, strategy);
    assert.match(none.naming, /新規提案：対象共有の成立が確認されていないため不可.*相手案の採用：不可.*新たな合意の確定：不可.*名称の撤回：不可/);
    assert.match(none.naming, /対象や根拠が示されていない命名操作は発話でも行わない/);
    assert.doesNotMatch(none.system, /##提案|##採用|私用行/);
    assert.match(none.naming, /私用行は不要/);
    const proposal = render({ ...plain, naming: [{ kind: "may_propose", figureId: a }] }, strategy);
    assert.match(proposal.naming, /新規提案：対象共有が成立した図形で可.*相手案の採用：不可.*新たな合意の確定：不可/);
    assert.match(proposal.naming, /見送って構いません/);
    const adoption = render({ ...plain, naming: [adopt] }, strategy);
    assert.match(adoption.naming, /相手案の採用：可.*新たな合意の確定：可.*名称の撤回：不可/);
    const parsed = readTrialGeneration(`うん、帆かけ舟で決まり。\n##採用 ${q} ${a} ${name}`, adoption.request.permittedNameFigures, adoption.request.requiredNameFigures, true, true);
    assert.deepEqual(parsed.recordedAdoption, { figure: a, name, quoteId: q });
    const withdrawal = { kind: "retract", figureId: a, agreement: currentNamingAgreement(settled,a)!, evidenceQuoteId: q } as const;
    assert.match(render({ ...plain, naming: [withdrawal] }, strategy, settled).naming, /名称の撤回：可/);
    for (const plan of [plain, { ...plain, naming: [agree] }, { ...plain, naming: [adopt] }, { ...plain, naming: [withdrawal] }]) {
      const current = render(plan, strategy, settled).request;
      const previous = render(plan, strategy, settled, true).request;
      for (const key of ["permittedNameFigures", "requiredNameFigures", "practicalNameFigures"] as const) assert.deepEqual(current[key], previous[key]);
    }
  }
});
test("v39: practical grounding does not force naming, and a grounded proposal can be deferred", () => {
  for (const strategy of strategies) {
    const plan = { ...plain, issues: [{ subject, action: { kind: "practical", origin: { kind: "ai" } } }] } as const;
    const proposed = render(plan, strategy);
    assert.match(proposed.payload.論点への指示[0].指示, /同じ図形を指していると互いに分かる理解を共有.*この手番で名前を決める必要はありません/);
    assert.deepEqual(proposed.request.permittedNameFigures, []);
    assert.deepEqual(proposed.request.requiredNameFigures, []);
    assert.deepEqual(proposed.request.practicalNameFigures, []);
    const grounded = render({ ...plan, naming: [{ kind: "may_propose", figureId: a }] }, strategy);
    assert.deepEqual(grounded.request.permittedNameFigures, [a]);
    assert.deepEqual(grounded.request.requiredNameFigures, []);
    const declined = readTrialGeneration('同じ図形を見ていそうだね。\n##提案 なし',
      grounded.request.permittedNameFigures, grounded.request.requiredNameFigures, true, true, true);
    assert.equal(declined.proposal, 'none');
    assert.equal(declined.recordedProposal, null);
    assert.deepEqual(render(plan, strategy, context.naming, true).request.requiredNameFigures, [a]);
    assert.doesNotMatch(proposed.payload.論点への指示[0].指示, /作業に足りる|実用的な呼び名/);
    const existing = render(plan, strategy, settled);
    assert.equal(existing.payload.論点への指示[0].指示, proposed.payload.論点への指示[0].指示);
    assert.match(existing.payload.論点への指示[0].指示, /合意の取り直し/);
    const accepted = render({ ...plan, naming: [{ ...adopt, mode: "practical" }] }, strategy);
    assert.match(accepted.payload.相手の案の採用.採用できる案[0].指示, /細部の見え方の違いを残しても.*採用を見送っても構いません/);
    const direct = render({ ...plan, naming: [{ ...agree, mode: "practical" }] }, strategy);
    assert.equal(direct.payload.名前への指示[0].mode, "practical");
    assert.match(direct.payload.名前への指示[0].instruction, /名前や決定を言い直さず/);
    assert.match(direct.payload.名前への指示[0].申告, /##合意/);
  }
});

test("v39: private agreement reports support several figures without a public name repetition", () => {
  const second = { ...agree, figureId: b, proposal: { ...agree.proposal, figureId: b, name: '鳥' } } as const;
  const raw = `次はどれにしようか？\n##合意 ${q} ${a} ${name}\n##合意 ${q} ${b} 鳥\n##合意 ${q} ${a} ${name}`;
  const parsed = readTrialGeneration(raw, [], [], true, true, true);
  assert.equal(parsed.text, '次はどれにしようか？');
  const choices = publishedNamingChoices([agree, second], parsed.recordedNaming);
  assert.deepEqual(choices, [agree, second]);
  assert.equal(applyNamingChoices(emptyNamingLedger(), choices, 4).agreements.length, 2);
  assert.deepEqual(publishedNamingChoices([agree], []), []);
  assert.equal(readTrialGeneration(raw, [], [], true, true).text, raw);
  assert.equal(readTrialGeneration('次は？\n##合意 malformed', [], [], true, true, true).text, '次は？');
});
test("v39: information selection is context-sensitive, without replacing the selected repair or hold", () => {
  const plan = { ...plain, replies: [{ quoteId:q, kind:"answer" }], issues: [
    { subject, action: { kind:"hold", origin:{kind:"ai"}, ifRefused:"repair_now" } },
  ] } as const;
  const bypass = render(plan);
  const repair = render(plan,"repair-first");
  assert.match(bypass.system, /聞いたことを中心/);
  assert.match(bypass.system, /理解や進展に役立つ場合には補足/);
  assert.match(bypass.system, /詳しく説明すれば伝わりやすくなるとは限りません/);
  assert.match(bypass.system, /特定の部分について聞かれた場合は、その部分を中心/);
  assert.doesNotMatch(bypass.system, /未解決というだけで過去の話を持ち出したり|修復する点では|保留する点には/);
  assert.match(bypass.system, /相手の明示的な求めに応じる場合を除き.*指定されていない保留や進行優先/);
  assert.doesNotMatch(bypass.system, /ほかの点にも指示に沿った短い反応|特徴一つ程度/);
  assert.equal(bypass.payload.直接の返答, undefined);
  assert.deepEqual(bypass.payload.公開履歴, turns);
  assert.match(bypass.payload.論点への指示[0].指示, /判断|まだ定まっていない/);
  assert.match(bypass.payload.論点への指示[0].指示, /保留する点には追加の特徴や質問を足さない/);
  assert.doesNotMatch(repair.payload.論点への指示[0].指示, /保留する点には追加の特徴/);
  assert.match(repair.payload.論点への指示[0].指示, /疑問や食い違いを解消.*自分の見え方や違いの表明/);
  assert.deepEqual(bypass.request.permittedNameFigures,repair.request.permittedNameFigures);
  assert.doesNotMatch(JSON.stringify(bypass.request), /participantV39|bypass-enabled|repair-first/);
});
test("v39: handoff appears only with a new agreement or permitted adoption and other unnamed figures", () => {
  for (const strategy of strategies) {
    for (const choice of [agree, adopt] as const) {
      const plan: TrialPlan = { ...plain, naming: [choice] };
      const next = render(plan, strategy);
      assert.match(next.payload.命名合意後, /合意に続けて.*直前の図形を相手が話題に出したなら.*自分から次の未命名図形/);
      assert.match(next.payload.命名合意後, /相手が次の話題を出している場合はそれを優先/);
      assert.doesNotMatch(next.system, /直前の図形を相手が話題に出した/);
      assert.equal(render(plan,strategy,otherAgreements).payload.命名合意後,undefined);
      assert.equal(render({...plan, close:"acknowledge_human"},strategy).payload.命名合意後,undefined);
      assert.equal(render({...plan, requests: {...noRequests, direction: {kind:"close", quoteId:q, initiator:"human"}}},strategy).payload.命名合意後,undefined);
      assert.equal(render({...plan, confirmDirection:true},strategy).payload.命名合意後,undefined);
    }
    assert.equal(render(plain,strategy).payload.命名合意後,undefined);
    assert.equal(render({...plain,naming:[{kind:"may_propose",figureId:a}]},strategy).payload.命名合意後,undefined);
    assert.equal(render({...plain,naming:[agree]},strategy,settled).payload.命名合意後,undefined);
    const legacy = render(plain,strategy,context.naming,true);
    assert.match(legacy.system,/この返信で名前が決まり/);
    assert.doesNotMatch(JSON.stringify(legacy.request),/今回の命名操作:|命名合意後/);
  }
});

test("v39: ordinary responses and human requests do not create utterance directives", () => {
  const origin = { kind: "human", requestId: "hold", evidence: [q] } as const;
  for (const strategy of strategies) {
    const plan: TrialPlan = { ...plain, close: "consult", confirmDirection: true, replies: [{ quoteId: q, kind: "clarify" }], issues: [
      { subject, action: { kind: "hold", origin } },
      { subject, action: { kind: "resolve", evidence: [q] } },
    ] };
    const current = render(plan, strategy);
    assert.deepEqual(current.payload.論点への指示, []);
    for (const key of ["直接の返答", "進行の確認", "終わり方"]) assert.equal(current.payload[key], undefined);
    assert.deepEqual(current.payload.公開履歴, turns);
    assert.deepEqual(render(plan, strategy, context.naming, true).payload.論点への指示.length, 2);
  }
});

test("v39: revisiting preserves the earlier description when the public history is windowed", () => {
  const history = [
    { turn: 1, speaker: "human", text: "耳が二つある猫みたいな図形。" },
    { turn: 2, speaker: "ai", text: "別の図形の話をしている。".repeat(40) },
    { turn: 3, speaker: "human", text: "次は何にする？" },
  ] as const;
  const quoteId = `q_1_0_${history[0].text.length}` as const;
  const destinationSubject = { ...subject, evidence: [quoteId], point: "耳の形が分からない。" };
  const plan: TrialPlan = { ...plain, root: { kind: "revisit", destination: { kind: "issue", issueId: subject.id } }, destinationSubject };
  const request = captureGeneration({ ...context, publicTurns: history,
    recognition: { status: "unavailable", evidence: buildEvidenceTable({ publicTurns: history, existingIssues: [destinationSubject] }) },
    historyLimits: { maxMessages: 2, maxChars: 250, recentTurns: 1 },
  }, projectExecution(plan, "bypass-enabled").execution);
  assert.ok(request.historyWindow?.restoredQuoteIds.includes(quoteId));
  assert.ok(request.messages.some(message => typeof message.content === "string" && message.content.includes(history[0].text)));
});
