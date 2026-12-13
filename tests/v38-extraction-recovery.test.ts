import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { anchors, observationMemo, ownImage, slots } from './support/v26-scenarios/fixtures.ts';
import type { JevChoiceInput } from '../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import { CLAIM_PRUNE_V3 } from '../dialogue-model/runtime/memory/reference-graph.mjs';
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from '../dialogue-model/runtime/observation/initial-observation-generation.ts';
import { rotationMemoryPin } from '../dialogue-model/runtime/stimuli/rotation-memory.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../dialogue-model/runtime/web/participant-usage-policy.ts';
import { V36_PARTICIPANT_PROFILE, V37_PARTICIPANT_PROFILE, V38_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { assertJevLimits, jevRequestHash } from '../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import { createV36TurnRuntime, v36ParticipantProfileHash, v36RecordOptions, validateV36Record } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import type { V36PrivateState } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { createCandidateTurnRuntime } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { candidateExtractionProfileHash, EXTRACTION_CONTRACT_VERSION, EXTRACTION_DETAILED_FAILURES,
  MAC_CANDIDATE_EXTRACTION_SPEC as spec, toLegacyAiExtractionFailure } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import type { CandidateHumanUnit, CandidateSnapshot, CandidateState, CandidateTurnRuntimeOptions, ExtractionDiagnostic,
  ExtractionSendResult } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { buildEvidenceTable } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { createTrialTurns } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import type { TrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { V38_DEFAULT_VARIANT, v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { fallbackSemanticUnits } from '../dialogue-model/runtime/jev-strategy-trial/semantic-units.ts';

const setup = {
  own: { ownAnchors: anchors, ownImage }, rotationMode: 'relative_0', strategy: 'repair-first',
  timeouts: { localMs: 1000, decisionMs: 1000, generationMs: 1000, observationMs: 1000 },
  observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { throw new Error('unavailable'); } },
} as const;
const memoSha = researchHash(observationMemo);
const speech = 'こちらでは角が二つだよ。';
const human = (text = '先が長いね。', seq = 1): V26Event => ({ id: 'event-' + seq, seq, speaker: 'human', text });
const ai = (seq = 2): V26Event => ({ id: 'event-' + seq, seq, speaker: 'ai', text: speech });
type Choose = (field: string, labels: string[]) => string | undefined;
function answers(request: JevChoiceInput, choose?: Choose) {
  assertJevLimits(request);
  return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
    const labels = Object.keys(criteria);
    const choice = choose?.(field, labels) ?? labels[0];
    assert.ok(labels.includes(choice), field + ' missing ' + choice);
    return [field, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
  }));
}

test('legacy v36, v37 and v38 profile, journal, record and restored wire bytes match a27cca8a', async t => {
  t.mock.method(Date, 'now', () => 100);
  for (const profile of [V36_PARTICIPANT_PROFILE, V37_PARTICIPANT_PROFILE, V38_PARTICIPANT_PROFILE] as const) {
    const profileSha256 = v36ParticipantProfileHash({ synthetic: true }, profile);
    const wire: unknown[] = [], saves: V36PrivateState[] = [], traces: object[] = [];
    const create = () => createV36TurnRuntime({ ...setup, participantDialogueProfile: profile, profileSha256,
      onPersistInFlight(state) { saves.push(structuredClone(state)); },
      onJevTurnTrace(trace) { traces.push(trace); },
      async jev(request, stage) { wire.push([stage, request]); return answers(request); },
      client: { async complete(messages, { phase }) {
        wire.push([phase, messages]);
        const text = String(messages.at(-1)!.content);
        return { text: phase === 'generation' ? speech : JSON.stringify({ units: [{ start: 0, end: text.length, text }] }) };
      } },
    });
    const runtime = create();
    const events = [human()];
    const first = await runtime.runAiTurn({ events, lastEventId: 'event-1', requestSeq: 1, privateState: await runtime.initializePrivateState() });
    events.push(ai());
    const state = await runtime.completeDeferredAiExtraction(first.privateState, events, undefined, undefined);
    const pin = rotationMemoryPin();
    const record = {
      options: { jevResearch: true, participantDialogueProfile: profile, profileSha256, ...v36RecordOptions(profile),
        referenceMemory: true, memoryPruneVersion: CLAIM_PRUNE_V3, initialObservationGeneration: INITIAL_OBSERVATION_STRUCTURED_V2,
        participantRuntimeProfile: PARTICIPANT_PRODUCTION_PROFILE, rotationMemory: { pin, used: pin },
        participantModelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra-2026-11-01', jevModelId: 'typesafe/jev-1.14-20261014' } },
      strategy: setup.strategy, queueState: { privateState: state, requestSeq: 1, events: [...events] },
      initialObservation: { memoSha256: memoSha }, judgments: state.judgments, ownLedger: state.ledger,
      jevTraces: [{ ...traces[0], status: 'committed', extractionStatus: 'assessed' }], attempts: runtime.getAttempts(),
      deferredAiExtractionTimings: [], aiPublicSettlement: null, jevLedger: {},
    };
    validateV36Record(record, setup.strategy, profileSha256, profile);
    const restored = create();
    const privateState = restored.restorePrivateState(structuredClone(state), events, memoSha);
    events.push(human('次は？', 3));
    const second = await restored.runAiTurn({ events, lastEventId: 'event-3', requestSeq: 2, privateState });
    const digest = createHash('sha256').update(JSON.stringify({ profileSha256, saves, record, wire, second })).digest('hex');
    assert.equal(digest, {
      [V36_PARTICIPANT_PROFILE]: 'c2b5b1bb08579b6ab19333c6bf181a7ce1c4e5fb1ae74a0256c55f5b04def044',
      [V37_PARTICIPANT_PROFILE]: '4ea0fb7d5a15927b9e07cc0f9a1ef7945ff1deebb272dad1a54f4dedee17f135',
      [V38_PARTICIPANT_PROFILE]: '05d2a4c6c77243f73174d7dc9dc75f2445e3f9ba1503ac7a7997bee57012243c',
    }[profile]);
  }
});

const baseProfileSha256 = v36ParticipantProfileHash({ synthetic: true }, V38_PARTICIPANT_PROFILE);
const extractionVersion = EXTRACTION_CONTRACT_VERSION;
const receipt = { postCount: 1, httpStatus: 200, usage: { inputTokens: null, outputTokens: null },
  serviceTier: { requested: null, served: null } } as const;
const ok = (...units: string[]): ExtractionSendResult => ({ ...receipt, kind: 'ok', model: 'mock', finishReason: 'stop',
  refusal: 'absent', text: JSON.stringify({ overflow: false, units }) });
const timeout: ExtractionSendResult = { ...receipt, kind: 'timeout', httpStatus: null };
type Trace = { research: { units: Pick<CandidateHumanUnit, 'id' | 'kind' | 'source'>[] }; planInputMode: string; planPageCount: number };
type Script = {
  choose?: Choose;
  reply?: (text: string, attempt: number) => ExtractionSendResult | Promise<ExtractionSendResult>;
  save?: (snapshot: CandidateSnapshot, write: number) => void | Promise<void>;
  strategy?: CandidateTurnRuntimeOptions['strategy'];
};
async function fixture(script: Script = {}) {
  const saves: CandidateSnapshot[] = [], traces: Trace[] = [];
  const posts: string[] = [], phases: string[] = [];
  const wire: { stage: string; request: JevChoiceInput; hash: string }[] = [];
  const humanDiag: ExtractionDiagnostic[] = [], aiDiag: ExtractionDiagnostic[] = [];
  const options: CandidateTurnRuntimeOptions = {
    ...setup, strategy: script.strategy ?? setup.strategy, baseProfileSha256, spec, now: () => 10,
    async sendOnce(messages, { signal, ...call }) {
      signal.throwIfAborted();
      posts.push(JSON.stringify({ messages, call }));
      const { targetText } = JSON.parse(messages[1].content);
      return script.reply?.(targetText, posts.length) ?? ok(targetText);
    },
    onJevTurnTrace(trace) { traces.push(structuredClone(trace) as Trace); },
    async onPersistInFlight(snapshot) {
      saves.push(snapshot);
      await script.save?.(snapshot, saves.length);
    },
    onHumanExtractionDiagnostic(record) { humanDiag.push(record); throw new Error('diagnostics unavailable'); },
    onAiExtractionDiagnostic(record) { aiDiag.push(record); throw new Error('diagnostics unavailable'); },
    async jev(request, stage) {
      const triage = Object.keys(request.questions).every(key => key.startsWith('triage_'));
      wire.push({ stage: triage ? 'triage' : stage, request, hash: jevRequestHash(request) });
      return answers(request, script.choose);
    },
    client: { async complete(_, { phase }) {
      phases.push(phase);
      assert.ok(['generation', 'final_submission'].includes(phase));
      return { text: speech };
    } },
  };
  const runtime = createCandidateTurnRuntime(options);
  const initial = await runtime.initializePrivateState() as CandidateState;
  async function run(privateState = initial, events = [human()], signal?: AbortSignal) {
    const result = await runtime.runAiTurn({ privateState, events, lastEventId: events.at(-1)!.id, requestSeq: 7, signal });
    assert.equal(result.text, speech);
    return result.privateState as CandidateState;
  }
  return { options, runtime, initial, run, saves, posts, wire, phases, humanDiag, aiDiag, traces };
}

const priorHuman = human('左に耳があるね。');
const priorEvents = [priorHuman, ai()];
function withIssues(state: CandidateState, count: number) {
  const trial = state.trialState!;
  const memory = createTrialMemory({ newIssues: Array.from({ length: count }, (_, i) => ({
    id: 'issue_' + i, point: '耳の向き' + i, figures: [slots[i % slots.length]], evidence: [`q_1_0_${priorHuman.text.length}` as const],
  })) });
  return { ...state, trialState: { ...trial, memory } };
}

test('F-01 all compact and paged Jev sends hide fallback provenance', async () => {
  const seed = await fixture();
  const state = await seed.runtime.completeDeferredAiExtraction(await seed.run(seed.initial, [priorHuman]), priorEvents, null);
  for (const count of [0, 75]) {
    const pair = [];
    for (const fallback of [false, true]) {
      const h = await fixture({
        reply: text => fallback ? timeout : ok(text),
        choose(field) {
          if (field.startsWith('triage_')) return 'active';
          if (field === 'new_gap_local_1') return 'explicit';
          // Ten current issues and 65 waiting issues exercise both page layouts.
          if (/^link_\d_q_3_/u.test(field)) return 'raises_issue';
        },
      });
      const events = [...priorEvents, human(undefined, 3)];
      const saved = withIssues(state, count);
      await h.run(h.runtime.restorePrivateState(h.runtime.snapshot(saved), events, memoSha), events);
      const trace = h.traces[0];
      assert.equal(trace.planInputMode, count ? 'paged_full' : 'compact_with_evidence');
      assert.equal(trace.planPageCount > 0, !!count);
      assert.equal(h.wire.some(w => w.stage === 'triage'), !!count);
      for (const stage of ['prestage', 'plan', 'plan_details']) {
        const sent = h.wire.filter(w => w.stage === stage);
        assert.ok(count ? sent.length > 1 : sent.length === 1, stage);
        const tables = sent.flatMap(({ request }) => {
          const state = JSON.parse(request.state);
          return state.semanticUnits ?? state.evidence?.semanticUnits ?? [];
        });
        assert.ok(tables.length, stage);
        for (const row of tables) assert.deepEqual(Object.keys(row), ['id', 'kind']);
      }
      assert.deepEqual(trace.research.units.map(u => u.source), [fallback ? 'fallback_whole' : 'terra']);
      assert.doesNotMatch(JSON.stringify([h.saves, h.traces]), /extractPending|unitsPersisted|humanDiagEmitted/);
      pair.push(h.wire.map(({ stage, request, hash }) => [stage, JSON.stringify(request), hash]));
    }
    assert.deepEqual(pair[0], pair[1]);
  }
});

test('F-02 initial save rejected after copying the guard, same-process re-injection still extracts once', async () => {
  let external: CandidateState;
  const h = await fixture({ save(snapshot, n) {
    external = structuredClone(snapshot.state);
    if (n === 1) throw new Error('write_failed');
  } });
  await assert.rejects(h.run(), /write_failed/);
  assert.deepEqual([h.posts.length, h.wire.length, h.humanDiag.length], [0, 0, 0]);
  assert.equal(external!.inFlightTurn?.semanticUnits[0].source, 'fallback_whole');
  const state = await h.run(external!);
  assert.equal(state.inFlightTurn, null);
  assert.ok(h.wire.length);
  assert.equal(h.posts.length, 1);
  assert.equal(h.humanDiag.length, 1);
  assert.equal(h.humanDiag[0].eventId, 'event-1');
  assert.equal(h.humanDiag[0].requestSeq, 7);
  assert.equal(h.humanDiag[0].stats.finalOk, true);
  assert.equal(h.saves[2].state.inFlightTurn?.semanticUnits[0].source, 'terra');
  assert.deepEqual(h.phases, ['generation']);
});

test('F-02 a rejected result write retains its verified partition even if the prior guard is echoed', async () => {
  const h = await fixture({ reply: () => ok('先が', '長いね。'), save(_, n) {
    if (n === 2 || n === 3) throw new Error('write_failed');
  } });
  await assert.rejects(h.run(), /write_failed/);
  await assert.rejects(h.run(h.saves[0].state), /write_failed/);
  assert.deepEqual([h.posts.length, h.wire.length, h.humanDiag.length], [1, 0, 1]);
  await h.run(h.saves[0].state);
  assert.deepEqual([h.posts.length, h.humanDiag.length], [1, 1]);
  assert.ok(h.wire.length);
  const units = h.saves[1].state.inFlightTurn!.semanticUnits;
  assert.equal(units.length, 3);
  for (const save of h.saves.slice(2)) assert.deepEqual(save.state.inFlightTurn!.semanticUnits, units);
  assert.deepEqual(h.saves[3].state.inFlightTurn!.calls, {});
});

test('F-02 explicit restore discards pending flags and a cold restart reuses the first saved Jev answer', async () => {
  const h = await fixture({ save(_, n) { if (n === 1) throw new Error('write_failed'); } });
  await assert.rejects(h.run(), /write_failed/);
  await h.run(h.runtime.restorePrivateState(h.saves[0], [human()], memoSha));
  assert.deepEqual([h.posts.length, h.humanDiag.length], [0, 0]);
  assert.equal(h.traces.at(-1)!.research.units[0].source, 'fallback_whole');
  const cold = await fixture();
  const first = h.saves.find(s => Object.keys(s.state.inFlightTurn!.calls).length === 1)!;
  await cold.run(cold.runtime.restorePrivateState(first, [human()], memoSha));
  assert.deepEqual(cold.wire, h.wire.slice(1));
  assert.deepEqual([cold.posts.length, cold.humanDiag.length], [0, 0]);
});

test('candidate spec, profile and exact snapshot envelope are mandatory', async () => {
  const { runtime, options, initial } = await fixture();
  assert.equal(runtime.profileSha256, candidateExtractionProfileHash(baseProfileSha256, spec));
  assert.throws(() => createCandidateTurnRuntime({ ...options, spec: { ...spec, maxUnits: 4 } } as never), /invalid_extraction_spec/);
  for (const bad of [{ baseProfileSha256: 'bad' }, { sendOnce: null }, { onPersistInFlight: null }]) {
    assert.throws(() => createCandidateTurnRuntime({ ...options, ...bad } as never), /invalid_candidate_options/);
  }
  const snap = runtime.snapshot(initial);
  assert.notEqual(snap.state.ledger, initial.ledger);
  for (const wrong of [initial, { ...snap, profileSha256: baseProfileSha256 }, { ...snap, version: 'legacy' }, { ...snap, other: 1 }]) {
    assert.throws(() => runtime.restorePrivateState(wrong as CandidateSnapshot, [], memoSha), { code: 'invalid_state' });
  }
  assert.throws(() => runtime.restorePrivateState(snap, [], '0'.repeat(64)), { code: 'invalid_state' });
});

function partition(parts: string[], turn = 1, fallback = false): CandidateHumanUnit[] {
  let offset = 0;
  const children = parts.map((text): CandidateHumanUnit => {
    const start = offset;
    offset += text.length;
    return { turn, speaker: 'human', text, start, end: offset, id: `q_${turn}_${start}_${offset}`, kind: 'semantic_unit', source: 'terra' };
  });
  return [...(parts.length === 1 ? [] : children), { turn, speaker: 'human', text: parts.join(''), start: 0, end: offset,
    id: `q_${turn}_0_${offset}`, kind: 'whole_utterance_guard', source: fallback ? 'fallback_whole' : 'terra' }];
}

test('F-01/F-02 evidence and snapshot validation share the same closed partition contract', async () => {
  const h = await fixture();
  const text = 'ABCDE。';
  const event = human(text);
  const target = { speaker: 'human', text, turn: 1 } as const;
  const flight = { humanEventId: event.id, calls: {}, fault: null, transientRetries: 0 };
  const snapshot = (semanticUnits: CandidateHumanUnit[]) => h.runtime.snapshot({ ...h.initial, inFlightTurn: { ...flight, semanticUnits } });
  const table = (semanticUnits: CandidateHumanUnit[]) => buildEvidenceTable({ publicTurns: [target], extractionVersion, semanticUnits });
  for (const n of [1, 2, 3, 4, 5]) {
    const units = partition([...text.slice(0, n - 1), text.slice(n - 1)]);
    const rows = table(units).semanticUnits!;
    assert.equal(rows.length, n === 1 ? 1 : n + 1);
    assert.ok(Object.isFrozen(rows));
    for (const row of rows) {
      assert.ok(Object.isFrozen(row));
      assert.deepEqual(Reflect.ownKeys(row), ['id', 'kind']);
    }
    assert.deepEqual(h.runtime.restorePrivateState(snapshot(units), [event], memoSha).inFlightTurn!.semanticUnits, units);
  }
  const legacy = buildEvidenceTable({ publicTurns: [target], semanticUnits: fallbackSemanticUnits(target) });
  assert.deepEqual(Reflect.ownKeys(legacy.semanticUnits![0]), ['id', 'kind', 'source']);
  const pair = partition(['ABCDE', '。']);
  assert.equal(table(pair).localIssues.length, 3);
  const [a, b, guard] = pair;
  const sparse = [a, b, guard];
  delete sparse[0];
  for (const wrong of [undefined, [], sparse, [a, guard], partition([...text]), [a, guard, b], [b, a, guard],
    [{ ...guard, source: 'fallback_sentence_split' }], [a, b, { ...guard, source: 'fallback_whole' }],
    [a, b, { ...guard, kind: 'semantic_unit' }], [{ ...guard, id: 'q_1_0_5' }], [{ ...guard, text: 'ABCDEF' }],
    [{ ...a, id: 'q_1_0_4', end: 4, text: 'ABCD' }, b, guard], [...pair, ...partition(['other'], 2)]]) {
    assert.throws(() => table(wrong as CandidateHumanUnit[]), /invalid_v36_evidence_unit/);
    assert.throws(() => h.runtime.restorePrivateState(snapshot(wrong as CandidateHumanUnit[]), [event], memoSha), { code: 'invalid_state' });
  }
  assert.throws(() => buildEvidenceTable({ publicTurns: [target, { ...target, turn: 2 }], extractionVersion, semanticUnits: pair }),
    /invalid_v36_evidence_unit/);
  for (const patch of [{ calls: { bogus: {} } }, { fault: {} }, { reobservation: {} }, { transientRetries: -1 }, { humanEventId: 'event-2' }]) {
    const saved = snapshot(pair);
    Object.assign(saved.state.inFlightTurn!, patch);
    assert.throws(() => h.runtime.restorePrivateState(saved, [event], memoSha), { code: 'invalid_state' });
  }
  const missing = snapshot(pair);
  Reflect.deleteProperty(missing.state.inFlightTurn!, 'semanticUnits');
  assert.throws(() => h.runtime.restorePrivateState(missing, [event], memoSha), { code: 'invalid_state' });
  assert.throws(() => h.runtime.restorePrivateState(snapshot(pair), [human('ABCDEX')], memoSha), { code: 'invalid_state' });
  for (const text of ['\ud800', '\udc00']) {
    const check = (fallback: boolean) => {
      const units = partition([text], 1, fallback);
      return {
        evidence: () => buildEvidenceTable({ publicTurns: [{ ...target, text }], extractionVersion, semanticUnits: units }),
        restore: () => h.runtime.restorePrivateState(snapshot(units), [human(text)], memoSha),
      };
    };
    assert.throws(check(false).evidence, /invalid_v36_evidence_unit/);
    assert.throws(check(false).restore, { code: 'invalid_state' });
    assert.doesNotThrow(check(true).evidence);
    assert.doesNotThrow(check(true).restore);
  }
});

test('blank and oversized human targets never start a journal or POST', async () => {
  const h = await fixture();
  for (const text of ['', '　', '\u0085', 'あ'.repeat(2001)]) {
    await assert.rejects(h.run(h.initial, [human(text)]), { code: 'invalid_state' });
  }
  assert.deepEqual([h.posts.length, h.saves.length, h.wire.length], [0, 0, 0]);
});

test('queued or live running AI extraction uses the publication prefix and preserves the next input', async () => {
  for (const status of ['queued', 'running'] as const) {
    const h = await fixture();
    const pending = await h.run();
    const events = [human(), ai(), human('未来の発話', 3)];
    const state = h.runtime.restorePrivateState(h.runtime.snapshot(pending), events, memoSha);
    state.deferredAiExtraction!.state = status;
    await assert.rejects(h.runtime.finalRequest({ events, privateState: state }), { code: 'invalid_state' });
    const writes = h.saves.length;
    const settled = await h.runtime.completeDeferredAiExtraction(state, events, null);
    assert.equal(h.saves.length, writes + Number(status === 'queued'));
    assert.equal(state.deferredAiExtraction!.state, status);
    assert.deepEqual(settled.pendingEvidence, { eventId: 'event-2', status: 'assessed', quotes: ['q_2_0_' + speech.length] });
    assert.equal(settled.judgments[0].extractionStatus, 'assessed');
    assert.equal(settled.deferredAiExtraction, null);
    assert.deepEqual(settled.ledger, pending.ledger);
    assert.deepEqual(settled.trialState, pending.trialState);
    assert.equal(h.posts.length, 2);
    const post = JSON.parse(h.posts[1]);
    assert.equal(post.call.phase, 'ai_extraction');
    assert.deepEqual(JSON.parse(post.messages[1].content), { targetSpeaker: 'ai', targetText: speech, context: [{ speaker: 'human', text: human().text }] });
    assert.equal(h.aiDiag.length, 1);
    assert.deepEqual([h.aiDiag[0].eventId, h.aiDiag[0].requestSeq, h.aiDiag[0].stats.finalOk], ['event-2', 7, true]);
    await h.runtime.finalRequest({ events, privateState: settled });
    assert.deepEqual(h.phases, ['generation', 'final_submission']);
    await h.run(settled, events);
    assert.equal(h.humanDiag[1].eventId, 'event-3');
  }
});

test('B1 failure to save running rejects before any AI POST or diagnostic', async () => {
  const script: Script = {};
  const h = await fixture(script);
  const queued = await h.run();
  const posts = h.posts.length;
  script.save = async snapshot => {
    assert.equal(snapshot.state.deferredAiExtraction?.state, 'running');
    throw new Error('write_failed');
  };
  await assert.rejects(h.runtime.completeDeferredAiExtraction(queued, [human(), ai()], null), /write_failed/);
  assert.equal(queued.deferredAiExtraction?.state, 'queued');
  assert.equal(h.posts.length, posts);
  assert.equal(h.aiDiag.length, 0);
});

test('B1 invalidation during the running write prevents the first AI POST', async () => {
  const script: Script = {};
  const h = await fixture(script);
  const queued = await h.run();
  const posts = h.posts.length;
  script.save = () => h.runtime.clearInFlight();
  await assert.rejects(h.runtime.completeDeferredAiExtraction(queued, [human(), ai()], null), { name: 'AbortError' });
  assert.equal(h.posts.length, posts);
  assert.equal(h.aiDiag.length, 0);
});

test('B1 abort during AI POST then cold recovery settles delivery_unknown with no resend or invented attempt', async () => {
  const script: Script = {};
  const live = await fixture(script);
  const queued = await live.run();
  const events = [human(), ai()];
  const controller = new AbortController();
  const before = live.posts.length;
  let durable = live.runtime.snapshot(queued);
  script.save = async snapshot => {
    await Promise.resolve();
    durable = structuredClone(snapshot);
  };
  script.reply = text => {
    assert.deepEqual(durable.state.deferredAiExtraction, { ...queued.deferredAiExtraction, state: 'running', error: null });
    controller.abort();
    return ok(text);
  };
  await assert.rejects(live.runtime.completeDeferredAiExtraction(queued, events, null, controller.signal), { name: 'AbortError' });
  assert.equal(live.posts.length - before, 1);
  assert.equal(live.aiDiag.length, 0);

  const h = await fixture();
  const restored = h.runtime.restorePrivateState(durable, events, memoSha);
  assert.deepEqual(restored.deferredAiExtraction, { ...queued.deferredAiExtraction, state: 'failed', error: 'delivery_unknown' });
  const settled = await h.runtime.completeDeferredAiExtraction(restored, events, null);
  assert.equal(h.posts.length, 0);
  assert.equal(h.saves.length, 0);
  assert.equal(settled.deferredAiExtraction, null);
  assert.deepEqual(settled.pendingEvidence, { eventId: 'event-2', status: 'unassessed', quotes: [] });
  assert.equal(settled.judgments[0].extractionFailure, 'prior_failure');
  assert.deepEqual(h.aiDiag, [{ eventId: 'event-2', requestSeq: 7, stats: {
    phase: 'ai_extraction', mode: spec.mode, targetLength: speech.length, keptTurns: null, omittedTurns: null,
    attempts: [], totalMs: 0, firstAttemptOk: null, repairAttempted: false, repairedOk: null, finalOk: false,
    acceptedAttempt: null, finalCode: 'delivery_unknown', finalStage: 'recovery', repairSkipped: null,
  } }]);
  assert.deepEqual(h.runtime.restorePrivateState(h.runtime.snapshot(settled), events, memoSha), settled);
});

test('B1 the caller retries only the settled snapshot write after a successful AI POST', async () => {
  const script: Script = {};
  const h = await fixture(script);
  const queued = await h.run();
  const events = [human(), ai()];
  const before = h.posts.length;
  let durable = h.runtime.snapshot(queued);
  let fail = true;
  script.save = snapshot => {
    if (snapshot.state.deferredAiExtraction === null && fail) {
      fail = false;
      throw new Error('settlement_write_failed');
    }
    durable = structuredClone(snapshot);
  };
  const settled = await h.runtime.completeDeferredAiExtraction(queued, events, null);
  const saveResult = () => h.options.onPersistInFlight(h.runtime.snapshot(settled));
  await assert.rejects(saveResult(), /settlement_write_failed/);
  assert.equal(durable.state.deferredAiExtraction?.state, 'running');
  await saveResult();
  const cold = await fixture();
  const restored = cold.runtime.restorePrivateState(durable, events, memoSha);
  assert.deepEqual(restored, settled);
  assert.equal(restored.deferredAiExtraction, null);
  assert.equal(restored.pendingEvidence?.status, 'assessed');
  assert.equal(h.posts.length - before, 1);
  assert.equal(h.aiDiag.length, 1);
  assert.equal(cold.posts.length, 0);
});

test('AI failure uses only legacy categories in state and never repairs', async () => {
  assert.equal(EXTRACTION_DETAILED_FAILURES.length, 25);
  assert.deepEqual(EXTRACTION_DETAILED_FAILURES.map(toLegacyAiExtractionFailure), [
    'deadline', ...Array(8).fill('transport'), ...Array(3).fill('json'), ...Array(7).fill('units'),
    ...Array(4).fill('span'), 'prior_failure', 'prior_failure',
  ]);
  for (const [reply, reason] of [[timeout, 'deadline'], [ok('別'), 'copy_mismatch'], [ok(), 'empty_units'],
    [{ ...receipt, kind: 'network', httpStatus: null }, 'network']] as const) {
    const h = await fixture({ reply: (text, n) => n === 1 ? ok(text) : reply });
    const state = await h.runtime.completeDeferredAiExtraction(await h.run(), [human(), ai()], null);
    assert.deepEqual(state.pendingEvidence, { eventId: 'event-2', status: 'unassessed', quotes: [] });
    assert.equal(state.judgments[0].extractionFailure, toLegacyAiExtractionFailure(reason));
    assert.equal(state.judgments[0].extractionStatus, 'unassessed');
    assert.equal(h.posts.length, 2);
    assert.equal(h.aiDiag.length, 1);
    assert.equal(h.aiDiag[0].stats.finalCode, reason);
  }
});

test('model mismatch, parent abort and invalidation escape both phases without late writes or diagnostics', async () => {
  for (const phase of ['human', 'ai']) for (const cause of ['mismatch', 'abort', 'clear']) {
    const controller = new AbortController();
    const script: Script = {};
    const h = await fixture(script);
    const state = phase === 'human' ? h.initial : await h.run();
    const before = structuredClone(state);
    const writes = h.saves.length;
    script.reply = () => {
      if (cause === 'mismatch') return { ...receipt, kind: 'model_mismatch' };
      if (cause === 'abort') controller.abort();
      else h.runtime.clearInFlight();
      return ok('別');
    };
    await assert.rejects(phase === 'human' ? h.run(state, [human()], controller.signal)
      : h.runtime.completeDeferredAiExtraction(state, [human(), ai()], null, controller.signal),
    cause === 'mismatch' ? { code: 'model_mismatch', name: 'Error' } : { name: 'AbortError' });
    assert.deepEqual(state, before);
    assert.equal(h.saves.length, writes + 1);
    if (phase === 'ai') assert.equal(h.saves[writes].state.deferredAiExtraction?.state, 'running');
    assert.equal(h.posts.length, 1 + Number(phase === 'ai'));
    assert.equal(h.aiDiag.length, 0);
    if (phase === 'human') assert.deepEqual([h.wire.length, h.humanDiag.length], [0, 0]);
  }
});

test('a blocked save excludes concurrent calls and a restore invalidates its continuation', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const h = await fixture({ save: () => gate });
  const first = h.run();
  await assert.rejects(h.run(), { code: 'invalid_state' });
  const restored = h.runtime.restorePrivateState(h.saves[0], [human()], memoSha);
  release();
  await assert.rejects(first, { name: 'AbortError' });
  assert.deepEqual([h.wire.length, h.posts.length], [0, 0]);
  await h.run(restored);
  assert.equal(h.posts.length, 0);
});

test('first and repair requests are byte identical across strategies', async () => {
  const pair = [];
  for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
    const h = await fixture({ strategy, reply: (text, n) => n === 1 ? ok('別') : ok(text) });
    await h.run();
    assert.equal(h.posts.length, 2);
    assert.equal(h.humanDiag.length, 1);
    assert.equal(h.humanDiag[0].stats.acceptedAttempt, 2);
    assert.notEqual(h.posts[0], h.posts[1]);
    pair.push(h.posts);
  }
  assert.deepEqual(pair[0], pair[1]);
});

const trial = {
  own: setup.own, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
  approval: { sha256: 'synthetic', progressMode: 'facts_and_judgment', planStateMode: 'compact_with_evidence', timeouts: setup.timeouts },
} as const;
const variant = { agreedFixes: true, disableAutoMerge: true, strictPrestage: true, v38: v38Context(V38_DEFAULT_VARIANT, 'relative_0') };
const modes = ['whole', 'fallback', 'split', 'legacy'] as const;
type Mode = typeof modes[number];
const divided = (mode: Mode) => mode === 'split' || mode === 'legacy';
const question = '左と右、両方とも同じ？';
const history = [{ turn: 1, speaker: 'human', text: priorHuman.text }, { turn: 2, speaker: 'ai', text: question }] as const;

async function replay(mode: Mode, parts: string[], choose: Choose, prior: TrialMemory = createTrialMemory()) {
  const target = { turn: 3, speaker: 'human', text: parts.join('') } as const;
  let observations = 0, extractions = 0;
  const turns = createTrialTurns(trial, {
    async jev(request) { return answers(request, choose); },
    async extractSemanticUnits() { extractions++; throw new Error('unexpected extraction'); },
    async reobserve() { observations++; throw new Error('unavailable'); },
    async generate() { return speech; },
  }, variant);
  const units = mode === 'legacy' ? { semanticUnits: fallbackSemanticUnits(target) }
    : { extractionVersion, semanticUnits: partition(mode === 'split' ? parts : [target.text], 3, mode === 'fallback') } as const;
  const result = await turns.runTurn({ task: '名前を決めよう。', publicTurns: [...history, target], prior, ...units }, 'repair-first');
  assert.equal(result.status, 'published');
  assert.equal(extractions, 0);
  return { observations, questions: result.prepared.prestageRequest.questions,
    memory: result.state.memory, evidence: result.prepared.recognition.evidence };
}

test('candidate missing units never triggers legacy extraction', async () => {
  let calls = 0;
  const runtime = createTrialTurns(trial, {
    async jev() { calls++; }, async extractSemanticUnits() { calls++; },
  }, variant);
  await assert.rejects(runtime.prepareTurn({ task: '名前を決めよう。', publicTurns: [history[0]], extractionVersion } as never),
    /invalid_v36_evidence_unit/);
  assert.equal(calls, 0);
});

test('G1 reobservation is offered only for spans through 480, including a child of a long turn', async () => {
  for (const length of [480, 481, 2000]) for (const mode of modes) {
    const parts = ['左の耳。', '右'.repeat(length - 4)];
    const { questions, observations } = await replay(mode, parts, (field, labels) => field === 'reobserve' ? labels[1] : undefined);
    const expected = length === 480 || divided(mode);
    assert.equal(Object.hasOwn(questions, 'reobserve'), expected);
    assert.equal(observations, Number(expected));
    if (expected) assert.equal(Object.keys(questions.reobserve.criteria).includes('q_3_0_' + length + '_' + slots[0]), length === 480);
  }
});

test('G2 one routed quote cannot both continue A and independently continue B or open C', async () => {
  const prior = createTrialMemory({ newIssues: ['A', 'B'].map((id, i) => ({
    id, point: id, figures: [slots[i]], evidence: [`q_1_0_${priorHuman.text.length}` as const],
  })) });
  for (const second of ['continues_1', 'explicit']) for (const mode of modes) {
    const parts = ['耳は左。', second === 'explicit' ? 'しっぽも違う。' : '足は右。'];
    const { questions, evidence, memory } = await replay(mode, parts, field => {
      if (field === 'new_gap_local_1') return 'continues_0';
      if (field === 'new_gap_local_2') return second;
      if (field === 'new_gap_local_3') return 'same_as_units';
    }, prior);
    const [a, b] = evidence.currentHuman;
    assert.equal(evidence.currentHuman.length, divided(mode) ? 3 : 1);
    for (const id of evidence.currentHuman) {
      assert.ok(!Object.hasOwn(questions['link_1_' + id].criteria, 'continues'));
    }
    assert.ok(Object.hasOwn(questions.new_gap_local_1.criteria, 'continues_1'));
    assert.equal(Object.hasOwn(questions, 'new_gap_local_2'), divided(mode));
    assert.ok(memory.issues[0].evidence.includes(a));
    assert.equal(memory.issues[1].evidence.includes(b), divided(mode) && second === 'continues_1');
    assert.equal(memory.issues.length, divided(mode) && second === 'explicit' ? 3 : 2);
    if (memory.issues[2]) assert.deepEqual(memory.issues[2].evidence, [b]);
  }
});

test('G3 a name remains unadopted with its exact span when two figures share one quote', async () => {
  const parts = ['山にしよう。', '右はどれ？'];
  for (const mode of modes) {
    const id = 'q_3_0_' + (divided(mode) ? parts[0] : parts.join('')).length;
    const { memory } = await replay(mode, parts, field => {
      if (field === 'partner_name_proposal') return 'keep_' + id;
      if (field === 'referent_m_' + id.slice(2)) return divided(mode) ? 'figures_1' : 'figures_3';
      if (field === 'partner_name_start') return 'n_0';
      if (field === 'partner_name_end') return 'n_1';
    });
    assert.deepEqual(memory.naming.humanSources, [{ quoteId: id, proposedBy: 'human',
      figureId: divided(mode) ? slots[0] : null, span: { start: 0, end: 1, name: '山' } }]);
    assert.deepEqual(memory.naming.agreements, []);
    assert.deepEqual(memory.naming.unadoptedHumanProposalQuoteIds, [id]);
  }
});

test('G4 a mixed answer needs both an open AI question and two disjoint human quotes', async () => {
  const prior = createTrialMemory({ qa: [{ id: 'ask', questionQuoteId: `q_2_0_${question.length}`,
    issueId: null, figures: [], status: 'open', answer: null }] });
  for (const mode of modes) {
    const parts = ['はい。', 'いいえ。'];
    const select: Choose = (field, labels) => field === 'qa_0' ? labels.find(label => label.startsWith('mixed_')) : undefined;
    const { questions, memory } = await replay(mode, parts, select, prior);
    assert.equal(Object.keys(questions.qa_0.criteria).some(label => label.startsWith('mixed_')), divided(mode));
    assert.deepEqual(memory.qa[0].answer, divided(mode) ? { polarity: 'mixed', yesQuoteId: 'q_3_0_3', noQuoteId: 'q_3_3_7' } : null);
    assert.equal(memory.qa[0].status, divided(mode) ? 'answered' : 'open');
    assert.ok(!Object.hasOwn((await replay(mode, parts, select)).questions, 'qa_0'));
  }
});

test('a changed event text discards a prior unsaved extraction even when the event ID is reused', async () => {
  const h = await fixture({ save(_, n) { if (n === 2) throw new Error('write_failed'); } });
  await assert.rejects(h.run(), /write_failed/);
  const next = human('別の入力。');
  await h.run(h.initial, [next]);
  assert.equal(h.posts.length, 2);
  assert.deepEqual(h.saves[2].state.inFlightTurn!.semanticUnits, partition([next.text], 1, true));
  assert.deepEqual(h.saves[3].state.inFlightTurn!.semanticUnits, partition([next.text]));
});

test('an invalid partition after repair progresses on the first saved guard with no extra result write', async () => {
  const h = await fixture({ reply: () => ok('別') });
  const state = await h.run();
  assert.equal(h.posts.length, 2);
  assert.equal(h.humanDiag.length, 1);
  assert.equal(h.humanDiag[0].stats.finalCode, 'copy_mismatch');
  assert.equal(h.traces[0].research.units[0].source, 'fallback_whole');
  assert.deepEqual(Object.keys(h.saves[1].state.inFlightTurn!.calls), [h.wire[0].hash]);
  assert.equal(state.deferredAiExtraction?.state, 'queued');
});
