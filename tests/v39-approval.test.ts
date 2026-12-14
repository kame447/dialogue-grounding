import test from 'node:test';
import assert from 'node:assert/strict';
import { harness, savePreviousProtocol, waitingBrowser, approveWith, reception, start, RF, BE, type H } from './support/admin-worker-harness.ts';
import { FakeDocument } from './support/i159-fake-dom.ts';
import { V36_PARTICIPANT_PROFILE as v36, V37_PARTICIPANT_PROFILE as v37, V38_PARTICIPANT_PROFILE as v38 } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { V39_PARTICIPANT_PROFILE as v39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../dialogue-model/runtime/web/participant-usage-policy.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 as tier } from '../dialogue-model/runtime/web/terra-service-tier.ts';
import { resolveParticipantConfiguration } from '../workers/tangram-experiment/src/participant-configuration.ts';
import { resolveWorkerV39 } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { validateBaseAssignmentConfig, validateBaseStart } from '../dialogue-model/runtime/v2/base-assignment.ts';
import { Lab, Participant } from './support/v39-workerd/run.ts';
import { handleRequest } from '../workers/research-ai-proxy/src/index.mjs';
import { participantUsageChoices } from '../workers/research-ai-proxy/src/participant-transport.ts';
import { approveReception } from '../dialogue-model/runtime/v2/reception.ts';
import { rotationMemoryPin } from '../dialogue-model/runtime/stimuli/rotation-memory.ts';

const modelPin = { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra-2026-11-01',
  jevModelId: 'typesafe/jev-1.14-20261014' } as const;
const rotationMode = 'relative_90_180_270';
const history = 'reception-dialogue-profile:rev:0000000001';
const current = 'reception-dialogue-profile:current';
const savedAt = '2026-12-14T00:00:00.000Z';

async function approvalFormOf(h: H, cookie: string, order = 0) {
  const { receptionId, number } = reception(h, cookie);
  const page = new FakeDocument(await (await h.admin('/admin/receptions')).text());
  const form = page.root.querySelector('form[action="/admin/reception/' + receptionId + '/approve"]');
  assert.ok(form);
  const body = new URLSearchParams({ order: String(order), confirm: number });
  for (const input of form.querySelectorAll('input[type="hidden"]')) body.append(input.getAttribute('name')!, input.getAttribute('value')!);
  assert.ok(body.has('dialogueProfileRevision'));
  return body;
}

async function setup(envProfile?: string, stored?: string) {
  const h = harness();
  await savePreviousProtocol(h, { allowedOrders: [[RF, BE], [BE, RF]], rotationMode, referenceMemory: true });
  const { protocol, sha256 } = (await h.index.readReceptionSettings()).protocol;
  const shown = { protocolId: protocol.protocolId, revision: protocol.revision, sha256 };
  const storage = h.index.ctx.storage;
  if (stored) {
    const entry = { revision: 1, savedAt, value: stored };
    await storage.put({ [current]: entry, [history]: entry });
  }
  const cookie = await waitingBrowser(h);
  const owner = h.object(cookie);
  const counters = { reads: 0, policies: 0, sends: 0 };
  const read = h.index.readReceptionSettings.bind(h.index);
  h.index.readReceptionSettings = async () => { counters.reads++; return read(); };
  const reject = async () => { counters.sends++; throw new Error('Unexpected model call'); };
  const proxy = { participantPolicy: reject, participantUsagePolicy: reject, participantChat: reject, participantChoices: reject,
    participantUsageChat: reject, participantUsageGeneration: reject, participantUsageChoices: reject,
    async participantUsagePolicyV3() { counters.policies++; return modelPin; },
    async participantInitialObservationPolicy() { return 'structured_outputs_v2'; } };
  const env = owner.env;
  Object.assign(env, { PARTICIPANT_TERRA_ENABLED: 'on', PARTICIPANT_TERRA_ALL_ROLES_ENABLED: 'on',
    PARTICIPANT_TERRA_PROFILE: PARTICIPANT_PRODUCTION_PROFILE, PARTICIPANT_DIALOGUE_PROFILE: envProfile,
    PARTICIPANT_TERRA_SERVICE_TIER_POLICY: tier, PARTICIPANT_AI_PROXY: proxy, AI_PROXY: { chat: reject } });
  const input = { order: 0, expectedRevision: 0, protocol: shown };
  const approve = (dialogueProfileRevision?: number) => owner.adminApproveReception({ ...input,
    ...(dialogueProfileRevision === undefined ? {} : { dialogueProfileRevision }) });
  return { h, owner, env, cookie, counters, storage, input, approve, protocol };
}

for (const [stored, env, result] of [
  [v36, v39, v36], [v39, v36, v39], ['default', v36, null], [v37, v36, null], [v38, v36, null],
  [undefined, v36, v36], [undefined, undefined, null], [undefined, v39, null], [undefined, v38, null],
] as const) {
  test('approval with stored ' + stored + ' and environment ' + env, async () => {
    const { h, cookie, counters, approve } = await setup(env, stored);
    const before = reception(h, cookie);
    if (!result) {
      await assert.rejects(approve(stored ? 1 : 0), { code: 'protocol_changed' });
      assert.deepEqual(reception(h, cookie), before);
    } else {
      const { plan } = await approve(stored ? 1 : undefined);
      assert.equal(plan.participantDialogueProfile, result);
      assert.deepEqual(plan.order, [RF, BE]);
      assert.equal(plan.schemaVersion, 'reception_plan_v3');
      assert.equal(Object.hasOwn(plan, 'preparedObservations'), false);
      assert.ok(plan.rotationMemory);
      if (result === v39) assert.deepEqual(plan.v39Pin, resolveWorkerV39({ modelPin, rotationMode, terraServiceTierPolicy: tier }).pin);
      else assert.equal(Object.hasOwn(plan, 'v39Pin'), false);
    }
    assert.deepEqual(counters, { reads: 1, policies: result ? 1 : 0, sends: 0 });
    if (!stored) assert.equal((await h.index.readReceptionSettings()).dialogueProfile, undefined);
  });
}

test('damaged current entry, unknown profile and inconsistent history do not fall back to v36', async () => {
  const { h, storage, counters, cookie, approve } = await setup(v36, v39);
  for (const [value, revision, previous] of [['unknown', 1, 'unknown'], [v39, 0, v39], [v39, 1, v36]] as const) {
    await storage.put({ [current]: { revision, value, savedAt }, [history]: { revision, value: previous, savedAt } });
    await assert.rejects(approve(1), { code: 'reception_unavailable' });
    assert.equal(reception(h, cookie).plan, null);
  }
  assert.deepEqual(counters, { reads: 3, policies: 0, sends: 0 });
});

test('missing or stale revision, protocol, order and reception number are rejected before resolution', async () => {
  const { h, owner, input, counters, cookie, approve } = await setup(v36, v39);
  for (const revision of [undefined, -1, 0, 1.5, 2, NaN]) await assert.rejects(approve(revision), { code: 'protocol_changed' });
  const args = { ...input, dialogueProfileRevision: 1 };
  await assert.rejects(owner.adminApproveReception({ ...args, expectedRevision: 1 }), { code: 'reception_conflict' });
  await assert.rejects(owner.adminApproveReception({ ...args, order: 2 }), { code: 'invalid_order' });
  for (const change of [{ revision: 2 }, { sha256: '0'.repeat(64) }, { protocolId: crypto.randomUUID() }]) {
    await assert.rejects(owner.adminApproveReception({ ...args, protocol: { ...args.protocol, ...change } }), { code: 'protocol_changed' });
  }
  for (const [key, value] of [['confirm', 'wrong'], ['participantDialogueProfile', v39], ['v39Pin', '1']]) {
    const form = await approvalFormOf(h, cookie);
    form.set(key, value);
    assert.equal((await approveWith(h, cookie, form)).status, 400);
  }
  assert.equal(reception(h, cookie).plan, null);
  assert.equal(counters.policies + counters.sends, 0);
});

test('a batch freezes successful rows, rejects stale rows and allows a fresh choice for the remainder', async () => {
  const { h, cookie, counters } = await setup(v36, v39);
  const second = await waitingBrowser(h);
  const a = await approvalFormOf(h, cookie, 1), b = await approvalFormOf(h, second);
  assert.equal((await approveWith(h, cookie, a)).status, 200);
  const frozen = reception(h, cookie);
  assert.equal(frozen.plan.participantDialogueProfile, v39);
  assert.deepEqual(frozen.plan.order, [BE, RF]);
  assert.deepEqual(await h.index.saveReceptionDialogueProfile({ expectedRevision: 1, value: v36 }), { ok: true, revision: 2 });
  const stale = await approveWith(h, second, b);
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { error: 'protocol_changed' });
  assert.equal(reception(h, second).plan, null);
  assert.equal((await approveWith(h, second, await approvalFormOf(h, second))).status, 200);
  assert.equal(reception(h, second).plan.participantDialogueProfile, v36);
  assert.deepEqual(reception(h, cookie), frozen);
  assert.equal(counters.sends, 0);
});

test('parallel approvals and cancellation serialize at the owner', async () => {
  const { approve, counters, owner, h, cookie } = await setup(v39, v39);
  const [first, stale] = await Promise.allSettled([approve(1), approve(1)]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(stale.status, 'rejected');
  assert.equal(stale.reason.code, 'reception_conflict');
  assert.equal(counters.policies, 1);
  await owner.adminCancelReception({ expectedRevision: reception(h, cookie).revision });
  assert.equal((await start(h, cookie)).status, 409);
  assert.equal(counters.sends, 0);
  assert.equal(h.inputs.length, 0);
});

test('the first snapshot survives a setting switch while policy is being read, start and cold restore', async t => {
  const { approve, counters, env, h, cookie } = await setup(v36, v39);
  const policy = env.PARTICIPANT_AI_PROXY.participantUsagePolicyV3;
  env.PARTICIPANT_AI_PROXY.participantUsagePolicyV3 = async () => {
    env.PARTICIPANT_AI_PROXY.participantUsagePolicyV3 = policy;
    assert.equal((await h.index.saveReceptionDialogueProfile({ expectedRevision: 1, value: v36 })).ok, true);
    return policy();
  };
  const { plan } = await approve(1);
  assert.equal(counters.reads, 1);
  assert.equal(plan.participantDialogueProfile, v39);
  const started = await start(h, cookie);
  assert.equal(started.status, 200);
  const { trial } = await started.json() as any;
  const recordKey = 'record:' + trial.sessionId;
  const saved = h.snapshot(cookie)[recordKey];
  assert.deepEqual(saved.assignment.source.plan, plan);
  assert.equal(saved.options.participantDialogueProfile, v39);
  assert.equal(saved.options.profileSha256, plan.v39Pin.profileSha256);
  h.object(cookie).trial?.stopForAdmin();
  h.evict();
  const cold = h.object(cookie);
  t.after(() => cold.trial?.stopForAdmin());
  const restored = await h.get('/api/state', cookie);
  assert.equal(restored.status, 200);
  assert.equal((await restored.json() as any).trial.sessionId, trial.sessionId);
  assert.deepEqual(h.snapshot(cookie)[recordKey].events, saved.events);
  assert.equal(counters.sends, 0);
});

test('a different saved hash cannot start a v39 trial', async () => {
  const { approve, h, owner, cookie, counters } = await setup(v36, v39);
  const saved = await approve(1);
  saved.plan.v39Pin = { ...saved.plan.v39Pin, profileSha256: '0'.repeat(64) };
  await owner.ctx.storage.put({ 'reception:v1': saved });
  assert.equal((await start(h, cookie)).status, 409);
  assert.equal(counters.sends, 0);
  assert.ok(!reception(h, cookie).trials.some((trial: any) => trial.recordId));
});

test('cold restore checks the complete reception plan, even when the stored v39 pins match', async () => {
  const { approve, h, owner, cookie, counters } = await setup(v36, v39);
  await approve(1);
  assert.equal((await start(h, cookie)).status, 200);
  owner.trial.stopForAdmin();
  const saved = reception(h, cookie);
  saved.plan.betweenTrials = 'questionnaire_required';
  await owner.ctx.storage.put({ 'reception:v1': saved });
  h.evict();
  const policies = counters.policies;
  assert.equal((await h.get('/api/state', cookie)).status, 409);
  assert.equal(counters.policies, policies);
  assert.equal(counters.sends, 0);
});

test('no v39 via the environment, pending reception, URL, start payload, or server configuration', async () => {
  const { h, env, cookie, counters, protocol } = await setup(v39);
  await assert.rejects(resolveParticipantConfiguration(env, protocol), { code: 'reception_unavailable' });
  const unused = await h.browser();
  for (const browser of [cookie, unused]) {
    assert.equal((await h.post('/api/start?participantDialogueProfile=' + v39, browser, { version: 2 })).status, 409);
    for (const extra of [{ participantDialogueProfile: v39 }, { v39Pin: {} }, { profile: v39 }]) {
      assert.throws(() => validateBaseStart({ version: 2, ...extra }));
      assert.throws(() => validateBaseAssignmentConfig({ ...JSON.parse(env.BASE_ASSIGNMENT_JSON), ...extra }));
      const response = await h.post('/api/start', browser, { version: 2, expectedReceptionRevision: 0, ...extra });
      assert.equal(response.status, 400);
    }
  }
  assert.equal((await h.index.saveReceptionMode({ expectedRevision: 0, value: 'off' })).ok, true);
  const config = env.BASE_ASSIGNMENT_JSON;
  env.BASE_ASSIGNMENT_JSON = JSON.stringify({ ...JSON.parse(config), participantDialogueProfile: v39 });
  assert.notEqual((await h.post('/api/start', unused, { version: 2 })).status, 200);
  env.BASE_ASSIGNMENT_JSON = config;
  assert.equal((await h.post('/api/start', unused, { version: 2 })).status, 200);
  assert.equal(h.inputs.length, 1);
  assert.equal(h.inputs[0].participantDialogueProfile, undefined);
  assert.equal(h.inputs[0].v39Pin, undefined);
  assert.equal(reception(h, cookie).plan, null);
  assert.equal(reception(h, unused), undefined);
  assert.equal(counters.policies + counters.sends, 0);
});

for (const profile of [v36, v37, v38, v39]) test('offline replay of the approved ' + profile + ' script in the session owner',
  { timeout: 15000 }, async t => {
    // Only the in-memory DO harness runs here. Exercise the runner's requests and response fixtures before workerd.
    const { h, owner, cookie, env, protocol, input } = await setup(profile, profile);
    t.after(() => owner.trial?.stopForAdmin());
    const lab = new Lab('');
    lab.request = (path, init) => owner.fetch(new Request('https://session.invalid' + path, init));
    lab.admin = (path, body) => h.admin(path, body, 'application/json');
    const proxyEnv = { RESEARCH_PROXY_TOKEN: 'synthetic-offline-approval-mock-only', UPSTREAM_API_KEY: 'synthetic-offline',
      OPENROUTER_DECISIONS_API_KEY: 'sk-or-synthetic-offline-test-only', RESEARCH_DECISIONS_ENABLED: 'true',
      DIALOGUE_MODEL: 'gpt-6-luna', VISION_MODEL: modelPin.terraModelId, MAX_COMPLETION_TOKENS: '8192',
      PARTICIPANT_MODEL_PIN_JSON: JSON.stringify({ ...modelPin, schemaVersion: 'participant_model_pin_v1', lunaModelId: 'gpt-6-luna-2026-10-01' }) };
    const send: typeof fetch = async (url, init) => {
      const r = await lab.upstream.reply(new Request(url, init));
      return new Response(await r.text(), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    };
    Object.assign(env.PARTICIPANT_AI_PROXY, {
      participantUsageChoices: (input: unknown, expected: string) => participantUsageChoices(proxyEnv, input, expected, send),
      async participantUsageGeneration(body: unknown, expected: string, request: unknown) {
        const response = await handleRequest(new Request('https://offline.invalid/v1/chat/completions', {
          method: 'POST', headers: { Authorization: 'Bearer ' + proxyEnv.RESEARCH_PROXY_TOKEN, 'Content-Type': 'application/json' },
          body: JSON.stringify(body) }), proxyEnv, send, expected, true, undefined, true, request);
        return { status: response.status, data: await response.json() };
      },
    });
    const p = new Participant(lab);
    p.cookie = cookie;
    p.number = reception(h, cookie).number;
    if (profile === v37 || profile === v38) {
      const { participant } = await resolveParticipantConfiguration(env, protocol);
      const old = await approveReception(reception(h, cookie), { ...participant, expected: input.protocol, protocol, order: 0,
        expectedRevision: 0, approvedAt: new Date().toISOString(), rotationMemory: rotationMemoryPin(), randomSeed: () => 39 });
      await owner.ctx.storage.put({ 'reception:v1': old });
      p.profile = profile;
      p.id = old.receptionId;
    } else await p.permit(profile, 0);
    await p.start(0);
    for (const step of [0, 1, 2, 3, 4]) await p.turn(step);
    await p.finish();
    await p.start(1);
    assert.equal((await p.export()).options.participantDialogueProfile, profile);
    lab.upstream.checked();
  });
