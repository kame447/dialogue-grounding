// Offline release check, from a checkout with the #345 and integration commits and installed dependencies.
// nice -n 10 node dialogue-model/runtime/diagnostics/release-legacy/compare.ts [--before]
// --before compares #345 with the unmodified integration tree (expected failure). Default: current working tree.
// To include private v34 board fixtures, set DG_PRIVATE_RUNS and V34_COMPARISON_FIXTURE_ROOT as in the v34 tests.
// Reserve private/release-legacy/** when coordinating edits. No Git checkout, live credentials, prompts or replies in the report.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Measurement } from './profiles.ts';

const repo = resolve(import.meta.dirname, '../../../..');
const base = '5bda339979b6a3cc0bea72423be72bbe77c70e30';
const before = '90b2abb2fcd8ec2d2a33cb4ee4d97abe39510963';
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const probe = join(repo, 'tests/support/v41-int/legacy-probe.ts');
const suite = /^v(?:3[4-9]|40)-[\w-]+\.test\.(?:ts|mjs)$/u;

function tree(root: string, rev: string | null, main?: string) {
  mkdirSync(root, { mode: 0o700 });
  if (rev) {
    const archive = root + '.tar';
    execFileSync('git', ['archive', '--output=' + archive, rev, 'dialogue-model', 'workers', 'package.json',
      ...(main ? [] : ['tests'])], { cwd: repo });
    execFileSync('tar', ['-xf', archive, '-C', root]);
    rmSync(archive);
  } else {
    for (const name of ['dialogue-model', 'workers', 'package.json']) symlinkSync(join(repo, name), join(root, name));
  }
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'));
  // Keep the fixtures and file-relative reads in the same tree as the source under test.
  if (main) cpSync(join(main, 'tests'), join(root, 'tests'), { recursive: true });
  const path = 'dialogue-model/runtime/diagnostics/release-legacy/profiles.ts';
  if (rev) cpSync(join(repo, path), join(root, path));
  return import(pathToFileURL(join(root, path)).href) as Promise<typeof import('./profiles.ts')>;
}

function run(root: string, files: string[]) {
  const captures = join(root, 'captures');
  mkdirSync(captures, { mode: 0o700 });
  const { PATH, V34_COMPARISON_FIXTURE_ROOT, DG_PRIVATE_RUNS } = process.env;
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=2', '--test-reporter=tap', '--import', probe,
    ...files.map(name => 'tests/' + name)], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { PATH, V34_COMPARISON_FIXTURE_ROOT, DG_PRIVATE_RUNS, V41_INT_SOURCE: root, V41_INT_CAPTURE: captures } });
  if (result.error) throw result.error;
  const counts = Object.fromEntries(Array.from(result.stdout.matchAll(/^# (tests|pass|fail|skipped|cancelled|todo) (\d+)$/gmu),
    ([, key, n]) => [key, Number(n)]));
  const failures = [...result.stdout.matchAll(/^not ok (\d+) - /gmu)].map(m => Number(m[1]));
  const skipped = [...result.stdout.matchAll(/^ok (\d+) - .* # SKIP/gmu)].map(m => Number(m[1]));
  const ok = result.status === 0 && counts.tests > 0 && counts.pass + counts.skipped === counts.tests &&
    skipped.length === counts.skipped && counts.fail === 0 && counts.cancelled === 0 && counts.todo === 0;
  const rows: Measurement[] = [];
  const requests: Record<string, number> = {};
  for (const file of files) {
    const name = file.split('.')[0], path = join(captures, name);
    const seen: Record<string, number> = {};
    const lines = existsSync(path) ? readFileSync(path, 'utf8').trimEnd().split('\n') : [];
    for (const line of lines) {
      if (!/^v\d+\|[\w-]+\|\d+\|[a-f0-9]{64}$/u.test(line)) throw Error('invalid_capture:' + name);
      const [version, stage] = line.split('|');
      const area = stage === 'manifest' || stage === 'pin' ? stage : 'requests';
      const key = version + '/' + area;
      const ordinal = seen[key] = (seen[key] ?? 0) + 1;
      rows.push({ version, area, key: name + '/' + ordinal, value: line });
      if (area === 'requests') requests[name] = (requests[name] ?? 0) + 1;
    }
  }
  return { rows, summary: { ok, counts, skipped, failures, status: result.status, signal: result.signal, requests } };
}

function index(rows: Measurement[]) {
  const map = new Map<string, string>();
  for (const { version, area, key, value } of rows) {
    const id = [version, area, key].join('/');
    if (map.has(id) || value === undefined) throw Error('invalid_measurement:' + id);
    map.set(id, hash(value));
  }
  return map;
}

export async function compareLegacyRelease(original = false) {
  const parent = join(repo, 'private/release-legacy');
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const scratch = mkdtempSync(join(parent, 'check-'));
  try {
    const old = join(scratch, 'main'), current = join(scratch, 'candidate');
    const reference = await tree(old, base);
    const target = await tree(current, original ? before : null, old);
    const files = readdirSync(join(old, 'tests')).filter(name => suite.test(name)).sort();
    if (files.length !== 66) throw Error('incomplete_main_suites');
    const left = run(old, files), right = run(current, files);
    const saved = await reference.measure();
    const candidate = await target.measure(saved.checkpoints);
    const source = index([...left.rows, ...saved.rows]), result = index([...right.rows, ...candidate.rows]);
    const versions: Record<string, Record<string, { main: number; candidate: number; differences: number }>> = {};
    const mismatches = [];
    for (const id of new Set([...source.keys(), ...result.keys()])) {
      const [version, area] = id.split('/');
      const counts = (versions[version] ??= {})[area] ??= { main: 0, candidate: 0, differences: 0 };
      if (source.has(id)) counts.main++;
      if (result.has(id)) counts.candidate++;
      if (source.get(id) !== result.get(id)) {
        counts.differences++;
        mismatches.push({ id, main: source.get(id), candidate: result.get(id) });
      }
    }
    for (const version of ['v34', 'v36', 'v37', 'v38', 'v39', 'v40']) {
      for (const area of ['requests', 'manifest', 'pin']) {
        if (!versions[version]?.[area]?.main) throw Error('missing_baseline:' + version + '/' + area);
      }
    }
    const ok = left.summary.ok && right.summary.ok && !mismatches.length &&
      hash(left.summary.counts) === hash(right.summary.counts) && hash(left.summary.skipped) === hash(right.summary.skipped);
    return { ok, base, candidate: original ? before : 'working-tree', node: process.version, suites: files.length,
      baseline: left.summary, current: right.summary, versions, mismatches, mainSha256: hash([...source]), candidateSha256: hash([...result]) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--before')) throw Error('expected_optional_--before');
  const report = await compareLegacyRelease(args.length === 1);
  console.log(JSON.stringify(report));
  if (!report.ok) process.exitCode = 1;
}
