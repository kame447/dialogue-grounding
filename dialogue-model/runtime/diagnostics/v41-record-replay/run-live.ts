// From a clean reviewed checkout, use a fresh private directory for each record:
// node dialogue-model/runtime/diagnostics/v41-record-replay/run-live.ts --execute-live replay-YYYYMMDD-HHMMSS --tree <git tree> --record <basename> --agreed <source>
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateParticipantModelPin } from '../../v2/participant-model-pin.ts';
import { createValidationTransport, openRemoteValidationProxy, ValidationTransportError,
  type ValidationProxy } from '../v40-vision-validation/transport.ts';
import { readAgreed } from '../v41-validation/audit.ts';
import { privateRoot } from '../v41-validation/capture.ts';
import { selectWithJev, type JevProxy, type JevRecord } from '../v41-validation/jev-selection.ts';
import { v41CallOptions } from '../v41-validation/pair.ts';
import { monitor, type Stage } from './inspect.ts';
import { readRecord } from './record.ts';
import { flags, pairedReplay, type Complete } from './replay.ts';

export const limits = {
  44: { terra: { maxCalls: 300, tokenLimits: { input: 2_100_000, output: 120_000 } },
    jev: { calls: 50, input: 2_000_000, usd: 0.10 } },
  57: { terra: { maxCalls: 390, tokenLimits: { input: 2_700_000, output: 150_000 } },
    jev: { calls: 65, input: 2_600_000, usd: 0.15 } },
} as const;
type Budget = typeof limits[keyof typeof limits];
const files = ['usage', 'requests', 'responses', 'jev-selection', 'results', 'flags'] as const;
type Log = (file: typeof files[number], row: object) => void;
function stop(code: string): never { throw new ValidationTransportError(code); }

// The RPC has no per-request token or cost cap. Reserve the UTF-8 body size and the greater
// of the plan's per-token allowance and observed unit cost. Keep estimates out of reported usage.
export function meterJev(proxy: JevProxy, limit: Budget['jev']) {
  const usage = { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, unknownUsage: 0 };
  let reservedInput = 0, reservedCost = 0, rate = limit.usd / limit.input;
  let pending = 0;
  const metered: JevProxy = {
    async participantUsageChoices(payload, model) {
      const reserve = Buffer.byteLength(JSON.stringify(payload));
      if (usage.calls >= limit.calls || reservedInput + reserve > limit.input || reservedCost + reserve * rate > limit.usd) {
        throw Error('jev_budget');
      }
      pending = reserve;
      usage.calls++;
      return proxy.participantUsageChoices(payload, model);
    },
  };
  function settle(row: JevRecord, record: (row: JevRecord) => void) {
    // selectWithJev reports even a preflight exception to its recorder. Do not count it as an RPC.
    if (!pending) stop('jev_budget');
    record(row);
    const { prompt_tokens: input, completion_tokens: output, cost } = row.usage ?? {};
    if (input == null || output == null || cost == null) usage.unknownUsage++;
    usage.inputTokens += input ?? 0;
    usage.outputTokens += output ?? 0;
    usage.costUsd += cost ?? 0;
    reservedInput += input ?? pending;
    reservedCost += cost ?? pending * rate;
    pending = 0;
    if (input && cost != null) rate = Math.max(rate, cost / input);
    if (reservedInput > limit.input || reservedCost > limit.usd) stop('jev_budget');
  }
  return { metered, settle, usage };
}

export async function runRecord({ input, audit }: ReturnType<typeof readRecord>, lines: readonly string[],
  remote: { proxy: ValidationProxy & JevProxy; model: string }, budget: Budget, log: Log,
  progress: (summary: object) => void) {
  const pin = validateParticipantModelPin(await remote.proxy.participantUsagePolicyV3());
  if (pin.schemaVersion !== 'participant_model_pin_v3' || pin.terraModelId !== remote.model ||
      remote.model !== 'gpt-6.1-terra' || typeof remote.proxy.participantUsageChoices !== 'function') stop('policy');
  const inspect = monitor(input, audit);
  let turn = 0, stage: Stage, elapsedMs = 0, jevMs = 0;
  const terra = createValidationTransport({ proxy: remote.proxy, expectedModel: remote.model,
    ...budget.terra, record: row => {
      if (row.event === 'settle') elapsedMs = row.elapsedMs!;
      log('usage', { turn, ...row, stage });
    } });
  const jev = meterJev(remote.proxy, budget.jev);
  const complete: Complete = async (requestedStage, messages, timeoutMs) => {
    stage = requestedStage;
    const meta = { turn, stage, seq: terra.calls + 1 };
    log('requests', { ...meta, messages });
    const phase = stage === 'recovery' ? 'generation' : stage;
    const response = await terra.complete({ messages }, { ...v41CallOptions(phase, timeoutMs),
      stage: phase === 'generation' ? undefined : phase });
    log('responses', { ...meta, ...response });
    if (terra.stopped && terra.stopped !== 'budget') stop(terra.stopped);
    if (response.serviceTier.requested !== 'fast') stop('tier_mismatch');
    const { inputTokens, outputTokens } = response.usage;
    if (inputTokens == null || outputTokens == null) stop('unknown_usage');
    return { text: response.text, inputTokens, outputTokens, elapsedMs };
  };
  const pairs = pairedReplay(input, (stage, messages, t, prior) => {
    turn = t;
    inspect(stage, messages, t, prior);
  }, remote.model, complete, (t, messages, check) => selectWithJev(jev.metered, pin.jevModelId, messages, {
    lines, check, write(row) {
      jev.settle(row, recorded => log('jev-selection', { turn: t, ...recorded }));
      jevMs = row.elapsedMs;
    },
  }));
  const rows: Parameters<typeof flags>[0] = [];
  let corrections = 0, unusable = 0;
  const status = () => ({ turn, done: rows.length, terra: { calls: terra.calls, ...terra.usage, corrections },
    jev: { ...jev.usage, unusable } });
  try {
    for await (const row of pairs) {
      if (!row.comparison) stop('missing_pair');
      corrections += row.comparison.terra.corrections;
      if (row.comparison.jev.unusable) unusable++;
      // Per-condition RPC totals include the shared A/B and the selected D once, never recovery.
      const sum = (...stages: Stage[]) => row.calls.reduce((ms, c) => ms + (stages.includes(c.stage) ? c.elapsedMs : 0), 0);
      const common = sum('recognition', 'evaluation');
      const totals = (side: 'terra' | 'jev', selectionMs: number) => row.comparison![side].conditions.map(c =>
        ({ strategy: c.strategy, elapsedMs: common + selectionMs + row.calls[c.generationCall - 1].elapsedMs }));
      log('results', { ...row, timings: { terra: totals('terra', sum('selection')), jev: totals('jev', jevMs) } });
      jevMs = 0;
      rows.push(row);
      progress(status());
    }
    // Classify historical actions only after the last prediction.
    for (const row of flags(rows, audit)) log('flags', row);
    return status();
  } catch (error) {
    progress(status());
    throw error;
  }
}

async function main(args: string[]) {
  const [mode, directory, treeFlag, tree, recordFlag, name, agreedFlag, source] = args;
  if (args.length !== 8 || mode !== '--execute-live' || !/^replay-\d{8}-\d{6}$/u.test(directory) ||
      treeFlag !== '--tree' || !/^[0-9a-f]{40}$/u.test(tree) || recordFlag !== '--record' || agreedFlag !== '--agreed')
    stop('explicit_mode');
  if (execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() !== tree ||
      execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) stop('tree');
  if (realpathSync(privateRoot) !== privateRoot) stop('private_directory');
  const lines = readAgreed(source);
  const record = readRecord(name);
  // The second history ends with an unanswered human event.
  const length = record.input.events.length;
  const replies = length === 89 ? 44 : length === 116 ? 57 : stop('record_length');
  const root = join(privateRoot, directory);
  mkdirSync(root, { mode: 0o700 });
  for (const file of files) writeFileSync(join(root, file + '.jsonl'), '', { flag: 'wx', mode: 0o600 });
  const log: Log = (file, row) =>
    appendFileSync(join(root, file + '.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600, flush: true });
  const remote = await openRemoteValidationProxy(root);
  try {
    const summary = await runRecord(record, lines, { model: remote.model, proxy: remote.proxy as ValidationProxy & JevProxy },
      limits[replies], log, status => console.log(JSON.stringify(status)));
    if (summary.done !== replies) stop('incomplete');
    console.log(JSON.stringify({ code: 'complete', ...summary }));
  } finally { await remote.dispose(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof ValidationTransportError ? error.code : 'record_replay_failed');
    process.exitCode = 1;
  });
}
