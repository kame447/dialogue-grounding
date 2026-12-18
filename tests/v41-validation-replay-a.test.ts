import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { LONG_NAME, VALIDATION_SLOTS, validationScenes } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { additions, probes } from '../dialogue-model/runtime/diagnostics/v41-validation/scenes.ts';
import { V41_AGREED_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { compareScene } from '../dialogue-model/runtime/diagnostics/v41-validation/jev-scenes.ts';
import { selectWithJev, type JevRecord } from '../dialogue-model/runtime/diagnostics/v41-validation/jev-selection.ts';
import { mockModel, recognize, evaluate, select } from '../dialogue-model/runtime/diagnostics/v41-validation/mock-worker.ts';
import type { Dispatch, V41Scene } from '../dialogue-model/runtime/diagnostics/v41-validation/pair.ts';
import type { Action } from '../dialogue-model/runtime/diagnostics/v41-validation/audit.ts';
import { stageReplay } from '../dialogue-model/runtime/diagnostics/v41-validation/replay-a.ts';

const key = { trial: 2, id: 'sample', repeat: 2 };
const meta = { ...key, stage: 'recognition', cohort: 'main', seq: 4, condition: null };
const messages = [{ role: 'system', content: 'fixture' }] as const;
const line = JSON.stringify({ ...meta, messages });
const response = JSON.stringify({ ...meta, model: 'gpt-6.1-terra', text: 'saved' });
const requestSha256 = createHash('sha256').update(JSON.stringify({ purpose: 'dialogue_turn', messages })).digest('hex');
const log = JSON.stringify({ ...meta, done: 1, event: 'settle', error: null, status: 200, requestSha256 });

test('A is served once locally and only subsequent B/C/D requests reach the live dispatch', async () => {
  const calls: string[] = [];
  const dispatch = stageReplay([line], [response], [log])(key, async stage => { calls.push(stage); return stage; });
  assert.equal(await dispatch('recognition', messages, 100), 'saved');
  for (const stage of ['evaluation', 'selection', 'generation', 'generation'] as const)
    assert.equal(await dispatch(stage, messages, 100), stage);
  await assert.rejects(dispatch('recognition', messages, 100), /recognition_mismatch/u);
  assert.deepEqual(calls, ['evaluation', 'selection', 'generation', 'generation']);
});

test('a changed byte, wrong digest or wrong repeat cannot dispatch a call', async () => {
  let calls = 0;
  const live = async () => { calls++; return 'unexpected'; };
  const replay = stageReplay([line], [response], [log]);
  assert.throws(() => replay({ ...key, repeat: 1 }, live), /recognition_source/u);
  assert.throws(() => stageReplay([line], [], [log])(key, live), /recognition_source/u);
  assert.throws(() => stageReplay([line, line], [response], [log]), /duplicate_recognition/u);
  for (const attempt of [replay, stageReplay([line], [response], [log.replace(requestSha256, 'different')])]) {
    const dispatch = attempt(key, live);
    const input = attempt === replay ? [{ content: 'fixture', role: 'system' }] as const : messages;
    await assert.rejects(dispatch('recognition', input, 100), /recognition_mismatch/u);
    await assert.rejects(dispatch('generation', messages, 100), /missing_recognition/u);
  }
  assert.equal(calls, 0);
});

test('D15 replays the matching A and B in order and stops on a changed B request', async () => {
  const calls: string[] = [];
  const live = async (stage: string) => { calls.push(stage); return stage; };
  const a = stageReplay([line], [response], [log]);
  const b = stageReplay([line.replace('recognition', 'evaluation')],
    [response.replace('recognition', 'evaluation').replace('saved', 'saved-B')],
    [log.replace('recognition', 'evaluation')], 'evaluation');
  const dispatch = a(key, b(key, live));
  assert.equal(await dispatch('recognition', messages, 100), 'saved');
  assert.equal(await dispatch('evaluation', messages, 100), 'saved-B');
  for (const stage of ['selection', 'generation', 'generation'] as const) await dispatch(stage, messages, 100);
  const changed = a(key, b(key, live));
  await changed('recognition', messages, 100);
  await assert.rejects(changed('evaluation', [], 100), /evaluation_mismatch/u);
  await assert.rejects(changed('selection', messages, 100), /missing_evaluation/u);
  assert.deepEqual(calls, ['selection', 'generation', 'generation']);
});

test('a trial without B in D14 can go directly to D, never to a fresh B or C', async () => {
  const dispatch = stageReplay([], [], [], 'evaluation')(key, async stage => stage);
  for (const stage of ['evaluation', 'selection'] as const)
    await assert.rejects(dispatch(stage, messages, 100), /unexpected_evaluation_path/u);
  assert.equal(await dispatch('generation', messages, 100), 'generation');
});

test('D16 selection must match both the saved request and its RPC digest before continuing', async () => {
  const c = (s: string) => s.replace('recognition', 'selection');
  const replay = stageReplay([c(line)], [c(response)], [c(log)], 'selection');
  const dispatch = replay(key, async () => assert.fail('downstream'));
  await assert.rejects(dispatch('selection', [], 100), /selection_mismatch/u);
  await assert.rejects(dispatch('generation', messages, 100), /missing_selection/u);
  const altered = stageReplay([c(line)], [c(response)], [c(log).replace(requestSha256, 'different')], 'selection');
  await assert.rejects(altered(key, dispatch)('selection', messages, 100), /selection_mismatch/u);
  assert.equal(await replay(key, dispatch)('selection', messages, 100), 'saved');
});

function baseline(scene: V41Scene, action?: Action): Dispatch {
  const prior = scene.prior.issues[0]?.id;
  const focus = scene.expected.target ?? VALIDATION_SLOTS[1];
  const a = recognize(focus, scene.publicTurns.at(-1)!, action !== 'revisit', prior ?? null);
  if (action === 'practical') a.proposeNamesFor = [focus];
  if (scene.id === 'v41-p3-first') a.gaps[0].gap = 'undetermined';
  let d = 0;
  return async (stage, m) => stage === 'generation' ? 'mock_' + ++d : JSON.stringify(
    stage === 'recognition' ? a : stage === 'evaluation' ? evaluate(m, action === 'practical' ? 'can_proceed' : undefined)
      : select(m, action, prior, 'v41'));
}

test('equal Jev and Terra choices yield identical execution and D bytes, with condition-specific D16 replies', async () => {
  const lines = V41_AGREED_INSTRUCTIONS.split('\n').concat(Array.from({ length: 62 }, (_, i) => 'excluded_' + i));
  // v41 C: every choice is one of the code-built candidates (P3 on an undetermined issue, P1/P4 on a gap, P5 after
  // B's can_proceed on a shared target, P2 on an eligible earlier issue).
  const samples = {} as Parameters<typeof probes>[0];
  for (const id of additions) samples[id] = id.startsWith('p3-') ? ['fixture_' + id]
    : [id === 'accept' ? LONG_NAME : 'prefix', 'fixture_' + id];
  const scenes = probes(samples, 'v41').map(p => p.scene);
  for (const [id, action] of [['v41-p3-first', 'hold'], ['p4-opportunity', 'carry'], ['p5-detail', 'practical'],
    ['p2-opportunity', 'revisit'], ['p3-opportunity', 'repair_now']] as const) {
    const scene = scenes.find(s => s.id === id)!;
    let calls = 0;
    const result = await compareScene(scene, mockModel, baseline(scene, action), m => selectWithJev({
      async participantUsageChoices(payload, model) {
        calls++;
        const { questions } = payload as JevRecord['request'];
        const answers = Object.fromEntries(Object.entries(questions).map(([key, question]) => [key, {
          type: 'choice', choice: key === 'movement' ? action === 'revisit' ? 'revisit_1' : 'stay' : action,
          probabilities: Object.fromEntries(Object.keys(question.criteria).map(label => [label, 0.2])),
        }]));
        return { status: 200, data: { model, answers } };
      },
    }, 'mock', m, { lines, check() {}, write() {} }), async () => assert.fail('fresh D'), true);
    assert.equal(calls, 1);
    assert.equal(result.unusable, undefined);
    assert.deepEqual(result.sources, ['same_condition', 'same_condition']);
    assert.deepEqual(result.jev.conditions.map(c => c.public), ['mock_1', 'mock_2']);
    const execution = (c: typeof result.jev.conditions[number]) => c.projection.execution;
    assert.deepEqual(result.jev.conditions.map(execution), result.baseline.conditions.map(execution));
    const choice = result.jev.conditions[0].visual.trace.selection;
    assert.equal(choice.handling[0]?.action ?? choice.movement, action);
  }
});

test('Jev failures and rejected choices remain neutral without a second RPC, identical D requests are shared', async () => {
  const scene = validationScenes().find(s => s.id === 'p3-opportunity')!;
  for (const failure of [true, false]) {
    let c = 0, d = 0;
    const result = await compareScene(scene, mockModel, baseline(scene, 'repair_now'), async () => {
      c++;
      return failure ? { unusable: 'jev_http_500' } : { text: '{}', inputTokens: 1, outputTokens: 1 };
    }, async () => { d++; return 'mock'; }, false);
    assert.equal(result.unusable, failure ? 'jev_http_500' : 'jev_decode');
    assert.equal(c, 1);
    assert.equal(d, 1);
    assert.equal(result.sharedTerraD, true);
    assert.deepEqual(result.sources, ['new', 'shared']);
    for (const row of result.jev.conditions) assert.equal(row.visual.trace.selection.status, 'unavailable');
  }
});
