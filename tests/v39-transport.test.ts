import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { handleRequest } from '../workers/research-ai-proxy/src/index.mjs';
import { createWorkerParticipantRuntime, resolveWorkerV39 } from '../workers/tangram-experiment/src/participant-runtime.ts';
import type { ParticipantService } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { ParticipantUsageLedger } from '../dialogue-model/runtime/web/participant-usage.ts';
import type { ParticipantUsageSnapshot } from '../dialogue-model/runtime/web/participant-usage.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 as policy } from '../dialogue-model/runtime/web/terra-service-tier.ts';
import type { TerraServiceTierRequest } from '../dialogue-model/runtime/web/terra-service-tier.ts';
import { V39_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { candidateExtractionProfileHash } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import type { ExtractionPhase } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { createExtractionRunner } from '../dialogue-model/runtime/jev-strategy-trial/extraction-runner.ts';
import { alignPartition, checkShape, decodeEnvelope } from '../dialogue-model/runtime/jev-strategy-trial/extraction-partition.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import { anchors, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';

const pin = { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } as const;
const settings = { modelPin: pin, rotationMode: 'relative_0', terraServiceTierPolicy: policy } as const;
const resolved = resolveWorkerV39(settings);
const { manifest, spec, binding } = resolved;
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const own = { ownAnchors: anchors, ownImage };
const target = { turn: 1, speaker: 'human', text: '翼に見える。' } as const;
const partition = JSON.stringify({ overflow: false, units: [target.text] });
const messages = [{ role: 'user', content: target.text }] as const;
const unreachable = async () => { throw new Error('unexpected endpoint'); };

test('v39 binds the actual assembly, deadlines, transport and approved inputs to a single frozen pin', () => {
  assert.deepEqual(Object.keys(resolved.pin), ['version', 'profileSha256']);
  assert.equal(manifest.rotationMode, settings.rotationMode);
  assert.equal(manifest.extraction.spec, spec);
  assert.equal(manifest.nextSha256, sha(JSON.stringify(binding.text.next)));
  assert.equal(manifest.generationSha256, sha(JSON.stringify(binding.text.generation)));
  assert.deepEqual([manifest.e, binding.text.next.version, binding.text.generation.version], ['split_r1', 'next_r1', 'intro_r1']);
  assert.ok([resolved, manifest, spec, spec.limits.ai_extraction, binding, binding.text.next.plan, manifest.transport.fastPhases].every(Object.isFrozen));
  for (const code of ['initial', 'json', 'shape', 'copy_mismatch', 'tail_missing', 'boundary'] as const) {
    const built = binding.build({ target, prefix: [] }, spec, code === 'initial' ? undefined : code);
    assert.ok(built.ok);
    assert.equal(sha(built.messages[0].content), manifest.extraction.systems[code]);
  }
  assert.equal(researchHash({ base: resolved.base, manifest }), resolved.seed);
  const hash = (value: unknown) => candidateExtractionProfileHash(researchHash({ base: resolved.base, manifest: value }), spec);
  assert.equal(hash(manifest), resolved.pin.profileSha256);
  assert.deepEqual(resolveWorkerV39(settings).pin, resolved.pin);
  for (const [key, value] of Object.entries(manifest.transport)) {
    const modified = typeof value === 'number' ? value + 1 : typeof value === 'boolean' ? !value : String(value) + '_changed';
    assert.notEqual(hash({ ...manifest, transport: { ...manifest.transport, [key]: modified } }), hash(manifest), key);
  }
  for (const key of ['nextSha256', 'generationSha256'] as const) {
    assert.notEqual(hash({ ...manifest, [key]: sha('different') }), hash(manifest));
  }
  for (const key of Object.keys(manifest.extraction.systems)) {
    assert.notEqual(hash({ ...manifest, extraction: { ...manifest.extraction,
      systems: { ...manifest.extraction.systems, [key]: sha('different') } } }), hash(manifest));
  }
  for (const phase of ['local_extraction', 'ai_extraction'] as const) {
    for (const field of ['totalMs', 'maxRepairs'] as const) {
      const changed = structuredClone(spec);
      const limit = changed.limits[phase];
      Object.assign(limit, { [field]: limit[field] + 1 });
      assert.notEqual(candidateExtractionProfileHash(resolved.seed, changed), hash(manifest));
    }
  }
  for (const input of [{ ...settings, rotationMode: 'relative_pm90' }, { ...settings, terraServiceTierPolicy: undefined },
    { ...settings, modelPin: { ...pin, terraModelId: 'gpt-6.1-terra-2026-11-01' } },
    { ...settings, modelPin: { ...pin, jevModelId: 'typesafe/jev-1.14' } }] as const) {
    assert.notEqual(resolveWorkerV39(input).pin.profileSha256, resolved.pin.profileSha256);
  }
  for (const key of ['bits', 'build', 'text', 'seed', 'model', 'strategy']) {
    const custom = { ...settings, [key]: 'external' };
    assert.throws(() => resolveWorkerV39(custom), TypeError);
  }
});

type Reply = { text?: string; status?: number; finish?: string; model?: string; wait?: Promise<void>; network?: boolean };
type Sent = { expected: string; tier?: TerraServiceTierRequest; payload: unknown };
async function setup(script: Reply[] = [], proxyLimit = 8192, cancelAtReserve?: AbortController) {
  const calls: Sent[] = [], upstream: Record<string, unknown>[] = [];
  let stored: ParticipantUsageSnapshot | undefined;
  let failSettle = false;
  let onSettle!: (value: ParticipantUsageSnapshot) => void;
  const firstSettlement = new Promise<ParticipantUsageSnapshot>(resolve => { onSettle = resolve; });
  const usage = await ParticipantUsageLedger.open({
    async read() { return structuredClone(stored); },
    async update(write, kind) {
      if (kind === 'settle' && failSettle) throw new Error('synthetic persistence error');
      const next = write(structuredClone(stored));
      stored = structuredClone(next);
      if (kind === 'settle') onSettle(stored);
      if (next.latest.terra?.status === 'reserved') cancelAtReserve?.abort();
      return next;
    },
  }, '98c8c7e9-289a-4699-b1a0-469241401016', pin);
  const terra: NonNullable<ParticipantService['participantUsageGeneration']> = async (payload, expected, tier) => {
    calls.push({ payload, expected, tier });
    const reply = script.shift() ?? {};
    if (reply.wait) await reply.wait;
    if (reply.network) throw new Error('synthetic network error');
    if (reply.status) return { status: reply.status, data: {} };
    const env = { RESEARCH_PROXY_TOKEN: 'synthetic-local-proxy-token-for-tests', UPSTREAM_API_KEY: 'synthetic',
      DIALOGUE_MODEL: 'gpt-6-luna', VISION_MODEL: pin.terraModelId, MAX_COMPLETION_TOKENS: String(proxyLimit) };
    const request = new Request('https://proxy.invalid/v1/chat/completions', { method: 'POST',
      headers: { Authorization: 'Bearer ' + env.RESEARCH_PROXY_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const response = await handleRequest(request, env, (async (_url, init) => {
      upstream.push(JSON.parse(String(init?.body)));
      return Response.json({ model: reply.model ?? expected, service_tier: 'default', usage: { prompt_tokens: 7, completion_tokens: 3 },
        choices: [{ message: { content: reply.text ?? partition }, finish_reason: reply.finish ?? 'stop' }] });
    }) as typeof fetch, expected, true, undefined, true, tier);
    return { status: response.status, data: await response.json() };
  };
  const proxy: ParticipantService = {
    participantPolicy: unreachable, participantChat: unreachable, participantChoices: unreachable,
    participantUsageGeneration: terra, participantUsageChat: terra,
    async participantUsageChoices(payload, expected) {
      calls.push({ payload, expected });
      return { status: 200, data: { model: expected, answers: { q: { type: 'choice', choice: 'yes', probabilities: { yes: 1 } } } } };
    },
  };
  const options = { own, pin, proxy, usage, v39Resolved: resolved, participantDialogueProfile: V39_PARTICIPANT_PROFILE,
    initialObservationGeneration: 'structured_outputs_v2' as const, terraServiceTier: { policy, calls: [] },
    cache: { async read() { return undefined; }, async putIfAbsent(_key, entry) { return entry; } },
  } satisfies Parameters<typeof createWorkerParticipantRuntime>[0];
  const { jevResearch, client } = createWorkerParticipantRuntime(options);
  assert.equal(jevResearch.v36, undefined);
  const v39 = jevResearch.v39!;
  assert.equal(v39.resolved, resolved);
  const run = createExtractionRunner({ build: v39.resolved.binding.build, shape: checkShape, decode: decodeEnvelope,
    align: alignPartition, now: () => performance.now() });
  function extract(phase: ExtractionPhase, signal = new AbortController().signal) {
    const speaker = phase === 'local_extraction' ? 'human' : 'ai';
    return usage.runTurn('event-1', signal, () => v39.runLogicalExtraction(phase, () =>
      run({ target: { ...target, speaker }, prefix: [] }, v39.resolved.spec, v39.sendOnce, signal)));
  }
  return { calls, upstream, usage, extract, v39, client, jevResearch, options, firstSettlement, failSettle: () => { failSettle = true; } };
}

test('v39 requires the resolved object for this pin and service policy and never accepts replacement bindings', async () => {
  const h = await setup();
  const invalid = { code: 'invalid_options' };
  for (const field of ['localMs', 'decisionMs', 'generationMs', 'observationMs', 'lunaAttemptMs'] as const) {
    assert.equal(h.jevResearch.profile.timeouts[field], manifest.transport[field], field);
  }
  assert.throws(() => createWorkerParticipantRuntime({ ...h.options, v39Resolved: undefined }), invalid);
  assert.throws(() => createWorkerParticipantRuntime({ ...h.options, v39Resolved: { ...resolved } }), invalid);
  assert.throws(() => createWorkerParticipantRuntime({ ...h.options, terraServiceTier: undefined }), invalid);
  assert.throws(() => createWorkerParticipantRuntime({ ...h.options, pin: { ...pin, jevModelId: 'typesafe/jev-1.14' } }), invalid);
  assert.throws(() => createWorkerParticipantRuntime({ ...h.options, participantDialogueProfile: undefined }), invalid);
  const standard = resolveWorkerV39({ modelPin: pin, rotationMode: 'relative_0' });
  const { jevResearch } = createWorkerParticipantRuntime({ ...h.options, v39Resolved: standard, terraServiceTier: undefined });
  const port = jevResearch.v39!;
  const result = await port.runLogicalExtraction('local_extraction', () => port.sendOnce(messages, {
    phase: 'local_extraction', deadlineAt: performance.now() + 5000, timeoutMs: 5000,
    singleAttempt: true, signal: new AbortController().signal,
  }));
  assert.equal(result.kind, 'ok');
  assert.equal(h.calls[0].tier, undefined);
  assert.equal(h.upstream[0].service_tier, undefined);
});

test('v39 metered extraction fixes only human formatting, preserving the service phase and request model', async () => {
  const mismatch = { text: JSON.stringify({ overflow: false, units: ['別の形。'] }) };
  const h = await setup([mismatch, {}, mismatch]);
  const human = await h.extract('local_extraction'), ai = await h.extract('ai_extraction');
  assert.equal(human.ok, true);
  assert.equal(human.stats.repairedOk, true);
  assert.equal(ai.ok, false);
  assert.equal(ai.stats.repairAttempted, false);
  assert.deepEqual(h.calls.map(c => c.tier?.phase), ['local_extraction', 'local_extraction', 'ai_extraction']);
  assert.deepEqual(h.upstream.map(row => row.service_tier), ['fast', 'fast', undefined]);
  for (const [index, call] of h.calls.entries()) {
    assert.equal(call.expected, pin.terraModelId);
    const payload = call.payload as { purpose: string; messages: { content: string }[] };
    assert.deepEqual(Object.keys(payload).sort(), ['messages', 'purpose']);
    assert.equal(payload.purpose, 'dialogue_turn');
    assert.equal(sha(payload.messages[0].content), manifest.extraction.systems[index === 1 ? 'copy_mismatch' : 'initial']);
  }
  const { dialogue, ai_extraction } = h.usage.snapshot().phases.terra;
  assert.deepEqual([dialogue.calls, dialogue.posts, ai_extraction.calls, ai_extraction.posts], [1, 2, 1, 1]);
  assert.equal(dialogue.inputTokens, 14);
  assert.equal(human.stats.attempts[0].refusal, 'unknown');
  assert.ok(h.upstream.every(row => row.max_completion_tokens === 8192 && row.model === pin.terraModelId));
  assert.deepEqual(manifest.extraction.spec.limits, {
    local_extraction: { totalMs: 10000, maxRepairs: 1 }, ai_extraction: { totalMs: 45000, maxRepairs: 0 },
  });
});

for (const limit of [8192, 4096]) test('only the proxy supplies the token limit ' + limit + ' on all v39 Terra paths', async () => {
  const targeted = { figures: [{ figureId: anchors[0].id, supports: ['三角'], contradicts: [], unknown: [] }] };
  const h = await setup([{}, {}, {}, { text: JSON.stringify(targeted) }], limit);
  assert.equal((await h.extract('local_extraction')).ok, true);
  for (const phase of ['generation', 'final_submission']) {
    await h.usage.logical('terra', phase, () => h.client.complete([...messages], { phase, timeoutMs: 40000 }));
  }
  await h.jevResearch.observer.reobserve({ ...own, memo: observationMemo, figureIds: [anchors[0].id],
    issue: { aspect: 'question', question: '三角がある？', partnerConstrual: null } });
  assert.deepEqual(h.calls.map(row => row.tier?.phase), ['local_extraction', 'generation', 'final_submission', 'observation_targeted']);
  assert.deepEqual(h.calls.map(row => (row.payload as { purpose: string }).purpose),
    ['dialogue_turn', 'dialogue_turn', 'dialogue_turn', 'visual_observation']);
  assert.deepEqual(h.upstream.map(row => row.service_tier), ['fast', 'fast', undefined, 'fast']);
  for (const { payload, expected } of h.calls) {
    assert.equal(expected, pin.terraModelId);
    assert.ok(!Object.hasOwn(payload as object, 'max_completion_tokens'));
  }
  for (const row of h.upstream) {
    assert.equal(row.model, pin.terraModelId);
    assert.equal(row.max_completion_tokens, limit);
  }
  assert.equal(manifest.transport.maxCompletionTokens, null);
  assert.equal(manifest.transport.expectedProxyMaxCompletionTokens, 8192);
});

test('v39 Jev maps all three stages to metered phases and skips empty batches', async () => {
  const h = await setup();
  await h.v39.jev({ state: '{}', questions: {} }, 'plan', { timeoutMs: 1000 });
  for (const stage of ['prestage', 'plan', 'plan_details'] as const) {
    await h.v39.jev({ state: '{}', questions: { q: { type: 'choice', instructions: '選択', criteria: { yes: 'はい' } } } },
      stage, { timeoutMs: manifest.transport.decisionMs });
  }
  assert.equal(h.calls.length, 3);
  for (const { payload, expected } of h.calls) {
    assert.equal(expected, pin.jevModelId);
    assert.equal((payload as { model: string }).model, manifest.transport.jevModel);
  }
  const { local, action_target, detail } = h.usage.snapshot().phases.jev;
  assert.deepEqual([local.posts, action_target.posts, detail.posts], [1, 1, 1]);
});

test('only ordinary generation retries 429 and 503, at most twice in one logical call', async () => {
  const h = await setup([{ status: 429 }, { status: 503 }, { status: 429 }, {}]);
  await assert.rejects(h.usage.logical('terra', 'generation', () =>
    h.client.complete([...messages], { phase: 'generation', timeoutMs: manifest.transport.generationMs })), { retryCount: 2 });
  const meter = h.usage.snapshot().phases.terra.generation;
  assert.deepEqual([meter.calls, meter.posts, h.calls.length], [1, 3, 3]);
});

test('v39 single attempt leaves cancellation, model mismatch and failed ledger writes visible', async () => {
  for (const [reply, code] of [[{ status: 429 }, 'http_error'], [{ status: 503 }, 'http_error'],
    [{ text: JSON.stringify({ overflow: true, units: [] }) }, 'unit_limit'],
    [{ text: JSON.stringify({ overflow: false, units: [...target.text] }) }, 'unit_limit'],
    [{ finish: 'length' }, 'truncated'], [{ network: true }, 'network'], [{ text: '{' }, 'unverified_output']] as const) {
    const h = await setup([reply]);
    const result = await h.extract('local_extraction');
    assert.equal(result.stats.finalCode, code);
    assert.equal(h.calls.length, 1);
  }
  const wrong = await setup([{ model: 'gpt-6.1-terra-2026-12-01' }]);
  await assert.rejects(wrong.extract('local_extraction'), { code: 'model_mismatch' });
  assert.equal(wrong.usage.halted, true);
  const broken = await setup();
  broken.failSettle();
  await assert.rejects(broken.extract('local_extraction'), /synthetic persistence error/u);
  const cancelled = await setup();
  await assert.rejects(cancelled.extract('local_extraction', AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(cancelled.calls.length, 0);
  const controller = new AbortController();
  const reserved = await setup([], 8192, controller);
  await assert.rejects(reserved.extract('local_extraction', controller.signal), { name: 'AbortError' });
  assert.equal(reserved.calls.length, 0);
  const meter = reserved.usage.snapshot().phases.terra.dialogue;
  assert.deepEqual([meter.posts, meter.cancelledBeforeSend, meter.unknownPosts], [1, 1, 0]);
});

test('late extraction settles once and cannot return content after timeout', { timeout: 3000 }, async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const h = await setup([{ wait }]);
  const result = await h.v39.runLogicalExtraction('local_extraction', () => h.v39.sendOnce(messages, {
    phase: 'local_extraction', deadlineAt: performance.now() + 5000, timeoutMs: 30,
    singleAttempt: true, signal: new AbortController().signal,
  }));
  assert.equal(result.kind, 'timeout');
  assert.equal(h.calls.length, 1);
  assert.equal(h.usage.snapshot().phases.terra.dialogue.unknownPosts, 1);
  release();
  const meter = (await h.firstSettlement).phases.terra.dialogue;
  assert.deepEqual([meter.calls, meter.posts, meter.unknownPosts, meter.inputTokens], [1, 1, 0, 7]);
});
