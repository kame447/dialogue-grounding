import assert from 'node:assert/strict';
import test from 'node:test';
import { mechanismBoard } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { mockModel, recognize } from '../dialogue-model/runtime/diagnostics/v41-validation/mock-worker.ts';
import { projectEvents, type AuditOnly, type ReplayInput } from '../dialogue-model/runtime/diagnostics/v41-record-replay/record.ts';
import { monitor } from '../dialogue-model/runtime/diagnostics/v41-record-replay/inspect.ts';
import { attachReports, flags, replay } from '../dialogue-model/runtime/diagnostics/v41-record-replay/replay.ts';
import { mockPort } from '../dialogue-model/runtime/diagnostics/v41-record-replay/mock.ts';

const events = Array.from({ length: 6 }, (_, i) => ({ id: 'event-' + (i + 1), seq: i + 1, speaker: i % 2 ? 'human' : 'ai',
  text: 'PUBLIC_' + (i + 1), privateField: 'INTERNAL', ...(i === 0 && { nonReferential: true }) }));
const input: ReplayInput = { ...mechanismBoard(), events: projectEvents(events, events) };
const audit: AuditOnly = { internal: new Set(['issue_2_local_1', 'private_label']),
  afterBypass: new Set([5]), naming: [], topics: new Map() };
const check = monitor(input, audit);

test('history projection omits extra fields, rejects divergent queues and stops before an unanswered human turn', async () => {
  assert.deepEqual(Object.keys(input.events[0]), ['turn', 'speaker', 'text']);
  assert.throws(() => projectEvents(events, events.slice(1)));
  assert.throws(() => projectEvents(events, events.map(e => ({ ...e, text: 'other' }))));
  const calls: string[] = [];
  const mock = mockPort(input);
  const rows = await replay(input, check, mockModel, async (stage, messages, timeout) => {
    const wire = JSON.stringify(messages);
    assert.doesNotMatch(wire, /INTERNAL|unpublished|PUBLIC_6/u);
    if (stage === 'recognition' && calls.length) {
      assert.match(wire, /PUBLIC_3/u);
      assert.doesNotMatch(wire, /"kind":"hold"/u);
    }
    calls.push(stage);
    const result = await mock(stage, messages, timeout);
    return { ...result, text: stage === 'generation' ? 'unpublished' : result.text };
  });
  assert.deepEqual(calls, ['recognition', 'selection', 'generation', 'recovery', 'recognition', 'generation', 'recovery']);
  assert.equal(rows[0].execution.issues[0].action.kind, 'hold');
  assert.deepEqual(rows[0].attempts, ['in_progress']);
  assert.deepEqual(rows.map(r => r.turn), [3, 5]);
  assert.deepEqual(flags(rows, audit).map(r => r.afterBypass), [false, true]);
  for (const r of rows) assert.equal(r.elapsedMs, r.calls.slice(0, -1).reduce((sum, c) => sum + c.elapsedMs, 0));
});

test('monitor rejects future and private fields and wrong-side images', () => {
  const inspect = (text: string) => check('selection', [{ role: 'user', content: JSON.stringify({ text }) }], 3);
  for (const value of ['issue_2_local_1', 'private_label', 'routeChoices', 'reobservations', 'probabilities',
    'q_3_0_8', 'PUBLIC_3', 'PUBLIC_4']) assert.throws(() => inspect(value), value);
  inspect('PUBLIC_2');
  assert.throws(() => check('generation', [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'foreign' } }] }], 3));
  assert.throws(() => check('recovery', [{ role: 'user', content: 'PUBLIC_4' }], 3), /historical_publication/u);
});

test('a failed or blocked recognition cannot fall through to another dispatch', async () => {
  let attempts = 0;
  await assert.rejects(replay(input, check, mockModel, async () => { attempts++; throw Error('stop'); }), /stop/u);
  assert.equal(attempts, 1);
});

test('v41 sends B and C once, restores a neutral history and accounts for recovery separately', async () => {
  const rows = await replay(input, check, mockModel, mockPort(input, 'v41'), 'v41');
  assert.deepEqual(rows.map(r => r.calls.map(c => c.stage)), [
    ['recognition', 'evaluation', 'selection', 'generation', 'recovery'], ['recognition', 'generation', 'recovery'],
  ]);
  assert.equal(rows[0].trace.evaluation?.evaluations.length, 1);
  assert.equal(rows[0].execution.issues[0].action.kind, 'hold');
  assert.deepEqual(rows[0].attempts, ['in_progress']);
  assert.equal(rows[1].trace.evaluation?.status, 'not_called');
});

test('replays a repaired A without calling it again, and validates only reports for the exact historical speech', async () => {
  const board = { ...input, events: input.events.slice(0, 3) };
  const focus = board.own.ownAnchors[0].id;
  const raw = recognize(focus, board.events[1], false);
  raw.proposeNamesFor = [focus];
  const name = board.events[2].text;
  const report = '##提案 ' + focus + ' ' + name;
  assert.equal(attachReports(name, 'altered\n' + report), name + '\n' + report);
  let count = 0;
  const [row] = await replay(board, monitor(board, audit), mockModel, async (stage, messages) => {
    if (stage === 'recovery') assert.ok(String(messages.at(-1)?.content).endsWith('\n' + name));
    return { text: stage === 'recognition' ? (++count === 1 ? '{}' : JSON.stringify(raw))
      : stage === 'generation' ? 'unpublished' : 'altered\n' + report, inputTokens: 3, outputTokens: 1 };
  });
  assert.equal(count, 2);
  assert.equal(row.naming.proposals[0]?.name, name);
  assert.equal(row.calls.length, 4);
});
