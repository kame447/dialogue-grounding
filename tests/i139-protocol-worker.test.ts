import test from 'node:test';
import { approveReception } from '../dialogue-model/runtime/v2/reception.ts';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clone, config, defer, raw } from './support/s5-base/support.ts';
import { recordHash } from '../workers/tangram-experiment/src/admin/index-store.ts';

// Real edge → session DO → AdminIndex. Only the model/task factory is replaced.
// Synthetic settings exercise the mechanism; none is a research choice.
registerHooks({ resolve(s, c, next) {
  if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true };
  if (s.startsWith('.') && c.parentURL?.startsWith('file:')) {
    const u = new URL(s, c.parentURL);
    if (!existsSync(fileURLToPath(u)) && existsSync(fileURLToPath(u) + '.ts')) return next(u.href + '.ts', c);
  }
  return next(s, c);
} });
const root = fileURLToPath(new URL('../', import.meta.url));
const { default: edge, TangramSession, AdminIndex }: any = await import(pathToFileURL(root + '/workers/tangram-experiment/src/index.ts').href);
const NativeRequest = globalThis.Request;
globalThis.Request = class extends NativeRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) { super(input, init?.body ? { ...init, duplex: 'half' } as RequestInit : init); }
};
const RF = 'repair-first', BE = 'bypass-enabled';
const origin = 'https://i139.invalid';
const adminToken = 'synthetic-admin-token-01234567890123456789';
const fields = (patch: Record<string, unknown> = {}) => ({ allowedOrders: [[BE, RF], [RF]], seedPolicy: 'per_trial', referenceMemory: false,
  betweenTrials: 'none', receptionNumberFormat: 'daily_seq3', rotationMode: 'relative_0', figureSelection: { mode: 'preset', setId: 'legacy-v1' }, figureSetPolicy: 'shared', ...patch });
const answers = { mental_effort: 4, task_difficulty: 4, smoothness: 4, bothersome: 4 };
const req = (path: string, body?: unknown, cookie?: string) => new Request('https://i139.invalid' + path, {
  method: body === undefined ? 'GET' : 'POST', headers: { ...(cookie ? { Cookie: cookie } : {}),
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
function memory() {
  let values = new Map<string, any>(), queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>) => { const run = queue.then(fn); queue = run.catch(() => {}); return run; };
  const view = (map: Map<string, any>) => ({
    async get(key: string) { return clone(map.get(key)); },
    async put(updates: Record<string, unknown>) { for (const [k, v] of Object.entries(updates)) map.set(k, clone(v)); },
    async delete(keys: string | string[]) { let n = 0; for (const k of Array.isArray(keys) ? keys : [keys]) n += Number(map.delete(k)); return n; },
    async list({ prefix, reverse, limit }: { prefix: string; reverse?: boolean; limit?: number }) {
      let rows = [...map].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b));
      if (reverse) rows.reverse(); if (limit) rows = rows.slice(0, limit); return new Map(rows);
    },
  });
  return { snapshot: () => clone(Object.fromEntries(values)), set: (k: string, v: unknown) => values.set(k, clone(v)), remove: (k: string) => values.delete(k),
    get: (k: string) => view(values).get(k), put: (u: Record<string, unknown>) => enqueue(() => view(values).put(u)),
    delete: (k: string | string[]) => enqueue(() => view(values).delete(k)), list: (o: any) => view(values).list(o),
    transaction(fn: (tx: any) => Promise<any>) { return enqueue(async () => { const staged = clone(values), r = await fn(view(staged)); values = staged; return r; }); },
    async setAlarm() {}, async deleteAlarm() {} };
}
/** workerd RPC results carry a non-enumerable function-valued Symbol.dispose. */
type IndexControl = { down: boolean; indexRemovalUnavailable: boolean; beforeCall?: (method: PropertyKey) => Promise<void> };
function rpc(target: any, control: IndexControl) {
  return new Proxy(target, { get(t, key) {
    const value = t[key];
    if (typeof value !== 'function') return value;
    return async (...args: unknown[]) => {
      if (control.down) throw new Error('synthetic index outage');
      if (control.beforeCall) await control.beforeCall(key);
      if (key === 'remove' && control.indexRemovalUnavailable) throw new Error('synthetic index removal outage');
      const result = await value.apply(t, args);
      if (result && typeof result === 'object') Object.defineProperty(result, Symbol.dispose, { value() {}, enumerable: false });
      return result;
    };
  } });
}
function harness(approval: 'legacy' | 'v36' = 'legacy') {
  const stores = new Map<string, ReturnType<typeof memory>>(), objects = new Map<string, any>(), tasks = new Map<string, any>(), inputs: any[] = [];
  const pending: Promise<unknown>[] = []; let modelCalls = 0;
  const indexStorage = memory();
  let index = new AdminIndex({ storage: indexStorage }, {});
  const control: IndexControl = { down: false, indexRemovalUnavailable: false };
  const rejectModel = async () => { modelCalls++; throw Error('no synthetic test may call a model'); };
  const objectEnv: any = { BASE_ASSIGNMENT_JSON: JSON.stringify(config()), RECEPTION_REQUIRED: 'on',
    ...(approval === 'v36' ? {
      PARTICIPANT_DIALOGUE_PROFILE: 'participant_dialogue_v36_jev_strategy',
      PARTICIPANT_TERRA_PROFILE: 'participant_production_usage_v1', PARTICIPANT_TERRA_ENABLED: 'on', PARTICIPANT_TERRA_ALL_ROLES_ENABLED: 'on',
      PARTICIPANT_AI_PROXY: {
        participantUsagePolicyV3: async () => ({ schemaVersion: 'participant_model_pin_v3',
          terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' }),
        participantInitialObservationPolicy: async () => 'structured_outputs_v2',
        participantPolicy: rejectModel, participantUsagePolicy: rejectModel, participantChat: rejectModel,
        participantChoices: rejectModel, participantUsageChat: rejectModel, participantUsageGeneration: rejectModel, participantUsageChoices: rejectModel,
      },
    } : {}),
    ADMIN_INDEX: { idFromName: (id: string) => id, get: () => rpc(index, control) },
    AI_PROXY: { chat: rejectModel } };
  function get(id: string) {
    if (!stores.has(id)) stores.set(id, memory());
    if (!objects.has(id)) {
      const o = new TangramSession({ storage: stores.get(id), id: { toString: () => id }, waitUntil(p: Promise<unknown>) { pending.push(p); } }, objectEnv);
      const createTrial = o.createTrial.bind(o);
      o.createTrial = async (input: any) => {
        inputs.push({ ...input, restore: input.restore ? clone(input.restore) : null });
        if (approval === 'v36') {
          // Keep the real scripted opening and pinned record. Simulate completion only.
          const task = await createTrial(input);
          const recordId = task.getState().sessionId;
          tasks.set(recordId, { complete: async () => {
            const saved = stores.get(id)!.snapshot()['record:' + recordId];
            await input.onPersist({ ...saved, status: 'completed', closed: true });
          } });
          return task;
        }
        const record = clone(input.restore ?? raw());
        if (!input.restore) {
          record.recordId = crypto.randomUUID(); record.seed = input.seed; record.strategy = input.strategy; record.options.referenceMemory = input.referenceMemory;
          // Stands in for implementer A's task: new records carry the mode and generated stimulus.
          record.options.rotationMode = input.rotationMode;
          if (input.openingMode) record.options.openingMode = input.openingMode;
          if (input.figureSelection) record.options.figureSelection = input.figureSelection; // frozen by a v3 plan; legacy-v1 needs no stimulus metadata
          record.stimulus = { version: 'synthetic-stimulus-v1', rotationMode: input.rotationMode, angles: { human: { h1: 0 }, ai: { a1: 0 } } };
        }
        const task = { getState: () => ({ version: 2, sessionId: record.recordId, status: record.status, events: [], submitted: record.status === 'completed', aiSubmitted: record.status === 'completed' }),
          persistNow: async () => input.onPersist(clone(record)), whenIdle: async () => {}, message: () => ({ eventId: 'synthetic', duplicate: false }),
          retry: async () => {}, submitHuman: async () => ({}), submitAI: async () => ({}),
          complete: async () => { record.status = 'completed'; record.closed = true; await input.onPersist(clone(record)); } };
        tasks.set(record.recordId, task); await input.onPersist(clone(record)); return task;
      };
      objects.set(id, o);
    }
    return objects.get(id);
  }
  const env = { ...objectEnv, NAMING_SESSIONS: { idFromName: (id: string) => id, idFromString: (id: string) => id, get },
    ADMIN_TOKEN: adminToken, ADMIN_RATE_LIMIT: { async limit() { return { success: true }; } },
    ASSETS: { async fetch() { return new Response('<html></html>'); } }, START_RATE_LIMIT: { async limit() { return { success: true }; } },
    QUESTIONNAIRE_RATE_LIMIT: { async limit() { return { success: true }; } } };
  const h = { get index() { return index; }, indexStorage, control, tasks, inputs, get, stores,
    edge: (r: Request) => edge.fetch(r, env) as Promise<Response>,
    async browser() { const r = await edge.fetch(req('/'), env); assert.equal(r.status, 200); return r.headers.get('set-cookie')!.split(';')[0]; },
    object: (cookie: string) => get(cookie.split('=')[1]),
    snapshot: (cookie: string) => stores.get(cookie.split('=')[1])!.snapshot(),
    evict() { objects.clear(); },
    evictIndex() { index = new AdminIndex({ storage: indexStorage }, {}); },
    async done() { await Promise.all(pending); assert.equal(modelCalls, 0); },
    async protocol(patch: Record<string, unknown> = {}) {
      const current = (await index.readReceptionSettings()).protocol;
      const r = await index.saveReceptionProtocol({ expectedRevision: current?.revision ?? 0,
        fields: fields({ referenceMemory: approval === 'v36', ...patch }) }); assert.equal(r.ok, true);
    },
    async mode(value: 'on' | 'off') { const m = (await index.readReceptionSettings()).mode; const r = await index.saveReceptionMode({ expectedRevision: m.revision, value }); assert.equal(r.ok, true); },
    async displayed() { const p = (await index.readReceptionSettings()).protocol; return { protocolId: p.protocol.protocolId, revision: p.revision, sha256: p.sha256 }; },
  };
  return h;
}
type H = ReturnType<typeof harness>;
const receive = async (h: H, cookie: string) => { const r = await h.edge(new Request('https://i139.invalid/api/reception', { method: 'POST', headers: { Cookie: cookie } })); return r; };
const reception = (h: H, cookie: string) => h.snapshot(cookie)['reception:v1'];
// Only post-approval cases use this saved pre-selection plan.
async function approve(h: H, cookie: string, order = 0) {
  assert.equal((await receive(h, cookie)).status, 200);
  const owner = h.object(cookie), { protocol, sha256 } = (await h.index.readReceptionSettings()).protocol;
  const saved = await approveReception(await owner.adminReception(), { expectedRevision: 0, order, protocol,
    expected: { protocolId: protocol.protocolId, revision: protocol.revision, sha256 }, openingMode: 'scripted_v1',
    approvedAt: new Date().toISOString(), randomSeed: () => crypto.getRandomValues(new Uint32Array(1))[0] });
  await owner.ctx.storage.put({ 'reception:v1': saved });
  await owner.indexReception(saved);
  return saved;
}
const start = (h: H, cookie: string, patch: Record<string, unknown> = {}) => h.edge(req('/api/start', { version: 2, expectedReceptionRevision: reception(h, cookie).revision, ...patch }, cookie));
const state = async (h: H, cookie: string) => (await h.edge(req('/api/state', undefined, cookie))).json();
const errorOf = async (r: Response) => (await r.json()).error;
async function configured(patch: Record<string, unknown> = {}, approval: 'legacy' | 'v36' = 'legacy') {
  const h = harness(approval); await h.protocol(patch); await h.mode('on'); return h;
}

test('env reception values are ignored: unsaved settings mean the default-on reception, even with no protocol and whatever the env says', async () => {
  for (const env of [{ RECEPTION_REQUIRED: 'on' }, { RECEPTION_REQUIRED: 'off', RECEPTION_PROTOCOL_JSON: '{"schemaVersion":"reception_protocol_v1"}' }]) {
    const h = harness(), cookie = await h.browser();
    h.object(cookie).env = { ...h.object(cookie).env, ...env };
    assert.equal((await state(h, cookie)).reception?.status, 'waiting');
    assert.equal((await h.edge(req('/api/start', { version: 2 }, cookie))).status, 409, 'no start before a reception and approval');
    assert.equal((await receive(h, cookie)).status, 200);
    assert.equal((await errorOf(await start(h, cookie))), 'reception_not_approved');
    assert.equal(h.inputs.length, 0); assert.equal(h.snapshot(cookie)['base:owner:v1'].activeKey, null);
    assert.equal(reception(h, cookie).plan, null); assert.equal(reception(h, cookie).number, '001');
    assert.deepEqual((await h.index.readReceptionSettings()).mode, { value: 'unset', revision: 0 }); await h.done();
  }
});

test('N1 default on, nothing saved: two browsers wait with numbers, one reception per browser, and nothing can start', async () => {
  const h = harness(), a = await h.browser(), b = await h.browser();
  const [ra1, ra2] = await Promise.all([receive(h, a), receive(h, a)]); assert.equal(ra1.status, 200); assert.equal(ra2.status, 200);
  assert.equal((await receive(h, b)).status, 200);
  const first = reception(h, a), second = reception(h, b);
  assert.notEqual(first.receptionId, second.receptionId); assert.deepEqual([first.number, second.number].sort(), ['001', '002']);
  h.evict(); assert.equal((await receive(h, a)).status, 200); assert.deepEqual(reception(h, a), first, 'reload keeps the same reception and number');
  for (const cookie of [a, b]) {
    assert.equal((await state(h, cookie)).reception.status, 'waiting');
    assert.equal(await errorOf(await start(h, cookie)), 'reception_not_approved');
    assert.equal(reception(h, cookie).plan, null); assert.equal(h.snapshot(cookie)['base:owner:v1'].activeKey, null);
  }
  await assert.rejects(async () => h.object(a).adminApproveReception({ expectedRevision: 0, order: 0, protocol: { protocolId: 'x', revision: 1, sha256: '0'.repeat(64) } }),
    (e: any) => e.message === 'protocol_unconfigured');
  assert.equal(reception(h, a).status, 'pending'); assert.equal(h.inputs.length, 0);
  const s = await h.index.readReceptionSettings(); assert.equal(s.protocol, null); assert.deepEqual(s.mode, { value: 'unset', revision: 0 });
  assert.deepEqual([...(await h.indexStorage.list({ prefix: 'reception-' })).keys()], [], 'nothing was saved on the researcher\'s behalf');
  await h.done();
});

test('N2 the mode is never saved: saving a protocol lets the researcher approve the waiting reception, and the plan reaches the trial', async () => {
  for (const rotationMode of ['relative_0', 'relative_pm90']) {
    const h = harness('v36'), cookie = await h.browser(); assert.equal((await receive(h, cookie)).status, 200);
    await h.protocol({ rotationMode, allowedOrders: [[BE, RF]] });
    await h.object(cookie).adminApproveReception({ expectedRevision: 0, order: 0, protocol: await h.displayed() });
    assert.equal(reception(h, cookie).status, 'approved'); assert.deepEqual(reception(h, cookie).plan.trials.map((t: any) => t.rotationMode), [rotationMode, rotationMode]);
    const [s1, s2] = await Promise.all([start(h, cookie), start(h, cookie)]);
    assert.deepEqual([s1.status, s2.status].sort(), [200, 409], 'a double start makes one trial');
    assert.equal(h.inputs.filter(i => !i.restore).length, 1); assert.equal(h.inputs[0].rotationMode, rotationMode); assert.equal(h.inputs[0].strategy, BE);
    const first = reception(h, cookie).trials[0].recordId, admitted = h.snapshot(cookie)['base:owner:v1'].admissions.initial.record;
    assert.equal(admitted.recordId, first); assert.equal(admitted.options.rotationMode, rotationMode); assert.equal(admitted.stimulus.rotationMode, rotationMode);
    await h.tasks.get(first).complete();
    const next = await start(h, cookie, { expectedRecordId: first }); assert.equal(next.status, 200);
    assert.equal(h.inputs.filter(i => !i.restore).at(-1).strategy, RF);
    assert.deepEqual((await h.index.readReceptionSettings()).mode, { value: 'unset', revision: 0 }); await h.done();
  }
});

test('N3 explicit off: a new browser uses the legacy start, and a reception made before off never falls back to it', async () => {
  const h = harness(), waiting = await h.browser(); assert.equal((await receive(h, waiting)).status, 200);
  await h.mode('off');
  const fresh = await h.browser();
  assert.equal(Object.hasOwn(await state(h, fresh), 'reception'), false); assert.equal((await receive(h, fresh)).status, 404);
  const r = await h.edge(req('/api/start', { version: 2 }, fresh)); assert.equal(r.status, 200);
  assert.equal(h.snapshot(fresh)['base:owner:v1'].admissions.initial.record.assignment.source.kind, 'server_config_v1');
  const before = h.snapshot(waiting), factories = h.inputs.length;
  assert.equal((await h.edge(req('/api/start', { version: 2 }, waiting))).status, 409);
  assert.equal(await errorOf(await start(h, waiting)), 'reception_not_approved');
  assert.deepEqual(h.snapshot(waiting), before); assert.equal(h.inputs.length, factories); await h.done();
});

test('N4 off then on without a protocol: new browsers wait again, and approval and start stay closed', async () => {
  const h = harness(); await h.mode('off'); await h.mode('on');
  const cookie = await h.browser(); assert.equal((await state(h, cookie)).reception.status, 'waiting'); assert.equal((await receive(h, cookie)).status, 200);
  assert.equal(await errorOf(await start(h, cookie)), 'reception_not_approved');
  await assert.rejects(async () => h.object(cookie).adminApproveReception({ expectedRevision: 0, order: 0, protocol: { protocolId: 'x', revision: 1, sha256: '0'.repeat(64) } }),
    (e: any) => e.message === 'protocol_unconfigured');
  assert.equal(h.inputs.length, 0); assert.equal(reception(h, cookie).status, 'pending'); await h.done();
});

test('R2 a previous-version legacy owner with an in-progress trial keeps it under the unsaved default: long-lived and recreated, no second trial', async () => {
  const h = harness(), old = harness(); await old.mode('off'); const cookie = await old.browser();
  const r = await old.edge(req('/api/start', { version: 2 }, cookie)); assert.equal(r.status, 200); const recordId = (await r.json()).trial.sessionId; await old.done();
  const id = cookie.split('=')[1]; h.get(id); for (const [k, v] of Object.entries(old.snapshot(cookie))) h.stores.get(id)!.set(k, v);
  const before = h.snapshot(cookie);
  for (const evicted of [false, true]) {
    if (evicted) h.evict();
    const s = await state(h, cookie); assert.equal(s.trial.sessionId, recordId); assert.equal(Object.hasOwn(s, 'reception'), false);
    const again = await h.edge(req('/api/start', { version: 2 }, cookie)); assert.equal(again.status, 409); assert.equal(await errorOf(again), 'reception_required');
  }
  assert.equal(h.inputs.filter(i => !i.restore).length, 0, 'no new trial');
  assert.equal(Object.hasOwn(h.snapshot(cookie), 'reception:v1'), false, 'never converted to a reception owner');
  // Restoring re-persists the same trial (the owner revision may advance); identity, admissions and assignment never change.
  const owner = h.snapshot(cookie)['base:owner:v1'], was = before['base:owner:v1'];
  assert.equal(owner.ownerId, was.ownerId); assert.equal(owner.activeKey, was.activeKey); assert.deepEqual(Object.keys(owner.admissions), Object.keys(was.admissions));
  assert.equal(owner.admissions.initial.record.recordId, recordId); assert.deepEqual(owner.admissions.initial.assignment, was.admissions.initial.assignment);
  assert.notEqual((await receive(h, cookie)).status, 200);
  await h.done();
});

test('D1: approval uses one snapshot; a stale protocol version or stale reception revision creates no plan', async () => {
  const h = await configured({}, 'v36'), cookie = await h.browser(); assert.equal((await receive(h, cookie)).status, 200);
  const shown = await h.displayed(), o = h.object(cookie);
  await h.protocol({ rotationMode: 'relative_pm90' });
  const before = h.snapshot(cookie);
  await assert.rejects(() => o.adminApproveReception({ expectedRevision: 0, order: 1, protocol: shown }), (e: any) => e.message === 'protocol_changed');
  assert.deepEqual(h.snapshot(cookie), before);
  const current = await h.displayed();
  await assert.rejects(() => o.adminApproveReception({ expectedRevision: 1, order: 0, protocol: current }), (e: any) => e.message === 'reception_conflict');
  assert.deepEqual(h.snapshot(cookie), before);
  for (const bad of [undefined, { ...(await h.displayed()), extra: 1 }])
    await assert.rejects(() => o.adminApproveReception({ expectedRevision: 0, order: 0, protocol: bad }), (e: any) => e.message === 'protocol_changed');
  const fresh = await h.displayed();
  await o.adminApproveReception({ expectedRevision: 0, order: 0, protocol: fresh });
  const plan = reception(h, cookie).plan;
  assert.equal(plan.schemaVersion, 'reception_plan_v3'); assert.equal(plan.protocolRevision, fresh.revision); assert.equal(plan.protocolSha256, fresh.sha256);
  assert.deepEqual(plan.trials.map((t: any) => t.rotationMode), ['relative_pm90', 'relative_pm90']);
  // Concurrent save and approval: whichever order wins, the frozen plan matches the displayed version or nothing is approved.
  for (let i = 0; i < 4; i++) {
    const g = await configured({}, 'v36'), c = await g.browser(); assert.equal((await receive(g, c)).status, 200);
    const shownNow = await g.displayed();
    const [, approval] = await Promise.allSettled([g.protocol({ rotationMode: 'relative_pm90' }),
      g.object(c).adminApproveReception({ expectedRevision: 0, order: 0, protocol: shownNow })]);
    const saved = reception(g, c);
    if (approval.status === 'fulfilled') { assert.equal(saved.plan.protocolSha256, shownNow.sha256); assert.equal(saved.plan.trials[0].rotationMode, 'relative_0'); }
    else { assert.equal(saved.status, 'pending'); assert.equal(saved.plan, null); }
    await g.done();
  }
  await h.done();
});

test('the plan mode reaches only new tasks, both strategies get the same mode, and restore takes it from the record', async () => {
  for (const rotationMode of ['relative_pm90', 'relative_0']) {
    const h = await configured({ rotationMode }), cookie = await h.browser(); await approve(h, cookie);
    const r1 = await start(h, cookie); assert.equal(r1.status, 200); const first = (await r1.json()).trial.sessionId;
    await h.tasks.get(first).complete();
    assert.equal((await start(h, cookie, { expectedRecordId: first })).status, 200);
    const fresh = h.inputs.filter(i => !i.restore);
    assert.deepEqual(fresh.map(i => [i.strategy, i.rotationMode]), [[BE, rotationMode], [RF, rotationMode]]);
    await h.protocol({ rotationMode: rotationMode === 'relative_0' ? 'relative_pm90' : 'relative_0' });
    h.evict(); h.inputs.length = 0;
    assert.equal((await state(h, cookie)).trial.status, 'dialogue');
    const restored = h.inputs.find(i => i.restore);
    assert.ok(restored); assert.equal(Object.hasOwn(restored, 'rotationMode'), false); assert.equal(restored.restore.options.rotationMode, rotationMode);
    await h.done();
  }
});

test('records whose mode or stimulus disagrees with the plan are rejected in both the owner copy and the archive', async () => {
  for (const side of ['owner', 'archive'] as const) for (const damage of ['mode', 'stimulus', 'missing']) {
    const h = await configured(), cookie = await h.browser(); await approve(h, cookie);
    const id = (await (await start(h, cookie)).json()).trial.sessionId;
    const store = h.stores.get(cookie.split('=')[1])!, snap = store.snapshot();
    const edit = (record: any) => { if (damage === 'mode') record.options.rotationMode = 'relative_pm90';
      else if (damage === 'stimulus') record.stimulus.rotationMode = 'relative_pm90'; else { delete record.options.rotationMode; delete record.stimulus; } };
    if (side === 'owner') { const owner = snap['base:owner:v1']; edit(owner.admissions.initial.record); store.set('base:owner:v1', owner); }
    else { const record = snap['record:' + id]; edit(record); store.set('record:' + id, record); }
    h.evict();
    await assert.rejects(() => h.object(cookie).adminRecord(id));
    const s = await h.edge(req('/api/state', undefined, cookie)); assert.notEqual((await s.json()).trial?.sessionId, id, side + ' ' + damage + ' must not restore');
    await h.done();
  }
});

// D2: the owner class comes from stored state; the global mode matters only for new starts, new receptions,
// approvals and prepare-next. Existing trials never read the settings.
type Owner = 'unused' | 'pending' | 'cancelled' | 'approved' | 'in_progress' | 'finished' | 'legacy' | 'legacy_active';
/** A legacy owner whose trial was made by the previous version, where the mode was never saved: it is built in a
 * separate deployment under an explicit off, then only its stored state moves into `h` (which keeps its own settings). */
async function previousVersionLegacyOwner(h: H) {
  const old = harness(); await old.mode('off'); const cookie = await old.browser();
  const r = await old.edge(req('/api/start', { version: 2 }, cookie)); assert.equal(r.status, 200);
  const recordId: string = (await r.json()).trial.sessionId; await old.tasks.get(recordId).complete(); await old.done();
  const id = cookie.split('=')[1]; h.get(id);
  for (const [k, v] of Object.entries(old.snapshot(cookie))) h.stores.get(id)!.set(k, v);
  return { cookie, recordId };
}
async function build(owner: Owner, unset = false) {
  const h = harness(); await h.protocol(); let cookie: string, recordId: string | null = null;
  // `unset` never saves a mode: the state every deployment of this change starts from.
  const on = async () => { if (!unset) await h.mode('on'); };
  if (owner === 'legacy' && unset) ({ cookie, recordId } = await previousVersionLegacyOwner(h));
  else if (owner === 'legacy' || owner === 'unused') {
    cookie = await h.browser();
    if (owner === 'legacy') {
      await h.mode('off');
      const r = await h.edge(req('/api/start', { version: 2 }, cookie)); assert.equal(r.status, 200); recordId = (await r.json()).trial.sessionId; await h.tasks.get(recordId!).complete();
    }
    await on();
  } else if (owner === 'legacy_active') {
    await on(); const id = 'b'.repeat(64); cookie = 'tangram_session=' + id; h.get(id);
    const record = clone(raw()); recordId = record.recordId = crypto.randomUUID();
    h.stores.get(id)!.set('active', record);
  } else {
    await on(); cookie = await h.browser();
    if (owner === 'pending' || owner === 'cancelled') assert.equal((await receive(h, cookie)).status, 200);
    else await approve(h, cookie, owner === 'finished' ? 1 : 0);
    if (owner === 'cancelled') await h.object(cookie).adminCancelReception({ expectedRevision: 0 });
    if (owner === 'in_progress' || owner === 'finished') { recordId = (await (await start(h, cookie)).json()).trial.sessionId; await h.tasks.get(recordId!).complete(); }
  }
  return { h, cookie: cookie!, recordId };
}
const expectations: Record<Owner, Record<'on' | 'off' | 'fail' | 'unset', { state: string | null; start: number; prepare?: number }>> = {
  unused: { on: { state: 'waiting', start: 409 }, off: { state: null, start: 200 }, fail: { state: 'unavailable', start: 409 } },
  pending: { on: { state: 'waiting', start: 409 }, off: { state: 'waiting', start: 409 }, fail: { state: 'waiting', start: 409 } },
  cancelled: { on: { state: 'unavailable', start: 409 }, off: { state: 'unavailable', start: 409 }, fail: { state: 'unavailable', start: 409 } },
  approved: { on: { state: 'ready', start: 200 }, off: { state: 'ready', start: 200 }, fail: { state: 'unavailable', start: 409 } },
  in_progress: { on: { state: 'in_progress', start: 200, prepare: 409 }, off: { state: 'in_progress', start: 200, prepare: 409 }, fail: { state: 'unavailable', start: 409, prepare: 409 } },
  finished: { on: { state: 'finished', start: 409, prepare: 409 }, off: { state: 'finished', start: 409, prepare: 409 }, fail: { state: 'finished', start: 409, prepare: 409 } },
  legacy: { on: { state: null, start: 409, prepare: 409 }, off: { state: null, start: 200, prepare: 201 }, fail: { state: null, start: 409, prepare: 409 } },
  legacy_active: { on: { state: null, start: 409 }, off: { state: null, start: 409 }, fail: { state: null, start: 409 } },
} as any;
// Reception is the default: an unsaved mode behaves exactly like an explicit on.
for (const owner of Object.keys(expectations) as Owner[]) expectations[owner].unset = expectations[owner].on;
for (const owner of Object.keys(expectations) as Owner[]) for (const mode of ['on', 'off', 'fail', 'unset'] as const) test(`D2 ${owner} owner with settings ${mode}`, async () => {
  const { h, cookie, recordId } = await build(owner, mode === 'unset'), expected = expectations[owner][mode];
  if (mode === 'unset') assert.deepEqual((await h.index.readReceptionSettings()).mode, { value: 'unset', revision: 0 }, 'the mode is never saved');
  if (mode === 'off') await h.mode('off');
  if (mode === 'fail') h.control.down = true;
  for (const evicted of [false, true]) {
    if (evicted) h.evict();
    const s = await state(h, cookie);
    assert.equal(s.reception?.status ?? null, expected.state, 'state ' + (evicted ? 'after recreation' : 'long-lived'));
    if (s.reception) assert.deepEqual(Object.keys(s.reception).sort(), ['number', 'revision', 'status']);
  }
  const before = h.snapshot(cookie), factories = h.inputs.filter(i => !i.restore).length;
  const hadReception = Object.hasOwn(before, 'reception:v1'), hadOwner = Object.hasOwn(before, 'base:owner:v1');
  const body = hadReception ? { version: 2, expectedReceptionRevision: reception(h, cookie).revision, ...(recordId ? { expectedRecordId: recordId } : {}) } : { version: 2 };
  const r = await h.edge(req('/api/start', body, cookie));
  assert.equal(r.status, expected.start, 'start');
  // A legacy owner's start only returns its completed trial; it never creates another one.
  if (owner === 'legacy') assert.equal(h.inputs.filter(i => !i.restore).length, factories);
  if (expected.start !== 200) {
    const after = h.snapshot(cookie);
    assert.equal(h.inputs.filter(i => !i.restore).length, factories, 'no new task'); assert.deepEqual(after['reception:v1'], before['reception:v1']);
    assert.equal(Object.hasOwn(after, 'reception:v1'), hadReception, 'no reception created'); assert.equal(Object.hasOwn(after, 'base:owner:v1'), hadOwner, 'no owner promotion');
    if (owner === 'legacy' && (mode === 'on' || mode === 'unset')) assert.equal(await errorOf(r), 'reception_required');
  }
  if (expected.prepare !== undefined && recordId) {
    const p = await h.object(cookie).adminPrepareNext(recordId).then(() => 201, () => 409);
    assert.equal(p, expected.prepare, 'prepare-next');
  }
  // A reception is never created for an owner that is not unused, nor while settings are off or unreadable.
  const created = await receive(h, cookie);
  if (owner === 'unused' && (mode === 'on' || mode === 'unset')) assert.equal(created.status, 200);
  else if (!hadReception) { assert.notEqual(created.status, 200); assert.equal(Object.hasOwn(h.snapshot(cookie), 'reception:v1'), false); }
  if (recordId && owner !== 'legacy_active') assert.equal((await h.edge(req(`/api/records/${recordId}/questionnaire`, { answers, comment: '', submit: true }, cookie))).status, 200, 'existing questionnaire never reads settings');
  if (owner === 'legacy_active') assert.ok(await h.object(cookie).adminRecord(recordId!), 'legacy evidence stays readable');
  await h.done();
});

test('D2: off closes pending approval; settings that cannot be read never count as off', async () => {
  const h = await configured(), cookie = await h.browser(); assert.equal((await receive(h, cookie)).status, 200);
  await h.mode('off');
  await assert.rejects(async () => h.object(cookie).adminApproveReception({ expectedRevision: 0, order: 0, protocol: await h.displayed() }), (e: any) => e.message === 'reception_closed');
  const fresh = harness(), c = await fresh.browser(); await fresh.protocol(); await fresh.mode('on'); await fresh.mode('off');
  fresh.indexStorage.remove('reception-mode:current'); // history remains: damaged, not unsaved
  const s = await state(fresh, c); assert.equal(s.reception?.status, 'unavailable');
  assert.equal((await fresh.edge(req('/api/start', { version: 2 }, c))).status, 409);
  assert.equal(fresh.inputs.length, 0); await h.done(); await fresh.done();
});

test('D3: questionnaire_required is frozen in the plan and needs this predecessor\'s valid submitted questionnaire', async () => {
  const h = await configured({ betweenTrials: 'questionnaire_required' }), cookie = await h.browser(); await approve(h, cookie);
  assert.equal(reception(h, cookie).plan.betweenTrials, 'questionnaire_required');
  const first = (await (await start(h, cookie)).json()).trial.sessionId; await h.tasks.get(first).complete();
  await h.protocol({ betweenTrials: 'none' });
  const store = h.stores.get(cookie.split('=')[1])!;
  const valid = { version: 'provisional-v0', status: 'submitted', answers, comment: '', createdAt: '2026-10-28T00:00:00.000Z', updatedAt: '2026-10-28T00:00:00.000Z', submittedAt: '2026-10-28T00:00:00.000Z' };
  const nextBody = () => ({ expectedRecordId: first });
  const blocked = async (label: string) => {
    const before = h.snapshot(cookie), count = h.inputs.length;
    const r = await start(h, cookie, nextBody()); assert.equal(r.status, 409, label); assert.equal(await errorOf(r), 'questionnaire_required', label);
    assert.deepEqual(h.snapshot(cookie), before, label); assert.equal(h.inputs.length, count, label);
  };
  assert.equal((await state(h, cookie)).reception.status, 'questionnaire');
  await blocked('none saved');
  const draft = await h.edge(req(`/api/records/${first}/questionnaire`, { answers: { mental_effort: 4 }, comment: '', submit: false }, cookie)); assert.equal(draft.status, 200);
  await blocked('draft');
  const qKey = Object.keys(store.snapshot()).find(k => k !== 'record:' + first && k.endsWith(first) && JSON.stringify(store.snapshot()[k]).includes('provisional-v1'))!;
  assert.ok(qKey, 'questionnaire storage key');
  const without = (name: string) => { const v: any = clone(valid); delete v[name]; return v; };
  for (const [label, value] of [['missing comment', without('comment')], ['numeric comment', { ...valid, comment: 1 }], ['bad submittedAt', { ...valid, submittedAt: 'yesterday' }],
    ['null submittedAt', { ...valid, submittedAt: null }], ['bad createdAt', { ...valid, createdAt: '2026-10-28' }], ['missing answer', { ...valid, answers: { ...answers, bothersome: null } }],
    ['extra answer', { ...valid, answers: { ...answers, extra: 4 } }], ['out of range', { ...valid, answers: { ...answers, smoothness: 8 } }],
    ['other version', { ...valid, version: 'provisional-v999' }], ['extra field', { ...valid, recordId: first }], ['draft status', { ...valid, status: 'draft' }]] as const) {
    store.set(qKey, value); await blocked(label);
  }
  // A valid submitted answer stored under another record's key does not count for this predecessor.
  store.remove(qKey); store.set(qKey.replace(first, '99999999-9999-4999-8999-999999999999'), valid); await blocked('other record');
  h.evict(); await blocked('after recreation');
  const submitted = await h.edge(req(`/api/records/${first}/questionnaire`, { answers, comment: '', submit: true }, cookie)); assert.equal(submitted.status, 200);
  assert.equal((await state(h, cookie)).reception.status, 'in_progress');
  const both = await Promise.all([start(h, cookie, nextBody()), start(h, cookie, nextBody())]);
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]); assert.equal(reception(h, cookie).trials.length, 2);
  await h.done();
});

test('D3: a none plan never waits for a questionnaire, even after the protocol is re-saved as required', async () => {
  const h = await configured(), cookie = await h.browser(); await approve(h, cookie);
  const first = (await (await start(h, cookie)).json()).trial.sessionId; await h.tasks.get(first).complete();
  await h.protocol({ betweenTrials: 'questionnaire_required' });
  assert.equal((await state(h, cookie)).reception.status, 'in_progress');
  assert.equal((await start(h, cookie, { expectedRecordId: first })).status, 200); await h.done();
});

const questionnairePath = (id: string) => `/api/records/${id}/questionnaire`;
const adminRecordPath = (id: string) => `/admin/record/${id}`;
const admin = (h: H, path: string, form?: URLSearchParams, headers: Record<string, string> = {}) => h.edge(new Request(origin + path, {
  method: form ? 'POST' : 'GET', headers: { Authorization: `Bearer ${adminToken}`, Origin: origin, ...headers }, body: form,
}));
const removeTrial = (h: H, id: string) => admin(h, adminRecordPath(id) + '/delete', new URLSearchParams({ confirm: id }));

async function deletionFixture(completed: boolean) {
  const h = await configured(), cookie = await h.browser();
  await approve(h, cookie);
  const admitted = await start(h, cookie);
  assert.equal(admitted.status, 200);
  const first = (await admitted.json()).trial.sessionId as string;
  const questionnaire = { answers, comment: 'synthetic questionnaire', submit: true };
  await h.tasks.get(first).complete();
  assert.equal((await h.edge(req(questionnairePath(first), questionnaire, cookie))).status, 200);
  const next = await start(h, cookie, { expectedRecordId: first });
  assert.equal(next.status, 200);
  const second = (await next.json()).trial.sessionId as string;
  if (completed) {
    await h.tasks.get(second).complete();
    assert.equal((await h.edge(req(questionnairePath(second), questionnaire, cookie))).status, 200);
  }
  await h.object(cookie).alarm(); // Use the production re-index path for the synthetic task records.
  await h.done();
  assert.ok(await h.index.get(first));
  assert.ok(await h.index.get(second));
  return { h, cookie, first, second };
}

for (const completed of [false, true]) test(`#209 deletion: ${completed ? 'completed' : 'in-progress'} active trial stays deleted after re-index and restart`, async () => {
  const { h, cookie, first, second } = await deletionFixture(completed);
  const previous = h.snapshot(cookie), summary = await h.index.get(second), owner = h.object(cookie);
  const storedReception = reception(h, cookie);
  const questionnaire = await h.edge(req(questionnairePath(second), undefined, cookie));
  if (completed) assert.equal(questionnaire.status, 200);
  assert.equal(h.tasks.get(second).getState().sessionId, second);
  const deletePath = adminRecordPath(second) + '/delete';
  assert.equal((await admin(h, deletePath)).status, 404);
  assert.equal((await admin(h, deletePath, new URLSearchParams({ confirm: first }))).status, 400);
  assert.deepEqual(h.snapshot(cookie), previous);
  assert.deepEqual(await h.index.audit(), []);

  const response = await removeTrial(h, second);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/admin?deleted=1');
  assert.equal(await h.index.get(second), null);
  const after = h.snapshot(cookie);
  assert.ok(after.tombstones.includes(second));
  assert.ok(!Object.hasOwn(after, 'record:' + second) && !Object.hasOwn(after.ledger, second));
  assert.equal(after['base:owner:v1'].admissions['after:' + first].errorCode, 'record_deleted');
  assert.deepEqual(reception(h, cookie), storedReception, 'the reception retains its historical trial slot');
  assert.deepEqual(after['record:' + first], previous['record:' + first]);
  assert.equal((await h.edge(req(questionnairePath(second), undefined, cookie))).status, 404);
  assert.equal((await h.edge(req(questionnairePath(first), undefined, cookie))).status, 200);
  assert.equal((await admin(h, adminRecordPath(second) + '.json')).status, 404);
  const list = await (await admin(h, '/admin')).text();
  assert.ok(list.includes(adminRecordPath(first)));
  assert.ok(!list.includes(adminRecordPath(second)));

  const audit = await h.index.audit();
  assert.equal(audit.length, 1);
  assert.deepEqual(audit[0], { recordHash: await recordHash(second), deletedAt: audit[0].deletedAt, reason: 'admin' });
  assert.equal(Number.isFinite(Date.parse(audit[0].deletedAt)), true);
  const factories = h.inputs.length;
  await assert.rejects(h.tasks.get(second).persistNow());
  assert.equal(await h.index.upsert(summary), false, 'a delayed summary cannot overwrite the index tombstone');
  await owner.alarm();
  h.evict();
  assert.equal((await h.edge(req('/api/state', undefined, cookie))).status, 401);
  assert.equal((await start(h, cookie, { expectedRecordId: second })).status, 401);
  const history = await h.edge(req('/api/sessions', undefined, cookie));
  assert.equal(history.status, 200);
  const { sessions } = await history.json();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].resumable, false);
  assert.equal(sessions[0].activeRecordId, null);
  assert.deepEqual(sessions[0].records.map((entry: { recordId: string }) => entry.recordId), [first]);
  assert.equal((await removeTrial(h, second)).status, 404);
  assert.equal((await h.edge(req(questionnairePath(first), undefined, cookie))).status, 200);
  assert.equal(h.inputs.length, factories);
  assert.deepEqual(await h.index.audit(), audit, 'retried deletion creates no duplicate audit entry');
  assert.deepEqual(h.snapshot(cookie), after);
  await h.done();
});

test('#209 deletion: deleting a completed predecessor preserves its successor and its questionnaire', async () => {
  const { h, cookie, first, second } = await deletionFixture(true);
  const before = h.snapshot(cookie);
  assert.equal((await removeTrial(h, first)).status, 303);
  h.evict();
  assert.equal((await state(h, cookie)).trial.sessionId, second);
  assert.deepEqual(h.snapshot(cookie)['record:' + second], before['record:' + second]);
  assert.deepEqual(reception(h, cookie), before['reception:v1']);
  assert.equal((await h.edge(req(questionnairePath(first), undefined, cookie))).status, 404);
  const questionnaire = await h.edge(req(questionnairePath(second), undefined, cookie));
  assert.equal(questionnaire.status, 200);
  await h.done();
});

test('#209 deletion: owner tombstone repairs a stale index and records the audit when re-indexing after an outage', async () => {
  const { h, cookie, first, second } = await deletionFixture(true);
  const summary = await h.index.get(second);
  h.control.indexRemovalUnavailable = true;
  const attempt = await removeTrial(h, second).catch(() => null);
  assert.ok(!attempt || attempt.status >= 500, 'only a completed deletion may redirect as successful');
  assert.ok(h.snapshot(cookie).tombstones.includes(second));
  assert.equal((await h.edge(req(questionnairePath(second), undefined, cookie))).status, 404);
  assert.equal((await h.edge(req('/api/state', undefined, cookie))).status, 401);
  assert.equal((await admin(h, adminRecordPath(second) + '.json')).status, 404);
  assert.deepEqual(await h.index.get(second), summary, 'only the index write failed');
  assert.deepEqual(await h.index.audit(), []);
  await assert.rejects(h.tasks.get(second).persistNow());

  h.control.indexRemovalUnavailable = false;
  h.evict();
  await h.object(cookie).alarm();
  assert.equal(await h.index.get(second), null);
  assert.equal(await h.index.upsert(summary), false);
  const audit = await h.index.audit();
  assert.equal(audit.length, 1);
  assert.deepEqual(audit[0], { recordHash: await recordHash(second), deletedAt: audit[0].deletedAt, reason: 'admin' });
  assert.ok(await h.index.get(first));
  await h.object(cookie).alarm();
  assert.deepEqual(await h.index.audit(), audit);
  await h.done();
});

const roleKey = (id: string) => 'participant-role:' + id;
const roleAudit = (h: H) => Object.entries(h.indexStorage.snapshot())
  .filter(([key]) => key.startsWith('participant-role-audit:')).map(([, entry]) => entry);
const setTrialRole = (h: H, id: string, role: string) =>
  admin(h, adminRecordPath(id) + '/participant-role', new URLSearchParams({ role }), { Accept: 'application/json' });
function setBatchRole(h: H, receptionId: string, role: string, shownIds: readonly string[]) {
  const form = new URLSearchParams({ role });
  for (const id of shownIds) form.append('recordId', id);
  return admin(h, `/admin/reception/${receptionId}/participant-role`, form, { Accept: 'application/json' });
}

test('admin log reads each owner once per page and skips large archives for non-interrupted receptions', async t => {
  const { h, cookie, first, second } = await deletionFixture(false);
  const owner = h.object(cookie);
  const read = t.mock.method(owner, 'adminRecordListStates', owner.adminRecordListStates.bind(owner));
  const store = h.stores.get(cookie.split('=')[1])!;
  const keys: unknown[] = [];
  const get = store.get.bind(store);
  t.mock.method(store, 'get', async (key: string) => { keys.push(key); return get(key); });
  const firstPage = await (await admin(h, '/admin')).text();
  assert.ok(firstPage.includes(adminRecordPath(first)) && firstPage.includes(adminRecordPath(second)));
  assert.equal(read.mock.callCount(), 1);
  assert.equal(await (await admin(h, '/admin')).text(), firstPage);
  assert.equal(read.mock.callCount(), 2, 'every page reconciles against the owner');
  assert.deepEqual(keys.filter(key => typeof key === 'string' && key.startsWith('record:')), [],
    'a validated active reception needs no full archived trial reads');
  h.evict(); h.evictIndex();
  const newOwner = h.object(cookie);
  const afterEviction = t.mock.method(newOwner, 'adminRecordListStates', newOwner.adminRecordListStates.bind(newOwner));
  assert.equal(await (await admin(h, '/admin')).text(), firstPage);
  assert.equal(afterEviction.mock.callCount(), 1, 'even after eviction, authoritative checks remain');
  await h.done();
});

test('#209 deletion: ordinary admin list reads hide a tombstoned trial and finish index cleanup after restart', async () => {
  const { h, cookie, first, second } = await deletionFixture(true);
  const receptionId = reception(h, cookie).receptionId;
  assert.equal((await setBatchRole(h, receptionId, 'ai', [first, second])).status, 200);
  const warm = await (await admin(h, '/admin?role=ai')).text();
  assert.ok(warm.includes(adminRecordPath(first)) && warm.includes(adminRecordPath(second)));
  const summary = await h.index.get(second);
  h.control.indexRemovalUnavailable = true;
  const attempt = await removeTrial(h, second).catch(() => null);
  assert.ok(!attempt || attempt.status >= 500);
  assert.ok(h.snapshot(cookie).tombstones.includes(second));

  async function checkList() {
    const response = await admin(h, '/admin?role=ai');
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(text.includes(adminRecordPath(first)));
    assert.ok(!text.includes(adminRecordPath(second)));
  }
  await checkList();
  assert.equal((await h.indexStorage.get(roleKey(second))).role, 'ai', 'index cleanup is still unavailable');
  assert.deepEqual(await h.index.audit(), []);

  h.control.indexRemovalUnavailable = false;
  h.evict();
  h.evictIndex();
  const history = await h.edge(req('/api/sessions', undefined, cookie));
  assert.equal(history.status, 200);
  assert.equal((await h.indexStorage.get(roleKey(second))).role, 'ai', 'participant reads leave index repair to admin');
  await checkList();
  assert.equal(await h.index.get(second), null);
  assert.equal(await h.indexStorage.get(roleKey(second)), undefined);
  assert.equal((await h.indexStorage.get(roleKey(first))).role, 'ai');
  assert.equal((await admin(h, adminRecordPath(second) + '.json')).status, 404);
  assert.equal(await h.index.upsert(summary), false);
  const audit = await h.index.audit();
  assert.deepEqual(audit.map((entry: any) => [entry.recordHash, entry.reason]), [[await recordHash(second), 'admin']]);
  await checkList();
  assert.deepEqual(await h.index.audit(), audit);
  await h.done();
});

test('#209 role integration: batch before deletion classifies both records and deletion removes just its target', async t => {
  const { h, cookie, first, second } = await deletionFixture(true);
  const id = reception(h, cookie).receptionId;
  const owner = h.object(cookie);
  assert.equal(typeof owner.adminSetReceptionParticipantRole, 'function', 'requires the WS1 implementation');
  const enteringIndex = defer(), releaseIndex = defer(), enteringDeletion = defer();
  h.control.beforeCall = async method => {
    if (method === 'setParticipantRole') { enteringIndex.resolve(); await releaseIndex.promise; }
  };
  const originalDelete = owner.adminDelete.bind(owner);
  t.mock.method(owner, 'adminDelete', (recordId: string) => {
    enteringDeletion.resolve();
    return originalDelete(recordId);
  });
  const batch = setBatchRole(h, id, 'ai', [first, second]);
  await enteringIndex.promise;
  const deletion = removeTrial(h, second);
  try {
    await enteringDeletion.promise;
    assert.ok(h.snapshot(cookie)['record:' + second], 'owner deletion waits for the in-flight batch');
  } finally { releaseIndex.resolve(); }
  assert.equal((await batch).status, 200);
  assert.equal((await deletion).status, 303);
  assert.equal((await h.indexStorage.get(roleKey(first))).role, 'ai');
  assert.equal(await h.indexStorage.get(roleKey(second)), undefined);
  assert.deepEqual(roleAudit(h).map((entry: any) => [entry.kind, entry.recordId, entry.from, entry.to]).sort(),
    [first, second].sort().map(recordId => ['participant_role_set', recordId, 'unclassified', 'ai']));
  assert.deepEqual((await h.index.audit()).map((entry: any) => [entry.recordHash, entry.reason]), [[await recordHash(second), 'admin']]);
  await h.done();
});

test('#209 role integration: deletion before batch refuses stale IDs even while index cleanup is down', async () => {
  const { h, cookie, first, second } = await deletionFixture(true);
  const id = reception(h, cookie).receptionId;
  assert.equal((await setBatchRole(h, id, 'human', [first, second])).status, 200);
  const before = h.indexStorage.snapshot();
  const enteringRemoval = defer(), releaseRemoval = defer();
  h.control.beforeCall = async method => {
    if (method === 'remove') { enteringRemoval.resolve(); await releaseRemoval.promise; }
  };
  h.control.indexRemovalUnavailable = true;
  const deletion = removeTrial(h, second).catch(() => null);
  async function expectStaleRejected() {
    const single = await setTrialRole(h, second, 'ai');
    assert.equal(single.status, 404);
    assert.deepEqual(await single.json(), { error: 'not_found' });
    const stale = await setBatchRole(h, id, 'ai', [first, second]);
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { error: 'conflict' });
    assert.deepEqual(h.indexStorage.snapshot(), before, 'stale requests leave both labels and the audits untouched');
  }
  try {
    await enteringRemoval.promise;
    assert.ok(h.snapshot(cookie).tombstones.includes(second));
    await expectStaleRejected();
  } finally { releaseRemoval.resolve(); }
  const outcome = await deletion;
  assert.ok(!outcome || outcome.status >= 500);
  h.evict();
  await expectStaleRejected();
  h.control.indexRemovalUnavailable = false;
  await h.object(cookie).alarm();
  assert.equal(await h.index.get(second), null);
  assert.equal(await h.indexStorage.get(roleKey(second)), undefined);
  assert.equal((await h.indexStorage.get(roleKey(first))).role, 'human');
  assert.equal(roleAudit(h).length, 2);
  assert.deepEqual((await h.index.audit()).map((entry: any) => [entry.recordHash, entry.reason]), [[await recordHash(second), 'admin']]);
  const survivor = await setBatchRole(h, id, 'ai', [first]);
  assert.equal(survivor.status, 200, 'the current batch contains only the surviving linked trial');
  assert.equal((await h.indexStorage.get(roleKey(first))).role, 'ai');
  assert.equal(await h.indexStorage.get(roleKey(second)), undefined);
  await h.done();
});

test('legacy v1 plans and their records restore as the old mechanism', async () => {
  const h = await configured(), cookie = await h.browser(); assert.equal((await receive(h, cookie)).status, 200);
  const store = h.stores.get(cookie.split('=')[1])!;
  const v1 = { schemaVersion: 'reception_protocol_v1', protocolId: '22222222-2222-4222-8222-222222222222', revision: 1, allowedOrders: [[RF]],
    seedPolicy: 'shared', referenceMemory: false, betweenTrials: 'none', receptionNumberFormat: 'daily_seq3' };
  store.set('reception:v1', await approveReception(reception(h, cookie), { expectedRevision: 0, order: 0, protocol: v1, approvedAt: '2026-10-28T00:00:00.000Z', randomSeed: () => 7 }));
  h.evict();
  const r = await start(h, cookie); assert.equal(r.status, 200);
  const id = (await r.json()).trial.sessionId, record = h.snapshot(cookie)['record:' + id];
  assert.equal(record.assignment.source.kind, 'reception_plan_v1'); assert.equal(h.inputs.at(-1).rotationMode, 'relative_pm90');
  h.evict(); assert.equal((await state(h, cookie)).trial.sessionId, id); await h.done();
});

test('participant state, errors and HTML never expose settings, mode, angles or plan values', async () => {
  const h = await configured({ betweenTrials: 'questionnaire_required' }), cookie = await h.browser(); await approve(h, cookie);
  const first = (await (await start(h, cookie)).json()).trial.sessionId; await h.tasks.get(first).complete();
  const leaks = /relative_|rotation|stimulus|angles|betweenTrials|questionnaire_required"|protocol|reception_plan|seed|strategy|repair-first|bypass-enabled/u;
  for (const r of [await h.edge(req('/api/state', undefined, cookie)), await start(h, cookie, { expectedRecordId: first }), await h.edge(req('/', undefined, cookie))]) {
    const text = await r.text(); assert.doesNotMatch(text.replace('"error":"questionnaire_required"', ''), leaks);
  }
  await h.done();
});

test('D2: a deployment without the AdminIndex binding never falls back to the legacy start or prepare-next', async () => {
  const h = harness(), cookie = await h.browser();
  const o = h.object(cookie); o.env = { ...o.env, ADMIN_INDEX: undefined };
  const s = await (await o.fetch(req('/api/state'))).json(); assert.equal(s.reception?.status, 'unavailable');
  const r = await o.fetch(req('/api/start', { version: 2 })); assert.equal(r.status, 409);
  assert.equal(h.inputs.length, 0); assert.equal(h.snapshot(cookie)['base:owner:v1'].activeKey, null);
  assert.equal((await o.fetch(new Request('https://i139.invalid/api/reception', { method: 'POST' }))).status, 409);
  assert.equal(Object.hasOwn(h.snapshot(cookie), 'reception:v1'), false);
  // A legacy owner with a completed predecessor: prepare-next is refused and nothing changes.
  await h.mode('off'); // a legacy owner exists only where the researcher turned reception off
  const legacy = await h.browser(), started = await h.edge(req('/api/start', { version: 2 }, legacy)); assert.equal(started.status, 200);
  const predecessor = (await started.json()).trial.sessionId; await h.tasks.get(predecessor).complete();
  const lo = h.object(legacy); lo.env = { ...lo.env, ADMIN_INDEX: undefined };
  const before = h.snapshot(legacy), count = h.inputs.filter(i => !i.restore).length;
  await assert.rejects(() => lo.adminPrepareNext(predecessor), (e: any) => e?.name === 'ReceptionError' && e.message === 'reception_unavailable');
  assert.deepEqual(h.snapshot(legacy), before); assert.equal(h.inputs.filter(i => !i.restore).length, count);
  await h.done();
});
