// #159 admin layout: structure the CSS relies on, without changing fields, values or wording.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_CSS, renderEntry, renderList, renderReceptions, renderSettings } from '../workers/tangram-experiment/src/admin/render.ts';
import type { ReceptionAdminRow, SettingsView } from '../workers/tangram-experiment/src/admin/reception-port.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const unsaved: SettingsView = { protocol: null, mode: { value: 'unset', revision: 0 }, protocolHistory: [], modeHistory: [] };
const filter = { status: 'any', error: 'any', memory: 'any' } as const;

test('every admin page has the same navigation with the current page marked', () => {
  const pages: [string, string][] = [
    ['/admin/receptions', renderReceptions([], null, { configured: false, mode: 'unset' })], ['/admin/entry', renderEntry('https://example.test/')],
    ['/admin/reception-settings', renderSettings(unsaved)], ['/admin', renderList([], { ...filter }, null, [], undefined, false, true)]];
  for (const [path, html] of pages) {
    const nav = html.match(/<nav>([\s\S]*?)<\/nav>/)?.[1]; assert.ok(nav, path);
    assert.deepEqual([...nav.matchAll(/href="([^"]+)"/g)].map(m => m[1]), ['/admin/receptions', '/admin/entry', '/admin/reception-settings', '/admin/figures', '/admin']);
    assert.deepEqual([...nav.matchAll(/<a href="([^"]+)" aria-current="page">/g)].map(m => m[1]), [path]);
  }
  assert.doesNotMatch(renderList([], { ...filter }, null, []), /<nav>/, 'without receptions the log has no navigation, as before');
});

test('reception rows label each cell with its column heading for the narrow layout', () => {
  const html = renderReceptions([{ receptionId: ID, number: '001', createdAt: '2026-10-29T00:00:00.000Z', status: 'pending', revision: 1, plan: null, trials: [] }], null,
    { configured: false, mode: 'on' });
  const headings = [...(html.match(/<thead>([\s\S]*?)<\/thead>/)?.[1] ?? '').matchAll(/<th>([^<]*)<\/th>/g)].map(m => m[1]);
  const labels = [...(html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? '').matchAll(/<td data-label="([^"]*)"/g)].map(m => m[1]);
  assert.deepEqual(labels, headings); assert.equal(headings.length, 10);
});

test('settings: every input sits inside its label and fieldset, the two history tables are named', () => {
  const html = renderSettings(unsaved);
  const form = html.match(/<form method="post" action="\/admin\/reception-settings\/protocol">([\s\S]*?)<\/form>/)?.[1]; assert.ok(form);
  for (const input of form.matchAll(/<input type="(radio|checkbox)"[^>]*>/g)) {
    const before = form.slice(0, input.index); assert.ok(before.lastIndexOf('<label>') > before.lastIndexOf('</label>'), input[0]);
  }
  // Allocation is implicit; the seven setting groups contain two nested figure-selection groups.
  assert.equal((form.match(/<fieldset[ >]/g) ?? []).length, 9);
  assert.equal((form.match(/<legend>/g) ?? []).length, 9);
  assert.doesNotMatch(form, /図形セットの割付|name="figureSetPolicy"/u);
  for (const [legend, name] of [['1回目（3図形）', 'figureIds'], ['2回目（3図形）', 'secondFigureIds']]) {
    const group: string | undefined = form.split(`<legend>${legend}</legend>`)[1]?.split('</fieldset>')[0];
    assert.ok(group, legend);
    assert.equal((group.match(new RegExp(`name="${name}"`, 'g')) ?? []).length, 30);
    assert.equal((group.match(/<input type="checkbox"/g) ?? []).length, 30);
  }
  assert.match(html, /<h2>履歴<\/h2><div class="history"><h3>プロトコル<\/h3>[\s\S]*<h3>受付モード<\/h3>/);
});

test('the stylesheet is self-contained and has a narrow layout', () => {
  assert.doesNotMatch(ADMIN_CSS, /@import|url\(|https?:/);
  assert.match(ADMIN_CSS, /@media \(max-width:699px\)/); assert.match(ADMIN_CSS, /:focus-visible/);
  assert.match(ADMIN_CSS, /#reception-new:empty/);
});

test('reception list separates the current deployment version from the frozen approval version', () => {
  const pending: ReceptionAdminRow = { receptionId: ID, number: '001', createdAt: '2026-10-29T00:00:00.000Z',
    status: 'pending', revision: 0, plan: null, trials: [] };
  const plan = { order: ['repair-first'] as const, rotationMode: 'relative_pm90' as const, betweenTrials: 'none' as const };
  const profiles = ['participant_dialogue_v27_role_history', 'participant_dialogue_v28_unified_judgment', undefined] as const;
  const approved = profiles.map((participantDialogueProfile, i): ReceptionAdminRow => ({
    ...pending, receptionId: String(i + 2).repeat(8) + ID.slice(8), status: 'approved', revision: 1,
    plan: { ...plan, order: [...plan.order], participantDialogueProfile },
  }));
  const html = renderReceptions([pending, ...approved], null, { configured: false, mode: 'on' },
    null, false, 0, profiles[1]);
  assert.match(html, /新規受付の対話版：<span[^>]*>v28<\/span>/u);
  const rows = [...html.matchAll(/<td data-label="対話版">([^]*?)<\/td>/gu)].map(m => m[1]);
  assert.deepEqual(rows, ['未確定', '<span title="' + profiles[0] + '">v27</span>',
    '<span title="' + profiles[1] + '">v28</span>', '旧方式']);
  const invalid = renderReceptions([], null, { configured: false, mode: 'on' }, null, false, 0, '<invalid>');
  assert.match(invalid, /新規受付の対話版：不明/u);
  assert.doesNotMatch(invalid, /invalid/);
});
