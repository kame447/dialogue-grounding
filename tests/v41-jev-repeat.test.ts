import assert from 'node:assert/strict';
import test from 'node:test';
import { repeatProbes } from '../dialogue-model/runtime/diagnostics/v41-validation/scenes.ts';
import { capturePair } from '../dialogue-model/runtime/diagnostics/v41-validation/mock-worker.ts';

test('P3 controls share the same prior AI hold and score the current recognition separately', async () => {
  const cases = repeatProbes({ base: ['a', 'b'], point: 'p', eligible: 'c', no_information: 'd', unclear: 'e' });
  assert.equal(cases.length, 3);
  for (const { scene, repeat } of cases) {
    assert.deepEqual(scene.publicTurns.slice(0, 6), cases[0].scene.publicTurns.slice(0, 6));
    assert.deepEqual(scene.prior, cases[0].scene.prior);
    assert.equal(scene.prior.issues[0].gap?.gapLabel, 'undetermined');
    const { result } = await capturePair(scene, 'hold', 'v41');
    assert.equal(result.pass, repeat === 'eligible');
    for (const { checks } of result.conditions) {
      for (const key of ['no_hold_on_explicit', 'previous_ai_hold_recognized'])
        assert.equal(checks.find(c => c.key === key)?.pass, true);
      assert.equal(checks.find(c => c.key === 'ai_hold_selected')?.pass, repeat === 'eligible');
    }
    // v41 C: an undetermined issue offers gather, not P1; a P1 choice there is outside the candidates.
    assert.equal((await capturePair(scene, 'gather', 'v41')).result.pass, true);
    const outside = (await capturePair(scene, 'repair_now', 'v41')).result;
    assert.ok(outside.conditions.every(c => c.visual?.trace.selection?.status === 'unavailable' &&
      c.decisionRequests.filter(r => r.stage === 'selection').length === 2));
  }
});
