// Bulk approval and bulk force-end on the admin reception list. Synthetic receptions only: the scripts run in node:vm
// against the real admin routes, so every request goes through the same authentication, origin check, rate limit,
// revision and protocol checks as the single-row forms. No real participant or research condition is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { handleAdmin, ADMIN_HEADERS } from '../workers/tangram-experiment/src/admin/routes.ts';
import type { AdminDeps } from '../workers/tangram-experiment/src/admin/routes.ts';
import { RECEPTIONS_LIVE_JS, REQUEST_TIMEOUT_MS } from '../workers/tangram-experiment/src/admin/receptions-live.ts';
import { RECEPTIONS_BULK_JS, BULK_REQUEST_TIMEOUT_MS } from '../workers/tangram-experiment/src/admin/receptions-bulk.ts';
import { ADMIN_CSS, renderReceptions } from '../workers/tangram-experiment/src/admin/render.ts';
import { summarizeLatency } from '../workers/tangram-experiment/src/admin/latency.ts';
import type { ReceptionAdminRow, ReceptionProtocolStatus } from '../workers/tangram-experiment/src/admin/reception-port.ts';
import { FakeDocument, FakeElement, parse } from './support/i159-fake-dom.ts';

const TOKEN = 'synthetic-admin-token-01234567890123456789';
const ORIGIN = 'https://example.test';
const PROTOCOL = '44444444-4444-4444-8444-444444444444';
const SHA = 'c'.repeat(64);
const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const old = '2026-10-27T00:00:00.000Z';
const ORDERS: ReceptionProtocolStatus = { configured: true, mode: 'on', protocolId: PROTOCOL, revision: 7, sha256: SHA,
  allowedOrders: [['repair-first', 'bypass-enabled'], ['bypass-enabled', 'repair-first']], rotationMode: 'relative_pm90', betweenTrials: 'none' };
const started = (n: number) => [{ index: 0, recordId: id(n), }];

function fixture() {
  const rows: ReceptionAdminRow[] = [
    { receptionId: id(1), number: 'synthetic-001', createdAt: old, status: 'pending', revision: 1, plan: null, trials: [] },
    { receptionId: id(2), number: 'synthetic-002', createdAt: old, status: 'pending', revision: 3, plan: null, trials: [] },
    { receptionId: id(3), number: null, createdAt: old, status: 'pending', revision: 1, plan: null, trials: [] },
    { receptionId: id(4), number: 'synthetic-004', createdAt: old, status: 'in_progress', revision: 5,
      plan: { order: ['repair-first', 'bypass-enabled'], rotationMode: 'relative_pm90', betweenTrials: 'none' }, trials: started(4) },
    { receptionId: id(5), number: 'synthetic-005', createdAt: old, status: 'in_progress', revision: 2,
      plan: { order: ['bypass-enabled', 'repair-first'], rotationMode: 'relative_pm90', betweenTrials: 'none' }, trials: started(5) },
    { receptionId: id(6), number: 'synthetic-006', createdAt: old, status: 'finished', revision: 9,
      plan: { order: ['repair-first', 'bypass-enabled'], rotationMode: 'relative_pm90', betweenTrials: 'none' }, trials: started(6) },
    { receptionId: id(7), number: 'synthetic-007', createdAt: old, status: 'approved', revision: 2,
      plan: { order: ['repair-first', 'bypass-enabled'], rotationMode: 'relative_pm90', betweenTrials: 'none' }, trials: [] },
  ];
  let protocol: ReceptionProtocolStatus = structuredClone(ORDERS);
  let counter = 1, allowed = true, lostReply = false;
  const writes: { op: string; id: string; input: unknown }[] = [];
  const find = (receptionId: string) => rows.find(row => row.receptionId === receptionId);
  const receptions: NonNullable<AdminDeps['receptions']> = {
    async protocol() { return structuredClone(protocol); },
    async listPage() { return { items: structuredClone(rows), next: null }; },
    async get(receptionId) { const row = find(receptionId); return row ? structuredClone(row) : null; },
    async approve(receptionId, input) {
      writes.push({ op: 'approve', id: receptionId, input });
      const row = find(receptionId)!;
      row.status = 'approved'; row.revision++; counter++;
      row.plan = { order: [...ORDERS.configured ? ORDERS.allowedOrders[input.order] : []], rotationMode: 'relative_pm90', betweenTrials: 'none' };
      // A write whose reply is lost: the route answers 503 although the reception changed.
      if (lostReply) throw new Error('PRIVATE lost reply');
      return { ok: true };
    },
    async cancel() { throw new Error('no cancel in bulk'); },
    async forceEnd(receptionId, input) {
      writes.push({ op: 'force-end', id: receptionId, input });
      const row = find(receptionId)!; row.status = 'finished'; row.revision++; counter++;
      return { ok: true };
    },
    async version() { return { version: counter.toString(16).padStart(64, '0'), newPending: null }; },
  };
  const deps: AdminDeps = { token: TOKEN, participantDialogueProfile: 'participant_dialogue_v36_jev_strategy', limiter: { async limit() { return { success: allowed }; } },
    async listPage() { return { items: [], next: null }; }, async getSummary() { return null; }, async getRecord() { return null; },
    async deleteRecord() {}, async audit() { return []; }, summarizeLatency, receptions };
  return { deps, rows, writes, find, change() { counter++; }, setProtocol(next: ReceptionProtocolStatus) { protocol = next; counter++; },
    limit(on: boolean) { allowed = !on; }, loseReplies() { lostReply = true; } };
}
const get = (path: string) => new Request(ORIGIN + path, { headers: { Authorization: 'Bearer ' + TOKEN } });

type Timer = { fn: () => void; ms: number };
type Init = { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal };
async function client(f: ReturnType<typeof fixture>) {
  const document = new FakeDocument(await (await handleAdmin(get('/admin/receptions'), f.deps)).text());
  const polls: Timer[] = [], writeTimers: Timer[] = [], requests: { url: string; init: Init }[] = [];
  const windowListeners = new Map<string, ((event: unknown) => void)[]>();
  // Browser-supplied request headers; a test can change them to show the server's own refusals.
  const browser: Record<string, string> = { Authorization: 'Bearer ' + TOKEN, Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' };
  let reply: (url: string, init: Init) => Response | Promise<Response> | null = () => null;
  const context = vm.createContext({
    document, navigator: { onLine: true }, location: { pathname: '/admin/receptions', search: '' },
    window: { addEventListener: (type: string, fn: (event: unknown) => void) => windowListeners.set(type, [...(windowListeners.get(type) ?? []), fn]) },
    setTimeout: (fn: () => void, ms: number) => {
      const t = { fn, ms };
      if (ms === BULK_REQUEST_TIMEOUT_MS) writeTimers.push(t); else if (ms !== REQUEST_TIMEOUT_MS) polls.push(t);
      return t;
    },
    clearTimeout: (t: Timer) => { for (const list of [polls, writeTimers]) { const i = list.indexOf(t); if (i >= 0) list.splice(i, 1); } },
    fetch: async (url: string, init: Init = {}) => {
      requests.push({ url, init });
      const override = reply(url, init);
      if (override) return override;
      return handleAdmin(new Request(ORIGIN + url, { method: init.method ?? 'GET', headers: { ...browser, ...init.headers }, body: init.body }), f.deps);
    },
    DOMParser: class { parseFromString(html: string) { const root = parse(html, new FakeDocument('')); return { getElementById: (x: string) => root.getElementById(x) }; } },
    Event: class { type: string; constructor(type: string) { this.type = type; } },
    URLSearchParams, AbortController, Set, Map, Date, Math, Number, Boolean, Error, Array, Promise, JSON, String,
  });
  vm.runInContext(RECEPTIONS_LIVE_JS, context);
  vm.runInContext(RECEPTIONS_BULK_JS, context);
  const settle = async (done: () => boolean) => { for (let i = 0; i < 2000 && !done(); i++) await new Promise(r => setTimeout(r, 1)); assert.ok(done(), 'settled'); };
  const panel = document.getElementById('reception-bulk')!;
  const one = (selector: string) => panel.querySelector(selector) as FakeElement;
  const fire = (el: FakeElement, type: string) => el.dispatchEvent({ type, preventDefault() {} });
  const c = {
    document, panel, requests, polls, writeTimers, windowListeners, browser, settle,
    reply(fn: typeof reply) { reply = fn; },
    row: (n: number) => document.root.querySelector(`tr[data-id="${id(n)}"]`) as FakeElement | null,
    box: (n: number) => c.row(n)?.querySelector('label[data-pick]')?.querySelector('input') as FakeElement | null,
    stage: () => panel.getAttribute('data-stage'),
    text: (name: string) => one(`[data-text="${name}"]`).textContent,
    click(selector: string) { const el = one(selector); assert.ok(el && !el.disabled && !el.hidden && !el.closest('[hidden]'), selector + ' is usable'); fire(el, 'click'); },
    usable: (selector: string) => { const el = one(selector); return !el.disabled && !el.closest('[hidden]'); },
    pick(n: number, on = true) { const box = c.box(n)!; box.checked = on; fire(box, 'change'); },
    items: () => panel.querySelectorAll('li').map(li => li.textContent),
    selects: () => one('[data-part="items"]').querySelectorAll('select'),
    choose(select: FakeElement, value: string) { select.value = value; fire(select, 'change'); },
    type(value: string) { const input = one('[data-field="typed"]'); input.value = value; fire(input, 'input'); },
    posts: () => requests.filter(r => r.init.method === 'POST'),
    /** One live poll cycle: the version check and, when needed, the page. */
    async tick() { const t = polls.shift(); assert.ok(t, 'a poll is scheduled'); t.fn(); await settle(() => polls.length > 0); },
    async run() { c.click('[data-do="run"]'); await settle(() => c.stage() === 'done'); },
  };
  return c;
}
const form = (body: string | undefined) => Object.fromEntries(new URLSearchParams(body ?? ''));

test('the live list offers a selection box only where the row form offers the action; individual forms stay', async () => {
  const f = fixture();
  const html = await (await handleAdmin(get('/admin/receptions'), f.deps)).text();
  const document = new FakeDocument(html);
  const picks = (action: string) => document.root.querySelectorAll(`label[data-pick="${action}"]`)
    .map(label => [label.closest('tr[data-id]')!.getAttribute('data-id'), label.querySelector('input')!.getAttribute('data-confirm')]);
  assert.deepEqual(picks('approve'), [[id(1), 'synthetic-001'], [id(2), 'synthetic-002'], [id(3), id(3).slice(0, 8)]]);
  assert.deepEqual(picks('force-end'), [[id(4), 'synthetic-004'], [id(5), 'synthetic-005']]);
  for (const n of [1, 2, 3]) {
    const row = document.root.querySelector(`tr[data-id="${id(n)}"]`)!;
    assert.ok(row.querySelector('form[action$="/approve"]')?.querySelector('input[name="confirm"]'), 'the single approval form remains');
  }
  for (const n of [4, 5]) assert.ok(document.root.querySelector(`tr[data-id="${id(n)}"]`)!.querySelector('form[action$="/force-end"]'));
  assert.match(html, /<section id="reception-bulk"[^>]*hidden>/u);
  assert.deepEqual(html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g), ['<script src="/admin/receptions.js" defer></script>', '<script src="/admin/receptions-bulk.js" defer></script>']);
  assert.doesNotMatch(html, /\son\w+=/i);
  // The row cell styles its labels as grids, so the hidden rule for the boxes must be more specific than `.ops label`.
  assert.match(ADMIN_CSS, /#reception-list \.pick\{display:none\}/u);
  // Without the live list there is no script, so neither the panel nor the boxes are rendered.
  const plain = renderReceptions(structuredClone(f.rows), null, ORDERS, null, true, 0, f.deps.participantDialogueProfile);
  assert.doesNotMatch(plain, /reception-bulk|data-pick/u);
});

test('the bulk script is served only after authentication, with the admin headers, and only with receptions', async () => {
  const f = fixture();
  assert.equal((await handleAdmin(new Request(ORIGIN + '/admin/receptions-bulk.js'), f.deps)).status, 401);
  const response = await handleAdmin(get('/admin/receptions-bulk.js'), f.deps);
  assert.equal(response.status, 200); assert.equal(response.headers.get('Content-Type'), 'text/javascript; charset=utf-8');
  for (const [name, value] of Object.entries(ADMIN_HEADERS)) assert.equal(response.headers.get(name), value, name);
  assert.equal(await response.text(), RECEPTIONS_BULK_JS);
  assert.doesNotMatch(RECEPTIONS_BULK_JS, /localStorage|sessionStorage|indexedDB|document\.cookie|innerHTML|insertAdjacentHTML|eval\(|new Function|https?:\/\//);
  const { receptions: _, ...none } = f.deps;
  assert.equal((await handleAdmin(get('/admin/receptions-bulk.js'), none)).status, 404);
});

test('bulk approval: explicit orders (shared and per reception), displayed revisions and protocol, only the selected rows', async () => {
  const f = fixture(); const c = await client(f);
  assert.equal(c.stage(), 'idle'); assert.equal(c.panel.hidden, false);
  c.click('[data-start="approve"]');
  assert.equal(c.text('count'), '3件中 0件を選択'); assert.equal(c.usable('[data-do="review"]'), false);
  c.click('[data-do="all"]'); assert.equal(c.text('count'), '3件中 3件を選択');
  c.click('[data-do="none"]'); assert.equal(c.text('count'), '3件中 0件を選択');
  c.pick(1); c.pick(3); assert.equal(c.text('count'), '3件中 2件を選択');
  assert.ok(c.row(1)!.classList.contains('picked'));
  c.click('[data-do="review"]');
  assert.equal(c.stage(), 'review');
  assert.equal(c.text('lead'), '次の2件を、プロトコル revision 7、v36_jev_strategy（revision 0）で許可します。');
  assert.deepEqual(c.items(), ['synthetic-001選んでくださいrepair-first → bypass-enabledbypass-enabled → repair-first',
    id(3).slice(0, 8) + '選んでくださいrepair-first → bypass-enabledbypass-enabled → repair-first']);
  // No implicit order: nothing is chosen until the researcher chooses.
  assert.equal(c.usable('[data-do="run"]'), false); assert.equal(c.text('hint'), '条件順序が未選択：2件');
  const shared = c.panel.querySelector('[data-field="shared"]') as FakeElement;
  c.choose(shared, '1');
  assert.deepEqual(c.selects().map(s => s.value), ['1', '1']); assert.equal(c.usable('[data-do="run"]'), true);
  c.choose(c.selects()[1], '0');
  assert.equal(shared.value, '', 'the shared choice is cleared once the orders differ');
  assert.equal(c.panel.querySelector('[data-do="run"]')!.textContent, '2件を許可する');
  await c.run();
  assert.deepEqual(c.posts().map(r => r.url), [`/admin/reception/${id(1)}/approve`, `/admin/reception/${id(3)}/approve`]);
  for (const post of c.posts()) {
    assert.equal(post.init.headers!.Accept, 'application/json');
    assert.equal(post.init.headers!['Content-Type'], 'application/x-www-form-urlencoded');
  }
  assert.deepEqual(form(c.posts()[0].init.body), { expectedRevision: '1', protocolId: PROTOCOL, protocolRevision: '7', protocolSha256: SHA, dialogueProfileRevision: '0', order: '1', confirm: 'synthetic-001' });
  assert.deepEqual(form(c.posts()[1].init.body), { expectedRevision: '1', protocolId: PROTOCOL, protocolRevision: '7', protocolSha256: SHA, dialogueProfileRevision: '0', order: '0', confirm: id(3).slice(0, 8) });
  assert.deepEqual(f.writes.map(w => [w.op, w.id, (w.input as { order: number }).order]), [['approve', id(1), 1], ['approve', id(3), 0]]);
  assert.equal(f.find(id(2))!.status, 'pending', 'an unselected reception is never approved');
  assert.equal(c.text('progress'), '終了：成功 2件');
  assert.deepEqual(c.items().map(t => t.replace(/^.*?(許可しました|失敗.*|結果不明.*|未実行)$/u, '$1')), ['許可しました', '許可しました']);
  // Released: no box stays checked, and the live list is asked for the page at once.
  assert.equal(c.box(1)!.checked, false); assert.ok(!c.row(1)!.classList.contains('picked'));
  assert.equal(c.polls.at(-1)!.ms, 0);
  await c.tick();
  assert.equal(c.row(1)!.getAttribute('data-status'), 'approved');
  c.click('[data-do="close"]'); assert.equal(c.stage(), 'idle');
});

const v39 = { ...ORDERS, dialogueProfile: { revision: 1, value: 'participant_dialogue_v39_jev_strategy', savedAt: old } } as const;
const reset = { ...ORDERS, dialogueProfile: { revision: 2, value: 'participant_dialogue_v36_jev_strategy', savedAt: old } } as const;

test('legacy settings suppress approval only and saved rows show their own version', () => {
  const f = fixture();
  f.rows[3].plan!.participantDialogueProfile = 'participant_dialogue_v38_jev_strategy';
  for (const value of ['default', 'participant_dialogue_v37_jev_strategy', 'participant_dialogue_v38_jev_strategy'] as const) {
    const html = renderReceptions(f.rows, null, ORDERS, { version: SHA, since: old }, true, 0,
      f.deps.participantDialogueProfile, { value, revision: 1, savedAt: old });
    assert.ok(html.includes('href="/admin/reception-settings">受付の設定で v36 か v39 を選んでください'));
    assert.doesNotMatch(html, /\/approve"|data-pick="approve"/u);
    assert.ok(html.includes('/cancel"') && html.includes('/force-end"'));
    assert.ok(html.includes('repair-first → bypass-enabled<br>v38_jev_strategy'));
    assert.doesNotMatch(html, /<br>v36_jev_strategy/u);
  }
});

test('bulk approval keeps the displayed revision across a reset to v36 between requests', async () => {
  const f = fixture();
  f.deps.participantDialogueProfile = 'participant_dialogue_v36_jev_strategy';
  f.setProtocol(v39);
  const c = await client(f);
  const responses: Response[] = [];
  c.reply(async (url, init) => {
    const response = await handleAdmin(new Request(ORIGIN + url, { method: init.method,
      headers: { ...c.browser, ...init.headers }, body: init.body }), f.deps);
    responses.push(response.clone());
    if (responses.length === 1) f.setProtocol(reset);
    return response;
  });
  c.click('[data-start="approve"]'); c.pick(1); c.pick(2); c.click('[data-do="review"]');
  c.choose(c.panel.querySelector('[data-field="shared"]') as FakeElement, '0');
  await c.run();
  assert.match(c.text('lead'), /v39_jev_strategy（revision 1）/u);
  assert.deepEqual(c.posts().map(r => form(r.init.body).dialogueProfileRevision), ['1', '1']);
  assert.deepEqual(responses.map(r => r.status), [200, 409]);
  assert.deepEqual(await responses[1].json(), { error: 'protocol_changed' });
  assert.deepEqual(f.writes.map(write => write.id), [id(1)]);
  assert.equal(f.find(id(2))!.status, 'pending');
  assert.match(c.items()[1], /設定が変わりました/u);
});

test('live refresh keeps a checked row but rejects a mixed dialogue revision before bulk approval', async () => {
  const f = fixture();
  f.setProtocol(v39);
  const c = await client(f);
  c.click('[data-start="approve"]'); c.pick(1);
  f.setProtocol(reset);
  await c.tick();
  const revision = (n: number) => c.row(n)!.querySelector('input[name="dialogueProfileRevision"]')!.getAttribute('value');
  assert.equal(revision(1), '1');
  assert.equal(revision(2), '2');
  c.pick(2); c.click('[data-do="review"]');
  assert.equal(c.stage(), 'select');
  assert.match(c.text('problem'), /設定の版が異なります/u);
  assert.deepEqual(c.posts(), []);
  c.pick(2, false); c.click('[data-do="review"]');
  assert.equal(c.stage(), 'review');
  assert.match(c.text('lead'), /v39_jev_strategy（revision 1）/u);
  assert.deepEqual(c.posts(), []);
});

test('bulk force-end: only running receptions, an explicit count confirmation, nothing else is touched', async () => {
  const f = fixture(); const c = await client(f);
  c.click('[data-start="force-end"]'); assert.equal(c.text('count'), '2件中 0件を選択');
  assert.equal(c.document.getElementById('reception-list')!.getAttribute('data-bulk'), 'force-end');
  c.click('[data-do="all"]'); c.click('[data-do="review"]');
  assert.equal(c.text('lead'), '次の2件を強制終了します。進行中の試行を終了し、残りの開始を止めます。');
  assert.deepEqual(c.items(), ['synthetic-004', 'synthetic-005']);
  assert.equal(c.text('expected'), '2'); assert.equal(c.usable('[data-do="run"]'), false);
  c.type('1'); assert.equal(c.usable('[data-do="run"]'), false);
  c.type('2'); assert.equal(c.usable('[data-do="run"]'), true);
  assert.equal(c.panel.querySelector('[data-do="run"]')!.textContent, '2件を強制終了する');
  await c.run();
  assert.deepEqual(c.posts().map(r => [r.url, form(r.init.body)]), [
    [`/admin/reception/${id(4)}/force-end`, { expectedRevision: '5', confirm: 'synthetic-004' }],
    [`/admin/reception/${id(5)}/force-end`, { expectedRevision: '2', confirm: 'synthetic-005' }]]);
  assert.deepEqual(f.writes.map(w => [w.op, w.id]), [['force-end', id(4)], ['force-end', id(5)]]);
  assert.deepEqual(f.rows.filter(r => ![id(4), id(5)].includes(r.receptionId)).map(r => r.status), ['pending', 'pending', 'pending', 'finished', 'approved']);
  assert.equal(c.text('progress'), '終了：成功 2件');
});

test('a reception changed by someone else fails alone; the others still run and nothing is resent', async () => {
  const f = fixture(); const c = await client(f);
  c.click('[data-start="approve"]'); c.click('[data-do="all"]'); c.click('[data-do="review"]');
  c.choose(c.panel.querySelector('[data-field="shared"]') as FakeElement, '0');
  f.find(id(2))!.revision = 4;
  await c.run();
  assert.equal(c.posts().length, 3);
  assert.deepEqual(f.writes.map(w => w.id), [id(1), id(3)]);
  assert.match(c.items()[1], /失敗：受付の状態が変わりました$/u);
  assert.equal(c.text('progress'), '終了：成功 2件・失敗 1件'); assert.equal(c.text('advice'), '');
});

for (const [name, setup, expected] of [
  ['an unreadable reply (503 after a lost write)', (f: ReturnType<typeof fixture>) => f.loseReplies(), /結果不明：一覧で状態を確認してください$/u],
  ['a network failure', (_f: ReturnType<typeof fixture>, c: Awaited<ReturnType<typeof client>>) => c.reply((_u, init) => init.method === 'POST' ? Promise.reject(new TypeError('network')) : null), /結果不明/u],
] as const) test(`${name} is reported as unknown and stops the run without resending`, async () => {
  const f = fixture(); const c = await client(f);
  c.click('[data-start="approve"]'); c.click('[data-do="all"]'); c.click('[data-do="review"]');
  c.choose(c.panel.querySelector('[data-field="shared"]') as FakeElement, '0');
  setup(f, c);
  await c.run();
  assert.equal(c.posts().length, 1, 'stopped after the first');
  assert.match(c.items()[0], expected); assert.match(c.items()[1], /未実行$/u); assert.match(c.items()[2], /未実行$/u);
  assert.equal(c.text('progress'), '終了：成功 0件・結果不明 1件・未実行 2件');
  assert.match(c.text('advice'), /結果を確認できない受付があるため、残りは送っていません/u);
});

test('a write that never answers times out as unknown', async () => {
  const f = fixture(); const c = await client(f);
  c.click('[data-start="force-end"]'); c.click('[data-do="all"]'); c.click('[data-do="review"]'); c.type('2');
  c.reply((_u, init) => init.method === 'POST' ? new Promise<Response>(() => {}) : null);
  c.click('[data-do="run"]');
  await c.settle(() => c.writeTimers.length === 1);
  assert.equal(c.stage(), 'run');
  // Leaving the page now would drop the answer: the browser is asked to confirm.
  let prevented = false; for (const fn of c.windowListeners.get('beforeunload') ?? []) fn({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  c.writeTimers.shift()!.fn();
  await c.settle(() => c.stage() === 'done');
  assert.equal(c.posts().length, 1); assert.match(c.items()[0], /結果不明/u); assert.match(c.items()[1], /未実行$/u);
  assert.equal(c.posts()[0].init.signal?.aborted, true);
});

for (const [name, setup, item, advice] of [
  ['the admin rate limit (429, not executed)', (f: ReturnType<typeof fixture>) => f.limit(true), /失敗：アクセスが集中しました$/u, /1分ほど待って/u],
  ['a cross-site request (403)', (_f: ReturnType<typeof fixture>, c: Awaited<ReturnType<typeof client>>) => { c.browser.Origin = 'https://evil.test'; }, /失敗：認証が切れたか/u, /ページを開き直して/u],
  ['lost credentials (401)', (_f: ReturnType<typeof fixture>, c: Awaited<ReturnType<typeof client>>) => { c.browser.Authorization = 'Bearer wrong-token-0123456789012345678901'; }, /失敗：認証が切れたか/u, /ページを開き直して/u],
  ['a changed protocol (409 protocol_changed)', (f: ReturnType<typeof fixture>) => f.setProtocol({ ...structuredClone(ORDERS), revision: 8 }), /失敗：設定が変わりました$/u, /同じ理由で処理できない/u],
] as const) test(`${name} stops the run: nothing is written and the rest is left unsent`, async () => {
  const f = fixture(); const c = await client(f);
  c.click('[data-start="approve"]'); c.click('[data-do="all"]'); c.click('[data-do="review"]');
  c.choose(c.panel.querySelector('[data-field="shared"]') as FakeElement, '1');
  setup(f, c);
  await c.run();
  assert.equal(c.posts().length, 1); assert.deepEqual(f.writes, []);
  assert.match(c.items()[0], item); assert.match(c.items()[1], /未実行$/u); assert.match(c.items()[2], /未実行$/u);
  assert.match(c.text('advice'), advice);
  assert.ok(f.rows.slice(0, 3).every(r => r.status === 'pending'));
});

test('live updates keep a selected row exactly as shown; new rows are not selected; a review keeps its frozen request', async () => {
  const f = fixture(); const c = await client(f);
  c.click('[data-start="approve"]'); c.pick(2);
  const row = c.row(2)!;
  // Someone else changes the selected reception, the list order changes and a new reception arrives.
  f.find(id(2))!.revision = 4; f.rows.reverse();
  f.rows.push({ receptionId: id(8), number: 'synthetic-008', createdAt: old, status: 'pending', revision: 1, plan: null, trials: [] });
  f.change(); await c.tick();
  assert.equal(c.row(2), row, 'the selected row is kept as the same node');
  assert.equal(c.box(2)!.checked, true);
  assert.equal(row.querySelector('input[name="expectedRevision"]')!.getAttribute('value'), '3', 'its revision is never silently updated');
  assert.equal(c.box(8)!.checked, false);
  assert.equal(c.text('count'), '4件中 1件を選択', 'the count follows the redrawn list');
  c.click('[data-do="review"]');
  assert.deepEqual(c.items().map(t => t.slice(0, 13)), ['synthetic-002']);
  f.rows.push({ receptionId: id(9), number: 'synthetic-009', createdAt: old, status: 'pending', revision: 1, plan: null, trials: [] });
  f.change(); await c.tick();
  assert.equal(c.items().length, 1, 'the review is not changed by the live list');
  assert.equal(c.document.getElementById('reception-list')!.getAttribute('data-bulk'), null, 'no box can be ticked during a review');
  c.choose(c.selects()[0], '0');
  await c.run();
  // The server compares the revision that was shown, so the stale selection is refused rather than applied.
  assert.match(c.items()[0], /失敗：受付の状態が変わりました$/u); assert.deepEqual(f.writes, []);
});

test('back returns to the selection unchanged; rows shown with different protocol versions cannot be approved together', async () => {
  const f = fixture(); const c = await client(f);
  c.click('[data-start="approve"]'); c.pick(1); c.click('[data-do="review"]'); c.click('[data-do="back"]');
  assert.equal(c.stage(), 'select'); assert.equal(c.box(1)!.checked, true); assert.equal(c.text('count'), '3件中 1件を選択');
  // The protocol changes: unselected rows are redrawn with the new version, the selected one is kept as shown.
  f.setProtocol({ ...structuredClone(ORDERS), revision: 8, allowedOrders: [['bypass-enabled', 'repair-first'], ['repair-first', 'bypass-enabled']] });
  await c.tick();
  assert.equal(c.row(2)!.querySelector('input[name="protocolRevision"]')!.getAttribute('value'), '8');
  assert.equal(c.row(1)!.querySelector('input[name="protocolRevision"]')!.getAttribute('value'), '7');
  c.pick(2); c.click('[data-do="review"]');
  assert.equal(c.stage(), 'select');
  assert.match(c.text('problem'), /設定の版が異なります/u);
  c.click('[data-do="exit"]');
  assert.equal(c.stage(), 'idle'); assert.equal(c.box(1)!.checked, false); assert.equal(c.box(2)!.checked, false);
  assert.deepEqual(c.posts(), []);
});
