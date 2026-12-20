// Use separate, new private directories for preflight and the paid run. From the repository root:
// node dialogue-model/runtime/diagnostics/v40-vision-validation/preflight.ts --check --out <private preflight directory>
// node dialogue-model/runtime/diagnostics/v41-validation/run-live.ts --execute-live live-YYYYMMDD-HHMMSS --tree <reviewed Git tree>
// D14 only: append --replay-a to reuse D13 recognition and call only B/C/D, without self-evaluation.
// D15 only: append --replay-ab to also reuse D14 evaluation and call only C/D.
// Jev comparison: append --jev-scenes <agreed-file> (D16) or --jev-repeat <agreed-file> (new P3).
// The 2026-12-16 stdin run used tree 2de5f88208fdf48263ce28b320a90f10f9254f6c (2e230270).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runV41Pair, v41CallOptions, type Dispatch } from './pair.ts';
import { evaluationRun, loadReplay, sourceRun } from './replay-a.ts';
import { runJevScenes } from './jev-scenes.ts';
import { privateSamples, probes } from './scenes.ts';
import { privateRoot } from './capture.ts';
import type { Capture } from './audit.ts';
import { createValidationTransport, openRemoteValidationProxy, ValidationTransportError } from '../v40-vision-validation/transport.ts';

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const weight = 'この回答だけ、選択肢ごとの自己評価を追加してください。指定の JSON の各 handling 要素に weights: {"repair_now":整数,"hold":整数,"carry":整数,"practical":整数,"in_progress":整数}、movement に weights: {"stay":整数,"advance":整数,"revisit":整数} を追加してください。それぞれの weights はその選択肢が適切だと考える程度を 0〜100 の整数で表し、各組の合計を100としてください。handling が空でも movement の重みは記録してください。その他の欄は指定どおりに出力してください。';
const limits = { main: [400, 2_200_000, 120_000], self: [90, 550_000, 30_000] } as const;
type Cohort = keyof typeof limits;
type Ledger = ReturnType<typeof createValidationTransport>;
type Stage = Capture['stage'];
function stop(code: string): never { throw new ValidationTransportError(code); }

async function main(args: string[]) {
  const [mode, directory, flag, tree] = args;
  const jev = args.length === 6 && (args[4] === '--jev-scenes' || args[4] === '--jev-repeat') ? args[4] : null;
  const reuseB = args.length === 5 && args[4] === '--replay-ab';
  const reuseA = reuseB || (args.length === 5 && args[4] === '--replay-a');
  if ((!reuseA && !jev && args.length !== 4) || mode !== '--execute-live' || !/^live-\d{8}-\d{6}$/u.test(directory) ||
      flag !== '--tree' || !/^[0-9a-f]{40}$/u.test(tree)) stop('explicit_mode');
  const cases = probes(privateSamples(), 'v41');
  if (cases.length !== 24 || execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() !== tree ||
      execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) stop('tree');
  if (realpathSync(privateRoot) !== privateRoot) stop('private_directory');
  const replay = reuseA ? loadReplay(privateRoot, 'recognition') : undefined;
  const evaluation = reuseB ? loadReplay(privateRoot, 'evaluation') : undefined;
  const root = join(privateRoot, directory);
  mkdirSync(root, { mode: 0o700 });
  for (const file of ['usage.jsonl', 'requests.jsonl', 'responses.jsonl', 'results.jsonl', 'review.jsonl'])
    writeFileSync(join(root, file), '', { flag: 'wx', mode: 0o600 });
  const log = (file: string, row: unknown) =>
    appendFileSync(join(root, file), JSON.stringify(row) + '\n', { mode: 0o600, flush: true });
  if (jev) return runJevScenes(jev, root, args[5], log);
  const state = { done: 0, id: null, repeat: null, stage: null, cohort: null };
  const ledgers = {} as Record<Cohort, Ledger>;
  const status = (code: string) => console.log(JSON.stringify({ ...state, code,
    usage: Object.fromEntries(Object.entries(ledgers).map(([k, v]) => [k, { calls: v.calls, ...v.usage, stop: v.stopped }])) }));
  const remote = await openRemoteValidationProxy(root);
  try {
    if (remote.model !== 'gpt-6.1-terra') stop('model');
    for (const cohort of ['main', 'self'] as const) {
      if (replay && cohort === 'self') continue;
      const [maxCalls, input, output] = evaluation ? [250, 1_200_000, 60_000] :
        replay ? [300, 1_200_000, 80_000] : limits[cohort];
      ledgers[cohort] = createValidationTransport({ proxy: remote.proxy, expectedModel: remote.model,
        maxCalls, tokenLimits: { input, output }, record: row => log('usage.jsonl', { ...state, ...row }) });
    }
    status('ready');
    for (const { scene } of cases) for (let repeat = 1; repeat <= 3; repeat++) {
      const trial = state.done + 1;
      Object.assign(state, { id: scene.id, repeat, stage: 'recognition', cohort: replay ? 'replay' : 'main' });
      let selection: { messages: Capture['messages']; timeoutMs: number } | undefined;
      let generation = 0;
      async function invoke(cohort: Cohort, stage: Stage, messages: Capture['messages'], timeoutMs: number) {
        const api = ledgers[cohort];
        Object.assign(state, { cohort, stage });
        const meta = { trial, id: scene.id, repeat, stage, cohort, seq: api.calls + 1,
          condition: stage === 'generation' ? ++generation : null };
        log('requests.jsonl', { ...meta, messages });
        // The transport uses phase as the ledger stage for generation.
        const response = await api.complete({ messages }, { ...v41CallOptions(stage, timeoutMs),
          stage: stage === 'generation' ? undefined : stage });
        log('responses.jsonl', { ...meta, ...response });
        if (api.stopped) stop(api.stopped);
        if (response.serviceTier.requested !== 'fast') stop('tier_mismatch');
        return response.text;
      }
      const dispatch: Dispatch = (stage, messages, timeoutMs) => {
        if (!replay && stage === 'selection') selection = { messages, timeoutMs };
        return invoke('main', stage, messages, timeoutMs);
      };
      const key = { trial, id: scene.id, repeat };
      const afterA = evaluation ? evaluation(key, dispatch) : dispatch;
      const result = await runV41Pair(scene, remote.model, replay ? replay(key, afterA) : dispatch);
      if (generation !== 2 || result.conditions.length !== 2 ||
          sha(result.conditions[0].decisionRequests) !== sha(result.conditions[1].decisionRequests)) stop('replay_mismatch');
      log('results.jsonl', { ...key, ...(replay && { recognitionSource: sourceRun }),
        ...(evaluation && { evaluationSource: evaluationRun }), result });
      log('review.jsonl', { trial, id: scene.id, repeat,
        events: repeat === 1 ? scene.publicTurns.slice(-5).map(t => [t.speaker, t.text]) : undefined,
        d: result.conditions.map(c => c.public) });
      // Append one instruction to the last C request only after both publications are final.
      if (selection) {
        const extra = [...selection.messages, { role: 'system' as const, content: weight }];
        const wire = JSON.stringify(extra);
        if (wire.includes(scene.id) ||
            /bypass-enabled|repair-first|修復優先条件|やり過ごし許可条件|synthetic_mechanism|no_repeat_hold|gapRequired|optionalName|noNewGap|manualReview|mockAction|"(?:condition|strategy|expected|naturalness|caseId)"\s*:/u.test(wire)) stop('oracle');
        await invoke('self', 'selection', extra, selection.timeoutMs);
      }
      state.done = trial;
      status('trial');
    }
    status('complete');
  } catch (error) {
    status(error instanceof ValidationTransportError ? error.code : 'runtime_or_binding');
    process.exitCode = 1;
  } finally { await remote.dispose(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof ValidationTransportError ? error.code : 'runtime_or_binding');
    process.exitCode = 1;
  });
}
