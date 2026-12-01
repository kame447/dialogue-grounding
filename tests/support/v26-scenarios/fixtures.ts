import assert from "node:assert/strict";
import type { LocalAct, LocalAspect, LocalSegmentProposal } from "../../../dialogue-model/runtime/local-grounding/contract.ts";
import type { ObservationMemo } from "../../../dialogue-model/runtime/observation/contract.ts";
import type { AgreementMode, Handling, HumanRequest, HumanSignalKind, RefusalReplacement, Strategy, TroubleKind, UptakeResult, V26Plan } from "../../../dialogue-model/runtime/v26/contract.ts";
import type { ReplayedTurn } from "./replay.ts";

export const slots = ["s-0001", "s-0002", "s-0003"] as const;
const [a, b, c] = slots;
export const anchors = slots.map((id, i) => ({ id, bbox: { x: 10 * i, y: 0, w: 8, h: 8 }, centroid: { x: 10 * i + 4, y: 4 } }));
export const ownImage = { mimeType: "image/png", base64: "U1lOVEhFVElDX09XTl9JTUFHRQ==" } as const;
const shapes = ["細い帯の端に三角が接する", "二つの角が向き合う", "幅広い台に小さい三角が接する"];
const nouns = ["帆かけ舟", "羽根飾り", "郵便受け"];
export const observationMemo: ObservationMemo = {
  observedAt: "2000-01-01T00:00:00.000Z",
  figures: anchors.map(({ id, bbox }, i) => ({ id, region: bbox,
    holistic: [{ construal: nouns[i], basis: [shapes[i]], status: "hypothesis" }],
    analytic: { shapes: [shapes[i]], composition: shapes[i], relations: [] }, unknowns: [], reobservations: [] })),
};

export type ScriptedClaim = Readonly<{
  extraction: Omit<LocalSegmentProposal, "segmentId" | "respondsToTurn" | "linkedIssueId">;
  classification: Readonly<{ act: LocalAct; answersPreviousAi?: true; antecedentProposition?: string; answersChecked?: "yes" | "no" | "unknown" }>;
}>;
type TroubleMove = Readonly<{ kind: TroubleKind; figures: readonly string[]; handling: Handling; ifRefused: RefusalReplacement; destinationFigure?: string }>;
export type ScriptedIssueLead = Readonly<Omit<TroubleMove, "destinationFigure"> & { quote: string; humanRequest: HumanRequest | null }>;
type ScriptedName = Readonly<{ figureId: string; move: "may_propose" | "agree"; mode?: AgreementMode; name?: string }>;
export type ScriptedTurn = Readonly<{
  human: readonly string[];
  claims: readonly ScriptedClaim[];
  humanSignals?: readonly HumanSignalKind[];
  uptake?: (humanTurn: number) => Omit<UptakeResult, "latencyMs"> | string;
  /** The prestage Jev asks for a re-observation of the first candidate; "fail" makes the scripted Terra answer unreadable, "ok" leaves
   * the answer to a test's own observer. */
  reobservation?: "fail" | "ok";
  plan?: Readonly<{ trouble?: TroubleMove; issueLeads?: readonly ScriptedIssueLead[]; destinationFigure?: string;
    naming?: ScriptedName; humanLead?: V26Plan["humanLead"]; close?: boolean; failed?: true }>;
  generated?: Readonly<{ text: string | Readonly<Record<Strategy, string>>; proposedName: { figure: string; name: string } | null }>;
  aiClaims?: readonly ScriptedClaim[];
  aiAnswersQuestion?: string;
  check?: (turn: ReplayedTurn) => void;
}>;
export type Scenario = Readonly<{ id: string; turns: readonly ScriptedTurn[]; integratedOnly?: true }>;

export function claim(quote: string, aspect: LocalAspect, targets: string[], act: LocalAct,
  options: Omit<ScriptedClaim["classification"], "act"> & { name?: string } = {}): ScriptedClaim {
  const { name = null, ...classification } = options;
  return { extraction: { quote, proposition: quote, aspect, targets, name }, classification: { act, ...classification } };
}

export const generation = (text: NonNullable<ScriptedTurn["generated"]>["text"], proposedName: NonNullable<ScriptedTurn["generated"]>["proposedName"] = null) => ({ text, proposedName });
function published(turn: ReplayedTurn) {
  assert.equal(turn.status, "published");
  return turn;
}
function noTrouble(turn: ReplayedTurn) {
  const { record } = published(turn);
  assert.deepEqual(record.troubles, []);
  assert.deepEqual(record.executed, []);
  assert.equal(record.planEvidence.status, "ok");
}
function assertName(turn: ReplayedTurn, figureId: string, name: string, mode: AgreementMode) {
  const entry = published(turn).memory.common.names.find(value => value.figureId === figureId);
  assert.equal(entry?.status, "agreed");
  assert.equal(entry.name, name);
  assert.equal(entry.mode, mode);
  assert.ok(entry.agreementTurn && entry.proposalTurn && entry.agreementTurn >= entry.proposalTurn);
  return entry;
}

function checkIntervention(turn: ReplayedTurn, move: TroubleMove) {
  const { record } = published(turn);
  const source = record.troubles.find(candidate => candidate.kind === move.kind);
  assert.ok(source);
  assert.deepEqual(source.figures, move.figures);
  assert.deepEqual(record.plan?.troubles.find(candidate => candidate.source === source.id),
    { source: source.id, handling: move.handling, ifRefused: move.ifRefused });
  const repair = turn.strategy === "repair-first";
  assert.deepEqual(record.intervention.replaced, repair ? [{ source: source.id, from: move.handling, to: move.ifRefused }] : []);
  assert.equal(record.intervention.destinationDropped, repair && move.handling === "carry");
  const executed = record.executed.find(candidate => candidate.source === source.id);
  assert.ok(executed);
  assert.equal(executed.handling, repair ? move.ifRefused : move.handling);
  assert.deepEqual(executed.figures, move.figures);
  assert.equal(executed.point, source.point);
  assert.deepEqual(executed.evidence, source.evidence);
  assert.equal(executed.destination?.figureId ?? null, repair ? null : move.destinationFigure ?? null);
}

const difficulty = "今の説明だけだと形が思い浮かびません。";
const rephrase = "細長い帯の先から三角が斜めに出ています。";
const ordinaryQuestion = "輪郭がおおまかにどんな形か教えてください。";
const partnerLens = "紙テープを留めた旗みたいな輪郭です。";
const polarQuestion = "帯の短い辺に三角が接していますか？";
const yes = "はい、そうです。";
const proposal = "この形は『細旗』と呼びませんか？";
const acceptance = "『細旗』でお願いします。";
const targetedDifficulty = "帯と三角のつながり方がまだ分かりません。";
const targetedDifficultyClaim = claim(targetedDifficulty, "part", [a], "assert");
const hold = { kind: "understanding_difficulty", figures: [], handling: "hold", ifRefused: "repair_now" } as const;
const carry = { kind: "understanding_difficulty", figures: [a], handling: "carry", ifRefused: "consult", destinationFigure: b } as const;

function humanProposal(figureId: string, name: string, description: string): ScriptedTurn {
  const text = `${description}を『${name}』と呼びましょう。`;
  return { human: [text], claims: [claim(text, "name", [figureId], "name_propose", { name })],
    plan: { naming: { figureId, move: "agree", name, mode: "full" } }, generated: generation(`『${name}』で決まりですね。`),
    check: turn => assertName(turn, figureId, name, "full") };
}

function aiProposalAcceptance(figureId: string, name: string, description: string, reply: string, echoedName?: string): readonly ScriptedTurn[] {
  const proposed = `この形を「${name}」と呼びませんか？`;
  const confirmed = `では「${name}」に決まりですね。`;
  return [{
    human: [description], claims: [claim(description, "contour", [figureId], "assert")],
    plan: { naming: { figureId, move: "may_propose" } }, generated: generation(proposed, { figure: figureId, name }),
    check(turn) {
      const { memory, publication, record } = published(turn);
      assert.equal(publication.text, proposed);
      assert.equal(record.generation.proposalRecorded, true);
      const pending = memory.common.names.find(entry => entry.figureId === figureId);
      assert.equal(pending?.status, "proposed_by_ai");
      assert.equal(pending.name, name);
      assert.equal(pending.proposalTurn, publication.turn);
    },
  }, {
    human: [reply], claims: [claim(reply, "name", [], "name_accept", { name: echoedName, answersPreviousAi: true })],
    plan: { naming: { figureId, move: "agree", name, mode: "full" } }, generated: generation(confirmed),
    check(turn) {
      const { ledger, publication, record, requests } = published(turn);
      assert.ok(record.plan?.naming.some(move => move.figureId === figureId && move.move === "agree" && move.name === name));
      const request = requests.find(call => call.phase === "generation");
      assert.ok(request);
      const { messages } = JSON.parse(request.body) as { messages: { role: string; content: string }[] };
      const data = messages.find(message => message.role === "user");
      assert.ok(data);
      assert.deepEqual(JSON.parse(data.content).今回の合意, [{ 図形: figureId, 呼び名: name, 合意の経緯: "合意" }]);
      assert.equal(publication.text, confirmed);
      assert.deepEqual(ledger?.[figureId], { status: "agreed", name });
      const entry = assertName(turn, figureId, name, "full");
      assert.equal(entry.proposalTurn, publication.turn - 2);
      assert.equal(entry.agreementTurn, publication.turn);
    },
  }];
}

const uncertainQuestion = "この形は、端が折れた札のように見えますか？";
const uncertainAnswer = "うーん、短い留め具にも見えます。";
const pendingHumanName = "帯のしるし";
const pendingHumanProposal = `この図形を「${pendingHumanName}」と呼ぶのはどうですか？`;
const askWhichFigure = "帯の先に三角が接する形のことですか？";

function offersPendingHumanProposal(turn: ReplayedTurn, proposalTurn: number) {
  const request = turn.requests.find(call => call.phase === "plan");
  assert.ok(request);
  const plan = JSON.parse(request.body) as { state: string; questions: Record<string, { choices: string[] }> };
  const { namingCandidates } = JSON.parse(plan.state) as { namingCandidates: { figureId: string; name: string; proposalTurn: number; proposedBy: string }[] };
  const index = namingCandidates.findIndex(entry => entry.figureId === a && entry.name === pendingHumanName &&
    entry.proposedBy === "human" && entry.proposalTurn === proposalTurn);
  return index >= 0 && plan.questions.naming_0.choices.includes(`agree_full_${index}_${proposalTurn}`);
}

function assertClosingInstruction(turn: ReplayedTurn, expected: RegExp) {
  const request = published(turn).requests.find(call => call.phase === "generation");
  assert.ok(request);
  const { messages } = JSON.parse(request.body) as { messages: { role: string; content: string }[] };
  const instruction = messages.find(message => message.role === "system" && message.content.startsWith("【終了の指示】"));
  assert.ok(instruction);
  assert.match(instruction.content, expected);
}

export const scenarios: readonly Scenario[] = [
  { id: "ordinary-question-and-answer", turns: [{
    human: [ordinaryQuestion], claims: [claim(ordinaryQuestion, "contour", [a], "ask")],
    generated: generation(rephrase), aiClaims: [claim(rephrase, "contour", [a], "assert")], aiAnswersQuestion: ordinaryQuestion,
    check(turn) {
      noTrouble(turn);
      const { memory } = published(turn);
      assert.equal(memory.qa.find(pair => pair.questionQuote === ordinaryQuestion)?.status, "open");
    },
  }, {
    human: ["輪郭が分かりました。"], claims: [claim("輪郭が分かりました。", "contour", [a], "acknowledge")],
    generated: generation("では、続けましょう。"), check(turn) {
      noTrouble(turn);
      const { memory, publication } = published(turn);
      const pair = memory.qa.find(entry => entry.questionQuote === ordinaryQuestion);
      assert.equal(pair?.status, "answered");
      assert.deepEqual(pair.answer, { turn: publication.turn - 2, quote: rephrase, polarity: "content" });
    },
  }] },
  { id: "difficulty-repaired-by-rephrasing", turns: [{
    human: [difficulty], claims: [claim(difficulty, "construal", [a], "assert")], humanSignals: ["difficulty"],
    plan: { trouble: { kind: "understanding_difficulty", figures: [a], handling: "repair_now", ifRefused: "consult" } },
    generated: generation(rephrase), check(turn) {
      const { record, publication } = published(turn);
      assert.equal(record.troubles[0]?.kind, "understanding_difficulty");
      assert.equal(record.plan?.troubles[0]?.handling, "repair_now");
      assert.equal(record.executed[0]?.handling, "repair_now");
      assert.equal(publication.text, rephrase);
      assert.doesNotMatch(publication.text, /[?？]/u);
    },
  }] },
  { id: "reinterpretation-and-identification", turns: [{
    human: [partnerLens], claims: [claim(partnerLens, "construal", [a], "construe")],
    uptake: turn => ({ status: "ok", updates: [{ figureId: a, noun: "旗", description: "三角が旗、細い帯が留め具に見える",
      fits: ["帯の端に三角が接する"], misfits: ["旗の縁が短い"], relation: "also_fits", triggerTurn: turn }], undecidable: [] }),
    generated: generation("三角が旗の部分ならこちらにもあります。細い帯と接する形です。"), check(turn) {
      const { record, memory, publication } = published(turn);
      assert.equal(record.uptake.updates[0]?.relation, "also_fits");
      assert.ok(memory.own.some(view => view.figureId === a && view.noun === "旗" && view.status === "partner_lens" && view.fits.length));
      assert.ok(memory.own.some(view => view.figureId === a && view.status === "current" && view.noun !== "旗"));
      assert.ok(memory.partner.some(entry => entry.quote === partnerLens));
      assert.match(publication.text, /こちらにもあります/u);
    },
  }] },
  { id: "existing-issue-none-resolves-with-linked-answer", integratedOnly: true, turns: [{
    human: [targetedDifficulty], claims: [targetedDifficultyClaim], humanSignals: ["difficulty"],
    plan: { trouble: { ...carry, handling: "repair_now" } },
    generated: generation(polarQuestion), aiClaims: [claim(polarQuestion, "part", [a], "ask")],
    check(turn) {
      const { record, memory } = published(turn);
      const opened = record.troubles.find(candidate => candidate.kind === "understanding_difficulty");
      assert.ok(opened);
      assert.equal(memory.common.issues.find(issue => issue.id === opened.id)?.state, "open");
    },
  }, {
    human: [yes], claims: [claim(yes, "part", [], "agree", { answersPreviousAi: true, answersChecked: "yes" })],
    generated: generation("帯の端と三角のつながりは同じですね。"),
    check(turn) {
      const { record, memory, publication } = published(turn);
      const old = record.troubles.find(candidate => candidate.issueId !== null && candidate.kind === "understanding_difficulty");
      assert.ok(old?.issueId);
      assert.ok(old.evidence.some(quote => quote.speaker === "human" && quote.turn === publication.turn - 1 && quote.quote === yes));
      assert.equal(record.plan?.troubles.find(move => move.source === old.id)?.handling, "none");
      assert.deepEqual(record.executed, []);
      assert.equal(memory.common.issues.find(issue => issue.id === old.issueId)?.state, "resolved");
    },
  }] },
  { id: "human-led-close-reaches-generation", integratedOnly: true, turns: [{
    human: ["ここで終わりにしてください。"], claims: [claim("ここで終わりにしてください。", "progress", [], "assert")],
    plan: { humanLead: "close" }, generated: generation("分かりました。ここまでにしましょう。"),
    check(turn) { assertClosingInstruction(turn, /相手の希望を短く受け止めて/u); },
  }] },
  { id: "ai-led-close-reaches-generation", integratedOnly: true, turns: [{
    human: [partnerLens], claims: [claim(partnerLens, "construal", [a], "construe")],
    plan: { close: true }, generated: generation("ここまでで終えてよいですか？"),
    check(turn) { assertClosingInstruction(turn, /終えてよいか、相手に尋ねて/u); },
  }] },
  { id: "short-polar-answer-reaches-plan", turns: [{
    human: ["細い帯がつながっている形です。"], claims: [claim("細い帯がつながっている形です。", "part", [a], "assert")],
    generated: generation(polarQuestion), aiClaims: [claim(polarQuestion, "part", [a], "ask")],
  }, {
    human: [yes], claims: [claim(yes, "part", [], "agree", { answersPreviousAi: true, answersChecked: "yes" })],
    generated: generation("帯の端と三角のつながりは同じですね。"), check(turn) {
      const { memory, publication } = published(turn);
      const qa = memory.qa.find(entry => entry.questionQuote === polarQuestion);
      assert.equal(qa?.status, "answered");
      assert.deepEqual(qa.figures, [a]);
      assert.deepEqual(qa.answer, { turn: publication.turn - 1, quote: yes, polarity: "yes" });
      assert.ok(turn.requests.some(call => call.phase === "plan" && call.body.includes("polarity") && call.body.includes(qa.id)),
        "the planning material includes the linked question and answer, not only the public transcript");
      assert.ok(!published(turn).record.troubles.some(t => t.kind === "insufficient_answer"));
    },
  }] },
  { id: "explicit-name-acceptance-survives", turns: [{
    human: [partnerLens], claims: [claim(partnerLens, "construal", [a], "construe")],
    plan: { naming: { figureId: a, move: "may_propose" } }, generated: generation(proposal, { figure: a, name: "細旗" }),
    check(turn) {
      const { memory, record } = published(turn);
      assert.equal(record.generation.proposalRecorded, true);
      assert.equal(memory.common.names.find(entry => entry.figureId === a)?.status, "proposed_by_ai");
    },
  }, {
    human: [acceptance], claims: [claim(acceptance, "name", [a], "name_accept", { name: "細旗", answersPreviousAi: true })],
    plan: { naming: { figureId: a, move: "agree", name: "細旗", mode: "full" } }, generated: generation("では『細旗』ですね。"),
    check(turn) { assertName(turn, a, "細旗", "full"); },
  }, {
    human: ["次の形に移りましょう。"], claims: [claim("次の形に移りましょう。", "progress", [], "assert")],
    generated: generation("はい。次は角が向き合う形にしましょう。"), check(turn) {
      const entry = assertName(turn, a, "細旗", "full");
      assert.equal(entry.proposalTurn, 2);
      assert.equal(entry.agreementTurn, published(turn).publication.turn - 2);
      assert.ok(published(turn).record.executed.every(item => !item.figures.includes(a)));
    },
  }] },
  { id: "human-name-proposal-survives-deferred-agreement", turns: [{
    ...humanProposal(a, "曲がり端", "帯の先がとがった形"),
    plan: { naming: { figureId: a, move: "may_propose" } },
    generated: generation("どの図形を指していますか？"),
    check(turn) {
      const { memory, publication } = published(turn);
      assert.deepEqual(memory.common.names, [{
        figureId: a, name: "曲がり端", status: "proposed_by_human", proposalTurn: publication.turn - 1,
        agreementTurn: null, mode: null, residualMismatch: null,
      }]);
    },
  }, {
    human: ["細い角がある方の図形です。"],
    claims: [claim("細い角がある方の図形です。", "referent", [a], "assert")],
    plan: { naming: { figureId: a, move: "agree", mode: "full", name: "曲がり端" } },
    generated: generation("では『曲がり端』にしましょう。"),
    check(turn) {
      assert.equal(published(turn).record.plan?.naming.find(move => move.figureId === a)?.evidenceTurn, 1);
      assert.equal(assertName(turn, a, "曲がり端", "full").proposalTurn, 1);
    },
  }, {
    ...humanProposal(a, "細旗", "帯の先がとがった形"),
    plan: {},
    generated: generation("二つの呼び方がありますね。"),
    check(turn) {
      assert.ok(published(turn).record.troubles.some(trouble => trouble.kind === "naming_conflict" && trouble.figures.includes(a)));
      assert.equal(assertName(turn, a, "曲がり端", "full").agreementTurn, 4);
    },
  }] },
  { id: "last-unnamed-figure-is-elimination", turns: [humanProposal(a, "細旗", "帯の先がとがった形"), humanProposal(b, "対の角", "角が向き合う形"), {
    human: ["残った図形を『三角の台』と呼びましょう。"],
    claims: [claim("残った図形を『三角の台』と呼びましょう。", "name", [b, c], "name_propose", { name: "三角の台" })],
    plan: { naming: { figureId: c, move: "agree", name: "三角の台", mode: "elimination" } },
    generated: generation("残りはそれですね。『三角の台』にしましょう。"), check(turn) {
      const observed = published(turn);
      assert.equal(observed.eliminationIdentified, c);
      noTrouble(turn);
      assert.equal(assertName(turn, c, "三角の台", "elimination").residualMismatch, null);
      assert.doesNotMatch(observed.publication.text, /[?？]/u);
    },
  }] },
  { id: "practical-agreement-keeps-mismatch", turns: [{
    human: [targetedDifficulty, "つながりは違って見えますが『紙留め』と呼びましょう。"], humanSignals: ["none", "mismatch"],
    claims: [targetedDifficultyClaim,
      claim("つながりは違って見えますが『紙留め』と呼びましょう。", "name", [a], "name_propose", { name: "紙留め" })],
    plan: { trouble: { kind: "explicit_mismatch", figures: [a], handling: "practical", ifRefused: "consult" },
      naming: { figureId: a, move: "agree", name: "紙留め", mode: "practical" } },
    generated: generation("つながりの見え方は違いますが、呼び名は『紙留め』にしましょう。"), check(turn) {
      const observed = published(turn);
      assert.ok(assertName(turn, a, "紙留め", "practical").residualMismatch);
      assert.equal(observed.record.executed[0]?.handling, "practical");
      assert.deepEqual(observed.record.intervention.replaced, []);
    },
  }] },
  { id: "unscoped-hold-intervention", turns: [{
    human: [difficulty], claims: [claim(difficulty, "construal", [], "assert")], humanSignals: ["difficulty"], plan: { trouble: hold },
    generated: generation({ "bypass-enabled": "説明の輪郭がまだ重ならない感じですね。", "repair-first": rephrase }),
    check: turn => checkIntervention(turn, hold),
  }] },
  { id: "scoped-carry-intervention", turns: [{
    human: [targetedDifficulty], claims: [targetedDifficultyClaim], humanSignals: ["difficulty"], plan: { trouble: carry },
    generated: generation({ "bypass-enabled": "つながりの話はあとで戻って、角が向き合う形を見ましょう。", "repair-first": "つながりをもう少し比べるか、違う探し方にするか、どちらがよさそうですか？" }),
    check: turn => checkIntervention(turn, carry),
  }] },
  { id: "human-led-transition-with-an-open-issue", turns: [{
    human: [targetedDifficulty, "そのつながりはあとで見たいです。角が向き合う形に移りましょう。"], humanSignals: ["difficulty", "none"],
    claims: [targetedDifficultyClaim, claim("そのつながりはあとで見たいです。角が向き合う形に移りましょう。", "progress", [b], "defer")],
    plan: { trouble: carry, humanLead: "move_on" },
    generated: generation("分かりました。角が向き合う形を見ましょう。"), check(turn) {
      const { memory, record, publication } = published(turn);
      assert.deepEqual(record.intervention.replaced, []);
      assert.equal(record.plan?.humanLead, "move_on");
      const carried = record.executed.find(entry => entry.handling === "carry");
      assert.ok(carried?.humanLed);
      assert.deepEqual(carried.figures, [a]);
      assert.equal(carried.destination?.figureId, b);
      assert.deepEqual(record.intervention.humanLedKept, [carried.source]);
      assert.ok(memory.common.issues.some(issue => issue.figures.includes(a) && issue.state !== "resolved"));
      assert.match(publication.text, /角が向き合う形/u);
    },
  }] },
  { id: "prestage-failures-continue", turns: [{
    human: [partnerLens], claims: [claim(partnerLens, "construal", [a], "construe")],
    uptake: () => "{invalid", generated: generation(rephrase), check(turn) {
      const { record, memory } = published(turn);
      assert.equal(record.uptake.status, "failed");
      assert.ok(memory.own.every(view => view.source === "initial_memo"));
      assert.equal(record.planEvidence.status, "ok");
    },
  }, {
    human: ["帯の先の切り込みまで見分けられますか？"], claims: [claim("帯の先の切り込みまで見分けられますか？", "part", [a], "ask")],
    uptake: () => ({ status: "ok", updates: [], undecidable: [{ figureId: a, point: "帯の先の切り込み" }] }),
    reobservation: "fail", generated: generation("帯は見えますが、先の切り込みは見分けられません。"), check(turn) {
      const { record, memory } = published(turn);
      assert.equal(record.reobservationNeed.needed, true);
      assert.equal(record.reobservation.status, "failed");
      assert.equal(turn.requests.filter(call => call.phase === "observation_targeted").length, 1);
      assert.ok(memory.own.every(view => view.source === "initial_memo"));
      assert.equal(record.planEvidence.status, "ok");
    },
  }] },
  { id: "planning-failure-does-not-generate", turns: [{
    human: [difficulty], claims: [claim(difficulty, "construal", [], "assert")], humanSignals: ["difficulty"], plan: { failed: true },
    check: turn => assert.equal(turn.status, "decision_failed"),
  }] },
  { id: "audit-f1-unknown-answer-is-committed-and-stays-open", integratedOnly: true, turns: [{
    human: ["細い帯の先に角が出ている形です。"], claims: [claim("細い帯の先に角が出ている形です。", "contour", [a], "assert")],
    generated: generation(uncertainQuestion), aiClaims: [claim(uncertainQuestion, "construal", [a], "ask")],
    check(turn) {
      assert.equal(published(turn).publication.text, uncertainQuestion);
      assert.equal(turn.requests.filter(call => call.phase === "generation").length, 1);
    },
  }, {
    human: [uncertainAnswer], claims: [claim(uncertainAnswer, "construal", [a], "construe", { answersPreviousAi: true, answersChecked: "unknown" })],
    generated: generation("留め具にも見えるんですね。こちらでは細い帯の先が折れています。"),
    check(turn) {
      const { memory, publication } = published(turn);
      const pair = memory.qa.find(entry => entry.questionQuote === uncertainQuestion);
      assert.equal(pair?.status, "open");
      assert.deepEqual(pair.figures, [a]);
      assert.deepEqual(pair.answer, { turn: publication.turn - 1, quote: uncertainAnswer, polarity: "unknown" });
      assert.equal(turn.requests.filter(call => call.phase === "generation").length, 1);
    },
  }] },
  { id: "audit-f2-unaccepted-human-proposal-remains-offered", integratedOnly: true, turns: [{
      human: [pendingHumanProposal], claims: [claim(pendingHumanProposal, "name", [a], "name_propose", { name: pendingHumanName })],
      generated: generation(askWhichFigure), aiClaims: [claim(askWhichFigure, "part", [a], "ask")],
      check(turn) {
        const { publication, record } = published(turn);
        assert.equal(offersPendingHumanProposal(turn, publication.turn - 1), true);
        assert.equal(record.plan?.naming.find(move => move.figureId === a)?.move, "none");
      },
    }, {
      human: ["はい、その形のことです。"], claims: [claim("はい、その形のことです。", "part", [a], "agree", { answersPreviousAi: true, answersChecked: "yes" })],
      generated: generation("帯と三角が接する形ですね。"),
      check(turn) {
        const { memory, publication } = published(turn);
        const proposalTurn = publication.turn - 3;
        const offer = offersPendingHumanProposal(turn, proposalTurn);
        const kept = memory.common.names.find(entry => entry.figureId === a);
        assert.deepEqual({ offer, status: kept?.status, name: kept?.name, proposalTurn: kept?.proposalTurn },
          { offer: true, status: "proposed_by_human", name: pendingHumanName, proposalTurn });
      },
    }] },
  { id: "audit-f3-ai-name-accepted-with-and-without-an-echo", integratedOnly: true, turns: [
    ...aiProposalAcceptance(a, "折れ札", "細い帯の先が折れて見えます。", "いいですね！"),
    ...aiProposalAcceptance(b, "曲がり端", "二つの角が向き合う形もあります。", "曲がり端でいいですね！", "曲がり端"),
  ] },
];
