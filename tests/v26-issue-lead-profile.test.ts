import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from '../dialogue-model/runtime/observation/initial-observation-generation.ts';
import { createRotationMemoryObserver } from '../dialogue-model/runtime/observation/rotation-memo.ts';
import { createTrialV2, modelView } from '../dialogue-model/runtime/stimuli/scatter-v2.mjs';
import { createNamingTaskV2 } from '../dialogue-model/runtime/v2/naming-task-v2.mjs';
import {
  approveReception, canonicalReceptionProtocolV2, createReception, PILOT012_V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE,
  receptionProtocolSha256, validateReceptionPlan,
} from '../dialogue-model/runtime/v2/reception.ts';
import type { ReceptionPlan, ReceptionProtocolV2 } from '../dialogue-model/runtime/v2/reception.ts';
import {
  V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE, V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
  V26_PARTICIPANT_PROFILE, V26_RUNTIME_VERSION, V26_STATE_VERSION, V26_STRATEGY_POLICY,
} from '../dialogue-model/runtime/v26/contract.ts';
import { hasV26RecordOptions } from '../dialogue-model/runtime/v26/profile.ts';
import { hasV26RecordMarker, validateV26PrivateState, validateV26Record } from '../dialogue-model/runtime/v26/state.ts';
import { ParticipantUsageLedger } from '../dialogue-model/runtime/web/participant-usage.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../dialogue-model/runtime/web/participant-usage-policy.ts';
import { resolveParticipantConfiguration } from '../workers/tangram-experiment/src/participant-configuration.ts';
import { createWorkerParticipantRuntime, matchesWorkerDialogueProfile } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { projectOwnFigures, rotationMemoryFor, rotationMemorySource } from '../workers/tangram-experiment/src/rotation-memory-source.ts';

const pin = { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra-2026-11-01',
  jevModelId: 'typesafe/jev-1.14-20261014' } as const;
const protocol: ReceptionProtocolV2 = { schemaVersion: 'reception_protocol_v2',
  protocolId: '86858e4e-93d2-42f9-90ac-f47ccb8fc431', revision: 1,
  allowedOrders: [['repair-first', 'bypass-enabled']], seedPolicy: 'shared', referenceMemory: true,
  betweenTrials: 'none', receptionNumberFormat: 'daily_seq3', rotationMode: 'relative_pm90' };
const date = '2026-01-01T00:00:00.000Z';
const human = 'この説明だけでは形が分かりません。';
const reply = '細い帯があります。';
const baselineV1Hash = '5c47e3becfd193088fe04cec52dcce749da83669fdf5f2b16869bd77cf65d597';

type Approved = Extract<ReceptionPlan, { schemaVersion: 'reception_plan_v2' }>;

function fixture() {
  const requests: string[] = [];
  const planKeys: string[][] = [];
  const unexpected = async () => { requests.push('vision'); throw new Error('Unexpected observation RPC'); };
  const proxy = {
    async participantPolicy() { return pin; },
    async participantUsagePolicy() { return pin; },
    async participantUsagePolicyV3() { return pin; },
    async participantInitialObservationPolicy(generation?: string) { return generation; },
    participantChat: unexpected, participantChoices: unexpected, participantUsageChat: unexpected,
    async participantUsageGeneration(payload: unknown, model: string) {
      const { messages } = payload as { messages: Array<{ content: string }> };
      const instructions = messages[0].content;
      requests.push('chat');
      const output = instructions.includes('latestHuman') ? { status: 'no_update' }
        : instructions.startsWith('【立場】') ? { text: reply, proposedName: null } : [];
      return { status: 200, data: { model, choices: [{ message: { content: JSON.stringify(output) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 3 } } };
    },
    async participantUsageChoices(payload: unknown, model: string) {
      const { questions } = payload as { questions: Record<string, { criteria: Record<string, string> }> };
      requests.push('choice');
      if (Object.hasOwn(questions, 'close')) planKeys.push(Object.keys(questions));
      const answers = Object.fromEntries(Object.entries(questions).map(([key, { criteria }]) => {
        const labels = Object.keys(criteria);
        const choice = key.startsWith('human_signal_') ? 'difficulty' :
          key.startsWith('human_request_') ? labels.find(label => label.startsWith('hold_')) ?? 'none' :
          key === 'close' ? 'continue' : labels.includes('none') ? 'none' : labels[0];
        return [key, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
      }));
      return { status: 200, data: { model, answers, id: 'gen-v26-profile-test', usage: { prompt_tokens: 5, completion_tokens: 3 } } };
    },
  };
  const env = {
    PARTICIPANT_DIALOGUE_PROFILE: V26_PARTICIPANT_PROFILE as string, PARTICIPANT_TERRA_ENABLED: 'on',
    PARTICIPANT_TERRA_ALL_ROLES_ENABLED: 'on', PARTICIPANT_TERRA_PROFILE: PARTICIPANT_PRODUCTION_PROFILE,
    PARTICIPANT_AI_PROXY: proxy,
  };
  async function approve() {
    const { participant } = await resolveParticipantConfiguration(env, protocol);
    const pending = createReception({ receptionId: '1cf03261-d957-43ca-bbef-20d991cae6e0',
      objectId: 'a'.repeat(64), createdAt: date, number: null });
    const { plan } = await approveReception(pending, { expectedRevision: 0, order: 0, protocol,
      expected: { protocolId: protocol.protocolId, revision: protocol.revision, sha256: receptionProtocolSha256(canonicalReceptionProtocolV2(protocol)) },
      approvedAt: date, randomSeed: () => 211, ...participant, rotationMemory: rotationMemoryFor(participant, true) });
    assert.equal(plan?.schemaVersion, 'reception_plan_v2');
    return plan;
  }
  async function open(plan: Approved, restore: any = null) {
    const { seed, strategy } = plan.trials[0];
    const trial = createTrialV2({ seed, rotationMode: protocol.rotationMode });
    const ownView = modelView(trial);
    const own = { ownAnchors: ownView.anchors, ownImage: { mimeType: ownView.mimeType, base64: ownView.png.toString('base64') } } as const;
    assert.ok(plan.participantModelPin && plan.rotationMemory);
    let ledger: unknown = structuredClone(restore?.jevLedger), saved: any;
    const usage = await ParticipantUsageLedger.open({
      async read() { return structuredClone(ledger); },
      async update(write) { const next = write(ledger); ledger = structuredClone(next); return next; },
    }, '98c8c7e9-289a-4699-b1a0-469241401016', plan.participantModelPin, restore?.jevLedger);
    const runtime = createWorkerParticipantRuntime({ pin: plan.participantModelPin, own, proxy, usage,
      participantDialogueProfile: plan.participantDialogueProfile, initialObservationGeneration: plan.initialObservationGeneration,
      cache: { read: unexpected, putIfAbsent: unexpected } });
    const observer = createRotationMemoryObserver({ base: runtime.jevResearch.observer, own,
      project: () => projectOwnFigures(trial, own.ownAnchors, rotationMemorySource()!) });
    const task = await createNamingTaskV2({ client: runtime.client, seed, strategy, openingMode: plan.openingMode,
      referenceMemory: true, memoryPruneVersion: plan.memoryPruneVersion, rotationMode: protocol.rotationMode, runDir: null,
      jevResearch: { ...runtime.jevResearch, observer }, restore,
      onPersist(record: any) {
        saved = structuredClone({ ...record, options: { ...record.options, initialObservationGeneration: plan.initialObservationGeneration,
          rotationMemory: { pin: plan.rotationMemory, used: plan.rotationMemory } } });
      },
    } as Parameters<typeof createNamingTaskV2>[0]);
    await task.persistNow();
    return { task, read: () => structuredClone(saved) };
  }
  return { env, approve, open, requests, planKeys };
}

test('a profile switch pins new approvals without changing the worker or saved state of an approved v26 v1 trial', async t => {
  assert.equal(PILOT012_V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE, V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE);
  const { env, approve, open, requests, planKeys } = fixture();
  const v1 = await approve();
  const approvedV1 = structuredClone(v1);
  const original = await open(v1);
  t.after(() => original.task.stopForAdmin());
  assert.deepEqual(requests, []);
  assert.equal(original.read().options.profileSha256, baselineV1Hash);
  original.task.message(human);
  await original.task.whenIdle({ signal: AbortSignal.timeout(15_000) });
  const savedV1 = original.read();
  assert.equal(savedV1.jevTraces[0].version, V26_RUNTIME_VERSION);
  assert.equal(savedV1.jevTraces[0].status, 'committed');
  original.task.stopForAdmin();
  assert.ok(!planKeys[0].some(key => key.startsWith('human_request_')));

  env.PARTICIPANT_DIALOGUE_PROFILE = V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE;
  const v2 = await approve();
  assert.deepEqual(validateReceptionPlan(v1), approvedV1);
  assert.equal(v1.participantDialogueProfile, V26_PARTICIPANT_PROFILE);
  assert.equal(v2.participantDialogueProfile, V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE);
  assert.equal(v2.initialObservationGeneration, INITIAL_OBSERVATION_STRUCTURED_V2);
  assert.equal(v2.memoryPruneVersion, v1.memoryPruneVersion);
  assert.deepEqual(v2.rotationMemory, v1.rotationMemory);
  assert.ok(!Object.hasOwn(v2, 'preparedObservations') && !Object.hasOwn(v2, 'postGenerationCheck'));
  const { rotationMemory: _rotationMemory, ...missingRotationMemory } = v2;
  assert.throws(() => validateReceptionPlan(missingRotationMemory));
  assert.throws(() => validateReceptionPlan({ ...v2, postGenerationCheck: 'off' }));

  const beforeStart = requests.length;
  const next = await open(v2);
  t.after(() => next.task.stopForAdmin());
  assert.equal(requests.length, beforeStart);
  const initialV2 = next.read();
  assert.equal(initialV2.options.runtimeVersion, V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION);
  assert.equal(initialV2.options.strategyPolicy, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY);
  assert.notEqual(initialV2.options.profileSha256, baselineV1Hash);
  assert.equal(initialV2.queueState.privateState.schemaVersion, V26_STATE_VERSION);
  assert.equal(initialV2.queueState.privateState.strategyPolicy, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY);
  next.task.message(human);
  await next.task.whenIdle({ signal: AbortSignal.timeout(15_000) });
  const savedV2 = next.read();
  assert.ok(planKeys[1].includes('human_request_0'));
  assert.equal(savedV2.jevTraces[0].version, V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION);
  assert.equal(savedV2.queueState.privateState.judgments[0].jevTurn.version, V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION);
  assert.equal(savedV2.jevTraces[0].status, 'committed');
  next.task.stopForAdmin();

  for (const [profile, other, record, strategyPolicy] of [
    [V26_PARTICIPANT_PROFILE, V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE, savedV1, V26_STRATEGY_POLICY],
    [V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE, V26_PARTICIPANT_PROFILE, savedV2, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY],
  ] as const) {
    const { profileSha256 } = record.options;
    const { privateState, events } = record.queueState;
    const binding = { slots: privateState.graph.slots, strategy: record.strategy, profileSha256, strategyPolicy };
    assert.equal(matchesWorkerDialogueProfile(profile, record), true);
    assert.equal(matchesWorkerDialogueProfile(other, record), false);
    assert.deepEqual(validateV26Record(record, record.strategy, profileSha256, profile), privateState);
    assert.throws(() => validateV26Record(record, record.strategy, profileSha256, other), /invalid_state/u);
    assert.throws(() => validateV26PrivateState(privateState, { ...binding,
      strategyPolicy: strategyPolicy === V26_STRATEGY_POLICY ? V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY : V26_STRATEGY_POLICY }, events), /invalid_state/u);
    assert.equal(hasV26RecordOptions({ ...record.options, participantDialogueProfile: other }), false);
  }
  assert.deepEqual(validateV26Record(savedV1, savedV1.strategy, baselineV1Hash), savedV1.queueState.privateState);
  const revived = await open(v1, savedV1);
  t.after(() => revived.task.stopForAdmin());
  const restored = revived.read();
  assert.equal(restored.options.profileSha256, baselineV1Hash);
  assert.equal(restored.options.runtimeVersion, V26_RUNTIME_VERSION);
  assert.equal(restored.queueState.privateState.strategyPolicy, V26_STRATEGY_POLICY);
  assert.equal(restored.judgments[0].jevTurn.version, V26_RUNTIME_VERSION);
  const revivedV2 = await open(v2, savedV2);
  t.after(() => revivedV2.task.stopForAdmin());
  assert.equal(revivedV2.read().judgments[0].jevTurn.version, V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION);
  await assert.rejects(open(v2, savedV1), /invalid_options/u);
  await assert.rejects(open(v1, savedV2), /invalid_options/u);

  const { privateState, events } = savedV2.queueState;
  const binding = { slots: privateState.graph.slots, strategy: savedV2.strategy, profileSha256: savedV2.options.profileSha256,
    strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY } as const;
  const turn = privateState.judgments[0].turnIndex;
  assert.deepEqual(privateState.judgments[0].jevTurn.plan.troubles[0].humanRequest, { kind: 'hold', turn });
  for (const patch of [
    (state: any) => { delete state.judgments[0].jevTurn.plan.troubles[0].humanRequest; },
    (state: any) => { state.judgments[0].jevTurn.plan.troubles[0].humanRequest.turn = 1; }, // Scripted AI opening.
    (state: any) => { state.judgments[0].jevTurn.plan.troubles[0].humanRequest.turn = turn + 1; },
    (state: any) => { state.judgments[0].jevTurn.version = V26_RUNTIME_VERSION; },
  ]) {
    const invalid = structuredClone(privateState);
    patch(invalid);
    assert.throws(() => validateV26PrivateState(invalid, binding, events), /invalid_state/u);
  }
  const futureRequest = structuredClone(privateState);
  futureRequest.judgments[0].jevTurn.plan.troubles[0].humanRequest.turn = turn + 1;
  assert.deepEqual(validateV26PrivateState(futureRequest, binding), futureRequest);
  futureRequest.judgments[0].jevTurn.plan.troubles[0].humanRequest.turn = 0;
  assert.throws(() => validateV26PrivateState(futureRequest, binding), /invalid_state/u);

  const olderPlanWithExtraField = structuredClone(savedV1.queueState.privateState);
  olderPlanWithExtraField.judgments[0].jevTurn.plan.troubles[0].exampleExtension = true;
  assert.deepEqual(validateV26PrivateState(olderPlanWithExtraField, {
    ...binding, profileSha256: baselineV1Hash, strategyPolicy: V26_STRATEGY_POLICY,
  }, savedV1.queueState.events), olderPlanWithExtraField);
});

test('v2 markers identify partial records for rejection by the legacy restore path', () => {
  assert.ok(hasV26RecordMarker({ options: { participantDialogueProfile: V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE } }));
  assert.ok(hasV26RecordMarker({ queueState: { privateState: { strategyPolicy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY } } }));
  assert.ok(hasV26RecordMarker({ jevTraces: [{ version: V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION }] }));
  assert.ok(hasV26RecordMarker({ attempts: [{ version: V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION }] }));
  assert.ok(hasV26RecordMarker({ judgments: [{ jevTurn: { version: V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION } }] }));
});
