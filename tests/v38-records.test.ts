import assert from "node:assert/strict";
import test from "node:test";
import { V38_PARTICIPANT_PROFILE, V38_RUNTIME_VERSION } from "../dialogue-model/runtime/jev-strategy-trial/contract.ts";
import { createV36TurnRuntime } from "../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts";
import type { V36PrivateState } from "../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts";
import { settleV38Publications } from "../dialogue-model/runtime/jev-strategy-trial/turn.ts";
import type { v38DecisionTrace, v38PrestageTrace } from "../dialogue-model/runtime/jev-strategy-trial/turn.ts";
import { V38_DEFAULT_VARIANT } from "../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts";
import { settleJevTurnTraces } from "../dialogue-model/runtime/v2/jev-turn.ts";
import type { JevTurnTrace } from "../dialogue-model/runtime/v2/jev-turn.ts";
import { researchHash } from "../dialogue-model/runtime/v2/research-profile.ts";
import type { Strategy } from "../dialogue-model/runtime/v26/contract.ts";
import type { V26Event } from "../dialogue-model/runtime/v26/state.ts";
import { anchors, observationMemo, ownImage, slots } from "./support/v26-scenarios/fixtures.ts";

type Trace = JevTurnTrace & {
  version: string; variant: unknown; timings: { total: number };
  research: ReturnType<typeof v38DecisionTrace> & {
    units: { id: string; kind: string; source: string }[];
    prestage: ReturnType<typeof v38PrestageTrace>;
    routeChoices: Record<string, string>;
    detailChoices: Record<string, string>;
  };
};
type Script = { choices?: Record<string, string>; reply?: string; fail?: boolean; extractionFailure?: "json" | "deadline" };
async function fixture(strategy: Strategy = "repair-first") {
  const traces: Trace[] = [];
  const events: V26Event[] = [{ seq: 1, id: "event-1", speaker: "ai", text: "どれから見よう？", nonReferential: true }];
  let script: Script = {};
  let sends = 0, observations = 0, extractions = 0, requestSeq = 0;
  let flight: V36PrivateState;
  const create = () => createV36TurnRuntime({
    participantDialogueProfile: V38_PARTICIPANT_PROFILE, strategy, rotationMode: "relative_0", profileSha256: "a".repeat(64),
    own: { ownAnchors: anchors, ownImage }, timeouts: { localMs: 30, decisionMs: 1000, generationMs: 1000, observationMs: 1000 },
    observer: { async observeAll() { return structuredClone(observationMemo); },
      async reobserve() { observations++; throw new Error("reobservation_unavailable"); } },
    onPersistInFlight(state) { flight = structuredClone(state); },
    onJevTurnTrace(trace) { traces.push(structuredClone(trace) as Trace); },
    async jev(request) {
      sends++;
      return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
        const labels = Object.keys(criteria);
        const choice = script.choices?.[field] ?? labels[0];
        assert.ok(labels.includes(choice), field);
        return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
      }));
    },
    client: { async complete(messages, { phase }) {
      if (phase === "generation") {
        if (script.fail) throw new Error("request_failed");
        return { text: script.reply ?? "手元では角が二つだよ。" };
      }
      if (phase === "ai_extraction") {
        extractions++;
        if (script.extractionFailure === "json") return { text: "{" };
        if (script.extractionFailure === "deadline") return new Promise<never>(() => {});
      }
      const text = String(messages.at(-1)!.content);
      return { text: JSON.stringify({ units: [{ start: 0, end: text.length, text }] }) };
    } },
  });
  let runtime = create();
  let state: V36PrivateState = await runtime.initializePrivateState();
  const append = (speaker: "human" | "ai", text: string) => {
    const seq = events.length + 1;
    events.push({ speaker, text, seq, id: `event-${seq}` });
  };
  function restore(saved = state) {
    runtime = create();
    state = runtime.restorePrivateState(structuredClone(saved), events, researchHash(observationMemo));
  }
  async function run(human: string | null, input: Script) {
    if (human) append("human", human);
    script = input;
    const response = await runtime.runAiTurn({ events, lastEventId: events.at(-1)!.id, requestSeq: ++requestSeq, privateState: state });
    append("ai", response.text);
    state = await runtime.completeDeferredAiExtraction(response.privateState, events, undefined, undefined);
    // Durable Object storage preserves own undefined properties. Inspect the raw data before any JSON export.
    const settled = settleV38Publications(settleJevTurnTraces(traces, state), state);
    assert.doesNotThrow(() => researchHash(structuredClone({ flight, state, traces, settled })));
    return traces.at(-1)!;
  }
  return { run, traces, restore, resume: () => restore(flight), state: () => state,
    counts: () => ({ sends, observations, extractions }),
    settled: () => settleV38Publications(settleJevTurnTraces(traces, state), state) };
}

test("T10: cold retry reuses decisions, publishes once and joins only the executed attempt", async () => {
  const h = await fixture();
  const human = "翼が一つだけに見えるけど。";
  const id = `q_2_0_${human.length}`;
  const choices = { new_gap_local_1: "doubtful", new_target_local_1: "figures_1", row_stay_0: "hold", reobserve: `${id}_${slots[0]}` };
  await assert.rejects(h.run(human, { choices, fail: true }));
  const calls = h.counts();
  assert.equal(calls.observations, 1);
  assert.equal(h.traces[0].status, "error");
  assert.equal(h.traces[0].research.plan.issues[0].action.kind, "hold");
  assert.equal("publication" in h.settled()[0], false);
  h.resume();
  const saved = await h.run(null, { choices, extractionFailure: "json" });
  assert.deepEqual(h.counts(), { ...calls, extractions: 1 });
  assert.equal(saved.version, V38_RUNTIME_VERSION);
  assert.deepEqual(saved.variant, V38_DEFAULT_VARIANT);
  assert.ok(saved.timings.total >= 0);
  const { research } = saved;
  assert.equal(research.units[0].source, "terra");
  assert.equal(research.units[0].id, id);
  assert.equal(research.prestage.choices.new_gap_local_1, "doubtful");
  assert.equal(research.prestage.newIssues?.[0].issueId, "issue_2_local_1");
  assert.equal(research.prestage.observation.status, "unavailable");
  assert.equal(research.routeChoices.turn_plan, "stay");
  assert.equal(research.detailChoices.row_stay_0, "hold");
  assert.equal(research.execution.issues[0].action.kind, "repair_now");
  assert.deepEqual(saved.intervention, [{ issueId: "issue_2_local_1", from: "hold", to: "repair_now", dependency: "issue" }]);
  const serialized = JSON.stringify(research);
  assert.ok(!serialized.includes(human) && !serialized.includes(saved.publicSpeech!));
  assert.doesNotMatch(serialized, /probabilities|image_url|messages/);
  assert.doesNotMatch(JSON.stringify(h.state()), /routeChoices|detailChoices|research/);
  const settled = h.settled();
  const committed = settled[1];
  assert.ok("publication" in committed);
  assert.deepEqual(committed.publication, {
    eventId: "event-3", attemptNumber: 2, attempts: [{ issueId: "issue_2_local_1", attemptId: "attempt_3_1" }],
    agreements: [], extractionFailure: "json",
  });
  h.restore();
  assert.deepEqual(h.settled(), settled);
  assert.deepEqual(settleV38Publications(settled, h.state()), settled);
  assert.equal(h.state().judgments.length, 1);
  assert.equal(h.state().trialState?.memory.issues[0].attempts.length, 1);
  const superseded = settleV38Publications([{ ...committed, status: "superseded" }], h.state());
  assert.equal("publication" in superseded[0], false);
});

test("T10: a missed extraction deadline survives restore, with no extra call or lost publication", async () => {
  const h = await fixture();
  const reply = "角は二つ見えます。";
  await h.run("先は何個？", { extractionFailure: "deadline", reply });
  const [before] = h.settled();
  assert.equal(before.publication?.extractionFailure, "deadline");
  h.restore();
  assert.equal(h.counts().extractions, 1);
  await h.run("ありがとう。", {});
  const [after, next] = h.settled();
  assert.deepEqual(after, before);
  assert.equal(after.publicSpeech, reply);
  assert.equal(next.publication?.eventId, "event-5");
  assert.equal(next.publication?.extractionFailure, undefined);
});

test("T10: the destination is linked to the common plan even if its arrival hold disappears", async () => {
  for (const strategy of ["bypass-enabled", "repair-first"] as const) {
    const h = await fixture(strategy);
    await h.run("鳥かな。", { choices: { new_gap_local_1: "doubtful" } });
    const { research } = await h.run("船の先が見づらい。", { choices: {
      new_gap_local_1: "explicit", turn_plan: "advance", advance_destination: "advance_3",
      at_advance_3: "on_arrival_hold_else_repair_now",
    } });
    assert.equal(research.plan.destinationIssueId, "issue_2_local_1");
    assert.equal(research.plan.arrival?.kind, "hold");
    assert.equal(research.plan.arrival.dependency, "arrival");
    const ids = h.settled()[1].publication?.attempts.map(row => row.issueId);
    assert.ok(ids?.includes("issue_4_local_1"));
    assert.equal(ids?.includes("issue_2_local_1"), strategy === "bypass-enabled");
    if (strategy === "bypass-enabled") {
      assert.equal(research.execution.arrival?.kind, "issue");
      assert.equal(research.execution.arrival.id, "issue_2_local_1");
    } else assert.equal(research.execution.arrival, null);
  }
});

test("T9/T10: only the turn of actual adoption gets the agreement, never the next opportunity to return", async () => {
  const h = await fixture();
  const human = "呼び名は風車でどう？";
  const id = `q_2_0_${human.length}`;
  await h.run(human, { choices: { partner_name_proposal: `adopt_full_${id}`, [`referent_m_2_0_${human.length}`]: "figures_1",
    partner_name_start: "n_4", partner_name_end: "n_6" }, reply: `「風車」にしよう。\n##採用 ${slots[0]} 風車` });
  h.restore();
  await h.run("分かったよ。", {});
  const [first, second] = h.settled();
  assert.ok(first.publication && second.publication);
  assert.deepEqual(first.publication.agreements, [{ figureId: slots[0], name: "風車", mode: "full", proposedBy: "human",
    proposalQuoteId: id, evidenceQuoteId: id }]);
  assert.deepEqual(second.publication.agreements, []);
  assert.equal(second.publication.eventId, "event-5");
});

test("T10: a planned prompt, an independent destination and a removed move remain distinct from public ratings", async () => {
  for (const strategy of ["bypass-enabled", "repair-first"] as const) for (const target of ["advance_4", "advance_0"]) {
    const h = await fixture(strategy);
    const row = await h.run("角の数が分からない。", { choices: {
      new_gap_local_1: "explicit", turn_plan: "advance", advance_destination: target,
    } });
    const movement = target === "advance_4" ? "prompt_partner_choice" : "start_independent_work";
    assert.equal(row.research.plan.movement, movement);
    assert.equal(row.research.execution.movement, strategy === "repair-first" ? "stay" : movement);
    assert.equal(row.research.plan.issues[0].action.kind, "carry");
    const [saved] = h.settled();
    assert.ok(saved.publication);
    assert.equal("movement" in saved.publication, false);
  }
});
