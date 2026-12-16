import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ValidationTransportError } from '../v40-vision-validation/transport.ts';
import type { Dispatch } from './pair.ts';

export const sourceRun = 'live-20261216-195107';
export const evaluationRun = 'live-20261216-201754';
export const comparisonRun = 'live-20261216-204205';
type Trial = { trial: number; id: string; repeat: number };
type ReusedStage = 'recognition' | 'evaluation' | 'selection' | 'generation';

export function loadReplay(privateRoot: string, stage: ReusedStage, condition: 1 | 2 | null = null) {
  function lines(name: string) {
    const run = stage === 'recognition' ? sourceRun : stage === 'evaluation' ? evaluationRun : comparisonRun;
    const path = join(privateRoot, run, name + '.jsonl');
    if (realpathSync(path) !== path) throw new ValidationTransportError('replay_path');
    return readFileSync(path, 'utf8').split('\n').filter(Boolean);
  }
  return stageReplay(lines('requests'), lines('responses'), lines('usage'), stage, condition);
}

// D16 has two independently sampled replies, even on trials with identical D messages.
export function loadTerraSide(root: string) {
  const a = loadReplay(root, 'recognition'), b = loadReplay(root, 'evaluation'), c = loadReplay(root, 'selection');
  const generation = [loadReplay(root, 'generation', 1), loadReplay(root, 'generation', 2)];
  return (key: Trial): Dispatch => {
    const unexpected = async (): Promise<never> => { throw new ValidationTransportError('extra_generation'); };
    const d = generation.map(replay => replay(key, unexpected));
    return a(key, b(key, c(key, (...args) => (d.shift() ?? unexpected)(...args))));
  };
}

// Never dispatch a reused stage, even for a correction.
export function stageReplay(requests: string[], responses: string[], usage: string[], saved: ReusedStage = 'recognition',
  condition: 1 | 2 | null = null) {
  const sequences = new Set<number>();
  const index = (lines: string[], ledger = false) => {
    const rows = new Map<number, string>();
    for (const line of lines) {
      const row = JSON.parse(line);
      if (row.stage !== saved || row.cohort !== 'main' || (ledger && row.event !== 'settle')) continue;
      if (condition !== null && (ledger ? !sequences.has(row.seq) : row.condition !== condition)) continue;
      if (!ledger) sequences.add(row.seq);
      const trial = ledger ? row.done + 1 : row.trial;
      if (rows.has(trial)) throw new ValidationTransportError('duplicate_' + saved);
      rows.set(trial, line);
    }
    return rows;
  };
  const sent = index(requests), received = index(responses), settled = index(usage, true);
  return ({ trial, id, repeat }: Trial, dispatch: Dispatch): Dispatch => {
    if ((saved === 'evaluation' || saved === 'selection') && !sent.has(trial) && !received.has(trial) && !settled.has(trial)) {
      return async (stage, messages, timeoutMs) => {
        if (stage !== 'generation') throw new ValidationTransportError('unexpected_' + saved + '_path');
        return dispatch(stage, messages, timeoutMs);
      };
    }
    const log = JSON.parse(settled.get(trial) ?? 'null');
    const reply = JSON.parse(received.get(trial) ?? 'null');
    if (!log || log.id !== id || log.repeat !== repeat || log.error !== null || log.status !== 200 ||
        !Number.isSafeInteger(log.seq) || !reply || reply.id !== id || reply.repeat !== repeat ||
        reply.seq !== log.seq || reply.model !== 'gpt-6.1-terra' || typeof reply.text !== 'string' || !reply.text.trim())
      throw new ValidationTransportError(saved + '_source');
    let matched = false;
    return async (stage, messages, timeoutMs) => {
      if (stage !== saved) {
        if (!matched) throw new ValidationTransportError('missing_' + saved);
        return dispatch(stage, messages, timeoutMs);
      }
      // Compare the original JSONL bytes (including key order) and the actual RPC payload digest.
      const line = JSON.stringify({ trial, id, repeat, stage, cohort: 'main', seq: log.seq, condition, messages });
      const hash = createHash('sha256').update(JSON.stringify({ purpose: 'dialogue_turn', messages })).digest('hex');
      if (matched || line !== sent.get(trial) || hash !== log.requestSha256)
        throw new ValidationTransportError(saved + '_mismatch');
      matched = true;
      return reply.text;
    };
  };
}
