import assert from 'node:assert/strict';
import test from 'node:test';
import { V36_PARTICIPANT_PROFILE as v36, V37_PARTICIPANT_PROFILE as v37, V38_PARTICIPANT_PROFILE as v38 } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { V39_PARTICIPANT_PROFILE as v39, V39_PIN_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { approveReception, canonicalReceptionProtocolV3, createReception, receptionProtocolSha256, validateReceptionPlan } from '../dialogue-model/runtime/v2/reception.ts';
import { readSettings, selectableSetting, validateReceptionSettings, type SettingsStorage } from '../workers/tangram-experiment/src/admin/reception-settings.ts';

const savedAt = '2026-01-01T00:00:00.000Z';
const current = 'reception-dialogue-profile:current';
const history = 'reception-dialogue-profile:rev:0000000001';
function fixture(value: unknown) {
  const entry = { revision: 1, value, savedAt };
  const rows = new Map<string, unknown>([[current, entry], [history, structuredClone(entry)]]);
  const storage: SettingsStorage = {
    async get<T>(key: string) { return structuredClone(rows.get(key)) as T | undefined; },
    async list<T>({ prefix }: { prefix: string }) {
      return new Map([...rows].filter(([key]) => key.startsWith(prefix))) as Map<string, T>;
    },
    async put() { assert.fail('unexpected settings migration'); },
  };
  return { storage, rows, entry };
}

test('stored profiles survive storage and RPC unchanged, only explicit v36/v39 are eligible', async () => {
  for (const value of [v36, v37, v38, 'default', v39]) {
    const { storage, rows, entry } = fixture(value);
    const snapshot = structuredClone(rows);
    const settings = await readSettings(storage);
    assert.deepEqual(settings.dialogueProfile, entry);
    assert.deepEqual(validateReceptionSettings(settings), settings);
    assert.deepEqual(rows, snapshot);
    for (const env of [v36, v37, v38, v39, undefined]) {
      assert.deepEqual(selectableSetting(settings.dialogueProfile, env),
        value === v36 || value === v39 ? { value, revision: 1 } : null);
    }
  }
  assert.deepEqual(selectableSetting(undefined, v36), { value: v36, revision: 0 });
  for (const env of [undefined, v37, v38, v39, 'default', 'unknown']) assert.equal(selectableSetting(undefined, env), null);
  await assert.rejects(readSettings(fixture('unknown').storage));
  const { storage, rows } = fixture(v39);
  rows.delete(history);
  await assert.rejects(readSettings(storage));
});

test('approval copies a strict v39 pin only into v3 plans with required participant settings', async () => {
  const pending = createReception({ receptionId: '1cf03261-d957-43ca-bbef-20d991cae6e0', objectId: 'a'.repeat(64), createdAt: savedAt, number: null });
  const protocol = { schemaVersion: 'reception_protocol_v3', protocolId: '86858e4e-93d2-42f9-90ac-f47ccb8fc431', revision: 1,
    allowedOrders: [['repair-first', 'bypass-enabled']], seedPolicy: 'shared', referenceMemory: true,
    betweenTrials: 'none', receptionNumberFormat: 'daily_seq3', rotationMode: 'relative_90_180_270', figureSetPolicy: 'shared',
    figureSelection: { mode: 'custom', figureIds: ['F1', 'F2', 'F3'] } };
  const expected = { protocolId: protocol.protocolId, revision: 1, sha256: receptionProtocolSha256(canonicalReceptionProtocolV3(protocol)) };
  const v39Pin = { version: V39_PIN_VERSION, profileSha256: 'b'.repeat(64) } as const;
  const options = { protocol, expected, approvedAt: savedAt, expectedRevision: 0, order: 0, randomSeed: () => 211,
    participantDialogueProfile: v39, v39Pin, openingMode: 'scripted_v1', memoryPruneVersion: 'claim_prune_v3',
    participantRuntimeProfile: 'participant_production_usage_v1', initialObservationGeneration: 'structured_outputs_v2',
    terraServiceTierPolicy: 'terra_tier_pre_publication_fast_v1',
    rotationMemory: { version: 'tangram_rotation_memory_v1', dataSha256: 'a'.repeat(64), catalogRevision: 'review-final-0123456789abcdef' },
    participantModelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' },
  } as const;
  const { plan } = await approveReception(pending, options);
  assert.ok(plan?.schemaVersion === 'reception_plan_v3');
  assert.deepEqual(plan.v39Pin, v39Pin);
  assert.notEqual(plan.v39Pin, v39Pin);
  assert.deepEqual(validateReceptionPlan(structuredClone(plan)), plan);
  for (const key of ['v39Pin', 'rotationMemory', 'memoryPruneVersion', 'openingMode', 'participantModelPin',
    'participantRuntimeProfile', 'initialObservationGeneration'] as const) {
    const copy = { ...plan };
    delete copy[key];
    assert.throws(() => validateReceptionPlan(copy));
  }
  for (const pin of [null, { ...v39Pin, version: 'unknown' }, { ...v39Pin, extra: 1 }, { version: V39_PIN_VERSION },
    ...['A'.repeat(64), 'b'.repeat(63), 'z'.repeat(64)].map(profileSha256 => ({ ...v39Pin, profileSha256 }))]) {
    assert.throws(() => validateReceptionPlan({ ...plan, v39Pin: pin }));
  }
  assert.throws(() => validateReceptionPlan({ ...plan, postGenerationCheck: 'on' }));
  assert.throws(() => validateReceptionPlan({ ...plan, schemaVersion: 'reception_plan_v2',
    trials: plan.trials.map(({ figureSelection, ...trial }) => trial) }));
  const { v39Pin: removed, ...legacy } = plan;
  for (const participantDialogueProfile of [v36, v37, v38] as const) {
    await assert.rejects(approveReception(pending, { ...options, participantDialogueProfile }));
    const old: typeof plan = { ...legacy, participantDialogueProfile };
    assert.equal(JSON.stringify(validateReceptionPlan(old)), JSON.stringify(old));
  }
});
