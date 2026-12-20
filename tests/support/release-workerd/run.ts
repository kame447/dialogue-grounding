// Local, commit-to-commit rehearsal. See README.md. Workers run unmodified, in a new store per scenario.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Lab, Participant } from '../v39-workerd/run.ts';
import { approve, frozen, legacy, profile, records, resume, settings, waiting, type Staged } from './records.ts';
import { blockedSettings, resetSettings, RollbackLab } from './rollback.ts';
import { legacyTurn, stagedTrial } from './turns.ts';

const root = resolve(import.meta.dirname, '../../..');
const main = '5bda339979b6a3cc0bea72423be72bbe77c70e30';
const log = (data: object) => console.log(JSON.stringify(data));
let passed = 0, failed = 0;
let stage = 'arguments';

function failure(check: string, error: unknown) {
  failed++;
  // Never print assertion operands, cookies, request bodies, Worker error text or record contents.
  const stack = error instanceof Error ? error.stack ?? '' : '';
  const line = stack.match(/\/(?:release-workerd|v39-workerd|v41-int)\/[a-z-]+\.ts:\d+/u)?.[0];
  const http = error instanceof Error && /^\/api\/(?:start|state|message) returned \d{3} \([a-z_]+\)$/u.test(error.message)
    ? error.message : undefined;
  log({ check, status: 'failed', line, http });
}

async function check(name: string, run: () => Promise<void>) {
  try {
    await run();
    passed++;
    log({ check: name, status: 'passed' });
  } catch (error) { failure(name, error); }
}

function commit(ref: string) {
  assert.ok(ref === 'HEAD' || /^[a-f0-9]{7,40}$/u.test(ref));
  return execFileSync('git', ['rev-parse', '--verify', ref + '^{commit}'],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

async function archive(dir: string, sha: string) {
  await mkdir(dir);
  const tar = dir + '.tar';
  execFileSync('git', ['archive', '--output=' + tar, sha, 'dialogue-model/runtime',
    'workers/tangram-experiment', 'workers/research-ai-proxy'], { cwd: root, stdio: 'ignore' });
  execFileSync('tar', ['-xf', tar, '-C', dir], { stdio: 'ignore' });
  await rm(tar);
  await symlink(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
  execFileSync(process.execPath, ['workers/tangram-experiment/build-assets.mjs'], { cwd: dir, stdio: 'ignore', env: {} });
}

// Lab.boot('base') bundles from <temp>/base. Change only that link while workerd is stopped.
// In particular <temp>/data, the loopback origin and the participants' cookies never change.
async function boot(lab: Lab, tree: string) {
  await lab.stop();
  const link = join(lab.temp, 'base');
  await rm(link, { force: true });
  await symlink(tree, link, 'dir');
  await lab.boot('base');
}

async function upgrade(lab: Lab, candidate: string, staged?: Staged) {
  const rows = [];
  for (const v of legacy) {
    stage = v + ' main setup';
    await lab.select(profile(v));
    const ready = await approve(lab, v);
    const active = await approve(lab, v);
    await active.p.start(0);
    await legacyTurn(active.p, 0);
    const saved = await records(active, 1);
    assert.equal(saved[0].status, 'dialogue');
    const done = await approve(lab, v);
    for (const i of [0, 1]) {
      await done.p.start(i);
      await legacyTurn(done.p, 0);
      await done.p.finish();
    }
    assert.equal((await done.p.state()).reception.status, 'finished');
    const completed = await records(done, 2);
    assert.ok(completed.every(r => r.status === 'completed' && r.options.profileSha256 === saved[0].options.profileSha256));
    rows.push({ v, ready, active, saved, done, completed });
  }
  stage = 'upgrade boot';
  await boot(lab, candidate);
  await settings(lab, 'v40', staged);
  // Rehearse a change of selection even in the same-commit control, which has no staged profile.
  if (staged) await lab.select(profile(staged));
  for (const { v, ready, active, saved, done, completed } of rows) {
    if (!staged) await lab.select(profile(v === 'v36' ? 'v39' : 'v36'));
    const baseline = saved[0].options.profileSha256;
    await check(v + ' approved start', async () => {
      await frozen(ready);
      assert.equal((await ready.p.state()).reception.status, 'ready');
      await ready.p.start(0);
      await legacyTurn(ready.p, 0);
      assert.equal((await records(ready, 1))[0].options.profileSha256, baseline);
    });
    await check(v + ' active resume', async () => {
      await resume(active, saved);
      await legacyTurn(active.p, 1);
      await active.p.finish();
      const [continued] = await records(active, 1);
      assert.equal(continued.status, 'completed');
      assert.equal(continued.options.profileSha256, baseline);
      assert.deepEqual(continued.events.slice(0, saved[0].events.length), saved[0].events);
      assert.equal(continued.events.length, saved[0].events.length + 2);
    });
    await check(v + ' finished exports', async () => {
      assert.deepEqual(await records(done, 2), completed);
    });
    await check(v + ' finished review', async () => {
      for (const r of completed) {
        assert.equal((await done.p.api('/api/records/' + r.recordId + '/review')).result.total, 3);
      }
    });
    await check(v + ' finished state', async () => {
      assert.equal((await done.p.state()).reception.status, 'finished');
    });
  }
  // Compare newly produced pins separately so a changed pin is visible even if start or restore failed.
  for (const { v, saved } of rows) {
    await check(v + ' pin', async () => {
      await lab.select(profile(v));
      const fresh = await approve(lab, v);
      await fresh.p.start(0);
      const [current] = await records(fresh, 1);
      const previous = saved[0].options;
      log({ version: v, main: previous.profileSha256, candidate: current.options.profileSha256 });
      assert.equal(current.options.profileSha256, previous.profileSha256);
      assert.deepEqual(current.options.participantModelPin, previous.participantModelPin);
    });
  }
}

async function selection(lab: Lab, candidate: string, staged: Staged) {
  // The Lab binds v36. Keep the dialogue selector unsaved across the upgrade.
  stage = 'main default';
  const mainDefault = await approve(lab, 'v36');
  const pending = new Participant(lab);
  await pending.enter();
  await waiting(pending);
  stage = 'candidate default';
  await boot(lab, candidate);
  assert.equal(await settings(lab, 'v36', staged), '0');
  const currentDefault = await approve(lab, 'v36');
  await lab.select(profile(staged === 'v41' ? 'v42' : 'v41'), 400);
  const stale = await pending.form(0);
  await lab.select(profile(staged));
  assert.equal(await settings(lab, staged, staged), '1');
  const conflict = await lab.admin('/admin/reception/' + pending.id + '/approve', stale);
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: 'protocol_changed' });
  await waiting(pending);
  const chosen = await approve(lab, staged);
  assert.equal(lab.upstream.posts.length, 0);
  await check('unsaved default before and after upgrade', async () => {
    for (const control of [mainDefault, currentDefault]) {
      await control.p.start(0);
      await records(control, 1);
    }
  });
  await lab.select(profile('v39'));
  await check('stale approval rejected and pending reception approved as v39', async () => {
    const other = await approve(lab, 'v39', pending);
    await other.p.start(0);
    await records(other, 1);
  });
  await check(staged + ' approval, restart and submission', async () => {
    const { p, plan } = chosen;
    await frozen(chosen);
    for (const [i, trial] of plan.trials.entries()) {
      await p.start(i);
      const opened = await records(chosen, i ? 2 : 1);
      log({ version: staged, trial: i, runtime: opened[i].options.runtimeVersion, generation: opened[i].options.generationVersion,
        pin: opened[i].options.profileSha256 });
      await stagedTrial(p, trial, async () => {
        const before = await records(chosen, i ? 2 : 1);
        assert.equal(before[i].events.length, 5);
        await lab.boot('base');
        await resume(chosen, before);
        await settings(lab, 'v39', staged);
        log({ version: staged, trial: i, restoredEvents: before[i].events.length, replayedPosts: 0 });
      });
    }
    assert.equal((await p.state()).reception.status, 'finished');
    const completed = await records(chosen, 2);
    assert.ok(completed.every(r => r.status === 'completed' && r.events.length === 7));
    const decision = completed[0].jevTraces[1].research.visualDecision;
    log({ version: staged, completed: completed.length, events: completed.map(r => r.events.length),
      recognition: decision.version, evaluation: decision.evaluation.version, selection: decision.selection.version });
  });
}

async function run() {
  const { values } = parseArgs({ options: { base: { type: 'string', default: main }, candidate: { type: 'string', default: 'HEAD' },
    staged: { type: 'string', default: 'v42' }, scenario: { type: 'string', default: 'all' } } });
  const { staged, scenario } = values;
  assert.ok(staged === 'v41' || staged === 'v42');
  assert.ok(['all', 'upgrade', 'selection', 'rollback'].includes(scenario));
  const base = commit(values.base), candidate = commit(values.candidate);
  log({ base, candidate, staged: base === candidate && scenario === 'upgrade' ? null : staged, scenario, node: process.version });
  const scratch = join(root, 'private/release-workerd');
  await mkdir(scratch, { recursive: true });
  const temp = await mkdtemp(join(scratch, 'run-'));
  try {
    stage = 'archives and assets';
    await archive(join(temp, 'main'), base);
    await archive(join(temp, 'candidate'), candidate);
    for (const name of ['upgrade', 'selection']) {
      if (scenario !== 'all' && scenario !== name) continue;
      const dir = join(temp, name);
      await mkdir(dir);
      const lab = new Lab(dir);
      try {
        stage = name + ' setup';
        await boot(lab, join(temp, 'main'));
        await lab.configure();
        assert.equal(await settings(lab, 'v36'), '0');
        if (name === 'upgrade') await upgrade(lab, join(temp, 'candidate'), base === candidate ? undefined : staged);
        else await selection(lab, join(temp, 'candidate'), staged);
      } catch (error) { failure(stage, error); }
      finally { await lab.stop(); }
    }
    if (scenario === 'all' || scenario === 'rollback') {
      for (const [name, exercise] of Object.entries({ blockedSettings, resetSettings })) {
        await check('rollback ' + name, async () => {
          const dir = join(temp, name);
          await mkdir(dir);
          const lab = new RollbackLab(dir);
          const deploy = (tree: string) => boot(lab, join(temp, tree));
          try {
            await deploy('candidate');
            await lab.configure();
            await exercise(lab, staged, deploy);
          } finally { await lab.stop(); }
        });
      }
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
}

if (import.meta.main) {
  try { await run(); } catch (error) { failure(stage, error); }
  log({ passed, failed });
  if (failed || !passed) process.exitCode = 1;
}
