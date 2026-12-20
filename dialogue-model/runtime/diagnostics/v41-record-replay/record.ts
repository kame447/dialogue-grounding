import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createTrialV2, modelView, trialStimulusV2 } from '../../stimuli/scatter-v2.mjs';
import { validateObservationMemo } from '../../observation/observe.ts';
import type { ObservationInput, ObservationMemo } from '../../observation/contract.ts';
import { researchHash } from '../../v2/research-profile.ts';
import { v26Events, v26PublicTurns } from '../../v26/state.ts';
import type { PublicTurn } from '../../v26/contract.ts';
import { projectOwnFigures, rotationMemorySource } from '../../../../workers/tangram-experiment/src/rotation-memory-source.ts';
import { privateRoot } from '../v41-validation/capture.ts';

export type ReplayInput = { own: ObservationInput; observationMemo: ObservationMemo; events: readonly PublicTurn[] };
export type AuditOnly = {
  internal: Set<string>;
  afterBypass: Set<number>;
  naming: { turn: number; figureId: string; name: string; kind: 'proposal' | 'agreement' }[];
  topics: Map<number, string[]>;
};

export function restoreBoard(record: {
  seed: number; options: { rotationMode: string; figureSelection: object; rotationMemory: { pin: unknown; used: unknown } };
  stimulus: unknown; initialObservation: { memoSha256: string };
  queueState: { privateState: { observationMemo: ObservationMemo } };
}) {
  const { rotationMode, figureSelection, rotationMemory } = record.options;
  if (rotationMode !== 'relative_90_180_270') throw Error('rotation_mode');
  const trial = createTrialV2({ seed: record.seed, rotationMode, figureSelection });
  if (!isDeepStrictEqual(trialStimulusV2(trial), record.stimulus)) throw Error('stimulus');
  const model = modelView(trial);
  const own: ObservationInput = { ownAnchors: model.anchors,
    ownImage: { mimeType: model.mimeType, base64: model.png.toString('base64') } };
  const memo = record.queueState.privateState.observationMemo;
  const observationMemo = validateObservationMemo({ observedAt: memo.observedAt,
    figures: memo.figures.map(f => ({ ...f, reobservations: [] })) }, own);
  if (researchHash(observationMemo) !== record.initialObservation.memoSha256) throw Error('initial_hash');
  const source = rotationMemorySource();
  if (!source || !isDeepStrictEqual(source.pin(), rotationMemory.pin) ||
      !isDeepStrictEqual(source.pin(), rotationMemory.used)) throw Error('rotation_pin');
  const projected = projectOwnFigures(trial, model.anchors, source);
  if (observationMemo.figures.some(f => !isDeepStrictEqual(projected.get(f.id), f.rotation))) throw Error('rotation_memo');
  return { own, observationMemo };
}

// These fields are available to the request monitor and retrospective scoring only.
function auditOnly(record: any): AuditOnly {
  const state = record.queueState.privateState;
  const internal = new Set<string>(), afterBypass = new Set<number>(), topics = new Map<number, string[]>();
  const naming: AuditOnly['naming'] = [];
  for (const issue of state.trialState.memory.issues) {
    internal.add(issue.id);
    for (const attempt of issue.attempts) internal.add(attempt.id);
  }
  for (const f of state.observationMemo.figures) {
    for (const observation of f.reobservations) internal.add(observation.observedAt);
  }
  const ledger = state.trialState.memory.naming;
  for (const p of ledger.proposals) if (p.proposedBy === 'ai') {
    naming.push({ kind: 'proposal', turn: p.turn, figureId: p.figureId, name: p.name });
  }
  for (const { proposal: p, turn } of ledger.agreements) {
    naming.push({ kind: 'agreement', turn, figureId: p.figureId, name: p.name });
  }
  for (const { turnIndex, research } of record.jevTraces) {
    const execution = research?.execution;
    if (!execution) continue;
    const figures = new Set<string>(research.prestage?.attention?.figures ?? []);
    for (const { action, figures: ids } of execution.issues) {
      if (['hold', 'carry'].includes(action.kind) && action.origin?.kind === 'ai') afterBypass.add(turnIndex + 3);
      for (const id of ids) figures.add(id);
    }
    topics.set(turnIndex + 1, [...figures]);
    for (const choices of [research.routeChoices, research.detailChoices, research.prestage?.choices]) {
      for (const label of Object.keys(choices ?? {})) if (/_/u.test(label) && label.length >= 8) internal.add(label);
    }
  }
  return { internal, afterBypass, topics, naming };
}

export function projectEvents(events: readonly unknown[], queue: readonly unknown[]) {
  const visible = v26PublicTurns(v26Events(events), events.length);
  const saved = v26PublicTurns(v26Events(queue), queue.length);
  if (!saved[0]?.nonReferential || visible.length !== saved.length ||
      visible.some((e, i) => e.speaker !== (i % 2 ? 'human' : 'ai') || e.text !== saved[i].text ||
        e.speaker !== saved[i].speaker || !!saved[i].nonReferential !== (i === 0))) throw Error('public_history');
  return visible.map(({ turn, speaker, text }) => ({ turn, speaker, text }));
}

export function readRecord(name: string) {
  const dir = join(privateRoot, 'records');
  if (!/^tangram-(participant|record)-[0-9a-f-]{36}\.json$/u.test(name) ||
    realpathSync(join(dir, name)) !== join(dir, name)) throw Error('record_path');
  const bytes = readFileSync(join(dir, name));
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (!readFileSync(join(dir, 'SHA256SUMS'), 'utf8').split('\n').includes(digest + '  ' + name)) throw Error('record_hash');
  const data = JSON.parse(bytes.toString('utf8'));
  const records = data.trials ? data.trials.flatMap((t: { record?: unknown }) => t.record ? [t.record] : []) : [data];
  if (records.length !== 1) throw Error('trial_count');
  const [record] = records;
  if (record.options.participantDialogueProfile !== 'participant_dialogue_v39_jev_strategy' ||
      record.strategy !== 'bypass-enabled') throw Error('profile');
  const events = projectEvents(record.events, record.queueState.events);
  const input: ReplayInput = { ...restoreBoard(record), events };
  return { input, audit: auditOnly(record) };
}
