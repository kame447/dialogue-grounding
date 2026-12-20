import assert from 'node:assert/strict';
import test from 'node:test';
import { harness, savePreviousProtocol, waitingBrowser, reception, start, RF, BE } from './support/admin-worker-harness.ts';
import { V36_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { V39_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { V40_PARTICIPANT_PROFILE, V42_PARTICIPANT_PROFILE, V42_RUNTIME_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 as tier } from '../dialogue-model/runtime/web/terra-service-tier.ts';
import { resolveWorkerV39, resolveWorkerV40, resolveWorkerV42, matchesWorkerDialogueProfile } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { validateV42Record } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { validateReceptionPlan, validateReceptionProtocolV2 } from '../dialogue-model/runtime/v2/reception.ts';
import { resolveParticipantConfiguration } from '../workers/tangram-experiment/src/participant-configuration.ts';
import { selectableSetting } from '../workers/tangram-experiment/src/admin/reception-settings.ts';
import { renderTurnSheet } from '../workers/tangram-experiment/src/admin/turn-sheet.ts';
import { summarizeLatency } from '../workers/tangram-experiment/src/admin/latency.ts';
import { escapeHtml } from '../workers/tangram-experiment/src/admin/render.ts';

const pin = { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } as const;
const rotationMode = 'relative_90_180_270';
const named = '首下げた馬';

test('adding v42 preserves the v39 and v40 Worker pins', () => {
  const input = { modelPin: pin, rotationMode, terraServiceTierPolicy: tier } as const;
  assert.deepEqual(resolveWorkerV39(input).pin, { version: 'v39_pin_v1',
    profileSha256: 'ac4bea4a3a0659c449c61d262e402e3f24533b2fe11fcd281257304caaafadb3' });
  assert.deepEqual(resolveWorkerV40(input).pin, { version: 'v40_pin_v1',
    profileSha256: '3aec4cc90b01f08aea601363f95b50668fe0a3578eed5fcd959d99138dbed54a' });
});

test('v42 recognizes a gap, selects a strategy and reuses all three decisions after cold restore', { timeout: 15000 }, async t => {
  const f = await setup(), { h, cookie } = f;
  t.after(() => h.object(cookie).trial?.stopForAdmin());
  const proxy = f.env.PARTICIPANT_AI_PROXY;
  const generate = proxy.participantUsageGeneration.bind(proxy);
  const phases: string[] = [];
  let beforeGeneration: ReturnType<typeof h.snapshot> | undefined;
  // A first finds this gap now, so B has no earlier recognition to compare with.
  const evaluation = { progress: 'partial', transition: 'not_applicable', partnerContinuation: 'unknown',
    continuation: 'medium', benefitElsewhere: 'low', namingImpact: 'hindered' };
  proxy.participantUsageGeneration = async (payload: any, expected: string, service: any) => {
    phases.push(service.phase);
    if (service.phase === 'generation') beforeGeneration ??= h.snapshot(cookie);
    if (service.phase !== 'visual_decision') return generate(payload, expected, service);
    const parts = payload.messages.filter((m: any) => typeof m.content === 'string' && m.content.startsWith('{'))
      .map((m: any) => JSON.parse(m.content));
    const assessment = parts.find((part: any) => Array.isArray(part.evaluate));
    if (assessment && !parts.some((part: any) => Array.isArray(part.decide))) {
      assert.equal(assessment.evaluate.length, 1);
      const content = JSON.stringify({ evaluations: [{ id: assessment.evaluate[0], ...evaluation }] });
      return { status: 200, data: { model: expected, service_tier: 'priority', usage: { prompt_tokens: 30, completion_tokens: 10 },
        choices: [{ message: { content }, finish_reason: 'stop' }] } };
    }
    const selection = parts.find((part: any) => Array.isArray(part.decide));
    if (selection) {
      assert.equal(selection.decide.length, 1);
      assert.deepEqual(selection.evaluations, [{ id: selection.decide[0], ...evaluation }]);
      const content = JSON.stringify({ handling: [{ id: selection.decide[0], action: 'repair_now' }],
        movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' } });
      return { status: 200, data: { model: expected, service_tier: 'priority', usage: { prompt_tokens: 30, completion_tokens: 10 },
        choices: [{ message: { content }, finish_reason: 'stop' }] } };
    }
    const result = await generate(payload, expected, service);
    const message = result.data.choices[0].message;
    const recognition = JSON.parse(message.content);
    const { quoteId, figures } = recognition.references[0];
    recognition.gaps = [{ existingIssueId: null, point: '先端の向きの捉え方は同じか', quoteId, figures, aspect: 'whole', gap: 'explicit',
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
  const expected = ['visual_decision', 'visual_decision', 'visual_decision', 'generation'];
  assert.deepEqual(phases, expected);
  const trace = h.snapshot(cookie)['record:' + trial.sessionId].jevTraces.at(-1).research.visualDecision;
  assert.equal(trace.version, 'terra_v42_recognition_v1');
  assert.equal(trace.evaluation.version, 'terra_v42_evaluation_v1');
  assert.equal(trace.selection.version, 'terra_v42_selection_v1');
  assert.equal(trace.evaluation.status, 'ok');
  assert.deepEqual(trace.evaluation.evaluations, [{ id: trace.selection.decide[0], ...evaluation }]);
  assert.equal(trace.selection.status, 'ok');
  assert.deepEqual(trace.selection.reasons, ['gap']);
  h.object(cookie).trial.stopForAdmin();
  h.evict();
  const restored = await h.get('/api/state', cookie);
  assert.equal(restored.status, 200, await restored.clone().text());
  await h.object(cookie).trial.whenIdle({ signal: t.signal });
  assert.deepEqual(phases, expected);

  // Recreate the durable state at the first generation request, before publication.
  assert.ok(beforeGeneration);
  const key = 'record:' + trial.sessionId;
  assert.equal(Object.keys(beforeGeneration[key].queueState.privateState.inFlightTurn.visualCalls).length, 3);
  h.object(cookie).trial.stopForAdmin();
  await h.object(cookie).ctx.storage.put(beforeGeneration);
  h.evict();
  const resumed = await h.get('/api/state', cookie);
  assert.equal(resumed.status, 200, await resumed.clone().text());
  // The harness stores waitUntil promises, but Node 22 can exit before the unref'ed recovery timer fires.
  const keepAlive = setTimeout(() => {}, 16_000);
  try { await h.object(cookie).trial.whenIdle({ signal: t.signal }); }
  finally { clearTimeout(keepAlive); }
  assert.deepEqual(phases, [...expected, 'generation']);
  assert.deepEqual(h.snapshot(cookie)[key].jevTraces.at(-1).research.visualDecision.evaluation, trace.evaluation);
});

async function setup(order = 0, explicit = true) {
  const h = harness();
  await savePreviousProtocol(h, { allowedOrders: [[RF, BE], [BE, RF]], rotationMode, referenceMemory: true });
  if (explicit) assert.equal((await h.index.saveReceptionDialogueProfile({ expectedRevision: 0, value: V42_PARTICIPANT_PROFILE })).ok, true);
  const cookie = await waitingBrowser(h), owner = h.object(cookie);
  const env = owner.env;
  env.PARTICIPANT_DIALOGUE_PROFILE = explicit ? V36_PARTICIPANT_PROFILE : V42_PARTICIPANT_PROFILE;
  env.PARTICIPANT_TERRA_SERVICE_TIER_POLICY = tier;
  const calls: { phase: string; payload: any; expected: string; tier: any }[] = [];
  let jevCalls = 0, figureId = '', quoteId = '', reply = '';
  Object.assign(env.PARTICIPANT_AI_PROXY, {
    async participantUsagePolicyV3() { return pin; },
    async participantUsageChoices() { jevCalls++; throw Error('v42 must not call JEV'); },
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
          movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null },
          initiative: { lead: 'human', quoteIds: [quoteId] }, close: 'continue' });
      } else if (service?.phase === 'generation') text = reply;
      else if (service?.phase === 'final_submission') {
        const material = JSON.parse(payload.messages[1].content);
        text = JSON.stringify(Object.fromEntries(Object.entries(material.ownLedger).map(([id, entry]: [string, any]) => [id, entry.name ?? null])));
      }
      else assert.fail('unexpected v42 phase: ' + service?.phase);
      return { status: 200, data: { model: expected, service_tier: 'priority', usage: { prompt_tokens: 30, completion_tokens: 10 },
        choices: [{ message: { content: text }, finish_reason: 'stop' }] } };
    },
  });
  const { protocol, sha256 } = (await h.index.readReceptionSettings()).protocol;
  const approve = () => owner.adminApproveReception({ order, expectedRevision: 0, dialogueProfileRevision: explicit ? 1 : 0,
    protocol: { protocolId: protocol.protocolId, revision: protocol.revision, sha256 } });
  return { h, cookie, owner, env, approve, calls, protocol, get jevCalls() { return jevCalls; }, get figureId() { return figureId; } };
}

for (const order of [0, 1]) test('v42 explicit reception executes vision and generation, then cold-restores: order ' + order,
  { timeout: 15000 }, async t => {
    const f = await setup(order), { h, cookie, calls } = f;
    t.after(() => h.object(cookie).trial?.stopForAdmin());
    const { plan } = await f.approve();
    assert.equal(plan.participantDialogueProfile, V42_PARTICIPANT_PROFILE);
    assert.deepEqual(plan.v42Pin, resolveWorkerV42({ modelPin: pin, rotationMode, terraServiceTierPolicy: tier }).pin);
    assert.equal(Object.hasOwn(plan, 'v39Pin'), false);
    assert.equal(Object.hasOwn(plan, 'v40Pin'), false);
    assert.match(await (await h.admin('/admin/reception-settings')).text(), new RegExp('value=\"' + V42_PARTICIPANT_PROFILE + '\"'));
    assert.deepEqual(validateReceptionPlan(structuredClone(plan)), plan);
    assert.equal(calls.length, 0, 'static initial memo and approval need no model request');
    const started = await start(h, cookie);
    assert.equal(started.status, 200, await started.clone().text());
    const { trial } = await started.json() as any;
    const key = 'record:' + trial.sessionId;
    assert.equal(h.snapshot(cookie)[key].strategy, order === 0 ? RF : BE);
    validateV42Record(h.snapshot(cookie)[key], order === 0 ? RF : BE, plan.v42Pin);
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
    assert.equal(first.options.runtimeVersion, V42_RUNTIME_VERSION);
    assert.equal(first.options.profileSha256, plan.v42Pin.profileSha256);
    assert.equal(first.v42Snapshot.profileSha256, plan.v42Pin.profileSha256);
    assert.equal(Object.hasOwn(first, 'v39Snapshot'), false);
    assert.equal(Object.hasOwn(first, 'v39Research'), false);
    assert.deepEqual(first.ownLedger[f.figureId], { status: 'agreed', name: named });
    assert.equal(first.events.at(-1).text, `「${named}」にしよう。`);
    assert.equal(first.jevTraces.at(-1).research.visualDecision.status, 'ok');
    assert.equal(matchesWorkerDialogueProfile(V42_PARTICIPANT_PROFILE, first, undefined, undefined, plan.v42Pin), true);
    assert.equal(matchesWorkerDialogueProfile(V39_PARTICIPANT_PROFILE, first, plan.v42Pin), false);
    assert.equal(matchesWorkerDialogueProfile(V42_PARTICIPANT_PROFILE, { ...first, v39Snapshot: first.v42Snapshot }, undefined, undefined, plan.v42Pin), false);
    assert.equal(matchesWorkerDialogueProfile(V40_PARTICIPANT_PROFILE, first, undefined, plan.v42Pin), false);
    assert.equal(matchesWorkerDialogueProfile(V42_PARTICIPANT_PROFILE, { ...first, v40Snapshot: first.v42Snapshot },
      undefined, undefined, plan.v42Pin), false);
    const page = renderTurnSheet(first, summarizeLatency(first), { escape: escapeHtml, time: x => String(x) });
    assert.match(page, /v42/); assert.match(page, /画像を使う判断/);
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
    assert.equal(secondRecord.options.participantDialogueProfile, V42_PARTICIPANT_PROFILE);
    assert.deepEqual(secondRecord.assignment.source.plan, plan);
    assert.equal(calls.length, 5, 'the next trial still uses static initial observation');
    assert.equal(f.jevCalls, 0);
  });

test('v42 cannot be enabled by an environment default or by exchanging a v39 pin/header', async t => {
  const implicit = await setup(0, false);
  await assert.rejects(implicit.approve(), { code: 'protocol_changed' });
  await assert.rejects(resolveParticipantConfiguration(implicit.env, implicit.protocol), { code: 'reception_unavailable' });
  assert.equal(selectableSetting(undefined, V42_PARTICIPANT_PROFILE), null);
  const { figureSelection, figureSetPolicy, ...common } = implicit.protocol;
  const oldProtocol = validateReceptionProtocolV2({ ...common, schemaVersion: 'reception_protocol_v2' });
  await assert.rejects(resolveParticipantConfiguration(implicit.env, oldProtocol, V42_PARTICIPANT_PROFILE),
    { code: 'reception_unavailable' });
  assert.equal(implicit.calls.length, 0);
  const f = await setup();
  t.after(() => f.h.object(f.cookie).trial?.stopForAdmin());
  const approved = await f.approve(), plan = approved.plan;
  for (const mutation of [
    { ...plan, v42Pin: undefined },
    { ...plan, v42Pin: { ...plan.v42Pin, version: 'v39_pin_v1' } },
    { ...plan, v39Pin: plan.v42Pin },
    { ...plan, v40Pin: plan.v42Pin },
    { ...plan, participantDialogueProfile: V40_PARTICIPANT_PROFILE },
    { ...plan, participantDialogueProfile: V39_PARTICIPANT_PROFILE },
  ]) assert.throws(() => validateReceptionPlan(mutation));
  approved.plan.v42Pin = { ...plan.v42Pin, profileSha256: '0'.repeat(64) };
  await f.owner.ctx.storage.put({ 'reception:v1': approved });
  assert.equal((await start(f.h, f.cookie)).status, 409);
  assert.equal(f.calls.length, 0);
  assert.equal(f.jevCalls, 0);
});
