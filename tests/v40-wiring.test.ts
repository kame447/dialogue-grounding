import assert from 'node:assert/strict';
import test from 'node:test';
import { harness, savePreviousProtocol, waitingBrowser, reception, start, RF, BE } from './support/admin-worker-harness.ts';
import { V36_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { V39_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { V40_PARTICIPANT_PROFILE, V40_RUNTIME_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 as tier } from '../dialogue-model/runtime/web/terra-service-tier.ts';
import { resolveWorkerV40, matchesWorkerDialogueProfile } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { validateV40Record } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { validateReceptionPlan } from '../dialogue-model/runtime/v2/reception.ts';
import { resolveParticipantConfiguration } from '../workers/tangram-experiment/src/participant-configuration.ts';
import { selectableSetting } from '../workers/tangram-experiment/src/admin/reception-settings.ts';
import { renderTurnSheet } from '../workers/tangram-experiment/src/admin/turn-sheet.ts';
import { summarizeLatency } from '../workers/tangram-experiment/src/admin/latency.ts';
import { escapeHtml } from '../workers/tangram-experiment/src/admin/render.ts';

const pin = { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } as const;
const rotationMode = 'relative_90_180_270';
const named = '首下げた馬';

test('v40 recognizes a gap, selects a strategy and generates once across cold restore', { timeout: 15000 }, async t => {
  const f = await setup(), { h, cookie } = f;
  t.after(() => h.object(cookie).trial?.stopForAdmin());
  const proxy = f.env.PARTICIPANT_AI_PROXY;
  const generate = proxy.participantUsageGeneration.bind(proxy);
  const phases: string[] = [];
  proxy.participantUsageGeneration = async (payload: any, expected: string, service: any) => {
    phases.push(service.phase);
    if (service.phase !== 'visual_decision') return generate(payload, expected, service);
    const parts = payload.messages.filter((m: any) => typeof m.content === 'string' && m.content.startsWith('{'))
      .map((m: any) => JSON.parse(m.content));
    const selection = parts.find((part: any) => Array.isArray(part.decide));
    if (selection) {
      assert.equal(selection.decide.length, 1);
      const content = JSON.stringify({ handling: [{ id: selection.decide[0], action: 'repair_now',
        actual: 'unknown', transition: 'unknown', continueHere: 'partner_detail', benefitElsewhere: 'unknown' }],
        movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' } });
      return { status: 200, data: { model: expected, service_tier: 'priority', usage: { prompt_tokens: 30, completion_tokens: 10 },
        choices: [{ message: { content }, finish_reason: 'stop' }] } };
    }
    const result = await generate(payload, expected, service);
    const message = result.data.choices[0].message;
    const recognition = JSON.parse(message.content);
    const { quoteId, figures } = recognition.references[0];
    recognition.gaps = [{ existingIssueId: null, quoteId, figures, aspect: 'whole', gap: 'explicit',
      ownView: '先端が下向き', partnerView: '先端が上向き', discrepancy: '先端の向きが違う',
      evidence: [quoteId], status: 'open', humanLed: 'none', humanLedQuoteId: null }];
    message.content = JSON.stringify(recognition);
    return result;
  };
  await f.approve();
  const { trial } = await (await start(h, cookie)).json() as any;
  const response = await h.object(cookie).fetch(new Request('https://session.invalid/api/message', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRecordId: trial.sessionId,
      clientId: crypto.randomUUID(), text: 'そちらと違って、こちらでは先端が上向きに見えるよ。' }) }));
  assert.ok([200, 202].includes(response.status), await response.text());
  await h.object(cookie).trial.whenIdle({ signal: t.signal });
  const expected = ['visual_decision', 'visual_decision', 'generation'];
  assert.deepEqual(phases, expected);
  const trace = h.snapshot(cookie)['record:' + trial.sessionId].jevTraces.at(-1).research.visualDecision;
  assert.equal(trace.selection.status, 'ok');
  assert.deepEqual(trace.selection.reasons, ['gap']);
  h.object(cookie).trial.stopForAdmin();
  h.evict();
  const restored = await h.get('/api/state', cookie);
  assert.equal(restored.status, 200, await restored.clone().text());
  await h.object(cookie).trial.whenIdle({ signal: t.signal });
  assert.deepEqual(phases, expected);
});

async function setup(order = 0, explicit = true) {
  const h = harness();
  await savePreviousProtocol(h, { allowedOrders: [[RF, BE], [BE, RF]], rotationMode, referenceMemory: true });
  if (explicit) assert.equal((await h.index.saveReceptionDialogueProfile({ expectedRevision: 0, value: V40_PARTICIPANT_PROFILE })).ok, true);
  const cookie = await waitingBrowser(h), owner = h.object(cookie);
  const env = owner.env;
  env.PARTICIPANT_DIALOGUE_PROFILE = explicit ? V36_PARTICIPANT_PROFILE : V40_PARTICIPANT_PROFILE;
  env.PARTICIPANT_TERRA_SERVICE_TIER_POLICY = tier;
  const calls: { phase: string; payload: any; expected: string; tier: any }[] = [];
  let jevCalls = 0, figureId = '', quoteId = '', reply = '';
  Object.assign(env.PARTICIPANT_AI_PROXY, {
    async participantUsagePolicyV3() { return pin; },
    async participantUsageChoices() { jevCalls++; throw Error('v40 must not call JEV'); },
    async participantUsageGeneration(payload: any, expected: string, service: any) {
      calls.push({ phase: service?.phase, payload, expected, tier: service });
      assert.equal(expected, pin.terraModelId);
      let text: string;
      if (service?.phase === 'visual_decision') {
        const materials = payload.messages.flatMap((m: any) => {
          if (typeof m.content !== 'string' || !m.content.startsWith('{')) return [];
          return [JSON.parse(m.content)];
        });
        const material = materials.find((m: any) => m.ownFigures);
        assert.ok(material, 'the decision receives structured own-figure anchors');
        assert.ok(payload.messages.some((m: any) => Array.isArray(m.content) && m.content.some((p: any) => p.type === 'image_url')),
          'the actual metered decision request includes the own-board image');
        assert.equal(Object.hasOwn(material, 'strategy'), false);
        assert.equal(Object.hasOwn(material, 'condition'), false);
        figureId = material.ownFigures[0].id;
        quoteId = material.currentHuman.at(-1).id;
        const proposal = material.currentHuman.at(-1).text.includes(named);
        reply = proposal ? `「${named}」にしよう。\n##採用 ${quoteId} ${figureId} ${named}` : 'こちらでは先端が下向きに見える。';
        text = JSON.stringify({ target: { figures: [figureId], center: figureId, comparisonFigures: [] },
          references: [{ quoteId, role: 'target', figures: [figureId] }],
          observations: [{ figureId, shapeFacts: ['先端が下に向いている'], uncertain: [] }],
          replies: proposal ? [] : [{ quoteId, kind: 'answer' }],
          naming: proposal ? [{ kind: 'propose', quoteId, name: named, figureId, priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false }] : [],
          proposeNamesFor: [], gaps: [],
          movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null }, close: 'continue' });
      } else if (service?.phase === 'generation') text = reply;
      else if (service?.phase === 'final_submission') {
        const material = JSON.parse(payload.messages[1].content);
        text = JSON.stringify(Object.fromEntries(Object.entries(material.ownLedger).map(([id, entry]: [string, any]) => [id, entry.name ?? null])));
      }
      else assert.fail('unexpected v40 phase: ' + service?.phase);
      return { status: 200, data: { model: expected, service_tier: 'priority', usage: { prompt_tokens: 30, completion_tokens: 10 },
        choices: [{ message: { content: text }, finish_reason: 'stop' }] } };
    },
  });
  const { protocol, sha256 } = (await h.index.readReceptionSettings()).protocol;
  const approve = () => owner.adminApproveReception({ order, expectedRevision: 0, dialogueProfileRevision: explicit ? 1 : 0,
    protocol: { protocolId: protocol.protocolId, revision: protocol.revision, sha256 } });
  return { h, cookie, owner, env, approve, calls, protocol, get jevCalls() { return jevCalls; }, get figureId() { return figureId; } };
}

for (const order of [0, 1]) test('v40 explicit reception executes vision and generation, then cold-restores: order ' + order,
  { timeout: 15000 }, async t => {
    const f = await setup(order), { h, cookie, calls } = f;
    t.after(() => h.object(cookie).trial?.stopForAdmin());
    const { plan } = await f.approve();
    assert.equal(plan.participantDialogueProfile, V40_PARTICIPANT_PROFILE);
    assert.deepEqual(plan.v40Pin, resolveWorkerV40({ modelPin: pin, rotationMode, terraServiceTierPolicy: tier }).pin);
    assert.equal(Object.hasOwn(plan, 'v39Pin'), false);
    assert.match(await (await h.admin('/admin/reception-settings')).text(), new RegExp('value=\"' + V40_PARTICIPANT_PROFILE + '\"'));
    assert.deepEqual(validateReceptionPlan(structuredClone(plan)), plan);
    assert.equal(calls.length, 0, 'static initial memo and approval need no model request');
    const started = await start(h, cookie);
    assert.equal(started.status, 200, await started.clone().text());
    const { trial } = await started.json() as any;
    const key = 'record:' + trial.sessionId;
    assert.equal(h.snapshot(cookie)[key].strategy, order === 0 ? RF : BE);
    validateV40Record(h.snapshot(cookie)[key], order === 0 ? RF : BE, plan.v40Pin);
    async function send(text: string) {
      const response = await h.object(cookie).fetch(new Request('https://session.invalid/api/message', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRecordId: trial.sessionId, clientId: crypto.randomUUID(), text }) }));
      assert.ok([200, 202].includes(response.status), await response.text());
      await h.object(cookie).trial.whenIdle({ signal: t.signal });
      return h.snapshot(cookie)[key];
    }
    const first = await send(`名前は「${named}」でどう？`);
    assert.deepEqual(calls.map(c => c.phase), ['visual_decision', 'generation']);
    assert.ok(calls.every(c => c.tier.requested === 'priority' || c.tier.serviceTier === 'priority' || c.tier.policy === tier));
    assert.equal(first.options.runtimeVersion, V40_RUNTIME_VERSION);
    assert.equal(first.options.profileSha256, plan.v40Pin.profileSha256);
    assert.equal(first.v40Snapshot.profileSha256, plan.v40Pin.profileSha256);
    assert.equal(Object.hasOwn(first, 'v39Snapshot'), false);
    assert.equal(Object.hasOwn(first, 'v39Research'), false);
    assert.deepEqual(first.ownLedger[f.figureId], { status: 'agreed', name: named });
    assert.equal(first.events.at(-1).text, `「${named}」にしよう。`);
    assert.equal(first.jevTraces.at(-1).research.visualDecision.status, 'ok');
    assert.equal(matchesWorkerDialogueProfile(V40_PARTICIPANT_PROFILE, first, undefined, plan.v40Pin), true);
    assert.equal(matchesWorkerDialogueProfile(V39_PARTICIPANT_PROFILE, first, plan.v40Pin), false);
    assert.equal(matchesWorkerDialogueProfile(V40_PARTICIPANT_PROFILE, { ...first, v39Snapshot: first.v40Snapshot }, undefined, plan.v40Pin), false);
    const page = renderTurnSheet(first, summarizeLatency(first), { escape: escapeHtml, time: x => String(x) });
    assert.match(page, /v40/); assert.match(page, /画像を使う判断/);
    // A changed selector only affects future receptions. The approved plan and its runtime remain frozen.
    assert.equal((await h.index.saveReceptionDialogueProfile({ expectedRevision: 1, value: V39_PARTICIPANT_PROFILE })).ok, true);
    h.object(cookie).trial.stopForAdmin();
    h.evict();
    const restored = await h.get('/api/state', cookie);
    assert.equal(restored.status, 200, await restored.clone().text());
    assert.equal(calls.length, 2, 'cold restore does not replay completed calls');
    assert.deepEqual(reception(h, cookie).plan, plan);
    assert.deepEqual(h.snapshot(cookie)[key].events, first.events);
    const next = await send('そちらでは先端はどっち向きに見える？');
    assert.deepEqual(calls.map(c => c.phase), ['visual_decision', 'generation', 'visual_decision', 'generation']);
    assert.equal(next.events.length, 5);
    assert.equal(next.queueState.privateState.trialState.memory.issues.length, 0, 'an ordinary question is not a gap');
    assert.deepEqual(next.ownLedger[f.figureId], { status: 'agreed', name: named });
    assert.equal(f.jevCalls, 0);
    const current = h.object(cookie).trial.getState();
    const names = Object.fromEntries(current.scene.shapes.map(({ id }: any) => [id, null]));
    const submit = await h.object(cookie).fetch(new Request('https://session.invalid/api/names', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRecordId: trial.sessionId,
        expectedEventCount: current.events.length, names, confirm: true }) }));
    assert.equal(submit.status, 200, await submit.clone().text());
    await h.object(cookie).trial.whenIdle({ signal: t.signal });
    assert.equal(h.snapshot(cookie)[key].status, 'completed');
    assert.deepEqual(calls.map(c => c.phase), ['visual_decision', 'generation', 'visual_decision', 'generation', 'final_submission']);
    const second = await h.post('/api/start', cookie, { version: 2, expectedRecordId: trial.sessionId,
      expectedReceptionRevision: reception(h, cookie).revision });
    assert.equal(second.status, 200, await second.clone().text());
    const nextId = (await second.json() as any).trial.sessionId;
    const secondRecord = h.snapshot(cookie)['record:' + nextId];
    assert.equal(secondRecord.strategy, order === 0 ? BE : RF);
    assert.equal(secondRecord.options.participantDialogueProfile, V40_PARTICIPANT_PROFILE);
    assert.deepEqual(secondRecord.assignment.source.plan, plan);
    assert.equal(calls.length, 5, 'the next trial still uses static initial observation');
    assert.equal(f.jevCalls, 0);
  });

test('v40 cannot be enabled by an environment default or by exchanging a v39 pin/header', async t => {
  const implicit = await setup(0, false);
  await assert.rejects(implicit.approve(), { code: 'protocol_changed' });
  await assert.rejects(resolveParticipantConfiguration(implicit.env, implicit.protocol), { code: 'reception_unavailable' });
  assert.equal(selectableSetting(undefined, V40_PARTICIPANT_PROFILE), null);
  assert.equal(implicit.calls.length, 0);
  const f = await setup();
  t.after(() => f.h.object(f.cookie).trial?.stopForAdmin());
  const approved = await f.approve(), plan = approved.plan;
  for (const mutation of [
    { ...plan, v40Pin: undefined },
    { ...plan, v40Pin: { ...plan.v40Pin, version: 'v39_pin_v1' } },
    { ...plan, v39Pin: plan.v40Pin },
    { ...plan, participantDialogueProfile: V39_PARTICIPANT_PROFILE },
  ]) assert.throws(() => validateReceptionPlan(mutation));
  approved.plan.v40Pin = { ...plan.v40Pin, profileSha256: '0'.repeat(64) };
  await f.owner.ctx.storage.put({ 'reception:v1': approved });
  assert.equal((await start(f.h, f.cookie)).status, 409);
  assert.equal(f.calls.length, 0);
  assert.equal(f.jevCalls, 0);
});
