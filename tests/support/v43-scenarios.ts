import assert from 'node:assert/strict';
import { profileFor } from '../../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { createV43TurnRuntime } from '../../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { settleV38Publications } from '../../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import type { v38DecisionTrace } from '../../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import type { CandidateState } from '../../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import type { InterventionChange } from '../../dialogue-model/runtime/jev-strategy-trial/intervention.ts';
import type { NamingChoice } from '../../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import { resolveV43 } from '../../dialogue-model/runtime/jev-strategy-trial/v43-profile.ts';
import { summarizeV43 } from '../../dialogue-model/runtime/jev-strategy-trial/v43-metrics.ts';
import { V42_EVALUATION_VERSION, V42_SELECTION_VERSION, V43_PARTICIPANT_PROFILE, V43_RECOGNITION_VERSION,
  V43_RUNTIME_VERSION } from '../../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import type { VisualDecision, VisualDecisionRequest, V42HandlingAction } from '../../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { V42_EVALUATION_INSTRUCTIONS, V42_SELECTION_INSTRUCTIONS, V42_PARTICIPANT_INSTRUCTIONS } from '../../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';
import { settleJevTurnTraces } from '../../dialogue-model/runtime/v2/jev-turn.ts';
import type { JevTurnTrace } from '../../dialogue-model/runtime/v2/jev-turn.ts';
import type { Strategy, RequestMessage } from '../../dialogue-model/runtime/v26/contract.ts';
import type { V26Event } from '../../dialogue-model/runtime/v26/state.ts';
import { anchors, observationMemo, ownImage, slots } from './v26-scenarios/fixtures.ts';

const own = { ownAnchors: anchors, ownImage };
const profile = profileFor(own);
const resolved = resolveV43({ profile, rotationMode: 'relative_0',
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } });

export const [a, b] = slots;
export const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' };
export const quote = (seq: number, body: string) => `q_${seq}_0_${body.length}` as const;
export type Right = 'ai_retained' | 'human_settled';
type WithRight = { judgmentRight: Right | null; [key: string]: unknown };
export type Step = {
  human: string;
  recognition: {
    gaps?: readonly WithRight[];
    naming?: readonly WithRight[];
    target?: object; movement?: object; work?: object; figurePass?: object;
    proposeNamesFor?: string[]; parentCoverage?: object[];
  };
  // B and C are omitted unless the script explicitly supplies a decision.
  handling?: readonly { id: string; action: V42HandlingAction }[];
  revisit?: string;
  reply: string;
  repairReply?: string;
  supersededReply?: string;
};

type TurnTrace = Pick<JevTurnTrace, 'turnIndex' | 'attemptNumber' | 'lastEventId' | 'status'> & {
  visualRuntimeVersion: string;
  intervention: readonly InterventionChange[];
  planIssues: readonly { id: string; action: string; origin?: string }[];
  naming: readonly NamingChoice[];
  openGapFigures: readonly { figureId: string; issueIds: readonly string[] }[];
  jevPermittedNames: readonly string[];
  recordedProposal: { figure: string; name: string } | null;
  research: ReturnType<typeof v38DecisionTrace> & { visualDecision: VisualDecision['trace'] };
};

// Fixed answers, including the IDs. Reading the offered candidates to decide how to respond
// could hide a missing issue, an incorrect P5 exclusion, or a failed selection.
function answers(step: Step) {
  const handling = step.handling ?? [];
  const ids = step.revisit ? [step.revisit] : handling.map(row => row.id);
  return {
    recognition: {
      target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [], replies: [],
      naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [], movement: { ...stay, quoteId: null },
      initiative: { lead: 'unknown', quoteIds: [] }, figurePass: { figures: [], quoteId: null },
      work: { figureId: null, quoteId: null }, close: 'continue', ...step.recognition,
    },
    evaluation: { evaluations: ids.map(id => ({ id, progress: step.revisit ? 'not_applicable' : 'partial',
      transition: 'not_applicable', partnerContinuation: 'high', continuation: 'unknown',
      benefitElsewhere: 'low', namingImpact: 'can_proceed' })) },
    selection: { handling, movement: step.revisit ? { ...stay, kind: 'revisit', issueId: step.revisit } : stay },
  };
}

function checkAttempt(step: Step, trace: TurnTrace, requests: VisualDecisionRequest[], generation: (readonly RequestMessage[])[]) {
  const decision = trace.research.visualDecision;
  const select = Boolean(step.handling?.length || step.revisit);
  const expected = select ? 'ok' : 'not_called';
  assert.equal(trace.status, 'staged');
  assert.equal(trace.visualRuntimeVersion, V43_RUNTIME_VERSION);
  assert.deepEqual(requests.map(r => r.stage), select ? ['recognition', 'evaluation', 'selection'] : ['recognition']);
  assert.deepEqual(requests.map(r => r.version), select
    ? [V43_RECOGNITION_VERSION, V42_EVALUATION_VERSION, V42_SELECTION_VERSION] : [V43_RECOGNITION_VERSION]);
  assert.ok(String(requests[0].messages[0].content).includes('judgmentRight'));
  assert.equal(decision.version, V43_RECOGNITION_VERSION);
  assert.equal(decision.status, 'ok');
  assert.deepEqual(decision.rejectedNaming, []);
  assert.equal(decision.evaluation?.status, expected);
  assert.equal(decision.selection?.status, expected);
  assert.equal(decision.fallbackReason ?? decision.evaluation?.fallbackReason ?? decision.selection?.fallbackReason, undefined);
  assert.deepEqual(decision.selection?.held ?? [], []);
  assert.deepEqual(decision.selection?.handling.map(({ id, action }) => ({ id, action })), step.handling ?? []);
  if (select) {
    assert.ok(requests[1].messages[0].content === V42_EVALUATION_INSTRUCTIONS, 'unchanged B instructions');
    assert.ok(requests[2].messages[0].content === V42_SELECTION_INSTRUCTIONS, 'unchanged C instructions');
    assert.deepEqual(decision.evaluation?.evaluations, answers(step).evaluation.evaluations);
    assert.equal(decision.selection?.movement, step.revisit ? 'revisit' : 'stay');
  }
  assert.deepEqual((decision.naming ?? []).map(row => row.judgmentRight),
    (step.recognition.naming ?? []).map(row => row.judgmentRight));
  assert.deepEqual(decision.gaps.map(row => row.judgmentRight),
    (step.recognition.gaps ?? []).map(row => row.judgmentRight));
  assert.deepEqual(trace.research.execution.naming, trace.naming);
  assert.equal(generation.length, 1);
  assert.ok(generation[0][0].content === V42_PARTICIPANT_INSTRUCTIONS, 'unchanged common D instructions');
  assert.ok(!/judgmentRight|ai_retained|human_settled/u.test(JSON.stringify([requests.slice(1), generation])),
    'judgmentRight leaked to B/C/D');
  assert.ok(!/repair-first|bypass-enabled/u.test(JSON.stringify(requests)), 'condition leaked to A/B/C');
}

async function run(strategy: Strategy, steps: readonly Step[]) {
  const events: V26Event[] = [{ seq: 1, id: 'event-1', speaker: 'ai', text: 'どれから話そう？', nonReferential: true }];
  const traces: JevTurnTrace[] = [];
  const requests: VisualDecisionRequest[] = [];
  const generation: (readonly RequestMessage[])[] = [];
  const calls: { abc: string; d: string }[] = [];
  let fixed: ReturnType<typeof answers>;
  let reply: string;
  const runtime = createV43TurnRuntime({
    strategy, own, resolved, timeouts: profile.timeouts,
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail(); } },
    async onPersistInFlight() {},
    onJevTurnTrace(trace) { traces.push(structuredClone(trace) as JevTurnTrace); },
    async decideVisual(request) {
      requests.push(request);
      assert.ok(request.stage);
      return JSON.stringify(fixed[request.stage]);
    },
    client: { async complete(messages, { phase }) {
      assert.equal(phase, 'generation');
      generation.push(messages);
      return { text: reply };
    } },
  });
  let state = await runtime.initializePrivateState() as CandidateState;
  for (const step of steps) {
    const seq = events.length + 1;
    const lastEventId = 'event-' + seq;
    events.push({ seq, id: lastEventId, speaker: 'human', text: step.human });
    fixed = answers(step);
    // A superseded attempt gets the same prefix. Only the retry's state and speech enter the queue.
    const publish = strategy === 'repair-first' ? step.repairReply ?? step.reply : step.reply;
    for (const text of step.supersededReply ? [step.supersededReply, publish] : [publish]) {
      reply = text;
      requests.length = generation.length = 0;
      const requestSeq = traces.length + 1;
      const output = await runtime.runAiTurn({ events, lastEventId, requestSeq, privateState: state });
      assert.equal(traces.length, requestSeq);
      checkAttempt(step, traces.at(-1) as unknown as TurnTrace, requests, generation);
      calls.push({ abc: JSON.stringify(requests), d: JSON.stringify(generation[0]) });
      assert.equal(output.text, text.split('\n')[0]);
      if (text === step.supersededReply) continue;
      state = output.privateState as CandidateState;
      events.push({ seq: seq + 1, id: 'event-' + (seq + 1), speaker: 'ai', text: output.text });
      assert.doesNotMatch(JSON.stringify(state.trialState!.memory.issues.map(row => row.latestRecognition)),
        /judgmentRight|ai_retained|human_settled/u);
    }
  }
  const staged = settleJevTurnTraces(traces, state) as unknown as TurnTrace[];
  const jevTraces = settleV38Publications(staged, state);
  const trace = jevTraces.at(-1)!;
  assert.equal(trace.status, 'committed');
  assert.ok(trace.publication);
  const metrics = summarizeV43({ options: { participantDialogueProfile: V43_PARTICIPANT_PROFILE }, strategy, jevTraces });
  assert.ok(metrics);
  const system = generation[0].at(-1)!.content;
  assert.ok(typeof system === 'string' && system.startsWith('今回の命名操作:'));
  const material = generation[0].find(m => typeof m.content === 'string' && m.content.startsWith('{') && m.content.includes('"論点への指示"'));
  assert.ok(material && typeof material.content === 'string');
  const payload = JSON.parse(material.content);
  return { calls, state, jevTraces, trace, plan: trace.research.plan, execution: trace.research.execution,
    publication: trace.publication, metrics, memory: state.trialState!.memory, system, payload };
}

export type Run = Awaited<ReturnType<typeof run>>;

/** Compare the complete serialized requests, including their order and every omitted stage. */
export async function pair(steps: readonly Step[], sameD: boolean) {
  const allow = await run('bypass-enabled', steps);
  const repair = await run('repair-first', steps);
  assert.equal(allow.calls.length, repair.calls.length);
  for (const [i, call] of allow.calls.entries()) {
    assert.ok(call.abc === repair.calls[i].abc, 'A/B/C bytes, attempt ' + (i + 1));
    assert.equal(call.d === repair.calls[i].d, i < allow.calls.length - 1 || sameD, 'D bytes, attempt ' + (i + 1));
  }
  assert.deepEqual(allow.plan, repair.plan);
  assert.deepEqual(allow.trace.openGapFigures, repair.trace.openGapFigures);
  assert.deepEqual(allow.trace.intervention, []);
  assert.equal(allow.execution.namingRestricted, undefined);
  assert.doesNotMatch(allow.system, /命名の制限/u);
  assert.equal(repair.metrics.p5.ai.executed, 0);
  return { allow, repair };
}
