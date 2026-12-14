// Local-only replay. Run from the integration root after build:tangram. No deployment config is loaded.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { Miniflare, Log, LogLevel, Response as LocalResponse, convertV4MiniflareOptions, type V4FetchHandler } from 'miniflare';
import { channel } from '../../../dialogue-model/runtime/diagnostics/adaptive-human/cdp.ts';
import { V36_PARTICIPANT_PROFILE as v36, V37_PARTICIPANT_PROFILE as v37, V38_PARTICIPANT_PROFILE as v38 } from '../../../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { V39_PARTICIPANT_PROFILE as v39 } from '../../../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../../../dialogue-model/runtime/web/participant-usage-policy.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 as tier } from '../../../dialogue-model/runtime/web/terra-service-tier.ts';

const base = 'e567a4bc2f6f53ab93af30c3c4254eb3e468d665';
const root = resolve(import.meta.dirname, '../../..');
const settings = '/admin/reception-settings';
const selection = settings + '/dialogue-profile';
const synthetic = 'local-workerd-only-no-real-credentials-0123456789';
const pin = { schemaVersion: 'participant_model_pin_v1', terraModelId: 'gpt-6.1-terra-2026-11-01',
  lunaModelId: 'gpt-6-luna-2026-10-01', jevModelId: 'typesafe/jev-1.14-20261014' };
const scenarios = ['selection', 'dialogue', 'crash', 'upgrade'];
type Version = 'base' | 'current' | 'closed';
const log = (value: object) => { if (import.meta.main) console.log(JSON.stringify(value)); };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
let stage = 'arguments';
async function until<T>(name: string, read: () => Promise<T>, accepts: (value: T) => boolean) {
  stage = name;
  const deadline = Date.now() + 60000;
  do {
    const value = await read();
    if (accepts(value)) return value;
    await delay(120);
  } while (Date.now() < deadline);
  throw Error('timeout');
}

const script = [
  ['「風車」はどう？', 'いいね、「風車」にしよう。'],
  ['次は？', '次は大きな三角のある形を見ませんか。'],
  ['大きく広がっていて、帆みたい。', '上の角は尖っている？ これは「帆」でどう？'],
  ['うん、帆にしよう。', 'じゃあ「帆」で決まりだね。'],
  ['最初のは風車ではなく、風見鶏の方がいいかも。上の角は尖っている？', '上は尖っているよ。下の切れ込みも見える？'],
];
type Post = { phase: string; model: string; tier?: string | null; limit?: number };
class Upstream {
  posts: Post[] = [];
  step = 0;
  slots: string[] = [];
  profile = '';
  failure = '';
  allow = false;
  // The outbound handler has no network fallback. A caught failure still fails the scenario.
  reject = () => {
    this.failure ||= 'unexpected outbound request at ' + this.posts.length;
    return new LocalResponse(null, { status: 400 });
  };
  checked() { assert.equal(this.failure, ''); }
  choices(body: any) {
    assert.equal(body.model, 'typesafe/jev-1.14');
    const state = JSON.parse(body.state);
    if (Array.isArray(state.figures) && state.figures.every((x: unknown) => typeof x === 'string')) this.slots = state.figures;
    const fields = Object.keys(body.questions);
    assert.ok(fields.length > 0 && state && typeof state === 'object');
    const phase = fields.includes('attention') || fields.some(k => k.startsWith('referent_')) ? 'prestage'
      : fields.includes('turn_plan') ? 'plan' : 'plan_details';
    this.posts.push({ phase, model: body.model });
    const target = [0, 1, 1, 1, 0][this.step];
    const answers = Object.fromEntries(fields.map(field => {
      const labels = Object.keys(body.questions[field].criteria);
      let choice: string | undefined;
      if (field.startsWith('referent_')) choice = this.step === 1 ? 'none' : 'figures_' + (1 << target);
      if (field === 'attention') choice = 'single_' + (target + 1);
      if (field === 'reobserve') choice = 'none';
      if (this.step === 0) {
        if (field === 'partner_name_proposal') choice = labels.find(l => l.startsWith('adopt_full_'));
        if (field === 'partner_name_start') choice = 'n_1';
        if (field === 'partner_name_end') choice = 'n_3';
        if (field.startsWith('partner_name_') && field.endsWith('_block')) choice = 'n_0';
      }
      if (this.step === 2 && field === 'naming_1') choice = 'may_propose';
      if (this.step === 3 && field === 'naming_1') choice = labels.find(l => l.startsWith('agree_full_'));
      if (this.step === 4 && field === 'naming_0') choice = labels.find(l => l.startsWith('retract_'));
      if (this.step === 4 && field.startsWith('new_gap_')) choice = 'explicit';
      if (this.step === 4 && field.startsWith('new_target_')) choice = 'figures_1';
      if (!choice || !labels.includes(choice)) choice = labels[0];
      return [field, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(l => [l, Number(l === choice)])) }];
    }));
    return LocalResponse.json({ model: pin.jevModelId, answers, usage: { prompt_tokens: 6, completion_tokens: 2 } });
  }
  fetch: V4FetchHandler = request => this.reply(request);
  async reply(request: { method: string; url: string; json(): Promise<unknown> }) {
    if (!this.allow || request.method !== 'POST') return this.reject();
    try {
      const body = await request.json() as any;
      if (request.url === 'https://openrouter.ai/api/alpha/decisions') return this.choices(body);
      assert.equal(request.url, 'https://api.openai.com/v1/chat/completions');
      assert.equal(body.model, pin.terraModelId);
      assert.equal(body.max_completion_tokens, 8192);
      const messages = body.messages;
      const last = messages.at(-1).content;
      const object = (s: unknown) => {
        if (typeof s === 'string' && s.startsWith('{')) { try { return JSON.parse(s); } catch {} }
      };
      const ledger = object(messages[1]?.content)?.ownLedger;
      const target = object(last);
      let phase: string, text: string;
      if (ledger) {
        phase = 'final_submission';
        text = JSON.stringify(Object.fromEntries(Object.entries(ledger).map(([key, item]: [string, any]) => [key, item.name ?? null])));
      } else if (target?.targetText || script.some(pair => pair.includes(last))) {
        const quote = target?.targetText ?? last;
        const human = script[this.step][0] === quote;
        assert.ok(script[this.step].includes(quote));
        phase = human ? 'local_extraction' : 'ai_extraction';
        if (this.profile === v39) {
          assert.equal(target.targetSpeaker, human ? 'human' : 'ai');
          text = JSON.stringify({ overflow: false, units: [quote] });
        } else {
          assert.equal(last, quote);
          text = JSON.stringify({ units: [{ start: 0, end: quote.length, text: quote }] });
        }
      } else if (messages.some((m: any) => Array.isArray(m.content)) && this.slots.length === 3) {
        phase = 'generation';
        text = script[this.step][1];
        if (this.step === 0 && (this.profile === v38 || this.profile === v39)) text += '\n##採用 ' + this.slots[0] + ' 風車';
        if (this.step === 2) text += '\n##提案 ' + this.slots[1] + ' 帆';
        if (this.profile === v39 && this.step === 3) text += '\n##合意 q_8_0_' + script[3][0].length + ' ' + this.slots[1] + ' 帆';
        if (this.profile === v39 && this.step === 4) text += '\n##撤回 q_10_0_' + script[4][0].length + ' ' + this.slots[0] + ' 風車';
      } else return this.reject();
      const expectedTier = ['local_extraction', 'generation'].includes(phase) ? 'fast' : null;
      assert.equal(body.service_tier ?? null, expectedTier);
      this.posts.push({ phase, model: body.model, tier: expectedTier, limit: body.max_completion_tokens });
      return LocalResponse.json({ model: body.model, service_tier: expectedTier ?? 'default',
        choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 3 } });
    } catch { return this.reject(); }
  };
}

async function bundle(dir: string, entry: string, closed: boolean) {
  const output = await build({ absWorkingDir: dir, entryPoints: [entry], bundle: true, write: false, platform: 'node',
    format: 'esm', target: 'es2022', external: ['cloudflare:*'], logLevel: 'silent', nodePaths: [join(root, 'node_modules')],
    plugins: closed ? [{ name: 'compatibility-deploy', setup(builder) {
      builder.onLoad({ filter: /\/admin\/reception-settings\.ts$/ }, async args => {
        const source = await readFile(args.path, 'utf8');
        // Close new selection in the temporary bundle only. Preserve the stored-value reader and runtime.
        const choices = source.replace(/(const SELECTABLE_DIALOGUE_PROFILES\s*=\s*)\[[^\]]+\]/u, '$1[V36_PARTICIPANT_PROFILE]');
        const contents = choices.replace('entry.value === V36_PARTICIPANT_PROFILE || entry.value === V39_PARTICIPANT_PROFILE',
          'entry.value === V36_PARTICIPANT_PROFILE');
        assert.ok(choices !== source && contents !== choices);
        return { loader: 'ts', contents };
      });
    } }] : [] });
  return output.outputFiles[0].text;
}

export class Lab {
  temp: string;
  upstream = new Upstream();
  origin = '';
  instance?: Miniflare;
  constructor(temp: string) { this.temp = temp; }
  async boot(version: Version) {
    stage = 'boot ' + version;
    await this.stop();
    const dir = version === 'base' ? join(this.temp, 'base') : root;
    const dist = join(dir, 'workers/tangram-experiment/dist');
    const app = await bundle(dir, 'workers/tangram-experiment/src/index.ts', version === 'closed');
    const proxy = await bundle(dir, 'workers/research-ai-proxy/src/worker.ts', false);
    const assets: V4FetchHandler = async request => {
      const path = new URL(request.url).pathname;
      const name = path === '/' ? 'index.html' : path.slice(1);
      const type = new Map([['index.html', 'text/html'], ['style.css', 'text/css'], ['app.js', 'text/javascript'], ['tab-session.js', 'text/javascript']]).get(name);
      return type ? new LocalResponse(await readFile(join(dist, name), 'utf8'), { headers: { 'content-type': type + '; charset=utf-8' } })
        : new LocalResponse(null, { status: 404 });
    };
    const ratelimits = Object.fromEntries(['START', 'SESSION_ACTION', 'IP_ACTION', 'GLOBAL_ACTION', 'QUESTIONNAIRE', 'ADMIN']
      .map((key, i) => [key + '_RATE_LIMIT', { namespace_id: String(i + 1), simple: { limit: 10000, period: 60 as const } }]));
    const port = this.origin ? Number(new URL(this.origin).port) : 0;
    this.instance = new Miniflare(convertV4MiniflareOptions({
      host: '127.0.0.1', port, cf: false, telemetry: { enabled: false }, logRequests: false, log: new Log(LogLevel.NONE),
      resourcePersistencePath: join(this.temp, 'data'), rootPath: this.temp,
      workers: [
        { name: 'tangram', script: app, modules: true, compatibilityDate: '2026-10-18', compatibilityFlags: ['nodejs_compat'],
          bindings: { ADMIN_TOKEN: synthetic, V2_UTTERANCE_STYLE: 'concise', PARTICIPANT_TERRA_ENABLED: 'on',
            PARTICIPANT_TERRA_PROFILE: PARTICIPANT_PRODUCTION_PROFILE, PARTICIPANT_TERRA_ALL_ROLES_ENABLED: 'on',
            PARTICIPANT_DIALOGUE_PROFILE: v36, PARTICIPANT_TERRA_SERVICE_TIER_POLICY: tier },
          durableObjects: { ADMIN_INDEX: { className: 'AdminIndex', useSQLite: true },
            NAMING_SESSIONS: { className: 'TangramSession', useSQLite: true } },
          ratelimits, serviceBindings: { ASSETS: assets, AI_PROXY: { name: 'proxy', entrypoint: 'InternalResearchProxy' },
            PARTICIPANT_AI_PROXY: { name: 'proxy', entrypoint: 'InternalParticipantProxy' } }, outboundService: this.upstream.reject },
        { name: 'proxy', script: proxy, modules: true, compatibilityDate: '2026-10-01',
          bindings: { UPSTREAM_PROVIDER: 'openai', MAX_COMPLETION_TOKENS: '8192', DIALOGUE_MODEL: 'gpt-6-luna',
            VISION_MODEL: pin.terraModelId, RESEARCH_DECISIONS_ENABLED: 'true', PARTICIPANT_MODEL_PIN_JSON: JSON.stringify(pin),
            RESEARCH_PROXY_TOKEN: synthetic, UPSTREAM_API_KEY: synthetic, OPENROUTER_DECISIONS_API_KEY: 'sk-or-' + synthetic },
          outboundService: this.upstream.fetch },
      ],
    }));
    const url = await this.instance.ready;
    assert.equal(url.hostname, '127.0.0.1');
    if (this.origin) assert.equal(url.origin, this.origin);
    this.origin = url.origin;
  }
  async stop() { await this.instance?.dispose(); this.instance = undefined; this.upstream.checked(); }
  request(path: string, init: RequestInit = {}) {
    assert.ok(path.startsWith('/') && !path.startsWith('//'));
    return fetch(this.origin + path, { ...init, redirect: 'manual', signal: AbortSignal.timeout(60000) });
  }
  admin(path: string, body?: URLSearchParams) {
    return this.request(path, { headers: { Authorization: 'Bearer ' + synthetic, Origin: this.origin, Accept: 'application/json' },
      ...(body ? { method: 'POST', body } : {}) });
  }
  async html(path: string) {
    const response = await this.admin(path);
    assert.equal(response.status, 200);
    return response.text();
  }
  async configure() {
    const body = new URLSearchParams({ expectedRevision: '0', seedPolicy: 'shared', referenceMemory: 'on', rotationMode: 'relative_90_180_270',
      betweenTrials: 'questionnaire_required', receptionNumberFormat: 'daily_seq3', figureMode: 'seeded_random', figureCount: '3', selectionSeed: '39' });
    body.append('orders', 'rf-be'); body.append('orders', 'be-rf');
    assert.equal((await this.admin(settings + '/protocol', body)).status, 303);
  }
  async select(value: string, expectedStatus = 303) {
    const page = await this.html(settings);
    const revision = page.split('action="' + selection + '"')[1]?.match(/name="expectedRevision" value="(\d+)"/u)?.[1];
    assert.ok(revision);
    assert.equal((await this.admin(selection, new URLSearchParams({ value, expectedRevision: revision }))).status, expectedStatus);
  }
}

type Channel = Awaited<ReturnType<typeof channel>>;
function loopback(value: string, protocol: 'http:' | 'ws:') {
  const url = new URL(value);
  assert.ok(url.protocol === protocol && ['127.0.0.1', 'localhost'].includes(url.hostname) && !url.username && !url.password);
  return url;
}

async function browser(temp: string, chrome?: string, cdp?: string) {
  if (!chrome && !cdp) return;
  stage = 'local browser';
  const profile = join(temp, 'chrome');
  const child = cdp ? undefined : spawn(chrome!, ['--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--disable-background-networking', '--no-first-run', '--no-default-browser-check', '--disable-sync',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  let failed = false;
  child?.once('error', () => { failed = true; });
  const exited = child && new Promise<void>(done => { child.once('exit', () => done()); child.once('error', () => done()); });
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    try { await exited; } finally { clearTimeout(timer); }
  }
  try {
    const host = cdp ?? 'http://127.0.0.1:' + await until('Chrome port', async () => {
      assert.ok(!failed && child?.exitCode === null);
      return (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0];
    }, port => /^\d+$/u.test(port));
    const origin = loopback(host, 'http:').origin;
    const meta = await (await fetch(origin + '/json/version', { redirect: 'error', signal: AbortSignal.timeout(5000) })).json() as any;
    const url = loopback(meta.webSocketDebuggerUrl, 'ws:');
    const control = await channel(url.href);
    return {
      async page(lab: Lab, admin = false) {
        const { browserContextId } = await control.call('Target.createBrowserContext');
        const { targetId } = await control.call('Target.createTarget', { url: 'about:blank', browserContextId });
        const tab = await channel(new URL('/devtools/page/' + targetId, url).href);
        await tab.call('Network.enable');
        await tab.call('Page.enable');
        await tab.call('Runtime.enable');
        if (admin) await tab.call('Network.setExtraHTTPHeaders', { headers: { Authorization: 'Bearer ' + synthetic } });
        const page = new Page(lab, tab, async () => {
          tab.close();
          await control.call('Target.disposeBrowserContext', { browserContextId });
        });
        await page.navigate(admin ? settings : '/');
        return page;
      },
      async close() { control.close(); await stop(); },
    };
  } catch (e) { await stop(); throw e; }
}
type Browser = NonNullable<Awaited<ReturnType<typeof browser>>>;
class Page {
  lab: Lab;
  tab: Channel;
  close: () => Promise<void>;
  constructor(lab: Lab, tab: Channel, close: () => Promise<void>) { this.lab = lab; this.tab = tab; this.close = close; }
  async js(expression: string) {
    const out = await this.tab.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (out.exceptionDetails) throw Error('page error');
    return out.result.value;
  }
  async wait(name: string, expression: string) {
    await until('screen ' + name, () => this.js(expression).catch(() => false), Boolean);
  }
  async navigate(path: string) {
    await this.tab.call('Page.navigate', { url: this.lab.origin + path });
    await this.wait('loaded ' + path, 'location.pathname===' + JSON.stringify(path) + '&&document.readyState==="complete"');
  }
  async click(selector: string) {
    const element = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await this.wait(selector, element + ' && !' + element + '.disabled && ' + element + '.getClientRects().length');
    await this.js(element + '.click()');
  }
  async select(value: string) {
    await this.navigate(settings);
    const rev = 'document.querySelector(\'form[action="' + selection + '"] [name="expectedRevision"]\').value';
    const before = Number(await this.js(rev));
    await this.click('form[action="' + selection + '"] button[value="' + value + '"]');
    await this.wait('saved choice', rev + '==="' + (before + 1) + '"');
  }
  async permit(id: string, number: string, order: number, bulk: boolean) {
    await this.navigate('/admin/receptions');
    const selector = 'form[action="/admin/reception/' + id + '/approve"]';
    const form = 'document.querySelector(' + JSON.stringify(selector) + ')';
    if (bulk) {
      await this.click('[data-start=approve]');
      await this.click('tr[data-id="' + id + '"] [data-pick=approve] input');
      await this.click('[data-do=review]');
      await this.js('(()=>{const s=document.querySelector("[data-field=shared]");s.value="' + order + '";s.dispatchEvent(new Event("change",{bubbles:true}))})()');
      await this.click('[data-do=run]');
    } else {
      await this.js('(()=>{const f=' + form + ';f.elements.order.value="' + order + '";f.elements.confirm.value=' + JSON.stringify(number) + '})()');
      await this.click(selector + ' button');
    }
    await this.wait('approval', 'document.readyState==="complete" && document.querySelector(\'tr[data-id="' + id + '"]\') && !' + form);
  }
  async api(path: string, payload?: object) {
    return this.js('(async()=>{const t=JSON.parse(sessionStorage.tangramTab).sessionId;const r=await fetch(' + JSON.stringify(path) +
      ',{headers:{"X-Tab-Session":t,"Content-Type":"application/json"}' +
      (payload ? ',method:"POST",body:JSON.stringify(' + JSON.stringify(payload) + ')' : '') +
      '});return {status:r.status,data:await r.json()}})()');
  }
}

export class Participant {
  lab: Lab;
  page?: Page;
  cookie = '';
  id = '';
  number = '';
  record = '';
  profile = '';
  order = 0;
  calls: Post[] = [];
  constructor(lab: Lab, page?: Page) { this.lab = lab; this.page = page; }
  async api(path: string, body?: object, expected = [200, 202]) {
    const response = this.page ? await this.page.api(path, body) : await this.lab.request(path, {
      headers: { Cookie: this.cookie, 'Content-Type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    }).then(async r => ({ status: r.status, data: await r.json() }));
    const code = /^[a-z_]+$/u.test(response.data?.error ?? '') ? response.data.error : 'unknown';
    assert.ok(expected.includes(response.status), path + ' returned ' + response.status + ' (' + code + ')');
    this.lab.upstream.checked();
    return response.data;
  }
  state() { return this.api('/api/state'); }
  async enter() {
    stage = 'reception';
    if (this.page) {
      await this.page.tab.call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      // A fresh browser context enters automatically as soon as its empty session history loads.
      await this.page.wait('number', 'document.querySelector("#reception-number:not([hidden])")?.textContent.length');
    } else {
      const home = await this.lab.request('/');
      assert.equal(home.status, 200);
      this.cookie = home.headers.get('set-cookie')!.split(';')[0];
      await this.api('/api/reception', { participantDialogueProfile: v39 });
    }
    const { reception } = await this.state();
    assert.equal(reception.status, 'waiting');
    this.number = reception.number;
    assert.ok(this.number);
    await this.api('/api/start', { version: 2, expectedReceptionRevision: reception.revision }, [409]);
  }
  async form(order: number) {
    const page = await this.lab.html('/admin/receptions');
    const forms = [...page.matchAll(/<form method="post" action="\/admin\/reception\/([a-f0-9-]+)\/approve">([\s\S]*?)<\/form>/gu)];
    const match = forms.find(item => item[2].includes(this.number + ' を入力'));
    assert.ok(match);
    this.id = match[1];
    const form = new URLSearchParams({ order: String(order), confirm: this.number });
    for (const [, key, value] of match[2].matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"[^>]*>/gu)) form.set(key, value);
    assert.ok(form.has('dialogueProfileRevision'));
    return form;
  }
  async permit(profile: string, order: number, admin?: Page) {
    stage = 'approval';
    this.profile = profile;
    this.order = order;
    const body = await this.form(order);
    if (admin) await admin.permit(this.id, this.number, order, Boolean(order));
    else assert.equal((await this.lab.admin('/admin/reception/' + this.id + '/approve', body)).status, 200);
    assert.equal((await this.state()).reception.status, 'ready');
  }
  async start(index: number) {
    stage = 'start ' + index;
    this.calls = [];
    const previous = this.record;
    if (this.page) {
      await this.page.tab.call('Page.bringToFront');
      // Headless Chrome can leave a separate context hidden after bringToFront.
      // The participant UI polls for approval only while the document is visible.
      await this.page.tab.call('Emulation.setFocusEmulationEnabled', { enabled: true });
      await this.page.wait('visible participant', 'document.visibilityState === "visible"');
      await this.page.click('#start-trial');
    } else {
      const { reception } = await this.state();
      await this.api('/api/start', { version: 2, expectedReceptionRevision: reception.revision,
        ...(index ? { expectedRecordId: previous } : {}) });
    }
    const { trial } = await until('opened', () => this.state(), s => s.trial && s.trial.sessionId !== previous && !s.busy);
    assert.equal(trial.events.length, 1);
    this.record = trial.sessionId;
    const record = await this.export();
    assert.equal(record.assignment.source.trialIndex, index);
    assert.equal(record.strategy, index === this.order ? 'repair-first' : 'bypass-enabled');
    log({ number: this.number, index, profile: this.profile, strategy: record.strategy, hash: record.options.profileSha256 });
  }
  async export() {
    stage = 'individual and bundle';
    const individual = await this.lab.admin('/admin/record/' + this.record + '.json');
    const bundle = await this.lab.admin('/admin/reception/' + this.id + '/records.json');
    assert.equal(individual.status, 200);
    assert.equal(bundle.status, 200);
    const record = await individual.json() as any;
    const all = await bundle.json() as any;
    const source = record.assignment.source;
    assert.equal(all.receptionId, this.id);
    assert.equal(source.receptionId, this.id);
    assert.equal(source.plan.participantDialogueProfile, this.profile);
    assert.equal(record.options.participantDialogueProfile, this.profile);
    if (this.profile === v39) assert.equal(record.options.profileSha256, source.plan.v39Pin.profileSha256);
    else assert.ok(!Object.hasOwn(source.plan, 'v39Pin') && !Object.hasOwn(record, 'v39Research'));
    assert.deepEqual(all.trials[source.trialIndex].record, record);
    assert.equal(record.strategy, all.conditionOrder[source.trialIndex]);
    return record;
  }
  async turn(step: number) {
    const upstream = this.lab.upstream;
    const offset = upstream.posts.length;
    upstream.profile = this.profile;
    upstream.step = step;
    upstream.allow = true;
    try {
      const [text, reply] = script[step];
      if (this.page) {
        await this.page.js('document.querySelector("#utterance").value=' + JSON.stringify(text) +
          ';document.querySelector("#utterance").dispatchEvent(new Event("input",{bubbles:true}));true');
        await this.page.click('#send-message');
      } else await this.api('/api/message', { expectedRecordId: this.record, clientId: crypto.randomUUID(), text });
      await until('reply ' + step, () => this.state(), s => s.trial?.aiStatus === 'idle' &&
        s.trial.events.length === 2 * step + 3 && !s.trial.replyPending && upstream.posts.at(-1)?.phase === 'ai_extraction');
      const record = await until('commit ' + step, () => this.export(), r =>
        r.terraServiceTierCalls?.at(-1)?.phase === 'ai_extraction' && (this.profile !== v39 || r.v39Research?.turns[step]?.ai?.result));
      const posts = upstream.posts.slice(offset);
      this.calls.push(...posts);
      const phases = posts.map(p => p.phase);
      assert.equal(phases[0], 'local_extraction');
      // Ordinary turns without an open issue omit both planning stages.
      assert.deepEqual(phases.slice(1, -2), step === 4 ? ['prestage', 'plan', 'plan_details'] : ['prestage']);
      assert.deepEqual(phases.slice(-2), ['generation', 'ai_extraction']);
      assert.equal(record.events.at(-1).text, reply);
      assert.equal(record.jevTraces.at(-1).status, 'committed');
      assert.equal(new Set(record.events.map((e: any) => e.id)).size, record.events.length);
      if (this.profile === v39) {
        const row = record.v39Research.turns[step];
        for (const extraction of [row.human, row.ai]) {
          assert.equal(extraction.source, 'terra');
          assert.equal(extraction.result.firstAttemptOk, true);
        }
        assert.equal(row.humanEventId, record.events.at(-2).id);
        assert.equal(row.aiEventId, record.events.at(-1).id);
      }
      const memory = record.queueState.privateState;
      const naming = memory.trialState.memory.naming;
      if (this.profile === v39 || this.profile === v38) {
        const first = naming.agreements[0].proposal;
        assert.equal(first.proposedBy, 'human');
        assert.equal(first.turn, 2);
        assert.equal(first.name, '風車');
        assert.equal(first.quoteId, 'q_2_0_' + script[0][0].length);
        if (step < 4) assert.equal(memory.ledger[upstream.slots[0]].name, '風車');
        else {
          assert.equal(naming.withdrawals.length, 1);
          assert.deepEqual(naming.withdrawals[0].agreement.proposal, first);
          assert.equal(memory.ledger[upstream.slots[0]].status, 'unassigned');
        }
      }
      if (step >= 3) {
        assert.equal(memory.ledger[upstream.slots[1]].name, '帆');
        assert.ok(naming.agreements.some((a: any) => a.proposal.proposedBy === 'ai' && a.proposal.name === '帆' && a.proposal.turn === 7));
      }
      log({ number: this.number, step, phases, ids: record.events.slice(-2).map((e: any) => e.id), ledger: digest(memory.ledger) });
    } finally { upstream.allow = false; }
  }
  async finish() {
    const upstream = this.lab.upstream;
    const offset = upstream.posts.length;
    upstream.profile = this.profile;
    upstream.allow = true;
    try {
      if (this.page) {
        await this.page.click('#finish-conversation');
        await this.page.js('for(const [i,p] of [...document.querySelectorAll("#board path[role=button]")].entries()){p.dispatchEvent(new MouseEvent("click",{bubbles:true}));document.querySelector("#figure-name").value="合成"+i;document.querySelector("#name-form button[type=submit]").click()}true');
        await this.page.click('#review-names');
        await this.page.click('#confirm-submit');
        await this.page.wait('survey', '!document.querySelector("#questionnaire-form").hidden');
      } else {
        const { trial } = await this.state();
        const names = Object.fromEntries(trial.scene.shapes.map(({ id }: any, i: number) => [id, '合成' + i]));
        await this.api('/api/names', { expectedRecordId: this.record, expectedEventCount: trial.events.length, names, confirm: true });
      }
      await until('submission', () => this.state(), s => s.trial.status === 'completed');
    } finally { upstream.allow = false; }
    const posts = upstream.posts.slice(offset);
    assert.deepEqual(posts.map(p => p.phase), ['final_submission']);
    this.calls.push(...posts);
    const path = '/api/records/' + this.record;
    assert.equal((await this.api(path + '/review')).resultLocked, true);
    const { form } = await this.api(path + '/questionnaire');
    if (this.page) {
      await this.page.js('for(const input of document.querySelectorAll("#questionnaire-items input[type=radio]"))if(input.value==="4")input.click();true');
      await this.page.click('#questionnaire-submit');
      await this.page.wait('results', '!document.querySelector("#results").hidden');
    } else {
      const answers = Object.fromEntries(form.items.map((item: any) => [item.id, 4]));
      await this.api(path + '/questionnaire', { answers, comment: '', submit: true });
    }
    assert.equal((await this.api(path + '/review')).result.total, 3);
    const record = await this.export();
    assert.equal(Object.keys(record.aiSubmission).length, 3);
    assert.equal(Object.keys(record.humanSubmission).length, 3);
    assert.deepEqual(record.terraServiceTierCalls.map((c: any) => [c.phase, c.requested, c.status]),
      this.calls.filter(p => p.model === pin.terraModelId).map(p => [p.phase, p.tier, 200]));
    for (const provider of ['terra', 'jev']) {
      const total = Object.values(record.jevLedger.phases[provider]).reduce<number>((n, m: any) => n + m.posts, 0);
      assert.equal(total, this.calls.filter(p => p.model === (provider === 'terra' ? pin.terraModelId : 'typesafe/jev-1.14')).length);
    }
    log({ number: this.number, status: record.status, sends: this.calls, saved: digest(record) });
  }
}

// Restoring a trial via /api/state may persist it again. Only its top-level write time may advance.
function assertRestoredRecord(before: Record<string, unknown>, after: Record<string, unknown>) {
  const { updatedAt: previous, ...original } = before;
  const { updatedAt: current, ...restored } = after;
  assert.deepEqual(restored, original);
  assert.ok(typeof previous === 'string' && typeof current === 'string' && Date.parse(current) >= Date.parse(previous));
}

async function reload(p: Participant, version: Version) {
  const before = await p.export();
  const count = p.lab.upstream.posts.length;
  await p.lab.boot(version);
  if (p.page) {
    const previous = await p.page.js('performance.timeOrigin');
    await p.page.tab.call('Page.reload');
    await p.page.wait('reloaded', 'performance.timeOrigin !== ' + previous);
    await p.page.wait('restored', 'document.querySelectorAll("#board path[role=button]").length===3');
  }
  assert.equal((await p.state()).trial.sessionId, p.record);
  const after = await p.export();
  assertRestoredRecord(before, after);
  assert.equal(p.lab.upstream.posts.length, count);
  log({ number: p.number, version, identical: digest(after), additionalPosts: 0 });
}

async function play(lab: Lab, scenario: string, ui?: Browser) {
  const admin = await ui?.page(lab, true);
  try {
    for (const profile of [v36, v39]) for (const order of [0, 1]) {
      const p = new Participant(lab, await ui?.page(lab));
      const pending = new Participant(lab, await ui?.page(lab));
      try {
        await p.enter();
        await pending.enter();
        assert.notEqual(p.number, pending.number);
        const select = (value: string) => admin ? admin.select(value) : lab.select(value);
        await select(profile);
        const old = await pending.form(order);
        await p.permit(profile, order, admin);
        await select(profile === v36 ? v39 : v36);
        const stale = await lab.admin('/admin/reception/' + pending.id + '/approve', old);
        assert.equal(stale.status, 409);
        assert.deepEqual(await stale.json(), { error: 'protocol_changed' });
        if (scenario !== 'selection') {
          let first: any;
          for (const index of [0, 1]) {
            await p.start(index);
            const opened = await p.export();
            if (index === 0) first = opened;
            else assert.deepEqual(opened.assignment.source.plan, first.assignment.source.plan);
            for (let step = 0; step < script.length; step++) {
              await p.turn(step);
              if (scenario === 'crash' && (step === 0 || step === 2)) await reload(p, 'current');
            }
            await p.finish();
          }
          assert.equal((await p.state()).reception.status, 'finished');
        }
        assert.equal((await pending.state()).reception.status, 'waiting');
        if (pending.page) {
          await pending.page.tab.call('Page.bringToFront');
          await pending.page.wait('waiting tab', 'document.querySelector("#start-trial").disabled');
        }
      } finally { await pending.page?.close(); await p.page?.close(); }
    }
    if (scenario === 'selection') {
      for (const old of [v37, v38, 'default']) await lab.select(old, 400);
      assert.equal(lab.upstream.posts.length, 0);
    }
  } finally { await admin?.close(); }
}

async function upgrade(lab: Lab, ui?: Browser) {
  // Preserve each browser context and the exact same local DO store across the version switch.
  const cases: { p: Participant; phase: string; before?: any; form?: URLSearchParams }[] = [];
  for (const profile of [v36, v37, v38, v39]) {
    const from = profile === v39 ? 'current' : 'base';
    const to = profile === v39 ? 'closed' : 'current';
    await lab.boot(from);
    if (profile === v36) await lab.configure();
    await lab.select(profile);
    try {
      for (const phase of ['pending', 'approved', 'active', 'finished']) {
        const p = new Participant(lab, await ui?.page(lab));
        const row = { p, phase, before: undefined as any, form: undefined as URLSearchParams | undefined };
        cases.push(row);
        await p.enter();
        if (phase === 'pending') { row.form = await p.form(0); continue; }
        await p.permit(profile, 0);
        if (phase === 'approved') continue;
        await p.start(0);
        await p.turn(0);
        if (phase === 'finished') {
          await p.finish();
          await p.start(1);
          await p.turn(0);
          await p.finish();
        }
        row.before = await p.export();
      }
      const count = lab.upstream.posts.length;
      await lab.boot(to);
      for (const { p, phase, before } of cases) {
        const state = await p.state();
        assert.equal(state.reception.number, p.number);
        assert.equal(state.reception.status, ({ pending: 'waiting', approved: 'ready', active: 'in_progress', finished: 'finished' } as Record<string, string>)[phase]);
        if (before) {
          assert.equal(state.trial.sessionId, p.record);
          assertRestoredRecord(before, await p.export());
        }
        log({ number: p.number, profile, phase, from, to, same: before && digest(before) });
      }
      assert.equal(lab.upstream.posts.length, count);
      for (const { p, phase, form } of cases) {
        if (phase === 'pending') {
          const response = await lab.admin('/admin/reception/' + p.id + '/approve', form);
          assert.equal(response.status, profile === v36 ? 200 : 409);
          if (profile !== v36) {
            if (to === 'closed') await lab.select(v39, 400);
            await lab.select(v36);
            await p.permit(v36, 0);
          }
        } else if (phase !== 'finished') {
          if (phase === 'approved') { await p.start(0); await p.turn(0); }
          await p.turn(1);
          await p.finish();
          await p.start(1);
          await p.turn(0);
          await p.finish();
          assert.equal((await p.state()).reception.status, 'finished');
        }
      }
    } finally {
      for (const row of cases.splice(0)) await row.p.page?.close();
    }
  }
}

async function run() {
  const { values } = parseArgs({ options: { base: { type: 'string' }, scenario: { type: 'string', default: 'all' },
    chrome: { type: 'string' }, cdp: { type: 'string' } } });
  assert.equal(values.base, base);
  assert.ok(values.scenario === 'all' || scenarios.includes(values.scenario));
  for (const name of ['index.html', 'app.js', 'style.css', 'tab-session.js']) {
    const assets = join(root, 'workers/tangram-experiment/dist');
    assert.ok((await readFile(join(assets, name))).equals(await readFile(join(root, 'dialogue-model/runtime/web', name))));
  }
  const temp = await mkdtemp(join(tmpdir(), 'v39-workerd-'));
  try {
    const ui = await browser(temp, values.chrome ?? process.env.ADAPTIVE_HUMAN_CHROME, values.cdp ?? process.env.ADAPTIVE_HUMAN_CDP);
    try {
      for (const scenario of scenarios.filter(s => values.scenario === 'all' || s === values.scenario)) {
        for (const driver of [undefined, ...(ui ? [ui] : [])]) {
          const mode = driver ? 'browser' : 'http';
          const dir = join(temp, scenario + '-' + mode);
          await mkdir(dir);
          const lab = new Lab(dir);
          log({ scenario, mode, status: 'start' });
          try {
            if (scenario === 'upgrade') {
              stage = 'base archive';
              const target = join(dir, 'base');
              await mkdir(target);
              const file = join(dir, 'base.tar');
              execFileSync('git', ['archive', '--output=' + file, base, 'dialogue-model/runtime', 'workers/tangram-experiment',
                'workers/research-ai-proxy'], { cwd: root, stdio: 'ignore' });
              execFileSync('tar', ['-xf', file, '-C', target], { stdio: 'ignore' });
              execFileSync(process.execPath, ['workers/tangram-experiment/build-assets.mjs'], { cwd: target, stdio: 'ignore', env: {} });
              await upgrade(lab, driver);
            } else {
              await lab.boot('current');
              await lab.configure();
              await play(lab, scenario, driver);
            }
          } finally { await lab.stop(); }
          log({ scenario, mode, status: 'passed' });
        }
        if (!ui) log({ scenario, mode: 'browser', status: 'skipped', reason: 'no local Chrome or CDP specified' });
      }
    } finally { await ui?.close(); }
  } finally { await rm(temp, { recursive: true, force: true }); }
}
if (import.meta.main) run().catch(error => {
  // Assertion details may include private trial state. Only print the stage and a source line.
  const line = String(error?.stack ?? '').match(/\/v39-workerd\/run\.ts:(\d+):/u)?.[1];
  log({ status: 'failed', stage, line });
  process.exitCode = 1;
});
