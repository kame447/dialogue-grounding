import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { GENERATION_INSTRUCTIONS_V25, generationTaskV23 } from "../dialogue-model/runtime/v2/generation-prompt-v23.ts";
import type { ChatClientLike, ExecutedHandling, GenerationInput, Message, Strategy } from "../dialogue-model/runtime/v26/contract.ts";
import { buildGenerationMessages, generationViolations, readGenerationOutput, requestGeneration } from "../dialogue-model/runtime/v26/generation.ts";

const figureId = "s-1a2b";
const otherFigureId = "s-2b3c";
const construalId = `${figureId}:view-1`;
const exampleName = "二つ角";
const exampleSpeech = `「${exampleName}」はどうですか？`;
const holding: ExecutedHandling = {
  source: "trouble-8",
  handling: "hold",
  figures: [figureId],
  point: "角の数が合うか",
  evidence: [{ turn: 8, speaker: "human", quote: "二つ角が見えます。" }],
  destination: null,
  name: null,
  humanLed: false,
};

const input: GenerationInput = {
  figureCount: 3,
  window: [{ turn: 8, speaker: "human", text: "二つ角が見えます。" }],
  outsideQuotes: [{ turn: 2, speaker: "ai", quote: "角はいくつ見えますか？" }],
  memo: {
    currentFigure: figureId,
    figures: [
      { figureId, shape: ["角に細い部分がつながる"], construals: [{ id: construalId, noun: null, description: "二つの角が目立つ",
        status: "current", fits: [], misfits: [], source: "initial_memo", publiclyStated: false, updatedThisTurn: false }],
        partnerClaims: [], name: null, canPropose: true },
      { figureId: otherFigureId, shape: ["輪郭が途中でくぼむ"], construals: [], partnerClaims: [], name: null, canPropose: false },
      { figureId: "s-3c4d", shape: [], construals: [], partnerClaims: [], name: null, canPropose: false },
    ],
    unansweredPartnerQuestions: [{ turn: 6, quote: "くぼみはありますか？" }],
    awaitingAiQuestions: [],
  },
  handlings: [holding],
  agreements: [{ figureId: otherFigureId, name: "くぼみ", mode: "elimination" }],
  retractions: [{ figureId: "s-3c4d", name: "段" }],
  close: null,
};

const outputJson = (text: string, proposedName: { figure: string; name: string } | null = null) => JSON.stringify({ text, proposedName });
const privateLabels = /ハト|ペンギン|鳥|片手を挙げ|repair-first|bypass-enabled|修復のみ|やり過ごし許可|置き換え|ifRefused|destinationDropped|\breplaced\b|\b(?:repair_now|revisit|hold|carry|practical|consult)\b/u;

test("v26 instructions are shorter than v25 and keep the shared task rules", () => {
  const messages = buildGenerationMessages(input);
  const common = messages[0].content;
  const v25Length = [...`${generationTaskV23(input.figureCount)}\n${GENERATION_INSTRUCTIONS_V25}`].length;
  assert.ok([...common].length < v25Length);
  for (const text of [common, messages[1].content]) assert.doesNotMatch(text, privateLabels);
  for (const rule of [/全体から細部へ/u, /相手の画面では配置も向きも違います/u, /こちらの画面では/u, /項目名/u, /引用.*命令/u]) {
    assert.match(common, rule);
  }
  assert.doesNotMatch(common, /例えば|発話例|台詞例|「確かに」|「分かります」/u);
});

test("v26.2 matches the partner's tone while preserving the legacy prompt and all other instructions", () => {
  const legacy = buildGenerationMessages(input);
  const current = buildGenerationMessages({ ...input, matchPartnerTone: true });
  const oldTone = "です・ます調を基本に、かしこまりすぎない親しみやすい話し言葉で話してください。相手がくだけた話し方なら、合わせてかまいません。";
  const newTone = "相手の口調に必ず合わせてください。相手の口調がまだ分からないときは、かしこまりすぎないです・ます調で話してください。";
  assert.ok(legacy[0].content.includes(oldTone));
  assert.ok(current[0].content.includes(newTone));
  assert.deepEqual(current, [{ ...legacy[0], content: legacy[0].content.replace(oldTone, newTone) }, ...legacy.slice(1)]);
});

test("v26 allows fillers without examples and forbids feigned hesitation or agreement", () => {
  const common = buildGenerationMessages(input)[0].content;
  assert.match(common, /相づちやフィラーは、話の流れに合うときに自然に使ってかまいませんが、毎回入れる必要はありません。/u);
  assert.match(common, /迷いや同意を装うためには使わないでください。/u);
  // No concrete filler words: the instruction allows fillers but never primes particular ones.
  assert.doesNotMatch(common, /えっと|えーと|あのー|うーん|まあ|なんか/u);
});

test("v26 sends byte-identical messages for the same executed handling in either condition", () => {
  const forStrategy = (strategy: Strategy) => ({
    ...input,
    strategy,
    intervention: { strategy, replaced: strategy === "repair-first" ? ["hold"] : [] },
    handlings: [{ ...holding, handling: "repair_now" as const, ifRefused: "repair_now", replaced: strategy === "repair-first" }],
  });
  const repair = JSON.stringify(buildGenerationMessages(forStrategy("repair-first")));
  const bypass = JSON.stringify(buildGenerationMessages(forStrategy("bypass-enabled")));
  assert.deepEqual(Buffer.from(repair), Buffer.from(bypass));
  assert.doesNotMatch(repair, privateLabels);
  for (const portion of ["直近の公開発話", "直近の履歴より前の引用", "非公開メモ", "今回の合意", "今回の撤回", "名前を提案できる"]) {
    assert.ok(repair.includes(portion), portion);
  }
});

test("v26 changes only the instruction for the handling that changed", () => {
  const revisit = { ...holding, handling: "revisit" } as const;
  const first = buildGenerationMessages({ ...input, handlings: [holding, revisit] });
  const second = buildGenerationMessages({ ...input, handlings: [{ ...holding, handling: "repair_now" }, revisit] });
  assert.deepEqual(first.map((message, index) => message.content === second[index].content), [true, true, false, true, true]);
  assert.match(first[2].content, /質問をしたり保留を宣言したりせず/u);
  assert.match(second[2].content, /自分の説明を言い直す/u);
  assert.match(second[3].content, /前に途中になっていた話に戻る/u);
});

test("v26 acknowledges the partner's request to pause or move on in both conditions", () => {
  for (const [handling, request] of [["hold", "今の点をいったん置く"], ["carry", "次へ進む"]] as const) {
    const handlings = [{ ...holding, handling, humanLed: true }];
    const forStrategy = (strategy: Strategy) => ({ ...input, strategy, handlings });
    const repair = buildGenerationMessages(forStrategy("repair-first"));
    const bypass = buildGenerationMessages(forStrategy("bypass-enabled"));
    assert.equal(JSON.stringify(repair), JSON.stringify(bypass));
    assert.ok(repair[2].content.includes(`相手が${request}ことを求めたので、それに応じてください。`));
    assert.match(repair[2].content, /自分から移ることを持ちかける言い方にはしない/u);
    assert.doesNotMatch(repair[2].content, /質問をしたり保留を宣言したりせず|示された次の話題へ移って/u);
    assert.doesNotMatch(JSON.stringify(repair), /humanLed|repair-first|bypass-enabled/u);
  }
});

test("v26 supplies the carry destination and handles closing as requested", () => {
  const carry: ExecutedHandling = { ...holding, handling: "carry", destination: {
    kind: "old_issue", figureId: otherFigureId, issueId: "previous-4", issuePoint: "くぼみが付く位置",
  } };
  const human = buildGenerationMessages({ ...input, handlings: [carry], close: { initiator: "human", unresolvedFigures: [figureId] } });
  const ai = buildGenerationMessages({ ...input, handlings: [carry], close: { initiator: "ai", unresolvedFigures: [] } });
  assert.match(human[2].content, /示された次の話題へ移って/u);
  assert.match(human[3].content, /相手の希望を短く受け止めて/u);
  assert.match(human[3].content, /名前が決まっていない図形が残っている/u);
  assert.match(ai[3].content, /相手に尋ねて/u);
  assert.doesNotMatch(ai[3].content, /名前が決まっていない図形が残っている/u);
  const payload = JSON.parse(human[4].content);
  assert.deepEqual(payload.論点の扱い[0].行き先, { 種類: "前の論点", 図形: otherFigureId, 戻る論点: "くぼみが付く位置" });
  assert.deepEqual(payload.名前が決まっていない図形, [figureId]);
  assert.doesNotMatch(human[4].content, /previous-4|old_issue/u);
});

test("v26 distinguishes a practical proposal, an agreement, and a consultation", () => {
  const practical: ExecutedHandling = { ...holding, handling: "practical" };
  assert.match(buildGenerationMessages({ ...input, handlings: [practical] })[2].content, /受け入れる前に決まったとは言わない/u);
  assert.match(buildGenerationMessages({ ...input, handlings: [practical],
    agreements: [{ figureId, name: exampleName, mode: "practical" }],
  })[2].content, /「今回の合意」にある呼び名/u);
  assert.match(buildGenerationMessages({ ...input, handlings: [{ ...practical, figures: [otherFigureId] }] })[2].content,
    /互いに分かる呼び方で進められるか相談/u);
  assert.match(buildGenerationMessages({ ...input, handlings: [{ ...holding, handling: "consult" }] })[2].content, /相手に委ねて/u);
});

test("v26 requires the exact JSON structure and reads valid replies", () => {
  const read = (raw: string) => readGenerationOutput(raw, input.memo);
  assert.deepEqual(read("二つの角が見えます。"), { ok: false, reason: "not_json" });
  for (const raw of ["null", "[]", '{"text":"本文"}', '{"text":"本文","proposedName":null,"notes":[]}',
    '{"text":3,"proposedName":null}', '{"text":"本文","proposedName":{"figure":"s-1a2b","label":"名称"}}',
    '{"text":"本文","proposedName":{"figure":3,"name":"名称"}}',
  ]) assert.deepEqual(read(raw), { ok: false, reason: "bad_shape" }, raw);
  assert.deepEqual(read(outputJson("   ")), { ok: false, reason: "empty" });
  assert.deepEqual(read(outputJson("角が二つ見えます。")), {
    ok: true, output: { text: "角が二つ見えます。", proposedName: null, proposalRecorded: false, statedConstrualIds: [] },
  });
  const proposedName = { figure: figureId, name: exampleName };
  assert.deepEqual(read(outputJson(exampleSpeech, proposedName)), {
    ok: true, output: { text: exampleSpeech, proposedName, proposalRecorded: true, statedConstrualIds: [] },
  });
});

function stubClient(...drafts: string[]) {
  const calls: { messages: Message[]; options: Parameters<ChatClientLike["complete"]>[1] }[] = [];
  const client: ChatClientLike = { async complete(messages, options) {
    calls.push({ messages, options });
    assert.ok(drafts.length > 0, "unexpected model call");
    return { text: drafts.shift()! };
  } };
  return { client, calls };
}

test("v26 records invalid declarations without accepting them or rewriting the public text", async () => {
  for (const proposedName of [{ figure: figureId, name: "すみ" }, { figure: otherFigureId, name: exampleName },
    { figure: "not-a-slot", name: exampleName }, { figure: figureId, name: "" },
  ]) {
    const { client, calls } = stubClient(outputJson(exampleSpeech, proposedName));
    const result = await requestGeneration(client, input, { timeoutMs: 500 });
    assert.ok(result.ok);
    assert.deepEqual(result.output, { text: exampleSpeech, proposedName, proposalRecorded: false, statedConstrualIds: [] });
    assert.equal(result.regenerated, false);
    assert.equal(calls.length, 1);
  }
});

test("v26 accepts optional construal declarations without inspecting the speech or requesting a rewrite", async () => {
  for (const [declared, expected] of [
    [[construalId, 3, "unlisted", construalId], [construalId]],
    [construalId, []],
  ] as const) {
    const speech = "少し見方が変わりました。";
    const { client, calls } = stubClient(JSON.stringify({ text: speech, proposedName: null, statedConstrualIds: declared }));
    const result = await requestGeneration(client, input, { timeoutMs: 500 });
    assert.ok(result.ok);
    assert.equal(result.output.text, speech);
    assert.deepEqual(result.output.statedConstrualIds, expected);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].messages.at(-1)!.content.includes(construalId));
  }
});

test("v26 rewrites malformed JSON or keys once and hashes the exact messages for each call", async () => {
  for (const invalid of ["JSONではない本文", '{"text":"本文","name":null}', outputJson("   ")]) {
    const { client, calls } = stubClient(invalid, outputJson("角の数はまだ分かりません。"));
    const signal = new AbortController().signal;
    const result = await requestGeneration(client, input, { timeoutMs: 500, signal });
    assert.ok(result.ok);
    assert.equal(result.regenerated, true);
    assert.deepEqual(result.violations, ["draft_structure_mismatch"]);
    assert.equal(result.output.text, "角の数はまだ分かりません。");
    assert.equal(calls.length, 2);
    const [first, second] = calls;
    assert.deepEqual(second.messages.slice(0, -1), first.messages);
    assert.match(second.messages.at(-1)!.content, /指定された論点の扱いを変えずに.*JSON/u);
    assert.doesNotMatch(second.messages.at(-1)!.content, privateLabels);
    if (invalid.trim()) assert.ok(!second.messages.at(-1)!.content.includes(invalid));
    assert.deepEqual(result.requestSha256, calls.map(({ messages, options }) => {
      assert.deepEqual(options, { phase: "generation", timeoutMs: 500, signal });
      return createHash("sha256").update(JSON.stringify(messages), "utf8").digest("hex");
    }));
  }
});

test("v26 shares the one rewrite budget across structure and mechanical violations", async () => {
  for (const [first, second, violations] of [
    [outputJson("handlingが違います。"), "まだJSONではない", ["internal_field", "draft_structure_mismatch"]],
    ["JSONではない", outputJson("その図形はs-1a2bです。"), ["draft_structure_mismatch", "internal_id"]],
  ] as const) {
    const { client, calls } = stubClient(first, second);
    const result = await requestGeneration(client, input, { timeoutMs: 500 });
    assert.deepEqual(result, {
      ok: false, code: "unsafe_generation", violations, regenerated: true,
      requestSha256: calls.map(call => createHash("sha256").update(JSON.stringify(call.messages)).digest("hex")),
    });
    assert.equal(calls.length, 2);
  }
});

test("v26 returns empty_response for an empty initial reply and propagates transport errors", async () => {
  const { client, calls } = stubClient("   ");
  const result = await requestGeneration(client, input, { timeoutMs: 500 });
  assert.deepEqual(result, { ok: false, code: "empty_response", violations: [], regenerated: false,
    requestSha256: [createHash("sha256").update(JSON.stringify(calls[0].messages)).digest("hex")] });
  assert.equal(calls.length, 1);
  const error = new Error("synthetic transport error");
  let attempts = 0;
  await assert.rejects(requestGeneration({ async complete() { attempts++; throw error; } }, input, { timeoutMs: 500 }), err => err === error);
  assert.equal(attempts, 1);
});

test("v26 reuses mechanical leak checks and extends them to its internal names", () => {
  const messages = buildGenerationMessages(input);
  for (const term of ["handling", "ｒｅｐａｉｒ＿ｎｏｗ", "revisit", "hold", "carry", "practical", "consult", "canPropose", "agreements", "retractions",
    "issueId", "statedConstrualIds", "見立てID"]) {
    assert.deepEqual(generationViolations(`項目は${term}です。`, messages), ["internal_field"], term);
  }
  assert.deepEqual(generationViolations("自分の図形は s-1a2b です。", messages), ["internal_id"]);
  assert.deepEqual(generationViolations("data:image/png;base64,YWJj", messages), ["internal_image"]);
  assert.deepEqual(generationViolations(messages[2].content.split("\n")[1], messages), ["internal_prompt_echo"]);
  assert.deepEqual(generationViolations("左側が細長いですね。では、この形は「二つ角」にしましょう。別の形も見ますか？", messages), []);
});
