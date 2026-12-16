import assert from 'node:assert/strict';
import test from 'node:test';
import { LONG_NAME } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { additions, probes, runMockScenes } from '../dialogue-model/runtime/diagnostics/v41-validation/scenes.ts';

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
