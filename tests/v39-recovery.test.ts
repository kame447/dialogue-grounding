import assert from 'node:assert/strict';
import test from 'node:test';
import { createBaseAssignmentSession } from '../dialogue-model/runtime/v2/base-assignment-session.ts';
import { validateBoundBaseRecord } from '../dialogue-model/runtime/v2/base-assignment.ts';
import type { BaseOwnerState, RawBaseRecord } from '../dialogue-model/runtime/v2/base-assignment.ts';
import { validateReceptionPlan } from '../dialogue-model/runtime/v2/reception.ts';
import { V38_PARTICIPANT_PROFILE, V38_RUNTIME_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { V39_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { resolveV39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { createNamingTaskV2 } from '../dialogue-model/runtime/v2/naming-task-v2.mjs';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import { createTrialV2, modelView } from '../dialogue-model/runtime/stimuli/scatter-v2.mjs';
import { resolveFigureSelection } from '../dialogue-model/runtime/stimuli/figure-bank.ts';
import { ParticipantUsageLedger } from '../dialogue-model/runtime/web/participant-usage.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../dialogue-model/runtime/web/participant-usage-policy.ts';
import { validateV39Record } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import type { V39Jev } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { observationMemo } from './support/v26-scenarios/fixtures.ts';

const seed = 211, rotationMode = 'relative_0', strategy = 'repair-first';
const figureSelection = resolveFigureSelection({ mode: 'custom', figureIds: ['F1', 'F2', 'F3'] });
const trial = createTrialV2({ seed, rotationMode, figureSelection });
const model = modelView(trial);
const own = { ownAnchors: model.anchors, ownImage: { mimeType: model.mimeType, base64: model.png.toString('base64') } };
const profile = profileFor(own);
const modelPin = { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } as const;
const rotation = { version: 'tangram_rotation_memory_v1', dataSha256: 'b'.repeat(64), catalogRevision: 'review-final-0000000000000000' };
const resolved = resolveV39({ profile, modelPin, rotationMode });

type RecordData = Record<string, any>;
function boundary(record: RecordData) {
  const state = record.queueState.privateState, flight = state.inFlightTurn;
  if (flight) return Object.keys(flight.calls).length ? 'answers' : flight.semanticUnits[0].source === 'terra' ? 'units' : 'guard';
  return state.deferredAiExtraction?.state ?? (state.pendingEvidence ? 'assessed' : record.events.length === 2 ? 'accepted' : 'initial');
}

async function start(restore?: RecordData, fail?: string, failures: string[] = [], legacy = false,
  wait?: (phase: string) => Promise<void>) {
  const saves: RecordData[] = [], sends: string[] = [], logical: string[] = [], decisions: string[] = [];
  let ledger: unknown = restore?.jevLedger;
  const usage = await ParticipantUsageLedger.open({ async read() { return structuredClone(ledger); },
    async update(mutate) { const next = mutate(ledger); ledger = structuredClone(next); return next; }
  }, '98c8c7e9-289a-4699-b1a0-469241401016', modelPin, restore?.jevLedger);
  let injected = false;
  const sentAt: string[] = [], failedAt: string[][] = [];
  const v39: V39Jev = {
    participantDialogueProfile: V39_PARTICIPANT_PROFILE, resolved,
    runLogicalExtraction(phase, run) {
      logical.push(phase);
      return usage.logical('terra', phase === 'local_extraction' ? 'dialogue' : 'ai_extraction', run);
    },
    async sendOnce(messages, { phase }) {
      sentAt.push(boundary(saves.at(-1)!));
      sends.push(phase);
      await wait?.(phase);
      const target = JSON.parse(messages[1].content).targetText;
      const response = failures.shift();
      if (response === 'dispatch_error') throw Object.assign(Error('test_crash'), { code: 'test_crash' });
      const receipt = { usage: { inputTokens: 2, outputTokens: 1 }, serviceTier: { requested: null, served: null },
        postCount: 1 } as const;
      if (response === 'network' || response === 'timeout') return { ...receipt, kind: response, httpStatus: null };
      return { ...receipt, kind: 'ok', model: modelPin.terraModelId, finishReason: 'stop', refusal: 'absent', httpStatus: 200,
        text: response ?? JSON.stringify({ overflow: false, units: [target] }) };
    },
    async jev(request, phase) {
      if (fail === 'prestage' && phase === 'prestage' && !injected) {
        injected = true;
        throw Error('request_failed');
      }
      decisions.push(researchHash(request));
      return Object.fromEntries(Object.entries(request.questions).map(([key, q]) => {
        const labels = Object.keys(q.criteria);
        return [key, { type: 'choice', choice: labels[0], probabilities: Object.fromEntries(labels.map((k, i) => [k, Number(!i)])) }];
      }));
    },
  };
  const task = await createNamingTaskV2({
    strategy, seed, rotationMode, figureSelection, createTrial: () => trial, referenceMemory: true, runDir: null,
    restore, openingMode: 'scripted_v1', memoryPruneVersion: 'claim_prune_v3',
    client: { async complete(_messages: unknown, options: { phase: string }) {
      if (options.phase === 'generation') assert.equal(JSON.stringify(_messages).includes('今回の命名操作:'), !legacy);
      sends.push(options.phase);
      await wait?.(options.phase);
      if (options.phase === 'final_submission') {
        return { text: JSON.stringify(Object.fromEntries(model.anchors.map(({ id }: { id: string }) => [id, null]))) };
      }
      if (fail === 'generation' && !injected) { injected = true; throw Error('request_failed'); }
      return { text: 'こちらは舟みたい。' };
    } },
    jevResearch: { profile, ledger: usage,
      ...(legacy ? { v36: { participantDialogueProfile: V38_PARTICIPANT_PROFILE, jev: v39.jev } } : { v39 }),
      jevDecision: { async decide() { assert.fail(); } },
      localGrounding: { classifier: { async classify() { assert.fail(); } } },
      observer: { async observeAll() {
        assert.ok(!restore);
        return { ...observationMemo, figures: observationMemo.figures.map((f, i) =>
          ({ ...f, id: model.anchors[i].id, region: model.anchors[i].bbox })) };
      }, async reobserve() { throw Error('unexpected_observation'); } } },
    recoveryTimers: { set(callback: () => void) { return setTimeout(callback, 1); }, clear: clearTimeout },
    onPersist(raw: RecordData) {
      const record = structuredClone({ ...raw, options: { ...raw.options, participantModelPin: modelPin,
        initialObservationGeneration: 'structured_outputs_v2', participantRuntimeProfile: PARTICIPANT_PRODUCTION_PROFILE,
        rotationMemory: { pin: rotation, used: rotation } } });
      if (!injected && fail === boundary(record)) { injected = true; failedAt.push([...sends]); throw Error('write_failed'); }
      saves.push(record);
      if (!injected && fail === 'after-' + boundary(record)) {
        injected = true;
        failedAt.push([...sends]);
        throw Error('ack_lost');
      }
    },
  } as Parameters<typeof createNamingTaskV2>[0]);
  return { task, sends, sentAt, failedAt, saves, decisions, logical, injected: () => injected, latest: () => saves.at(-1)! };
}

async function finish(h: Awaited<ReturnType<typeof start>>) {
  const signal = AbortSignal.timeout(3000);
  await h.task.whenIdle({ signal });
  assert.equal(signal.aborted, false, h.saves.map(boundary).slice(-10).join(','));
  const record = h.latest();
  assert.equal(record.events.length, 3);
  assert.equal(record.judgments.length, 1);
  assert.equal(record.jevTraces.filter((t: RecordData) => t.status === 'committed').length, 1);
  assert.equal(record.v39Research.turns.filter((t: RecordData) => t.aiEventId).length, 1);
  assert.equal(h.task.getState().recoveryPaused, undefined);
  assert.equal(record.queueState.privateState.deferredAiExtraction, null);
  for (const saved of h.saves) validateV39Record(saved, strategy, resolved.pin);
  return record;
}

test('v39 publishes once and joins extraction records to the durable event', async () => {
  const h = await start();
  h.task.message('そっちどんなの？', 'first');
  const r = await finish(h);
  assert.deepEqual(h.sends, ['local_extraction', 'generation', 'ai_extraction']);
  assert.deepEqual(r.v39Snapshot, { version: 'candidate_snapshot_v1', profileSha256: resolved.pin.profileSha256 });
  assert.equal(r.v39Research.turns[0].aiEventId, 'event-3');
});
const normal = ['local_extraction', 'generation', 'ai_extraction'];
const writes = ['accepted', 'guard', 'units', 'answers', 'queued', 'running', 'assessed'];
for (const fault of [...writes, ...writes.map(stage => 'after-' + stage), 'generation']) {
  const stage = fault.replace(/^after-/, '');
  test('in-process failure at ' + fault + ' preserves the candidate and retries only unsaved work', async () => {
    const h = await start(undefined, fault);
    h.task.message('そっちどんなの？', 'first');
    assert.throws(() => h.task.message('二つ目', 'second'), { code: 'ai_busy' });
    const r = await finish(h);
    assert.ok(h.injected());
    assert.deepEqual(h.sentAt, ['guard', 'running']);
    if (stage !== 'generation') {
      const count = ['accepted', 'guard'].includes(stage) ? 0 : ['units', 'answers'].includes(stage) ? 1 : stage === 'assessed' ? 3 : 2;
      assert.deepEqual(h.failedAt, [normal.slice(0, count)]);
    }
    assert.deepEqual(h.sends, stage === 'generation' ? ['local_extraction', 'generation', 'generation', 'ai_extraction'] : normal);
    assert.equal(new Set(h.decisions).size, h.decisions.length);
    assert.equal(new Set(r.v39Research.turns.map((t: RecordData) => t.requestSeq)).size, r.v39Research.turns.length);
    assert.equal(r.deferredAiExtractionTimings.length, 1);
  });
}

test('restart on either side of each write uses only durable guards, answers and publications', async () => {
  const original = await start();
  original.task.message('そっちどんなの？', 'first');
  await finish(original);
  const snapshots = new Map(original.saves.map(s => [boundary(s), s]));
  assert.deepEqual([...snapshots.keys()], ['initial', 'accepted', 'guard', 'units', 'answers', 'queued', 'running', 'assessed']);
  for (const [stage, saved] of snapshots) {
    const h = await start(structuredClone(saved));
    if (stage === 'initial') h.task.message('そっちどんなの？', 'first');
    const r = await finish(h);
    const skip = ['initial', 'accepted'].includes(stage) ? 0 : ['guard', 'units', 'answers'].includes(stage) ? 1 : stage === 'queued' ? 2 : 3;
    assert.deepEqual(h.sends, normal.slice(skip), stage);
    if (stage === 'answers') assert.deepEqual(h.decisions, []);
    const row = r.v39Research.turns.at(-1);
    if (stage === 'guard') {
      assert.equal(row.human.source, 'fallback_whole');
      assert.equal(row.human.result, null);
    }
    if (stage === 'running') {
      assert.deepEqual(r.queueState.privateState.pendingEvidence, { status: 'unassessed', eventId: 'event-3', quotes: [] });
      assert.deepEqual(r.jevTraces.at(-1).extractedQuoteIds, []);
      assert.equal(row.ai.result.finalCode, 'delivery_unknown');
      assert.deepEqual(row.ai.result.attempts, []);
      assert.deepEqual(r.deferredAiExtractionTimings.map((t: RecordData) => t.status), ['delivery_unknown']);
    }
    await h.task.persistNow();
    assert.deepEqual(h.latest().v39Research, r.v39Research);
  }
});

test('v39 rejects mixed profiles and damaged pins, memo, publication, strategy and candidate units before replay', async () => {
  const h = await start();
  h.task.message('そっちどんなの？', 'first');
  const r = await finish(h);
  const units = h.saves.find(s => boundary(s) === 'units')!;
  const damaged = structuredClone(units);
  damaged.queueState.privateState.inFlightTurn.semanticUnits[0].text = '違う発話';
  await assert.rejects(start(damaged), { code: 'invalid_options' });
  for (const mutate of [
    (s: RecordData) => delete s.v39Snapshot,
    (s: RecordData) => { s.v39Snapshot.version = 'unknown'; },
    (s: RecordData) => { s.v39Snapshot.profileSha256 = '0'.repeat(64); },
    (s: RecordData) => { s.v39Snapshot.state = {}; },
    (s: RecordData) => { s.options.participantDialogueProfile = V38_PARTICIPANT_PROFILE; },
    (s: RecordData) => { s.options.runtimeVersion = V38_RUNTIME_VERSION; },
    (s: RecordData) => { s.options.profileSha256 = 'c'.repeat(64); },
    (s: RecordData) => { s.options.participantModelPin.terraModelId = 'gpt-6.1-terra-2026-11-01'; },
    (s: RecordData) => { s.initialObservation.memoSha256 = '0'.repeat(64); },
    (s: RecordData) => { s.strategy = 'bypass-enabled'; },
    (s: RecordData) => { s.queueState.events[1].text = '変更'; },
    (s: RecordData) => { s.queueState.events[2].text = '変更'; },
  ]) {
    const copy = structuredClone(r);
    mutate(copy);
    await assert.rejects(start(copy), { code: 'invalid_options' });
  }
});

for (const [input, code, overflow] of [
  ['network', 'network', null], ['timeout', 'deadline', null],
  ['{"overflow":true,"units":[]}', 'unit_limit', true],
  ['{"overflow":false,"units":["あ","い","う","え","お","か"]}', 'unit_limit', false],
] as const) {
  test('full utterance and unassessed AI continue on ' + code + ' / ' + overflow, async () => {
    const h = await start(undefined, undefined, [input, input]);
    h.task.message('あいうえおか', 'first');
    const r = await finish(h);
    const [row] = r.v39Research.turns;
    assert.deepEqual([row.human.source, row.human.usedUnitCount, row.ai.source, row.ai.usedUnitCount],
      ['fallback_whole', 1, 'unassessed', null]);
    for (const result of [row.human.result, row.ai.result]) {
      assert.equal(result.finalCode, code);
      assert.deepEqual(result.attempts.map((a: RecordData) => a.overflowDeclared), [overflow]);
    }
    assert.deepEqual(h.sends, normal);
  });
}

test('one logical extraction, two separately metered attempts and no raw text in research', async () => {
  const h = await start(undefined, undefined, ['{']);
  h.task.message('そっちどんなの？', 'first');
  const r = await finish(h);
  const [row] = r.v39Research.turns;
  assert.deepEqual(h.logical, ['local_extraction', 'ai_extraction']);
  assert.deepEqual(row.human.result.attempts.map((a: RecordData) => [a.attempt, a.overflowDeclared]), [[1, null], [2, false]]);
  assert.equal(row.human.result.acceptedAttempt, 2);
  assert.equal(row.human.source, 'terra');
  assert.equal(row.ai.result.acceptedAttempt, 1);
  assert.deepEqual(r.requests.map((a: RecordData) => a.kind), ['local_extraction', ...normal]);
  for (const request of r.requests.filter((a: RecordData) => a.kind !== 'generation')) {
    assert.deepEqual(Object.keys(request).sort(), ['kind','latencyMs','model','requestSeq','retryCount','status','usage']);
    assert.equal(request.retryCount, 0);
    assert.equal(request.requestSeq, 1);
  }
  assert.doesNotMatch(JSON.stringify([r.v39Research, r.requests]), /そっちどんなの|こちらは舟|targetText|image_url/);
});
test('a failed prestage is not counted as no request or no opportunity', async () => {
  const h = await start(undefined, 'prestage');
  h.task.message('そっちどんなの？', 'first');
  const r = await finish(h);
  const [failed, completed] = r.v39Research.turns;
  assert.equal(failed.prestageStatus, 'unavailable');
  assert.equal(failed.recognized, null);
  assert.equal(failed.opportunities, null);
  assert.equal(failed.aiEventId, null);
  assert.equal(completed.prestageStatus, 'ok');
  assert.equal(completed.recognized.direction, 'none');
  assert.equal(completed.aiEventId, 'event-3');
  assert.deepEqual(h.sends, normal);
});

test('a deferred dispatch exception keeps the error and never repeats the send', async () => {
  const h = await start(undefined, undefined, ['{"overflow":false,"units":["次は？"]}', 'dispatch_error']);
  h.task.message('次は？', 'first');
  const record = await finish(h);
  assert.deepEqual(h.sends, normal);
  assert.equal(record.v39Research.turns[0].ai.result.finalCode, 'delivery_unknown');
  assert.equal(record.requests.at(-1).errorCode, 'test_crash');
  assert.deepEqual(Object.keys(record.requests.at(-1)).sort(),
    ['errorCode','httpStatus','kind','latencyMs','requestSeq','retryCount','status']);
});

test('a completed trial restores without inference or new observations', async () => {
  const h = await start();
  h.task.message('そっちどんなの？', 'first');
  await finish(h);
  const names = Object.fromEntries(h.task.getState().scene.shapes.map(({ id }: { id: string }) => [id, null]));
  await h.task.submitHuman({ names });
  const record = h.latest();
  assert.equal(record.status, 'completed');
  assert.deepEqual(h.sends, [...normal, 'final_submission']);
  const cold = await start(JSON.parse(JSON.stringify(record)));
  await cold.task.persistNow();
  assert.deepEqual(cold.sends, []);
  assert.deepEqual(cold.decisions, []);
  assert.deepEqual(cold.latest().v39Research, record.v39Research);
  assert.equal(cold.task.hasRecoveryWork(), false);
  assert.equal('v39Research' in cold.task.getState(), false);
});

test('v38 remains readable without v39 fields and cannot accept a v39 record', async () => {
  const old = await start(undefined, undefined, [], true);
  const restored = await start(old.latest(), undefined, [], true);
  assert.ok(!('v39Snapshot' in restored.latest()) && !('v39Research' in restored.latest()));
  await assert.rejects(start(old.latest()), { code: 'invalid_options' });
  const fresh = await start();
  await assert.rejects(start(fresh.latest(), undefined, [], true), { code: 'invalid_options' });
  await assert.rejects(start({ ...old.latest(), v39Snapshot: fresh.latest().v39Snapshot }, undefined, [], true),
    { code: 'invalid_options' });
});
for (const block of normal) {
  test('admin interruption fences a late result from ' + block, async () => {
    let release!: () => void, ready!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { ready = resolve; });
    const h = await start(undefined, undefined, [], false, async phase => {
      if (phase === block) { ready(); await hold; }
    });
    h.task.message('そっちどんなの？', 'first');
    await entered;
    const before = structuredClone(h.latest());
    h.task.stopForAdmin();
    release();
    await h.task.whenIdle({ signal: AbortSignal.timeout(1000) });
    assert.deepEqual(h.latest(), before);
    assert.equal(h.latest().events.length, block === 'ai_extraction' ? 3 : 2);
    assert.equal(h.task.hasRecoveryWork(), false);
  });
}
test('assignment supplies the saved pin and rejects stale writes after a second construction publishes', async () => {
  const plan = validateReceptionPlan({
    schemaVersion: 'reception_plan_v3', protocolId: '86858e4e-93d2-42f9-90ac-f47ccb8fc431', protocolRevision: 1,
    protocolSha256: '1'.repeat(64), approvedAt: '2026-12-14T00:00:00.000Z', order: [strategy], betweenTrials: 'none',
    trials: [{ index: 0, strategy, seed, rotationMode, figureSelection, referenceMemory: true }],
    participantDialogueProfile: V39_PARTICIPANT_PROFILE, v39Pin: resolved.pin, participantModelPin: modelPin,
    openingMode: 'scripted_v1', initialObservationGeneration: 'structured_outputs_v2', memoryPruneVersion: 'claim_prune_v3',
    participantRuntimeProfile: PARTICIPANT_PRODUCTION_PROFILE, rotationMemory: rotation,
  });
  const h = await start();
  const initial = h.latest() as RawBaseRecord;
  const ownerId = 'a'.repeat(64);
  let state: BaseOwnerState = { schemaVersion: 'base_owner_v1', ownerId, activeKey: null, revision: 0, admissions: {} };
  let loseAck = false;
  const writers: ((value: RawBaseRecord) => Promise<void>)[] = [];
  const create = () => createBaseAssignmentSession({
    ownerId, adapter: 'worker_binding', now: Date.now, newId: () => '98c8c7e9-289a-4699-b1a0-469241401016',
    async readConfig() { return null; },
    async readPlan() { return { plan, receptionId: '1cf03261-d957-43ca-bbef-20d991cae6e0', trialIndex: 0 }; },
    store: {
      async read() { return { kind: 'state', state: structuredClone(state) }; },
      async readRecord() { return structuredClone(state.admissions.initial?.record ?? null); },
      async compareAndSwap(expected, next) {
        if (state.revision !== expected) return false;
        state = structuredClone(next);
        if (loseAck) { loseAck = false; throw Error('ack_lost'); }
        return true;
      },
    },
    async makeTask({ v39Pin, onPersist, restore }) {
      assert.deepEqual(v39Pin, resolved.pin);
      writers.push(onPersist);
      if (!restore) await onPersist(initial);
      return h.task;
    },
  });
  const first = create();
  await assert.rejects(first.start({ version: 2, v39Pin: resolved.pin }), { code: 'invalid_request' });
  await first.start({ version: 2 });
  await create().restore();
  h.task.message('次は？', 'first');
  await finish(h);
  for (const r of h.saves.slice(1)) {
    loseAck = true;
    await assert.rejects(writers[1](r as RawBaseRecord));
    await writers[1](r as RawBaseRecord);
  }
  await assert.rejects(writers[0](initial), { code: 'trial_unavailable' });
  const published = state.admissions.initial!.record!;
  assert.equal((published.events as unknown[]).length, 3);
  const broken = { ...published, options: { ...published.options, profileSha256: 'a'.repeat(64) } };
  assert.throws(() => validateBoundBaseRecord(broken, published.assignment), { code: 'assignment_record_invalid' });
});
