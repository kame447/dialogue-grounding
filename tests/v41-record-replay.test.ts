import assert from 'node:assert/strict';
import test from 'node:test';
import { mechanismBoard } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { mockModel, recognize, evaluate, select } from '../dialogue-model/runtime/diagnostics/v41-validation/mock-worker.ts';
import { projectEvents, type AuditOnly, type ReplayInput } from '../dialogue-model/runtime/diagnostics/v41-record-replay/record.ts';
import { monitor } from '../dialogue-model/runtime/diagnostics/v41-record-replay/inspect.ts';
import { attachReports, flags, replay, pairedReplay, type Complete } from '../dialogue-model/runtime/diagnostics/v41-record-replay/replay.ts';
import { V41_AGREED_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { readAgreed } from '../dialogue-model/runtime/diagnostics/v41-validation/audit.ts';
import type { JevRecord } from '../dialogue-model/runtime/diagnostics/v41-validation/jev-selection.ts';
import type { Stage } from '../dialogue-model/runtime/diagnostics/v41-record-replay/inspect.ts';
import { runRecord, limits, meterJev } from '../dialogue-model/runtime/diagnostics/v41-record-replay/run-live.ts';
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
  assert.deepEqual(calls, ['recognition', 'generation', 'recovery', 'recognition', 'generation', 'recovery']);
  assert.ok(rows.every(row => !Object.hasOwn(row.trace, 'selection')));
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

const jevModel = 'typesafe/jev-1.14-20261014';
const lines = process.env.V41_AGREED_PATH ? readAgreed(process.env.V41_AGREED_PATH)
  : V41_AGREED_INSTRUCTIONS.split('\n').concat(Array.from({ length: 62 }, (_, i) => 'excluded_line_' + (129 + i)));
const syntheticAudit: AuditOnly = { ...audit, internal: new Set(['private_label']) };

async function compare(board: ReplayInput, complete: Complete, choose: (payload: JevRecord['request']) => string | number) {
  const log: Record<string, any[]> = {};
  let request: { turn: number; stage: Stage };
  const summary = await runRecord({ input: board, audit: syntheticAudit }, lines, { model: mockModel, proxy: {
    async participantUsagePolicyV3() {
      return { schemaVersion: 'participant_model_pin_v3', terraModelId: mockModel, jevModelId: jevModel };
    },
    async participantUsageGeneration(payload, model) {
      assert.equal(model, mockModel);
      const { messages } = payload as { messages: Parameters<Complete>[1] };
      const result = await complete(request.stage, messages, 45000);
      return { status: 200, data: { model, choices: [{ message: { content: result.text } }],
        usage: { prompt_tokens: 7, completion_tokens: 2 }, serviceTier: { requested: 'fast', served: 'fast' } } };
    },
    async participantUsageChoices(payload, model) {
      assert.equal(model, jevModel);
      const raw = payload as JevRecord['request'];
      const choice = choose(raw);
      if (typeof choice === 'number') return { status: choice };
      const answers = Object.fromEntries(Object.entries(raw.questions).map(([key, q]) => [key, {
        type: 'choice', choice: key === 'movement' ? 'stay' : choice,
        probabilities: Object.fromEntries(Object.keys(q.criteria).map(label => [label, label === 'hold' ? 0.7 : 0.075])),
      }]));
      return { status: 200, data: { model, answers, id: 'mock', usage: { cost: 0.00001, prompt_tokens: 1800, completion_tokens: 5 } } };
    },
  } }, limits[44], (file, row) => {
    (log[file] ??= []).push(row);
    if (file === 'requests') request = row as typeof request;
  }, () => {});
  return { log, summary };
}

test('paired replay uses identical A/B/C inputs and shares only byte-identical generation calls within the turn', async () => {
  const baseline: string[] = [];
  const legacy = mockPort(input, 'v41');
  await replay(input, monitor(input, syntheticAudit), mockModel, async (stage, messages, timeout) => {
    baseline.push(JSON.stringify([stage, messages]));
    return legacy(stage, messages, timeout);
  }, 'v41');
  const mock = mockPort(input, 'v41');
  const original: string[] = [];
  let state = '', replies = 0;
  const { log, summary } = await compare(input, async (stage, messages, ms) => {
    if (stage === 'selection') state = String(messages[1].content);
    if (stage !== 'generation' || ++replies !== 2) original.push(JSON.stringify([stage, messages]));
    const result = await mock(stage, messages, ms);
    if (stage === 'generation') result.text = 'unpublished_' + replies;
    return result;
  }, payload => {
    assert.equal(payload.state, state);
    // v41 C: the issue is undetermined, so P1 is not offered; the non-P3 candidate is gather.
    return 'gather';
  });
  assert.deepEqual(original, baseline);
  assert.equal(summary.jev.calls, 1);
  assert.equal(summary.jev.unusable, 0);
  assert.equal(summary.terra.calls, 9);
  assert.equal(log['jev-selection'][0].answers.handling_1.probabilities.hold, 0.7);
  const [first, second] = log.results;
  assert.deepEqual(first.calls.map((c: { stage: Stage }) => c.stage),
    ['recognition', 'evaluation', 'selection', 'generation', 'generation', 'recovery']);
  assert.deepEqual(first.attempts, ['in_progress']);
  assert.deepEqual(first.comparison.terra.trace.evaluation, first.comparison.jev.trace.evaluation);
  assert.equal(first.comparison.selectionHash, first.calls[2].messagesSha256);
  const { terra, jev } = first.comparison;
  const conditions = [...terra.conditions, ...jev.conditions];
  assert.deepEqual(conditions.map(c => c.projection.execution.issues[0].action.kind),
    ['hold', 'gather', 'gather', 'gather']);
  assert.deepEqual(conditions.map(c => c.generationCall), [4, 5, 5, 5]);
  assert.deepEqual(conditions.map(c => c.shared), [false, false, true, true]);
  assert.equal(first.timings.terra[0].elapsedMs, first.elapsedMs);
  assert.equal(first.timings.jev[0].elapsedMs, first.calls[0].elapsedMs + first.calls[1].elapsedMs +
    log['jev-selection'][0].elapsedMs + first.calls[4].elapsedMs);
  assert.equal(second.timings.jev[0].elapsedMs, second.elapsedMs);
  assert.equal(log.usage.filter(r => r.event === 'settle' && r.stage === 'recovery').length, 2);
  assert.deepEqual(conditions.map(c => c.public), ['unpublished_1', 'unpublished_2', 'unpublished_2', 'unpublished_2']);
  assert.equal(second.comparison.selectionHash, null);
  assert.equal(second.comparison.jev.trace.selection.status, 'not_called');
  assert.deepEqual(second.calls.map((c: { stage: Stage }) => c.stage), ['recognition', 'generation', 'recovery']);
  const next = JSON.stringify(log.requests.find(r => r.turn === 5 && r.stage === 'recognition'));
  assert.match(next, /PUBLIC_3/u);
  assert.doesNotMatch(next, /unpublished|PUBLIC_5|PUBLIC_6|partly_hindered|INTERNAL/u);
  assert.deepEqual(log.flags.map(row => row.afterBypass), [false, true]);
});

test('Jev sees the original C once after Terra contract repairs and a failed RPC remains neutral', async () => {
  const board = { ...input, events: input.events.slice(0, 3) };
  const mock = mockPort(board, 'v41');
  const seen = new Set<string>();
  let attempts = 0;
  const { summary, log } = await compare(board, async (stage, messages, ms) => {
    if (['recognition', 'evaluation', 'selection'].includes(stage) && !seen.has(stage)) {
      seen.add(stage);
      return { text: '{}', inputTokens: 1, outputTokens: 1 };
    }
    return mock(stage, messages, ms);
  }, () => { attempts++; return 502; });
  assert.equal(attempts, 1);
  assert.equal(summary.terra.corrections, 1);
  assert.equal(summary.jev.unusable, 1);
  assert.equal(summary.jev.unknownUsage, 1);
  const { terra, jev } = log.results[0].comparison;
  assert.equal(terra.trace.selection.status, 'ok');
  assert.equal(jev.unusable, 'jev_http_502');
  assert.equal(jev.trace.selection.status, 'unavailable');
  for (const c of jev.conditions) assert.equal(c.projection.execution.issues[0].action.kind, 'in_progress');
  assert.equal(log.requests.filter(r => r.stage === 'recognition').length, 2);
  assert.equal(log.requests.filter(r => r.stage === 'evaluation').length, 2);
});

test('no unnamed destination after three historical adoptions: Jev carry fails decoding without another RPC', async () => {
  const names = ['鳥', '山', '船'];
  const figures = input.own.ownAnchors.map(a => a.id);
  const history = ['どれから？', ...names.flatMap(name => [name + 'にしよう。', name + 'でいいね。']),
    '角の数は違って見える。', 'どのあたり？'];
  const board = { ...input, events: history.map((text, i) => ({ turn: i + 1, text, speaker: i % 2 ? 'human' as const : 'ai' as const })) };
  let index = 0, attempts = 0;
  const { summary, log } = await compare(board, async (stage, messages) => {
    const current = board.events[2 * index + 1];
    const figure = figures[index] ?? figures[0];
    const raw = recognize(figure, current, index === names.length);
    const quoteId = raw.references[0].quoteId;
    if (index < names.length) raw.naming = [{ kind: 'propose', quoteId, name: names[index], figureId: figure,
      priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false }];
    let text = 'mock';
    if (stage === 'recognition') text = JSON.stringify(raw);
    if (stage === 'evaluation') text = JSON.stringify(evaluate(messages));
    if (stage === 'selection') text = JSON.stringify(select(messages, 'repair_now', undefined, 'v41'));
    if (stage === 'recovery') {
      if (index < names.length) text = '##採用 ' + quoteId + ' ' + figure + ' ' + names[index];
      index++;
    }
    return { text, inputTokens: 1, outputTokens: 1 };
  }, () => { attempts++; return 'carry'; });
  assert.equal(log.results[2].naming.agreements.length, 3);
  assert.equal(attempts, 1);
  assert.equal(summary.jev.calls, 1);
  assert.equal(summary.jev.unusable, 1);
  // v41 C: a new issue without an earlier AI response and without a destination never offers P4, so Jev is asked
  // over P1 only and its carry answer is outside the question (no second RPC).
  assert.deepEqual(Object.keys(log['jev-selection'][0].request.questions.handling_1.criteria), ['repair_now']);
  assert.equal(log['jev-selection'][0].answers, null);
  const { terra, jev } = log.results[3].comparison;
  assert.equal(terra.corrections, 0);
  assert.equal(jev.unusable, 'jev_invalid_response');
  assert.equal(jev.trace.selection.status, 'unavailable');
  for (const c of jev.conditions) assert.equal(c.projection.execution.issues[0].action.kind, 'in_progress');
});

test('a failed monitor check on the converted Jev request prevents dispatch and publication', async () => {
  const stages: string[] = [];
  const mock = mockPort(input, 'v41');
  const pairs = pairedReplay(input, check, mockModel, async (stage, messages, ms) => {
    stages.push(stage);
    return mock(stage, messages, ms);
  }, async (_, messages, inspect) => {
    inspect([...messages, { role: 'user', content: 'PUBLIC_3' }]);
    return { unusable: 'unexpected' };
  });
  await assert.rejects(pairs.next(), /future_text/u);
  assert.deepEqual(stages, ['recognition', 'evaluation', 'selection']);
});

test('failed B leaves both arms neutral without dispatching either C', async () => {
  const board = { ...input, events: input.events.slice(0, 3) };
  const mock = mockPort(board, 'v41');
  const { log, summary } = await compare(board, async (stage, messages, ms) => stage === 'evaluation'
    ? { text: '{}', inputTokens: 1, outputTokens: 1 } : mock(stage, messages, ms), () => assert.fail());
  assert.equal(summary.jev.calls, 0);
  assert.equal(summary.jev.unusable, 0);
  assert.deepEqual(log.requests.map(r => r.stage), ['recognition', 'evaluation', 'evaluation', 'generation', 'recovery']);
  const { terra, jev } = log.results[0].comparison;
  for (const c of [...terra.conditions, ...jev.conditions]) assert.equal(c.projection.execution.issues[0].action.kind, 'in_progress');
});

test('each record enforces Jev calls, input and estimated cost before dispatch, including missing usage', async () => {
  for (const [length, calls, input, usd] of [[44, 50, 2_000_000, 0.10], [57, 65, 2_600_000, 0.15]] as const) {
    const limit = limits[length].jev;
    assert.deepEqual(limit, { calls, input, usd });
    for (const reason of ['calls', 'input', 'cost', 'unknown']) {
      let sent = 0;
      const meter = meterJev({ async participantUsageChoices() { sent++; return { status: 200 }; } }, limit);
      const request = { model: jevModel, state: '{}', questions: {} };
      const row: JevRecord = { request, requestSha256: '', elapsedMs: 0, model: jevModel, id: null, answers: null, status: 200,
        usage: { prompt_tokens: reason === 'input' ? input - 1 : reason === 'unknown' ? input - 100 : 1000,
          completion_tokens: 1, cost: reason === 'cost' ? usd - 0.000001 : 0.00001 } };
      const count = reason === 'calls' ? calls : 1;
      for (let i = 0; i < count; i++) {
        await meter.metered.participantUsageChoices(request, jevModel);
        meter.settle(row, () => {});
      }
      if (reason === 'unknown') {
        await meter.metered.participantUsageChoices(request, jevModel);
        meter.settle({ ...row, usage: null }, () => {});
        assert.equal(meter.usage.unknownUsage, 1);
        assert.equal(meter.usage.inputTokens, input - 100);
      }
      await assert.rejects(meter.metered.participantUsageChoices(request, jevModel), /jev_budget/u);
      assert.throws(() => meter.settle(row, () => assert.fail()), /jev_budget/u);
      assert.equal(sent, reason === 'unknown' ? 2 : count);
      assert.equal(meter.usage.calls, sent);
    }
  }
});
