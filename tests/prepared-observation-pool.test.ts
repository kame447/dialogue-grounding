import test from 'node:test';
import assert from 'node:assert/strict';
import { PreparedObservationCoordinator } from '../workers/tangram-experiment/src/prepared-observation-coordinator.ts';
import {
  PREPARED_OBSERVATION_TARGET, PREPARED_OBSERVATION_ACTIVE, PreparedObservationPoolError,
  ensurePreparedObservationJobs, preparedObservationCounts, takePreparedObservationJob,
  finishPreparedObservationJob, claimPreparedObservation,
} from '../workers/tangram-experiment/src/prepared-observation-pool.ts';
import type { PreparedPoolStorage, PreparedPoolTransaction, PreparedPoolSpec, PreparedClaimRequest } from '../workers/tangram-experiment/src/prepared-observation-pool.ts';
import { preparedObservationPoolKey } from '../workers/tangram-experiment/src/prepared-observation-recipe.ts';
import type { PreparedObservationBundle } from '../workers/tangram-experiment/src/prepared-observation-recipe.ts';
import { resolveParticipantConfiguration } from '../workers/tangram-experiment/src/participant-configuration.ts';
import { validateReceptionProtocolV3, receptionProtocolSha256 } from '../dialogue-model/runtime/v2/reception.ts';
import { validateParticipantModelPin } from '../dialogue-model/runtime/v2/participant-model-pin.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../dialogue-model/runtime/web/participant-usage-policy.ts';
import type { ParticipantService } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { overrideRotationMemorySource } from '../workers/tangram-experiment/src/rotation-memory-source.ts';
import { projectOwnRotationMemory, rotationMemoryPin } from '../dialogue-model/runtime/stimuli/rotation-memory.ts';

// This file exercises the stock of prepared Terra memos that earlier receptions claim. A new reception freezes the rotation-memory
// bundle instead and claims no stock (tests/rotation-memory-*.test.ts), so here the deploy is one without a bundle.
overrideRotationMemorySource(undefined);

const now = '2026-11-28T00:00:00.000Z';
const pin = validateParticipantModelPin({
  schemaVersion: 'participant_model_pin_v1', terraModelId: 'gpt-6.1-terra-2026-11-01',
  lunaModelId: 'gpt-6-luna-2026-10-01', jevModelId: 'typesafe/jev-1.14-20261014',
});
const protocol = validateReceptionProtocolV3({
  schemaVersion: 'reception_protocol_v3', protocolId: '44444444-4444-4444-8444-444444444444', revision: 1,
  allowedOrders: [['repair-first', 'bypass-enabled'], ['bypass-enabled', 'repair-first']],
  seedPolicy: 'shared', referenceMemory: true, betweenTrials: 'none', receptionNumberFormat: 'daily_seq3',
  rotationMode: 'relative_pm90', figureSelection: { mode: 'preset', setId: 'pilot-four-v1' }, figureSetPolicy: 'shared',
});
// The pool and recipe layers still serve four-figure settings (stock and claims made before #268 must stay readable), so the
// pool-level tests keep this four-figure protocol. The coordinator prepares explicit allocations: `trio` is its fixture.
const trio = validateReceptionProtocolV3({ ...protocol, figureSelection: { mode: 'custom', figureIds: ['F1', 'F2', 'F3'] } });
const participant = { participantModelPin: pin, participantRuntimeProfile: PARTICIPANT_PRODUCTION_PROFILE } as const;
const spec: PreparedPoolSpec = { protocol, orderIndex: 0, participant, poolKey: await preparedObservationPoolKey({ protocol, orderIndex: 0, participant }) };
let sequence = 1;
const newId = () => '00000000-0000-4000-8000-' + String(sequence++).padStart(12, '0');
const seed = () => sequence++ * 713;
function memory() {
  let data = new Map<string, unknown>(), tail: Promise<unknown> = Promise.resolve();
  const view = (values: Map<string, unknown>): PreparedPoolTransaction => ({
    async get<T>(key: string) { return structuredClone(values.get(key)) as T | undefined; },
    async put(entries) { for (const [key, value] of Object.entries(entries)) values.set(key, structuredClone(value)); },
    async list<T>({ prefix }: { prefix: string }) {
      return new Map([...values].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value) as T]));
    },
  });
  const storage: PreparedPoolStorage = {
    get: <T>(key: string) => view(data).get<T>(key),
    put: entries => view(data).put(entries),
    list: <T>(options: { prefix: string }) => view(data).list<T>(options),
    transaction<T>(write: (tx: PreparedPoolTransaction) => Promise<T>): Promise<T> {
      const next = tail.then(async () => {
        const staged = structuredClone(data), result = await write(view(staged));
        data = staged;
        return result;
      });
      tail = next.catch(() => {});
      return next;
    },
  };
  return storage;
}
const request = (receptionId = newId(), claimed: { revision: number } = protocol): PreparedClaimRequest => ({
  receptionId, objectId: 'a'.repeat(64), expectedRevision: 0, order: 0,
  protocolSha256: receptionProtocolSha256(JSON.stringify(claimed)), participant,
});
const failure = (code: string) => (error: unknown) => error instanceof PreparedObservationPoolError && error.code === code;
async function ready(storage: PreparedPoolStorage, selected = spec) {
  const job = await takePreparedObservationJob(storage, [selected], now);
  assert.ok(job);
  const bundle: PreparedObservationBundle = {
    bundleId: job.recipe.bundleId, poolKey: job.recipe.poolKey, preparedAt: now,
    randomSeeds: job.recipe.randomSeeds, plan: job.recipe.plan, entries: [],
  };
  await finishPreparedObservationJob(storage, job.recipe, { bundle }, now);
  return job;
}

test('preparation queues a bounded stock once and gives no admission a partial job', async () => {
  const storage = memory();
  await ensurePreparedObservationJobs(storage, [spec], now, { newId, randomSeed: seed });
  await ensurePreparedObservationJobs(storage, [spec], now, { newId, randomSeed: seed });
  assert.deepEqual((await preparedObservationCounts(storage, [spec]))[0], {
    orderIndex: 0, order: protocol.allowedOrders[0], ready: 0, queued: PREPARED_OBSERVATION_TARGET, preparing: 0, failed: 0,
  });
  await assert.rejects(claimPreparedObservation(storage, spec.poolKey, request(), now), failure('empty'));
  const running = await takePreparedObservationJob(storage, [spec], now);
  assert.ok(running);
  await assert.rejects(claimPreparedObservation(storage, spec.poolKey, request(), now), failure('empty'));
  await finishPreparedObservationJob(storage, running.recipe, { errorCode: 'preparation_failed' }, now);
  await assert.rejects(claimPreparedObservation(storage, spec.poolKey, request(), now), failure('empty'));
});

test('concurrent claims are exclusive and retries after a lost owner save reuse the same bundle', async () => {
  const storage = memory();
  await ensurePreparedObservationJobs(storage, [spec], now, { target: 2, newId, randomSeed: seed });
  await ready(storage); await ready(storage);
  const first = request(), second = request();
  const [a, b] = await Promise.all([
    claimPreparedObservation(storage, spec.poolKey, first, now),
    claimPreparedObservation(storage, spec.poolKey, second, now),
  ]);
  assert.notEqual(a.recipe.bundleId, b.recipe.bundleId);
  assert.equal((await claimPreparedObservation(storage, spec.poolKey, first, now)).recipe.bundleId, a.recipe.bundleId);
  await assert.rejects(claimPreparedObservation(storage, spec.poolKey, { ...first, objectId: 'b'.repeat(64) }, now), failure('conflict'));
  await assert.rejects(claimPreparedObservation(storage, spec.poolKey, { ...first, expectedRevision: 1 }, now), failure('conflict'));
  await assert.rejects(claimPreparedObservation(storage, spec.poolKey, request(), now), failure('empty'));
});

test('an interrupted alarm does not submit the same potentially billable observation again', async () => {
  const storage = memory();
  await ensurePreparedObservationJobs(storage, [spec], now, { target: 2, newId, randomSeed: seed });
  const interrupted = await takePreparedObservationJob(storage, [spec], now);
  const next = await takePreparedObservationJob(storage, [spec], now);
  assert.ok(interrupted); assert.ok(next);
  assert.notEqual(next.recipe.bundleId, interrupted.recipe.bundleId);
  const counts = (await preparedObservationCounts(storage, [spec]))[0];
  assert.equal(counts.failed, 1); assert.equal(counts.preparing, 1); assert.equal(counts.ready, 0);
});

test('a new configuration cannot claim old stock and preserves old claims', async () => {
  const storage = memory();
  await ensurePreparedObservationJobs(storage, [spec], now, { target: 1, newId, randomSeed: seed });
  await ready(storage);
  const claimed = request(), first = await claimPreparedObservation(storage, spec.poolKey, claimed, now);
  const newer = { ...protocol, revision: 2 };
  const other: PreparedPoolSpec = { ...spec, protocol: newer, poolKey: await preparedObservationPoolKey({ protocol: newer, orderIndex: 0, participant }) };
  await ensurePreparedObservationJobs(storage, [other], now, { target: 1, newId, randomSeed: seed });
  await assert.rejects(claimPreparedObservation(storage, other.poolKey, request(), now), failure('empty'));
  assert.equal((await claimPreparedObservation(storage, spec.poolKey, claimed, now)).recipe.bundleId, first.recipe.bundleId);
});

function coordinator(base: typeof trio = trio) {
  const storage = memory(), alarms: number[] = [];
  const control = { posts: 0, policy: pin, fail: false };
  const unused = async () => { throw new Error('unexpected dialogue call'); };
  const proxy: ParticipantService = {
    participantPolicy: async () => control.policy,
    participantUsagePolicy: async () => control.policy,
    participantChat: unused, participantChoices: unused, participantUsageChoices: unused,
    async participantUsageChat(payload: unknown, expected: string) {
      control.posts++;
      assert.equal(expected, pin.terraModelId);
      const body = payload as { purpose: string; messages: { content: string }[] };
      assert.equal(body.purpose, 'visual_observation');
      if (control.fail) return { status: 503, data: { error: 'unavailable' } };
      const input = JSON.parse(body.messages[1].content);
      const saved = settings.protocol.protocol.figureSelection;
      assert.equal(input.ownAnchors.length, saved.mode === 'custom' ? saved.figureIds.length : 4);
      const figures = input.ownAnchors.map(({ id }: { id: string }) => ({
        id, holistic: [], analytic: { shapes: ['三角'], composition: '辺がつながる', relations: [] }, unknowns: [],
      }));
      return { status: 200, data: { model: expected, choices: [{ message: { content: JSON.stringify({ figures }) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4, completion_tokens: 8 } } };
    },
  };
  const env = { PARTICIPANT_TERRA_ENABLED: 'on', PARTICIPANT_TERRA_PROFILE: PARTICIPANT_PRODUCTION_PROFILE, PARTICIPANT_AI_PROXY: proxy };
  const settings = { protocol: { protocol: base, revision: base.revision, savedAt: now, sha256: receptionProtocolSha256(JSON.stringify(base)) },
    mode: { value: 'on' as const, revision: 1, savedAt: now } };
  const service = new PreparedObservationCoordinator({ storage, env, readSettings: async () => structuredClone(settings), setAlarm: async time => { alarms.push(time); } });
  return { storage, env, settings, service, control, alarms };
}

// Use the deployed bundle only for the current admission cases. Keep the historical
// pool tests and the explicit deployment controls on their original fixtures.
const deployedBundle = { pin: rotationMemoryPin, project: projectOwnRotationMemory };
function currentCoordinator(t: import('node:test').TestContext, base = trio) {
  const previous = overrideRotationMemorySource(deployedBundle);
  if (previous !== deployedBundle) t.after(() => { overrideRotationMemorySource(previous); });
  const f = coordinator(base);
  Object.assign(f.env, { PARTICIPANT_TERRA_ALL_ROLES_ENABLED: 'on', PARTICIPANT_DIALOGUE_PROFILE: 'participant_dialogue_v36_jev_strategy' });
  const policy = validateParticipantModelPin({ schemaVersion: 'participant_model_pin_v3',
    terraModelId: pin.terraModelId, jevModelId: pin.jevModelId });
  const proxy = f.env.PARTICIPANT_AI_PROXY;
  proxy.participantUsagePolicyV3 = async () => policy;
  proxy.participantInitialObservationPolicy = async () => 'structured_outputs_v2';
  proxy.participantUsageGeneration = async () => { f.control.posts++; throw Error('unexpected generation'); };
  return { ...f, policy };
}

type Current = ReturnType<typeof currentCoordinator>;
function revise(f: Current, base = trio) {
  const next = { ...base, revision: f.settings.protocol.revision + 1 };
  f.settings.protocol = { protocol: next, revision: next.revision, savedAt: now, sha256: receptionProtocolSha256(JSON.stringify(next)) };
}

async function expectNoStock(f: Current, receptionId = newId()) {
  const { protocol: current, revision } = f.settings.protocol;
  const before = await f.storage.list({ prefix: '' });
  const { participant: bound } = await resolveParticipantConfiguration(f.env, current);
  assert.equal(bound.participantDialogueProfile, 'participant_dialogue_v36_jev_strategy');
  assert.deepEqual(await f.service.status(), {
    supported: false, protocolRevision: revision, targetPerOrder: PREPARED_OBSERVATION_TARGET, orders: [], errorCode: null,
  });
  assert.deepEqual(await f.service.prepare({ expectedProtocolRevision: revision }), { ok: false, error: 'unconfigured' });
  const input = { ...request(receptionId, current), participant: bound };
  await assert.rejects(f.service.claim(input), { message: 'reception_conflict' });
  assert.deepEqual(await f.storage.list({ prefix: '' }), before);
  assert.deepEqual(f.alarms, []);
  assert.equal(f.control.posts, 0);
}

test('v36 rejects stale scheduling and neither prepares nor claims shared observations', async t => {
  const f = currentCoordinator(t);
  assert.deepEqual(await f.service.prepare({ expectedProtocolRevision: 99 }), { ok: false, error: 'conflict' });
  await expectNoStock(f);
  await f.service.alarm();
  assert.equal(f.control.posts, 0);
  assert.equal((await f.storage.list({ prefix: '' })).size, 0);
});

test('a failing provider and a changed model pin cannot trigger v36 stock creation', async t => {
  const f = currentCoordinator(t);
  f.control.fail = true;
  await f.service.alarm();
  await expectNoStock(f);
  f.env.PARTICIPANT_AI_PROXY.participantUsagePolicyV3 = async () => ({
    ...f.policy, terraModelId: 'gpt-6.1-terra-2026-11-02',
  });
  await f.service.alarm();
  await expectNoStock(f);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

// Only older deployments could leave these jobs behind. Seed them through the
// pool API, independently of the current coordinator's eligibility checks.
async function oldStock(f: Current) {
  const old = { ...spec, protocol: trio, poolKey: preparedObservationPoolKey({ ...spec, protocol: trio }) };
  await ensurePreparedObservationJobs(f.storage, [old], now, { target: 1, newId, randomSeed: seed });
  return old;
}

test('delayed policy reads cannot enqueue a stale preparation or run an old alarm under v36', async t => {
  for (const operation of ['prepare', 'alarm'] as const) {
    const f = currentCoordinator(t);
    if (operation === 'alarm') await oldStock(f);
    const jobs = await f.storage.list({ prefix: 'prepared-observations:v1:job:' });
    const entered = deferred(), release = deferred();
    f.env.PARTICIPANT_AI_PROXY.participantUsagePolicyV3 = async () => {
      entered.resolve(); await release.promise; return f.policy;
    };
    const old = operation === 'prepare' ? f.service.prepare({ expectedProtocolRevision: 1 }) : f.service.alarm();
    // Fail immediately if the operation settles without reaching the policy read.
    assert.equal(await Promise.race([entered.promise.then(() => true), old.then(() => false)]), true);
    revise(f);
    f.env.PARTICIPANT_AI_PROXY.participantUsagePolicyV3 = async () => f.policy;
    try { await expectNoStock(f); } finally { release.resolve(); }
    const result = await old;
    if (operation === 'prepare') assert.deepEqual(result, { ok: false, error: 'unconfigured' });
    assert.deepEqual(await f.storage.list({ prefix: 'prepared-observations:v1:job:' }), jobs);
    assert.equal(f.control.posts, 0);
    assert.deepEqual(f.alarms, []);
  }
});

test('an invalid legacy ready memo cannot be claimed or regenerated by a pending v36 reception', async t => {
  const f = currentCoordinator(t);
  const old = await oldStock(f);
  await ready(f.storage, old);
  const rows = await f.storage.list<any>({ prefix: 'prepared-observations:v1:job:' });
  const [key, job] = [...rows].find(([, value]) => value.status === 'ready')!;
  job.bundle.entries = [{ entry: { memo: { figures: [{ analytic: { composition: 'changed after preparation' } }] } } }];
  await f.storage.put({ [key]: job });
  const id = newId();
  await expectNoStock(f, id);
  await expectNoStock(f, id);
});

test('after a lost owner write v36 leaves the prior claim intact across a protocol revision', async t => {
  const f = currentCoordinator(t);
  const old = await oldStock(f);
  await ready(f.storage, old);
  const input = request(undefined, trio);
  const first = await claimPreparedObservation(f.storage, old.poolKey, input, now);
  await expectNoStock(f, input.receptionId);
  revise(f);
  await expectNoStock(f, input.receptionId);
  assert.equal((await claimPreparedObservation(f.storage, old.poolKey, input, now)).recipe.bundleId, first.recipe.bundleId);
});

test('migrating a legacy preset to three figures still leaves v36 stock unavailable', async t => {
  const f = currentCoordinator(t, protocol);
  await expectNoStock(f);
  revise(f);
  await f.service.alarm();
  await expectNoStock(f);
});

test('a five-figure v36 protocol also rejects observation preparation and claims', async t => {
  const five = validateReceptionProtocolV3({ ...protocol, figureSelection: { mode: 'custom', figureIds: ['F1', 'F2', 'F3', 'F4', 'F5'] } });
  const f = currentCoordinator(t, five);
  await f.service.alarm();
  await expectNoStock(f);
});

test('an implicit legacy selection is never prepared for: status is unsupported, preparation and claim refuse, and no model is called (#268)', async () => {
  for (const figureSelection of [{ mode: 'preset', setId: 'pilot-four-v1' }, { mode: 'preset', setId: 'legacy-v1' }, { mode: 'preset', setId: 'bank-set-a' },
    { mode: 'seeded_random', selectionSeed: 7 }] as const) {
    const legacy = validateReceptionProtocolV3({ ...protocol, figureSelection });
    const f = coordinator(legacy);
    assert.deepEqual(await f.service.status(), { supported: false, protocolRevision: 1, targetPerOrder: PREPARED_OBSERVATION_TARGET, orders: [], errorCode: null });
    assert.deepEqual(await f.service.prepare({ expectedProtocolRevision: 1 }), { ok: false, error: 'unconfigured' });
    await f.service.alarm();
    const { participant: bound } = await resolveParticipantConfiguration(f.env, legacy);
    await assert.rejects(f.service.claim({ ...request(undefined, legacy), participant: bound }), { message: 'reception_conflict' });
    assert.equal(f.control.posts, 0); assert.deepEqual(f.alarms, []);
    assert.deepEqual([...(await f.storage.list({ prefix: 'prepared-observations:v1:' })).keys()], [], JSON.stringify(figureSelection));
  }
});

test('a legacy preset interrupts an old three-figure job without spending or claiming under v36', async t => {
  const f = currentCoordinator(t);
  const old = await oldStock(f);
  assert.ok(await takePreparedObservationJob(f.storage, [old], now));
  const jobs = await f.storage.list({ prefix: 'prepared-observations:v1:job:' });
  revise(f, protocol);
  await f.service.alarm();
  assert.deepEqual(await f.storage.list({ prefix: 'prepared-observations:v1:job:' }), jobs);
  const active = await f.storage.get<{ errorCode: string | null }>(PREPARED_OBSERVATION_ACTIVE);
  assert.equal(active?.errorCode, 'configuration_changed');
  await expectNoStock(f);
});

test('a deploy with the rotation-memory bundle prepares nothing: a new reception claims no stock, so there is nothing to wait for', async () => {
  const previous = overrideRotationMemorySource({ pin: rotationMemoryPin, project: projectOwnRotationMemory });
  try {
    const f = coordinator();
    assert.deepEqual(await f.service.status(), { supported: false, protocolRevision: 1, targetPerOrder: PREPARED_OBSERVATION_TARGET, orders: [], errorCode: null });
    assert.deepEqual(await f.service.prepare({ expectedProtocolRevision: 1 }), { ok: false, error: 'unconfigured' });
    await f.service.alarm();
    assert.equal(f.control.posts, 0, 'no observation is spent on stock nobody claims');
    assert.equal(f.alarms.length, 0);
  } finally { overrideRotationMemorySource(previous); }
});
