import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { LONG_NAME } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { additions, type probes } from '../dialogue-model/runtime/diagnostics/v41-validation/scenes.ts';
import { prepareDPlan, type DPlan } from '../dialogue-model/runtime/diagnostics/v41-validation/d-compare.ts';
import { checkExamples, singleStages } from '../dialogue-model/runtime/diagnostics/v41-validation/int-units.ts';
import { dryRun } from '../dialogue-model/runtime/diagnostics/v41-validation/int-plan.ts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

test('v41 D screen includes both voices, punctuation differences, embedded LF and every turn', () => {
  for (const text of ['じゃあ多分それかな？', 'じゃあ、 多分それかな。', '多分それっぽいかも！', 'くちばしか なるほど？'])
    assert.throws(() => checkExamples([{ text: '最初' }, { text }, { text: '最後' }]), /h0_example_overlap/);
  assert.doesNotThrow(() => checkExamples([{ text: '横に大きいひれが二つあるね。' }]));
});

test('v41 offline preflight freezes both byte representations, labels downstream requests and rejects D hash drift', async () => {
  // No private fixtures, Git checkout or account required by this test.
  const samples = {} as Parameters<typeof probes>[0];
  for (const id of additions) samples[id] = id.startsWith('p3-') ? ['テスト_' + id] : [id === 'accept' ? LONG_NAME : '前の発話', 'テスト_' + id];
  const { summary, requestsText, dPlanText } = await dryRun(samples, true);
  assert.equal(summary.realCalls, 0);
  assert.equal(summary.mockCalls, summary.entries.reduce((n, e) => n + e.repeats, 0));
  assert.equal(summary.requestsSha256, sha(requestsText));
  assert.equal(summary.dPlanSha256, sha(dPlanText));
  if (summary.previews.length) {
    assert.ok(summary.previews.every(c => c.before !== c.after && c.error.startsWith('invalid_v41_recognition:')));
    assert.throws(() => singleStages(), /invalid_v41_recognition:/);
  }
  const lines = requestsText.trimEnd().split('\n');
  assert.equal(lines.length, summary.entries.length);
  for (const [i, row] of summary.entries.entries()) {
    const { messages } = JSON.parse(lines[i]);
    const wire = JSON.stringify({ purpose: 'dialogue_turn', messages });
    assert.equal(row.bytes, Buffer.byteLength(wire));
    assert.equal(row.messagesSha256, sha(JSON.stringify(messages)));
    assert.equal(row.rpcSha256, sha(wire));
    assert.equal(row.images, Number(row.stage === 'recognition' || row.stage === 'generation'));
    if (row.group === 'pair') assert.equal(row.dependsOnReply, row.stage !== 'recognition');
  }
  const of = (group: string) => summary.entries.filter(e => e.group === group);
  assert.equal(new Set(of('pair').map(e => e.scene)).size, 24);
  for (const scene of new Set(of('pair').map(e => e.scene))) {
    const pair = of('pair').filter(e => e.scene === scene);
    assert.deepEqual(pair.filter(e => e.stage === 'generation').map(e => e.condition), ['bypass-enabled', 'repair-first']);
    assert.equal(pair.filter(e => e.stage === 'recognition').length, 1);
  }
  const restored = of('restore');
  assert.equal(restored.length, 14);
  assert.deepEqual(restored.slice(0, 7).flatMap((e, i) => e.rpcSha256 === restored[i + 7].rpcSha256 ? [] : [i]), [5]);
  assert.equal(restored[5].stage, 'generation');
  assert.equal(restored[6].stage, 'final_submission');
  assert.deepEqual(of('v40').map(e => e.stage), Array(3).fill(['recognition', 'generation', 'generation']).flat());
  const dPlan: DPlan = JSON.parse(dPlanText);
  assert.equal(new Set(of('D').map(e => e.messagesSha256)).size, 8);
  assert.ok(dPlan.scenes.every(s => s.group === 'verify' && !s.source));
  dPlan.scenes[0].requestSha256 = { H0: '0'.repeat(64) };
  await assert.rejects(prepareDPlan(dPlan, true), /request_hash/);
});
