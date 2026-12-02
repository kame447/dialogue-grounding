// Through the real Worker → participant DO → AdminIndex (support/admin-worker-harness.ts): a legacy static preset cannot approve
// a new reception, choosing three figures restores approval with every other field kept, and receptions approved earlier are untouched.
// Synthetic values only; the model is never called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkedValues, submittedFrom } from './support/settings-form.ts';
import { approvalFormOf, approved, approveWith, harness, reception, relativeTurns, savePreviousProtocol, start, waitingBrowser } from './support/admin-worker-harness.ts';
import type { H } from './support/admin-worker-harness.ts';

const FOUR = { mode: 'custom', figureIds: ['F1', 'F2', 'F3', 'F4'] };
const SETTINGS = '/admin/reception-settings';
const displayed = async (h: H) => { const { protocol } = await h.index.readReceptionSettings(); return { protocolId: protocol.protocol.protocolId, revision: protocol.revision, sha256: protocol.sha256 }; };
/** The approval form an open tab (or a crafted request) can still send: it carries the setting's own displayed identity. */
const craftedApproval = async (h: H, cookie: string) => {
  const shown = await displayed(h), { revision, number } = reception(h, cookie);
  return new URLSearchParams({ expectedRevision: String(revision), confirm: number, order: '0', protocolId: shown.protocolId, protocolRevision: String(shown.revision), protocolSha256: shown.sha256 });
};
/** Choose a three-figure preset on the settings page; everything else is what the page shows from the saved setting. */
async function chooseThreeFigures(h: H, presetValue: string) {
  const form = submittedFrom(await (await h.admin(SETTINGS)).text());
  form.set('figureCount', '3'); form.set('figureMode', 'preset'); form.set('figureSetId', presetValue); form.set('secondFigureSetId', 'trio-03-v1:1');
  assert.equal((await h.admin(SETTINGS + '/protocol', form)).status, 303);
}

test('a legacy static preset cannot approve a new reception; choosing three figures keeps every other field, restores approval and starts a three-figure trial', async () => {
  const h = harness();
  await savePreviousProtocol(h, { figureSelection: { mode: 'preset', setId: 'pilot-four-v1' } });
  await h.restartAsCurrent();
  const cookie = await waitingBrowser(h);
  const legacy = (await h.index.readReceptionSettings()).protocol;
  assert.equal(legacy.protocol.figureSelection.setId, 'pilot-four-v1');

  // The list gives no way to approve, and a form from an open tab or a crafted request is refused by the server before the owner is called.
  const list = await (await h.admin('/admin/receptions')).text();
  assert.doesNotMatch(list, /\/approve"/u); assert.match(list, /現在の設定は旧方式のため、許可できません/u);
  const settled = h.snapshot(cookie);
  const refused = await approveWith(h, cookie, await craftedApproval(h, cookie));
  assert.equal(refused.status, 409); assert.deepEqual(await refused.json(), { error: 'protocol_legacy_figures' });
  assert.deepEqual(h.snapshot(cookie), settled, 'the reception is untouched');
  assert.equal(reception(h, cookie).plan, null); assert.equal(h.inputs.length, 0);

  // The settings page says so, preselects no figure source, and offers explicit count choices.
  const page = await (await h.admin(SETTINGS)).text();
  assert.match(page, /現在の設定は4図形の旧方式のため、新しい受付を許可できません。図形数を選んで保存してください。/u);
  assert.deepEqual(checkedValues(page, 'figureMode'), []); assert.deepEqual(checkedValues(page, 'figureIds'), []);
  assert.match(page, /<option value="5">5<\/option>/u);

  await chooseThreeFigures(h, 'trio-02-v1:1');
  const migrated = (await h.index.readReceptionSettings()).protocol;
  assert.equal(migrated.revision, legacy.revision + 1);
  assert.deepEqual(migrated.protocol.figureSelection, { mode: 'custom_per_trial', trialFigureIds: [['F4', 'F5', 'F6'], ['F7', 'F8', 'F9']] });
  const { figureSelection: _now, revision: _a, ...kept } = migrated.protocol, { figureSelection: _was, revision: _b, ...before } = legacy.protocol;
  assert.deepEqual(kept, { ...before, figureSetPolicy: 'per_trial' }, 'only figure source and allocation change');
  assert.doesNotMatch(await (await h.admin(SETTINGS)).text(), /新しい受付を許可できません/u);

  await approved(h, cookie, await approvalFormOf(h, cookie));
  const plan = reception(h, cookie).plan;
  assert.deepEqual(plan.trials.map((trial: any) => trial.figureSelection.figureIds), [['F4', 'F5', 'F6'], ['F7', 'F8', 'F9']]);
  assert.equal(plan.protocolRevision, migrated.revision);
  assert.equal((await start(h, cookie)).status, 200);
  const input = h.inputs.find(i => !i.restore);
  assert.deepEqual(input.figureSelection.figureIds, ['F4', 'F5', 'F6']);
  assert.ok(relativeTurns(input).every(turn => [90, 180, 270].includes(turn)));
  await h.done();
});

test('a reception approved from a four-figure setting before this release keeps its plan, its figures and its restore, whatever the setting becomes', async () => {
  const h = harness();
  await savePreviousProtocol(h, { figureSelection: FOUR });
  const cookie = await waitingBrowser(h);
  // The earlier release approved it (a direct call to the owner stands in for that release's approval).
  await h.object(cookie).adminApproveReception({ expectedRevision: 0, order: 0, protocol: await displayed(h) });
  const frozen = structuredClone(reception(h, cookie).plan);
  assert.deepEqual(frozen.trials.map((trial: any) => trial.figureSelection.figureIds.length), [4, 4]);

  await h.restartAsCurrent();
  await chooseThreeFigures(h, 'trio-01-v1:1');
  assert.deepEqual(reception(h, cookie).plan, frozen, 'the frozen plan does not move with the setting');
  const list = await (await h.admin('/admin/receptions')).text();
  assert.match(list, /許可済み/u); assert.match(list, new RegExp(`action="/admin/reception/${reception(h, cookie).receptionId}/cancel"`, 'u'));

  const started = await start(h, cookie);
  assert.equal(started.status, 200);
  const recordId: string = (await started.json()).trial.sessionId;
  const input = h.inputs.find(i => !i.restore);
  assert.deepEqual(input.figureSelection.figureIds, frozen.trials[0].figureSelection.figureIds);
  assert.equal(input.rotationMode, 'relative_pm90', 'the plan was frozen before the rotation switch');
  h.evict(); h.inputs.length = 0;
  assert.equal((await (await h.get('/api/state', cookie)).json()).trial.sessionId, recordId);
  assert.equal(h.inputs.find(i => i.restore).restore.options.figureSelection.figureIds.length, 4);
  await h.done();
});

test('five-figure count selected in the reception form is frozen for both conditions, starts and survives reload', async () => {
  const h = harness();
  await savePreviousProtocol(h, { figureSelection: { mode: 'seeded_random', selectionSeed: 41, figureCount: 3 } });
  await h.restartAsCurrent();
  const old = await waitingBrowser(h); await approved(h, old, await approvalFormOf(h, old));
  const oldPlan = structuredClone(reception(h, old).plan);
  const form = submittedFrom(await (await h.admin(SETTINGS)).text());
  form.set('figureMode', 'custom'); form.set('figureCount', '5');
  const first = ['F1', 'F2', 'F3', 'F4', 'F5'], second = ['F6', 'F7', 'F8', 'F9', 'F10'];
  for (const id of first) form.append('figureIds', id);
  for (const id of second.slice(0, 4)) form.append('secondFigureIds', id);
  assert.equal((await h.admin(SETTINGS + '/protocol', form)).status, 400);
  form.append('secondFigureIds', second[4]);
  assert.equal((await h.admin(SETTINGS + '/protocol', form)).status, 303);
  assert.match(await (await h.admin(SETTINGS)).text(), /<option value="5" selected>5<\/option>/u);
  assert.deepEqual(reception(h, old).plan, oldPlan);
  const cookie = await waitingBrowser(h);
  await approved(h, cookie, await approvalFormOf(h, cookie));
  const plan = structuredClone(reception(h, cookie).plan);
  assert.deepEqual(plan.trials.map((trial: any) => trial.figureSelection.figureIds), [first, second]);
  assert.equal((await start(h, cookie)).status, 200);
  assert.deepEqual(h.inputs.find(i => !i.restore).figureSelection.figureIds, first);
  h.evict(); h.inputs.length = 0;
  assert.equal((await h.get('/api/state', cookie)).status, 200);
  assert.equal(h.inputs.find(i => i.restore).restore.options.figureSelection.figureIds.length, 5);
  assert.deepEqual(reception(h, cookie).plan, plan);
  await h.done();
});
