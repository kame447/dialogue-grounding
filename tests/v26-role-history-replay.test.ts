import test from "node:test";
import assert from "node:assert/strict";
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY } from "../dialogue-model/runtime/v26/contract.ts";
import { HANDLING_INSTRUCTIONS } from "../dialogue-model/runtime/v26/generation.ts";
import { scenarios } from "./support/v26-scenarios/fixtures.ts";
import type { Scenario } from "./support/v26-scenarios/fixtures.ts";
import { adapter as issueIndependenceAdapter } from "./support/v26-scenarios/integrated.ts";
import { issueLeadCases } from "./support/v26-scenarios/issue-lead-cases.ts";
import { replayScenario, STRATEGIES } from "./support/v26-scenarios/replay.ts";
import type { ReplayedTurn } from "./support/v26-scenarios/replay.ts";
import { roleHistoryAdapter } from "./support/v26-scenarios/role-history.ts";
import type { CapturedRequest } from "./support/v26-scenarios/transport.ts";

// v26.3 (role history) shares 2.0's strategy policy: the same Jev questions and the same intervention.
const policy = V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY;
const selection: readonly Scenario[] = [...scenarios, ...issueLeadCases.map(item => item.scenario)];
// The scenario checks read 2.0's record shape; this file compares the two runtimes on the same scripted material instead.
const material = (scenario: Scenario): Scenario => ({ ...scenario, turns: scenario.turns.map(turn => ({ ...turn, check: undefined })) });
type Message = { role: string; content: string };
const REPLY_INSTRUCTION = "上の会話の続きとして、相手の最後の発話に返事をしてください。";

function byStage(requests: readonly CapturedRequest[], keep: (request: CapturedRequest) => boolean = () => true) {
  const stages = new Map<string, string[]>();
  for (const request of requests) {
    if (!keep(request)) continue;
    const key = `${request.provider}/${request.phase}`;
    stages.set(key, [...stages.get(key) ?? [], request.body]);
  }
  return Object.fromEntries([...stages].sort(([a], [b]) => a.localeCompare(b)));
}

const isGeneration = (request: CapturedRequest) => request.provider === "terra" && request.phase.startsWith("generation");
const messagesOf = (body: string) => (JSON.parse(body) as { messages: Message[] }).messages;
const isDirective = (message: Message) => message.role === "system" && message.content.startsWith("【この手番の指示】");

test("v26.3 sends 2.0's Jev and recognition requests and keeps 2.0's plan, publication, memory and ledger", async () => {
  let compared = 0;
  for (const scenario of selection) {
    const before = await replayScenario(material(scenario), issueIndependenceAdapter, { strategyPolicy: policy, assertPair() {} });
    const after = await replayScenario(material(scenario), roleHistoryAdapter, { strategyPolicy: policy, assertPair() {} });
    assert.equal(after.length, before.length, scenario.id);
    for (const [index, pair] of before.entries()) for (const strategy of STRATEGIES) {
      const old = pair[strategy], next = after[index][strategy];
      const label = `${scenario.id} turn ${index + 1} ${strategy}`;
      assert.equal(next.status, old.status, label);
      // Everything except Terra's generation and the deferred Q question is byte for byte 2.0's.
      const shared = (request: CapturedRequest) => !isGeneration(request) && request.phase !== "ai_classification";
      assert.deepEqual(byStage(next.requests, shared), byStage(old.requests, shared), `${label}: Jev and recognition requests`);
      const classification = (turn: ReplayedTurn) => turn.requests.filter(request => request.phase === "ai_classification").map(request => request.body);
      assert.equal(classification(next).length, classification(old).length, label);
      for (const [i, body] of classification(old).entries()) {
        // Only an offered open partner question changes the request (one independent choice per question instead of one pick).
        if (!body.includes('"ai_answered_question"')) assert.equal(classification(next)[i], body, `${label}: classification without open questions`);
      }
      if (old.status !== "published" || next.status !== "published") continue;
      assert.equal(next.publication.text, old.publication.text, label);
      assert.deepEqual(next.record.plan, old.record.plan, label);
      assert.deepEqual(next.record.intervention, old.record.intervention, label);
      assert.deepEqual(next.record.executed, old.record.executed, label);
      assert.deepEqual(next.memory, old.memory, `${label}: memory`);
      assert.deepEqual(next.ledger, old.ledger, `${label}: ledger`);
      assert.equal(next.record.generation.proposalRecorded, old.record.generation.proposalRecorded, label);
      compared++;
    }
  }
  assert.ok(compared > 50, `compared ${compared} published turns`);
});

/** A replaced AI-led hold / carry may change only the handling sentence and its target line; every other byte stays shared. */
function assertOnlyHandlingDiffers(bypassBody: string, repairBody: string, label: string) {
  const handlingSentences = new Set<string>(Object.values(HANDLING_INSTRUCTIONS));
  const left = messagesOf(bypassBody), right = messagesOf(repairBody);
  assert.equal(left.length, right.length, label);
  let differed = false;
  for (const [index, message] of left.entries()) {
    const other = right[index];
    if (message.content === other.content && message.role === other.role) continue;
    assert.ok(isDirective(message) && isDirective(other), `${label}: only the turn directive may differ`);
    const shared = (content: string) => content.split("\n")
      .filter(line => !handlingSentences.has(line) && !/^(?:対象|要点|行き先|話に出ている名前)：/u.test(line)).join("\n");
    assert.equal(shared(message.content), shared(other.content), `${label}: the directive differs outside the handling lines`);
    differed = true;
  }
  assert.ok(differed, label);
}

test("both conditions send identical v26.3 requests except the replaced handling of an AI-led hold or carry", async () => {
  let interventions = 0;
  for (const scenario of selection) {
    await replayScenario(material(scenario), roleHistoryAdapter, { strategyPolicy: policy, assertPair(pair) {
      const bypass = pair["bypass-enabled"], repair = pair["repair-first"];
      assert.equal(bypass.status, repair.status, scenario.id);
      const replaced = repair.status === "published" && repair.record.intervention.replaced.length > 0;
      const beforePublication = (turn: ReplayedTurn) => byStage(turn.requests.slice(0, turn.beforePublicationRequests));
      const left = beforePublication(bypass), right = beforePublication(repair);
      assert.deepEqual(Object.keys(left), Object.keys(right), scenario.id);
      for (const [stage, bodies] of Object.entries(left)) {
        assert.equal(bodies.length, right[stage].length, `${scenario.id} ${stage}`);
        for (const [i, body] of bodies.entries()) {
          if (body === right[stage][i]) continue;
          assert.ok(replaced && stage === "terra/generation", `${scenario.id} ${stage} differs without an intervention`);
          assertOnlyHandlingDiffers(body, right[stage][i], `${scenario.id} ${stage}`);
        }
      }
      if (replaced) interventions++;
      // Without an intervention the published speech is the same, so the deferred extraction is the same too.
      else assert.deepEqual(byStage(bypass.requests.slice(bypass.beforePublicationRequests)),
        byStage(repair.requests.slice(repair.beforePublicationRequests)), `${scenario.id}: deferred requests`);
    } });
  }
  assert.ok(interventions > 0, "the scenarios include at least one replaced AI-led hold or carry");
});

test("v26.3 Terra gets every public utterance in its role, the latest memo, a directive only when needed, and no private line is published", async () => {
  let proposals = 0, quiet = 0;
  for (const scenario of selection) {
    const turns = await replayScenario(material(scenario), roleHistoryAdapter, { strategyPolicy: policy, assertPair() {} });
    for (const [index, pair] of turns.entries()) for (const strategy of STRATEGIES) {
      const turn = pair[strategy];
      const label = `${scenario.id} turn ${index + 1} ${strategy}`;
      if (turn.status !== "published") continue;
      assert.doesNotMatch(turn.publication.text, /[#＃]{2}\s*(?:提案|見立て)/u, `${label}: private line in the public speech`);
      const generations = turn.requests.filter(isGeneration);
      assert.ok(generations.length >= 1, label);
      for (const body of generations.map(request => request.body)) {
        const messages = messagesOf(body);
        assert.equal(messages[0].role, "system", label);
        const history = messages.filter(message => message.role !== "system");
        // The whole public history (the opening included) in user / assistant roles, before any private material.
        assert.equal(history.length, turn.publication.turn - 1, `${label}: every public utterance is sent`);
        assert.ok(history.every(message => message.role === "user" || message.role === "assistant"), label);
        assert.equal(history.at(-1)?.role, "user", label);
        const firstPrivate = messages.findIndex((message, i) => i > 0 && message.role === "system");
        assert.ok(messages.slice(firstPrivate).filter(message => message.role !== "system").length === 0, `${label}: memo after the history`);
        assert.match(messages[firstPrivate].content, /^【非公開メモ】/u, label);
        assert.ok(!messages.some(message => message.role === "system" && /^\s*[{[]/u.test(message.content)), `${label}: no JSON material`);
        assert.ok(messages.at(-1)!.content.endsWith(REPLY_INSTRUCTION), label);
        const directive = messages.find(isDirective);
        const requested: boolean = turn.record.generation.privateRecord?.proposal !== "not_requested";
        const close: boolean = turn.record.plan?.close === true || turn.record.plan?.humanLead === "close";
        const settlesName: boolean = (turn.record.plan?.naming ?? []).some(move => move.move === "agree" || move.move === "retract");
        if (!directive) {
          assert.equal(turn.record.executed.length, 0, `${label}: handlings need a directive`);
          assert.ok(!requested && !close, label);
          quiet++;
        } else {
          assert.ok(turn.record.executed.length > 0 || requested || close || settlesName, `${label}: a directive needs a reason`);
          for (const handling of turn.record.executed) {
            if (handling.humanLed || handling.handling === "practical") continue;
            assert.ok(directive.content.includes(HANDLING_INSTRUCTIONS[handling.handling]), `${label}: v26 handling wording`);
          }
        }
      }
      const privateRecord = turn.record.generation.privateRecord;
      assert.ok(privateRecord, label);
      if (privateRecord.proposal === "named") {
        assert.equal(turn.record.generation.proposalRecorded, true, `${label}: a permitted declared proposal is recorded`);
        proposals++;
      }
    }
  }
  assert.ok(proposals > 0, "the scenarios include a recorded name proposal");
  assert.ok(quiet > 0, "the scenarios include a quiet turn without a directive");
});
