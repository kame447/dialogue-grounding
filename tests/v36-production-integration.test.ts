import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { V36_PARTICIPANT_PROFILE, V36_RUNTIME_VERSION, V36_STATE_VERSION, V37_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import type { V36FamilyParticipantProfile } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { V38_GENERATION_VERSION, V38_PARTICIPANT_PROFILE, V38_RUNTIME_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { V39_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { createV36TurnRuntime } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { V38_COMPARISON_BASE_VARIANT, V38_DEFAULT_VARIANT, validateV38Variant } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { anchors, ownImage } from './support/v26-scenarios/fixtures.ts';
import { FakeDocument } from './support/i159-fake-dom.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { JevLimitError, jevLimitEvent, jevRequestHash } from '../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import type { TrialTurnPorts } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { narrowComparisonForIssue, projectComparisonForPlan } from '../dialogue-model/runtime/jev-strategy-trial/comparison.ts';
import { figuresLabel, linkCurrent, prestage } from '../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/scenes.ts';
import type { JevChoiceInput } from '../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import { createRotationMemoryObserver } from '../dialogue-model/runtime/observation/rotation-memo.ts';
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from '../dialogue-model/runtime/observation/initial-observation-generation.ts';
import { createTrialV2, modelView } from '../dialogue-model/runtime/stimuli/scatter-v2.mjs';
import { createNamingTaskV2 } from '../dialogue-model/runtime/v2/naming-task-v2.mjs';
import { approveReception, canonicalReceptionProtocolV3, createReception, PILOT012_V36_PARTICIPANT_PROFILE, receptionProtocolSha256, receptionSummary, validateReceptionPlan } from '../dialogue-model/runtime/v2/reception.ts';
import type { ReceptionPlanV3, ReceptionProtocolV3 } from '../dialogue-model/runtime/v2/reception.ts';
import { V30_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/v26/contract.ts';
import { isV26ParticipantProfile } from '../dialogue-model/runtime/v26/profile.ts';
import { ParticipantUsageLedger } from '../dialogue-model/runtime/web/participant-usage.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../dialogue-model/runtime/web/participant-usage-policy.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 } from '../dialogue-model/runtime/web/terra-service-tier.ts';
import { handleRequest } from '../workers/research-ai-proxy/src/index.mjs';
import { participantUsageChoices } from '../workers/research-ai-proxy/src/participant-transport.ts';
import { resolveParticipantConfiguration } from '../workers/tangram-experiment/src/participant-configuration.ts';
import { createWorkerParticipantRuntime, matchesWorkerDialogueProfile } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { projectOwnFigures, rotationMemoryFor, rotationMemorySource } from '../workers/tangram-experiment/src/rotation-memory-source.ts';
import { summarizeLatency } from '../workers/tangram-experiment/src/admin/latency.ts';
import { createReceptionAdminPort, createReceptionSettingsPort } from '../workers/tangram-experiment/src/admin/reception-adapter.ts';
import { handleAdmin, type AdminDeps } from '../workers/tangram-experiment/src/admin/routes.ts';
import { renderDetail } from '../workers/tangram-experiment/src/admin/render.ts';
import { summarizeRecord } from '../workers/tangram-experiment/src/admin/summary.ts';
import { renderTurnSheet } from '../workers/tangram-experiment/src/admin/turn-sheet.ts';
import { trialTerminationExpectation } from '../workers/tangram-experiment/src/admin/trial-termination.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';

const oldPin = { schemaVersion: 'participant_model_pin_v1', terraModelId: 'gpt-6.1-terra-2026-11-01',
  lunaModelId: 'gpt-6-luna-2026-10-01', jevModelId: 'typesafe/jev-1.14-20261014' } as const;
const pin = { schemaVersion: 'participant_model_pin_v3', terraModelId: oldPin.terraModelId, jevModelId: oldPin.jevModelId } as const;
const proxyEnv = {
  PARTICIPANT_MODEL_PIN_JSON: JSON.stringify(oldPin), DIALOGUE_MODEL: 'gpt-6-luna', VISION_MODEL: 'gpt-6.1-terra',
  RESEARCH_PROXY_TOKEN: 'synthetic-participant-token-for-v36-mock', UPSTREAM_API_KEY: 'synthetic-v36-test-key',
  RESEARCH_DECISIONS_ENABLED: 'true', OPENROUTER_DECISIONS_API_KEY: 'sk-or-synthetic-v36-choices-mock',
};
const date = '2026-01-01T00:00:00.000Z';
const assignment = '98c8c7e9-289a-4699-b1a0-469241401016';
const firstHuman = '私のほうでは首から背中への辺が違って見えます。';
const practicalHuman = '細かい違いは気にせず、この図形の呼び名で折り合いませんか。';
const acceptHuman = '少し違いますが、その呼び名で決めましょう。';
const moveHuman = '次は右端の図形に進みましょう。';
const speech = 'こちらでは首から背中への辺は緩やかにつながっています。';
const name = '座るラクダ';

function gate() {
  let release!: () => void;
  return { wait: new Promise<void>(resolve => { release = resolve; }), release };
}
async function eventually(ready: () => boolean, timeoutMs = 1_000, pollMs = 5) {
  const deadline = performance.now() + timeoutMs;
  while (!ready() && performance.now() < deadline) await delay(pollMs);
  assert.ok(ready(), 'task did not reach the expected step');
}

async function loadTangramSession() {
  const hook = registerHooks({ resolve(name, context, next) {
    if (name === 'cloudflare:workers') return {
      url: 'data:text/javascript,export class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env}};export class WorkerEntrypoint extends DurableObject {}',
      shortCircuit: true,
    };
    if (name.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const url = new URL(name, context.parentURL);
      if (!existsSync(fileURLToPath(url)) && existsSync(fileURLToPath(url) + '.ts')) return next(url.href + '.ts', context);
    }
    return next(name, context);
  } });
  try {
    return (await import(new URL('../workers/tangram-experiment/src/index.ts', import.meta.url).href)).TangramSession;
  } finally {
    hook.deregister();
  }
}

async function assertWorkerAlarmDisarmed(record: unknown) {
  const TangramSession = await loadTangramSession();
  let deleted = false;
  const storage = {
    async get(key: string) {
      if (key === 'base:owner:v1') return { activeKey: 'active', admissions: { active: { status: 'active', record } } };
    },
    async setAlarm() { assert.fail('A saved v36 pause must not set an alarm'); },
    async deleteAlarm() { deleted = true; },
  };
  const cold = new TangramSession({ storage } as never, {}) as any;
  assert.equal(await cold.hasStoredRecoveryWork(), false);
  await cold.updateRecoveryAlarm(storage);
  assert.equal(deleted, true);
}

async function workerRetry(task: Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['start']>>['task']) {
  const TangramSession = await loadTangramSession();
  const storage = { async get() {} };
  const cold = new TangramSession({ storage } as never, {}) as any;
  cold.baseOwnerStatus = async () => 'registered';
  cold.initialize = async () => {};
  cold.interruptedState = async () => null;
  cold.assignmentSession = () => ({ restore: async () => ({ kind: 'restored', task }) });
  cold.participantState = async () => ({ trial: task.getState() });
  return cold.fetch(new Request('https://offline.invalid/api/retry', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRecordId: task.getState().sessionId }) }));
}

async function workerArchive(record: any) {
  const TangramSession = await loadTangramSession();
  const key = 'record:' + record.recordId;
  const data = new Map([['active', record], [key, record]]);
  const storage = {
    async get(name: string) { return structuredClone(data.get(name)); },
    async put(values: Record<string, unknown>) {
      for (const [name, value] of Object.entries(values)) data.set(name, structuredClone(value));
    },
    async transaction(work: (tx: unknown) => unknown) { return work(storage); },
    async deleteAlarm() {},
  };
  const cold = new TangramSession({ storage, id: { toString: () => 'c'.repeat(64) } } as never, {});
  return { cold, storage, key };
}

async function assertWorkerInterruptionClearsFlight(record: any) {
  const { cold, storage, key } = await workerArchive(record);
  assert.deepEqual(await cold.adminForceEndRecord(record.recordId, trialTerminationExpectation(record)!), { ok: true });
  for (const name of [key, 'active']) {
    const ended = await storage.get(name);
    assert.equal(ended.status, 'interrupted');
    assert.equal(ended.queueState.privateState.inFlightTurn, null);
    assert.deepEqual(ended.jevTraces, record.jevTraces);
    assert.deepEqual(ended.events, record.events);
  }
}

function choices(request: JevChoiceInput, firstFigure: string, nextFigure: string, step: number) {
  const overrides = prestage(request, [[4, 7, 8].includes(step) ? nextFigure : firstFigure], field => {
    if (field.startsWith('new_gap_') && step === 1) return 'explicit';
    if (field.startsWith('new_gap_') && step === 5) return 'unnarrowed';
    if (field.startsWith('new_target_') && [1, 5].includes(step)) return figuresLabel(request, [firstFigure]);
    return linkCurrent(field, request, [4, 7, 8].includes(step) ? 'unrelated' : 'continues');
  });
  return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
    const labels = Object.keys(criteria);
    let preferred = overrides[field];
    if (step === 2 && field.startsWith('practical_binding_')) preferred = labels.find(label => label.startsWith('practical_')) ?? '';
    if (step === 2 && field.startsWith('hold_binding_')) preferred = labels.find(label => label.startsWith('hold_')) ?? '';
    if (step === 3 && field.startsWith('naming_')) preferred = labels.find(label => label.startsWith('agree_practical_')) ?? '';
    if (step === 3 && field.startsWith('parent_coverage_')) preferred = 'covered';
    if (step === 4 && field === 'request_direction') preferred = labels.find(label => /^advance_/u.test(label) && criteria[label].includes(nextFigure)) ?? '';
    if (step === 4 && field === 'turn_plan') preferred = 'human';
    if (step === 4 && field === 'human_destination') preferred = labels.find(label => criteria[label].includes(nextFigure)) ?? '';
    if (step === 2 && field.startsWith('row_stay_')) preferred = 'practical';
    if (step === 5 && field.startsWith('row_stay_')) preferred = 'hold';
    if (step === 6 && field === 'turn_plan') preferred = 'advance';
    if (step === 6 && field === 'advance_destination') preferred = labels.find(label => criteria[label].includes(nextFigure)) ?? '';
    if (step === 6 && field.startsWith('source_advance_')) preferred = 'carry_else_repair_now';
    if (step === 7 && field.startsWith('naming_')) preferred = 'may_propose';
    if (step === 8 && field.startsWith('naming_')) preferred = labels.find(label => label.startsWith('agree_full_')) ?? '';
    if (step === 8 && field === 'turn_plan') preferred = 'revisit';
    const choice = labels.includes(preferred) ? preferred : labels[0];
    return [field, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
  }));
}

function approvalInputs(figureCount: number, profile: string,
  rotationMode: ReceptionProtocolV3['rotationMode']) {
  const protocol = { schemaVersion: 'reception_protocol_v3', protocolId: '86858e4e-93d2-42f9-90ac-f47ccb8fc431', revision: 1,
    allowedOrders: [['repair-first', 'bypass-enabled']], seedPolicy: 'shared', referenceMemory: true,
    betweenTrials: 'none', receptionNumberFormat: 'daily_seq3', rotationMode, figureSetPolicy: 'shared',
    figureSelection: { mode: 'custom', figureIds: ['F1','F2','F3','F4','F5','F6'].slice(0, figureCount) } } as ReceptionProtocolV3;
  const pending = createReception({ receptionId: '1cf03261-d957-43ca-bbef-20d991cae6e0', objectId: 'a'.repeat(64), createdAt: date, number: null });
  const reject = async (): Promise<never> => { throw new Error('Unexpected provider call'); };
  const noopProxy = { participantPolicy: async () => oldPin, participantUsagePolicy: async () => oldPin,
    participantUsagePolicyV3: async () => pin, participantInitialObservationPolicy: async () => INITIAL_OBSERVATION_STRUCTURED_V2,
    participantChat: reject, participantChoices: reject, participantUsageChat: reject,
    participantUsageGeneration: reject, participantUsageChoices: reject };
  const env = { PARTICIPANT_TERRA_ENABLED: 'on', PARTICIPANT_TERRA_ALL_ROLES_ENABLED: 'on',
    PARTICIPANT_TERRA_PROFILE: PARTICIPANT_PRODUCTION_PROFILE, PARTICIPANT_DIALOGUE_PROFILE: profile,
    PARTICIPANT_TERRA_SERVICE_TIER_POLICY: TERRA_TIER_PRE_PUBLICATION_FAST_V1, PARTICIPANT_AI_PROXY: noopProxy };
  return { protocol, pending, env, noopProxy, reject };
}

async function fixture(figureCount: number, profile: V36FamilyParticipantProfile | typeof V30_PARTICIPANT_PROFILE = V36_PARTICIPANT_PROFILE,
  rotationMode: ReceptionProtocolV3['rotationMode'] = 'relative_pm90', approved?: ReceptionPlanV3) {
  const { protocol, pending, env, noopProxy, reject } = approvalInputs(figureCount, approved?.participantDialogueProfile ?? profile, rotationMode);
  const { participant } = await resolveParticipantConfiguration(env, protocol);
  const frozenRotation = rotationMemoryFor(participant, true);
  assert.ok(frozenRotation);
  const expected = { protocolId: protocol.protocolId, revision: protocol.revision, sha256: receptionProtocolSha256(canonicalReceptionProtocolV3(protocol)) };
  const reception = approved ? { plan: validateReceptionPlan(approved) } : await approveReception(pending, { ...participant, rotationMemory: frozenRotation, expectedRevision: 0,
    order: 0, protocol, expected, approvedAt: date, randomSeed: () => 211 });
  assert.equal(reception.plan?.schemaVersion, 'reception_plan_v3');
  const plan = reception.plan as ReceptionPlanV3;
  const status = { step: 1, rejectPublished: true, rejectGenerationOnce: false, blockGeneration: false, blockExtraction: false,
    freezeRecovery: false, omitProposal: false, proposalName: name, generationOutput: undefined as string | undefined,
    failGeneration: false, verboseProbabilities: false, reobserve: false,
    selectChoice: undefined as ((request: JevChoiceInput, field: string, labels: readonly string[]) => string | undefined) | undefined,
    beforeJev: undefined as ((...input: Parameters<TrialTurnPorts['jev']>) => void) | undefined };
  const recoveryDelays: number[] = [];
  const recoveryCallbacks = new Map<ReturnType<typeof setTimeout>, () => void>();
  const generation = gate(), extraction = gate();
  const requests = { jev: [] as JevChoiceInput[], terra: [] as { phase: string; tier: unknown; messages: any[] }[], reobservation: [] as string[] };
  let saved: any, ledger: unknown;
  async function start(index: number, restore: any = null) {
    const { strategy, seed, rotationMode, figureSelection } = plan!.trials[index];
    const trial = createTrialV2({ seed, rotationMode, figureSelection });
    const model = modelView(trial);
    const own = { ownAnchors: model.anchors, ownImage: { mimeType: model.mimeType, base64: model.png.toString('base64') } };
    const slots = own.ownAnchors.map((anchor: { id: string }) => anchor.id);
    ledger ??= restore?.jevLedger;
    const usage = await ParticipantUsageLedger.open({ async read() { return structuredClone(ledger); },
      async update(mutate) { const next = mutate(ledger); ledger = structuredClone(next); return next; } }, assignment, pin, restore?.jevLedger);
    const proxy = { ...noopProxy,
      participantUsageChoices(payload: unknown, expectedModel: string) {
        return participantUsageChoices(proxyEnv, payload, expectedModel, async (_url, init) => {
          const input = JSON.parse(String(init?.body));
          requests.jev.push(input);
          const result = choices(input, slots[0], slots[1], status.step);
          if (status.selectChoice) for (const [field, answer] of Object.entries(result)) {
            const labels = Object.keys(answer.probabilities);
            const choice = status.selectChoice(input, field, labels);
            if (choice !== undefined) {
              assert.ok(labels.includes(choice), `${field} does not offer ${choice}`);
              answer.choice = choice;
              answer.probabilities = Object.fromEntries(labels.map(label => [label, Number(label === choice)]));
            }
          }
          if (status.reobserve && result.reobserve) {
            result.reobserve.choice = slots[0];
            result.reobserve.probabilities = Object.fromEntries(Object.keys(result.reobserve.probabilities).map(label => [label, Number(label === slots[0])]));
          }
          if (status.verboseProbabilities) for (const answer of Object.values(result)) {
            for (const label in answer.probabilities) if (label !== answer.choice) answer.probabilities[label] = 0.019876543210123456;
          }
          return Response.json({ model: expectedModel, answers: result, usage: { prompt_tokens: 6, completion_tokens: 2 } });
        });
      },
      async participantUsageGeneration(payload: unknown, expectedModel: string, tier: any) {
        const response = await handleRequest(new Request('https://offline.invalid/v1/chat/completions', { method: 'POST',
          headers: { Authorization: 'Bearer ' + proxyEnv.RESEARCH_PROXY_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
        proxyEnv, async (_url, init) => {
          const { messages } = JSON.parse(String(init?.body));
          const phase = tier?.phase ?? '';
          requests.terra.push({ phase, tier, messages });
          let text = speech;
          if (phase === 'local_extraction' || phase === 'ai_extraction') {
            if (phase === 'ai_extraction' && status.blockExtraction) await extraction.wait;
            if (phase === 'ai_extraction' && status.rejectPublished) return new Response(null, { status: 503 });
            const quote = messages.at(-1).content;
            text = JSON.stringify({ units: [{ start: 0, end: quote.length, text: quote }] });
          } else if (phase === 'generation') {
            if (status.blockGeneration) await generation.wait;
            if (status.failGeneration) return new Response(null, { status: 503 });
            if (status.rejectGenerationOnce) {
              status.rejectGenerationOnce = false;
              text = '私用の識別子 q_1_0_2 を返します。';
            }
            if (status.step === 2) text = `この形は「${status.proposalName}」と呼びませんか。` +
              (status.omitProposal ? '' : `\n##提案 ${slots[0]} ${status.proposalName}`);
            if (status.step === 7) text = `この形は「帆船」と呼びませんか。\n##提案 ${slots[1]} 帆船`;
            text = status.generationOutput ?? text;
          } else if (phase === 'final_submission') {
            const { ownLedger } = JSON.parse(messages[1].content);
            text = JSON.stringify(Object.fromEntries(slots.map((slot: string) => [slot, ownLedger[slot].name])));
          }
          return Response.json({ model: expectedModel, choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 5, completion_tokens: 3 } });
        }, expectedModel, true, tier, true);
        return { status: response.status, data: await response.json() };
      },
    };
    const serviceTier = { policy: plan!.terraServiceTierPolicy!, calls: [] };
    const runtime = createWorkerParticipantRuntime({ pin, own, proxy, usage, initialObservationGeneration: plan!.initialObservationGeneration,
      participantDialogueProfile: plan.participantDialogueProfile, terraServiceTier: serviceTier, cache: { read: reject, putIfAbsent: reject } });
    const observer = createRotationMemoryObserver({ base: runtime.jevResearch.observer, own,
      project: restore ? () => { throw new Error('A restore must use the saved memo'); } :
        () => projectOwnFigures(trial, own.ownAnchors, rotationMemorySource()!), now: () => new Date(date) });
    const v36 = runtime.jevResearch.v36;
    const task = await createNamingTaskV2({ client: runtime.client, seed, strategy, openingMode: plan!.openingMode,
      referenceMemory: true, memoryPruneVersion: plan!.memoryPruneVersion, rotationMode, figureSelection, createTrial: () => trial,
      runDir: null, jevResearch: { ...runtime.jevResearch, observer: { ...observer, async reobserve(input, options) {
        if (!status.reobserve) return observer.reobserve(input, options);
        requests.reobservation.push(input.figureIds[0]);
        return { observedAt: input.memo.observedAt, issue: input.issue,
          figures: [{ figureId: input.figureIds[0], supports: ['首の辺が緩やかです。'], contradicts: [], unknown: [] }] };
      } }, ...(v36 && { v36: { ...v36, async jev(...input: Parameters<TrialTurnPorts['jev']>) {
        status.beforeJev?.(...input);
        return v36.jev(...input);
      } } }) }, restore,
      recoveryTimers: { set(callback: () => void, ms: number) {
        recoveryDelays.push(ms);
        const timer = setTimeout(() => { recoveryCallbacks.delete(timer); callback(); }, status.freezeRecovery ? 60_000 : 5);
        recoveryCallbacks.set(timer, callback);
        return timer as never;
      }, clear(timer: ReturnType<typeof setTimeout>) { recoveryCallbacks.delete(timer); clearTimeout(timer); } },
      onPersist(record: any) {
        saved = structuredClone({ ...record, options: { ...record.options, ...participant,
          rotationMemory: { pin: frozenRotation, used: frozenRotation } } });
      },
    } as Parameters<typeof createNamingTaskV2>[0]);
    return { task, own, slots, usage, serviceTier };
  }
  return { plan, requests, start, status, generation, extraction, recoveryDelays, record() {
      const raw = structuredClone(saved);
      if (plan.participantDialogueProfile === V38_PARTICIPANT_PROFILE) assert.doesNotThrow(() => researchHash(raw));
      return raw;
    },
    hasTurnOutcome(judgmentCount: number) {
      return saved.queueState.errorCode === 'ai_unavailable' || saved.queueState.privateState.judgments.length === judgmentCount;
    },
    queuedRecovery: () => recoveryCallbacks.size,
    fireRecovery() {
      const next = recoveryCallbacks.entries().next().value;
      assert.ok(next);
      const [timer, callback] = next;
      recoveryCallbacks.delete(timer);
      clearTimeout(timer);
      callback();
    } };
}

for (const count of [3, 4, 5, 6]) test(`v36 Worker and both proxy transports, ${count} figures`, { timeout: 8000 }, async t => {
  const h = await fixture(count);
  const { task, own, slots, usage, serviceTier } = await h.start(0);
  t.after(() => task.stopForAdmin());
  assert.equal(PILOT012_V36_PARTICIPANT_PROFILE, V36_PARTICIPANT_PROFILE);
  assert.equal(isV26ParticipantProfile(V36_PARTICIPANT_PROFILE), false);
  assert.equal(h.plan.participantDialogueProfile, V36_PARTICIPANT_PROFILE);
  assert.equal(h.plan.terraServiceTierPolicy, TERRA_TIER_PRE_PUBLICATION_FAST_V1);
  assert.throws(() => validateReceptionPlan({ ...h.plan, rotationMemory: undefined }));
  assert.equal(h.requests.jev.length + h.requests.terra.length, 0);
  const start = h.record();
  assert.equal(start.queueState.privateState.schemaVersion, V36_STATE_VERSION);
  assert.equal(matchesWorkerDialogueProfile(V36_PARTICIPANT_PROFILE, start), true);
  assert.equal(matchesWorkerDialogueProfile(V30_PARTICIPANT_PROFILE, start), false);
  const index = buildRotationMemoryComparisonIndex(start.queueState.privateState.observationMemo);
  assert.equal(Object.keys(index.recognition.figures).length, count);
  const details = narrowComparisonForIssue(projectComparisonForPlan(index, { referents: slots, destinationFigures: slots }),
    { candidates: [slots[0]], allFigures: slots, publicClues: [] });
  assert.ok('figures' in details && details.figures[slots[0]]['自側の領域'].length);
  task.message(firstHuman, 'client-first');
  await task.whenIdle();
  const end = h.record();
  assert.equal(end.jevTraces.at(-1)?.status, 'committed', JSON.stringify(end.turnTimings));
  assert.equal(end.jevTraces.at(-1)?.version, V36_RUNTIME_VERSION);
  assert.equal(end.queueState.privateState.pendingEvidence.status, 'unassessed');
  assert.ok(h.requests.jev.length >= 2);
  assert.ok(h.requests.jev.every(request => !JSON.stringify(request).includes(own.ownImage.base64) && request.state.length <= 40_000));
  assert.ok(h.requests.jev[0].state.includes('自側の領域'));
  const terra = h.requests.terra.find(request => request.phase === 'generation');
  assert.ok(terra);
  assert.equal(terra.messages.flatMap(message => Array.isArray(message.content) ? message.content : []).filter(part => part.type === 'image_url').length, 1);
  assert.ok(JSON.stringify(terra.messages).includes(own.ownImage.base64));
  assert.ok(terra.messages.every(message => typeof message.content !== 'string' || message.content.length <= 20_000));
  assert.equal(JSON.stringify(task.getState()).includes(own.ownImage.base64), false);
  assert.ok(serviceTier.calls.some((call: { phase: string }) => call.phase === 'local_extraction'));
  assert.ok(usage.snapshot().phases.jev.local.posts > 0);
  assert.ok(usage.snapshot().phases.jev.action_target.posts > 0);
});

for (const condition of [0, 1]) test(`v36 multi-turn publication, restore, P5 and submission, condition ${condition}`, { timeout: 12000 }, async t => {
  const h = await fixture(4);
  const { task, slots } = await h.start(condition);
  t.after(() => { h.generation.release(); h.extraction.release(); task.stopForAdmin(); });
  h.status.blockGeneration = true;
  h.status.blockExtraction = true;
  const first = task.message(firstHuman, 'first');
  assert.equal(task.getState().turnTaking, true);
  assert.equal(task.getState().replyPending, true);
  assert.throws(() => task.message(practicalHuman, 'another'), { code: 'ai_busy' });
  assert.deepEqual(task.message(firstHuman, 'first'), { eventId: first.eventId, duplicate: true });
  await eventually(() => h.requests.terra.some(call => call.phase === 'generation'));
  h.generation.release();
  await eventually(() => h.requests.terra.some(call => call.phase === 'ai_extraction'));
  const running = h.record();
  assert.equal(running.events.at(-1).text, speech);
  assert.equal(task.getState().replyPending, false, 'publication unlocks the composer while extraction runs');
  assert.equal(running.queueState.privateState.deferredAiExtraction.state, 'running');
  h.status.step = 2;
  assert.equal(task.message(practicalHuman, 'second').duplicate, false);
  h.status.blockGeneration = false;
  h.status.blockExtraction = false;
  h.extraction.release();
  await task.whenIdle();
  const beforeRestore = h.record();
  const trace = beforeRestore.jevTraces.at(-1);
  assert.equal(trace.status, 'committed', JSON.stringify(beforeRestore.turnTimings));
  assert.ok(trace.planIssues.some((issue: any) => issue.action === 'practical' && issue.origin === 'human'), JSON.stringify(trace));
  assert.deepEqual(trace.practicalNameFigures, [slots[0]]);
  assert.equal(beforeRestore.queueState.privateState.pendingEvidence.status, 'unassessed');
  assert.equal(beforeRestore.events.at(-1).text, `この形は「${name}」と呼びませんか。`);
  assert.equal(beforeRestore.queueState.privateState.ledger[slots[0]].status, 'unassigned');
  task.stopForAdmin();
  const restored = (await h.start(condition, beforeRestore)).task;
  t.after(() => restored.stopForAdmin());
  assert.deepEqual(restored.getState().events, task.getState().events);
  h.status.rejectPublished = false;
  h.status.step = 3;
  restored.message(acceptHuman, 'accept');
  await restored.whenIdle();
  assert.deepEqual(h.record().queueState.privateState.ledger[slots[0]], { status: 'agreed', name });
  assert.equal(h.record().queueState.privateState.trialState.memory.naming.agreements.at(-1).mode, 'practical');
  assert.equal(h.record().queueState.privateState.pendingEvidence.status, 'assessed');
  h.status.step = 4;
  restored.message(moveHuman, 'move');
  await restored.whenIdle();
  assert.equal(h.record().jevTraces.at(-1).root, 'human');
  assert.equal(h.record().jevTraces.at(-1).destination.figureId, slots[1]);
  const humanNames = Object.fromEntries(restored.getState().scene.shapes.map((shape: { id: string }) => [shape.id, name]));
  await restored.submitHuman({ names: humanNames });
  const final = h.record();
  assert.equal(final.status, 'completed');
  assert.equal(final.aiSubmission[slots[0]], name);
  assert.ok(final.scoring?.result);
  const html = renderTurnSheet(final, summarizeLatency(final), { escape: String, time: String });
  assert.match(html, /計画入力方式.*compact_with_evidence/su);
  assert.match(html, /論点の扱い.*practical.*human/su);
  assert.match(html, /前段のJev判断の時間/u);
});

test('admin profile selection freezes v39 for both trials across a switch to v36', { timeout: 15000 }, async () => {
  const TangramSession = await loadTangramSession();
  const { AdminIndex } = await import(new URL('../workers/tangram-experiment/src/index.ts', import.meta.url).href);
  const { protocol, env } = approvalInputs(4, V36_PARTICIPANT_PROFILE, 'relative_90_180_270');
  function storage() {
    const map = new Map<string, unknown>();
    return {
      async get(key: string) { return structuredClone(map.get(key)); },
      async put(entries: Record<string, unknown>) { for (const [k,v] of Object.entries(entries)) map.set(k, structuredClone(v)); },
      async list({ prefix }: { prefix: string }) { return new Map([...map].filter(([k]) => k.startsWith(prefix))); },
      async transaction(fn: (tx: unknown) => Promise<unknown>) { return fn(this); },
    };
  }
  const index = new AdminIndex({ storage: storage() }, env);
  const { schemaVersion, protocolId, revision, ...fields } = protocol;
  const owners = new Map<string, InstanceType<typeof TangramSession>>();
  const receptions = createReceptionAdminPort({ index, owner: id => owners.get(id) ?? null, readSettings: () => index.readReceptionSettings() });
  const token = 'synthetic-admin-test-token-01234567890123456789', origin = 'https://admin.invalid';
  const deps: AdminDeps = { token, limiter: { async limit() { return { success: true }; } }, receptionSettings: createReceptionSettingsPort(index),
    participantDialogueProfile: env.PARTICIPANT_DIALOGUE_PROFILE, receptions, summarizeLatency,
    async listPage() { return { items: [], next: null }; }, async getSummary() { return null; },
    async getRecord() { return null; }, async deleteRecord() { assert.fail(); }, async audit() { return []; } };
  const headers = { Authorization: 'Bearer ' + token, Origin: origin };
  async function select(value: string, expectedRevision: number, expected: string) {
    const request = new Request(origin + '/admin/reception-settings/dialogue-profile', { method: 'POST', headers,
      body: new URLSearchParams({ value, expectedRevision: String(expectedRevision) }) });
    assert.equal((await handleAdmin(request, deps)).status, 303);
    for (const path of ['/admin/reception-settings', '/admin/receptions']) {
      const response = await handleAdmin(new Request(origin + path, { headers }), deps);
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.ok(html.includes('新規受付の対話バージョン：' + expected.replace('participant_dialogue_', '')));
      if (path.endsWith('settings')) assert.ok(html.includes('dialogue-profile" class="actions"><input type="hidden" name="expectedRevision" value="' + (expectedRevision + 1) + '"'));
    }
  }
  async function pending(objectId: string) {
    const store = storage();
    const reception = createReception({ receptionId: crypto.randomUUID(), objectId, createdAt: date, number: null });
    await store.put({ 'reception:v1': reception });
    const owner = new TangramSession({ storage: store, id: { toString: () => objectId } },
      { ...env, ADMIN_INDEX: { get: () => index, idFromName: () => 'admin' } });
    owners.set(objectId, owner);
    await index.upsertReception(receptionSummary(reception));
    return { owner, id: reception.receptionId };
  }
  async function list() {
    const response = await handleAdmin(new Request(origin + '/admin/receptions', { headers }), deps);
    assert.equal(response.status, 200);
    return new FakeDocument(await response.text());
  }
  function permit(page: FakeDocument, id: string, port = receptions) {
    const path = '/admin/reception/' + id + '/approve';
    const form = page.root.querySelector('form[action="' + path + '"]');
    assert.ok(form);
    const body = new URLSearchParams({ order: '0', confirm: id.slice(0, 8) });
    for (const input of form.querySelectorAll('input[type="hidden"]')) body.append(input.getAttribute('name')!, input.getAttribute('value')!);
    const request = new Request(origin + path, { method: 'POST', headers: { ...headers, Accept: 'application/json' }, body });
    return handleAdmin(request, { ...deps, receptions: port });
  }
  for (const value of [V37_PARTICIPANT_PROFILE, V38_PARTICIPANT_PROFILE, 'default']) {
    const request = new Request(origin + '/admin/reception-settings/dialogue-profile', { method: 'POST', headers,
      body: new URLSearchParams({ value, expectedRevision: '0' }) });
    assert.equal((await handleAdmin(request, deps)).status, 400);
    assert.equal((await index.readReceptionSettings()).dialogueProfile, undefined);
  }
  await select(V39_PARTICIPANT_PROFILE, 0, V39_PARTICIPANT_PROFILE);
  assert.equal((await index.saveReceptionProtocol({ expectedRevision: 0, fields })).ok, true);
  const { owner: first, id: a } = await pending('a'.repeat(64));
  const { owner: second, id: b } = await pending('b'.repeat(64));
  const selected = await list();
  assert.ok(selected.body.textContent.includes('新規受付の対話バージョン：v39_jev_strategy'));
  assert.equal((await permit(selected, a)).status, 200);
  const frozen = await first.adminReception();
  assert.equal(frozen.plan.participantDialogueProfile, V39_PARTICIPANT_PROFILE);
  assert.match(frozen.plan.v39Pin.profileSha256, /^[a-f0-9]{64}$/u);
  const before = await second.adminReception();
  const shown = await receptions.protocol();
  assert.ok(shown.configured);
  await select(V36_PARTICIPANT_PROFILE, 1, V36_PARTICIPANT_PROFILE);
  // Check both read points. A route that read before the switch still calls the real owner after it.
  async function rejected(port = receptions) {
    const stale = await permit(selected, b, port);
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { error: 'protocol_changed' });
    assert.deepEqual(await second.adminReception(), before);
  }
  await rejected();
  await rejected({ ...receptions, protocol: async () => shown });
  // A legacy form shown before any profile was saved has no revision field.
  const { dialogueProfile, ...unsaved } = shown;
  assert.equal(dialogueProfile?.revision, 1);
  selected.root.querySelector('tr[data-id="' + b + '"]')!.querySelector('input[name="dialogueProfileRevision"]')!.remove();
  await rejected({ ...receptions, protocol: async () => unsaved });
  assert.equal((await permit(await list(), b)).status, 200);
  assert.equal(env.PARTICIPANT_DIALOGUE_PROFILE, V36_PARTICIPANT_PROFILE);
  assert.deepEqual(await first.adminReception(), frozen);
  for (const [owner, expected] of [[first,V39_PARTICIPANT_PROFILE],[second,V36_PARTICIPANT_PROFILE]] as const) {
    const plan = (await owner.adminReception()).plan as ReceptionPlanV3;
    assert.equal(plan.participantDialogueProfile, expected);
    assert.deepEqual(plan.trials.map(trial => trial.strategy), ['repair-first', 'bypass-enabled']);
    assert.equal(Object.hasOwn(plan, 'v39Pin'), expected === V39_PARTICIPANT_PROFILE);
  }
});

test('saved v38 and v36 plans retain publication and 帆 naming on restore in both trials', { timeout: 15000 }, async t => {
  for (const [expected, version] of [[V38_PARTICIPANT_PROFILE,V38_RUNTIME_VERSION],
    [V36_PARTICIPANT_PROFILE,V36_RUNTIME_VERSION]] as const) {
    const historical = await fixture(4, expected, 'relative_90_180_270');
    const plan = validateReceptionPlan(structuredClone(historical.plan)) as ReceptionPlanV3;
    assert.equal(Object.hasOwn(plan, 'v39Pin'), false);
    assert.equal(plan.participantDialogueProfile, expected);
    assert.deepEqual(plan.trials.map(trial => trial.strategy), ['repair-first', 'bypass-enabled']);
    for (const [i, trial] of plan.trials.entries()) {
      const h = await fixture(4, V36_PARTICIPANT_PROFILE, trial.rotationMode, plan);
      h.status.rejectPublished = false;
      const { task, slots } = await h.start(i);
      t.after(() => task.stopForAdmin());
      h.status.step = 9;
      h.status.selectChoice = (_request, field) => field === 'naming_0' ? 'may_propose' : undefined;
      h.status.generationOutput = 'これは「帆」でどう？\n##提案 ' + slots[0] + ' 帆';
      task.message('大きく広がっていて、帆みたい。', 'offer');
      await task.whenIdle();
      const saved = h.record();
      assert.equal(saved.strategy, trial.strategy);
      assert.equal(saved.jevTraces.at(-1).status, 'committed');
      assert.equal(saved.jevTraces.at(-1).version, version);
      assert.equal(saved.events.at(-1).text, 'これは「帆」でどう？');
      assert.ok(matchesWorkerDialogueProfile(expected, saved));
      const naming = saved.queueState.privateState.trialState.memory.naming;
      assert.equal(naming.proposals[0].name, '帆');
      const latency = summarizeLatency(saved);
      const summary = summarizeRecord({ ...saved, recordId: assignment }, 'a'.repeat(64), latency);
      assert.ok(renderDetail(saved, summary, latency).includes('<dt>対話バージョン</dt><dd>' + expected.replace('participant_dialogue_', '') + '</dd>'));
      task.stopForAdmin();
      const restored = (await h.start(i, saved)).task;
      t.after(() => restored.stopForAdmin());
      assert.deepEqual(restored.getState().events, task.getState().events);
      assert.deepEqual(h.record().queueState.privateState.trialState.memory.naming, naming);
      h.status.generationOutput = 'じゃあ「帆」にしよう。';
      h.status.selectChoice = (_request, field, labels) => field === 'naming_0' ? labels.find(l => l.startsWith('agree_full_')) : undefined;
      restored.message('「帆」で決まりだね。', 'agree');
      await restored.whenIdle();
      assert.equal(h.record().jevTraces.at(-1).status, 'committed');
      assert.equal(h.record().jevTraces.at(-1).version, version);
      assert.deepEqual(h.record().queueState.privateState.ledger[slots[0]], { status: 'agreed', name: '帆' });
    }
  }
});

test('v36 initial Jev requests match byte-for-byte across the two conditions', async t => {
  const histories = [];
  for (const condition of [0, 1]) {
    const h = await fixture(6);
    const { task } = await h.start(condition);
    t.after(() => task.stopForAdmin());
    task.message(firstHuman);
    await task.whenIdle();
    assert.equal(h.record().jevTraces.at(-1)?.status, 'committed');
    histories.push(JSON.stringify(h.requests.jev));
  }
  assert.equal(histories[0], histories[1]);
});

test('v37 keeps a human naming source across restore and submits the adopted name in both conditions', async t => {
  const requests = [];
  for (const condition of [0, 1]) {
    const h = await fixture(3, V37_PARTICIPANT_PROFILE);
    const { task, slots } = await h.start(condition);
    t.after(() => task.stopForAdmin());
    h.status.step = 9;
    const name = '風見鶏';
    h.status.selectChoice = (_request, field, labels) => field === 'partner_name_proposal' ? labels.find(label => label.startsWith('keep_'))
      : field === 'naming_0' ? 'may_propose' : undefined;
    // Exercise re-reporting a human's name through the AI's proposal channel, even when the model ignores the instruction.
    h.status.generationOutput = `「${name}」という案だね。どちらかな？\n##提案 ${slots[0]} ${name}`;
    task.message(`「${name}」にしよう。`, 'offer');
    await task.whenIdle();
    const before = h.record();
    const namingBefore = before.queueState.privateState.trialState.memory.naming;
    const [source] = namingBefore.unadoptedHumanProposalQuoteIds;
    assert.ok(source);
    assert.match(source, /^q_2_/u);
    assert.deepEqual(namingBefore.proposals, []);
    assert.deepEqual(namingBefore.agreements, []);
    assert.equal(before.jevTraces.at(-1).recordedProposal, null);
    assert.doesNotMatch(before.events.at(-1).text, /##/u);
    assert.match(h.requests.terra.find(call => call.phase === 'generation')?.messages[0].content, /決定や採用を表明しない/u);
    task.stopForAdmin();

    const restored = (await h.start(condition, before)).task;
    t.after(() => restored.stopForAdmin());
    h.status.selectChoice = (_request, field) => field === `partner_proposal_${source}` ? 'adopt_full' : undefined;
    h.status.generationOutput = `「${name}」で決まりだね。\n##採用 miss ${name}`;
    restored.message('角が四つある方だよ。', 'invalid-report');
    await restored.whenIdle();
    const unbound = h.record();
    assert.equal(unbound.events.at(-1).text, `「${name}」で決まりだね。`);
    assert.deepEqual(unbound.queueState.privateState.trialState.memory.naming.agreements, []);
    assert.deepEqual(unbound.queueState.privateState.trialState.memory.naming.unadoptedHumanProposalQuoteIds, [source]);

    h.status.generationOutput = `角が四つの方を「${name}」にしよう。\n##採用 ${slots[0]} ${name}`;
    restored.message(`そう、${name}の羽みたいな小さい角もある方。`, 'identify');
    await restored.whenIdle();
    const after = h.record();
    const agreement = after.queueState.privateState.trialState.memory.naming.agreements.at(-1);
    assert.deepEqual(agreement.proposal, { figureId: slots[0], name, quoteId: source, proposedBy: 'human', turn: 2 });
    assert.equal(agreement.evidenceQuoteId, source);
    assert.equal(agreement.turn, after.events.at(-1).seq);
    assert.equal(after.queueState.privateState.trialState.memory.naming.unadoptedHumanProposalQuoteIds.length, 0);
    assert.doesNotMatch(after.events.at(-1).text, /##|s-[0-9a-f]{4}/u);
    await restored.submitHuman({ names: Object.fromEntries(restored.getState().scene.shapes.map((shape: { id: string }) => [shape.id, name])) });
    assert.equal(h.record().aiSubmission[slots[0]], name);
    requests.push(JSON.stringify(h.requests.jev));
  }
  assert.equal(requests[0], requests[1]);
});

test('v37 records the AI proposal at the naming phrase and keeps name responses local', async t => {
  const h = await fixture(3, V37_PARTICIPANT_PROFILE);
  const { task, slots } = await h.start(0);
  t.after(() => task.stopForAdmin());
  h.status.step = 9;
  async function exchange(human: string, ai: string, choose: typeof h.status.selectChoice = undefined) {
    h.status.selectChoice = choose;
    h.status.generationOutput = ai;
    const firstRequest = h.requests.jev.length;
    const source = task.message(human).eventId;
    await task.whenIdle();
    assert.equal(h.record().jevTraces.at(-1).status, 'committed');
    return { turn: Number(source?.split('-')[1]), requests: h.requests.jev.slice(firstRequest) };
  }
  const namingLabels = (requests: JevChoiceInput[], field: string, turn: number) => requests.flatMap(request =>
    Object.keys(request.questions[field]?.criteria ?? {}).filter(label => label.startsWith('agree_') && label.includes(`_q_${turn}_`)));
  const say = '帆みたいに見える。切り欠きはある？ 呼び名は「帆」でどう？';
  await exchange('大きく広がっていて、帆みたい。', `${say}\n##提案 ${slots[0]} 帆`,
    (_request, field) => field === 'naming_0' ? 'may_propose' : undefined);
  const first = h.record();
  const start = say.indexOf('「帆」') + 1;
  assert.equal(first.queueState.privateState.trialState.memory.naming.proposals[0].quoteId, `q_${first.events.at(-1).seq}_${start}_${start + 1}`);
  const partial = await exchange('形はそう。名前は考えたい。', 'じゃあ別の形を見よう。こちらは切り欠きが二つある？');
  assert.ok(namingLabels(partial.requests, 'naming_0', partial.turn).length > 0);
  assert.equal(h.record().queueState.privateState.ledger[slots[0]].status, 'unassigned');
  const opposite = await exchange('そうだね。', 'これは何と呼ぼうか？');
  assert.deepEqual(namingLabels(opposite.requests, 'naming_0', opposite.turn), []);
  const solicit = await exchange('「小舟」はどう？', `いいね、「小舟」にしよう。\n##採用 ${slots[1]} 小舟`,
    (_request, field, labels) => field === 'partner_name_proposal' ? labels.find(label => label.startsWith('adopt_full_')) : undefined);
  assert.deepEqual(namingLabels(solicit.requests, 'naming_0', solicit.turn), []);
  assert.deepEqual(h.record().queueState.privateState.ledger[slots[1]], { status: 'agreed', name: '小舟' });
  await exchange('さっきの「帆」でいいよ。', 'うん、「帆」で決まり。', (_request, field, labels) =>
    field === 'naming_0' ? labels.find(label => label.startsWith('agree_full_')) : undefined);
  assert.deepEqual(h.record().queueState.privateState.ledger[slots[0]], { status: 'agreed', name: '帆' });
  await exchange('最後の形は「灯台」にしよう。', `残りは「灯台」だね。\n##採用 ${slots[2]} 灯台`,
    (_request, field, labels) => field === 'partner_name_proposal' ? labels.find(label => label.startsWith('adopt_elimination_')) : undefined);
  const last = h.record().queueState.privateState.trialState.memory.naming.agreements.at(-1);
  assert.equal(last.mode, 'elimination');
  assert.deepEqual(last.eliminationDependencies.map((item: { figureId: string }) => item.figureId).sort(), [slots[0], slots[1]].sort());
});

test('v37 uses Jev’s separate decisions for a confirmation and naming proposal in the same reply', async t => {
  const cases = [
    { reply: '切り欠きは合ってるよ。名前はもう少し考えたい。', identify: true, agree: false },
    { reply: '形はまだ自信がないけれど、呼び名はそれでいいよ。', identify: false, agree: true },
    { reply: '切り欠きも同じだし、呼び名もそれでいいよ。', identify: true, agree: true },
    { reply: 'うん。', identify: false, agree: false },
  ];
  for (const { reply, identify, agree } of cases) await t.test(reply, async scenario => {
    const h = await fixture(3, V37_PARTICIPANT_PROFILE);
    const { task, slots } = await h.start(0);
    scenario.after(() => task.stopForAdmin());
    h.status.selectChoice = (_request, field) => field === 'naming_0' ? 'may_propose' : undefined;
    h.status.generationOutput = `上に切り欠きがある形かな？ 「やぐら」と呼ぶのはどう？\n##提案 ${slots[0]} やぐら`;
    task.message('どの形のことを言っているか分からない。', 'open');
    await task.whenIdle();
    const before = h.record();
    const issues = before.queueState.privateState.trialState.memory.issues;
    assert.ok(issues.some((issue: { resolution: unknown }) => issue.resolution === null));

    h.status.step = 9;
    h.status.selectChoice = (request, field, labels) => {
      if (field === 'naming_0' && agree) return labels.find(label => label.startsWith('agree_full_'));
      if (/^resolve_\d+$/u.test(field) && identify) return labels.find(label => request.questions[field].criteria[label].includes('q_4_'));
      return undefined;
    };
    h.status.generationOutput = '了解。';
    task.message(reply, 'reply');
    await task.whenIdle();
    const after = h.record().queueState.privateState;
    assert.equal(after.trialState.memory.issues.some((issue: { resolution: { evidence: string[] } | null }) =>
      issue.resolution?.evidence.some(id => id.startsWith('q_4_'))), identify);
    assert.equal(after.ledger[slots[0]].status === 'agreed', agree);
  });
});

test('the same Worker still restores a pinned v30 trial and accepts a second message while a reply is pending', async t => {
  const old = await fixture(4, V30_PARTICIPANT_PROFILE);
  const { task } = await old.start(0);
  const record = old.record();
  assert.equal(record.options.participantDialogueProfile, V30_PARTICIPANT_PROFILE);
  assert.equal(matchesWorkerDialogueProfile(V30_PARTICIPANT_PROFILE, record), true);
  assert.equal(matchesWorkerDialogueProfile(V36_PARTICIPANT_PROFILE, record), false);
  task.stopForAdmin();
  const restored = (await old.start(0, record)).task;
  t.after(() => restored.stopForAdmin());
  assert.equal(restored.getState().turnTaking, undefined);
  assert.ok(restored.message(firstHuman, 'legacy-first').eventId);
  assert.equal(restored.getState().replyPending, true);
  assert.ok(restored.message(practicalHuman, 'legacy-second').eventId);
  restored.stopForAdmin();
  const v36 = await fixture(4);
  await assert.rejects(v36.start(0, record), { code: 'invalid_options' });
});

for (const condition of [0, 1]) test(`v36 holds, carries and revisits according to condition ${condition}`, { timeout: 8000 }, async t => {
  const h = await fixture(4);
  const { task, slots } = await h.start(condition);
  t.after(() => task.stopForAdmin());
  const play = async (step: number, text: string) => {
    h.status.step = step;
    task.message(text);
    await task.whenIdle();
    const trace = h.record().jevTraces.at(-1);
    assert.equal(trace.status, 'committed', JSON.stringify(h.record().turnTimings));
    return trace;
  };
  const hold = await play(5, 'こちらでは首から背中へまっすぐつながって見えます。');
  assert.equal(hold.planIssues[0]?.action, condition === 0 ? 'repair_now' : 'hold', JSON.stringify(hold));
  const carry = await play(6, 'もう一度見ても首から背中への辺はやはり違って見えます。');
  assert.equal(carry.root, condition === 0 ? 'stay' : 'advance', JSON.stringify(carry));
  assert.equal(carry.planIssues[0].action, condition === 0 ? 'repair_now' : 'carry');
  if (condition === 0) return;
  assert.equal(carry.destination.figureId, slots[1]);
  await play(7, '帆のある形は同じです。');
  const revisit = await play(8, 'はい、帆船で決まりですね。');
  assert.equal(revisit.root, 'revisit', JSON.stringify(revisit));
  assert.equal(revisit.destination.issueId, hold.planIssues[0].id);
  assert.equal(revisit.revisitOpportunity, true);
  assert.ok(h.record().queueState.privateState.trialState.memory.issues[0].attempts.some((attempt: any) => attempt.kind === 'revisit'));
});

test('v36 automatically retries unsafe generation with the same validated Jev choices', { timeout: 8000 }, async t => {
  const h = await fixture(4);
  const { task } = await h.start(0);
  t.after(() => task.stopForAdmin());
  h.status.rejectGenerationOnce = true;
  task.message(firstHuman);
  await task.whenIdle();
  const record = h.record();
  assert.deepEqual(record.jevTraces.map((trace: any) => trace.status), ['error', 'committed']);
  assert.equal(record.jevTraces[0].errorCode, 'unsafe_generation');
  assert.equal(h.requests.terra.filter(call => call.phase === 'generation').length, 2);
  assert.equal(h.requests.jev.filter(request => request.questions.attention).length, 1);
  assert.equal(h.requests.jev.filter(request => request.questions.turn_plan).length, 1);
  assert.equal(record.events.at(-1).text, speech);
  assert.equal(JSON.stringify(record).includes('私用の識別子'), false);
});

test('v36 restore settles a running post-publication extraction as unassessed without a duplicate RPC', { timeout: 8000 }, async t => {
  const h = await fixture(3);
  const { task } = await h.start(0);
  h.status.blockExtraction = true;
  t.after(() => { h.extraction.release(); task.stopForAdmin(); });
  task.message(firstHuman);
  await eventually(() => h.requests.terra.some(call => call.phase === 'ai_extraction'));
  const beforeRestart = JSON.parse(JSON.stringify(h.record()));
  assert.equal(beforeRestart.queueState.privateState.deferredAiExtraction.state, 'running');
  task.stopForAdmin();
  h.extraction.release();
  const restored = (await h.start(0, beforeRestart)).task;
  t.after(() => restored.stopForAdmin());
  await restored.whenIdle();
  assert.equal(h.requests.terra.filter(call => call.phase === 'ai_extraction').length, 1);
  assert.equal(restored.getState().events.at(-1).text, speech);
  assert.equal(h.record().queueState.privateState.pendingEvidence.status, 'unassessed');
  assert.equal(h.record().deferredAiExtractionTimings.at(-1).status, 'delivery_unknown');
  const altered = h.record();
  altered.queueState.privateState.trialState.approvalSha256 = '0'.repeat(64);
  await assert.rejects(h.start(0, altered), { code: 'invalid_options' });
});

test('a cold v36 restart reuses every saved Jev send after an unpublished generation failure', { timeout: 8000 }, async t => {
  const h = await fixture(4);
  const { task } = await h.start(0);
  t.after(() => task.stopForAdmin());
  h.status.freezeRecovery = true;
  h.status.rejectGenerationOnce = true;
  h.status.reobserve = true;
  h.status.beforeJev = () => {
    const last = h.requests.jev.at(-1);
    if (last) assert.ok(h.record().queueState.privateState.inFlightTurn.calls[jevRequestHash(last)],
      'a completed send must be durable before the next provider call');
  };
  const first = task.message(firstHuman, 'cold-retry');
  await eventually(() => h.record().queueState.errorCode === 'ai_unavailable');
  const archived = JSON.parse(JSON.stringify(h.record()));
  const checkpoint = archived.queueState.privateState.inFlightTurn;
  assert.equal(checkpoint.humanEventId, first.eventId);
  assert.equal(checkpoint.fault, null);
  assert.equal(checkpoint.semanticUnits.at(-1).text, firstHuman);
  assert.equal(checkpoint.reobservation.result.figures[0].figureId, h.requests.reobservation[0]);
  assert.ok(h.requests.jev.length >= 2);
  assert.deepEqual(Object.keys(checkpoint.calls), h.requests.jev.map(jevRequestHash));
  assert.equal(archived.events.at(-1).speaker, 'human');
  const firstAttemptJev = h.requests.jev.length;
  task.stopForAdmin();
  h.status.freezeRecovery = false;
  const restored = (await h.start(0, archived)).task;
  t.after(() => restored.stopForAdmin());
  await restored.whenIdle();
  const record = h.record();
  assert.equal(h.requests.jev.length, firstAttemptJev, 'a new task process does not repeat a successful Jev POST');
  assert.equal(h.requests.terra.filter(call => call.phase === 'local_extraction').length, 1);
  assert.equal(h.requests.reobservation.length, 1);
  assert.equal(h.requests.terra.filter(call => call.phase === 'generation').length, 2);
  assert.equal(record.events.filter((event: { text: string }) => event.text === speech).length, 1);
  assert.equal(record.queueState.privateState.inFlightTurn, null);
  assert.deepEqual(record.queueState.pendingHumanEventIds, []);
  assert.deepEqual(record.jevTraces.map((trace: { status: string }) => trace.status), ['error', 'committed']);
});

for (const kind of ['limit_paused', 'deterministic_fault']) test(`v36 ${kind} survives eviction without an auto retry and permits explicit recovery or final submission`,
  { timeout: 8000 }, async t => {
    const h = await fixture(4);
    const { task } = await h.start(0);
    t.after(() => task.stopForAdmin());
    h.status.beforeJev = request => {
      if (kind === 'limit_paused') throw new JevLimitError(jevLimitEvent({ ...request, state: '長'.repeat(40_001) })!);
      if (!h.requests.jev.length) return;
      throw Object.assign(new Error('provider supplies no valid configuration'), { code: 'invalid_options' });
    };
    const pending = task.message(firstHuman, 'paused-message');
    await task.whenIdle();
    const record = h.record();
    const flight = record.queueState.privateState.inFlightTurn;
    assert.equal(flight.fault.kind, kind);
    if (kind === 'limit_paused') assert.equal(flight.fault.stage, 'prestage');
    assert.match(flight.fault.requestHash, /^[a-f0-9]{64}$/u);
    assert.deepEqual(record.queueState.pendingHumanEventIds, [pending.eventId]);
    assert.equal(Object.hasOwn(record, 'dialogueInterruption'), false);
    await assertWorkerAlarmDisarmed(record);
    assert.equal(task.hasRecoveryWork(), false);
    assert.equal(task.getState().recovering, undefined);
    assert.equal(task.getState().replyPending, true);
    assert.equal(task.getState().aiStatus, 'error');
    assert.equal(task.getState().recoveryPaused, 'paused');
    const sent = kind === 'limit_paused' ? 0 : 1;
    assert.equal(h.requests.jev.length, sent);
    assert.equal(Object.keys(flight.calls).length, sent);
    if (kind === 'limit_paused') assert.deepEqual(flight.fault.exceeded, ['stateChars']);
    const html = renderTurnSheet(record, summarizeLatency(record), { escape: String, time: String });
    assert.match(html, kind === 'limit_paused' ? /上限待機.*stateChars/su : /決定的失敗.*invalid_options/su);
    const corrupt = structuredClone(record);
    corrupt.queueState.privateState.inFlightTurn.humanEventId = 'event-999';
    assert.equal(matchesWorkerDialogueProfile(V36_PARTICIPANT_PROFILE, corrupt), false);

    task.stopForAdmin();
    const restored = (await h.start(0, record)).task;
    t.after(() => restored.stopForAdmin());
    const timers = h.recoveryDelays.length;
    await delay(25);
    assert.equal(h.recoveryDelays.length, timers);
    assert.equal(h.requests.jev.length, sent);
    assert.deepEqual(h.record().queueState.privateState.inFlightTurn, flight);
    assert.deepEqual(restored.message(firstHuman, 'paused-message'), { eventId: pending.eventId, duplicate: true });
    if (kind === 'limit_paused') {
      h.status.beforeJev = undefined;
      await restored.retry();
      await restored.whenIdle();
      const resumed = h.record();
      assert.equal(resumed.events.filter((event: { text: string }) => event.text === speech).length, 1);
      assert.equal(resumed.queueState.privateState.inFlightTurn, null);
      assert.equal(Object.hasOwn(resumed, 'dialogueInterruption'), false);
    } else {
      const names = Object.fromEntries(restored.getState().scene.shapes.map(({ id }: { id: string }) => [id, null]));
      await restored.submitHuman({ names });
      const completed = h.record();
      assert.equal(completed.status, 'completed');
      assert.equal(completed.events.at(-1).text, firstHuman);
      assert.deepEqual(completed.queueState.pendingHumanEventIds, [pending.eventId]);
      assert.equal(completed.queueState.privateState.inFlightTurn, null);
      assert.equal(completed.jevTraces.at(-1).recoveryKind, kind);
      assert.equal(h.requests.jev.length, sent);
      restored.stopForAdmin();
      const coldCompleted = (await h.start(0, completed)).task;
      t.after(() => coldCompleted.stopForAdmin());
      await coldCompleted.whenIdle();
      assert.equal(coldCompleted.getState().status, 'completed');
      assert.equal(h.requests.terra.filter(call => call.phase === 'final_submission').length, 1);
    }
  });

test('v36 publishes a P5 reply when Terra omits its proposal report', { timeout: 8000 }, async t => {
  const h = await fixture(4);
  const { task, slots } = await h.start(0);
  t.after(() => task.stopForAdmin());
  task.message(firstHuman);
  await task.whenIdle();
  h.status.step = 2;
  h.status.omitProposal = true;
  task.message(practicalHuman);
  await task.whenIdle();
  const saved = h.record();
  const trace = saved.jevTraces.at(-1);
  assert.equal(trace.status, 'committed');
  assert.deepEqual(trace.practicalNameFigures, [slots[0]]);
  assert.equal(trace.proposalStatus, 'missing_report');
  assert.equal(trace.recordedProposal, null);
  assert.equal(saved.events.at(-1).text, `この形は「${name}」と呼びませんか。`);
  assert.equal(saved.queueState.privateState.ledger[slots[0]].status, 'unassigned');
  assert.equal(h.requests.terra.filter(call => call.phase === 'generation').length, 2);
  assert.equal(saved.queueState.privateState.inFlightTurn, null);
});

test('v36 publishes an overlong naming report’s public reply without recording the proposal', { timeout: 8000 }, async t => {
  const h = await fixture(4);
  const { task, slots } = await h.start(0);
  t.after(() => task.stopForAdmin());
  task.message(firstHuman);
  await task.whenIdle();
  h.status.step = 2;
  h.status.proposalName = '長'.repeat(201);
  task.message(practicalHuman);
  await task.whenIdle();
  const record = h.record();
  assert.equal(h.requests.terra.filter(call => call.phase === 'generation').length, 2);
  assert.equal(record.events.at(-1).text, `この形は「${h.status.proposalName}」と呼びませんか。`);
  assert.equal(record.jevTraces.at(-1).proposalStatus, 'malformed');
  assert.equal(record.jevTraces.at(-1).recordedProposal, null);
  assert.equal(record.queueState.privateState.ledger[slots[0]].status, 'unassigned');
});

test('v36 does not publish an empty Terra reply', { timeout: 8000 }, async t => {
  const h = await fixture(4);
  const { task } = await h.start(0);
  t.after(() => task.stopForAdmin());
  h.status.generationOutput = '\n##提案 なし';
  h.status.freezeRecovery = true;
  task.message(firstHuman);
  await eventually(() => h.queuedRecovery() === 1);
  assert.equal(h.record().events.at(-1).speaker, 'human');
  assert.equal(h.record().jevTraces.at(-1).errorCode, 'invalid_v34_generation_response');
});

test('v36 stops after 8 automatic retries across eviction and the Worker retry route reuses the checkpoint', { timeout: 8000 }, async t => {
  const h = await fixture(4);
  const { task } = await h.start(0);
  t.after(() => task.stopForAdmin());
  h.status.failGeneration = true;
  h.status.reobserve = true;
  h.status.freezeRecovery = true;
  const pending = task.message(firstHuman, 'transient-retry');
  await eventually(() => h.queuedRecovery() === 1);
  const first = h.record().queueState.privateState.inFlightTurn;
  assert.equal(first.transientRetries, 0);
  assert.ok(Object.keys(first.calls).length >= 2);
  assert.ok(first.semanticUnits.length && first.reobservation);
  const providerSends = h.requests.jev.length;
  const delays = [2000, 4000, 8000, 16000, 30000, 60000, 60000, 60000];
  async function retry(expectedCount: number) {
    assert.equal(h.recoveryDelays.at(-1), delays[expectedCount - 1]);
    h.fireRecovery();
    await eventually(() => {
      const record = h.record();
      return record.jevTraces.length === expectedCount + 1 && record.queueState.errorCode === 'ai_unavailable' &&
        (expectedCount === 8 || h.queuedRecovery() === 1);
    });
    assert.equal(h.record().queueState.privateState.inFlightTurn.transientRetries, expectedCount);
  }
  for (const attempt of [1, 2, 3]) await retry(attempt);
  const checkpoint = JSON.parse(JSON.stringify(h.record()));
  task.stopForAdmin();
  const restored = (await h.start(0, checkpoint)).task;
  t.after(() => restored.stopForAdmin());
  for (const attempt of [4, 5, 6, 7, 8]) await retry(attempt);
  await restored.whenIdle();
  const exhausted = h.record();
  const flight = exhausted.queueState.privateState.inFlightTurn;
  assert.equal(flight.fault.kind, 'transient_exhausted');
  assert.equal(flight.fault.attempts, 9);
  assert.equal(flight.fault.stage, 'generation');
  assert.deepEqual(flight.calls, first.calls);
  assert.deepEqual(flight.semanticUnits, first.semanticUnits);
  assert.deepEqual(flight.reobservation, first.reobservation);
  assert.deepEqual(exhausted.queueState.pendingHumanEventIds, [pending.eventId]);
  assert.deepEqual(exhausted.events, checkpoint.events);
  assert.equal(exhausted.jevTraces.at(-1).recoveryAttempts, 9);
  assert.equal(Object.hasOwn(exhausted, 'dialogueInterruption'), false);
  assert.equal(restored.getState().recoveryPaused, 'transient');
  assert.equal(restored.getState().aiStatus, 'error');
  assert.equal(restored.hasRecoveryWork(), false);
  assert.equal(h.queuedRecovery(), 0);
  assert.equal(h.requests.terra.filter(call => call.phase === 'generation').length, 9);
  await assertWorkerAlarmDisarmed(exhausted);
  await assertWorkerInterruptionClearsFlight(exhausted);

  restored.stopForAdmin();
  // Model a process that stopped after reserving the final retry, before recording its outcome.
  const unknownOutcome = structuredClone(exhausted);
  unknownOutcome.queueState.privateState.inFlightTurn.fault = null;
  unknownOutcome.queueState.errorCode = null;
  unknownOutcome.jevTraces = unknownOutcome.jevTraces.filter((trace: { attemptNumber: number }) => trace.attemptNumber !== 9);
  unknownOutcome.attempts = unknownOutcome.attempts.filter((trace: { attemptNumber: number }) => trace.attemptNumber !== 9);
  const paused = (await h.start(0, unknownOutcome)).task;
  t.after(() => paused.stopForAdmin());
  assert.equal(h.record().queueState.privateState.inFlightTurn.fault.kind, 'transient_exhausted');
  assert.equal(paused.getState().recoveryPaused, 'transient');
  assert.equal(h.queuedRecovery(), 0);
  h.status.failGeneration = false;
  h.status.blockGeneration = true;
  const retryResponse = workerRetry(paused);
  await eventually(() => h.requests.terra.filter(call => call.phase === 'generation').length === 10);
  const retryFlight = h.record().queueState.privateState.inFlightTurn;
  assert.equal(retryFlight.transientRetries, 0);
  assert.equal(retryFlight.fault, null);
  assert.deepEqual(retryFlight.calls, first.calls);
  h.generation.release();
  const response = await retryResponse;
  assert.equal(response.status, 200);
  assert.equal(Object.hasOwn((await response.json()).trial, 'recoveryPaused'), false);
  await paused.whenIdle();
  assert.equal(h.requests.jev.length, providerSends);
  assert.equal(h.requests.reobservation.length, 1);
  assert.equal(h.record().events.filter((event: { text: string }) => event.text === speech).length, 1);
  assert.equal(h.record().queueState.privateState.inFlightTurn, null);
});

test('oversized production turns use identical Jev wire bytes in both conditions and preserve P3 intervention', { timeout: 75000 }, async t => {
  const wireInputs = [];
  for (const index of [0, 1]) {
    const h = await fixture(6);
    const { task } = await h.start(index);
    t.after(() => task.stopForAdmin());
    task.message(firstHuman);
    await task.whenIdle();
    const saved = h.record();
    const state = saved.queueState.privateState.trialState;
    const anchor = state.memory.issues[0];
    assert.ok(anchor);
    const issueCount = 480;
    state.memory.issues = Array.from({ length: issueCount }, (_, offset) => ({ ...structuredClone(anchor), id: `open_${offset}`,
      point: `輪郭${offset}を比べる。` + '線のつながりと向きを見直す。'.repeat(8) }));
    // Known long-running record with open issues and an authentic public anchor.
    task.stopForAdmin();
    const restored = (await h.start(index, saved)).task;
    t.after(() => restored.stopForAdmin());
    h.status.freezeRecovery = true;
    h.status.step = 5;
    h.status.verboseProbabilities = true;
    h.status.rejectGenerationOnce = index === 0;
    const offset = h.requests.jev.length;
    restored.message('もう少し見比べると、首から背中へまっすぐつながっています。');
    await eventually(() => h.hasTurnOutcome(2), 30_000, 25);
    if (index === 0) {
      const archived = JSON.parse(JSON.stringify(h.record()));
      const sends = h.requests.jev.slice(offset);
      const flight = archived.queueState.privateState.inFlightTurn;
      const callBytes = Buffer.byteLength(JSON.stringify(flight.calls));
      assert.ok(callBytes > 150 * 1024, `observed ${callBytes} bytes`);
      assert.deepEqual(Object.keys(flight.calls).sort(), [...new Set(sends.map(jevRequestHash))].sort());
      restored.stopForAdmin();
      h.status.freezeRecovery = false;
      const cold = (await h.start(index, archived)).task;
      t.after(() => cold.stopForAdmin());
      await cold.whenIdle();
      assert.equal(h.requests.jev.length, offset + sends.length);
    }
    const completed = h.record();
    const trace = completed.jevTraces.at(-1);
    assert.equal(trace.status, 'committed', JSON.stringify({ trace, flight: completed.queueState.privateState.inFlightTurn?.fault }));
    assert.equal(completed.events.length, saved.events.length + 2);
    assert.deepEqual(completed.events.slice(-2).map((event: { speaker: string }) => event.speaker), ['human', 'ai']);
    assert.equal(trace.planInputMode, 'paged_full');
    assert.ok(trace.planPageCount > 1);
    assert.ok(trace.planIssues.length >= issueCount);
    assert.ok(trace.planIssues.some((issue: { action: string }) => issue.action === (index === 0 ? 'repair_now' : 'hold')));
    assert.equal(completed.queueState.privateState.inFlightTurn, null);
    wireInputs.push(h.requests.jev.slice(offset).map(request => JSON.stringify(request)));
  }
  assert.deepEqual(wireInputs[0], wireInputs[1]);
});

test('v36 pauses before sending a request that the private Jev proxy would reject', { timeout: 8000 }, async t => {
  const h = await fixture(4);
  const { task } = await h.start(0);
  t.after(() => task.stopForAdmin());
  task.message('輪郭が気になります。data:image/png,example');
  await task.whenIdle();
  assert.equal(h.requests.jev.length, 0);
  const saved = h.record();
  assert.equal(saved.queueState.privateState.inFlightTurn.fault.code, 'invalid_request');
  assert.equal(saved.queueState.privateState.inFlightTurn.fault.kind, 'deterministic_fault');
  assert.equal(task.hasRecoveryWork(), false);
});

test('v38 admin detail and force-end agree on archived optional fields without rewriting the trial', async t => {
  const h = await fixture(4, V38_PARTICIPANT_PROFILE);
  const { task } = await h.start(0);
  t.after(() => task.stopForAdmin());
  task.message(firstHuman, 'first');
  await task.whenIdle();
  const clean = { ...h.record(), recordId: assignment };
  const { questionnaire, jevLedger, ...snapshot } = clean;
  const revision = researchHash(snapshot);
  const archived = structuredClone(clean);
  for (const decision of ['plan', 'execution']) {
    const trace = archived.jevTraces[0].research[decision];
    assert.equal(Object.hasOwn(trace, 'destinationIssueId'), false);
    trace.destinationIssueId = undefined;
    trace.issues[0].targetUncertain = undefined;
  }
  const { cold, storage, key } = await workerArchive(archived);
  const token = 'synthetic-admin-test-token-01234567890123456789', origin = 'https://admin.invalid';
  const detail = origin + '/admin/record/' + assignment;
  const headers = { Authorization: 'Bearer ' + token, Origin: origin };
  const deps: AdminDeps = { token, limiter: { async limit() { return { success: true }; } }, summarizeLatency,
    async listPage() { return { items: [], next: null }; }, async audit() { return []; }, async deleteRecord() { assert.fail(); },
    async getSummary() { return summarizeRecord(clean, 'c'.repeat(64), summarizeLatency(clean)); },
    getRecord: () => storage.get(key),
    forceEndRecord: (summary, expected) => cold.adminForceEndRecord(summary.recordId, expected) };
  const get = () => handleAdmin(new Request(detail, { headers }), deps);
  const end = (revision: string) => handleAdmin(new Request(detail + '/force-end', { method: 'POST', headers,
    body: new URLSearchParams({ confirm: assignment, status: 'dialogue', revision }) }), deps);
  const response = await get();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type')!, /text\/html/u);
  const shown = /name="revision" value="([a-f0-9]{64})"/u.exec(await response.text())?.[1];
  assert.equal(shown, revision);
  const download = await handleAdmin(new Request(detail + '.json', { headers }), deps);
  assert.equal(download.status, 200);
  assert.deepEqual((await download.json() as typeof clean).jevTraces, JSON.parse(JSON.stringify(clean.jevTraces)));
  assert.equal((await end('0'.repeat(64))).status, 409);
  assert.deepEqual(await storage.get(key), archived);
  const changed = structuredClone(archived);
  changed.jevTraces[0].research.plan.destinationIssueId = 'issue_2_local_1';
  await storage.put({ [key]: changed });
  assert.equal((await end(revision)).status, 409);
  assert.deepEqual(await storage.get(key), changed);
  const damaged = structuredClone(archived);
  damaged.jevTraces[0].timings.total = NaN;
  await storage.put({ [key]: damaged });
  const view = await get();
  assert.equal(view.status, 200);
  assert.doesNotMatch(await view.text(), /id="force-end"|name="revision"/u);
  assert.equal((await end(revision)).status, 503);
  assert.deepEqual(await storage.get(key), damaged);
  await storage.put({ [key]: archived });
  assert.equal((await end(revision)).status, 303);
  const ended = await storage.get(key);
  assert.equal(ended.status, 'interrupted');
  assert.deepEqual(ended.jevTraces, archived.jevTraces);
});

test('v38 commits a failed post-publication extraction and restores without repeating the turn', { timeout: 8000 }, async t => {
  const h = await fixture(4, V38_PARTICIPANT_PROFILE, 'relative_90_180_270');
  h.status.freezeRecovery = true;
  const { task } = await h.start(0);
  t.after(() => task.stopForAdmin());
  task.message(firstHuman, 'first');
  await eventually(() => h.queuedRecovery() > 0 || h.record().judgments.at(-1)?.extractionStatus === 'unassessed');
  assert.equal(h.queuedRecovery(), 0);
  await task.whenIdle();
  const saved = h.record();
  assert.equal(saved.judgments.at(-1).extractionFailure, 'transport');
  assert.equal(saved.jevTraces.at(-1).extractionStatus, 'unassessed');
  assert.equal(saved.queueState.privateState.deferredAiExtraction, null);
  assert.equal(matchesWorkerDialogueProfile(V38_PARTICIPANT_PROFILE, saved), true);
  task.stopForAdmin();
  const calls = h.requests.terra.length;
  const { task: restored } = await h.start(0, saved);
  t.after(() => restored.stopForAdmin());
  await restored.whenIdle();
  assert.equal(h.requests.terra.length, calls);
  assert.deepEqual(restored.getState().events, task.getState().events);
  h.status.rejectPublished = false;
  h.status.step = 2;
  restored.message(practicalHuman, 'second');
  await restored.whenIdle();
  const next = h.record();
  assert.equal(next.options.rotationMode, 'relative_90_180_270');
  assert.deepEqual(next.judgments.map((row: { extractionStatus: string }) => row.extractionStatus), ['unassessed', 'assessed']);
});

for (const rotationMode of ['relative_0', 'relative_pm90', 'relative_90_180_270'] as const) {
  test(`v38 Worker sends the reception's orientation premise to Jev and Terra in both conditions: ${rotationMode}`, { timeout: 8000 }, async t => {
    const common = '二者でタングラム図形の呼び名を決める。相手の画面と正しい対応は見えない。';
    const expected = rotationMode === 'relative_0' ? common
      : common + '相手の画面では、図形の向きが自分の画面と異なる。ある一枚で分かった向きの違いを、別の図形に当てはめない。';
    const wire = [];
    for (const index of [0, 1]) {
      const h = await fixture(4, V38_PARTICIPANT_PROFILE, rotationMode);
      h.status.rejectPublished = false;
      assert.equal(h.plan.participantDialogueProfile, V38_PARTICIPANT_PROFILE);
      assert.equal(h.plan.trials[index].rotationMode, rotationMode);
      const { task } = await h.start(index);
      t.after(() => task.stopForAdmin());
      task.message(firstHuman, 'first');
      await task.whenIdle();
      const saved = h.record();
      assert.equal(saved.options.rotationMode, rotationMode);
      assert.equal(saved.stimulus.rotationMode, rotationMode);
      assert.equal(saved.options.runtimeVersion, V38_RUNTIME_VERSION);
      assert.equal(saved.options.generationVersion, V38_GENERATION_VERSION);
      assert.equal(saved.jevTraces.at(-1).version, V38_RUNTIME_VERSION);
      assert.equal(saved.jevTraces.at(-1).status, 'committed');
      assert.equal(matchesWorkerDialogueProfile(V38_PARTICIPANT_PROFILE, saved), true);
      assert.equal(matchesWorkerDialogueProfile(V37_PARTICIPANT_PROFILE, saved), false);

      assert.ok(h.requests.jev.some(request => request.questions.attention));
      for (const request of h.requests.jev) assert.equal(JSON.parse(request.state).task, expected);
      const generations = h.requests.terra.filter(call => call.phase === 'generation');
      assert.equal(generations.length, 1);
      const messages = generations[0].messages;
      const payload = messages.find(message => typeof message.content === 'string' && message.content.startsWith('{"課題"'));
      assert.ok(payload);
      assert.equal(JSON.parse(payload.content).課題, expected);
      wire.push(JSON.stringify([h.requests.jev, messages]));
    }
    assert.ok(wire[0] === wire[1], 'same history and execution must produce identical requests');
  });
}

test('v38 runtime requires a known reception rotation mode', () => {
  const unused = async (): Promise<never> => assert.fail('unexpected provider call');
  const options = {
    participantDialogueProfile: V38_PARTICIPANT_PROFILE, strategy: 'repair-first', profileSha256: 'a'.repeat(64),
    own: { ownAnchors: anchors, ownImage }, timeouts: { localMs: 30, decisionMs: 1000, generationMs: 1000, observationMs: 1000 },
    client: { complete: unused }, jev: unused, observer: { observeAll: unused, reobserve: unused },
  } as const;
  assert.throws(() => createV36TurnRuntime(options), { code: 'invalid_state' });
  assert.throws(() => createV36TurnRuntime({ ...options, rotationMode: 'unknown' }), { code: 'invalid_state' });
  assert.doesNotThrow(() => createV36TurnRuntime({ ...options, rotationMode: 'relative_0' }));
});

test('v38 validates the default, comparison settings and information-gain dependency', () => {
  const base = { info: 'with_actual', severity: 'emphasis_only', selection: 'v37', expression: 'v37', noProgressBasis: 'readme152' };
  assert.deepEqual(V38_COMPARISON_BASE_VARIANT, base);
  assert.deepEqual(V38_DEFAULT_VARIANT, { ...base, selection: 'prospect', expression: 'provisional' });
  const comparisonI = { ...base, noProgressBasis: 'same_distinction' };
  for (const input of [base, V38_DEFAULT_VARIANT, { ...base, severity: 'reasons' }, comparisonI, { ...comparisonI, info: 'without_actual' }]) {
    const validated = validateV38Variant(input);
    assert.deepEqual(validated, input);
    assert.ok(Object.isFrozen(validated));
  }
  for (const input of [null, [], {}, { ...base, extra: true }, { ...base, info: 'without_actual' },
    ...Object.keys(base).map(key => ({ ...base, [key]: 'unknown' }))]) {
    assert.throws(() => validateV38Variant(input), /invalid_v38_variant/u);
  }
});
