import assert from "node:assert/strict";
import test from "node:test";
import type { LocalAct, LocalSegmentProposal } from "../dialogue-model/runtime/local-grounding/contract.ts";
import type { ObservationMemo } from "../dialogue-model/runtime/observation/contract.ts";
import type { HumanSignalKind, Message } from "../dialogue-model/runtime/v26/contract.ts";
import type { V26Event } from "../dialogue-model/runtime/v26/state.ts";
import { createV26TurnRuntime } from "../dialogue-model/runtime/v26/turn.ts";

const [a, b, c] = ["s-0001", "s-0002", "s-0003"];
const slots = [a, b, c];
const anchors = slots.map((id, index) => ({
  id, bbox: { x: 10 * index, y: 0, w: 8, h: 8 }, centroid: { x: 10 * index + 4, y: 4 },
}));
const memo: ObservationMemo = {
  observedAt: "2026-01-01T00:00:00.000Z",
  figures: anchors.map(({ id, bbox }) => ({ id, region: bbox, holistic: [], unknowns: [], reobservations: [],
    analytic: { shapes: ["細長い帯"], composition: "帯の先がとがる", relations: [] } })),
};

type Claim = Readonly<{ act: LocalAct; aspect: LocalSegmentProposal["aspect"]; quote: string;
  targets: string[]; name?: string; reply?: boolean }>;
type Script = Readonly<{ human: string; response: string; claims: readonly Claim[];
  aiClaim?: Claim; signal?: HumanSignalKind | "failed"; picks?: Readonly<Record<string, string>> }>;

const segments = (claims: readonly Claim[], respondsToTurn: number | null): LocalSegmentProposal[] =>
  claims.map(({ aspect, quote, targets, name, reply }, index) => ({
    segmentId: `s${index + 1}`, aspect, quote, targets, name: name ?? null, proposition: quote,
    linkedIssueId: null, respondsToTurn: reply ? respondsToTurn : null,
  }));
const probabilities = (labels: readonly string[], choice: string) =>
  Object.fromEntries(labels.map(label => [label, Number(label === choice)]));

async function setup() {
  let script: Script;
  let generation: Message[];
  const events: V26Event[] = [];
  const runtime = createV26TurnRuntime({
    own: { ownAnchors: anchors, ownImage: { mimeType: "image/png", base64: "U1lOVEhFVElDX09XTl9JTUFHRQ==" } },
    strategy: "bypass-enabled", profileSha256: "a".repeat(64), finalInstructions: "名前を提出してください。",
    timeouts: { localMs: 4000, decisionMs: 4000, generationMs: 4000, observationMs: 4000 },
    observer: { async observeAll() { return memo; }, async reobserve() { throw new Error("unexpected observation"); } },
    client: { async complete(messages, { phase }) {
      if (phase === "generation") {
        generation = messages;
        return { text: JSON.stringify({ text: script.response, proposedName: null }) };
      }
      if (phase === "local_extraction") {
        const lastAi = [...events].reverse().find((event: { speaker: string; seq: number }) => event.speaker === "ai")?.seq ?? null;
        return { text: JSON.stringify(segments(script.claims, lastAi)) };
      }
      if (phase === "ai_extraction") {
        return { text: JSON.stringify(segments(script.aiClaim ? [script.aiClaim] : [], null)) };
      }
      return { text: JSON.stringify({ status: "no_update", updates: [], undecidable: [] }) };
    } },
    classifier: { async classify({ segments, priorClaims }) {
      return segments.map(segment => {
        const claim = script.claims.find(candidate => candidate.quote === segment.quote);
        assert.ok(claim);
        const prior = priorClaims.find(row => row.sourceTurn === segment.respondsToTurn && row.speaker === "ai");
        return { segmentId: segment.segmentId, act: claim.act, respondsToClaimId: prior?.id ?? null,
          answersChecked: claim.reply ? "yes" : "unknown", rawScore: null };
      });
    } },
    planTransport: { async choose(input) {
      const prestage = Object.hasOwn(input.questions, "human_referent");
      if (prestage && script.signal === "failed") throw new Error("scripted prestage failure");
      const scores = Object.fromEntries(Object.entries(input.questions).map(([key, { choices }]) => {
        const choice = prestage ? (key.startsWith("human_signal_") ? script.signal ?? "none" : "none") :
          script.picks?.[key] ?? (key === "close" ? "continue" : key.startsWith("alternative_") ? "repair_now" : "none");
        assert.ok(choices.includes(choice), `${key} did not offer ${choice}`);
        return [key, probabilities(choices, choice)];
      }));
      return { scores, model: "synthetic-jev", choices: null };
    } },
    aiPublicTransport: {
      readKey: async () => "sk-or-SYNTHETIC-offline-replay-key-0000",
      async fetchImpl(_url, init) {
        assert.equal(typeof init?.body, "string");
        const payload = JSON.parse(String(init?.body)) as { model: string; questions: Record<string, { criteria: Record<string, string> }> };
        const answers = Object.fromEntries(Object.entries(payload.questions).map(([key, { criteria }]) => {
          const choice = key.endsWith("_act") ? "ask" : key.endsWith("_support") ? "expressed" : "none";
          return [key, { type: "choice", choice, probabilities: probabilities(Object.keys(criteria), choice) }];
        }));
        return Response.json({ model: payload.model, id: "synthetic-choices", usage: { cost: 0 }, answers });
      },
    },
  });
  let state = await runtime.initializePrivateState();
  const addEvent = (speaker: V26Event["speaker"], text: string) => {
    const seq = events.length + 1;
    events.push({ seq, id: `event-${seq}`, speaker, text });
  };
  return async (next: Script) => {
    script = next;
    generation = [];
    addEvent("human", script.human);
    const outcome = await runtime.runAiTurn({ events, privateState: state });
    addEvent("ai", outcome.text);
    state = outcome.privateState;
    const record = runtime.getAttempts().at(-1)!;
    assert.ok(state.deferredAiExtraction);
    state.deferredAiExtraction.state = "running";
    state.aiPublic.pending = await runtime.completeDeferredAiExtraction(state, events, record.aiPublic);
    assert.notEqual(state.aiPublic.pending.status, "failed");
    delete state.deferredAiExtraction;
    return { state, record, publication: outcome.text, prompt: JSON.parse(generation.at(-1)!.content) };
  };
}

function proposal(figure: string, index: number, name: string, turn: number): Script {
  const human = `ここの図形を「${name}」と呼びましょう。`;
  return { human, claims: [{ act: "name_propose", aspect: "name", quote: human, name, targets: [figure] }],
    picks: { [`naming_${index}`]: `agree_full_0_${turn}` }, response: `「${name}」にしましょう。` };
}

for (const signal of ["none", "mismatch"] as const) {
  test(`v26 close and Terra's naming instructions use the same withdrawal evidence as the ledger (${signal})`, async () => {
    const play = await setup();
    await play(proposal(a, 0, "細旗", 1));
    const withdrawn = signal === "mismatch";
    const human = withdrawn ? "帯の端ではなく中央でつながっています。" : "「細旗」は取り消します。";
    const response = withdrawn ? "「細旗」はいったん取り下げましょう。" : "気になる点をもう少し聞かせてください。";
    const { state, record, prompt, publication } = await play({
      human, response, claims: [withdrawn ? { quote: human, aspect: "part", act: "assert", targets: [a] }
        : { quote: human, aspect: "name", act: "name_reject", targets: [a], name: "細旗" }],
      signal, picks: { naming_0: "retract_3", close: "close" },
    });
    assert.equal(record.plan?.naming[0].move, "retract");
    if (!withdrawn) assert.ok(!state.memory.partner.some(claim => claim.kind === "rejection"));
    assert.deepEqual(prompt.今回の撤回, withdrawn ? [{ 図形: a, 呼び名: "細旗" }] : []);
    assert.deepEqual(prompt.名前が決まっていない図形, withdrawn ? [a, b, c] : [b, c]);
    assert.equal(state.memory.common.names[0].status, withdrawn ? "withdrawn" : "agreed");
    assert.equal(state.ledger[a].status === "agreed", !withdrawn);
    assert.equal(publication.includes("取り下げ"), withdrawn);
  });
}

test("v26 offers elimination agreement for a public name proposal without figure targets", async () => {
  const play = await setup();
  await play(proposal(a, 0, "細旗", 1));
  await play(proposal(b, 1, "角飾り", 3));
  const shape = "角が向き合っている方の図形です。", name = "三角台", naming = "呼び名は「三角台」にしましょう。";
  const { state, prompt } = await play({
    human: shape + naming, response: "残った形を「三角台」にしましょう。",
    claims: [{ quote: shape, act: "assert", aspect: "contour", targets: [b, c] },
      { quote: naming, act: "name_propose", aspect: "name", targets: [], name }],
    picks: { naming_2: "agree_elimination_0_5" },
  });
  assert.equal(prompt.今回の合意[0]?.呼び名, name);
  assert.equal(state.memory.common.names.find(entry => entry.figureId === c)?.mode, "elimination");
});

test("v26 uses the published AI identity question when a short no reaches Q and the prestage fails", async () => {
  const play = await setup();
  const question = "この図形と同じものですか？";
  const human = "細い帯がつながっています。";
  await play({ human, response: question, claims: [{ quote: human, act: "assert", aspect: "part", targets: [a] }],
    aiClaim: { quote: question, act: "ask", aspect: "referent", targets: [a] } });
  const { state, record } = await play({
    human: "いいえ。", response: "では、別の形か確かめましょう。", signal: "failed",
    claims: [{ quote: "いいえ。", aspect: "referent", act: "deny", targets: [], reply: true }],
  });
  assert.equal(state.memory.qa[0]?.answer?.polarity, "no");
  assert.deepEqual(record.troubles.map(({ kind, figures }) => ({ kind, figures })), [{ kind: "explicit_mismatch", figures: [a] }]);
});

test("v26 reconnects an unscoped repair question to the unique active issue", async () => {
  const play = await setup();
  const difficulty = "説明だけでは形が分かりません。", question = "どの辺から説明し直せばよいですか？";
  const { state: before } = await play({ human: difficulty, response: question, signal: "difficulty",
    claims: [{ quote: difficulty, act: "assert", aspect: "part", targets: [] }],
    aiClaim: { quote: question, act: "ask", aspect: "part", targets: [] }, picks: { handling_0: "repair_now" } });
  const issue = before.memory.common.issues[0];
  assert.equal(issue.state, "open");
  const reply = "帯の付け根です。";
  const { state: after, record } = await play({ human: reply, response: "付け根が分かりました。",
    claims: [{ quote: reply, act: "assert", aspect: "part", targets: [], reply: true }] });
  assert.equal(after.memory.qa[0]?.issueId, issue.id);
  assert.equal(record.troubles[0]?.issueId, issue.id);
  assert.equal(after.memory.common.issues[0].state, "resolved");
});
