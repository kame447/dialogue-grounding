// Real-API check of v41 C alone (researcher #31546 after audit #31626; rerun under #31666 after the independent audit).
// A, B and D are never called: A's recognitions and B's evaluations are fixed inputs (c-scenes.ts). Each accepted C
// answer is projected into both conditions locally; nothing is generated.
// From the repository root, on a clean reviewed tree:
// node dialogue-model/runtime/diagnostics/v41-validation/c-live.ts --plan [--cases <id,...>]
// node dialogue-model/runtime/diagnostics/v41-validation/c-live.ts --execute-live c-live-YYYYMMDD-HHMMSS --tree <tree> [--cases <id,...>]
// Limits: #31666 sets no budget cap; these guards only stop a runaway run (12 cases × 3, each with at most one repair).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectExecution } from '../../jev-strategy-trial/intervention.ts';
import { visualStageRepair } from '../../jev-strategy-trial/turn.ts';
import type { V42SelectionTrace, VisualDecision, VisualDecisionRequest } from '../../jev-strategy-trial/visual-contract.ts';
import { V42_SELECTION_INSTRUCTIONS } from '../../jev-strategy-trial/v42-instructions.ts';
import { createValidationTransport, openRemoteValidationProxy, ValidationTransportError } from '../v40-vision-validation/transport.ts';
import type { BLimits, Send } from './b-live.ts';
import { cCases, cSelection, offeredOf, type CCase } from './c-scenes.ts';
import { v41CallOptions } from './pair.ts';

export const C_LIMITS: BLimits = Object.freeze({ calls: 72, input: 1_200_000, output: 96_000, timeoutMs: 120_000, outputReserve: 4096 });
export const cPrivateRoot = join(homedir(), 'Research/dialogue-grounding/private-runs/v41-c-initiative-20261219');
/** No verifiable unit price for the pinned Terra model is recorded in this repository. */
export const C_PRICE = 'unknown';
type Messages = VisualDecisionRequest['messages'];
type Log = (file: string, row: unknown) => void;
function stop(code: string): never { throw new ValidationTransportError(code); }
/** Only C may be sent: C's fixed instruction first, text only. Any other stage (A, B, D) is refused before dispatch. */
export function isCRequest(messages: Messages): boolean {
  return messages[0]?.role === 'system' && messages[0].content === V42_SELECTION_INSTRUCTIONS &&
    messages.every(m => typeof m.content === 'string');
}

/** Everything is checked before the first call: the stage, the candidates each case is meant to offer, and the oracle. */
export function prepareCCases(cases: readonly CCase[] = cCases()) {
  return cases.map(c => {
    const selection = cSelection(c);
    const { request } = selection;
    if (!request || request.stage !== 'selection' || !isCRequest(request.messages)) stop('stage_refused');
    if (request.inputFailure) stop('input_' + request.inputFailure.reason);
    if (JSON.stringify(offeredOf(selection)) !== JSON.stringify(c.offered)) stop('case_mismatch:' + c.id);
    const wire = JSON.stringify(request.messages);
    if (wire.includes(c.id) || wire.includes(c.note) || /"(?:offered|note|caseId|repeats)"\s*:/u.test(wire)) stop('oracle');
    const messagesSha256 = createHash('sha256').update(wire).digest('hex');
    // Match the initial RPC in transport.ts. The ledger records the actual digest for repairs or a bounded output.
    const requestSha256 = createHash('sha256').update(JSON.stringify({ purpose: 'dialogue_turn', messages: request.messages })).digest('hex');
    return { c, selection, request, chars: wire.length, bytes: Buffer.byteLength(wire), messagesSha256, requestSha256 };
  });
}

/** Freeze the exact initial messages in run order, including case IDs and repeat counts. Repairs depend on the answer. */
export function cPlanSha256(prepared: ReturnType<typeof prepareCCases>) {
  const plan = prepared.map(({ c, request }) => ({ id: c.id, repeats: c.repeats, messages: request.messages }));
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}

/** Both modes use the same subset in fixture order. The four extra P3 contrasts are never sent by default. */
export function selectedCCases(list?: string): CCase[] {
  if (list === undefined) return cCases();
  const ids = list.split(',');
  const selected = cCases({ includeP3Contrasts: true }).filter(c => ids.includes(c.id));
  if (selected.length !== ids.length) stop('unknown_or_duplicate_case');
  return selected;
}

/** C's choice and its projection into both conditions (the program's step after C; D is not called). */
export function outcome(decision: VisualDecision) {
  const selection = decision.trace.selection as V42SelectionTrace;
  const { plan } = decision.selected;
  const next = plan.root.kind === 'stay' ? null : plan.root.destination;
  const to = !next ? null : next.kind === 'issue' ? next.issueId : next.kind === 'aspect' ? `aspect:${next.figureId}:${next.aspect}`
    : next.kind === 'ai_choice' ? `ai_choice:${next.figures.join(',')}` : next.kind;
  const choice = { handling: selection.handling.map(h => [h.id, h.action]), movement: selection.movement ?? null, to };
  const projection = Object.fromEntries((['bypass-enabled', 'repair-first'] as const).map(strategy => {
    const { execution, changes } = projectExecution(plan, strategy, { manipulation: 'p3_p4' });
    return [strategy, { root: execution.root.kind, issues: execution.issues.map(i => [i.subject.id, i.action.kind]), changes: changes.length }];
  }));
  return { choice, projection };
}

export async function runCCases(prepared: ReturnType<typeof prepareCCases>, send: Send, log: Log,
  budget: { calls: () => number; output: () => number }, limits: BLimits = C_LIMITS) {
  const summary = { calls: 0, accepted: 0, repaired: 0, failed: 0, choices: {} as Record<string, Record<string, number>> };
  const repeats = Math.max(...prepared.map(p => p.c.repeats));
  for (let repeat = 1; repeat <= repeats; repeat++) for (const p of prepared) {
    if (repeat > p.c.repeats) continue;
    const attempts: unknown[] = [];
    let sent: VisualDecisionRequest = p.request, decision: VisualDecision | null = null, error: string | null = null, cause: unknown = null;
    for (let attempt = 0; attempt < 2 && !decision; attempt++) {
      // Stop rather than send a call that might not fit the remaining budget.
      if (budget.calls() >= limits.calls) stop('call_budget');
      if (limits.output - budget.output() < limits.outputReserve) stop('output_budget_next');
      if (!isCRequest(sent.messages)) stop('stage_refused');
      const started = Date.now();
      const reply = await send(sent.messages);
      summary.calls++;
      try { decision = p.selection.decode(reply.text); error = null; }
      catch (thrown) { cause = thrown; error = thrown instanceof Error ? thrown.message : 'invalid'; }
      attempts.push({ attempt: attempt + 1, elapsedMs: Date.now() - started, usage: reply.usage, raw: reply.text, error,
        ...(attempt && { repairMessage: sent.messages.at(-1) }) });
      if (!decision && !attempt) sent = visualStageRepair(p.request, cause);
    }
    const result = decision ? outcome(decision) : null;
    if (result) { summary.accepted++; if (attempts.length > 1) summary.repaired++; } else summary.failed++;
    const key = result ? JSON.stringify(result.choice) : 'failed';
    const tally = summary.choices[p.c.id] ??= {};
    tally[key] = (tally[key] ?? 0) + 1;
    log('results.jsonl', { case: p.c.id, repeat, attempts, ...result, offered: p.c.offered, note: p.c.note });
  }
  return summary;
}

/** One live run into a new private directory: the clean tree, the model pin, the budget ledger and the C-only gate. */
export async function executeCLive(options: { prepared: ReturnType<typeof prepareCCases>; limits: BLimits; privateRoot: string;
  directory: string; tree: string; price: string }) {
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
  log('requests.jsonl', { plan: prepared.map(p => ({ case: p.c.id, repeats: p.c.repeats, chars: p.chars,
    messagesSha256: p.messagesSha256, requestSha256: p.requestSha256, offered: p.c.offered, note: p.c.note })),
    planSha256: cPlanSha256(prepared), limits, price, tree });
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
      const reply = await api.complete({ messages }, { ...v41CallOptions('selection', limits.timeoutMs), stage: 'selection' as const });
      log('responses.jsonl', { ...meta, ...reply });
      if (reply.serviceTier.requested !== 'fast') stop('tier_mismatch');
      return reply;
    };
    const summary = await runCCases(prepared, send, log, { calls: () => api.calls, output: () => api.usage.outputTokens }, limits);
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
  const subset = args.at(-2) === '--cases';
  const command = subset ? args.slice(0, -2) : args;
  const list = subset ? args.at(-1) : undefined;
  if (command.length === 1 && command[0] === '--plan') {
    const prepared = prepareCCases(selectedCCases(list));
    console.log(JSON.stringify({ cases: prepared.length, initialCalls: prepared.reduce((n, p) => n + p.c.repeats, 0),
      limits: C_LIMITS, cases_: prepared.map(p => [p.c.id, p.chars, p.bytes]), planSha256: cPlanSha256(prepared),
      messagesSha256: Object.fromEntries(prepared.map(p => [p.c.id, p.messagesSha256])),
      requestSha256: Object.fromEntries(prepared.map(p => [p.c.id, p.requestSha256])) }));
    return;
  }
  const [mode, directory, flag, tree] = command;
  if (command.length !== 4 || mode !== '--execute-live' || !/^c-live-\d{8}-\d{6}$/u.test(directory) ||
      flag !== '--tree' || !/^[0-9a-f]{40}$/u.test(tree)) stop('explicit_mode');
  await executeCLive({ prepared: prepareCCases(selectedCCases(list)), limits: C_LIMITS, privateRoot: cPrivateRoot, directory, tree, price: C_PRICE });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof ValidationTransportError ? error.code : 'runtime_or_binding');
    process.exitCode = 1;
  });
}
