import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ValidationTransportError } from '../v40-vision-validation/transport.ts';
import type { Dispatch } from './pair.ts';

export const sourceRun = 'live-20261216-195107';
type Trial = { trial: number; id: string; repeat: number };

export function loadRecognition(privateRoot: string) {
  function lines(name: string) {
    const path = join(privateRoot, sourceRun, name + '.jsonl');
    if (realpathSync(path) !== path) throw new ValidationTransportError('replay_path');
    return readFileSync(path, 'utf8').split('\n').filter(Boolean);
  }
  return recognitionReplay(lines('requests'), lines('responses'), lines('usage'));
}

// D13 had exactly one A per trial. Never fall through to a paid A, including a correction request.
export function recognitionReplay(requests: string[], responses: string[], usage: string[]) {
  const index = (lines: string[], ledger = false) => {
    const rows = new Map<number, string>();
    for (const line of lines) {
      const row = JSON.parse(line);
      if (row.stage !== 'recognition' || row.cohort !== 'main' || (ledger && row.event !== 'settle')) continue;
      const trial = ledger ? row.done + 1 : row.trial;
      if (rows.has(trial)) throw new ValidationTransportError('duplicate_recognition');
      rows.set(trial, line);
    }
    return rows;
  };
  const sent = index(requests), received = index(responses), settled = index(usage, true);
  return ({ trial, id, repeat }: Trial, dispatch: Dispatch): Dispatch => {
    const log = JSON.parse(settled.get(trial) ?? 'null');
    const reply = JSON.parse(received.get(trial) ?? 'null');
    if (!log || log.id !== id || log.repeat !== repeat || log.error !== null || log.status !== 200 ||
        !Number.isSafeInteger(log.seq) || !reply || reply.id !== id || reply.repeat !== repeat ||
        reply.seq !== log.seq || reply.model !== 'gpt-6.1-terra' || typeof reply.text !== 'string' || !reply.text.trim())
      throw new ValidationTransportError('recognition_source');
    let matched = false;
    return async (stage, messages, timeoutMs) => {
      if (stage !== 'recognition') {
        if (!matched) throw new ValidationTransportError('missing_recognition');
        return dispatch(stage, messages, timeoutMs);
      }
      // Compare the original JSONL bytes (including key order) and the actual RPC payload digest.
      const line = JSON.stringify({ trial, id, repeat, stage, cohort: 'main', seq: log.seq, condition: null, messages });
      const hash = createHash('sha256').update(JSON.stringify({ purpose: 'dialogue_turn', messages })).digest('hex');
      if (matched || line !== sent.get(trial) || hash !== log.requestSha256)
        throw new ValidationTransportError('recognition_mismatch');
      matched = true;
      return reply.text;
    };
  };
}
