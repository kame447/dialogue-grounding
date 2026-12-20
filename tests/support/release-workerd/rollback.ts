import assert from 'node:assert/strict';
import { Lab, Participant } from '../v39-workerd/run.ts';
import { approve, frozen, profile, records, resume, settings, waiting, type Staged } from './records.ts';
import { stagedTrial } from './turns.ts';

const path = '/admin/reception-settings';
type Deploy = (tree: 'main' | 'candidate') => Promise<void>;
const log = (data: object) => console.log(JSON.stringify(data));

// When an old Worker cannot load a row it still serves the other forms to HTML clients.
// Lab.admin normally asks for JSON, which rejects the entire incomplete list.
export class RollbackLab extends Lab {
  override request(url: string, init: RequestInit = {}) {
    if (url !== '/admin/receptions') return super.request(url, init);
    const headers = new Headers(init.headers);
    headers.set('Accept', 'text/html');
    return super.request(url, { ...init, headers });
  }
}

async function outcome(response: Response) {
  if (!response.headers.get('Content-Type')?.includes('application/json')) return { status: response.status, code: 'non_json' };
  const data = await response.json() as { error?: string };
  const code = ['reception_unavailable', 'trial_unavailable', 'protocol_changed', 'session_required', 'invalid_request']
    .find(e => e === data.error);
  return { status: response.status, code: code ?? (response.ok ? 'ok' : 'other') };
}

async function participant(p: Participant, url: string, body?: object) {
  return outcome(await p.lab.request(url, { headers: { Cookie: p.cookie, 'Content-Type': 'application/json' },
    ...(body && { method: 'POST', body: JSON.stringify(body) }) }));
}

export async function blockedSettings(lab: Lab, staged: Staged, deploy: Deploy) {
  await lab.select(profile(staged));
  const revision = await settings(lab, staged, staged);
  assert.equal(revision, '1');
  // Collect valid, current forms first. Old HTML may not load at all.
  const pending = new Participant(lab);
  await pending.enter();
  const form = await pending.form(0);
  assert.equal(form.get('dialogueProfileRevision'), revision);
  await deploy('main');
  const load = await lab.admin(path);
  const save = await lab.admin(path + '/dialogue-profile', new URLSearchParams({ value: profile('v36'), expectedRevision: revision }));
  const approval = await outcome(await lab.admin('/admin/reception/' + pending.id + '/approve', form));
  const fresh = new Participant(lab);
  const home = await lab.request('/');
  assert.equal(home.status, 200);
  fresh.cookie = home.headers.get('set-cookie')!.split(';')[0];
  const entry = await participant(fresh, '/api/reception', {});
  log({ rollback: 'incompatible selector', selected: staged, settings: load.status, saveV36: save.status, approval, entry });
  assert.equal(load.status, 503);
  assert.equal(save.status, 503);
  assert.deepEqual(approval, { status: 503, code: 'reception_unavailable' });
  assert.deepEqual(entry, { status: 409, code: 'reception_unavailable' });
  await deploy('candidate');
  assert.equal(await settings(lab, staged, staged), revision);
  await waiting(pending);
  assert.equal(lab.upstream.posts.length, 0);
}

export async function resetSettings(lab: Lab, staged: Staged, deploy: Deploy) {
  await lab.select(profile(staged));
  assert.equal(await settings(lab, staged, staged), '1');
  const ready = await approve(lab, staged);
  const revision = (await ready.p.state()).reception.revision;
  const active = await approve(lab, staged);
  await active.p.start(0);
  await stagedTrial(active.p, active.plan.trials[0], async () => {
    const before = await records(active, 1);
    assert.equal(before[0].events.length, 5);
    const posts = lab.upstream.posts.length;
    await lab.select(profile('v36'));
    await deploy('candidate'); // Verify the saved revision with a cold read before switching back.
    assert.equal(await settings(lab, 'v36', staged), '2');
    await deploy('main');
    const state = await participant(ready.p, '/api/state');
    const start = await participant(ready.p, '/api/start', { version: 2, expectedReceptionRevision: revision });
    const restore = await participant(active.p, '/api/state');
    log({ rollback: 'staged records', version: staged, state, start, restore });
    assert.equal(await settings(lab, 'v36'), '2');
    const list = await lab.html('/admin/receptions');
    const jsonList = await outcome(await lab.admin('/admin/receptions?after='));
    const incomplete = list.includes('data-incomplete="true"');
    log({ rollback: 'reset selector', selected: 'v36', settings: 200, htmlList: 200, incomplete, jsonList });
    const fresh = await approve(lab, 'v36');
    await fresh.p.start(0);
    await records(fresh, 1);
    log({ rollback: 'new v36', approved: true, started: true });
    assert.ok(incomplete);
    assert.deepEqual(jsonList, { status: 503, code: 'reception_unavailable' });
    assert.deepEqual(state, { status: 409, code: 'reception_unavailable' });
    assert.deepEqual(start, { status: 409, code: 'reception_unavailable' });
    assert.deepEqual(restore, { status: 409, code: 'trial_unavailable' });
    assert.equal(lab.upstream.posts.length, posts);
    // A failed old-worker access must leave both the approved plan and the active trial usable.
    await deploy('candidate');
    await frozen(ready);
    await ready.p.start(0);
    await records(ready, 1);
    await resume(active, before);
  });
  assert.equal((await records(active, 1))[0].status, 'completed');
  log({ rollback: 'candidate restored', version: staged, approvedStarted: true, activeCompleted: true });
}
