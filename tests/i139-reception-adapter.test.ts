import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

registerHooks({ resolve(s, c, next) {
  if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true };
  if (s.startsWith('.') && c.parentURL?.startsWith('file:')) {
    const u = new URL(s, c.parentURL);
    if (!existsSync(fileURLToPath(u)) && existsSync(fileURLToPath(u) + '.ts')) return next(u.href + '.ts', c);
  }
  return next(s, c);
} });
const { default: edge, TangramSession, AdminIndex }: any = await import(new URL('../workers/tangram-experiment/src/index.ts',import.meta.url).href);
// Match Cloudflare's Request stream-forwarding constructor in the real edge.
const NativeRequest = globalThis.Request;
globalThis.Request = class extends NativeRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) { super(input, init?.body ? { ...init, duplex:'half' } as RequestInit : init); }
};
const token = 'synthetic-adapter-admin-01234567890123456789';
const origin = 'https://i139-adapter.invalid';
// Saved through the researcher settings store; env values are no longer read.
const protocol = { allowedOrders:[['bypass-enabled','repair-first'],['repair-first']], seedPolicy:'shared', referenceMemory:true,
  betweenTrials:'none', receptionNumberFormat:'daily_seq3', rotationMode:'relative_pm90',
  figureSelection:{ mode:'custom', figureIds:['F1','F2','F3'] }, figureSetPolicy:'shared' };
// The protocol version displayed in the management list; approval forms echo it.
let shown: { protocolId: string; protocolRevision: string; protocolSha256: string } = { protocolId:'', protocolRevision:'', protocolSha256:'' };
const clone = <T>(value: T): T => structuredClone(value);
function memory() {
  let values = new Map<string, any>(), queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>) => { const r = queue.then(fn); queue = r.catch(() => {}); return r; };
  const view = (map: Map<string, any>) => ({
    async get(key: string) { return clone(map.get(key)); },
    async put(updates: Record<string, unknown>) { for (const [key, value] of Object.entries(updates)) map.set(key,clone(value)); },
    async delete(keys: string | string[]) { let n = 0; for (const key of Array.isArray(keys) ? keys : [keys]) n += Number(map.delete(key)); return n; },
    async list({ prefix }: { prefix:string }) { return new Map([...map].filter(([key]) => key.startsWith(prefix)).sort(([a],[b]) => a.localeCompare(b))); },
  });
  return { snapshot:() => clone(Object.fromEntries(values)), get:(key:string) => view(values).get(key),
    put:(updates:Record<string,unknown>) => enqueue(() => view(values).put(updates)),
    delete:(keys:string|string[]) => enqueue(() => view(values).delete(keys)), list:(options:{prefix:string}) => view(values).list(options),
    transaction(fn:(tx:any) => Promise<any>) { return enqueue(async () => { const staged = clone(values), result = await fn(view(staged)); values = staged; return result; }); },
    async deleteAlarm() {}, async setAlarm() {},
  };
}
// settings: 'on' saves a protocol and mode on; 'unset' saves only a protocol; 'none' saves nothing.
function harness(patch: Record<string, unknown> = {}, settings: 'on' | 'unset' | 'none' = 'on') {
  const stores = new Map<string, ReturnType<typeof memory>>(), objects = new Map<string, any>(), pending: Promise<unknown>[] = [];
  const indexStorage = memory(), index = new AdminIndex({ storage:indexStorage },{}); let modelCalls = 0, receptionReads = 0;
  const configured = settings === 'none' ? Promise.resolve() : (async () => {
    assert.equal((await index.saveReceptionProtocol({ expectedRevision:0, fields:protocol })).ok,true);
    if (settings === 'on') assert.equal((await index.saveReceptionMode({ expectedRevision:0, value:'on' })).ok,true);
    const p = (await index.readReceptionSettings()).protocol;
    shown = { protocolId:p.protocol.protocolId, protocolRevision:String(p.revision), protocolSha256:p.sha256 };
  })();
  const rejectModel = async () => { modelCalls++; throw Error('unexpected model request'); };
  const env: any = { ADMIN_TOKEN:token,
    PARTICIPANT_DIALOGUE_PROFILE:'participant_dialogue_v36_jev_strategy',
    PARTICIPANT_TERRA_PROFILE:'participant_production_usage_v1', PARTICIPANT_TERRA_ENABLED:'on', PARTICIPANT_TERRA_ALL_ROLES_ENABLED:'on',
    PARTICIPANT_AI_PROXY:{
      participantUsagePolicyV3: async () => ({ schemaVersion:'participant_model_pin_v3',
        terraModelId:'gpt-6.1-terra', jevModelId:'typesafe/jev-1.14-20261014' }),
      participantInitialObservationPolicy: async () => 'structured_outputs_v2',
      participantPolicy:rejectModel, participantUsagePolicy:rejectModel, participantChat:rejectModel,
      participantChoices:rejectModel, participantUsageChat:rejectModel, participantUsageGeneration:rejectModel, participantUsageChoices:rejectModel,
    },
    ADMIN_INDEX:{ idFromName:(id:string) => id, get:() => index },
    ADMIN_RATE_LIMIT:{ async limit() { return { success:true }; } }, START_RATE_LIMIT:{ async limit() { return { success:true }; } },
    AI_PROXY:{ async chat() { modelCalls++; throw Error('synthetic test must not call a model'); } },
    ASSETS:{ async fetch() { return new Response('<html></html>'); } }, ...patch };
  const get = (id: string) => {
    if (!stores.has(id)) stores.set(id,memory());
    if (!objects.has(id)) {
      const o = new TangramSession({ storage:stores.get(id), id:{ toString:() => id }, waitUntil(p:Promise<unknown>) { pending.push(p); } },env);
      const read = o.adminReception.bind(o);
      o.adminReception = async () => { receptionReads++; return read(); };
      objects.set(id,o);
    }
    return objects.get(id);
  };
  env.NAMING_SESSIONS = { idFromName:(id:string) => id, idFromString:(id:string) => id, get };
  const fetch = (request: Request) => edge.fetch(request,env) as Promise<Response>;
  return { env,index,indexStorage,fetch, get receptionReads() { return receptionReads; },
    object:(cookie:string) => get(cookie.split('=')[1]), snapshot:(cookie:string) => stores.get(cookie.split('=')[1])!.snapshot(),
    async browser() {
      await configured;
      const page = await fetch(new Request(origin+'/')); assert.equal(page.status,200);
      const cookie = page.headers.get('set-cookie')!.split(';')[0];
      const r = await fetch(new Request(origin+'/api/reception',{ method:'POST',headers:{Cookie:cookie} })); assert.equal(r.status,200);
      return cookie;
    },
    async done() { await Promise.all(pending); assert.equal(modelCalls,0); },
  };
}
const adminGet = (path = '/admin/receptions') => new Request(origin+path,{ headers:{Authorization:'Bearer '+token} });
function adminPost(id: string, action: 'approve'|'cancel', revision: number, confirm: string, order = 0) {
  return new Request(`${origin}/admin/reception/${id}/${action}`,{ method:'POST',headers:{ Authorization:'Bearer '+token,
    Origin:origin, 'Sec-Fetch-Site':'same-origin', 'Content-Type':'application/x-www-form-urlencoded', Accept:'application/json' },
    body:new URLSearchParams({ expectedRevision:String(revision),confirm,...(action === 'approve' ? {order:String(order),...shown} : {}) }) });
}
const rec = (h: ReturnType<typeof harness>, cookie: string) => h.snapshot(cookie)['reception:v1'];
const confirm = (r:any) => r.number ?? r.receptionId.slice(0,8);
async function expectError(r:Response,status:number,error:string) { assert.equal(r.status,status); assert.deepEqual(await r.json(),{error}); }

test('edge adapter lists real pending revision zero and approves it through authenticated management into a plan-driven participant start', async () => {
  const h = harness(), cookie = await h.browser(), r = rec(h,cookie);
  assert.equal(r.revision,0);
  const list = await h.fetch(adminGet()); assert.equal(list.status,200); const html = await list.text();
  assert.ok(html.includes(r.number)); assert.ok(html.includes(`/admin/reception/${r.receptionId}/approve`));
  assert.ok(html.includes('value="0"')); assert.ok(html.includes(shown.protocolId));
  const approved = await h.fetch(adminPost(r.receptionId,'approve',0,confirm(r)));
  assert.equal(approved.status,200); assert.deepEqual(await approved.json(),{ok:true});
  const saved = rec(h,cookie); assert.equal(saved.status,'approved'); assert.deepEqual(saved.plan.order,protocol.allowedOrders[0]);
  assert.equal(saved.plan.participantDialogueProfile, 'participant_dialogue_v36_jev_strategy');
  const approvedPage = await (await h.fetch(adminGet())).text();
  assert.ok(approvedPage.includes('bypass-enabled → repair-first<br>v36_jev_strategy'));
  assert.equal(h.snapshot(cookie)['base:owner:v1'].activeKey,null,'approval never starts a trial');
  const state = await (await h.fetch(new Request(origin+'/api/state',{headers:{Cookie:cookie}}))).json();
  assert.equal(state.reception.status,'ready');
  const start = await h.fetch(new Request(origin+'/api/start',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},
    body:JSON.stringify({version:2,expectedReceptionRevision:state.reception.revision})}));
  assert.equal(start.status,200); const id = (await start.json()).trial.sessionId;
  const record = h.snapshot(cookie)['record:'+id]; assert.equal(record.strategy,'bypass-enabled'); assert.equal(record.seed,saved.plan.trials[0].seed);
  assert.equal(record.assignment.source.protocolId,shown.protocolId); await h.done();
});

// workerd attaches a non-enumerable, function-valued Symbol.dispose to every object returned over DO RPC.
function rpcValue<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) rpcValue(item);
    Object.defineProperty(value,Symbol.dispose,{ value() {}, enumerable:false, configurable:true });
  }
  return value;
}
function workerdRpc(h: ReturnType<typeof harness>, cookie: string, extra: Record<string, unknown> = {}) {
  const o = h.object(cookie), read = o.adminReception;
  o.adminReception = async () => { const v = await read(); return v === null ? v : rpcValue({ ...clone(v), ...extra }); };
  for (const name of ['getReception','listReceptions'] as const) {
    const original = h.index[name].bind(h.index);
    h.index[name] = async (...args: unknown[]) => rpcValue(clone(await original(...args)));
  }
}

test('management list and approval accept workerd RPC values carrying Symbol.dispose', async () => {
  const h = harness(), cookie = await h.browser(), r = rec(h,cookie);
  workerdRpc(h,cookie);
  const list = await h.fetch(adminGet()); assert.equal(list.status,200); const html = await list.text();
  assert.ok(html.includes(r.number)); assert.ok(html.includes(`/admin/reception/${r.receptionId}/approve`));
  const approved = await h.fetch(adminPost(r.receptionId,'approve',0,confirm(r)));
  assert.equal(approved.status,200); assert.deepEqual(await approved.json(),{ok:true});
  const saved = rec(h,cookie); assert.equal(saved.status,'approved'); assert.deepEqual(saved.plan.order,protocol.allowedOrders[0]);
  assert.equal(h.snapshot(cookie)['base:owner:v1'].activeKey,null,'approval never starts a trial');
  // The approved reception now has a nested plan, which also carries the symbol.
  const after = await h.fetch(adminGet()); assert.equal(after.status,200);
  assert.ok((await after.text()).includes(`/admin/reception/${r.receptionId}/cancel`)); await h.done();
});

test('management list reads multiple independent reception owners concurrently, within the connection budget', async () => {
  const h = harness();
  const cookies = [];
  for (let i = 0; i < 9; i++) cookies.push(await h.browser());
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered = 0, active = 0, peak = 0;
  let ready!: () => void;
  const firstBatch = new Promise<void>(resolve => { ready = resolve; });
  for (const cookie of cookies) {
    const owner = h.object(cookie), read = owner.adminReceptionListState.bind(owner);
    owner.adminReceptionListState = async () => {
      entered++; active++; peak = Math.max(peak, active);
      if (entered === 4) ready();
      try { await gate; return await read(); } finally { active--; }
    };
  }
  const page = h.fetch(adminGet());
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([firstBatch, new Promise<void>((_, reject) => {
      timer = setTimeout(() => reject(new Error('four owner requests did not start')), 10000);
    })]);
    assert.equal(entered, 4, 'four owner requests start before any response');
  } finally { clearTimeout(timer); release(); }
  const response = await page;
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.equal(entered, 9);
  assert.equal(peak, 4);
  for (const cookie of cookies) assert.ok(html.includes(rec(h, cookie).receptionId));
  assert.match(response.headers.get('Server-Timing') ?? '', /version;dur=[\d.]+, reception-list;dur=[\d.]+/u);
  await h.done();
});

test('a failed combined RPC retries the old read path without losing valid receptions', async () => {
  const h = harness(), first = await h.browser(), second = await h.browser();
  const owner = h.object(first);
  let fastReads = 0;
  owner.adminReceptionListState = async () => { fastReads++; throw Error('synthetic combined RPC failure'); };
  const response = await h.fetch(adminGet());
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes(rec(h,first).receptionId) && html.includes(rec(h,second).receptionId));
  assert.equal(fastReads, 1);
  assert.doesNotMatch(html,/data-incomplete/);
  await h.done();
});

test('one persistently unreadable reception cannot hide the other verified rows in the browser', async () => {
  const h = harness(), first = await h.browser(), second = await h.browser();
  const owner = h.object(first);
  owner.adminReceptionListState = async () => { throw Error('private failure'); };
  owner.adminReception = async () => { throw Error('private failure'); };
  const request = adminGet(); request.headers.set('Accept','text/html');
  const response = await h.fetch(request); assert.equal(response.status,200);
  const html = await response.text();
  assert.ok(html.includes(rec(h,second).receptionId));
  assert.ok(!html.includes(rec(h,first).receptionId));
  assert.match(html,/data-incomplete="true"/);
  assert.match(html,/受付 1 件の情報を取得できませんでした/);
  assert.doesNotMatch(html,/private failure/);
  await expectError(await h.fetch(adminGet()),503,'reception_unavailable');
  await h.done();
});

test('normalizing RPC values never admits an unknown enumerable field from the owner', async () => {
  const h = harness(), cookie = await h.browser(), r = rec(h,cookie), before = h.snapshot(cookie);
  workerdRpc(h,cookie,{ unexpected:true });
  await expectError(await h.fetch(adminGet()),503,'reception_unavailable');
  await expectError(await h.fetch(adminPost(r.receptionId,'approve',0,confirm(r))),503,'reception_unavailable');
  assert.deepEqual(h.snapshot(cookie),before); await h.done();
});

test('management list resolves authoritative status, revision and order rather than trusting stale index extras', async () => {
  const h = harness(), cookie = await h.browser(), r = rec(h,cookie);
  await h.object(cookie).adminApproveReception({expectedRevision:0,order:0,protocol:{ protocolId:shown.protocolId, revision:Number(shown.protocolRevision), sha256:shown.protocolSha256 }});
  const authoritative = rec(h,cookie);
  const key = 'reception:'+r.receptionId, row = await h.indexStorage.get(key);
  await h.indexStorage.put({[key]:{...row,status:'pending',revision:0,plan:{order:['repair-first']}}});
  const response = await h.fetch(adminGet()); assert.equal(response.status,200); const html = await response.text();
  const targetRow = html.match(new RegExp('<tr[^>]*>(?:(?!</tr>)[\\s\\S])*'+r.receptionId+'(?:(?!</tr>)[\\s\\S])*</tr>'))?.[0];
  assert.ok(targetRow,'the actual reception is rendered');
  assert.doesNotMatch(targetRow,/\/approve"/);
  assert.ok(targetRow.indexOf('bypass-enabled') >= 0); assert.ok(targetRow.indexOf('repair-first') > targetRow.indexOf('bypass-enabled'));
  const cancelForms = [...targetRow.matchAll(/<form\b[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/gu)]
    .filter(([,action]) => action === `/admin/reception/${r.receptionId}/cancel`);
  assert.equal(cancelForms.length,1,'the target row has exactly its own cancellation form');
  const revisionInput = cancelForms[0][2].match(/<input\b[^>]*name="expectedRevision"[^>]*value="([^"]*)"[^>]*>/u);
  assert.ok(revisionInput,'the target cancellation form includes the expected revision');
  assert.notEqual(authoritative.revision,0,'fixture really distinguishes stored and stale index revisions');
  assert.equal(revisionInput[1],String(authoritative.revision));
  assert.ok(h.receptionReads > 0,'the management port actually reads the owning DO'); await h.done();
});

for (const bad of ['index unavailable','current removed','content damaged']) test('adapter never substitutes defaults for unreadable settings and rejects approval: '+bad, async () => {
  const h = harness(), cookie = await h.browser(), r = rec(h,cookie), before = h.snapshot(cookie);
  if (bad === 'index unavailable') h.index.readReceptionSettings = async () => { throw Error('synthetic index outage'); };
  else if (bad === 'current removed') await h.indexStorage.delete('reception-protocol:current');
  else { const snap = h.indexStorage.snapshot(), key = Object.keys(snap).find(k => k.startsWith('reception-protocol:rev:'))!;
    await h.indexStorage.put({ [key]:{ ...snap[key], protocol:{ ...snap[key].protocol, rotationMode:'x' } } }); }
  await expectError(await h.fetch(adminGet()),503,'reception_unavailable');
  await expectError(await h.fetch(adminPost(r.receptionId,'approve',0,confirm(r))),503,'reception_unavailable');
  assert.deepEqual(h.snapshot(cookie),before); await h.done();
});

test('adapter cancellation persists without trial creation; unknown and misdirected index identities remain not_found', async () => {
  const h = harness(), cookie = await h.browser(), r = rec(h,cookie);
  const response = await h.fetch(adminPost(r.receptionId,'cancel',0,confirm(r))); assert.equal(response.status,200);
  assert.equal(rec(h,cookie).status,'cancelled'); assert.equal(h.snapshot(cookie)['base:owner:v1'].activeKey,null);
  const unknown = '99999999-9999-4999-8999-999999999999';
  await expectError(await h.fetch(adminPost(unknown,'cancel',0,unknown.slice(0,8))),404,'not_found');
  // Corrupt index points to a real DO belonging to another reception. Never
  // project or mutate that other reception under the requested UUID.
  const other = await h.browser(), otherRow = rec(h,other), before = h.snapshot(other);
  await h.indexStorage.put({['reception:'+unknown]:{...otherRow,receptionId:unknown}});
  await expectError(await h.fetch(adminPost(unknown,'cancel',0,confirm(otherRow))),404,'not_found');
  const listing = await h.fetch(adminGet()); assert.equal(listing.status,200); const html = await listing.text();
  assert.ok(!html.includes(unknown),'a misdirected index UUID is absent from both rows and operation targets');
  assert.equal(html.split(`/admin/reception/${otherRow.receptionId}/approve`).length-1,1,'the legitimate other reception appears once, without an alias row');
  assert.deepEqual(h.snapshot(other),before); await h.done();
});

test('cancelled receptions disappear, including old cancellations and failed index updates, without deleting saved state', async () => {
  const h = harness(), cancelled = await h.browser(), stale = await h.browser(), pending = await h.browser();
  const a = rec(h,cancelled), b = rec(h,stale), c = rec(h,pending);
  for (const r of [a,b]) {
    const result = await h.fetch(adminPost(r.receptionId,'cancel',0,confirm(r)));
    assert.equal(result.status,200);
  }
  const key = 'reception:' + b.receptionId;
  await h.indexStorage.put({[key]:{...await h.indexStorage.get(key),status:'pending',revision:0}});
  const savedA = h.snapshot(cancelled), savedB = h.snapshot(stale);
  const before = h.receptionReads;
  const response = await h.fetch(adminGet());
  assert.equal(response.status,200);
  const html = await response.text();
  assert.ok(html.includes(c.receptionId));
  assert.ok(!html.includes(a.receptionId) && !html.includes(b.receptionId));
  assert.doesNotMatch(html,/取消済み/);
  assert.equal(h.receptionReads-before,2,'indexed cancellation needs no owner RPC');
  assert.deepEqual(h.snapshot(cancelled),savedA);
  assert.deepEqual(h.snapshot(stale),savedB);
  assert.equal((await h.index.getReception(a.receptionId)).status,'cancelled');
  // Old cancelled cursors remain usable; hidden rows never occupy a visible page slot.
  const past = await h.fetch(adminGet('/admin/receptions?after='+a.receptionId));
  assert.equal(past.status,200);
  assert.ok(!(await past.text()).includes(a.receptionId));
  await h.done();
});

test('adapter remains behind admin authentication, CSRF, configured token and limiter', async () => {
  const h = harness(), cookie = await h.browser(), r = rec(h,cookie), before = h.snapshot(cookie);
  const unauth = adminGet(); unauth.headers.delete('Authorization'); unauth.headers.set('Cookie',cookie);
  assert.equal((await h.fetch(unauth)).status,401); assert.equal(h.receptionReads,0);
  const forbidden = adminPost(r.receptionId,'approve',0,confirm(r)); forbidden.headers.set('Origin','https://other.invalid');
  assert.equal((await h.fetch(forbidden)).status,403); assert.equal(h.receptionReads,0);
  for (const key of ['ADMIN_TOKEN','ADMIN_RATE_LIMIT']) {
    const saved = h.env[key]; h.env[key] = undefined; assert.equal((await h.fetch(adminGet())).status,404); h.env[key] = saved;
  }
  assert.deepEqual(h.snapshot(cookie),before); await h.done();
});

for (const [code,status,error] of [
  ['reception_conflict',409,'conflict'],['invalid_order',400,'invalid_order'],['protocol_unconfigured',409,'protocol_unconfigured'],
  ['protocol_changed',409,'protocol_changed'],['reception_closed',409,'reception_closed'],
  ['reception_unavailable',503,'reception_unavailable'],['PRIVATE prompt/token',503,'reception_unavailable'],
] as const) test('adapter normalizes RPC errors to closed management result: '+error+'/'+code, async () => {
  const h = harness(), cookie = await h.browser(), r = rec(h,cookie), before = h.snapshot(cookie);
  // Errors crossing the RPC boundary may retain only name/message, not .code.
  h.object(cookie).adminApproveReception = async () => { throw new Error(code); };
  await expectError(await h.fetch(adminPost(r.receptionId,'approve',0,confirm(r))),status,error);
  assert.deepEqual(h.snapshot(cookie),before); await h.done();
});

test('N5 default on through edge → adapter → render: no protocol lists the reception without an approval form; a saved protocol (mode never saved) allows approval', async () => {
  const none = harness({}, 'none'), c = await none.browser(), r = rec(none,c);
  assert.ok(r.number, 'the waiting reception has a number before any protocol');
  const html = await (await none.fetch(adminGet())).text();
  assert.ok(html.includes(r.number)); assert.ok(!html.includes(`/admin/reception/${r.receptionId}/approve`));
  assert.match(html,/プロトコルが未設定のため、許可できません/u); assert.doesNotMatch(html,/受付を使わない設定です/u);
  const before = none.snapshot(c);
  const refused = await none.fetch(new Request(`${origin}/admin/reception/${r.receptionId}/approve`,{ method:'POST',headers:{ Authorization:'Bearer '+token,
    Origin:origin, 'Sec-Fetch-Site':'same-origin', 'Content-Type':'application/x-www-form-urlencoded', Accept:'application/json' },
    body:new URLSearchParams({ expectedRevision:'0', confirm:confirm(r), order:'0', protocolId:'55555555-5555-4555-8555-555555555555', protocolRevision:'1', protocolSha256:'0'.repeat(64) }) }));
  assert.equal(refused.status,409); assert.deepEqual(none.snapshot(c),before); await none.done();
  const unset = harness({}, 'unset'), cookie = await unset.browser(), row = rec(unset,cookie);
  assert.deepEqual((await unset.index.readReceptionSettings()).mode,{ value:'unset', revision:0 });
  const list = await (await unset.fetch(adminGet())).text(); assert.ok(list.includes(`/admin/reception/${row.receptionId}/approve`));
  const approved = await unset.fetch(adminPost(row.receptionId,'approve',0,confirm(row)));
  assert.equal(approved.status,200); assert.deepEqual(await approved.json(),{ok:true}); assert.equal(rec(unset,cookie).status,'approved');
  assert.equal(unset.snapshot(cookie)['base:owner:v1'].activeKey,null,'approval never starts a trial'); await unset.done();
});
