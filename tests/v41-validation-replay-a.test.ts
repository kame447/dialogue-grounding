import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { recognitionReplay } from '../dialogue-model/runtime/diagnostics/v41-validation/replay-a.ts';

const key = { trial: 2, id: 'sample', repeat: 2 };
const meta = { ...key, stage: 'recognition', cohort: 'main', seq: 4, condition: null };
const messages = [{ role: 'system', content: 'fixture' }] as const;
const line = JSON.stringify({ ...meta, messages });
const response = JSON.stringify({ ...meta, model: 'gpt-6.1-terra', text: 'saved' });
const requestSha256 = createHash('sha256').update(JSON.stringify({ purpose: 'dialogue_turn', messages })).digest('hex');
const log = JSON.stringify({ ...meta, done: 1, event: 'settle', error: null, status: 200, requestSha256 });

test('A is served once locally and only subsequent B/C/D requests reach the live dispatch', async () => {
  const calls: string[] = [];
  const dispatch = recognitionReplay([line], [response], [log])(key, async stage => { calls.push(stage); return stage; });
  assert.equal(await dispatch('recognition', messages, 100), 'saved');
  for (const stage of ['evaluation', 'selection', 'generation', 'generation'] as const)
    assert.equal(await dispatch(stage, messages, 100), stage);
  await assert.rejects(dispatch('recognition', messages, 100), /recognition_mismatch/u);
  assert.deepEqual(calls, ['evaluation', 'selection', 'generation', 'generation']);
});

test('a changed byte, wrong digest or wrong repeat cannot dispatch a call', async () => {
  let calls = 0;
  const live = async () => { calls++; return 'unexpected'; };
  const replay = recognitionReplay([line], [response], [log]);
  assert.throws(() => replay({ ...key, repeat: 1 }, live), /recognition_source/u);
  assert.throws(() => recognitionReplay([line], [], [log])(key, live), /recognition_source/u);
  assert.throws(() => recognitionReplay([line, line], [response], [log]), /duplicate_recognition/u);
  for (const attempt of [replay, recognitionReplay([line], [response], [log.replace(requestSha256, 'different')])]) {
    const dispatch = attempt(key, live);
    const input = attempt === replay ? [{ content: 'fixture', role: 'system' }] as const : messages;
    await assert.rejects(dispatch('recognition', input, 100), /recognition_mismatch/u);
    await assert.rejects(dispatch('generation', messages, 100), /missing_recognition/u);
  }
  assert.equal(calls, 0);
});
