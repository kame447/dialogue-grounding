import { pathToFileURL } from 'node:url';
import { mockModel, recognize, select } from '../v41-validation/mock-worker.ts';
import { readRecord, type ReplayInput } from './record.ts';
import { monitor } from './inspect.ts';
import { flags, replay, type Complete } from './replay.ts';

// Deliberately select hold on the first evaluation. Subsequent turns must not inherit it.
export function mockPort(input: ReplayInput): Complete {
  const focus = input.own.ownAnchors[0].id;
  let index = 1;
  return async (stage, messages) => {
    let text = 'mock';
    if (stage === 'recognition') text = JSON.stringify(recognize(focus, input.events[index], index === 1));
    else if (stage === 'selection') text = JSON.stringify(select(messages, 'hold'));
    else if (stage === 'recovery') index += 2;
    else if (stage !== 'generation') throw Error('unexpected_stage');
    return { text, inputTokens: 0, outputTokens: 0 };
  };
}

async function main(names: string[]) {
  if (!names.length) throw Error('arguments');
  for (const name of names) {
    const { input, audit } = readRecord(name);
    const rows = await replay(input, monitor(input, audit), mockModel, mockPort(input));
    if (rows.length !== Math.floor((input.events.length - 1) / 2) ||
        rows.some((r, i) => r.trace.status !== 'ok' || r.trace.selection.status !== (i === 0 ? 'ok' : 'not_called') ||
          r.calls.length !== (i === 0 ? 4 : 3) || r.attempts.some(a => a !== 'in_progress')) ||
        rows[0]?.execution.issues[0]?.action.kind !== 'hold' || !rows[0]?.attempts.includes('in_progress')) throw Error('mock_checks');
    const labels = flags(rows, audit);
    console.log(JSON.stringify({ id: name, human: Math.floor(input.events.length / 2), replies: rows.length,
      checked: rows.flatMap(r => r.calls).length, recovery: rows.filter(r => r.calls.at(-1)?.stage === 'recovery').length,
      afterBypass: labels.filter(r => r.afterBypass).length,
      elapsedMs: Math.round(rows.reduce((sum, row) => sum + row.elapsedMs, 0)) }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => { console.error('mock_replay_failed'); process.exitCode = 1; });
}
