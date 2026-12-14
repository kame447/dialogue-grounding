import assert from 'node:assert/strict';
import test from 'node:test';
import { anchors, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';
import { buildC3Messages, C3_SYSTEM_PROMPT, createC3TurnRuntime } from '../dialogue-model/runtime/diagnostics/v38-speaker-c3.ts';
import { V38_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { candidateExtractionProfileHash, MAC_CANDIDATE_EXTRACTION_SPEC as spec } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import type { CandidateSnapshot, CandidateState, CandidateTurnRuntimeOptions, ExtractionDiagnostic } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { buildExtractionMessages, EXTRACTION_REPAIR_SENTENCES } from '../dialogue-model/runtime/jev-strategy-trial/extraction-prompt.ts';
import { createCandidateTurnRuntime, createComboTurnRuntime, v36ParticipantProfileHash } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import type { ComboBinding, ComboBits, ComboText } from '../dialogue-model/runtime/jev-strategy-trial/v38-combo-contract.ts';

const base = v36ParticipantProfileHash({ synthetic: true }, V38_PARTICIPANT_PROFILE);
const memoSha = researchHash(observationMemo);
const human: V26Event = { id: 'event-1', seq: 1, speaker: 'human', text: '先が長いね。' };
const ai: V26Event = { id: 'event-2', seq: 2, speaker: 'ai', text: 'こちらでは角が二つだよ。' };
const published = [human, ai];

// Synthetic resolved inputs only. The diagnostic resolver owns the real tables and manifest.
const prestage = Object.freeze({ delegate: '委任', humanSelects: '本人選択', unspecified: '未指定', criteria: '進行' });
const plan = Object.freeze({ noDestination: '候補なし', withCandidates: '候補あり', withoutCandidates: '未指定' });
function fixture(script: {
  entry?: 'C' | 'C3' | 'extra'; bits?: ComboBits; strategy?: CandidateTurnRuntimeOptions['strategy'];
  replies?: string[]; failFirstSave?: boolean; failFirstGeneration?: boolean;
} = {}) {
  const bits = script.bits ?? '111';
  const text: ComboText = Object.freeze({
    next: Object.freeze({ version: bits[1] === '1' ? 'next_6302ca9b' : 'next_532a5550', before: prestage, after: prestage, plan }),
    generation: Object.freeze({ version: bits[2] === '1' ? 'intro_f71e611b' : 'intro_532a5550', intro: '紹介', repair: '修復' }),
  });
  const seed = researchHash({ base, manifest: { table: 'reference', bits, text } });
  const saves: CandidateSnapshot[] = [], wire: string[] = [], systems: string[] = [], order: string[] = [];
  const diagnostics: ExtractionDiagnostic[] = [], decoded: (boolean | null)[] = [];
  let buildReads = 0;
  const binding: ComboBinding = {
    text,
    get build() { buildReads++; return bits[0] === '1' ? buildC3Messages : buildExtractionMessages; },
    observeDecode(value) { decoded.push(value); throw new Error('diagnostic_unavailable'); },
  };
  const options: CandidateTurnRuntimeOptions = {
    own: { ownAnchors: anchors, ownImage }, rotationMode: 'relative_0', strategy: script.strategy ?? 'repair-first',
    timeouts: { localMs: 45000, decisionMs: 15000, generationMs: 40000, observationMs: 85000 },
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { throw new Error('unavailable'); } },
    spec, baseProfileSha256: script.entry ? base : seed, now: () => 10,
    async onPersistInFlight(snapshot) {
      saves.push(snapshot);
      order.push(snapshot.state.inFlightTurn?.semanticUnits[0].source ?? snapshot.state.deferredAiExtraction!.state);
      if (script.failFirstSave && saves.length === 1) throw new Error('write_failed');
    },
    async sendOnce(messages, { phase }) {
      wire.push(JSON.stringify(messages));
      order.push(phase);
      systems.push(messages[0].content);
      const target = JSON.parse(messages[1].content).targetText;
      return { kind: 'ok', model: 'mock', finishReason: 'stop', refusal: 'absent', postCount: 1, httpStatus: 200,
        usage: { inputTokens: null, outputTokens: null }, serviceTier: { requested: null, served: null },
        text: script.replies?.[systems.length - 1] ?? JSON.stringify({ overflow: false, units: [target] }) };
    },
    onHumanExtractionDiagnostic(d) { diagnostics.push(d); },
    onAiExtractionDiagnostic(d) { diagnostics.push(d); },
    async jev(request, stage) {
      order.push(stage);
      wire.push(JSON.stringify(request));
      return Object.fromEntries(Object.entries(request.questions).map(([key, { criteria }]) => {
        const labels = Object.keys(criteria);
        return [key, { type: 'choice', choice: labels[0],
          probabilities: Object.fromEntries(labels.map((label, i) => [label, Number(i === 0)])) }];
      }));
    },
    client: { async complete(messages, { phase }) {
      order.push(phase);
      wire.push(JSON.stringify(messages));
      if (script.failFirstGeneration && order.filter(s => s === 'generation').length === 1) throw new Error('generation_failed');
      return { text: ai.text };
    } },
  };
  function create() {
    switch (script.entry) {
      case 'C': return createCandidateTurnRuntime(options);
      case 'C3': return createC3TurnRuntime(options);
      case 'extra': return Reflect.apply(createCandidateTurnRuntime, undefined,
        [{ ...options, binding, combo: text, ...binding }, binding]);
      default: return createComboTurnRuntime(options, binding);
    }
  }
  const runtime = create();
  async function run(state?: CandidateState, events = [human]) {
    const result = await runtime.runAiTurn({ events, lastEventId: events.at(-1)!.id, requestSeq: 1,
      privateState: state ?? await runtime.initializePrivateState() });
    assert.equal(result.text, ai.text);
    return result.privateState as CandidateState;
  }
  return { runtime, run, seed, saves, wire, order, systems, diagnostics, decoded, buildReads: () => buildReads };
}

test('the one-argument candidate entry ignores extra options and positional bindings', async t => {
  t.mock.method(Date, 'now', () => 100);
  assert.equal(createCandidateTurnRuntime.length, 1);
  const clean = fixture({ entry: 'C' }), extra = fixture({ entry: 'extra' });
  for (const h of [clean, extra]) {
    await h.runtime.completeDeferredAiExtraction(await h.run(), published, null);
    assert.equal(h.runtime.profileSha256, candidateExtractionProfileHash(base, spec));
    assert.deepEqual(h.decoded, []);
  }
  assert.deepEqual(extra.wire, clean.wire);
  assert.equal(JSON.stringify(extra.saves), JSON.stringify(clean.saves));
});

test('one builder serves human, repair and published AI, with saves preceding dispatch', async () => {
  const h = fixture({ replies: ['{'] });
  assert.equal(h.buildReads(), 1);
  const queued = await h.run();
  assert.equal(queued.deferredAiExtraction?.state, 'queued');
  const settled = await h.runtime.completeDeferredAiExtraction(queued, published, null);
  assert.equal(h.buildReads(), 1);
  assert.deepEqual(h.order.slice(0, 5), ['fallback_whole', 'local_extraction', 'local_extraction', 'terra', 'prestage']);
  assert.deepEqual(h.order.slice(-2), ['running', 'ai_extraction']);
  assert.deepEqual(h.systems, [C3_SYSTEM_PROMPT, C3_SYSTEM_PROMPT + '\n' + EXTRACTION_REPAIR_SENTENCES.json, C3_SYSTEM_PROMPT]);
  assert.deepEqual(h.decoded, [null, false, false]);
  assert.deepEqual(h.diagnostics.map(d => d.stats.acceptedAttempt), [2, 1]);
  assert.equal(settled.pendingEvidence?.status, 'assessed');
});

test('overflow declaration is observed from the exact decoded shape, independently of unit_limit', async () => {
  for (const declared of [true, false]) {
    const h = fixture({ replies: [JSON.stringify({ overflow: declared, units: declared ? [] : [...human.text] })] });
    await h.run();
    assert.deepEqual(h.decoded, [declared]);
    assert.equal(h.diagnostics[0].stats.finalCode, 'unit_limit');
    assert.equal(h.saves[1].state.inFlightTurn?.semanticUnits[0].source, 'fallback_whole');
  }
  const extra = fixture({ replies: ['{"overflow":true,"units":[],"other":0}'] });
  await extra.run();
  assert.equal(extra.decoded[0], false);
});

test('snapshot profile, strategy, memo and publication are checked even across a cold restart', async () => {
  const source = fixture();
  const queued = source.runtime.snapshot(await source.run());
  const guard = source.saves[0];
  const profileSha256 = candidateExtractionProfileHash(source.seed, spec);
  assert.equal(guard.state.trialState, null);
  assert.equal(guard.profileSha256, profileSha256);
  assert.equal(guard.state.inFlightTurn?.semanticUnits[0].source, 'fallback_whole');
  assert.equal(queued.profileSha256, profileSha256);
  assert.equal(queued.state.trialState?.approvalSha256, researchHash({ profileSha256, memo: observationMemo }));
  const same = fixture(), opposite = fixture({ strategy: 'bypass-enabled' });
  assert.equal(opposite.runtime.profileSha256, profileSha256);
  const others = [fixture({ bits: '011' }), fixture({ bits: '101' }), fixture({ bits: '110' }),
    fixture({ entry: 'C' }), fixture({ entry: 'C3' })];
  const invalid = { code: 'invalid_state' };
  for (const [snapshot, events] of [[guard, [human]], [queued, published]] as const) {
    assert.deepEqual(Object.keys(snapshot), ['version', 'profileSha256', 'state']);
    assert.deepEqual(same.runtime.restorePrivateState(snapshot, events, memoSha), snapshot.state);
    for (const other of [...others, opposite]) {
      assert.throws(() => other.runtime.restorePrivateState(snapshot, events, memoSha), invalid);
      assert.deepEqual(other.order, []);
    }
    assert.throws(() => same.runtime.restorePrivateState(snapshot, events, '0'.repeat(64)), invalid);
    assert.throws(() => same.runtime.restorePrivateState({ ...snapshot, version: 'old' } as CandidateSnapshot, events, memoSha), invalid);
  }
  assert.throws(() => same.runtime.restorePrivateState(guard, [{ ...human, text: '先が短いね。' }], memoSha), invalid);
  assert.throws(() => same.runtime.restorePrivateState(queued, [human, { ...ai, text: '別の公開文' }], memoSha), invalid);
  const other = others[0].runtime;
  assert.throws(() => other.restorePrivateState({ ...queued, profileSha256: other.profileSha256 }, published, memoSha), invalid);
  assert.deepEqual(same.order, []);
});

test('a warm save retry extracts once, but restoring the saved provisional guard discards that pending work', async () => {
  for (const restore of [false, true]) {
    const h = fixture({ failFirstSave: true });
    await assert.rejects(h.run(), /write_failed/);
    assert.deepEqual(h.order, ['fallback_whole']);
    const guard = h.saves[0];
    await h.run(restore ? h.runtime.restorePrivateState(guard, [human], memoSha) : guard.state);
    assert.deepEqual(h.decoded, restore ? [] : [false]);
    assert.equal(h.systems.length, restore ? 0 : 1);
    assert.equal(h.saves.at(-1)?.state.inFlightTurn?.semanticUnits[0].source, restore ? 'fallback_whole' : 'terra');
  }
});

test('restoring a pre-Jev journal drops later cached answers and prepared work but keeps the saved partition', async () => {
  const h = fixture({ failFirstGeneration: true });
  await assert.rejects(h.run(), /generation_failed/);
  const beforeJev = h.saves[1];
  assert.deepEqual(beforeJev.state.inFlightTurn?.calls, {});
  const first = h.wire.slice(1);
  assert.ok(first.length > 1);
  await h.run(h.runtime.restorePrivateState(beforeJev, [human], memoSha));
  assert.deepEqual(h.wire.slice(1 + first.length), first);
  assert.equal(h.systems.length, 1);
});

test('a changed public prefix invalidates warm research work for the same last event', async () => {
  const h = fixture({ failFirstGeneration: true });
  const initial = await h.runtime.initializePrivateState() as CandidateState;
  const events = (text: string): V26Event[] => [
    { ...ai, id: 'event-1', seq: 1, nonReferential: true, text }, { ...human, id: 'event-2', seq: 2 },
  ];
  await assert.rejects(h.run(initial, events('こんにちは。')), /generation_failed/);
  await h.run(initial, events('よろしく。'));
  assert.equal(h.systems.length, 2);
  assert.equal(h.order.filter(stage => stage === 'prestage').length, 2);
});

test('queued restoration keeps the binding, running restoration resolves delivery_unknown without resending', async () => {
  const source = fixture();
  const queued = source.runtime.snapshot(await source.run());
  const live = fixture();
  const resumed = live.runtime.restorePrivateState(queued, published, memoSha);
  await live.runtime.completeDeferredAiExtraction(resumed, published, null);
  assert.deepEqual(live.order, ['running', 'ai_extraction']);
  assert.deepEqual(live.systems, [C3_SYSTEM_PROMPT]);
  const cold = fixture();
  const recovered = cold.runtime.restorePrivateState(live.saves[0], published, memoSha);
  assert.deepEqual(recovered.deferredAiExtraction, { ...resumed.deferredAiExtraction, state: 'failed', error: 'delivery_unknown' });
  const settled = await cold.runtime.completeDeferredAiExtraction(recovered, published, null);
  assert.deepEqual(cold.order, []);
  assert.deepEqual(cold.decoded, []);
  assert.deepEqual(cold.diagnostics.map(({ stats }) => [stats.finalCode, stats.attempts]), [['delivery_unknown', []]]);
  assert.equal(settled.deferredAiExtraction, null);
  assert.deepEqual(settled.pendingEvidence, { eventId: ai.id, status: 'unassessed', quotes: [] });
  assert.equal(settled.judgments.length, 1);
  assert.equal(settled.judgments[0].extractionFailure, 'prior_failure');
});
