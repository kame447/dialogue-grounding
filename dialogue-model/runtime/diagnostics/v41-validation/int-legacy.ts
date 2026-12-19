// Offline, opt-in comparison. From a checkout containing ffed53b9:
// nice -n 10 node dialogue-model/runtime/diagnostics/v41-validation/int-legacy.ts [v40-selection-stage ...]
// Test processes use the SAME fixtures with the two distinct runtime trees. No worktree or shared Git metadata is written.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = resolve(import.meta.dirname, '../../../..');
const base = 'ffed53b96010ac4998ded962811a82835b13ae01';
const suites = [
  'v34-batch', 'v34-gap-flow', 'v34-options', 'v34-turn', 'v34-wire',
  'v36-input-modes', 'v36-integration', 'v36-production-integration', 'v36-real-runtime-modes', 'v36-semantic-units', 'v36-zero-stop-splitting',
  'v37-issue-observation', 'v37-naming',
  'v38-audit-fix-1-adoption', 'v38-combo-extraction', 'v38-combo-generation', 'v38-combo-next', 'v38-combo-recovery',
  'v38-combo-replay', 'v38-combo-wire', 'v38-extraction-paired', 'v38-extraction-prompt', 'v38-extraction-recovery',
  'v38-extraction-transport', 'v38-generation', 'v38-naming-progression', 'v38-naming', 'v38-records', 'v38-speaker-c3',
  'v38-upstream-issues', 'v38-upstream-plan', 'v38-upstream-progress',
  'v39-approval', 'v39-fairness', 'v39-generation', 'v39-records', 'v39-recovery', 'v39-transport',
  'v40-input-budget-traces', 'v40-input-continuity', 'v40-longrun', 'v40-naming', 'v40-research-record-golden',
  'v40-selection-stage', 'v40-validation-pipeline', 'v40-validation-runtime', 'v40-visual-regressions', 'v40-wiring',
];

const sha = (rows: unknown) => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
function run(root: string, selected: string[], captures: string) {
  mkdirSync(captures, { mode: 0o700 });
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=2', '--test-reporter=tap',
    '--import', './tests/support/v41-int/legacy-probe.ts', ...selected.map(suite => 'tests/' + suite + '.test.ts')], {
    cwd: repo, env: { PATH: process.env.PATH, V41_INT_SOURCE: root, V41_INT_CAPTURE: captures }, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  const counts = Object.fromEntries(Array.from(result.stdout.matchAll(/^# (tests|pass|fail|skipped|cancelled) (\d+)$/gmu),
    ([, key, n]) => [key, Number(n)]));
  const rows = new Map(selected.map(suite => {
    const path = join(captures, suite);
    const hashes = existsSync(path) ? readFileSync(path, 'utf8').trimEnd().split('\n') : [];
    if (hashes.some(row => !/^v\d+\|[\w-]+\|\d+\|[a-f0-9]{64}$/u.test(row))) throw Error('invalid_capture:' + suite);
    return [suite, hashes];
  }));
  const empty = selected.filter(s => !rows.get(s)!.length);
  const failed = result.stdout.split('\n').filter(line => line.startsWith('not ok '));
  const ok = result.status === 0 && counts.tests > 0 && counts.tests === counts.pass && !empty.length;
  return { rows, summary: { ok, counts, empty, failed, exit: result.status, signal: result.signal, error: result.error?.message } };
}

export function compareLegacy(selected = suites) {
  if (!selected.length || selected.some(s => !suites.includes(s)) || new Set(selected).size !== selected.length) throw Error('invalid_suites');
  const parent = join(repo, 'private/v41-int-baseline');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(parent, 'source-'));
  try {
    const archive = join(scratch, 'base.tar');
    execFileSync('git', ['archive', '--output=' + archive, base, 'dialogue-model', 'workers', 'package.json'], { cwd: repo });
    execFileSync('tar', ['-xf', archive, '-C', scratch]);
    const old = run(scratch, selected, join(scratch, 'before'));
    const candidate = run(repo, selected, join(scratch, 'after'));
    const versions: Record<string, Record<string, number>> = {};
    const mismatches: { suite: string; ordinal: number; old: string | undefined; candidate: string | undefined }[] = [];
    const details = selected.map(suite => {
      const before = old.rows.get(suite)!, after = candidate.rows.get(suite)!;
      for (const row of after) {
        const [version, stage] = row.split('|');
        const counts = versions[version] ??= {};
        counts[stage] = (counts[stage] ?? 0) + 1;
      }
      for (let i = 0; i < Math.max(before.length, after.length); i++) {
        if (before[i] !== after[i]) mismatches.push({ suite, ordinal: i + 1, old: before[i], candidate: after[i] });
      }
      return { suite, requests: after.length, original: sha(before), candidate: sha(after), hashes: after };
    });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    return { base, head, ok: old.summary.ok && candidate.summary.ok && !mismatches.length,
      baseline: old.summary, current: candidate.summary, versions, requests: details.reduce((n, d) => n + d.requests, 0),
      details, mismatches, sha256: sha(details.map(({ hashes, ...summary }) => summary)) };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const report = compareLegacy(process.argv.length > 2 ? process.argv.slice(2) : undefined);
  console.log(JSON.stringify(report));
  if (!report.ok) process.exitCode = 1;
}
