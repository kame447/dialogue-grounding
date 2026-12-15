import assert from 'node:assert/strict';
import test from 'node:test';
import { mechanismBoard, validationScenes, VALIDATION_SLOTS, LONG_NAME } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { validateObservationMemo } from '../dialogue-model/runtime/observation/observe.ts';
import { buildEvidenceTable } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { currentNamingAgreement, namingSourceIds } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';

test('synthetic cases use a real rendered image and no shape answer hidden in the memo', () => {
  const { own, observationMemo } = mechanismBoard();
  const png = Buffer.from(own.ownImage.base64, 'base64');
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 960);
  assert.equal(png.readUInt32BE(20), 420);
  assert.equal(validateObservationMemo(observationMemo, own).figures.length, 3);
  assert.ok(observationMemo.figures.every(f => f.holistic.length === 0 && f.analytic.shapes.length === 0 && f.rotation === undefined));
});

test('oracles have public antecedents, preserve the comparator agreement, and never contain future evidence', () => {
  const scenes = validationScenes();
  assert.equal(new Set(scenes.map(s => s.id)).size, scenes.length);
  assert.equal(scenes.filter(s => s.expected.selection).length, 13);
  for (const scene of scenes) {
    assert.equal(scene.provenance, 'synthetic_mechanism');
    assert.equal(scene.publicTurns.at(-1)?.speaker, 'human');
    const evidence = buildEvidenceTable({ publicTurns: scene.publicTurns, quotes: namingSourceIds(scene.prior.naming), existingIssues: scene.prior.issues });
    for (const id of namingSourceIds(scene.prior.naming)) assert.ok(evidence.quotes[id], scene.id + ': ' + id);
    assert.equal(currentNamingAgreement(scene.prior.naming, VALIDATION_SLOTS[0])?.proposal.name, 'スカートの人');
    const through = scene.publicTurns.at(-1)!.turn;
    assert.ok(scene.prior.issues.every(i => !i.resolution || i.resolution.turn <= through));
    for (const issue of scene.prior.issues) for (const attempt of issue.attempts) {
      assert.ok(attempt.turn < through);
      assert.ok(attempt.evidence.every(q => evidence.quotes[q] && evidence.quotes[q]!.turn < attempt.turn));
    }
    assert.ok(scene.prior.naming.agreements.every(a => a.turn <= through));
  }
  const full = scenes.find(s => s.id === 'full-literal-name')!;
  assert.equal(full.publicTurns.at(-1)?.text, LONG_NAME + 'でいいかな');
  assert.equal(full.expected.name, LONG_NAME);
  const construal = scenes.find(s => s.id === 'construal-is-not-proposal')!;
  assert.match(construal.publicTurns.at(-1)!.text, /みたいにも見える/u);
  assert.equal(construal.expected.noHumanProposal, true);
});

test('the overflow fixture exceeds 40000 characters before projection and keeps the same immediate naming context', () => {
  const scene = validationScenes().find(s => s.id === 'over-40000')!;
  assert.ok(JSON.stringify(scene.prior).length > 40_000);
  assert.ok(scene.prior.issues.every(i => i.resolution !== null));
  assert.equal(scene.publicTurns.at(-1)?.text, LONG_NAME + 'でいいかな');
  assert.ok(scene.publicTurns.slice(-5).some(t => t.text.includes('二つの尖り')));
  assert.equal(scene.previousAttention.center, VALIDATION_SLOTS[1]);
});
