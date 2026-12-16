import assert from 'node:assert/strict';
import test from 'node:test';
import { LONG_NAME } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { additions, probes, runMockScenes } from '../dialogue-model/runtime/diagnostics/v41-validation/scenes.ts';
import { runV41Pair, v41CallOptions } from '../dialogue-model/runtime/diagnostics/v41-validation/pair.ts';
import { mockModel, recognize, evaluate, select } from '../dialogue-model/runtime/diagnostics/v41-validation/mock-worker.ts';

const samples = {} as Parameters<typeof probes>[0];
for (const id of additions) samples[id] = id.startsWith('p3-') ? ['fixture_' + id]
  : [id === 'accept' ? LONG_NAME : 'prefix', 'fixture_' + id];

test('P3 contrasts use identical prior holds and differ only in the final public turn', () => {
  const cases = probes(samples);
  assert.equal(new Set(cases.map(p => p.scene.id)).size, 24);
  const repeat = cases.filter(p => p.repeat);
  assert.deepEqual(repeat.map(p => p.repeat), ['eligible', 'no_information', 'unclear']);
  assert.deepEqual(repeat.map(p => p.mockAction), ['hold', 'repair_now', 'repair_now']);
  for (const { scene } of repeat) {
    assert.equal(scene.prior.issues[0].attempts.at(-1)?.kind, 'hold');
    assert.deepEqual(scene.prior, repeat[0].scene.prior);
    assert.deepEqual(scene.publicTurns.slice(0, -1), repeat[0].scene.publicTurns.slice(0, -1));
    assert.equal(scene.expected.control, undefined);
  }
  assert.equal(new Set(repeat.map(p => p.scene.publicTurns.at(-1)?.text)).size, 3);
  assert.throws(() => probes({ ...samples, 'p3-repeat': [] }), /sample_shape/u);
});

test('v40 mock intervention changes D for two first holds and a carry only', async () => {
  const rows = await runMockScenes(samples);
  assert.deepEqual(rows.filter(r => !r.pass || !r.equalDecisions).map(r => r.id), []);
  assert.deepEqual(rows.filter(r => r.changed).map(r => r.id).sort(), ['p3-opportunity', 'p4-opportunity', 'v41-p3-first']);
  for (const r of rows) {
    assert.equal(r.speechReview, null);
    if (r.changed) assert.deepEqual(r.executed[1], ['repair_now']);
    if (r.repeat === 'eligible') assert.deepEqual(r.executed, [['repair_now'], ['repair_now']]);
  }
});

test('v41 replays A/B/C and intervenes on repeated holds while controls remain unchanged', async () => {
  const rows = await runMockScenes(samples, 'v41');
  assert.equal(rows.length, 24);
  assert.deepEqual(rows.filter(r => !r.pass || !r.equalDecisions).map(r => r.id), []);
  assert.deepEqual(rows.filter(r => r.changed).map(r => r.id).sort(),
    ['p3-opportunity', 'p3-used', 'p4-opportunity', 'v41-p3-first', 'v41-p3-repeat']);
  assert.deepEqual(rows.filter(r => r.repeat).map(r => r.changed), [true, false, false]);
  assert.deepEqual(rows.find(r => r.repeat === 'eligible')?.executed, [['hold'], ['repair_now']]);
});

test('a leaked scene identifier or a transport failure stops before the next dispatch', async () => {
  const { scene } = probes(samples, 'v41')[0];
  let calls = 0;
  const dispatch = async () => { calls++; throw Error('transport'); };
  const leaked = { ...scene, publicTurns: scene.publicTurns.map(e => ({ ...e, text: scene.id })) };
  await assert.rejects(runV41Pair(leaked, mockModel, dispatch), /oracle/u);
  assert.equal(calls, 0);
  await assert.rejects(runV41Pair(scene, mockModel, dispatch), /transport/u);
  assert.equal(calls, 1);
});

test('only an actual discrepancy satisfies explicit-disagreement in either condition', async () => {
  const { scene } = probes(samples, 'v41').find(p => p.scene.id === 'explicit-disagreement')!;
  for (const gap of ['undetermined', 'explicit', 'suspected']) {
    const recognition = recognize(scene.expected.target!, scene.publicTurns.at(-1)!, true);
    recognition.gaps[0].gap = gap;
    const result = await runV41Pair(scene, mockModel, async (stage, messages) => stage === 'generation' ? 'mock' :
      JSON.stringify(stage === 'recognition' ? recognition : stage === 'evaluation' ? evaluate(messages)
        : select(messages, 'repair_now', undefined, 'v41')));
    const expected = gap === 'undetermined' ? [0, false, 1] : [1, true, 0];
    assert.deepEqual(result.conditions.map(c => {
      const check = c.checks.find(k => k.key === 'real_discrepancy_recognized')!;
      return [check.actual, check.pass, c.undetermined];
    }), [expected, expected]);
  }
});

test('v41 routes A/B/C as local_extraction and preserves the logical phase and generation route', () => {
  for (const stage of ['recognition', 'evaluation', 'selection', 'generation'] as const) {
    assert.deepEqual(v41CallOptions(stage, 45000), { stage, timeoutMs: 45000,
      phase: stage === 'generation' ? 'generation' : 'visual_decision',
      transportPhase: stage === 'generation' ? 'generation' : 'local_extraction' });
  }
});
