import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { V36_PARTICIPANT_PROFILE, V36_RUNTIME_VERSION, V36_STATE_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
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
import { approveReception, canonicalReceptionProtocolV3, createReception, PILOT012_V36_PARTICIPANT_PROFILE, receptionProtocolSha256, validateReceptionPlan } from '../dialogue-model/runtime/v2/reception.ts';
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
import { renderTurnSheet } from '../workers/tangram-experiment/src/admin/turn-sheet.ts';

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
async function eventually(ready: () => boolean, timeoutMs = 1_000) {
  const deadline = performance.now() + timeoutMs;
  while (!ready() && performance.now() < deadline) await delay(5);
  assert.ok(ready(), 'task did not reach the expected step');
}

async function assertWorkerAlarmDisarmed(record: unknown) {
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
    const { TangramSession } = await import(new URL('../workers/tangram-experiment/src/index.ts', import.meta.url).href);
    let deleted = false;
    const storage = {
      async get(key: string) {
        if (key === 'base:owner:v1') return { activeKey: 'active', admissions: { active: { status: 'active', record } } };
      },
      async setAlarm() { assert.fail('A restored deterministic fault must not set an alarm'); },
      async deleteAlarm() { deleted = true; },
    };
    const cold = new TangramSession({ storage } as never, {}) as unknown as {
      updateRecoveryAlarm(storage: unknown): Promise<void>;
    };
    await cold.updateRecoveryAlarm(storage);
    assert.equal(deleted, true);
  } finally {
    hook.deregister();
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

async function fixture(figureCount: number, profile: typeof V36_PARTICIPANT_PROFILE | typeof V30_PARTICIPANT_PROFILE = V36_PARTICIPANT_PROFILE) {
  const protocol = { schemaVersion: 'reception_protocol_v3', protocolId: '86858e4e-93d2-42f9-90ac-f47ccb8fc431', revision: 1,
    allowedOrders: [['repair-first', 'bypass-enabled']], seedPolicy: 'shared', referenceMemory: true,
    betweenTrials: 'none', receptionNumberFormat: 'daily_seq3', rotationMode: 'relative_pm90', figureSetPolicy: 'shared',
    figureSelection: { mode: 'custom', figureIds: ['F1','F2','F3','F4','F5','F6'].slice(0, figureCount) } } as ReceptionProtocolV3;
  const pending = createReception({ receptionId: '1cf03261-d957-43ca-bbef-20d991cae6e0', objectId: 'a'.repeat(64), createdAt: date, number: null });
  const reject = async (): Promise<never> => { throw new Error('Unexpected provider call'); };
  const noopProxy = { participantPolicy: async () => oldPin, participantUsagePolicy: async () => oldPin,
    participantUsagePolicyV3: async () => pin, participantInitialObservationPolicy: async () => INITIAL_OBSERVATION_STRUCTURED_V2,
    participantChat: reject, participantChoices: reject, participantUsageChat: reject,
    participantUsageGeneration: reject, participantUsageChoices: reject };
  const { participant } = await resolveParticipantConfiguration({ PARTICIPANT_TERRA_ENABLED: 'on', PARTICIPANT_TERRA_ALL_ROLES_ENABLED: 'on',
    PARTICIPANT_TERRA_PROFILE: PARTICIPANT_PRODUCTION_PROFILE, PARTICIPANT_DIALOGUE_PROFILE: profile,
    PARTICIPANT_TERRA_SERVICE_TIER_POLICY: TERRA_TIER_PRE_PUBLICATION_FAST_V1, PARTICIPANT_AI_PROXY: noopProxy }, protocol);
  const frozenRotation = rotationMemoryFor(participant, true);
  assert.ok(frozenRotation);
  const expected = { protocolId: protocol.protocolId, revision: protocol.revision, sha256: receptionProtocolSha256(canonicalReceptionProtocolV3(protocol)) };
  const reception = await approveReception(pending, { ...participant, rotationMemory: frozenRotation, expectedRevision: 0,
    order: 0, protocol, expected, approvedAt: date, randomSeed: () => 211 });
  assert.equal(reception.plan?.schemaVersion, 'reception_plan_v3');
  const plan = reception.plan as ReceptionPlanV3;
  const status = { step: 1, rejectPublished: true, rejectGenerationOnce: false, blockGeneration: false, blockExtraction: false,
    freezeRecovery: false, omitProposal: false, verboseProbabilities: false, reobserve: false,
    beforeJev: undefined as ((...input: Parameters<TrialTurnPorts['jev']>) => void) | undefined };
  const recoveryDelays: number[] = [];
  let maxInFlightBytes = 0;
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
            if (status.rejectGenerationOnce) {
              status.rejectGenerationOnce = false;
              text = '私用の識別子 q_1_0_2 を返します。';
            }
            if (status.step === 2) text = `この形は「${name}」と呼びませんか。` + (status.omitProposal ? '' : `\n##提案 ${slots[0]} ${name}`);
            if (status.step === 7) text = `この形は「帆船」と呼びませんか。\n##提案 ${slots[1]} 帆船`;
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
      participantDialogueProfile: profile, terraServiceTier: serviceTier, cache: { read: reject, putIfAbsent: reject } });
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
        return setTimeout(callback, status.freezeRecovery ? 60_000 : 5) as never;
      }, clear: clearTimeout },
      onPersist(record: any) {
        const flight = record.queueState.privateState?.inFlightTurn;
        if (flight) maxInFlightBytes = Math.max(maxInFlightBytes, new TextEncoder().encode(JSON.stringify(flight)).byteLength);
        saved = structuredClone({ ...record, options: { ...record.options, ...participant,
          rotationMemory: { pin: frozenRotation, used: frozenRotation } } });
      },
    } as Parameters<typeof createNamingTaskV2>[0]);
    return { task, own, slots, usage, serviceTier };
  }
  return { plan, requests, start, status, generation, extraction, recoveryDelays, record: () => structuredClone(saved),
    maxInFlightBytes: () => maxInFlightBytes };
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
      throw Object.assign(new Error('provider supplies no valid configuration'), { code: 'invalid_options' });
    };
    const pending = task.message(firstHuman, 'paused-message');
    await task.whenIdle();
    const record = h.record();
    const flight = record.queueState.privateState.inFlightTurn;
    assert.equal(flight.fault.kind, kind);
    assert.equal(flight.fault.stage, 'prestage');
    assert.match(flight.fault.requestHash, /^[a-f0-9]{64}$/u);
    assert.deepEqual(record.queueState.pendingHumanEventIds, [pending.eventId]);
    assert.equal(record.dialogueInterruption, 'participant_paused', 'the Worker watchdog is disarmed by its existing saved gate');
    await assertWorkerAlarmDisarmed(record);
    assert.equal(task.hasRecoveryWork(), false);
    assert.equal(task.getState().recovering, undefined);
    assert.equal(task.getState().replyPending, true);
    assert.equal(h.requests.jev.length, 0);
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
    assert.equal(h.requests.jev.length, 0);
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
      assert.deepEqual(completed.queueState.privateState.inFlightTurn, flight);
      assert.equal(h.requests.jev.length, 0);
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

test('oversized production turns use identical Jev wire bytes in both conditions and preserve P3 intervention', { timeout: 12000 }, async t => {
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
    const issueCount = 280;
    state.memory.issues = Array.from({ length: issueCount }, (_, offset) => ({ ...structuredClone(anchor), id: `open_${offset}`,
      point: `輪郭${offset}を比べる。` + '線のつながりと向きを見直す。'.repeat(8) }));
    // Known long-running record with open issues and an authentic public anchor.
    task.stopForAdmin();
    const restored = (await h.start(index, saved)).task;
    t.after(() => restored.stopForAdmin());
    h.status.freezeRecovery = true;
    h.status.step = 5;
    h.status.verboseProbabilities = true;
    const offset = h.requests.jev.length;
    restored.message('もう少し見比べると、首から背中へまっすぐつながっています。');
    await eventually(() => h.record().queueState.errorCode === 'ai_unavailable' || h.record().queueState.privateState.judgments.length === 2, 5_000);
    const completed = h.record();
    const trace = completed.jevTraces.at(-1);
    assert.equal(trace.status, 'committed', JSON.stringify({ trace, flight: completed.queueState.privateState.inFlightTurn?.fault }));
    assert.equal(trace.planInputMode, 'paged_full');
    assert.ok(trace.planPageCount > 1);
    assert.ok(trace.planIssues.length >= issueCount);
    assert.ok(trace.planIssues.some((issue: { action: string }) => issue.action === (index === 0 ? 'repair_now' : 'hold')));
    assert.equal(trace.jevCallCacheOverflow, true, `the 96 KiB cache should overflow, observed ${h.maxInFlightBytes()} bytes`);
    assert.ok(h.maxInFlightBytes() > 0 && h.maxInFlightBytes() <= 96 * 1024);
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
