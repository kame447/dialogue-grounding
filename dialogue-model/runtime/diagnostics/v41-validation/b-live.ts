// Limited real-API check of v41 B alone. A, C and D are never called: A's recognitions are fixed inputs (b-scenes.ts).
// From the repository root, on a clean reviewed tree:
// node dialogue-model/runtime/diagnostics/v41-validation/b-live.ts --plan
// node dialogue-model/runtime/diagnostics/v41-validation/b-live.ts --execute-live b-live-YYYYMMDD-HHMMSS --tree <tree>
// Limits (operator mail #31495): at most 24 calls including repairs, 400,000 input and 32,000 output tokens in total.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { visualStageRepair } from '../../jev-strategy-trial/turn.ts';
import type { PreparedVisualSelection, V42Evaluation, V42PriorRecognition, VisualDecisionRequest } from '../../jev-strategy-trial/visual-contract.ts';
import { V42_EVALUATION_INSTRUCTIONS } from '../../jev-strategy-trial/v42-instructions.ts';
import { createValidationTransport, openRemoteValidationProxy, ValidationTransportError } from '../v40-vision-validation/transport.ts';
import { bCases, bRequest, type BCase } from './b-scenes.ts';
import { v41CallOptions } from './pair.ts';

export type BLimits = Readonly<{ calls: number; input: number; output: number; timeoutMs: number; outputReserve: number }>;
export const B_LIMITS: BLimits = Object.freeze({ calls: 24, input: 400_000, output: 32_000, timeoutMs: 120_000,
  /** The next call is sent only while this much output budget remains. A B reply was about 150 tokens on 2026-12-16. */
  outputReserve: 4096 });
export const bPrivateRoot = join(homedir(), 'Research/dialogue-grounding/private-runs/v41-20261217-b');
/** No verifiable unit price for the pinned Terra model is recorded in this repository. */
export const B_PRICE = 'unknown';
type Messages = VisualDecisionRequest['messages'];
type Log = (file: string, row: unknown) => void;
export type Send = (messages: Messages) => Promise<{ text: string; usage: { inputTokens: number | null; outputTokens: number | null } }>;
function stop(code: string): never { throw new ValidationTransportError(code); }
/** Only B may be sent: B's fixed instruction first, text only. Any other stage (A, C, D) is refused before dispatch. */
export function isBRequest(messages: Messages): boolean {
  return messages[0]?.role === 'system' && messages[0].content === V42_EVALUATION_INSTRUCTIONS &&
    messages.every(m => typeof m.content === 'string');
}

/** Rows under a top-level key, from any of the lossless split forms. */
export function materialRows<T>(messages: Messages, key: string): T[] {
  const rows: T[] = [];
  for (const { content } of messages) {
    if (typeof content !== 'string' || !content.startsWith('{')) continue;
    const part = JSON.parse(content);
    if (Array.isArray(part[key])) return part[key];
    if (part.path?.length === 0 && Array.isArray(part.entries?.[key])) return part.entries[key];
    if (part.path?.length === 1 && part.path[0] === key) rows.push(...part.material ?? []);
  }
  return rows;
}

/** Everything is checked before the first call: the stage, the transport, the mechanical cases and the oracle. */
export function prepareBCases(cases: readonly BCase[] = bCases()) {
  return cases.map(c => {
    const built = bRequest(c);
    const { request } = built;
    if (request.stage !== 'evaluation' || !isBRequest(request.messages)) stop('stage_refused');
    if (request.inputFailure) stop('input_' + request.inputFailure.reason);
    const rows = materialRows<V42PriorRecognition>(request.messages, 'priorRecognitions');
    if (rows.length !== 1 || rows[0].basis !== c.expected.basis ||
        JSON.stringify(rows[0].allowed.transition) !== JSON.stringify(c.expected.allowedTransition)) stop('case_mismatch:' + c.id);
    const wire = JSON.stringify(request.messages);
    if (wire.includes(c.id) || /"(?:expected|basisExpected|allowedTransition|caseId|repeats|judge|accept|reject)"\s*:/u.test(wire)) stop('oracle');
    return { c, ...built, id: rows[0].id, chars: wire.length, bytes: Buffer.byteLength(wire), publicTurnsChars: c.publicTurns.reduce((n, t) => n + t.text.length, 0) };
  });
}

type Verdict = 'accept' | 'reject' | 'other' | null;
function verdict(value: string | undefined, judge: { accept: readonly string[]; reject: readonly string[] } | undefined): Verdict {
  if (value === undefined || !judge) return null;
  return judge.accept.includes(value) ? 'accept' : judge.reject.includes(value) ? 'reject' : 'other';
}

export async function runBCases(prepared: ReturnType<typeof prepareBCases>, send: Send, log: Log,
  budget: { calls: () => number; output: () => number }, limits: BLimits = B_LIMITS) {
  const summary = { calls: 0, contract: 0, transitionMatch: 0, progressMatch: 0, progressChecked: 0, failed: 0,
    rejected: { transition: 0, progress: 0 }, other: { transition: 0, progress: 0 } };
  const repeats = Math.max(...prepared.map(p => p.c.repeats));
  for (let repeat = 1; repeat <= repeats; repeat++) for (const p of prepared) {
    if (repeat > p.c.repeats) continue;
    const attempts: unknown[] = [];
    let sent: VisualDecisionRequest = p.request, decoded: PreparedVisualSelection | null = null, error: string | null = null, cause: unknown = null;
    for (let attempt = 0; attempt < 2 && !decoded; attempt++) {
      // Stop rather than send a call that might not fit the remaining budget.
      if (budget.calls() >= limits.calls) stop('call_budget');
      if (limits.output - budget.output() < limits.outputReserve) stop('output_budget_next');
      if (!isBRequest(sent.messages)) stop('stage_refused');
      const started = Date.now();
      const reply = await send(sent.messages);
      summary.calls++;
      try { decoded = p.decode(reply.text) as PreparedVisualSelection; error = null; }
      catch (thrown) { cause = thrown; error = thrown instanceof Error ? thrown.message : 'invalid'; }
      attempts.push({ attempt: attempt + 1, elapsedMs: Date.now() - started, usage: reply.usage, raw: reply.text, error,
        ...(attempt && { repairMessage: sent.messages.at(-1) }) });
      if (!decoded && !attempt) sent = visualStageRepair(p.request, cause);
    }
    const rows = decoded?.decision.trace.evaluation?.evaluations ?? [];
    const row = rows.find(r => r.id === p.id) as V42Evaluation | undefined;
    const { judge } = p.c.expected;
    const transitionVerdict = verdict(row?.transition, judge?.transition), progressVerdict = verdict(row?.progress, judge?.progress);
    const transitionMatch = row ? judge ? transitionVerdict === 'accept' : row.transition === p.c.expected.transition : null;
    const progressMatch = row && (judge || p.c.expected.progress)
      ? judge ? progressVerdict === 'accept' : p.c.expected.progress!.includes(row.progress) : null;
    summary.contract += row ? 1 : 0;
    summary.failed += row ? 0 : 1;
    summary.transitionMatch += transitionMatch ? 1 : 0;
    if (progressMatch !== null) { summary.progressChecked++; summary.progressMatch += progressMatch ? 1 : 0; }
    for (const [key, v] of [['transition', transitionVerdict], ['progress', progressVerdict]] as const) {
      if (v === 'reject') summary.rejected[key]++;
      if (v === 'other') summary.other[key]++;
    }
    log('results.jsonl', { case: p.c.id, repeat, attempts, final: row ?? null, expected: p.c.expected, transitionMatch, progressMatch,
      ...(judge && { verdict: { transition: transitionVerdict, progress: progressVerdict } }) });
  }
  return summary;
}

/** One live run into a new private directory: the clean tree, the model pin, the budget ledger and the B-only gate. */
export async function executeBLive(options: { prepared: ReturnType<typeof prepareBCases>; limits: BLimits; privateRoot: string;
  directory: string; tree: string; price: string; plan?: object }) {
  const { prepared, limits, privateRoot, directory, tree, price } = options;
  if (execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() !== tree ||
      execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) stop('tree');
  if (prepared.reduce((n, p) => n + p.c.repeats, 0) > limits.calls) stop('plan_budget');
  mkdirSync(privateRoot, { recursive: true, mode: 0o700 });
  if (realpathSync(privateRoot) !== privateRoot) stop('private_directory');
  const root = join(privateRoot, directory);
  mkdirSync(root, { mode: 0o700 });
  for (const file of ['usage.jsonl', 'requests.jsonl', 'responses.jsonl', 'results.jsonl', 'summary.json'])
    writeFileSync(join(root, file), '', { flag: 'wx', mode: 0o600 });
  const log: Log = (file, row) => appendFileSync(join(root, file), JSON.stringify(row) + '\n', { mode: 0o600, flush: true });
  log('requests.jsonl', { plan: prepared.map(p => ({ case: p.c.id, repeats: p.c.repeats, chars: p.chars, expected: p.c.expected })),
    limits, price, tree, ...(options.plan && { frozenPlan: options.plan }) });
  const remote = await openRemoteValidationProxy(root);
  let ledger: ReturnType<typeof createValidationTransport> | undefined;
  let seq = 0;
  const started = Date.now();
  const write = (status: string, extra: object = {}) => writeFileSync(join(root, 'summary.json'),
    JSON.stringify({ status, tree, model: remote.model, price, limits, elapsedMs: Date.now() - started,
      calls: ledger?.calls ?? 0, usage: ledger?.usage ?? null, ...extra }, null, 2) + '\n', { mode: 0o600 });
  try {
    if (remote.model !== 'gpt-6.1-terra') stop('model');
    ledger = createValidationTransport({ proxy: remote.proxy, expectedModel: remote.model, maxCalls: limits.calls,
      tokenLimits: { input: limits.input, output: limits.output }, record: row => log('usage.jsonl', row) });
    const api = ledger;
    const send: Send = async messages => {
      const meta = { seq: ++seq };
      log('requests.jsonl', { ...meta, messages });
      const reply = await api.complete({ messages }, { ...v41CallOptions('evaluation', limits.timeoutMs), stage: 'evaluation' as const });
      log('responses.jsonl', { ...meta, ...reply });
      if (reply.serviceTier.requested !== 'fast') stop('tier_mismatch');
      return reply;
    };
    const summary = await runBCases(prepared, send, log, { calls: () => api.calls, output: () => api.usage.outputTokens }, limits);
    write('complete', { summary });
    console.log(JSON.stringify({ status: 'complete', summary, calls: api.calls, usage: api.usage }));
  } catch (error) {
    const code = error instanceof ValidationTransportError ? error.code : 'runtime_or_binding';
    write('stopped', { code });
    console.log(JSON.stringify({ status: 'stopped', code, calls: ledger?.calls ?? 0, usage: ledger?.usage ?? null }));
    process.exitCode = 1;
  } finally { await remote.dispose(); }
}

async function main(args: string[]) {
  if (args.length === 1 && args[0] === '--plan') {
    const prepared = prepareBCases();
    console.log(JSON.stringify({ cases: prepared.length, initialCalls: prepared.reduce((n, p) => n + p.c.repeats, 0),
      limits: B_LIMITS, cases_: prepared.map(p => [p.c.id, p.chars, p.bytes, p.publicTurnsChars]) }));
    return;
  }
  const [mode, directory, flag, tree] = args;
  if (args.length !== 4 || mode !== '--execute-live' || !/^b-live-\d{8}-\d{6}$/u.test(directory) ||
      flag !== '--tree' || !/^[0-9a-f]{40}$/u.test(tree)) stop('explicit_mode');
  await executeBLive({ prepared: prepareBCases(), limits: B_LIMITS, privateRoot: bPrivateRoot, directory, tree, price: B_PRICE });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof ValidationTransportError ? error.code : 'runtime_or_binding');
    process.exitCode = 1;
  });
}
