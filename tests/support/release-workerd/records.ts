import assert from 'node:assert/strict';
import type { Reception, ReceptionPlanV3 } from '../../../dialogue-model/runtime/v2/reception.ts';
import { sessionId } from '../../../workers/tangram-experiment/src/session-cookie.ts';
import { Participant, type Lab } from '../v39-workerd/run.ts';

export const legacy = ['v36', 'v39', 'v40'] as const;
type Legacy = typeof legacy[number];
export type Staged = 'v41' | 'v42';
type Version = Legacy | Staged;
type Approved = { p: Participant; version: Version; plan: ReceptionPlanV3 };

// Use the release contract as the oracle, independently of the two bundles under test.
function label(v: Version) {
  return v + (v === 'v36' || v === 'v39' ? '_jev_strategy' : v === 'v40' ? '_visual_strategy' : '_staged_strategy');
}
export const profile = (v: Version) => 'participant_dialogue_' + label(v);

export async function settings(lab: Lab, current: Version, staged?: Staged) {
  const html = await lab.html('/admin/reception-settings');
  const form = html.split('action="/admin/reception-settings/dialogue-profile"')[1]?.split('</form>')[0];
  assert.ok(form);
  const choices = [...form.matchAll(/<button name="value" value="([^"]+)">([^<]+)<\/button>/gu)];
  const expected = staged ? [...legacy, staged] : legacy;
  assert.deepEqual(choices.map(m => [m[1], m[2]]), expected.map(v => [profile(v), label(v)]));
  assert.ok(html.includes('新規受付の対話バージョン：' + label(current) + '</p>'));
  return form.match(/name="expectedRevision" value="(\d+)"/u)?.[1];
}

// The admin HTTP approval only returns success. Read the actual frozen plan from the local owner
// before any start request, using the same RPC used by the Worker. No production route is added.
type Owner = { adminReception(): Promise<Reception | null>; adminRecord(id: string): Promise<unknown> };
const owners = new WeakMap<Participant, { instance: Lab['instance']; stub: Owner }>();
async function owner(p: Participant) {
  const name = sessionId(p.cookie);
  const { instance } = p.lab;
  assert.ok(name && instance);
  // A new workerd process needs a fresh RPC stub. Reuse it within a process.
  const cached = owners.get(p);
  if (cached?.instance === instance) return cached.stub;
  const ns = await instance.getDurableObjectNamespace('NAMING_SESSIONS', 'tangram');
  const stub = ns.get(ns.idFromName(name)) as unknown as Owner;
  owners.set(p, { instance, stub });
  return stub;
}

async function reception(p: Participant) {
  const r = await (await owner(p)).adminReception();
  assert.ok(r && r.number === p.number && (!p.id || r.receptionId === p.id));
  return r;
}

export async function waiting(p: Participant) {
  const r = await reception(p);
  assert.equal(r.status, 'pending');
  assert.equal(r.plan, null);
}

export async function approve(lab: Lab, version: Version, existing?: Participant): Promise<Approved> {
  const p = existing ?? new Participant(lab);
  if (!existing) await p.enter();
  await waiting(p);
  await p.permit(profile(version), 0);
  const { status, plan, trials } = await reception(p);
  assert.equal(status, 'approved');
  assert.equal(trials.length, 0);
  assert.ok(plan?.schemaVersion === 'reception_plan_v3');
  assert.equal(plan.participantDialogueProfile, profile(version));
  assert.equal(plan.participantModelPin?.schemaVersion, 'participant_model_pin_v3');
  assert.deepEqual(Object.keys(plan).filter(key => /^v\d+Pin$/u.test(key)), version === 'v36' ? [] : [version + 'Pin']);
  if (version !== 'v36') {
    const pin = Reflect.get(plan, version + 'Pin');
    assert.equal(pin.version, version + '_pin_v1');
    assert.match(pin.profileSha256, /^[a-f0-9]{64}$/u);
  }
  assert.deepEqual(plan.order, ['repair-first', 'bypass-enabled']);
  return { p, version, plan: structuredClone(plan) };
}

export async function frozen({ p, plan }: Approved) {
  assert.deepEqual((await reception(p)).plan, plan);
}

// Check the owner and both downloadable representations, including the first trial after the second starts.
export async function records(a: Approved, count: 1 | 2) {
  const { p, version: v, plan } = a;
  await frozen(a);
  const bundle = await p.lab.admin('/admin/reception/' + p.id + '/records.json');
  assert.equal(bundle.status, 200);
  const all = await bundle.json() as {
    schemaVersion: string; receptionId: string; conditionOrder: string[];
    trials: { state: string; record: { recordId: string } | null }[];
  };
  assert.equal(all.schemaVersion, 'reception_record_bundle_v1');
  assert.equal(all.receptionId, p.id);
  assert.deepEqual(all.conditionOrder, plan.order);
  assert.deepEqual(all.trials.map(t => t.state), ['recorded', count === 1 ? 'not_started' : 'recorded']);
  const saved: Saved[] = [];
  for (let i = 0; i < count; i++) {
    const item = all.trials[i].record;
    assert.ok(item);
    if (i === count - 1) assert.equal(item.recordId, p.record);
    const response = await p.lab.admin('/admin/record/' + item.recordId + '.json');
    assert.equal(response.status, 200);
    const record = await response.json() as Saved;
    assert.deepEqual(record, item);
    const { participantRole, ...raw } = record;
    assert.ok(participantRole);
    assert.deepEqual(JSON.parse(JSON.stringify(await (await owner(p)).adminRecord(item.recordId))), raw);
    const { options, assignment: { source } } = record;
    assert.equal(source.receptionId, p.id);
    assert.equal(source.trialIndex, i);
    assert.equal(record.strategy, plan.order[i]);
    assert.deepEqual(source.plan, plan);
    assert.equal(options.participantDialogueProfile, profile(v));
    assert.equal(options.runtimeVersion, 'dialogue_' + label(v) + '_v1');
    assert.equal(options.generationVersion, 'terra_generation_' + label(v) + '_v1');
    assert.deepEqual(options.participantModelPin, plan.participantModelPin);
    assert.deepEqual(record.jevLedger.pin, plan.participantModelPin);
    assert.match(options.profileSha256, /^[a-f0-9]{64}$/u);
    assert.deepEqual(Object.keys(record).filter(k => /^v\d+Snapshot$/u.test(k)), v === 'v36' ? [] : [v + 'Snapshot']);
    if (v !== 'v36') {
      assert.equal(options.profileSha256, Reflect.get(plan, v + 'Pin').profileSha256);
      assert.equal(Reflect.get(record, v + 'Snapshot').profileSha256, options.profileSha256);
    }
    assert.equal(record.events.length, 1 + record.jevTraces.length * 2);
    for (const [index, trace] of record.jevTraces.entries()) {
      assert.equal(trace.status, 'committed');
      if (v === 'v36' || v === 'v39') continue;
      const d = trace.research.visualDecision;
      assert.equal(d.status, 'ok');
      if (v === 'v40') assert.equal(d.version, 'terra_visual_decision_v1');
      else {
        assert.equal(d.version, 'terra_' + v + '_recognition_v1');
        for (const stage of ['evaluation', 'selection'] as const) {
          assert.equal(d[stage].version, 'terra_' + v + '_' + stage + '_v1');
          assert.equal(d[stage].status, index ? 'ok' : 'not_called');
        }
      }
    }
    saved.push(record);
  }
  return saved;
}

type Stage = { status: string; version: string };
type Saved = {
  recordId: string; updatedAt: string; status: string; participantRole: unknown; strategy: string;
  assignment: { source: { receptionId: string; trialIndex: number; plan: ReceptionPlanV3 } };
  options: { participantDialogueProfile: string; runtimeVersion: string; generationVersion: string;
    profileSha256: string; participantModelPin: unknown };
  jevLedger: { pin: unknown }; events: unknown[];
  jevTraces: { status: string; research: { visualDecision: Stage & { evaluation: Stage; selection: Stage } } }[];
};

export async function resume(a: Approved, before: Saved[]) {
  const { p } = a;
  const count = p.lab.upstream.posts.length;
  const state = await p.state();
  assert.equal(state.reception.number, p.number);
  assert.equal(state.reception.status, 'in_progress');
  assert.equal(state.trial.sessionId, p.record);
  assert.equal(state.trial.aiStatus, 'idle');
  const after = await records(a, before.length === 2 ? 2 : 1);
  for (const [i, old] of before.entries()) {
    // /api/state can write the current record again. No other fields may change.
    const { updatedAt, ...restored } = after[i];
    const { updatedAt: prior, ...original } = old;
    assert.deepEqual(restored, original);
    assert.ok(Date.parse(updatedAt) >= Date.parse(prior));
  }
  assert.equal(p.lab.upstream.posts.length, count);
}
