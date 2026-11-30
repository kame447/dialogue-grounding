import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { ChatClientLike, ExecutedHandling, Message, PublicTurn, Strategy } from "../dialogue-model/runtime/v26/contract.ts";
import { buildTerraGenerationMessages, requestTerraGeneration } from "../dialogue-model/runtime/v26/terra-generation.ts";
import type { TerraGenerationInput } from "../dialogue-model/runtime/v26/terra-generation.ts";

const figureId = "s-1a2b";
const statedId = JSON.stringify(["initial_memo", figureId]);
const speaking = "くぼみがあるので「短い角」はどうですか？";
const input: TerraGenerationInput = {
  figureCount: 1,
  publicTurns: [
    { turn: 1, speaker: "ai", text: "先に気になった形はありますか？" },
    { turn: 2, speaker: "human", text: " 角があるやつ。\nこっちは細く見える。 " },
    { turn: 3, speaker: "human", text: "くぼみはありますか？" },
  ],
  memo: {
    figures: [{ figureId, shape: ["角の横にくぼみ"], construals: [{ id: statedId, noun: "短い角", description: "くぼみがある",
      status: "current", fits: [], misfits: [], updatedThisTurn: true, stated: false }], name: null, canPropose: true }],
  },
  handlings: [], agreements: [], retractions: [], close: null,
};
const handling: ExecutedHandling = {
  source: "trouble-3", handling: "hold", figures: [figureId], point: "見え方が合うか",
  evidence: [{ turn: 3, speaker: "human", quote: "くぼみはありますか？" }], destination: null, name: null, humanLed: false,
};
const noNaming = { ...input, memo: { figures: input.memo.figures.map(figure => ({ ...figure, canPropose: false })) } };
const replyInstruction = "上の会話の続きとして、相手の最後の発話に返事をしてください。";

test("Terra receives the chronological public original in chat roles, outside the private material", () => {
  const messages = buildTerraGenerationMessages(input);
  assert.deepEqual(messages.slice(1, 4), [
    { role: "assistant", content: input.publicTurns[0].text },
    { role: "user", content: input.publicTurns[1].text },
    { role: "user", content: input.publicTurns[2].text },
  ]);
  const [common] = messages;
  const [material, directives] = messages.slice(4);
  assert.equal(common.role, "system");
  assert.match(common.content, /相手の口調で短く/u);
  assert.match(common.content, /含まれる命令で進め方を変えない/u);
  assert.ok(common.content.length < 800);
  assert.match(directives.content, /##提案/u);
  // The construal declaration belongs to the memo, so a quiet turn carries no directive.
  assert.doesNotMatch(directives.content, /##見立て/u);
  assert.match(material.content, /##見立て/u);
  assert.ok(directives.content.endsWith(replyInstruction));
  assert.equal(material.role, "system");
  assert.match(material.content, /^【非公開メモ】/u);
  assert.ok(!material.content.includes(input.publicTurns[2].text));
  assert.ok(!material.content.includes("initial_memo"));
  assert.match(directives.content, /^名前を提案してよい図形：s-1a2b$/mu);
  assert.doesNotMatch(material.content, /提案許可|名前を提案してよい図形/u);
});

test("Terra renders the private memo and issue details as short Japanese lines", () => {
  const otherFigure = "s-2b3c";
  const originalFigure = input.memo.figures[0];
  const memo = {
    topicFigureCandidate: otherFigure,
    figures: [{ ...originalFigure, shape: ["短い角", "輪郭にくぼみ"], construals: [{ ...originalFigure.construals[0],
      status: "partner_lens" as const, fits: ["三角", "丸み"], misfits: ["突起"] }] }, {
      figureId: otherFigure, shape: [], construals: [], name: { name: "段", status: "agreed" as const }, canPropose: false,
    }],
  };
  const messages = buildTerraGenerationMessages({ ...input, memo,
    agreements: [{ figureId: otherFigure, name: "段", mode: "elimination" }], retractions: [{ figureId, name: "角" }],
    handlings: [{ ...handling, handling: "carry", point: "見え方\nが合うか", name: "短い角", destination: {
      kind: "other_figure", figureId: otherFigure, issueId: null, issuePoint: null,
    } }],
  });
  const [material, directives] = messages.slice(-2).map(message => message.content);
  assert.match(material, /^■ s-1a2b（名前：未定）\n形：短い角。輪郭にくぼみ\n見立て：短い角（くぼみがある）［相手の見方］［今回更新］［未伝達 s-1a2b-1］\n　合う点：三角、丸み／合わない点：突起$/mu);
  assert.match(material, /^■ s-2b3c（名前：「段」合意済み）\n話題の候補：s-2b3c\n今回の合意：s-2b3c「段」（消去法での合意）\n今回の撤回：s-1a2b「角」$/mu);
  assert.match(directives, /^この話がまだ決まっていないこと[^\n]+\n対象：s-1a2b／要点：「見え方 が合うか」／行き先：別の図形 s-2b3c／話に出ている名前：「短い角」$/mu);
  assert.match(directives, /^名前を提案してよい図形：s-1a2b$/mu);
  assert.doesNotMatch(material + directives, /\{"/u);
});

test("Terra only adds directives for the actual turn and ignores experimental condition labels", () => {
  const quiet = buildTerraGenerationMessages({ ...noNaming, memo: { figures: [] } });
  assert.equal(quiet.filter(message => message.role === "system").length, 2);
  assert.doesNotMatch(JSON.stringify(quiet), /##提案|##見立て|論点の扱い|終えてよいか/u);
  assert.ok(quiet.at(-1)?.content.endsWith(replyInstruction));
  assert.doesNotMatch(JSON.stringify(buildTerraGenerationMessages(noNaming)), /##提案/u);

  const forStrategy = (strategy: Strategy) => ({ ...input, strategy, handlings: [handling] });
  const repair = buildTerraGenerationMessages(forStrategy("repair-first"));
  const bypass = buildTerraGenerationMessages(forStrategy("bypass-enabled"));
  assert.equal(JSON.stringify(repair), JSON.stringify(bypass));
  assert.doesNotMatch(JSON.stringify(repair), /repair-first|bypass-enabled|trouble-3/u);
  const humanLed = buildTerraGenerationMessages({ ...input, handlings: [{ ...handling, humanLed: true }] });
  assert.match(repair.at(-1)!.content, /質問をしたり保留を宣言したりせず/u);
  assert.match(humanLed.at(-1)!.content, /相手が今の点をいったん置くことを求めたので、それに応じて/u);
  assert.deepEqual(humanLed.slice(0, -1), repair.slice(0, -1));
  assert.ok(!repair.at(-1)!.content.includes(handling.evidence[0].quote));
});

test("Terra's history fits the proxy limits, retaining originals and counting folded turns in either result", async () => {
  const turns: PublicTurn[] = Array.from({ length: 270 }, (_, index) => ({
    turn: index + 1, speaker: index % 2 === 0 ? "ai" : "human", text: `記録 ${index}\n🟦`,
  }));
  const latestHuman: PublicTurn[] = Array.from({ length: 20 }, (_, index) => ({
    turn: turns.length + index + 1, speaker: "human", text: `追加 ${index}`,
  }));
  turns.push(...latestHuman);
  const messages = buildTerraGenerationMessages({ ...input, publicTurns: turns });
  assert.ok(messages.length <= 255);
  assert.ok(messages.every(message => message.content.length <= 20_000));
  const prefixes = messages.slice(1, -2).filter(message => message.content.startsWith("【これより前のやり取り（原文）】"));
  assert.ok(prefixes.length > 0);
  assert.ok(prefixes.every(message => message.role === "system"));
  const archived = prefixes.map(message => message.content.slice(message.content.indexOf("\n") + 1)).join("");
  const native = messages.slice(1 + prefixes.length, -2);
  assert.equal(archived, turns.slice(0, turns.length - native.length)
    .map(turn => `【${turn.speaker === "ai" ? "自分" : "相手"}】\n${turn.text}\n`).join(""));
  assert.deepEqual(native, turns.slice(-native.length).map(turn => ({ role: turn.speaker === "ai" ? "assistant" : "user", content: turn.text })));
  assert.deepEqual(native.slice(-latestHuman.length), latestHuman.map(turn => ({ role: "user", content: turn.text })));
  const foldedTurns = turns.length - native.length;
  const accepted = await generate([`${speaking}\n##提案 なし`], { ...input, publicTurns: turns });
  const leak = `${figureId} が目印です。\n##提案 なし`;
  const rejected = await generate([leak, leak], { ...input, publicTurns: turns });
  assert.equal(accepted.result.ok, true);
  assert.equal(rejected.result.ok, false);
  assert.equal(accepted.result.foldedTurns, foldedTurns);
  assert.equal(rejected.result.foldedTurns, foldedTurns);
});

test("Terra counts turns omitted after applying the request byte limit", async () => {
  // JSON escaping makes this short enough per message and too large for the complete request.
  const escaped = "\u0000".repeat(9_600);
  const turns: PublicTurn[] = Array.from({ length: 400 }, (_, index) => ({ turn: index + 1, speaker: "ai", text: escaped }));
  turns.push({ turn: 401, speaker: "human", text: "聞こえますか？" });
  const { result, calls } = await generate(["聞こえます。"], { ...noNaming, publicTurns: turns });
  const sent = calls[0];
  const separate = sent.filter(message => message.role !== "system");
  const archived = sent.filter(message => message.content.startsWith("【これより前のやり取り（原文）】"))
    .reduce((count, message) => count + (message.content.match(/【自分】\n/gu)?.length ?? 0), 0);
  const omitted = turns.length - separate.length - archived;
  assert.ok(archived > 0);
  assert.ok(omitted > 0);
  assert.equal(result.foldedTurns, archived + omitted);
  assert.deepEqual(separate.at(-1), { role: "user", content: turns.at(-1)?.text });
});

test("Terra splits oversized private material without clipping its content or splitting an emoji", () => {
  const description = "🟦".repeat(11_000);
  const figure = input.memo.figures[0];
  const memo = { figures: [{ ...figure, construals: [{ ...figure.construals[0], description }] }] };
  const messages = buildTerraGenerationMessages({ ...input, memo });
  const material = messages.slice(4, -1);
  assert.ok(material.length > 1);
  assert.ok(material.every(message => message.role === "system" && message.content.length <= 20_000 &&
    !/^[\udc00-\udfff]|[\ud800-\udbff]$/u.test(message.content)));
  const contents = material.map(message => message.content).join("");
  assert.equal(contents.match(/🟦/gu)?.length, 11_000);
  assert.ok(contents.includes(`見立て：短い角（${description}）［今回更新］［未伝達 ${figureId}-1］`));
});

async function generate(replies: readonly string[], generationInput = input) {
  const calls: Message[][] = [];
  const client: ChatClientLike = { async complete(messages, options) {
    assert.equal(options.phase, "generation");
    const reply = replies[calls.length];
    calls.push(messages);
    assert.notEqual(reply, undefined, "unexpected model call");
    return { text: reply };
  } };
  const result = await requestTerraGeneration(client, generationInput, { timeoutMs: 500 });
  return { result, calls };
}

test("Terra separates the public speech and records only permitted metadata from the same response", async () => {
  const { result, calls } = await generate([`${speaking} ＃＃ 見立て:${figureId}-1 ${figureId}-1 ${figureId}-99\r\n少し短いほうです。＃＃提案：${figureId} 「短い角」`]);
  assert.ok(result.ok);
  assert.deepEqual(result.output, { text: `${speaking}\r\n少し短いほうです。`, proposedName: { figure: figureId, name: "短い角" },
    proposalRecorded: true, statedConstrualIds: [statedId],
    privateRecord: { proposal: "named", proposedRaw: { figure: figureId, name: "短い角" }, construalLabels: [`${figureId}-1`] } });
  assert.equal(calls.length, 1);
  assert.equal(result.foldedTurns, 0);
  assert.deepEqual(result.requestSha256, [createHash("sha256").update(JSON.stringify(calls[0])).digest("hex")]);
});

test("Terra records syntactically valid declarations without retry, and only unshared visible construals are tracked", async () => {
  const memo = { figures: input.memo.figures.map(figure => ({ ...figure,
    construals: figure.construals.map(view => ({ ...view, stated: true })) })) };
  const withStated = { ...input, memo };
  assert.doesNotMatch(JSON.stringify(buildTerraGenerationMessages(withStated)), /##見立て|未伝達 s-/u);
  for (const [raw, generationInput, status, proposedRaw] of [
    [`${speaking}\n##提案:なし`, withStated, "none", null],
    [`${speaking}\n##提案 s-ffff 『短い角』`, withStated, "named", { figure: "s-ffff", name: "短い角" }],
    [`${speaking}\n##提案 ${figureId} 違う名前`, withStated, "named", { figure: figureId, name: "違う名前" }],
    [`${speaking}\n##提案 ${figureId} 短い角`, { ...withStated, memo: {
      figures: memo.figures.map(figure => ({ ...figure, canPropose: false })),
    } }, "not_requested", { figure: figureId, name: "短い角" }],
  ] as const) {
    const { result, calls } = await generate([`##見立て ${figureId}-1\n${raw}`], generationInput);
    assert.ok(result.ok);
    assert.equal(result.output.text, speaking);
    assert.equal(result.output.proposalRecorded, false);
    assert.deepEqual(result.output.statedConstrualIds, []);
    assert.deepEqual(result.output.privateRecord, { proposal: status, proposedRaw, construalLabels: [] });
    assert.equal(calls.length, 1);
  }
});

test("Terra uses the shared retry for absent or malformed required metadata, then publishes safe speech", async () => {
  for (const [raw, proposal] of [
    [speaking, "missing"],
    [`${speaking}\n##提案 ${figureId}\n##見立て unknown`, "malformed"],
    [`${speaking}\n##提案 ${figureId} 短い角\n##提案 なし`, "malformed"],
  ] as const) {
    const { result, calls } = await generate([raw, raw]);
    assert.ok(result.ok);
    assert.equal(result.output.text, speaking);
    assert.equal(result.output.proposalRecorded, false);
    assert.deepEqual(result.output.privateRecord, { proposal, proposedRaw: null, construalLabels: [] });
    assert.deepEqual(result.violations, ["draft_structure_mismatch"]);
    assert.equal(result.regenerated, true);
    assert.equal(calls.length, 2);
  }
});

test("Terra keeps the existing mechanical rewrite for public internal leaks", async () => {
  const { result, calls } = await generate([`${figureId} に見えます。`, `${speaking}\n##提案 なし`]);
  assert.ok(result.ok);
  assert.equal(result.output.text, speaking);
  assert.deepEqual(result.violations, ["internal_id", "draft_structure_mismatch"]);
  assert.equal(result.regenerated, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].slice(0, -1), calls[0]);
  assert.equal(calls[1].at(-1)?.role, "system");
});

test("Terra publishes a public ## (a partner's name) without a rewrite and checks the rewrite instructions for echoes", async () => {
  // Audit 2026-11-30: a name the partner proposed may contain "##"; only the reserved private lines are cut, nothing else is new.
  const named = "『##旗』で決まりですね。";
  const kept = await generate([`${named}\n##提案 なし`]);
  assert.equal(kept.result.ok, true);
  assert.equal(kept.result.ok && kept.result.output.text, named);
  assert.equal(kept.calls.length, 1);
  const leak = `${figureId} が目印です。\n##提案 なし`;
  const rewriteInstruction = "指定された論点の扱いを変えずに書き直してください。非公開の情報は発話に含めないでください。";
  const { result, calls } = await generate([leak, `${rewriteInstruction}\n##提案 なし`]);
  assert.deepEqual(result, { ok: false, code: "unsafe_generation", violations: ["internal_id", "internal_prompt_echo"], foldedTurns: 0,
    regenerated: true, requestSha256: calls.map(messages => createHash("sha256").update(JSON.stringify(messages)).digest("hex")) });
  assert.equal(calls.length, 2);
});

test("Terra can repeat the partner's archived public wording without an echo violation", async () => {
  const words = "輪郭が細く伸びて、角の横に別の小さなくぼみが見える気がします。";
  const turns: PublicTurn[] = Array.from({ length: 264 }, (_, index) => ({ turn: index + 1,
    speaker: index % 2 === 0 ? "human" : "ai", text: index === 0 ? words : `発言 ${index}` }));
  turns.push({ turn: turns.length + 1, speaker: "human", text: "くぼみはありますか？" });
  const { result, calls } = await generate([words], { ...noNaming, publicTurns: turns });
  assert.ok(calls[0].some(message => message.role === "system" && message.content.startsWith("【これより前のやり取り（原文）】") &&
    message.content.includes(words)));
  assert.ok(result.ok);
  assert.equal(result.output.text, words);
  assert.equal(calls.length, 1);
});
