import assert from "node:assert/strict";
import test from "node:test";
import { V28_MEMORY_VERSION } from "../dialogue-model/runtime/v26/contract.ts";
import type { LocalIssue, NamingMove, PartnerClaimInput, PlanTransport, PublicTurn, QuestionAnswer, RequestPlan,
  UnresolvedClaim, V26Memory, V26Runtime } from "../dialogue-model/runtime/v26/contract.ts";
import { applyTurnOutcome, createV26Memory, validateV26Memory } from "../dialogue-model/runtime/v26/memory.ts";
import { gateUnifiedNamingMoves } from "../dialogue-model/runtime/v26/naming-gate.ts";
import type { V26PrivateState } from "../dialogue-model/runtime/v26/state.ts";
import { buildTroubleCandidates } from "../dialogue-model/runtime/v26/troubles.ts";
import { claim, generation, observationMemo, slots } from "./support/v26-scenarios/fixtures.ts";
import type { ScriptedTurn } from "./support/v26-scenarios/fixtures.ts";
import { replayScenario } from "./support/v26-scenarios/replay.ts";
import type { ReplayAdapter, ReplayedTurn } from "./support/v26-scenarios/replay.ts";
import { roleHistoryAdapter, unifiedJudgmentAdapter } from "./support/v26-scenarios/role-history.ts";
import { assertPairedRequests } from "./support/v26-scenarios/transport.ts";
import type { ReplayTransport } from "./support/v26-scenarios/transport.ts";

const [a, b, c] = slots;
type PlanQuestions = Parameters<PlanTransport["choose"]>[0]["questions"];
type Material = Pick<Parameters<RequestPlan>[1], "openIssues" | "publicTurns" | "troubles" | "namingCandidates" | "namedIssues">;
type Step = ScriptedTurn & {
  choose?: (state: Material) => Record<string, string>;
  savedUnresolvedName?: Readonly<{ name: string; quote: string }>;
};

// Write only scripted provider responses here. The adapter still runs the production turn and deferred extraction.
function scriptedAdapter(base: ReplayAdapter): ReplayAdapter {
  const transports = new WeakMap<V26Runtime, ReplayTransport>();
  return {
    ...base,
    createRuntime(input) {
      const { transport } = input;
      const runtime = base.createRuntime({ ...input, transport: {
        ...transport,
        send<T>(provider: "terra" | "jev", phase: string, body: string, reply: () => T | Promise<T>) {
          if (phase !== "plan") return transport.send(provider, phase, body, reply);
          return transport.send(provider, phase, body, () => {
            const wire = JSON.parse(body) as { state: string; questions: PlanQuestions };
            const scripted = (transport.currentScript() as Step).choose?.(JSON.parse(wire.state) as Material) ?? {};
            for (const key of Object.keys(scripted)) assert.ok(Object.hasOwn(wire.questions, key), `missing question ${key}`);
            const scores = Object.fromEntries(Object.entries(wire.questions).map(([key, { choices }]) => {
              const fallback = choices.includes("none") ? "none" : choices.includes("keep") ? "keep" : choices[0];
              const picked = scripted[key] ?? fallback;
              assert.ok(choices.includes(picked), `missing choice ${key}/${picked}`);
              return [key, Object.fromEntries(choices.map(choice => [choice, Number(choice === picked)]))];
            }));
            return { scores, model: "synthetic-jev", choices: null } as T;
          });
        },
      } });
      transports.set(runtime, transport);
      return runtime;
    },
    async afterPublication(runtime, raw, events) {
      const state = await base.afterPublication!(runtime, raw, events) as V26PrivateState;
      const saved = (transports.get(runtime)!.currentScript() as Step).savedUnresolvedName;
      if (!saved || state.memory.version !== V28_MEMORY_VERSION) return state;
      // Use an existing public quote to exercise restoration of a previously saved unresolved entry.
      // WP-B independently tests creating these records from the live extraction path.
      const source = events.find(event => event.speaker === "human" && event.text.includes(saved.quote));
      assert.ok(source);
      const entry: UnresolvedClaim = { turn: source.seq, quote: saved.quote, targets: [a], name: saved.name, act: "unknown",
        aspect: "name", classifierRespondsToTurn: null, extractedRespondsToTurn: null, answersChecked: null, reason: "unknown_act" };
      return { ...state, memory: { ...state.memory, unresolvedClaims: [entry] } };
    },
  };
}

function published(turn: ReplayedTurn) {
  assert.equal(turn.status, "published");
  return turn;
}

function planWire(turn: ReplayedTurn) {
  const request = published(turn).requests.find(call => call.phase === "plan");
  assert.ok(request);
  const { state, questions } = JSON.parse(request.body) as { state: string; questions: PlanQuestions };
  return { state: JSON.parse(state) as Material, questions };
}

async function run(turns: Step[], base = unifiedJudgmentAdapter) {
  const paired = await replayScenario({ id: "v28-naming-and-issues", turns }, scriptedAdapter(base), {
    assertPair(pair) {
      assertPairedRequests(pair["bypass-enabled"].requests, pair["repair-first"].requests, false);
    },
  });
  return paired.map(pair => published(pair["bypass-enabled"]));
}

function agree(figureId: string, name: string, proposer?: "human" | "ai") {
  return (state: Material) => {
    const index = state.namingCandidates.findIndex(candidate => candidate.figureId === figureId && candidate.name === name &&
      (proposer === undefined || candidate.proposedBy === proposer));
    assert.ok(index >= 0, `naming candidate ${figureId}/${name}/${proposer ?? "either"}`);
    const candidate = state.namingCandidates[index];
    const evidenceTurn = candidate.proposedBy === "human" ? candidate.proposalTurn : state.publicTurns.at(-1)!.turn;
    return { [`naming_${slots.indexOf(figureId as typeof slots[number])}`]: `agree_full_${index}_${evidenceTurn}` };
  };
}

const quiet: Step = { human: ["別のところを見ています。"], claims: [], generated: generation("こちらも見ています。") };
const wrongProposition = "端には角が二つあります。";
const proposed = (figureId: typeof slots[number], name: string): Step => ({
  ...quiet, choose: () => ({ [`naming_${slots.indexOf(figureId)}`]: "may_propose" }),
  generated: generation(`「${name}」はどうですか。${wrongProposition}`, { figure: figureId, name }),
  aiClaims: [claim(wrongProposition, "contour", [figureId], "assert")],
});

const partnerName = (name: string): Step => {
  const text = `「${name}」と呼びたいです。`;
  return { human: [text], claims: [claim(text, "name", [a], "name_propose", { name })],
    choose: agree(a, name, "human"), generated: generation(`「${name}」で進めます。`) };
};

test("v28 records three Jev agreements despite a wrong classification antecedent and closes with all figures named", async () => {
  const names = ["小舟", "封筒", "灯台"];
  const script = slots.flatMap((figureId, index): Step[] => {
    const accept = "その呼び方で進めましょう。";
    return [proposed(figureId, names[index]), {
      human: [accept],
      claims: [claim(accept, "name", [figureId], "name_accept", {
        answersPreviousAi: true, antecedentProposition: wrongProposition, answersChecked: "no",
      })],
      choose: state => ({ ...agree(figureId, names[index], "ai")(state), ...(figureId === c ? { close: "close" } : {}) }),
      generated: generation("その呼び方にしましょう。"),
    }];
  });
  const turns = await run(script);
  for (const [index, name] of names.entries()) {
    const { record } = turns[index * 2 + 1];
    assert.equal(record.plan?.naming[index].proposedBy, "ai");
    assert.deepEqual(record.namingGate?.map(({ result, reason }) => ({ result, reason })), [{ result: "confirmed", reason: null }]);
  }
  const closing = turns.at(-1)!;
  assert.deepEqual(slots.map(slot => closing.ledger?.[slot]), names.map(name => ({ status: "agreed", name })));
  const closeRequest = closing.requests.find(request => request.phase === "generation")?.body;
  assert.ok(closeRequest);
  assert.ok(closeRequest.includes("終了"));
  assert.ok(!closeRequest.includes("名前が決まっていない図形が残っていることを短く伝えてください。"));
});

test("v28 keeps the partner as the proposer when the AI restates the normalized name", async () => {
  const first: Step = { ...partnerName("Ａ旗"), choose: () => ({ naming_0: "may_propose" }),
    generated: generation("「A旗」でどうですか。", { figure: a, name: "A旗" }) };
  const next: Step = { ...quiet, human: ["その名前でよいです。"], choose: agree(a, "Ａ旗", "human") };
  const [restated, confirmed] = await run([first, next]);
  assert.deepEqual(restated.memory.common.names.map(({ name, status, proposalTurn }) => ({ name, status, proposalTurn })),
    [{ name: "Ａ旗", status: "proposed_by_human", proposalTurn: 1 }]);
  assert.equal(confirmed.memory.common.names[0].proposalTurn, 1);
  assert.equal(confirmed.ledger?.[a].status, "agreed");
  const [legacy] = await run([first], roleHistoryAdapter);
  assert.equal(legacy.memory.common.names[0].status, "proposed_by_ai");
  assert.equal(legacy.record.namingGate, undefined);
  assert.equal(legacy.record.plan?.parentCoverage, undefined);
  assert.equal(planWire(legacy).state.namedIssues, undefined);
});

test("the selected source identifies two proposals with the same figure and name", async () => {
  for (const [proposer, proposalTurn] of [["ai", 2], ["human", 3]] as const) {
    const [initial, decided] = await run([proposed(a, "小舟"), { ...partnerName("小舟"), choose: agree(a, "小舟", proposer) }]);
    assert.equal(initial.ledger?.[a].status, "unassigned");
    assert.deepEqual(planWire(decided).state.namingCandidates.map(candidate => candidate.proposedBy), ["ai", "human"]);
    assert.equal(decided.record.plan?.naming[0].proposedBy, proposer);
    assert.equal(decided.record.plan?.naming[0].proposalTurn, proposalTurn);
    assert.equal(decided.memory.common.names[0].proposalTurn, proposalTurn);
  }
});

test("v28 lets Jev decide whether a backchannel, negation, or other-figure acceptance agrees", async () => {
  for (const [text, claims] of [
    ["うん。", []],
    ["それは違います。", [claim("それは違います。", "name", [a], "name_reject")]],
    ["その呼び方でいきます。", [claim("その呼び方でいきます。", "name", [b], "name_accept", { answersPreviousAi: true })]],
  ] as const) {
    const reply: Step = { ...quiet, human: [text], claims };
    const [, withheld] = await run([proposed(a, "小舟"), reply]);
    assert.equal(withheld.memory.common.names[0].status, "proposed_by_ai");
    assert.deepEqual(withheld.record.namingGate, []);
    assert.deepEqual(slots.map(slot => withheld.ledger?.[slot].status), ["unassigned", "unassigned", "unassigned"]);
    if (claims[0]?.extraction.targets.includes(b)) continue;
    const [, agreed] = await run([proposed(a, "小舟"), { ...reply, choose: agree(a, "小舟", "ai") }]);
    assert.equal(agreed.ledger?.[a].status, "agreed");
  }
});

test("an unresolved name becomes a formal candidate but enters common ground only on Jev's agreement", async () => {
  const quote = "「小舟」と呼ぶのはどうですか。";
  const first: Step = { ...quiet, human: [quote], claims: [claim(quote, "name", [a], "unknown", { name: "小舟" })],
    savedUnresolvedName: { name: "小舟", quote } };
  const [legacyFirst, legacyNext] = await run([first, quiet], roleHistoryAdapter);
  assert.deepEqual(planWire(legacyFirst).questions.naming_0.choices, ["none", "may_propose"]);
  assert.deepEqual(planWire(legacyNext).questions.naming_0.choices, ["none", "may_propose"]);
  const [, withheld] = await run([first, quiet]);
  assert.ok(planWire(withheld).questions.naming_0.choices.includes("agree_full_0_1"));
  assert.deepEqual(withheld.memory.common.names, []);
  assert.equal(withheld.ledger?.[a].status, "unassigned");
  const [, agreed] = await run([first, { ...quiet, choose: agree(a, "小舟", "human") }]);
  assert.equal(agreed.ledger?.[a].status, "agreed");
  const [, , , dropped] = await run([first, { ...quiet, choose: agree(a, "小舟", "human") },
    { ...quiet, choose: state => ({ naming_0: `retract_${state.publicTurns.at(-1)!.turn}` }) },
    { ...quiet, choose: agree(a, "小舟", "human") }]);
  assert.equal(dropped.memory.common.names[0].status, "withdrawn");
  assert.deepEqual(dropped.record.namingGate?.map(({ result, reason }) => ({ result, reason })),
    [{ result: "dropped", reason: "withdrawn_evidence_before_ai_turn" }]);
});

function difficulty(targets: string[], point = "上の端が分かりにくいです。"): Step {
  return { human: [point], claims: [claim(point, "contour", targets, "assert")], humanSignals: ["difficulty"],
    choose: () => ({ handling_0: "repair_now" }), generated: generation("横から見ると端が細いです。") };
}

test("an unresolved partner proposal stays a separate source beside the AI's later proposal of the same name", async () => {
  // The partner proposes the name for A, but the local classification alone is unknown, so the reading is only unresolved evidence.
  // The AI then proposes the same name and the partner accepts. Jev must still be able to choose the partner's proposal as the source.
  const text = "「小舟」と呼びたいです。";
  const unresolvedProposal: Step = { human: [text], claims: [claim(text, "name", [a], "unknown", { name: "小舟" })],
    choose: () => ({ naming_0: "may_propose" }), generated: generation("「小舟」はどうですか。", { figure: a, name: "小舟" }) };
  const acceptance: Step = { human: ["それでいいです。"], claims: [claim("それでいいです。", "name", [a], "name_accept", { answersPreviousAi: true })],
    choose: agree(a, "小舟", "human"), generated: generation("「小舟」で決まりですね。") };
  const [first, second] = await run([unresolvedProposal, acceptance]);
  assert.ok(first.memory.unresolvedClaims?.some(entry => entry.quote === text && entry.name === "小舟" && entry.reason === "unknown_act"));
  const offered = planWire(second).state.namingCandidates.filter(candidate => candidate.figureId === a && candidate.name === "小舟");
  assert.deepEqual(offered.map(({ proposedBy, proposalTurn }) => ({ proposedBy, proposalTurn })).sort((x, y) => x.proposalTurn - y.proposalTurn),
    [{ proposedBy: "human", proposalTurn: 1 }, { proposedBy: "ai", proposalTurn: 2 }]);
  const entry = second.memory.common.names.find(name => name.figureId === a);
  assert.equal(entry?.status, "agreed");
  assert.equal(entry.proposalTurn, 1, "Jev chose the partner's proposal as the source");
});

test("a partner who withdraws the agreed name and proposes another in the same turn can agree on the new name", async () => {
  const replace = "「小舟」は取り消します。「帆船」にしましょう。";
  const withdrawal: Step = { human: [replace], claims: [claim(replace, "name", [a], "name_propose", { name: "帆船" })],
    choose: () => ({ naming_0: "retract_3" }), generated: generation("はい、新しいほうにしましょう。") };
  const confirmation: Step = { human: ["はい、新しいほうで決まりです。"], claims: [],
    choose: agree(a, "帆船", "human"), generated: generation("「帆船」で決まりですね。") };
  const [agreed, withdrawn, renamed] = await run([partnerName("小舟"), withdrawal, confirmation]);
  assert.equal(agreed.memory.common.names.find(entry => entry.figureId === a)?.status, "agreed");
  // The retraction applies, and the new verified proposal of the same turn stays the partner's pending proposal.
  assert.deepEqual(withdrawn.memory.common.names.find(entry => entry.figureId === a),
    { figureId: a, name: "帆船", status: "proposed_by_human", proposalTurn: 3, agreementTurn: null, mode: null, residualMismatch: null });
  assert.notEqual(withdrawn.ledger?.[a]?.status, "agreed");
  const entry = renamed.memory.common.names.find(name => name.figureId === a);
  assert.equal(entry?.status, "agreed");
  assert.equal(entry.name, "帆船");
  assert.equal(entry.proposalTurn, 3);
  assert.deepEqual(renamed.ledger?.[a], { status: "agreed", name: "帆船" });
});

test("a new name with an unresolved classification in the withdrawing turn can still be agreed by Jev", async () => {
  const replace = "「小舟」は取り消します。「帆船」にしましょう。";
  const withdrawal: Step = { human: [replace], claims: [claim(replace, "name", [a], "unknown", { name: "帆船" })],
    choose: () => ({ naming_0: "retract_3" }), generated: generation("はい、新しいほうにしましょう。") };
  const confirmation: Step = { human: ["はい、新しいほうで決まりです。"], claims: [],
    choose: agree(a, "帆船", "human"), generated: generation("「帆船」で決まりですね。") };
  const [, withdrawn, renamed] = await run([partnerName("小舟"), withdrawal, confirmation]);
  // The unresolved reading stays out of common ground until Jev agrees; the withdrawn agreement does not block the new name.
  assert.equal(withdrawn.memory.common.names.find(entry => entry.figureId === a)?.status, "withdrawn");
  assert.ok(withdrawn.memory.unresolvedClaims?.some(entry => entry.quote === replace && entry.name === "帆船"));
  const entry = renamed.memory.common.names.find(name => name.figureId === a);
  assert.equal(entry?.status, "agreed");
  assert.equal(entry.name, "帆船");
  assert.equal(entry.proposalTurn, 3);
  assert.deepEqual(renamed.record.namingGate?.map(({ result, reason }) => ({ result, reason })), [{ result: "confirmed", reason: null }]);
});

test("after a withdrawal the gate keeps a new evidence turn for the same name and blocks names from before the agreement", () => {
  const memory: V26Memory = { ...createV26Memory({ slots, observationMemo, version: V28_MEMORY_VERSION }),
    common: { issues: [], currentFigure: null, names: [{ figureId: a, name: "小舟", status: "withdrawn", proposalTurn: 1, agreementTurn: 2,
      mode: "full", residualMismatch: null }] } };
  const turns: PublicTurn[] = [{ turn: 1, speaker: "human", text: "「帆船」か「小舟」にしましょう。" },
    { turn: 2, speaker: "ai", text: "「小舟」で決まりですね。" }, { turn: 3, speaker: "human", text: "「小舟」は取り消して「帆船」にします。" },
    { turn: 4, speaker: "ai", text: "取り下げます。" }, { turn: 5, speaker: "human", text: "どうしましょう。" }];
  const agreeOn = (name: string, turn: number): NamingMove =>
    ({ figureId: a, move: "agree", name, evidenceTurn: turn, mode: "full", proposalTurn: turn, proposedBy: "human" });
  const offered = [1, 3].flatMap(turn => ["帆船", "小舟"].map(name => ({ figureId: a, name, proposalTurn: turn, proposedBy: "human" as const })));
  const result = gateUnifiedNamingMoves(memory, [agreeOn("帆船", 1), agreeOn("小舟", 3), agreeOn("帆船", 3)], turns, 6, offered);
  assert.deepEqual(result.decisions.map(row => row.reason), ["evidence_before_withdrawn_agreement", "withdrawn_evidence_before_ai_turn", null]);
  assert.deepEqual(result.confirmed.map(move => [move.name, move.evidenceTurn]), [["帆船", 3]]);
});

test("a withdrawal without a new name revives no earlier proposal", async () => {
  const withdraw = "やっぱり「小舟」は取り消します。";
  const withdrawal: Step = { human: [withdraw], claims: [claim(withdraw, "name", [a], "name_reject", { answersPreviousAi: true })],
    choose: () => ({ naming_0: "retract_3" }), generated: generation("わかりました、取り下げます。") };
  const [, withdrawn] = await run([partnerName("小舟"), withdrawal]);
  assert.equal(withdrawn.memory.common.names.find(entry => entry.figureId === a)?.status, "withdrawn");
});

test("v28 offers a revisit only after a turn away, with the recorded handling and open question or hold", async () => {
  const q = "先は細いですか。";
  const ask = { ...difficulty([a]), generated: generation(q), aiClaims: [claim(q, "question", [a], "ask")] };
  const held = { ...difficulty([a]), choose: () => ({ handling_0: "hold", human_request_0: "hold_1" }) };
  const explained = difficulty([a]);
  for (const [first, action] of [[ask, "repair_now"], [held, "human_led_hold"], [explained, null]] as const) {
    const [initial, immediate, later] = await run([first, quiet, quiet]);
    const issue = initial.memory.common.issues[0];
    assert.ok(issue);
    assert.deepEqual(planWire(immediate).state.openIssues, []);
    assert.deepEqual(planWire(later).state.openIssues.map(row => ({ id: row.id, tried: row.tried })),
      action ? [{ id: issue.id, tried: [{ turn: 2, what: action, answered: false }] }] : []);
  }
  const answer = "先は細く見えます。";
  const [, answered, , later] = await run([ask, {
    ...quiet, human: [answer],
    claims: [claim(answer, "contour", [a], "assert", { answersPreviousAi: true, antecedentProposition: q, answersChecked: "yes" })],
    choose: () => ({ handling_0: "repair_now" }),
  }, quiet, quiet]);
  assert.equal(answered.memory.qa[0].status, "answered");
  assert.equal(answered.memory.common.issues[0].state, "open");
  assert.deepEqual(planWire(later).state.openIssues, []);
});

test("v28 coverage is independent of issue state and follows agreement, withdrawal, and keep", async () => {
  const first = difficulty([a], "先端の細さが分かりません。");
  const second = difficulty([a, b], "二つの角の位置が分かりません。");
  const initial: Step = { ...first, human: [...first.human, ...second.human], claims: [...first.claims, ...second.claims],
    humanSignals: ["difficulty", "difficulty"], choose: () => ({ handling_0: "repair_now", handling_1: "repair_now" }) };
  const covered: Step = { ...quiet, choose: () => ({ parent_coverage_0: "covered" }) };
  const retract: Step = { ...quiet, human: ["先ほどの名前は取り下げましょう。"],
    choose: state => ({ naming_0: `retract_${state.publicTurns.at(-1)!.turn}` }) };
  const turns = await run([initial, partnerName("小舟"), covered, quiet, retract, partnerName("船"), quiet, quiet]);
  const [scoped, shared] = turns[0].memory.common.issues;
  assert.deepEqual(scoped.figures, [a]);
  assert.deepEqual(shared.figures, [a, b]);
  const offer = planWire(turns[2]);
  assert.deepEqual(offer.questions.parent_coverage_0.choices, ["covered", "keep"]);
  assert.match(offer.questions.parent_coverage_0.prompt, /namedIssues\[0\]/u);
  assert.deepEqual(offer.state.namedIssues?.map(row => [row.id, row.parents]), [[scoped.id, [{ figureId: a, name: "小舟" }]]]);
  const issue = (index: number) => turns[index].memory.common.issues.find(row => row.id === scoped.id)!;
  assert.equal(issue(2).state, "open");
  assert.deepEqual(issue(2).parentCoverage, { decision: "covered", turn: turns[2].publication.turn,
    parents: [{ figureId: a, name: "小舟", agreementTurn: turns[1].publication.turn }] });
  assert.deepEqual(planWire(turns[3]).state.openIssues, []);
  assert.deepEqual(planWire(turns[3]).state.namedIssues, []);
  assert.equal(issue(4).parentCoverage, null);
  assert.equal(issue(4).state, "open");
  assert.equal(planWire(turns[6]).state.namedIssues?.[0].id, scoped.id);
  assert.equal(issue(6).parentCoverage?.decision, "keep");
  assert.equal(planWire(turns[7]).state.openIssues[0].id, scoped.id);
  assert.deepEqual(planWire(turns[7]).state.openIssues[0].tried, scoped.tried);
});

test("v28 keeps all agreed figure targets and reprocesses an issue that was covered", () => {
  const issue: LocalIssue = { id: "issue-a", kind: "understanding_difficulty", figures: [a], point: "端",
    sourceTurn: 1, evidence: [{ turn: 1, speaker: "human", quote: "細い端が分かりません。" }], state: "open",
    tried: [{ turn: 2, what: "repair_now", answered: false }], parentCoverage: { decision: "covered", turn: 4,
      parents: [{ figureId: a, name: "小舟", agreementTurn: 4 }] } };
  const name = { figureId: a, name: "小舟", status: "agreed", proposalTurn: 3,
    agreementTurn: 4, mode: "full", residualMismatch: null } as const;
  const memory: V26Memory = { ...createV26Memory({ slots, observationMemo, version: V28_MEMORY_VERSION }),
    common: { names: [name], issues: [issue], currentFigure: a } };
  const publicTurns: PublicTurn[] = [
    { turn: 1, speaker: "human", text: "細い端が分かりません。" }, { turn: 2, speaker: "ai", text: "端は細いです。" },
    { turn: 3, speaker: "human", text: "「小舟」と呼びましょう。" }, { turn: 4, speaker: "ai", text: "「小舟」にしましょう。" },
    { turn: 5, speaker: "human", text: "細い端をもう一度教えてください。" },
  ];
  const linked: PartnerClaimInput = {
    turn: 5, speaker: "human", quote: publicTurns[4].text, act: "ask", aspect: "question",
    targets: [a], name: null, answersTurn: null, issueId: issue.id,
  };
  const signals = [{ turn: 5, status: "ok", signal: "difficulty", scores: null }] as const;
  const base = { memory, publicTurns, agreedNames: { [a]: "小舟" }, slots, latestTurn: 5, signals, qa: [] };
  const { candidates } = buildTroubleCandidates({ ...base, claims: [linked] });
  assert.equal(candidates[0].issueId, issue.id);
  assert.deepEqual(candidates[0].figures, [a]);
  const fresh = buildTroubleCandidates({ ...base, claims: [{ ...linked, issueId: null }] }).candidates;
  assert.deepEqual(fresh[0].figures, [a]);
  const text = "細い先から説明します。";
  const updated = applyTurnOutcome(memory, { aiTurn: 6, publicTurns: [...publicTurns, { turn: 6, speaker: "ai", text }],
    publishedText: text, proposal: null, proposalRecorded: false, naming: [], troubles: candidates,
    resolvedIssueIds: [], executed: [{ source: candidates[0].id, handling: "repair_now", figures: [a], point: "端",
      evidence: candidates[0].evidence, destination: null, name: null, humanLed: false }], statedConstrualIds: [], currentFigure: a,
    parentCoverage: { slots, decisions: [] } });
  assert.equal(updated.common.issues[0].parentCoverage, null);
  assert.equal(updated.common.issues[0].state, "open");
  assert.equal(updated.common.issues[0].tried.at(-1)?.turn, 6);
  validateV26Memory(updated, slots, V28_MEMORY_VERSION);
});

test("v28 keeps identity and insufficient-answer candidates alongside elimination", () => {
  const publicTurns: PublicTurn[] = [{ turn: 1, speaker: "ai", text: "残りの形ですか。" },
    { turn: 2, speaker: "human", text: "輪郭は長いです。どれの話ですか。" }];
  const shape: PartnerClaimInput = { turn: 2, speaker: "human", quote: "輪郭は長いです。", act: "assert", aspect: "contour",
    targets: [a, c], name: null, answersTurn: 1, answersChecked: "no" };
  const ask: PartnerClaimInput = { turn: 1, speaker: "ai", quote: publicTurns[0].text, act: "ask", aspect: "referent",
    targets: [a, c], name: null, answersTurn: null };
  const question: QuestionAnswer = { id: "q:1:1", askedBy: "ai", questionTurn: 1, questionQuote: ask.quote,
    figures: [a, c], issueId: null, status: "open", answer: null };
  const claims = [ask, shape, { ...shape, quote: "どれの話ですか。", targets: [c], act: "ask" as const, answersTurn: null }];
  const args = { claims, qa: [question], publicTurns, slots, latestTurn: 2, agreedNames: { [a]: "舟", [b]: "旗" },
    signals: [{ turn: 2, status: "ok", signal: "unidentified", scores: null }] as const };
  const legacy = buildTroubleCandidates({ ...args, memory: createV26Memory({ slots, observationMemo }) });
  const v28 = buildTroubleCandidates({ ...args, memory: createV26Memory({ slots, observationMemo, version: V28_MEMORY_VERSION }) });
  assert.equal(legacy.eliminationIdentified, c);
  assert.equal(v28.eliminationIdentified, c);
  assert.ok(!legacy.candidates.some(candidate => candidate.kind === "unidentified_referent"));
  assert.deepEqual(v28.candidates.find(candidate => candidate.kind === "unidentified_referent")?.figures, [a, c]);
  const withoutSignal = { ...args, claims: [ask, shape], signals: [] };
  const withIdentityAnswer = { ...question, answer: { turn: 2, quote: shape.quote, polarity: "unknown" as const } };
  const legacyPartial = buildTroubleCandidates({ ...withoutSignal, qa: [withIdentityAnswer], memory: createV26Memory({ slots, observationMemo }) });
  const v28Partial = buildTroubleCandidates({ ...withoutSignal, qa: [withIdentityAnswer],
    memory: createV26Memory({ slots, observationMemo, version: V28_MEMORY_VERSION }) });
  assert.ok(!legacyPartial.candidates.some(candidate => candidate.kind === "insufficient_answer"));
  assert.deepEqual(v28Partial.candidates.find(candidate => candidate.kind === "insufficient_answer")?.figures, [a, c]);
  const allNamed = { ...withoutSignal, claims: [{ ...ask, targets: [a] }, { ...shape, targets: [a] }],
    qa: [{ ...withIdentityAnswer, figures: [a] }] };
  const oldNamed = buildTroubleCandidates({ ...allNamed, memory: createV26Memory({ slots, observationMemo }) });
  const v28Named = buildTroubleCandidates({ ...allNamed, memory: createV26Memory({ slots, observationMemo, version: V28_MEMORY_VERSION }) });
  assert.ok(!oldNamed.candidates.some(candidate => candidate.kind === "insufficient_answer"));
  assert.deepEqual(v28Named.candidates.find(candidate => candidate.kind === "insufficient_answer")?.figures, [a]);
});

test("the v28 gate rejects unoffered figures and wrong public provenance without semantic labels", () => {
  const memory = createV26Memory({ slots, observationMemo, version: V28_MEMORY_VERSION });
  const turns: PublicTurn[] = [{ turn: 1, speaker: "human", text: "「小舟」にしましょう。" },
    { turn: 2, speaker: "ai", text: "「小舟」は候補です。" }, { turn: 3, speaker: "human", text: "先ほどの案でいきましょう。" }];
  const move: NamingMove = { figureId: a, move: "agree", name: "小舟", evidenceTurn: 1, mode: "full", proposalTurn: 1, proposedBy: "human" };
  const offered = [{ figureId: a, name: "小舟", proposalTurn: 1, proposedBy: "human" }] as const;
  const result = gateUnifiedNamingMoves(memory, [
    move, { ...move, figureId: b }, { ...move, evidenceTurn: 2, proposalTurn: 2 },
    { ...move, evidenceTurn: 4, proposalTurn: 2, proposedBy: "ai" }, { ...move, move: "none" },
  ], turns, 4, [...offered, { figureId: a, name: "小舟", proposalTurn: 2, proposedBy: "ai" },
    { figureId: a, name: "小舟", proposalTurn: 2, proposedBy: "human" }]);
  assert.deepEqual(result.confirmed, [move]);
  assert.deepEqual(result.decisions.map(row => row.reason), [null, "not_offered", "proposal_not_public", "evidence_not_public_human"]);
});
