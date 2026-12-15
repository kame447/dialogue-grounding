import assert from 'node:assert/strict';
import test from 'node:test';
import { createValidationTransport, ValidationTransportError, type CallRecord, type ValidationProxy } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/transport.ts';

const model = 'gpt-6.1-terra';
const request = { messages: [{ role: 'system', content: 'Return JSON.' }, { role: 'user', content: [
  { type: 'text', text: 'A synthetic shape.' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AQ==' } },
] }], response_format: { type: 'json_object' } };
const reply = { status: 200, data: { model, serviceTier: { requested: 'fast', served: 'fast' },
  choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 120, completion_tokens: 15 } } };
function proxy(call: ValidationProxy['participantUsageGeneration']): ValidationProxy {
  return { async participantUsagePolicyV3() { return { schemaVersion: 'participant_model_pin_v3', terraModelId: model }; },
    participantUsageGeneration: call };
}

test('diagnostic transport sends only the owned messages and records actual tier separately from logical phase', async () => {
  const seen: unknown[] = [], rows: CallRecord[] = [];
  const p = createValidationTransport({ expectedModel: model, record: row => rows.push(row),
    proxy: proxy(async (...args) => { seen.push(args); return reply; }) });
  const result = await p.complete(request, { phase: 'visual_decision', transportPhase: 'local_extraction' });
  assert.deepEqual(seen, [[{ purpose: 'dialogue_turn', messages: request.messages }, model,
    { policy: 'terra_tier_pre_publication_fast_v1', phase: 'local_extraction' }]]);
  assert.equal(result.text, '{"ok":true}');
  assert.equal(p.calls, 1);
  assert.deepEqual(p.usage, { inputTokens: 120, outputTokens: 15, unknownUsage: 0 });
  assert.deepEqual(rows.map(r => [r.event, r.phase, r.transportPhase]), [
    ['start', 'visual_decision', 'local_extraction'], ['settle', 'visual_decision', 'local_extraction'],
  ]);
  assert.equal(rows[0].imageCount, 1);
  assert.equal(rows[0].textChars, 30);
  assert.equal(rows[0].structuredRequested, true);
  assert.equal(rows[0].formatApplied, 'prompt_json');
  assert.deepEqual(rows[1].serviceTier, { requested: 'fast', served: 'fast' });
  assert.doesNotMatch(JSON.stringify(rows), /Return JSON|synthetic shape|base64|AQ==|"messages"/u);
});

test('concurrent reservations and failed RPCs still consume the bounded call budget exactly once', async () => {
  let started = 0;
  const rows: CallRecord[] = [];
  const p = createValidationTransport({ expectedModel: model, maxCalls: 2, record: row => rows.push(row),
    proxy: proxy(async () => { started++; throw Error('synthetic private provider message'); }) });
  const outcomes = await Promise.allSettled([1, 2, 3].map(() => p.complete(request, { phase: 'generation' })));
  assert.equal(started, 2);
  assert.equal(p.calls, 2);
  assert.equal(outcomes.filter(r => r.status === 'rejected').length, 3);
  assert.deepEqual(rows.filter(r => r.event === 'start').map(r => r.seq), [1, 2]);
  assert.deepEqual(rows.filter(r => r.event === 'settle').map(r => r.error), ['transport', 'transport']);
  await assert.rejects(p.complete(request, { phase: 'generation' }), { code: 'budget' });
  assert.equal(started, 2);
  assert.doesNotMatch(JSON.stringify(rows), /private provider/u);
});

test('HTTP/model failures retain measurable usage without outputting the provider body', async () => {
  for (const response of [
    { status: 429, data: { ...reply.data, error: 'do not disclose this body' } },
    { status: 200, data: { ...reply.data, model: 'unexpected-model' } },
  ]) {
    const rows: CallRecord[] = [];
    const p = createValidationTransport({ expectedModel: model, record: row => rows.push(row), proxy: proxy(async () => response) });
    await assert.rejects(p.complete(request, { phase: 'visual_decision' }), ValidationTransportError);
    assert.equal(p.calls, 1);
    assert.equal(rows.at(-1)?.inputTokens, 120);
    assert.doesNotMatch(JSON.stringify(rows), /disclose/u);
  }
});

test('aborted, malformed and invalid-budget requests cannot dispatch an API call', async () => {
  let dispatched = 0;
  const port = proxy(async () => { dispatched++; return reply; });
  const p = createValidationTransport({ expectedModel: model, proxy: port });
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(p.complete(request, { phase: 'generation', signal: cancelled.signal }), { code: 'aborted' });
  await assert.rejects(p.complete({ messages: [] }, { phase: 'generation' }), { code: 'request' });
  await assert.rejects(p.complete(request, { phase: 'not a phase' }), { code: 'configuration' });
  assert.throws(() => createValidationTransport({ expectedModel: model, proxy: port, maxCalls: 10_000 }), { code: 'configuration' });
  assert.equal(dispatched, 0);
  assert.equal(p.calls, 0);
});

test('the call ledger is written before dispatch; persistence failure prevents an unrecorded charge', async () => {
  let dispatched = 0;
  const p = createValidationTransport({ expectedModel: model, proxy: proxy(async () => { dispatched++; return reply; }),
    record() { throw Error('synthetic storage failure'); } });
  await assert.rejects(p.complete(request, { phase: 'generation' }), /storage failure/u);
  assert.equal(dispatched, 0);
  assert.equal(p.calls, 0);
});

test('a limited run stops before dispatch if input cannot fit and caps output at the remaining tokens', async () => {
  const sent: unknown[] = [];
  const port = proxy(async payload => { sent.push(payload); return reply; });
  const tiny = createValidationTransport({ expectedModel: model, proxy: port, tokenLimits: { input: 1, output: 30 } });
  await assert.rejects(tiny.complete(request, { phase: 'generation' }), { code: 'input_budget' });
  assert.equal(sent.length, 0);
  const limited = createValidationTransport({ expectedModel: model, proxy: port, tokenLimits: { input: 100_000, output: 30 } });
  for (let i = 0; i < 2; i++) await limited.complete(request, { phase: 'generation' });
  assert.equal(limited.stopped, 'output_budget');
  await assert.rejects(limited.complete(request, { phase: 'generation' }), { code: 'output_budget' });
  assert.deepEqual(sent.map(body => (body as { max_completion_tokens: number }).max_completion_tokens), [30, 15]);
  const failed = createValidationTransport({ expectedModel: model, tokenLimits: { input: 100_000, output: 30 },
    proxy: proxy(async () => ({ ...reply, status: 429 })) });
  await assert.rejects(failed.complete(request, { phase: 'generation' }), { code: 'http_429' });
  await assert.rejects(failed.complete(request, { phase: 'generation' }), { code: 'previous_failure' });
  assert.equal(failed.calls, 1);
});

test('timeout records one attempted call and unknown usage; no automatic replay is hidden in the harness', async () => {
  let resolve!: (value: typeof reply) => void, dispatched = 0;
  const rows: CallRecord[] = [];
  const p = createValidationTransport({ expectedModel: model, record: row => rows.push(row),
    proxy: proxy(() => { dispatched++; return new Promise(done => { resolve = done; }); }) });
  await assert.rejects(p.complete(request, { phase: 'visual_decision', timeoutMs: 10 }), { code: 'deadline' });
  assert.equal(dispatched, 1);
  assert.equal(p.calls, 1);
  assert.deepEqual(p.usage, { inputTokens: 0, outputTokens: 0, unknownUsage: 1 });
  assert.equal(rows.at(-1)?.error, 'deadline');
  resolve(reply);
  await p.flush();
  assert.equal(dispatched, 1);
  assert.equal(rows.length, 2);
});
