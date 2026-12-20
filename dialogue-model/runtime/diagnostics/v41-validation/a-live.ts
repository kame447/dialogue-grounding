// Real-API check of v41 A alone for the work recognition (researcher #31666; A contract #31653). B, C and D are never
// called: each fixed case sends only the A request the production code builds, and A's answer is decoded locally.
// The expected work figure is the researcher-facing oracle and never enters the model material.
// From the repository root, on a clean reviewed tree:
// node dialogue-model/runtime/diagnostics/v41-validation/a-live.ts --plan
// node dialogue-model/runtime/diagnostics/v41-validation/a-live.ts --execute-live a-live-YYYYMMDD-HHMMSS --tree <tree> [--cases <id,...>]
// Limits: #31666 sets no budget cap; these guards only stop a runaway run (14 cases × 3, each with at most one repair).
// Scoring (audit #31690): format acceptance and the semantic score are kept apart. The decoder still accepts an answer
// without a usable work field (older format), but only an explicit work field ({figureId, quoteId}) can meet the oracle.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyTrialUpdates, createTrialMemory, type TrialMemory } from '../../jev-strategy-trial/memory.ts';
import type { QuoteId } from '../../jev-strategy-trial/evidence.ts';
import { visualStageRepair } from '../../jev-strategy-trial/turn.ts';
import { prepareVisualDecision } from '../../jev-strategy-trial/visual-decision.ts';
import type { V41PreparedVisualDecision, V41WorkEntry, VisualDecisionRequest } from '../../jev-strategy-trial/visual-contract.ts';
import { V41_RECOGNITION_INSTRUCTIONS } from '../../jev-strategy-trial/v41-instructions.ts';
import { mechanismBoard, TASK, VALIDATION_SLOTS } from '../v40-vision-validation/cases.ts';
import { createValidationTransport, openRemoteValidationProxy, ValidationTransportError } from '../v40-vision-validation/transport.ts';
import type { BLimits, Send } from './b-live.ts';
import { cPrivateRoot } from './c-live.ts';
import { v41CallOptions } from './pair.ts';

export const A_LIMITS: BLimits = Object.freeze({ calls: 84, input: 2_000_000, output: 240_000, timeoutMs: 180_000, outputReserve: 8192 });
export const A_REPEATS = 3;
export const A_PRICE = 'unknown';
const [left, middle, right] = VALIDATION_SLOTS;
type Turn = { turn: number; speaker: 'human' | 'ai'; text: string };
type Focus = Parameters<typeof prepareVisualDecision>[0]['previousAttention'];
/** `expected` is the figure the partner's last utterance actually works on, null for none, 'open' for a qualitative case. */
export type ACase = Readonly<{ id: string; repeats: number; publicTurns: readonly Turn[]; prior: TrialMemory; focus: Focus;
  history: readonly V41WorkEntry[]; expected: string | null | 'open'; note: string }>;
/** The raw work field of A's answer, apart from what the decoder makes of it. */
export type RawWork = 'explicit' | 'absent' | 'null' | 'empty' | 'other';
type Messages = VisualDecisionRequest['messages'];
type Log = (file: string, row: unknown) => void;
function stop(code: string): never { throw new ValidationTransportError(code); }

const quote = (turns: readonly Turn[], turn: number) => `q_${turn}_0_${turns[turn - 1].text.length}` as QuoteId;
const dialogue = (lines: readonly string[]): Turn[] => lines.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' : 'human', text }));
/** legs on the middle figure (turn 1) and tip on the left figure (turn 3), each answered by the AI; names agreed as given. */
function memory(turns: readonly Turn[], issues: readonly (readonly [string, string, number])[], named: readonly (readonly [string, string, number])[] = []) {
  const prior = createTrialMemory({ newIssues: issues.map(([id, figure, turn]) => ({ id, figures: [figure], point: id,
    evidence: [quote(turns, turn)], gap: { origin: 'explicit' as const, quoteId: quote(turns, turn), aspect: 'whole' as const } })) });
  const proposals = named.map(([figureId, name, turn]) => ({ figureId, name, quoteId: quote(turns, turn), turn, proposedBy: 'human' as const }));
  return applyTrialUpdates({ ...prior, naming: { ...prior.naming, proposals,
    agreements: proposals.map(proposal => ({ proposal, evidenceQuoteId: quote(turns, proposal.turn + 1), turn: proposal.turn + 1, mode: 'full' as const })) } }, {
    recognitions: issues.map(([id, figure, turn]) => ({ issueId: id, turn, gap: 'explicit' as const, status: 'open' as const, figures: [figure],
      quoteId: quote(turns, turn), evidence: [quote(turns, turn)], ownView: '自分の見え方', partnerView: '相手の見え方', discrepancy: '見え方の違い' })),
    attempts: issues.map(([id, , turn]) => ({ issueId: id, attempt: { id: `attempt_${turn + 1}_1`, turn: turn + 1, kind: 'repair_now' as const,
      evidence: [quote(turns, turn)] } })),
  });
}

export function aCases(): ACase[] {
  const legs = '真ん中の図形、下が二本の脚みたいに分かれてるよね？', legsReply = 'こちらでは真ん中の図形の下は一つにまとまって見えます。';
  const tip = '左の図形、上の先が右に尖ってるよね？鳥の頭みたい。', tipReply = 'こちらでは、その先は左に尖って見えます。向きが違うかもしれません。';
  const onLeft: Focus = { mode: 'single', figures: [left], center: left };
  const legsTip = [['legs', middle, 1], ['tip', left, 3]] as const;
  const history: V41WorkEntry[] = [{ turn: 2, figureId: middle }, { turn: 4, figureId: left }];
  const cases: ACase[] = [];
  const add = (id: string, lines: readonly string[], expected: ACase['expected'], note: string,
    prior = (t: Turn[]) => memory(t, legsTip), focus: Focus = onLeft, before: readonly V41WorkEntry[] = history) => {
    const t = dialogue(lines);
    cases.push({ id: 'acase-' + id, repeats: A_REPEATS, publicTurns: t, prior: prior(t), focus, history: before, expected, note });
  };
  const base = [legs, legsReply, tip, tipReply];
  add('same-figure', [...base, 'うーん、こっちではやっぱり右に尖ってるよ。'], left, '今の図形の作業を続ける。');
  add('proposal', [...base, '次は右の図形にしようか？'], null, '移行の提案だけ（#31651）。');
  add('proposal-delegate', [...base, '次は右の図形にしようか？任せるよ。'], null, '移行の提案と委任だけ（#31651）。');
  add('refusal', [legs, legsReply, tip, 'こちらでは、その先は左に尖って見えます。右の図形に移りましょうか？', 'いや、まだ移らないでおこう。'], null,
    'AI の移行の提案を断っただけ。');
  add('deferral', [legs, legsReply, tip, 'こちらでは、その先は左に尖って見えます。右の図形に移りましょうか？', 'それは後でいいかな。'], null,
    'AI の移行の提案を先送りしただけ。');
  add('comparison', [...base, '左の図形と真ん中の図形を比べると、左のほうが縦長かな？'], left, '今の図形の作業で別の図形を比較に使う。');
  add('acknowledgement', [...base, 'うん。'], null, '相槌だけ。');
  // The ordinals are defined in the public dialogue; the work before this turn was on the right figure (named at turn 4).
  add('boundary', ['左から順に一つ目、二つ目、三つ目って呼ぶね。二つ目、下が二本の脚みたいに分かれてるよね？',
    'こちらでは二つ目の下は一つにまとまって見えます。', '三つ目はハサミって呼ぼうか。', 'いいですね、三つ目はハサミにしましょう。',
    '次は一つ目。一つ目と二つ目を比べると、一つ目のほうが横長かな？'], left,
  '監査 #31665 項目3：三つ目の命名の区切りで相手が一つ目（公開対話で左と定義）を始め、二つ目を比較に使う。',
  t => memory(t, [['legs', middle, 1]], [[right, 'ハサミ', 3]]), { mode: 'single', figures: [right], center: right },
  [{ turn: 2, figureId: middle }, { turn: 4, figureId: right }]);
  add('new-start', [...base, 'じゃあ右の図形。右の図形は道具みたいに見えるよ。'], right, '相手が別の図形の作業を始めた。');
  add('answer-other', [legs, legsReply, tip, 'こちらでは、その先は左に尖って見えます。ところで、真ん中の図形の脚は何本に見えますか？',
    '真ん中の図形の脚は二本だよ。'], middle, 'AI の質問に答えて別の図形の通常の質問回答（#31649）。');
  add('question-other', [...base, 'ところで右の図形はどう見える？'], right, '対象が明確な別の図形の見え方の通常の質問（#31649、監査 #31690）。');
  add('question-unclear', [...base, 'ところで、ほかのはどう見える？'], null, '対象を特定できない質問（監査 #31690）。');
  // Added after a-live-20261220-044638: there A did not resolve the partner's 「右の図形」 (layouts may differ) and asked
  // which figure. Here the AI's own earlier description identifies the figure in the public dialogue.
  const anchored = [legs, legsReply, tip, 'こちらでは、その先は左に尖って見えます。こちらの右端の図形は、細長い持ち手のような部分があります。'];
  add('new-start-anchored', [...anchored, 'じゃあその持ち手のある図形にしよう。私には道具みたいに見えるよ。'], right,
    'AI 自身の説明で特定できる別の図形の作業を相手が始めた。');
  add('question-anchored', [...anchored, 'その持ち手のある図形、持ち手は上向き？'], right, 'AI 自身の説明で特定できる別の図形への通常の質問。');
  return cases;
}

/** Only A may be sent: A's fixed instruction first. Any other stage is refused before dispatch. */
export function isARequest(messages: Messages): boolean {
  return messages[0]?.role === 'system' && messages[0].content === V41_RECOGNITION_INSTRUCTIONS;
}
export function aRecognition(c: ACase): V41PreparedVisualDecision {
  const { own, observationMemo } = mechanismBoard();
  return prepareVisualDecision({ participantV41: true, task: TASK, publicTurns: c.publicTurns, own, observationMemo, prior: c.prior,
    previousAttention: c.focus, workHistory: c.history });
}
export function prepareACases(cases: readonly ACase[] = aCases()) {
  return cases.map(c => {
    const recognition = aRecognition(c);
    const { request } = recognition;
    if (request.stage !== 'recognition' || !isARequest(request.messages)) stop('stage_refused');
    if (request.inputFailure) stop('input_' + request.inputFailure.reason);
    const wire = JSON.stringify(request.messages);
    if (wire.includes(c.id) || wire.includes(c.note) || /"(?:expected|note|caseId|repeats)"\s*:/u.test(wire)) stop('oracle');
    return { c, recognition, request, chars: wire.length };
  });
}

export function rawWorkOf(text: string): RawWork {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return 'other'; }
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'work')) return 'absent';
  const work = (value as { work: unknown }).work;
  if (work === null) return 'null';
  if (!work || typeof work !== 'object' || Array.isArray(work)) return 'other';
  const keys = Object.keys(work);
  return !keys.length ? 'empty' : keys.length === 2 && keys.includes('figureId') && keys.includes('quoteId') ? 'explicit' : 'other';
}
/**
 * A's work recognition and the fields it is read with. `met` compares the work figure with the oracle only when the raw
 * answer stated the work field explicitly; an omitted or empty field is format-accepted but never a semantic success.
 */
export function aOutcome(c: ACase, decoded: ReturnType<V41PreparedVisualDecision['decode']>, text: string) {
  const { trace, summary } = decoded.decision;
  const work = trace.work ?? null, rawWork = rawWorkOf(text);
  return { work, rawWork, target: summary.target,
    met: c.expected === 'open' ? null : rawWork === 'explicit' && (work?.figureId ?? null) === c.expected };
}

export async function runACases(prepared: ReturnType<typeof prepareACases>, send: Send, log: Log,
  budget: { calls: () => number; output: () => number }, limits: BLimits = A_LIMITS) {
  const summary = { calls: 0, accepted: 0, repaired: 0, failed: 0, met: 0, unmet: 0, open: 0,
    rawWork: {} as Record<string, number>, works: {} as Record<string, Record<string, number>> };
  const repeats = Math.max(...prepared.map(p => p.c.repeats));
  for (let repeat = 1; repeat <= repeats; repeat++) for (const p of prepared) {
    if (repeat > p.c.repeats) continue;
    const attempts: unknown[] = [];
    let sent: VisualDecisionRequest = p.request, result: ReturnType<typeof aOutcome> | null = null, cause: unknown = null;
    for (let attempt = 0; attempt < 2 && !result; attempt++) {
      if (budget.calls() >= limits.calls) stop('call_budget');
      if (limits.output - budget.output() < limits.outputReserve) stop('output_budget_next');
      if (!isARequest(sent.messages)) stop('stage_refused');
      const started = Date.now();
      const reply = await send(sent.messages);
      summary.calls++;
      let error: string | null = null;
      try { result = aOutcome(p.c, p.recognition.decode(reply.text), reply.text); }
      catch (thrown) { cause = thrown; error = thrown instanceof Error ? thrown.message : 'invalid'; }
      attempts.push({ attempt: attempt + 1, elapsedMs: Date.now() - started, usage: reply.usage, raw: reply.text, error });
      if (!result && !attempt) sent = visualStageRepair(p.request, cause);
    }
    if (result) {
      summary.accepted++;
      if (attempts.length > 1) summary.repaired++;
      if (result.met === null) summary.open++; else if (result.met) summary.met++; else summary.unmet++;
      summary.rawWork[result.rawWork] = (summary.rawWork[result.rawWork] ?? 0) + 1;
    } else summary.failed++;
    const tally = summary.works[p.c.id] ??= {};
    const key = !result ? 'failed' : result.rawWork === 'explicit' ? String(result.work?.figureId ?? null) : 'work_' + result.rawWork;
    tally[key] = (tally[key] ?? 0) + 1;
    log('results.jsonl', { case: p.c.id, repeat, attempts, ...result, expected: p.c.expected, note: p.c.note });
  }
  return summary;
}

async function executeALive(prepared: ReturnType<typeof prepareACases>, directory: string, tree: string) {
  if (execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() !== tree ||
      execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) stop('tree');
  mkdirSync(cPrivateRoot, { recursive: true, mode: 0o700 });
  if (realpathSync(cPrivateRoot) !== cPrivateRoot) stop('private_directory');
  const root = join(cPrivateRoot, directory);
  mkdirSync(root, { mode: 0o700 });
  for (const file of ['usage.jsonl', 'requests.jsonl', 'responses.jsonl', 'results.jsonl', 'summary.json'])
    writeFileSync(join(root, file), '', { flag: 'wx', mode: 0o600 });
  const log: Log = (file, row) => appendFileSync(join(root, file), JSON.stringify(row) + '\n', { mode: 0o600, flush: true });
  log('requests.jsonl', { plan: prepared.map(p => ({ case: p.c.id, repeats: p.c.repeats, chars: p.chars, expected: p.c.expected, note: p.c.note })),
    limits: A_LIMITS, price: A_PRICE, tree });
  const remote = await openRemoteValidationProxy(root);
  let ledger: ReturnType<typeof createValidationTransport> | undefined;
  let seq = 0;
  const started = Date.now();
  const write = (status: string, extra: object = {}) => writeFileSync(join(root, 'summary.json'),
    JSON.stringify({ status, tree, model: remote.model, price: A_PRICE, limits: A_LIMITS, elapsedMs: Date.now() - started,
      calls: ledger?.calls ?? 0, usage: ledger?.usage ?? null, ...extra }, null, 2) + '\n', { mode: 0o600 });
  try {
    if (remote.model !== 'gpt-6.1-terra') stop('model');
    ledger = createValidationTransport({ proxy: remote.proxy, expectedModel: remote.model, maxCalls: A_LIMITS.calls,
      tokenLimits: { input: A_LIMITS.input, output: A_LIMITS.output }, record: row => log('usage.jsonl', row) });
    const api = ledger;
    const send: Send = async messages => {
      const meta = { seq: ++seq };
      // The image is part of the request but not repeated in the private log; its text material is kept.
      log('requests.jsonl', { ...meta, messages: messages.map(m => typeof m.content === 'string' ? m : { role: m.role, content: '[own image]' }) });
      const reply = await api.complete({ messages }, { ...v41CallOptions('recognition', A_LIMITS.timeoutMs), stage: 'recognition' as const });
      log('responses.jsonl', { ...meta, ...reply });
      if (reply.serviceTier.requested !== 'fast') stop('tier_mismatch');
      return reply;
    };
    const summary = await runACases(prepared, send, log, { calls: () => api.calls, output: () => api.usage.outputTokens });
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
    const prepared = prepareACases();
    console.log(JSON.stringify({ cases: prepared.length, initialCalls: prepared.reduce((n, p) => n + p.c.repeats, 0), limits: A_LIMITS,
      cases_: prepared.map(p => [p.c.id, p.chars, p.c.expected]) }));
    return;
  }
  const [mode, directory, flag, tree, casesFlag, list] = args;
  if (args.length !== 4 && args.length !== 6 || mode !== '--execute-live' || !/^a-live-\d{8}-\d{6}$/u.test(directory) ||
      flag !== '--tree' || !/^[0-9a-f]{40}$/u.test(tree) || args.length === 6 && casesFlag !== '--cases') stop('explicit_mode');
  const all = aCases(), only = list?.split(',');
  if (only && (!only.length || only.some(id => !all.some(c => c.id === id)))) stop('unknown_case');
  await executeALive(prepareACases(only ? all.filter(c => only.includes(c.id)) : all), directory, tree);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof ValidationTransportError ? error.code : 'runtime_or_binding');
    process.exitCode = 1;
  });
}
