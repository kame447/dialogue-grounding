import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from '../dialogue-model/runtime/observation/initial-observation-generation.ts';
import { createRotationMemoryObserver } from '../dialogue-model/runtime/observation/rotation-memo.ts';
import { CLAIM_PRUNE_V3 } from '../dialogue-model/runtime/memory/reference-graph.mjs';
import { createTrialV2, modelView } from '../dialogue-model/runtime/stimuli/scatter-v2.mjs';
import { rotationMemoryPin } from '../dialogue-model/runtime/stimuli/rotation-memory.ts';
import { createNamingTaskV2 } from '../dialogue-model/runtime/v2/naming-task-v2.mjs';
import { approveReception, canonicalReceptionProtocolV2, createReception, PILOT012_V25_PARTICIPANT_PROFILE, PILOT012_V26_PARTICIPANT_PROFILE,
  PILOT012_V27_PARTICIPANT_PROFILE, PILOT012_V28_PARTICIPANT_PROFILE, PILOT012_V29_PARTICIPANT_PROFILE, receptionProtocolSha256,
  validateReceptionPlan } from '../dialogue-model/runtime/v2/reception.ts';
import type { ReceptionProtocolV2 } from '../dialogue-model/runtime/v2/reception.ts';
import { SCRIPTED_OPENING_MODE } from '../dialogue-model/runtime/v2/opening-mode.ts';
import { researchTrialProfileV3 } from '../dialogue-model/runtime/v2/research-profile.ts';
import { V26_PARTICIPANT_PROFILE, V27_PARTICIPANT_PROFILE as roleHistoryProfile,
  V26_STATE_VERSION, V27_GENERATION_VERSION, V28_MEMORY_VERSION, V28_PARTICIPANT_PROFILE, V28_RUNTIME_VERSION,
  V28_STATE_VERSION, V29_GENERATION_VERSION, V29_PARTICIPANT_PROFILE, V29_RUNTIME_VERSION } from '../dialogue-model/runtime/v26/contract.ts';
import type { V26ParticipantProfileId } from '../dialogue-model/runtime/v26/contract.ts';
import { validateV26Record } from '../dialogue-model/runtime/v26/state.ts';
import { ParticipantUsageLedger } from '../dialogue-model/runtime/web/participant-usage.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../dialogue-model/runtime/web/participant-usage-policy.ts';
import { summarizeLatency } from '../workers/tangram-experiment/src/admin/latency.ts';
import { escapeHtml } from '../workers/tangram-experiment/src/admin/render.ts';
import { renderTurnSheet } from '../workers/tangram-experiment/src/admin/turn-sheet.ts';
import { createWorkerParticipantRuntime, matchesWorkerDialogueProfile } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { projectOwnFigures, rotationMemorySource } from '../workers/tangram-experiment/src/rotation-memory-source.ts';

const pin = { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra-2026-11-01',
  jevModelId: 'typesafe/jev-1.14-20261014' } as const;
const protocol: ReceptionProtocolV2 = { schemaVersion: 'reception_protocol_v2',
  protocolId: '86858e4e-93d2-42f9-90ac-f47ccb8fc431', revision: 1,
  allowedOrders: [['repair-first', 'bypass-enabled']], seedPolicy: 'shared', referenceMemory: true,
  betweenTrials: 'none', receptionNumberFormat: 'daily_seq3', rotationMode: 'relative_pm90' };
const date = '2026-01-01T00:00:00.000Z';
const pending = createReception({ receptionId: '1cf03261-d957-43ca-bbef-20d991cae6e0',
  objectId: 'a'.repeat(64), createdAt: date, number: null });
const profileOptions = { participantModelPin: pin, participantRuntimeProfile: PARTICIPANT_PRODUCTION_PROFILE,
  initialObservationGeneration: INITIAL_OBSERVATION_STRUCTURED_V2, participantDialogueProfile: V26_PARTICIPANT_PROFILE } as const;
const approval = { expectedRevision: 0, order: 0, protocol,
  expected: { protocolId: protocol.protocolId, revision: 1, sha256: receptionProtocolSha256(canonicalReceptionProtocolV2(protocol)) },
  approvedAt: date, randomSeed: () => 211, ...profileOptions,
  memoryPruneVersion: CLAIM_PRUNE_V3, openingMode: SCRIPTED_OPENING_MODE, rotationMemory: rotationMemoryPin() } as const;

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

async function setup(participantDialogueProfile: V26ParticipantProfileId = V26_PARTICIPANT_PROFILE, localMs?: number) {
  const { plan: approved } = await approveReception(pending, { ...approval, participantDialogueProfile });
  if (approved?.schemaVersion !== 'reception_plan_v2') throw new Error('expected a reception_plan_v2');
  const plan = approved;
  const { seed, strategy } = plan.trials[0];
  assert.equal(strategy, 'repair-first');
  const trial = createTrialV2({ seed, rotationMode: protocol.rotationMode });
  const ownView = modelView(trial);
  const own = { ownAnchors: ownView.anchors, ownImage: { mimeType: ownView.mimeType, base64: ownView.png.toString('base64') } } as const;
  const agreedName = '曲がり端', proposal = 'この図形は「曲がり端」でどうですか？', speech = 'では、曲がり端にしましょう。';
  const slots: string[] = own.ownAnchors.map(({ id }: { id: string }) => id);
  const calls: string[] = [];
  const firstDeferred = gate(), block = gate(), releasedDeferred = gate();
  const control = { block: false, rejectDeferred: false, rejectPlan: false };
  let saved: any, ledger: unknown;
  const usageStore: Parameters<typeof ParticipantUsageLedger.open>[0] = {
    async read() { return structuredClone(ledger); },
    async update(write) { const updated = write(ledger); ledger = structuredClone(updated); return updated; },
  };
  const unexpected = async () => { calls.push('vision'); throw new Error('Unexpected vision RPC'); };
  const proxy = {
    async participantPolicy() { return pin; },
    participantChat: unexpected, participantChoices: unexpected, participantUsageChat: unexpected,
    async participantUsageGeneration(payload: unknown, model: string) {
      const { messages } = payload as { messages: Array<{ role: string; content: string }> };
      const instructions = messages[0].content;
      let output: unknown;
      if (instructions.includes('latestHuman')) {
        calls.push('uptake');
        output = { status: 'no_update' };
      } else if (instructions.includes('candidateText')) {
        calls.push('deferred');
        if (control.rejectDeferred) {
          control.rejectDeferred = false;
          return { status: 502, data: { error: 'upstream_error' } };
        }
        if (control.block) { firstDeferred.release(); await block.wait; releasedDeferred.release(); }
        output = [];
      } else if (participantDialogueProfile === roleHistoryProfile && messages.some(message => message.role === 'assistant')) {
        calls.push('generation');
        output = speech + '\n##提案 なし';
      } else if (instructions.startsWith('【立場】')) {
        calls.push('generation');
        output = { text: speech, proposedName: null };
      } else if (messages[1]?.content.includes('ownLedger')) {
        calls.push('final');
        const firstSubmission = calls.filter(call => call === 'final').length === 1;
        output = Object.fromEntries(slots.map((slot, index) => [slot, index === 0 ? agreedName : firstSubmission ? '試験名' : '']));
      } else {
        calls.push('local');
        output = [{ segmentId: 's1', quote: proposal, targets: [slots[0]], aspect: 'name', proposition: agreedName,
          name: agreedName, linkedIssueId: null, respondsToTurn: null }];
      }
      return { status: 200, data: { model, choices: [{ message: { content: typeof output === 'string' ? output : JSON.stringify(output) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 3 } } };
    },
    async participantUsageChoices(payload: unknown, model: string) {
      const { questions } = payload as { questions: Record<string, { criteria: Record<string, string> }> };
      const planCall = Object.hasOwn(questions, 'close');
      calls.push(planCall ? 'plan' : Object.hasOwn(questions, 'human_referent') ? 'prestage' : 'classification');
      if (planCall && control.rejectPlan) {
        control.rejectPlan = false;
        return { status: 502, data: { error: 'upstream_error' } };
      }
      const answers = Object.fromEntries(Object.entries(questions).map(([key, question]) => {
        const labels = Object.keys(question.criteria);
        const choice = key.endsWith('_act') && labels.includes('name_propose') ? 'name_propose' :
          labels.find(label => label.startsWith('agree_full_')) ?? (labels.includes('none') ? 'none' : labels[0]);
        return [key, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
      }));
      return { status: 200, data: { model, answers, id: 'gen-v26-synthetic', usage: { prompt_tokens: 5, completion_tokens: 3 } } };
    },
  };
  const assignmentId = '98c8c7e9-289a-4699-b1a0-469241401016';
  async function create(restore: any = null) {
    const usage = await ParticipantUsageLedger.open(usageStore, assignmentId, pin, restore?.jevLedger);
    const runtime = createWorkerParticipantRuntime({ pin, own, proxy, usage, ...profileOptions, participantDialogueProfile,
      cache: { read: unexpected, putIfAbsent: unexpected } });
    const { profile, localGrounding } = runtime.jevResearch;
    const runtimeConfig = localMs === undefined ? {} : {
      profile: researchTrialProfileV3(profile.lunaRequest, { ...profile.timeouts, localMs }, profile.questionLayout,
        profile.dialoguePolicy ?? null, profile.interventionPolicy.version, profile.judgmentMaterialVersion),
      localGrounding: { ...localGrounding, timeoutMs: localMs },
    };
    const observer = createRotationMemoryObserver({ base: runtime.jevResearch.observer, own,
      project: () => projectOwnFigures(trial, own.ownAnchors, rotationMemorySource()!) });
    const task = await createNamingTaskV2({ client: runtime.client, seed, strategy, openingMode: plan.openingMode,
      referenceMemory: true, memoryPruneVersion: plan.memoryPruneVersion, rotationMode: protocol.rotationMode, runDir: null,
      jevResearch: { ...runtime.jevResearch, ...runtimeConfig, observer }, restore,
      recoveryTimers: { set(callback: () => void) { return setTimeout(callback, 0) as never; }, clear: clearTimeout },
      onPersist(record: any) {
        saved = structuredClone({ ...record, options: { ...record.options, ...profileOptions, participantDialogueProfile,
          rotationMemory: { pin: rotationMemoryPin(), used: rotationMemoryPin() } } });
      },
    } as Parameters<typeof createNamingTaskV2>[0]);
    await task.persistNow();
    return task;
  }
  return { plan, slots, proposal, speech, agreedName, calls, control, firstDeferred, block, releasedDeferred, create,
    read: () => structuredClone(saved) };
}

test('v26 approval, zero start RPC, committed reply, deferred restore and final submission', { timeout: 90_000 }, async t => {
  const fixture = await setup(), { plan } = fixture;
  assert.equal(plan.participantDialogueProfile, V26_PARTICIPANT_PROFILE);
  assert.deepEqual(plan.rotationMemory, rotationMemoryPin());
  assert.equal(Object.hasOwn(plan, 'postGenerationCheck'), false);
  assert.throws(() => validateReceptionPlan({ ...plan, postGenerationCheck: 'off' }));
  const { rotationMemory: _pin, ...missing } = plan;
  assert.throws(() => validateReceptionPlan(missing));

  const task = await fixture.create();
  t.after(() => { task.stopForAdmin(); fixture.block.release(); });
  const initial = fixture.read();
  assert.equal(initial.queueState.privateState.schemaVersion, V26_STATE_VERSION);
  assert.equal(matchesWorkerDialogueProfile(V26_PARTICIPANT_PROFILE, initial), true);
  assert.equal(matchesWorkerDialogueProfile(PILOT012_V25_PARTICIPANT_PROFILE, initial), false);
  assert.equal(fixture.calls.length, 0, 'no model call at start (the initial observation is read, not requested)');
  fixture.control.block = true;
  task.message(fixture.proposal);
  const deadline = setTimeout(() => {}, 50000);
  try {
    await Promise.race([fixture.firstDeferred.wait, new Promise<void>((_, reject) => {
      const timeout = setTimeout(() => reject(new Error('Deferred extraction did not start')), 40000);
      void fixture.firstDeferred.wait.then(() => clearTimeout(timeout));
    })]);
    const running = fixture.read();
    assert.equal(running.events.at(-1).text, fixture.speech);
    assert.equal(running.jevTraces.at(-1).status, 'committed');
    assert.equal(running.queueState.privateState.deferredAiExtraction.state, 'running');
    assert.equal(task.getState().busy, true);
    assert.equal(task.getState().replyPending, false);
    assert.equal(running.ownLedger[fixture.slots[0]].name, fixture.agreedName);
    validateV26Record(running, 'repair-first', running.options.profileSha256);
    const forged = structuredClone(running);
    forged.queueState.privateState.schemaVersion = 'jev_private_state_v2';
    assert.throws(() => validateV26Record(forged, 'repair-first', running.options.profileSha256), /invalid_state/u);
    const mismatchedTrace = structuredClone(running);
    mismatchedTrace.jevTraces.at(-1).publicSpeech = '異なる公開文';
    assert.throws(() => validateV26Record(mismatchedTrace, 'repair-first', running.options.profileSha256), /invalid_state/u);

    task.stopForAdmin();
    fixture.control.block = false;
    fixture.block.release();
    const restored = await fixture.create(running);
    t.after(() => restored.stopForAdmin());
    await restored.whenIdle({ signal: AbortSignal.timeout(40000) });
    const recovered = fixture.read();
    assert.equal(recovered.queueState.privateState.deferredAiExtraction, undefined);
    assert.equal(recovered.queueState.privateState.aiPublic.pending.status, 'empty');
    assert.deepEqual(recovered.events, running.events);
    assert.equal(fixture.calls.filter(call => call === 'generation').length, 1);
    assert.equal(fixture.calls.filter(call => call === 'deferred').length, 2);

    const names = Object.fromEntries(restored.getState().scene.shapes.map(({ id }: { id: string }, index: number) => [id, '試験名' + index]));
    await restored.submitHuman({ names });
    const finished = fixture.read();
    assert.equal(finished.status, 'completed');
    assert.equal(finished.aiSubmission[fixture.slots[0]], fixture.agreedName);
    assert.equal(finished.aiSubmission[fixture.slots[1]], null);
    assert.equal(fixture.calls.filter(call => call === 'final').length, 2);
    assert.equal(fixture.calls.includes('vision'), false);
  } finally { clearTimeout(deadline); }
});

test('v26 planning failure recovers without publishing a draft', async t => {
  const fixture = await setup(), task = await fixture.create();
  t.after(() => task.stopForAdmin());
  fixture.control.rejectPlan = true;
  task.message(fixture.proposal);
  const deadline = setTimeout(() => {}, 50000);
  try { await task.whenIdle({ signal: AbortSignal.timeout(40000) }); }
  finally { clearTimeout(deadline); }
  const record = fixture.read();
  assert.deepEqual(record.jevTraces.map((trace: { status: string }) => trace.status), ['error', 'committed']);
  assert.equal(record.jevTraces[0].errorCode, 'decision_failed');
  assert.equal(record.jevTraces[0].publicSpeech, null);
  assert.equal(fixture.calls.filter(call => call === 'generation').length, 1);
});

test('v27 waits for post-publication evidence up to its deadline, then processes accepted input', { timeout: 10000 }, async t => {
  const fixture = await setup(roleHistoryProfile, 1000), task = await fixture.create();
  const watchdog = setTimeout(fixture.block.release, 6000);
  t.after(() => { clearTimeout(watchdog); task.stopForAdmin(); fixture.block.release(); });
  fixture.control.block = true;
  task.message(fixture.proposal);
  await fixture.firstDeferred.wait;
  const running = fixture.read();
  const previous = running.events.at(-1);
  assert.equal(running.queueState.privateState.deferredAiExtraction.state, 'running');
  fixture.control.block = false;
  task.message('はい。');
  await task.persistNow();
  assert.deepEqual(fixture.read().queueState.pendingHumanEventIds, [`event-${previous.seq + 1}`]);
  assert.equal(fixture.read().queueState.privateState.deferredAiExtraction.state, 'running');
  await task.whenIdle({ signal: AbortSignal.timeout(5000) });
  const advanced = fixture.read();
  assert.equal(advanced.events.length, previous.seq + 2);
  assert.equal(fixture.calls.filter(call => call === 'generation').length, 2);
  assert.equal(fixture.calls.filter(call => call === 'deferred').length, 2);
  assert.deepEqual(advanced.queueState.privateState.aiPublic.log.find((log: { aiSeq: number }) => log.aiSeq === previous.seq),
    { aiSeq: previous.seq, status: 'failed', reasons: ['ai_extraction_timeout'], appliedAtTurn: previous.seq + 1, ids: [] });
  assert.equal(advanced.queueState.privateState.aiPublic.pending.aiSeq, previous.seq + 2);
  assert.equal(advanced.jevTraces.find((trace: { aiTurn: number }) => trace.aiTurn === previous.seq).aiPublic.pending.status, 'failed');
  validateV26Record(advanced, 'repair-first', advanced.options.profileSha256, roleHistoryProfile);

  fixture.block.release();
  await fixture.releasedDeferred.wait;
  await task.persistNow();
  const afterRelease = fixture.read();
  assert.deepEqual(afterRelease.queueState.privateState, advanced.queueState.privateState);
  assert.deepEqual(afterRelease.jevTraces, advanced.jevTraces);
});

test('v27 restores a failed extraction, continues in order, and accepts final submission after a failure', { timeout: 10000 }, async t => {
  const fixture = await setup(roleHistoryProfile), task = await fixture.create();
  t.after(() => task.stopForAdmin());
  fixture.control.rejectDeferred = true;
  task.message(fixture.proposal);
  await task.whenIdle({ signal: AbortSignal.timeout(5000) });
  const failed = fixture.read();
  const previous = failed.events.at(-1);
  assert.deepEqual(failed.queueState.privateState.aiPublic.pending, {
    aiSeq: previous.seq, textSha256: failed.jevTraces.at(-1).aiPublic.pending.textSha256,
    candidates: [], status: 'failed', reasons: ['ai_extraction_unavailable'],
  });
  assert.equal(failed.queueState.privateState.deferredAiExtraction, undefined);
  assert.equal(fixture.calls.filter(call => call === 'deferred').length, 1);
  task.stopForAdmin();
  const restored = await fixture.create(failed);
  t.after(() => restored.stopForAdmin());
  restored.message('話を続けます。');
  await restored.whenIdle({ signal: AbortSignal.timeout(5000) });
  const continued = fixture.read();
  assert.equal(continued.events.length, previous.seq + 2);
  assert.equal(fixture.calls.filter(call => call === 'deferred').length, 2);
  assert.equal(continued.queueState.privateState.aiPublic.log.at(-1).status, 'failed');
  assert.equal(continued.queueState.privateState.aiPublic.pending.status, 'empty');
  assert.deepEqual(continued.queueState.privateState.memory.qa, failed.queueState.privateState.memory.qa);
  validateV26Record(continued, 'repair-first', continued.options.profileSha256, roleHistoryProfile);

  fixture.control.rejectDeferred = true;
  restored.message('次の確認です。');
  await restored.whenIdle({ signal: AbortSignal.timeout(5000) });
  const terminal = fixture.read();
  assert.equal(terminal.events.length, previous.seq + 4);
  assert.equal(terminal.queueState.privateState.aiPublic.pending.status, 'failed');
  assert.equal(fixture.calls.filter(call => call === 'deferred').length, 3);

  const names = Object.fromEntries(restored.getState().scene.shapes.map(({ id }: { id: string }) => [id, '試験名']));
  await restored.submitHuman({ names });
  const completed = fixture.read();
  const terminalAiSeq = terminal.events.at(-1).seq;
  assert.equal(completed.status, 'completed');
  assert.equal(completed.aiPublicSettlement.status, 'ok');
  const failedSettlements = completed.aiPublicSettlement.records
    .filter((record: { status: string }) => record.status === 'published_failed')
    .map(({ aiSeq, sourceStatus }: { aiSeq: number; sourceStatus: string }) => ({ aiSeq, sourceStatus }));
  assert.deepEqual(failedSettlements, [
    { aiSeq: previous.seq, sourceStatus: 'failed' }, { aiSeq: terminalAiSeq, sourceStatus: 'failed' },
  ]);
  const html = renderTurnSheet(completed, summarizeLatency(completed), { escape: escapeHtml, time: escapeHtml });
  const row = (seq: number) => html.split(`<tr id="utterance-${seq}">`)[1]?.split('</tr>')[0] ?? '';
  const reason = /&quot;reasons&quot;:\s*\[\s*&quot;ai_extraction_unavailable&quot;/u;
  for (const aiSeq of [previous.seq, terminalAiSeq]) {
    assert.match(row(aiSeq), /AI発話の検証・反映：<\/span>published_failed \/ failed/u);
    assert.match(row(aiSeq), reason);
    assert.doesNotMatch(row(aiSeq - 1), reason);
  }
});

test('v27 restores a dispatched extraction with unknown delivery without sending it again', { timeout: 10000 }, async t => {
  const fixture = await setup(roleHistoryProfile), task = await fixture.create();
  t.after(() => { task.stopForAdmin(); fixture.block.release(); });
  fixture.control.block = true;
  task.message(fixture.proposal);
  await fixture.firstDeferred.wait;
  const running = fixture.read();
  task.stopForAdmin();

  fixture.control.block = false;
  const restored = await fixture.create(running);
  t.after(() => restored.stopForAdmin());
  await restored.whenIdle({ signal: AbortSignal.timeout(5000) });
  const failed = fixture.read();
  assert.deepEqual(failed.events, running.events);
  assert.equal(fixture.calls.filter(call => call === 'deferred').length, 1);
  assert.equal(failed.queueState.privateState.deferredAiExtraction, undefined);
  assert.equal(failed.queueState.privateState.aiPublic.pending.status, 'failed');
  assert.equal(failed.deferredAiExtractionTimings.at(-1).status, 'delivery_unknown');
  validateV26Record(failed, 'repair-first', failed.options.profileSha256, roleHistoryProfile);
});

test('the reception module and the v26 contract name the same profile', () => {
  assert.equal(PILOT012_V26_PARTICIPANT_PROFILE, V26_PARTICIPANT_PROFILE);
  assert.equal(PILOT012_V27_PARTICIPANT_PROFILE, roleHistoryProfile);
  assert.equal(PILOT012_V28_PARTICIPANT_PROFILE, V28_PARTICIPANT_PROFILE);
  assert.equal(PILOT012_V29_PARTICIPANT_PROFILE, V29_PARTICIPANT_PROFILE);
});

test('v28 approval pins rotation memory and the Worker initializes and restores the v28 state', async t => {
  const fixture = await setup(V28_PARTICIPANT_PROFILE);
  const { rotationMemory, ...unpinned } = fixture.plan;
  assert.equal(fixture.plan.participantDialogueProfile, V28_PARTICIPANT_PROFILE);
  assert.deepEqual(rotationMemory, rotationMemoryPin());
  assert.throws(() => validateReceptionPlan(unpinned));

  const task = await fixture.create();
  t.after(() => task.stopForAdmin());
  const initial = fixture.read();
  assert.equal(initial.options.runtimeVersion, V28_RUNTIME_VERSION);
  assert.equal(initial.options.generationVersion, V27_GENERATION_VERSION);
  assert.equal(initial.queueState.privateState.schemaVersion, V28_STATE_VERSION);
  assert.equal(initial.queueState.privateState.memory.version, V28_MEMORY_VERSION);
  assert.equal(matchesWorkerDialogueProfile(V28_PARTICIPANT_PROFILE, initial), true);
  assert.equal(matchesWorkerDialogueProfile(roleHistoryProfile, initial), false);
  validateV26Record(initial, 'repair-first', initial.options.profileSha256, V28_PARTICIPANT_PROFILE);
  task.stopForAdmin();

  const restored = await fixture.create(initial);
  t.after(() => restored.stopForAdmin());
  assert.deepEqual(fixture.read().queueState.privateState, initial.queueState.privateState);
  assert.deepEqual(fixture.calls, []);
});

test('v29 approval pins rotation memory and the Worker initializes v29 on the v28 state and restores it', async t => {
  const fixture = await setup(V29_PARTICIPANT_PROFILE);
  const { rotationMemory, ...unpinned } = fixture.plan;
  assert.equal(fixture.plan.participantDialogueProfile, V29_PARTICIPANT_PROFILE);
  assert.deepEqual(rotationMemory, rotationMemoryPin());
  assert.throws(() => validateReceptionPlan(unpinned));

  const task = await fixture.create();
  t.after(() => task.stopForAdmin());
  const initial = fixture.read();
  assert.equal(initial.options.runtimeVersion, V29_RUNTIME_VERSION);
  assert.equal(initial.options.generationVersion, V29_GENERATION_VERSION);
  assert.equal(initial.queueState.privateState.schemaVersion, V28_STATE_VERSION);
  assert.equal(initial.queueState.privateState.memory.version, V28_MEMORY_VERSION);
  assert.equal(matchesWorkerDialogueProfile(V29_PARTICIPANT_PROFILE, initial), true);
  assert.equal(matchesWorkerDialogueProfile(V28_PARTICIPANT_PROFILE, initial), false);
  validateV26Record(initial, 'repair-first', initial.options.profileSha256, V29_PARTICIPANT_PROFILE);
  task.stopForAdmin();

  const restored = await fixture.create(initial);
  t.after(() => restored.stopForAdmin());
  assert.deepEqual(fixture.read().queueState.privateState, initial.queueState.privateState);
  assert.deepEqual(fixture.calls, []);
});
