import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { harness, savePreviousProtocol, waitingBrowser, reception, start, RF, BE } from './support/admin-worker-harness.ts';
import { V36_PARTICIPANT_PROFILE, V38_RUNTIME_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { V42_PARTICIPANT_PROFILE as v42, V42_RUNTIME_VERSION, V42_RECOGNITION_VERSION,
  V43_PARTICIPANT_PROFILE as v43, V43_RUNTIME_VERSION, V43_GENERATION_VERSION, V43_RECOGNITION_VERSION,
  V42_EVALUATION_VERSION, V42_SELECTION_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { V42_AGREED_INSTRUCTIONS, V42_EVALUATION_INSTRUCTIONS, V42_PARTICIPANT_INSTRUCTIONS,
  V42_RECOGNITION_INSTRUCTIONS, V42_SELECTION_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';
import { V43_NAMING_RESTRICTION_LINES, V43_RECOGNITION_INSTRUCTIONS, V43_RECOGNITION_SHAPE,
  V43_REPAIR_DIRECTIVES } from '../dialogue-model/runtime/jev-strategy-trial/v43-instructions.ts';
import { candidateExtractionProfileHash } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { createV42TurnRuntime, createV43TurnRuntime, validateV43Record } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { validateReceptionPlan, validateReceptionProtocolV2 } from '../dialogue-model/runtime/v2/reception.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 as tier } from '../dialogue-model/runtime/web/terra-service-tier.ts';
import { resolveWorkerV42, resolveWorkerV43, matchesWorkerDialogueProfile } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { resolveParticipantConfiguration } from '../workers/tangram-experiment/src/participant-configuration.ts';
import { PreparedObservationCoordinator } from '../workers/tangram-experiment/src/prepared-observation-coordinator.ts';
import { selectableSetting } from '../workers/tangram-experiment/src/admin/reception-settings.ts';
import { renderTurnSheet } from '../workers/tangram-experiment/src/admin/turn-sheet.ts';
import { summarizeLatency } from '../workers/tangram-experiment/src/admin/latency.ts';
import { escapeHtml } from '../workers/tangram-experiment/src/admin/render.ts';

const input = {
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' },
  rotationMode: 'relative_90_180_270', terraServiceTierPolicy: tier,
} as const;
const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const gapText = '同じ図形だね。細い先端はそちらと違って上向きに見えるよ。';
const name = '首を下げた馬';
const settledText = 'これは「' + name + '」で決まり。';
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' };

test('v43 pins all staged instructions and both repair and naming branches, leaving the v42 pin unchanged', () => {
  const legacy = resolveWorkerV42(input);
  assert.deepEqual(legacy.pin, { version: 'v42_pin_v1', profileSha256: '6144793ba26ce3776c17935d5f6c14a95fa157ff2c64308c0058d9cc4093a57d' });
  assert.equal(legacy.manifest.manipulationScope, 'p3_p4');
  const resolved = resolveWorkerV43(input);
  const { base, manifest, seed, spec, pin } = resolved;
  assert.equal(manifest.participantProfile, 'participant_dialogue_v43_p5_intervention');
  assert.equal(manifest.runtimeVersion, 'dialogue_v43_p5_intervention_v1');
  assert.equal(manifest.generationVersion, 'terra_generation_v43_p5_intervention_v1');
  assert.equal(manifest.decisionVersion, 'terra_v43_recognition_v1');
  assert.equal(manifest.manipulationScope, 'p3_p4_p5');
  assert.ok(V43_RECOGNITION_INSTRUCTIONS.includes(JSON.stringify(V43_RECOGNITION_SHAPE)));
  assert.equal(manifest.decisionInstructionsSha256,
    researchHash([V43_RECOGNITION_INSTRUCTIONS, V42_EVALUATION_INSTRUCTIONS, V42_SELECTION_INSTRUCTIONS]));
  assert.equal(manifest.recognitionInstructionsSha256, digest(V43_RECOGNITION_INSTRUCTIONS));
  assert.equal(manifest.evaluationInstructionsSha256, digest(V42_EVALUATION_INSTRUCTIONS));
  assert.equal(manifest.selectionInstructionsSha256, digest(V42_SELECTION_INSTRUCTIONS));
  assert.equal(manifest.generationInstructionsSha256, digest(V42_PARTICIPANT_INSTRUCTIONS));
  assert.equal(manifest.agreedInstructionsSha256, digest(V42_AGREED_INSTRUCTIONS));
  const { explicit, suspected } = V43_REPAIR_DIRECTIVES;
  const { common, repair, partner } = V43_NAMING_RESTRICTION_LINES;
  for (const line of [explicit, suspected, common, repair, partner]) assert.ok(line.trim());
  assert.equal(manifest.repairInstructionsSha256, researchHash({ explicit, suspected }));
  assert.equal(manifest.namingRestrictionInstructionsSha256, researchHash({ common, repair, partner }));
  assert.equal(seed, researchHash({ base, manifest }));
  assert.deepEqual(pin, { version: 'v43_pin_v1', profileSha256: candidateExtractionProfileHash(seed, spec) });
  assert.notEqual(pin.profileSha256, legacy.pin.profileSha256);
  // Neither constructor may select the other profile, even with a valid resolved input.
  assert.throws(() => createV42TurnRuntime({ resolved } as never), { code: 'invalid_state' });
  assert.throws(() => createV43TurnRuntime({ resolved: legacy } as never), { code: 'invalid_state' });
});

async function setup(t: TestContext, profile: typeof v43 | typeof v42 | null = v43) {
  const h = harness();
  await savePreviousProtocol(h, { allowedOrders: [[RF, BE]], seedPolicy: 'shared', rotationMode: input.rotationMode });
  if (profile) assert.equal((await h.index.saveReceptionDialogueProfile({ expectedRevision: 0, value: profile })).ok, true);
  const cookie = await waitingBrowser(h);
  t.after(() => h.object(cookie).trial?.stopForAdmin());
  const owner = h.object(cookie), env = owner.env;
  env.PARTICIPANT_TERRA_SERVICE_TIER_POLICY = tier;
  const { protocol, sha256 } = (await h.index.readReceptionSettings()).protocol;
  const approve = () => owner.adminApproveReception({ order: 0, expectedRevision: 0, dialogueProfileRevision: profile ? 1 : 0,
    protocol: { protocolId: protocol.protocolId, revision: protocol.revision, sha256 } });
  const calls: { phase: string; hash: string; instructionsHash: string }[] = [];
  let figureId = '', quoteId = '', reply = '';
  let beforeD: ReturnType<typeof h.snapshot> | undefined;
  env.PARTICIPANT_AI_PROXY.participantUsageGeneration = async (payload: any, expected: string, service: { phase: string }) => {
    assert.equal(expected, input.modelPin.terraModelId);
    const { phase } = service;
    const { messages } = payload;
    calls.push({ phase, hash: digest(JSON.stringify(payload)), instructionsHash: digest(messages[0].content) });
    let content: string;
    if (phase === 'visual_decision') {
      const material = JSON.parse(messages.find((m: any) => typeof m.content === 'string' && m.content.startsWith('{')).content);
      if (material.decide) {
        content = JSON.stringify({ handling: [{ id: material.decide[0], action: 'practical' }], movement: stay });
      } else if (material.evaluate) {
        content = JSON.stringify({ evaluations: [{ id: material.evaluate[0], progress: 'partial', transition: 'not_applicable',
          partnerContinuation: 'unknown', continuation: 'medium', benefitElsewhere: 'low', namingImpact: 'can_proceed' }] });
      } else {
        figureId = material.ownFigures[0].id;
        const current = material.currentHuman.at(-1);
        quoteId = current.id;
        const figures = [figureId], settled = current.text === settledText;
        reply = settled ? '「' + name + '」にしよう。\n##採用 ' + quoteId + ' ' + figureId + ' ' + name : 'こちらでは先端が下向きに見えるよ。';
        content = JSON.stringify({
          target: { figures, center: figureId, comparisonFigures: [] }, references: [{ quoteId, role: 'target', figures }],
          observations: [{ figureId, shapeFacts: ['先端が下向き'], uncertain: [] }], replies: [],
          naming: settled ? [{ kind: 'propose', quoteId, name, figureId, priorQuoteId: null, handling: 'adopt',
            mode: 'full', correctReferent: false, judgmentRight: 'human_settled' }] : [],
          proposeNamesFor: figures, parentCoverage: [],
          gaps: settled ? [] : [{ existingIssueId: null, point: '先端の向きの捉え方は同じか', quoteId, figures, correctReferent: false,
            aspect: 'orientation', gap: 'explicit', ownView: '先端が下向き', partnerView: '先端が上向き', discrepancy: '先端の向きが違う',
            evidence: [quoteId], status: 'open', humanLed: 'none', humanLedQuoteId: null, ...(profile === v43 && { judgmentRight: null }) }],
          movement: { ...stay, quoteId: null }, initiative: { lead: 'human', quoteIds: [quoteId] },
          work: { figureId, quoteId }, close: 'continue',
        });
      }
    } else if (phase === 'generation') {
      beforeD ??= h.snapshot(cookie);
      content = reply;
    } else {
      assert.equal(phase, 'final_submission');
      const { ownLedger } = JSON.parse(messages[1].content);
      content = JSON.stringify(Object.fromEntries(Object.entries(ownLedger).map(([id, entry]: [string, any]) => [id, entry.name ?? null])));
    }
    return { status: 200, data: { model: expected, service_tier: 'priority', usage: { prompt_tokens: 30, completion_tokens: 10 },
      choices: [{ message: { content }, finish_reason: 'stop' }] } };
  };
  async function send(id: string, text: string) {
    const result = await h.object(cookie).fetch(new Request('https://session.invalid/api/message', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRecordId: id, clientId: crypto.randomUUID(), text }) }));
    assert.ok([200, 202].includes(result.status), await result.text());
    await h.object(cookie).trial.whenIdle({ signal: t.signal });
    const record = h.snapshot(cookie)['record:' + id];
    assert.equal(record.jevTraces.at(-1).status, 'committed');
    return record;
  }
  async function restore(snapshot?: ReturnType<typeof h.snapshot>) {
    h.object(cookie).trial.stopForAdmin();
    if (snapshot) await h.object(cookie).ctx.storage.put(snapshot);
    h.evict();
    const result = await h.get('/api/state', cookie);
    assert.equal(result.status, 200, await result.clone().text());
    // A resumed generation can be scheduled on an unref'ed recovery timer.
    const keepAlive = setTimeout(() => {}, 16_000);
    try { await h.object(cookie).trial.whenIdle({ signal: t.signal }); }
    finally { clearTimeout(keepAlive); }
  }
  return { h, cookie, owner, env, protocol, approve, calls, send, restore,
    get figureId() { return figureId; }, get quoteId() { return quoteId; }, get beforeD() { return beforeD; } };
}

test('v43 skips the prepared-observation pool before its model policy lookup', async t => {
  const { h, env, owner } = await setup(t);
  let policies = 0;
  env.PARTICIPANT_AI_PROXY.participantUsagePolicyV3 = async () => { policies++; return input.modelPin; };
  const stock = new PreparedObservationCoordinator({ storage: owner.ctx.storage, env,
    readSettings: () => h.index.readReceptionSettings(), async setAlarm() { assert.fail('unexpected stock alarm'); } });
  const status = await stock.status();
  assert.equal(status.supported, false);
  assert.equal(status.errorCode, null);
  assert.deepEqual(status.orders, []);
  assert.equal(policies, 0);
});

test('v43 requires explicit v3 selection and refuses missing, exchanged or stale pins before starting', async t => {
  const implicit = await setup(t, null);
  assert.deepEqual(selectableSetting(undefined, implicit.env.PARTICIPANT_DIALOGUE_PROFILE), { value: V36_PARTICIPANT_PROFILE, revision: 0 });
  implicit.env.PARTICIPANT_DIALOGUE_PROFILE = v43;
  assert.equal(selectableSetting(undefined, v43), null);
  await assert.rejects(implicit.approve(), { code: 'protocol_changed' });
  await assert.rejects(resolveParticipantConfiguration(implicit.env, implicit.protocol), { code: 'reception_unavailable' });
  const { figureSelection, figureSetPolicy, ...common } = implicit.protocol;
  const old = validateReceptionProtocolV2({ ...common, schemaVersion: 'reception_protocol_v2' });
  await assert.rejects(resolveParticipantConfiguration(implicit.env, old, v43), { code: 'reception_unavailable' });
  assert.equal(implicit.calls.length, 0);

  const f = await setup(t), approved = await f.approve();
  const { v43Pin, ...rest } = approved.plan;
  const v42Pin = resolveWorkerV42(input).pin;
  for (const mutation of [rest, { ...rest, v43Pin: v42Pin }, { ...rest, v43Pin: { ...v43Pin, profileSha256: 'x' } },
    { ...rest, v43Pin, v42Pin }, { ...rest, v43Pin, participantDialogueProfile: v42 }, { ...rest, v43Pin, v39Pin: v43Pin },
    { ...rest, v43Pin, v40Pin: v43Pin }, { ...rest, v43Pin, manipulationScope: 'p3_p4' }]) {
    assert.throws(() => validateReceptionPlan(mutation));
  }
  approved.plan.v43Pin = { ...v43Pin, profileSha256: '0'.repeat(64) };
  await f.owner.ctx.storage.put({ 'reception:v1': approved });
  assert.equal((await start(f.h, f.cookie)).status, 409);
  assert.equal(f.calls.length, 0);
});

test('v43 keeps the approved profile across both conditions, saves the projected trace and restores committed naming',
  { timeout: 20_000 }, async t => {
    const f = await setup(t), { h, cookie, calls } = f;
    const settings = await (await h.admin('/admin/reception-settings')).text();
    assert.ok(settings.includes('value="' + v42 + '"') && settings.includes('value="' + v43 + '"'));
    const { plan } = await f.approve();
    assert.deepEqual(validateReceptionPlan(structuredClone(plan)), plan);
    assert.equal(plan.participantDialogueProfile, v43);
    assert.deepEqual(plan.v43Pin, resolveWorkerV43(input).pin);
    assert.ok(plan.rotationMemory);
    for (const key of ['preparedObservations', 'v39Pin', 'v40Pin', 'v42Pin', 'manipulationScope']) assert.ok(!Object.hasOwn(plan, key));
    // Even a change before the first start affects only later receptions.
    assert.equal((await h.index.saveReceptionDialogueProfile({ expectedRevision: 1, value: v42 })).ok, true);
    let started = await start(h, cookie);
    assert.equal(calls.length, 0);
    let firstRequests: string[] | undefined, secondRecognition: string | undefined;
    for (const strategy of [RF, BE]) {
      assert.equal(started.status, 200, await started.clone().text());
      const id = ((await started.json()) as any).trial.sessionId;
      const key = 'record:' + id;
      const initial = h.snapshot(cookie)[key];
      assert.equal(initial.strategy, strategy);
      assert.deepEqual(initial.assignment.source.plan, plan);
      assert.equal(initial.options.participantDialogueProfile, v43);
      assert.equal(initial.options.runtimeVersion, V43_RUNTIME_VERSION);
      assert.equal(initial.options.generationVersion, V43_GENERATION_VERSION);
      assert.equal(initial.options.profileSha256, plan.v43Pin.profileSha256);
      assert.equal(initial.v43Snapshot.profileSha256, plan.v43Pin.profileSha256);
      for (const field of ['v39Snapshot', 'v39Research', 'v40Snapshot', 'v42Snapshot']) assert.ok(!Object.hasOwn(initial, field));
      validateV43Record(initial, strategy, plan.v43Pin);
      const offset: number = calls.length;
      const first = await f.send(id, gapText);
      const requests = calls.slice(offset);
      assert.deepEqual(requests.map(c => c.phase), ['visual_decision', 'visual_decision', 'visual_decision', 'generation']);
      assert.deepEqual(requests.map(c => c.instructionsHash), [V43_RECOGNITION_INSTRUCTIONS, V42_EVALUATION_INSTRUCTIONS,
        V42_SELECTION_INSTRUCTIONS, V42_PARTICIPANT_INSTRUCTIONS].map(digest));
      const hashes = requests.map(c => c.hash);
      if (!firstRequests) firstRequests = hashes;
      else {
        assert.deepEqual(hashes.slice(0, 3), firstRequests.slice(0, 3), 'identical A/B/C bytes on the same board and public history');
        assert.notEqual(hashes[3], firstRequests[3]);
      }
      const trace = first.jevTraces.at(-1);
      const { visualDecision, plan: planned, execution } = trace.research;
      const issueId = visualDecision.gaps[0].issueId;
      const { figureId } = f;
      assert.equal(trace.version, V38_RUNTIME_VERSION);
      assert.equal(trace.visualRuntimeVersion, V43_RUNTIME_VERSION);
      assert.equal(visualDecision.version, V43_RECOGNITION_VERSION);
      assert.equal(visualDecision.evaluation.version, V42_EVALUATION_VERSION);
      assert.equal(visualDecision.selection.version, V42_SELECTION_VERSION);
      assert.equal(visualDecision.selection.status, 'ok');
      assert.equal(planned.issues[0].action.kind, 'practical');
      assert.equal(planned.issues[0].action.origin.kind, 'ai');
      assert.deepEqual(planned.naming, [{ kind: 'may_propose', figureId }]);
      assert.deepEqual(trace.openGapFigures, [{ figureId, issueIds: [issueId] }]);
      assert.deepEqual(trace.naming, execution.naming);
      assert.equal(execution.issues[0].action.kind, strategy === RF ? 'repair_now' : 'practical');
      if (strategy === RF) {
        assert.deepEqual(trace.planIssues, [{ id: issueId, action: 'repair_now' }]);
        assert.deepEqual(trace.intervention, [{ issueId, from: 'practical', to: 'repair_now', dependency: 'issue' }]);
        assert.deepEqual(trace.naming, []);
        assert.deepEqual(execution.namingRestricted, [{ figureId, blockedBy: [issueId], operations: [{ from: 'may_propose' }], repairAdded: [] }]);
      } else {
        assert.deepEqual(trace.planIssues, [{ id: issueId, action: 'practical', origin: 'ai' }]);
        assert.deepEqual(trace.intervention, []);
        assert.deepEqual(trace.naming, planned.naming);
        assert.equal(execution.namingRestricted, undefined);
      }
      assert.equal(matchesWorkerDialogueProfile(v43, first, undefined, undefined, undefined, plan.v43Pin), true);
      const legacyPin = resolveWorkerV42(input).pin;
      assert.equal(matchesWorkerDialogueProfile(v42, first, undefined, undefined, legacyPin), false);
      assert.equal(matchesWorkerDialogueProfile(v43, first, undefined, undefined, legacyPin, plan.v43Pin), false);
      for (const mutation of [{ v42Snapshot: first.v43Snapshot }, { v39Research: {} },
        { v43Snapshot: { ...first.v43Snapshot, profileSha256: legacyPin.profileSha256 } },
        { options: { ...first.options, runtimeVersion: V42_RUNTIME_VERSION } }]) {
        assert.equal(matchesWorkerDialogueProfile(v43, { ...first, ...mutation }, undefined, undefined, undefined, plan.v43Pin), false);
      }
      const page = renderTurnSheet(first, summarizeLatency(first), { escape: escapeHtml, time: value => String(value) });
      assert.match(page, /v43/u);
      assert.match(page, /画像を使う判断/u);
      assert.match(page, /段階型の判断/u);
      const issue = first.queueState.privateState.trialState.memory.issues[0];
      assert.equal(issue.latestRecognition.gap, 'explicit');
      assert.equal(Object.hasOwn(issue.latestRecognition, 'judgmentRight'), false);
      await f.restore();
      assert.equal(calls.length, offset + 4);
      assert.deepEqual(h.snapshot(cookie)[key].jevTraces, first.jevTraces);

      const second = await f.send(id, settledText);
      assert.deepEqual(calls.slice(offset + 4).map(c => c.phase), ['visual_decision', 'generation']);
      // Both first replies had identical public text. A omits the earlier strategy, and B/C are skipped.
      if (secondRecognition === undefined) secondRecognition = calls[offset + 4].hash;
      else assert.equal(calls[offset + 4].hash, secondRecognition);
      const settled = second.jevTraces.at(-1);
      assert.deepEqual(settled.openGapFigures, trace.openGapFigures);
      assert.equal(settled.research.visualDecision.naming[0].judgmentRight, 'human_settled');
      assert.equal(settled.naming[0].judgmentRight, 'human_settled');
      assert.deepEqual(settled.research.execution.naming, settled.naming);
      assert.deepEqual(settled.publication.humanSettledNaming,
        [{ figureId, name, quoteId: f.quoteId, via: 'adopt_human_proposal', openGapIssueIds: [issueId] }]);
      assert.deepEqual(second.ownLedger[figureId], { status: 'agreed', name });
      assert.deepEqual(second.queueState.privateState.trialState.memory.issues[0].latestRecognition, issue.latestRecognition);
      validateV43Record(second, strategy, plan.v43Pin);
      await f.restore();
      assert.equal(calls.length, offset + 6);
      assert.deepEqual(h.snapshot(cookie)[key].jevTraces, second.jevTraces);
      assert.deepEqual(reception(h, cookie).plan, plan);
      if (strategy === RF) {
        const state = h.object(cookie).trial.getState();
        const names = Object.fromEntries(state.scene.shapes.map(({ id }: { id: string }) => [id, null]));
        const submit = await h.object(cookie).fetch(new Request('https://session.invalid/api/names', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRecordId: id,
            expectedEventCount: state.events.length, names, confirm: true }) }));
        assert.equal(submit.status, 200, await submit.clone().text());
        await h.object(cookie).trial.whenIdle({ signal: t.signal });
        assert.equal(h.snapshot(cookie)[key].status, 'completed');
        started = await h.post('/api/start', cookie, { version: 2, expectedRecordId: id,
          expectedReceptionRevision: reception(h, cookie).revision });
        assert.deepEqual(calls.slice(offset + 6).map(c => c.phase), ['final_submission']);
      }
    }
    await h.done();
  });

test('v43 resumes before D from three cached decisions without replaying A/B/C', { timeout: 15_000 }, async t => {
  const f = await setup(t), { h, cookie, calls } = f;
  const { plan } = await f.approve();
  const id = ((await (await start(h, cookie)).json()) as any).trial.sessionId;
  const original = await f.send(id, gapText);
  assert.ok(f.beforeD);
  const key = 'record:' + id;
  assert.equal(Object.keys(f.beforeD[key].queueState.privateState.inFlightTurn.visualCalls).length, 3);
  await f.restore(f.beforeD);
  assert.deepEqual(calls.map(c => c.phase), ['visual_decision', 'visual_decision', 'visual_decision', 'generation', 'generation']);
  assert.equal(calls[4].hash, calls[3].hash);
  const resumed = h.snapshot(cookie)[key];
  validateV43Record(resumed, RF, plan.v43Pin);
  const trace = resumed.jevTraces.at(-1);
  assert.equal(trace.status, 'committed');
  for (const field of ['visualRuntimeVersion', 'openGapFigures', 'planIssues', 'intervention', 'naming']) {
    assert.deepEqual(trace[field], original.jevTraces.at(-1)[field]);
  }
  assert.deepEqual(trace.research.visualDecision, original.jevTraces.at(-1).research.visualDecision);
  assert.deepEqual(trace.research.execution, original.jevTraces.at(-1).research.execution);
  assert.equal(resumed.queueState.privateState.inFlightTurn, null);
});

test('an approved v42 trial still executes P5 in repair-first and never acquires v43 fields', { timeout: 15_000 }, async t => {
  const f = await setup(t, v42), { h, cookie, calls } = f;
  const { plan } = await f.approve();
  assert.equal((await h.index.saveReceptionDialogueProfile({ expectedRevision: 1, value: v43 })).ok, true);
  const id = ((await (await start(h, cookie)).json()) as any).trial.sessionId;
  const first = await f.send(id, gapText);
  assert.deepEqual(calls.map(c => c.instructionsHash), [V42_RECOGNITION_INSTRUCTIONS, V42_EVALUATION_INSTRUCTIONS,
    V42_SELECTION_INSTRUCTIONS, V42_PARTICIPANT_INSTRUCTIONS].map(digest));
  const trace = first.jevTraces.at(-1);
  assert.equal(first.strategy, RF);
  assert.equal(trace.visualRuntimeVersion, V42_RUNTIME_VERSION);
  assert.equal(trace.research.visualDecision.version, V42_RECOGNITION_VERSION);
  assert.deepEqual(trace.planIssues, [{ id: trace.research.visualDecision.gaps[0].issueId, action: 'practical', origin: 'ai' }]);
  assert.deepEqual(trace.intervention, []);
  assert.deepEqual(trace.naming, [{ kind: 'may_propose', figureId: f.figureId }]);
  assert.doesNotMatch(JSON.stringify({ plan, trace }), /v43|openGapFigures|judgmentRight|namingRestricted|humanSettledNaming/u);
  assert.ok(!Object.hasOwn(first, 'v43Snapshot'));
  assert.equal(matchesWorkerDialogueProfile(v42, first, undefined, undefined, plan.v42Pin), true);
  assert.equal(matchesWorkerDialogueProfile(v42, { ...first, v43Snapshot: first.v42Snapshot }, undefined, undefined, plan.v42Pin), false);
  assert.equal(matchesWorkerDialogueProfile(v43, first, undefined, undefined, undefined, resolveWorkerV43(input).pin), false);
  await f.restore();
  assert.equal(calls.length, 4);
  assert.deepEqual(h.snapshot(cookie)['record:' + id].jevTraces, first.jevTraces);
});
