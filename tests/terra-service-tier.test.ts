import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handleRequest } from '../workers/research-ai-proxy/src/index.mjs';
import { MAX_TERRA_SERVICE_TIER_CALLS, restoredTerraServiceTierCalls, servedServiceTier, TERRA_TIER_PRE_PUBLICATION_FAST_V1,
  terraServiceTierFor, terraServiceTierOutcome, type TerraServiceTierCall } from '../dialogue-model/runtime/web/terra-service-tier.ts';
import { createWorkerTerraObserver } from '../dialogue-model/runtime/observation/worker-terra-observer.ts';
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from '../dialogue-model/runtime/observation/initial-observation-generation.ts';
import { validateParticipantModelPin } from '../dialogue-model/runtime/v2/participant-model-pin.ts';
import { approveReception, canonicalReceptionProtocolV2, createReception, PILOT012_V25_PARTICIPANT_PROFILE, PILOT012_V29_PARTICIPANT_PROFILE,
  receptionProtocolSha256, validateReceptionPlan } from '../dialogue-model/runtime/v2/reception.ts';
import type { ReceptionProtocolV2 } from '../dialogue-model/runtime/v2/reception.ts';
import { SCRIPTED_OPENING_MODE } from '../dialogue-model/runtime/v2/opening-mode.ts';
import { CLAIM_PRUNE_V3 } from '../dialogue-model/runtime/memory/reference-graph.mjs';
import { rotationMemoryPin } from '../dialogue-model/runtime/stimuli/rotation-memory.ts';
import { ParticipantUsageLedger } from '../dialogue-model/runtime/web/participant-usage.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../dialogue-model/runtime/web/participant-usage-policy.ts';
import { createParticipantTerraObserver, createWorkerParticipantRuntime,
  type ParticipantTerraServiceTier } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { resolveParticipantConfiguration } from '../workers/tangram-experiment/src/participant-configuration.ts';
import { optionalImport, need, clone, raw } from './support/s5-base/support.ts';

// Synthetic requests and replies only: no upstream call, no real record. The policy's research value is the researcher's decision.
const policy = TERRA_TIER_PRE_PUBLICATION_FAST_V1;
const terra = 'gpt-6.1-terra-2026-11-01', luna = 'gpt-6-luna-2026-10-01', jev = 'typesafe/jev-1.14-20261014';
const pin3 = validateParticipantModelPin({ schemaVersion: 'participant_model_pin_v3', terraModelId: terra, jevModelId: jev });
const pin1 = validateParticipantModelPin({ schemaVersion: 'participant_model_pin_v1', terraModelId: terra, lunaModelId: luna, jevModelId: jev });
const own = {
  ownImage: { mimeType: 'image/png' as const, base64: Buffer.from('synthetic AI board').toString('base64') },
  ownAnchors: Array.from({ length: 3 }, (_, i) => ({ id: 's-000' + i, bbox: { x: i * 20, y: 0, w: 10, h: 10 }, centroid: { x: i * 20 + 5, y: 5 } })),
};
const initial = { figures: own.ownAnchors.map(({ id }) => ({ id, holistic: [], analytic: { shapes: ['三角'], composition: '辺でつながる', relations: [] }, unknowns: [] })) };
const selected = own.ownAnchors[1].id;
const targeted = { figures: [{ figureId: selected, supports: ['小さい三角'], contradicts: [], unknown: [] }] };
const now = () => new Date('2026-01-01T00:00:00.000Z');

test('the policy runs only the pre-publication Terra phases in Fast mode and treats anything else as Standard', () => {
  for (const phase of ['local_extraction', 'uptake', 'generation', 'observation_targeted']) assert.equal(terraServiceTierFor({ policy, phase }), 'fast', phase);
  for (const phase of ['ai_extraction', 'final_submission', 'observation_initial', 'local_classification', 'judgment', '', 'GENERATION']) {
    assert.equal(terraServiceTierFor({ policy, phase }), null, phase);
  }
  for (const request of [undefined, null, 'fast', [], { policy }, { phase: 'uptake' }, { policy: 'terra_tier_all_fast', phase: 'uptake' },
    { policy, phase: 'uptake', service_tier: 'fast' }, { policy, phase: 1 }, { policy: 'fast', phase: 'uptake' }]) {
    assert.equal(terraServiceTierFor(request), null, JSON.stringify(request));
  }
  assert.deepEqual(['fast', 'default', 'priority', 'FAST', 'x'.repeat(33), 'fast!', 1, null].map(servedServiceTier),
    ['fast', 'default', 'priority', null, null, null, null, null]);
  assert.deepEqual(terraServiceTierOutcome({ requested: 'priority', served: 'Fast' }), { requested: null, served: null });
  const call: TerraServiceTierCall = { phase: 'uptake', status: 200, requested: 'fast', served: 'default', at: '2026-01-01T00:00:00.000Z' };
  assert.deepEqual(restoredTerraServiceTierCalls([call, { ...call, phase: 'Upt ake' }, { ...call, at: 'later' }, null, 'x']), [call]);
  assert.equal(restoredTerraServiceTierCalls(Array.from({ length: MAX_TERRA_SERVICE_TIER_CALLS + 5 }, () => call)).length, MAX_TERRA_SERVICE_TIER_CALLS);
  assert.deepEqual(restoredTerraServiceTierCalls({ calls: [call] }), []);
});

const proxyEnv = { RESEARCH_PROXY_TOKEN: 'synthetic-proxy-token-for-tier-tests-0001', UPSTREAM_API_KEY: 'synthetic-upstream-key-tier-tests',
  DIALOGUE_MODEL: 'gpt-6-luna', VISION_MODEL: 'gpt-6.1-terra', MAX_COMPLETION_TOKENS: '8192' };
async function proxied(body: Record<string, unknown>, { expected = null as string | null, usageOnly = false, exact = false, tier = undefined as unknown,
  served = undefined as unknown, upstream = undefined as undefined | (() => Response) } = {}) {
  const sent: string[] = [];
  const request = new Request('https://proxy.invalid/v1/chat/completions', { method: 'POST',
    headers: { Authorization: 'Bearer ' + proxyEnv.RESEARCH_PROXY_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const response = await handleRequest(request, proxyEnv, (async (_url: unknown, init?: RequestInit) => {
    sent.push(String(init?.body));
    if (upstream) return upstream();
    const upstreamTier = JSON.parse(String(init?.body)).service_tier;
    return Response.json({ model: expected ?? terra, service_tier: served === undefined ? (upstreamTier ? 'fast' : 'default') : served,
      choices: [{ message: { content: 'synthetic' }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
  }) as typeof fetch, expected, usageOnly, undefined, exact, tier);
  return { status: response.status, data: await response.json() as Record<string, unknown>, sent };
}
const text = { purpose: 'dialogue_turn', messages: [{ role: 'user', content: 'synthetic' }] };
const visual = { purpose: 'visual_observation', messages: [{ role: 'user', content: 'synthetic' }] };

test('the proxy alone adds service_tier for a Fast phase and otherwise keeps the upstream body byte-identical', async () => {
  const generation = { expected: terra, usageOnly: true, exact: true };
  const base = await proxied(text, generation);
  assert.equal(base.status, 200);
  assert.equal(Object.hasOwn(base.data, 'serviceTier'), false, 'a call without a policy keeps the current reply');
  assert.equal(JSON.parse(base.sent[0]).service_tier, undefined);
  const fast = await proxied(text, { ...generation, tier: { policy, phase: 'uptake' } });
  assert.equal(fast.sent[0], base.sent[0].slice(0, -1) + ',"service_tier":"fast"}');
  assert.deepEqual(fast.data.serviceTier, { requested: 'fast', served: 'fast' });
  const standard = await proxied(text, { ...generation, tier: { policy, phase: 'ai_extraction' } });
  assert.equal(standard.sent[0], base.sent[0]);
  assert.deepEqual(standard.data.serviceTier, { requested: null, served: 'default' });
  const { serviceTier: _removed, ...rest } = fast.data;
  assert.deepEqual(rest, base.data, 'only serviceTier is added to the reply');
  const downgraded = await proxied(text, { ...generation, tier: { policy, phase: 'generation' }, served: 'default' });
  assert.equal(downgraded.status, 200, 'a downgrade is recorded, never refused');
  assert.deepEqual(downgraded.data.serviceTier, { requested: 'fast', served: 'default' });
  assert.deepEqual((await proxied(text, { ...generation, tier: { policy, phase: 'uptake' }, served: 'Priority!' })).data.serviceTier,
    { requested: 'fast', served: null });
  for (const tier of [{ policy: 'terra_tier_all_fast', phase: 'generation' }, { policy, phase: 'generation', extra: true }, 'fast']) {
    const ignored = await proxied(text, { ...generation, tier });
    assert.equal(ignored.sent[0], base.sent[0]);
    assert.deepEqual(ignored.data.serviceTier, { requested: null, served: 'default' });
  }
});

test('only participant Terra calls are tiered; the public route and Luna ignore any tier field', async () => {
  const observation = { expected: terra, usageOnly: true };
  const targetedCall = await proxied(visual, { ...observation, tier: { policy, phase: 'observation_targeted' } });
  assert.equal(JSON.parse(targetedCall.sent[0]).service_tier, 'fast');
  assert.deepEqual(targetedCall.data.serviceTier, { requested: 'fast', served: 'fast' });
  const initialCall = await proxied(visual, { ...observation, tier: { policy, phase: 'observation_initial' } });
  assert.equal(JSON.parse(initialCall.sent[0]).service_tier, undefined);
  const lunaCall = await proxied(text, { expected: luna, usageOnly: true, tier: { policy, phase: 'generation' } });
  assert.equal(JSON.parse(lunaCall.sent[0]).service_tier, undefined);
  assert.equal(Object.hasOwn(lunaCall.data, 'serviceTier'), false);
  const unmetered = await proxied(visual, { expected: terra, usageOnly: false, tier: { policy, phase: 'observation_targeted' } });
  assert.equal(JSON.parse(unmetered.sent[0]).service_tier, undefined);
  const publicCall = await proxied({ ...visual, service_tier: 'fast', tier: { policy, phase: 'observation_targeted' } });
  assert.equal(publicCall.status, 200);
  assert.deepEqual(Object.keys(JSON.parse(publicCall.sent[0])), ['model', 'messages', 'max_completion_tokens']);
  assert.equal(Object.hasOwn(publicCall.data, 'serviceTier'), false);
});

test('a failed Fast call still reports the tier it sent and any tier the upstream reported, with unchanged statuses', async () => {
  const generation = { expected: terra, usageOnly: true, exact: true, tier: { policy, phase: 'generation' } };
  const limited = () => new Response('{"error":{"type":"rate_limit"}}', { status: 429, headers: { 'Content-Type': 'application/json' } });
  const rateLimited = await proxied(text, { ...generation, upstream: limited });
  assert.equal(JSON.parse(rateLimited.sent[0]).service_tier, 'fast');
  assert.deepEqual([rateLimited.status, rateLimited.data], [429, { error: 'upstream_rate_limited', serviceTier: { requested: 'fast', served: null } }]);
  const capped = await proxied(text, { ...generation, upstream: () => Response.json({ model: terra, service_tier: 'default',
    choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { prompt_tokens: 7, completion_tokens: 8192 } }) });
  assert.deepEqual([capped.status, capped.data], [422, { error: 'upstream_output_limit', serviceTier: { requested: 'fast', served: 'default' } }]);
  const broken = await proxied(text, { ...generation, upstream: () => { throw new Error('synthetic network failure'); } });
  assert.deepEqual([broken.status, broken.data], [502, { error: 'upstream_unavailable', serviceTier: { requested: 'fast', served: null } }]);
  const standard = await proxied(text, { ...generation, tier: { policy, phase: 'ai_extraction' }, upstream: limited });
  assert.deepEqual(standard.data, { error: 'upstream_rate_limited', serviceTier: { requested: null, served: null } });
  for (const options of [{}, { expected: terra, usageOnly: true, exact: true }]) {
    const plain = await proxied(text, { ...options, upstream: limited });
    assert.deepEqual([plain.status, plain.data], [429, { error: 'upstream_rate_limited' }], 'routes without a policy keep their error body');
  }
});

function usageStore() {
  let ledger: unknown;
  return { async read() { return structuredClone(ledger); },
    async update(write: (value: unknown) => any) { const next = write(ledger); ledger = structuredClone(next); return next; } };
}
function fakeProxy(served: (phase: string) => string = () => 'fast') {
  const seen: Array<{ method: string; argc: number; tier: unknown }> = [];
  const reply = (model: string, tier: unknown, content: string) => {
    const requested = terraServiceTierFor(tier);
    return { status: 200, data: { model, choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 },
      ...(tier === undefined ? {} : { serviceTier: { requested, served: requested ? served((tier as { phase: string }).phase) : 'default' } }) } };
  };
  const unexpected = async () => { throw new Error('unexpected call'); };
  return { seen, proxy: {
    async participantPolicy() { return pin3; },
    participantChat: unexpected, participantChoices: unexpected, participantUsageChoices: unexpected,
    async participantUsageGeneration(...args: [unknown, string, unknown?]) {
      seen.push({ method: 'generation', argc: args.length, tier: args[2] });
      return reply(args[1], args[2], 'synthetic');
    },
    async participantUsageChat(...args: [unknown, string, unknown?]) {
      seen.push({ method: 'visual', argc: args.length, tier: args[2] });
      const content = JSON.parse(String((args[0] as { messages: Array<{ content: unknown }> }).messages[1].content));
      return reply(args[1], args[2], JSON.stringify(Object.hasOwn(content, 'figureIds') ? targeted : initial));
    },
  } };
}
const runtimeOptions = { participantDialogueProfile: PILOT012_V29_PARTICIPANT_PROFILE, initialObservationGeneration: INITIAL_OBSERVATION_STRUCTURED_V2,
  cache: { async read() { return undefined; }, async putIfAbsent(_key: string, entry: unknown) { return entry; } } } as const;
const phases = ['local_extraction', 'uptake', 'generation', 'ai_extraction', 'final_submission'];

test('a policy reception names each Terra phase; the reply decides what is recorded, and a downgrade only records', async () => {
  const { seen, proxy } = fakeProxy(phase => phase === 'uptake' ? 'default' : 'fast');
  const usage = await ParticipantUsageLedger.open(usageStore(), '98c8c7e9-289a-4699-b1a0-469241401016', pin3);
  const tier: ParticipantTerraServiceTier = { policy, calls: [] };
  const runtime = createWorkerParticipantRuntime({ pin: pin3, own, proxy, usage, ...runtimeOptions, terraServiceTier: tier });
  for (const phase of phases) assert.equal((await runtime.client.complete([{ role: 'user', content: 'synthetic' }], { phase })).text, 'synthetic');
  assert.deepEqual(seen.map(({ argc, tier: request }) => [argc, request]), phases.map(phase => [3, { policy, phase }]));
  assert.deepEqual(tier.calls.map(({ phase, status, requested, served }) => ({ phase, status, requested, served })), [
    { phase: 'local_extraction', status: 200, requested: 'fast', served: 'fast' },
    { phase: 'uptake', status: 200, requested: 'fast', served: 'default' },
    { phase: 'generation', status: 200, requested: 'fast', served: 'fast' },
    { phase: 'ai_extraction', status: 200, requested: null, served: 'default' },
    { phase: 'final_submission', status: 200, requested: null, served: 'default' },
  ]);
  assert.ok(tier.calls.every(call => !Number.isNaN(Date.parse(call.at))));
});

test('a failed tiered call is recorded with its status and the tier the proxy reports, and the failure itself is unchanged', async () => {
  const { proxy } = fakeProxy();
  const failing = { ...proxy, async participantUsageGeneration(_payload: unknown, _model: string, tier?: unknown) {
    return { status: 429, data: { error: 'upstream_rate_limited', serviceTier: { requested: terraServiceTierFor(tier), served: null } } };
  } };
  const usage = await ParticipantUsageLedger.open(usageStore(), '98c8c7e9-289a-4699-b1a0-46924140101a', pin3);
  const tier: ParticipantTerraServiceTier = { policy, calls: [] };
  const runtime = createWorkerParticipantRuntime({ pin: pin3, own, proxy: failing, usage, ...runtimeOptions, terraServiceTier: tier });
  await assert.rejects(runtime.client.complete([{ role: 'user', content: 'synthetic' }], { phase: 'generation' }));
  assert.ok(tier.calls.length >= 1);
  assert.ok(tier.calls.every(call => call.phase === 'generation' && call.status === 429 && call.requested === 'fast' && call.served === null));
});

test('a reception without a policy calls the proxy exactly as before, and a policy needs the v26-family production setup', async () => {
  const { seen, proxy } = fakeProxy();
  const usage = await ParticipantUsageLedger.open(usageStore(), '98c8c7e9-289a-4699-b1a0-469241401017', pin3);
  const runtime = createWorkerParticipantRuntime({ pin: pin3, own, proxy, usage, ...runtimeOptions });
  for (const phase of phases) await runtime.client.complete([{ role: 'user', content: 'synthetic' }], { phase });
  assert.deepEqual(seen.map(({ argc }) => argc), phases.map(() => 2));
  const legacyUsage = await ParticipantUsageLedger.open(usageStore(), '98c8c7e9-289a-4699-b1a0-469241401018', pin3);
  assert.throws(() => createWorkerParticipantRuntime({ pin: pin3, own, proxy, usage: legacyUsage, ...runtimeOptions,
    participantDialogueProfile: PILOT012_V25_PARTICIPANT_PROFILE, terraServiceTier: { policy, calls: [] } }), { code: 'invalid_options' });
  assert.throws(() => createWorkerParticipantRuntime({ pin: pin1, own, proxy, limits: { jevUsd: 1, lunaUsd: 1 } as never,
    terraServiceTier: { policy, calls: [] } } as never), { code: 'invalid_options' });
});

test('observation calls carry their phase: a targeted re-observation is Fast and the initial observation stays Standard', async () => {
  const phasesSeen: string[] = [];
  const observer = createWorkerTerraObserver({ own, modelPin: pin3, now, async visual(payload, _signal, phase) {
    phasesSeen.push(phase);
    return { status: 200, data: { model: terra, choices: [{ message: { content: JSON.stringify(
      Object.hasOwn(JSON.parse(String(payload.messages[1].content)), 'figureIds') ? targeted : initial) } }] } };
  } });
  const memo = await observer.observeAll(own);
  await observer.reobserve({ ...own, memo, figureIds: [selected], issue: { aspect: 'part', question: '小さい三角はありますか？', partnerConstrual: null } });
  assert.deepEqual(phasesSeen, ['observation_initial', 'observation_targeted']);

  const { seen, proxy } = fakeProxy();
  const usage = await ParticipantUsageLedger.open(usageStore(), '98c8c7e9-289a-4699-b1a0-469241401019', pin3);
  const tier: ParticipantTerraServiceTier = { policy, calls: [] };
  const participant = createParticipantTerraObserver({ pin: pin3, own, proxy, usage, cache: runtimeOptions.cache, terraServiceTier: tier });
  const participantMemo = await participant.observeAll(own);
  await participant.reobserve({ ...own, memo: participantMemo, figureIds: [selected],
    issue: { aspect: 'part', question: '小さい三角はありますか？', partnerConstrual: null } });
  assert.deepEqual(seen.map(({ method, tier: request }) => [method, request]),
    [['visual', { policy, phase: 'observation_initial' }], ['visual', { policy, phase: 'observation_targeted' }]]);
  assert.deepEqual(tier.calls.map(({ phase, requested, served }) => [phase, requested, served]),
    [['observation_initial', null, 'default'], ['observation_targeted', 'fast', 'fast']]);
});

const protocol: ReceptionProtocolV2 = { schemaVersion: 'reception_protocol_v2', protocolId: '86858e4e-93d2-42f9-90ac-f47ccb8fc431', revision: 1,
  allowedOrders: [['repair-first', 'bypass-enabled']], seedPolicy: 'shared', referenceMemory: true, betweenTrials: 'none',
  receptionNumberFormat: 'daily_seq3', rotationMode: 'relative_pm90' };
const date = '2026-01-01T00:00:00.000Z';
const approval = { expectedRevision: 0, order: 0, protocol,
  expected: { protocolId: protocol.protocolId, revision: 1, sha256: receptionProtocolSha256(canonicalReceptionProtocolV2(protocol)) },
  approvedAt: date, randomSeed: () => 211, participantModelPin: pin3, participantRuntimeProfile: PARTICIPANT_PRODUCTION_PROFILE,
  initialObservationGeneration: INITIAL_OBSERVATION_STRUCTURED_V2, participantDialogueProfile: PILOT012_V29_PARTICIPANT_PROFILE,
  memoryPruneVersion: CLAIM_PRUNE_V3, openingMode: SCRIPTED_OPENING_MODE, rotationMemory: rotationMemoryPin() } as const;
const pending = () => createReception({ receptionId: '1cf03261-d957-43ca-bbef-20d991cae6e0', objectId: 'a'.repeat(64), createdAt: date, number: null });

test('a new reception freezes the policy in its plan; older plans and unsupported combinations never carry one', async () => {
  const { plan } = await approveReception(pending(), { ...approval, terraServiceTierPolicy: policy });
  if (plan?.schemaVersion !== 'reception_plan_v2') throw new Error('expected a reception_plan_v2');
  assert.equal(plan.terraServiceTierPolicy, policy);
  assert.deepEqual(validateReceptionPlan(structuredClone(plan)), plan);
  const { plan: older } = await approveReception(pending(), approval);
  if (older?.schemaVersion !== 'reception_plan_v2') throw new Error('expected a reception_plan_v2');
  assert.equal(Object.hasOwn(older, 'terraServiceTierPolicy'), false);
  assert.deepEqual(validateReceptionPlan(structuredClone(older)), older);
  for (const broken of [{ ...plan, terraServiceTierPolicy: 'terra_tier_all_fast' }, { ...plan, terraServiceTierPolicy: null },
    { ...plan, participantDialogueProfile: PILOT012_V25_PARTICIPANT_PROFILE }] as Record<string, unknown>[]) {
    assert.throws(() => validateReceptionPlan(structuredClone(broken)), JSON.stringify(broken.terraServiceTierPolicy));
  }
  const { participantDialogueProfile: _profile, ...withoutProfile } = plan;
  assert.throws(() => validateReceptionPlan(structuredClone(withoutProfile)));
});

test('the approval setting is read from the deploy: unset, empty or off means Standard, an unknown value refuses', async () => {
  const proxy = { ...fakeProxy().proxy, async participantUsagePolicy() { return pin3; }, async participantUsagePolicyV3() { return pin3; },
    async participantInitialObservationPolicy(generation?: unknown) { return generation; } };
  const env = (tier: string | undefined, dialogue: string | null = PILOT012_V29_PARTICIPANT_PROFILE) => ({
    PARTICIPANT_TERRA_ENABLED: 'on', PARTICIPANT_TERRA_ALL_ROLES_ENABLED: 'on', PARTICIPANT_TERRA_PROFILE: PARTICIPANT_PRODUCTION_PROFILE,
    PARTICIPANT_DIALOGUE_PROFILE: dialogue ?? undefined, PARTICIPANT_TERRA_SERVICE_TIER_POLICY: tier, PARTICIPANT_AI_PROXY: proxy as never });
  assert.equal((await resolveParticipantConfiguration(env(policy), protocol)).participant.terraServiceTierPolicy, policy);
  for (const off of [undefined, '', 'off']) {
    assert.equal(Object.hasOwn((await resolveParticipantConfiguration(env(off), protocol)).participant, 'terraServiceTierPolicy'), false);
  }
  await assert.rejects(resolveParticipantConfiguration(env('fast'), protocol), { code: 'reception_unavailable' });
  await assert.rejects(resolveParticipantConfiguration(env(policy, null), protocol), { code: 'reception_unavailable' });
});

test('a record bound to a reception without a policy never gains one', async () => {
  const reception = await optionalImport('dialogue-model/runtime/v2/reception.ts');
  const data = await optionalImport('dialogue-model/runtime/v2/base-assignment-data.ts');
  const protocolId = '22222222-2222-4222-8222-222222222222', approvedAt = '2000-01-01T00:00:00.000Z';
  const v2 = { schemaVersion: 'reception_protocol_v2', protocolId, revision: 3, allowedOrders: [['bypass-enabled', 'repair-first']],
    seedPolicy: 'shared', referenceMemory: false, betweenTrials: 'none', receptionNumberFormat: 'daily_seq3', rotationMode: 'relative_pm90' };
  const canonical = need(reception, 'canonicalReceptionProtocolV2')(need(reception, 'validateReceptionProtocolV2')(v2));
  const { plan } = await need(reception, 'approveReception')({ schemaVersion: 'reception_v1', receptionId: '11111111-1111-4111-8111-111111111111',
    objectId: 'a'.repeat(64), createdAt: approvedAt, number: null, status: 'pending', plan: null, revision: 0, trials: [] },
  { expectedRevision: 0, order: 0, protocol: v2, expected: { protocolId, revision: 3, sha256: createHash('sha256').update(canonical).digest('hex') },
    approvedAt, randomSeed: () => 17 });
  const assignment = { schemaVersion: 'base_assignment_v1', assignmentId: '55555555-5555-4555-8555-555555555555',
    strategy: plan.trials[0].strategy, seed: plan.trials[0].seed, referenceMemory: plan.trials[0].referenceMemory,
    source: { kind: plan.schemaVersion, adapter: 'worker_binding', receptionId: '11111111-1111-4111-8111-111111111111', protocolId: plan.protocolId,
      protocolRevision: plan.protocolRevision, protocolSha256: plan.protocolSha256, trialIndex: 0, plan }, createdAt: approvedAt };
  const record = clone(raw());
  Object.assign(record, { recordId: '33333333-3333-4333-8333-333333333333', seed: assignment.seed, strategy: assignment.strategy,
    stimulus: { version: 'synthetic-stimulus-v1', rotationMode: 'relative_pm90', angles: { human: { h1: 90, h2: 180 }, ai: { a1: 90, a2: 270 } } } });
  record.options.referenceMemory = assignment.referenceMemory;
  record.options.rotationMode = 'relative_pm90';
  const bind = need(data, 'validateBoundBaseRecord');
  bind({ ...record, assignment }, assignment);
  const mixed = clone(record); mixed.options.terraServiceTierPolicy = policy;
  assert.throws(() => bind({ ...mixed, assignment }, assignment), (error: any) => error.code === 'assignment_record_invalid');
});
