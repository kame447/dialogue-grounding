import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { handleRequest } from '../workers/research-ai-proxy/src/index.mjs';
import { initialObservationFormatForMessages } from '../workers/research-ai-proxy/src/initial-observation-format.ts';
import { observationInitialInstructions } from '../dialogue-model/runtime/observation/observe.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 as policy } from '../dialogue-model/runtime/web/terra-service-tier.ts';
import { ORDERED_PARTITION_V1_SCHEMA } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import {
  EXTRACTION_STRICT_RESPONSE_FORMAT, buildIsolatedExtractionUpstreamPayload,
  forwardIsolatedExtractionPrototype as forward,
} from '../workers/research-ai-proxy/src/extraction-format.ts';

const model = 'synthetic-terra';
const apiKey = 'synthetic-upstream-key';
const envelope = { targetSpeaker: 'human', context: [{ speaker: 'ai', text: 'どれ？' }], targetText: '船' };
const system = { role: 'system', content: '分割してください' };
const user = { role: 'user', content: JSON.stringify(envelope) };
const body = { purpose: 'visual_observation', extraction_contract: 'ordered_partition_v1', messages: [system, user] };
const format = { type: 'json_schema', json_schema: {
  name: 'ordered_partition_v1', strict: true, schema: ORDERED_PARTITION_V1_SCHEMA,
} };
const content = '{"overflow":false,"units":["船"]}';
const usage = { inputTokens: 7, outputTokens: 4 };
const reply = {
  model, service_tier: 'default', usage: { prompt_tokens: 7, completion_tokens: 4 },
  choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
};

describe('[Layer 3a] current index.mjs regression', () => {
  const env = { VISION_MODEL: model, DIALOGUE_MODEL: model, UPSTREAM_API_KEY: apiKey,
    RESEARCH_PROXY_TOKEN: 'synthetic-token-for-local-regression-only' };
  async function run(input: object, phase?: string, result: unknown = reply) {
    const request = new Request('https://proxy.test/v1/chat/completions', {
      method: 'POST', body: JSON.stringify(input),
      headers: { Authorization: 'Bearer ' + env.RESEARCH_PROXY_TOKEN, 'Content-Type': 'application/json' },
    });
    const sent: Record<string, unknown>[] = [];
    const reports: unknown[] = [];
    const mock: typeof fetch = async (_, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json(result);
    };
    const response = phase
      ? await handleRequest(request, env, mock, model, true, value => reports.push(value), true, { policy, phase })
      : await handleRequest(request, env, mock);
    assert.equal(sent.length, 1);
    return { payload: sent[0], reports, status: response.status, data: await response.json() as Record<string, unknown> };
  }

  test('public extraction drops client strict format and fast tier', async () => {
    const { payload, status } = await run({ ...body, response_format: format, service_tier: 'fast' });
    assert.equal(status, 200);
    assert.deepEqual(payload.messages, body.messages);
    assert.ok(!('response_format' in payload));
    assert.ok(!('service_tier' in payload));
  });

  test('validated initial observation keeps its server format', async () => {
    const generation = 'structured_outputs_v2';
    const ownAnchors = Array.from({ length: 6 }, (_, id) => ({ id: String(id) }));
    const messages = [{ role: 'system', content: observationInitialInstructions(6, generation) },
      { role: 'user', content: JSON.stringify({ ownAnchors }) }];
    const expected = initialObservationFormatForMessages(messages, generation);
    assert.ok(expected);
    const { payload, status } = await run({ purpose: body.purpose, messages,
      initial_observation_generation: generation, response_format: format });
    assert.equal(status, 200);
    assert.deepEqual(payload.response_format, expected);
  });

  test('private binding applies tier by phase and reports served tier', async () => {
    for (const phase of ['local_extraction', 'ai_extraction']) {
      const { payload, data, status } = await run({ ...body, purpose: 'dialogue_turn', service_tier: 'fast' }, phase);
      const requested = phase === 'local_extraction' ? 'fast' : null;
      assert.equal(status, 200);
      assert.equal(payload.service_tier, requested ?? undefined);
      assert.deepEqual(data.serviceTier, { requested, served: 'default' });
    }
  });

  test('private rejected usage requires exact model', async () => {
    const empty = { ...reply, choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '' } }] };
    const verified = await run(body, 'local_extraction', empty);
    assert.equal(verified.status, 422);
    assert.deepEqual(verified.reports, [{ model, ...usage, costUsd: null }]);
    const mismatch = await run(body, 'local_extraction', { ...empty, model: 'other' });
    assert.equal(mismatch.status, 502);
    assert.equal(mismatch.data.error, 'model_mismatch');
    assert.deepEqual(mismatch.reports, []);
  });
});

describe('[Layer 3b] isolated extraction-format.ts strict prototype', () => {
  const config = { pinnedModel: model, maxCompletionTokens: 512 };
  const options = { ...config, upstreamUrl: 'https://mock.test/only', apiKey };
  function mock(data: unknown) {
    const reports: unknown[] = [];
    const calls: Request[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      calls.push(new Request(url, init));
      return Response.json(data);
    };
    return { calls, reports, fetchImpl, onRejectedUsage: (value: unknown) => reports.push(value) };
  }

  test('fixed URL, pin, schema and controls override arbitrary client fields', async () => {
    const upstream = mock(reply);
    const result = await forward({ ...body, model: 'other', schema: {}, response_format: {}, service_tier: 'fast',
      url: 'ignored', upstreamUrl: 'ignored', max_completion_tokens: 256 }, { ...options, ...upstream });
    assert.equal(upstream.calls.length, 1);
    const [request] = upstream.calls;
    assert.equal(request.url, options.upstreamUrl);
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.get('Authorization'), 'Bearer ' + apiKey);
    assert.deepEqual(await request.json(), { model, messages: body.messages, max_completion_tokens: 256, response_format: format });
    assert.deepEqual(result, { ok: true, status: 200, content, model, refusal: 'absent', finishReason: 'stop',
      usage, serviceTier: { requested: null, served: 'default' } });
    assert.deepEqual(upstream.reports, []);
    const built = buildIsolatedExtractionUpstreamPayload(body, config);
    assert.ok(built.ok);
    assert.equal(built.payload.max_completion_tokens, 512);
    assert.notEqual(built.payload.response_format, EXTRACTION_STRICT_RESPONSE_FORMAT);
    assert.ok(Object.isFrozen(EXTRACTION_STRICT_RESPONSE_FORMAT.json_schema.schema.properties.units.items));
  });

  test('only injected transport, valid contract, text envelope and bounded tokens reach upstream', async () => {
    const upstream = mock(reply);
    await assert.rejects(forward(body, { ...options, fetchImpl: undefined! }), TypeError);
    const withUser = (content: unknown) => ({ ...body, messages: [system, { role: 'user', content }] });
    for (const input of [null, [], { messages: body.messages }, { ...body, extraction_contract: 'wrong' },
      { ...body, initial_observation_generation: null }, { ...body, messages: [system, user, user] },
      { ...body, messages: [user, system] }, { ...body, messages: [{ ...system, content: '\ud800' }, user] },
      { ...body, messages: [{ ...system, content: 'x'.repeat(20001) }, user] },
      withUser([{ type: 'image_url' }]), withUser('{'), withUser(JSON.stringify({ ownAnchors: [] })),
      withUser(JSON.stringify({ ...envelope, ownAnchors: [] })), withUser(JSON.stringify({ ...envelope, targetText: '\ud800' })),
      withUser(JSON.stringify({ ...envelope, context: [{ speaker: 'system', text: 'x' }] })),
      ...[0, 513, 1.5, null].map(max_completion_tokens => ({ ...body, max_completion_tokens }))]) {
      assert.deepEqual(await forward(input, { ...options, ...upstream }),
        { ok: false, status: 400, error: 'invalid_request', usage: null, serviceTier: null, refusal: null });
    }
    for (const override of [{ pinnedModel: ' ' }, { maxCompletionTokens: 8193 }, { maxCompletionTokens: 0 }]) {
      assert.equal((await forward(body, { ...options, ...upstream, ...override })).status, 400);
    }
    assert.equal(upstream.calls.length, 0);
  });

  test('absent or changed model never supplies usage', async () => {
    for (const returned of [undefined, 'other']) {
      const upstream = mock({ ...reply, model: returned });
      const result = await forward(body, { ...options, ...upstream });
      assert.deepEqual(result, { ok: false, status: 502, error: 'model_mismatch', usage: null, serviceTier: null, refusal: null });
      assert.deepEqual(upstream.reports, []);
    }
  });

  for (const [label, message, finish_reason, status, error] of [
    ['message refusal before length', { refusal: 'no', content: null }, 'length', 422, 'upstream_refusal'],
    ['refusal part', { content: [{ type: 'refusal' }] }, 'stop', 422, 'upstream_refusal'],
    ['empty truncated reply', { content: '' }, 'length', 422, 'upstream_output_limit'],
    ['unexpected finish', { content }, 'tool_calls', 502, 'invalid_upstream_response'],
    ['blank text', { content: '  ' }, 'stop', 502, 'invalid_upstream_response'],
    ['non-text part', { content: [{ type: 'image_url' }] }, 'stop', 502, 'invalid_upstream_response'],
    ['secret in output', { content: apiKey }, 'stop', 502, 'invalid_upstream_response'],
  ] as const) {
    test(label + ' reports verified usage once', async () => {
      const upstream = mock({ ...reply, choices: [{ message, finish_reason }] });
      const result = await forward(body, { ...options, ...upstream });
      assert.ok(!result.ok);
      assert.equal(result.status, status);
      assert.equal(result.error, error);
      assert.equal(result.refusal, error === 'upstream_refusal' ? 'present' : 'absent');
      assert.deepEqual(result.usage, usage);
      assert.deepEqual(upstream.reports, [{ model, ...usage }]);
      assert.ok(!JSON.stringify(result).includes(apiKey));
    });
  }

  test('text parts preserve order, tier comes from policy and token fields validate independently', async () => {
    const upstream = mock({ ...reply, usage: { prompt_tokens: -1, completion_tokens: 4 },
      choices: [{ finish_reason: 'stop', message: { content: ['a', 'b'].map(text => ({ type: 'text', text })) } }] });
    const result = await forward(body, { ...options, ...upstream, tierRequest: { policy, phase: 'local_extraction' } });
    assert.ok(result.ok);
    assert.equal(result.content, 'ab');
    assert.equal((await upstream.calls[0].json() as Record<string, unknown>).service_tier, 'fast');
    assert.deepEqual(result.serviceTier, { requested: 'fast', served: 'default' });
    assert.deepEqual(result.usage, { inputTokens: null, outputTokens: 4 });
    assert.deepEqual(upstream.reports, []);
  });

  test('HTTP, malformed JSON, network and deadline errors stay distinct', async () => {
    const cases: [typeof fetch, number, string][] = [
      [async () => new Response(null, { status: 429 }), 429, 'upstream_rate_limited'],
      [async () => new Response(null, { status: 201 }), 502, 'upstream_error'],
      [async () => new Response('{'), 502, 'invalid_upstream_response'],
      [async () => { throw new Error(); }, 502, 'upstream_unavailable'],
      [async (_, init) => new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject())),
        504, 'upstream_timeout'],
    ];
    for (const [fetchImpl, status, error] of cases) {
      const result = await forward(body, { ...options, fetchImpl, timeoutMs: 10 });
      assert.ok(!result.ok);
      assert.equal(result.status, status);
      assert.equal(result.error, error);
    }
  });
});
