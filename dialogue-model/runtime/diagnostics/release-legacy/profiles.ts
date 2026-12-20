// Loaded once from each physical runtime tree by compare.ts. All data are synthetic, with a fixed clock and seeds.
import assert from 'node:assert/strict';
import { V36_PARTICIPANT_PROFILE as v36, V37_PARTICIPANT_PROFILE as v37, V38_PARTICIPANT_PROFILE as v38,
  V36_STATE_VERSION } from '../../jev-strategy-trial/contract.ts';
import { V39_PARTICIPANT_PROFILE as v39 } from '../../jev-strategy-trial/v39-contract.ts';
import { V40_PARTICIPANT_PROFILE as v40 } from '../../jev-strategy-trial/visual-contract.ts';
import { createV40TurnRuntime, v36ParticipantProfileHash, v36RecordOptions } from '../../jev-strategy-trial/participant-runtime.ts';
import type { CandidateSnapshot, CandidateState } from '../../jev-strategy-trial/extraction-contract.ts';
import { rotationMemoryPin } from '../../stimuli/rotation-memory.ts';
import { researchHash } from '../../v2/research-profile.ts';
import { approveReception, createReception, receptionProtocolSha256, ROTATION_MODES, validateReceptionPlan,
  validateReceptionProtocolV3 } from '../../v2/reception.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../../web/participant-usage-policy.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 as fast } from '../../web/terra-service-tier.ts';
import { resolveWorkerV39, resolveWorkerV40 } from '../../../../workers/tangram-experiment/src/participant-runtime.ts';
import { resolveParticipantConfiguration } from '../../../../workers/tangram-experiment/src/participant-configuration.ts';
import { effectiveDialogueProfile, isDialogueProfileChoice, isStoredDialogueProfileChoice,
  selectableSetting } from '../../../../workers/tangram-experiment/src/admin/reception-settings.ts';
import { profileFor } from '../v38-naming-live.mjs';
import { mechanismBoard, VALIDATION_SLOTS } from '../v40-vision-validation/cases.ts';

export type Measurement = { version: string; area: string; key: string; value: unknown };
type Checkpoint = { published: CandidateSnapshot; inFlight: CandidateSnapshot };
const modelPin = { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra',
  jevModelId: 'typesafe/jev-1.14-20261014' } as const;
const reject = async (): Promise<never> => { throw Error('unexpected_provider_call'); };
const proxy = { participantPolicy: reject, participantChat: reject, participantChoices: reject,
  participantUsagePolicy: reject, participantUsageChat: reject, participantUsageGeneration: reject, participantUsageChoices: reject,
  async participantUsagePolicyV3() { return modelPin; }, async participantInitialObservationPolicy() { return 'structured_outputs_v2'; } };
const approvedAt = '2000-01-02T00:00:00.000Z';
const pending = createReception({ receptionId: '00000000-0000-4000-8000-000000000001', objectId: 'a'.repeat(64),
  createdAt: approvedAt, number: null });
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

async function profiles(rows: Measurement[]) {
  const { own } = mechanismBoard();
  // v36–v38 hash their Worker profile and record options; separate pinned manifests first appear in v39.
  for (const [version, value] of Object.entries({ v36, v37, v38, v39, v40, default: 'default' } as const)) {
    assert.ok(isStoredDialogueProfileChoice(value));
    const entry = { revision: 1, savedAt: approvedAt, value };
    const effective = effectiveDialogueProfile(v36, entry);
    const selected = selectableSetting(entry, v36)?.value;
    rows.push({ version, area: 'stored', key: 'choice', value: { value, effective, selected, selectable: isDialogueProfileChoice(value) } });
    if (value === v36 || value === v37 || value === v38) {
      const profile = profileFor(own, value);
      rows.push({ version, area: 'manifest', key: 'profile', value: { profile, ...v36RecordOptions(value), stateVersion: V36_STATE_VERSION } },
        { version, area: 'pin', key: 'profile', value: v36ParticipantProfileHash(profile, value) });
    }
    for (const rotationMode of ROTATION_MODES) for (const policy of [undefined, fast] as const) {
      const key = rotationMode + '/' + (policy ?? 'standard');
      const protocol = validateReceptionProtocolV3({ schemaVersion: 'reception_protocol_v3', revision: 1,
        protocolId: '00000000-0000-4000-8000-000000000002', allowedOrders: [['repair-first', 'bypass-enabled']],
        referenceMemory: true, seedPolicy: 'per_trial', betweenTrials: 'none', receptionNumberFormat: 'daily_seq3',
        figureSelection: { mode: 'custom', figureIds: ['F1', 'F2', 'F3'] }, figureSetPolicy: 'shared', rotationMode });
      const env = { PARTICIPANT_TERRA_ENABLED: 'on', PARTICIPANT_TERRA_ALL_ROLES_ENABLED: 'on',
        PARTICIPANT_TERRA_PROFILE: PARTICIPANT_PRODUCTION_PROFILE, PARTICIPANT_TERRA_SERVICE_TIER_POLICY: policy,
        PARTICIPANT_DIALOGUE_PROFILE: selected === undefined ? effective : v36, PARTICIPANT_AI_PROXY: proxy };
      const config = await resolveParticipantConfiguration(env, protocol, selected);
      assert.equal(config.proxy, proxy);
      rows.push({ version, area: 'configuration', key, value: config.participant });
      const input = { rotationMode, modelPin, terraServiceTierPolicy: policy };
      const resolved = value === v39 ? resolveWorkerV39(input) : value === v40 ? resolveWorkerV40(input) : undefined;
      if (resolved) rows.push({ version, area: 'manifest', key, value: resolved.manifest },
        { version, area: 'pin', key, value: resolved.pin });
      let seed = 211;
      const { plan } = await approveReception(pending, { ...config.participant,
        ...(resolved && { [version + 'Pin']: resolved.pin }), rotationMemory: rotationMemoryPin(), order: 0, expectedRevision: 0,
        protocol, expected: { protocolId: protocol.protocolId, revision: 1, sha256: receptionProtocolSha256(JSON.stringify(protocol)) },
        approvedAt, randomSeed: () => seed++ });
      rows.push({ version, area: 'plan', key, value: validateReceptionPlan(clone(plan)) });
    }
  }
}

async function session(strategy: 'repair-first' | 'bypass-enabled', rows: Measurement[], main?: Checkpoint) {
  const { own, observationMemo } = mechanismBoard();
  const memo = researchHash(observationMemo);
  const [figureId] = VALIDATION_SLOTS;
  const resolved = resolveWorkerV40({ modelPin, rotationMode: 'relative_90_180_270', terraServiceTierPolicy: fast });
  const opening = [
    { id: 'event-1', seq: 1, speaker: 'ai', text: 'どれから話そう？', nonReferential: true },
    { id: 'event-2', seq: 2, speaker: 'human', text: '「鳥」にしようか？' },
  ] as const;
  const next = { id: 'event-4', seq: 4, speaker: 'human', text: 'どちらを向いている？' } as const;
  const calls: unknown[] = [], traces: unknown[] = [];
  let event: typeof opening[1] | typeof next = opening[1];
  let inFlight: CandidateSnapshot | undefined;
  function make() {
    return createV40TurnRuntime({ strategy, own, resolved, timeouts: profileFor(own).timeouts, now: () => 0,
      observer: { async observeAll() { return structuredClone(observationMemo); }, reobserve: reject },
      async onPersistInFlight(snapshot) {
        if (event === next && !inFlight && Object.keys(snapshot.state.inFlightTurn?.visualCalls ?? {}).length) inFlight = clone(snapshot);
      },
      onJevTurnTrace(trace) { traces.push(clone(trace)); },
      client: { async complete(messages, { phase }) {
        calls.push({ phase, messages });
        const quoteId = 'q_' + event.seq + '_0_' + event.text.length;
        const proposal = event.seq === 2;
        if (phase === 'generation') return { text: proposal ? '「鳥」でいこう。\n##採用 ' + quoteId + ' ' + figureId + ' 鳥' : '左向きだよ。' };
        assert.equal(phase, 'visual_decision');
        return { text: JSON.stringify({ target: { figures: [figureId], center: figureId, comparisonFigures: [] },
          references: [{ quoteId, role: 'target', figures: [figureId] }], observations: [], replies: [],
          naming: proposal ? [{ kind: 'propose', quoteId, name: '鳥', figureId, priorQuoteId: null,
            handling: 'adopt', mode: 'full', correctReferent: false }] : [], proposeNamesFor: [], gaps: [],
          movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null }, close: 'continue' }) };
      } },
    });
  }
  const runtime = make();
  const first = await runtime.runAiTurn({ events: opening, lastEventId: 'event-2', requestSeq: 1,
    privateState: await runtime.initializePrivateState() });
  const published = clone(runtime.snapshot(first.privateState as CandidateState));
  const history = [...opening, { id: 'event-3', seq: 3, speaker: 'ai', text: first.text } as const];
  const input = { events: [...history, next], lastEventId: next.id, requestSeq: 2 };
  event = next;
  const end = await runtime.runAiTurn({ ...input, privateState: first.privateState });
  assert.ok(inFlight);
  const saved = { published, inFlight };
  const completed = runtime.snapshot(end.privateState as CandidateState);
  for (const [key, value] of Object.entries({ ...saved, completed, traces, calls })) {
    rows.push({ version: 'v40', area: 'record', key: strategy + '/' + key, value });
  }
  // Always restore #345's serialized bytes in a fresh runtime, even when the candidate saved different bytes.
  for (const key of ['published', 'inFlight'] as const) {
    calls.length = traces.length = 0;
    const fresh = make();
    let value: unknown;
    try {
      const state = fresh.restorePrivateState(clone((main ?? saved)[key]), key === 'published' ? history : input.events, memo);
      const result = await fresh.runAiTurn({ ...input, privateState: state });
      value = { calls: calls.slice(), traces: traces.slice(), text: result.text, snapshot: fresh.snapshot(result.privateState as CandidateState) };
      if (!main) {
        assert.equal(calls.length, key === 'published' ? 2 : 1);
        assert.equal(result.text, end.text);
        assert.ok(JSON.stringify(result.privateState) === JSON.stringify(completed.state));
      }
    } catch (error) {
      if (!main) throw error;
      value = { rejected: true };
    }
    rows.push({ version: 'v40', area: 'restore', key: strategy + '/' + key, value });
  }
  return saved;
}

export async function measure(main?: Record<string, Checkpoint>) {
  const rows: Measurement[] = [];
  await profiles(rows);
  const checkpoints: Record<string, Checkpoint> = {};
  for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
    checkpoints[strategy] = await session(strategy, rows, main?.[strategy]);
  }
  return { rows, checkpoints };
}
