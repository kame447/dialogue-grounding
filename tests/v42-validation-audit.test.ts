import assert from 'node:assert/strict';
import test from 'node:test';
import { actions, audit, auditTable, readAgreed, type Capture } from '../dialogue-model/runtime/diagnostics/v41-validation/audit.ts';
import { auditBoth } from '../dialogue-model/runtime/diagnostics/v41-validation/audit-all.ts';
import { negativeControl } from '../dialogue-model/runtime/diagnostics/v41-validation/capture.ts';
import { additions, type probes } from '../dialogue-model/runtime/diagnostics/v41-validation/scenes.ts';
import { LONG_NAME } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { V42_AGREED_INSTRUCTIONS, V42_QUESTIONS } from '../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';

const lines = Array.from({ length: 190 }, (_, i) => [3, 50, 54, 69, 74].includes(i + 1) ? '' : '<' + (i + 1) + '>');
const block = (a: number, b: number) => lines.slice(a - 1, b).join('\n') + '\n';
const common = block(1, 12) + block(14, 27) + block(29, 36) + block(117, 127);
const questions = block(170, 172) + block(174, 176);
const check = (stage: Capture['stage'], system: string, user = '', actions: Capture['actions'] = []) =>
  audit(lines, { stage, actions, messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(
    actions.includes('revisit') ? { 次の作業: { 指示: user } } : { 論点への指示: [{ 指示: user }] }) }] });

test('A requires the shared blocks and rejects selection lines, including the former P1 and P3 exceptions', () => {
  assert.ok(check('recognition', common).pass);
  assert.ok(!check('recognition', common.replace('\n\n', '\n')).pass);
  for (const n of [38, 49, 51, 57, 59, 73, 75, 95, 110]) {
    for (const r of [check('recognition', common + block(n, n)), check('recognition', common, lines[n - 1])]) {
      assert.deepEqual(r.rows.flatMap(row => row.forbidden), [n]);
    }
  }
});

test('B needs both three-row question blocks and no stage may include the self-explanation question', () => {
  assert.ok(check('evaluation', common + questions).pass);
  for (const [start, end] of [[170, 172], [174, 176]]) {
    const partial = check('evaluation', common + questions.replace(block(start, end), ''));
    assert.deepEqual(partial.rows.filter(row => row.missing).map(row => row.required), [[start, end]]);
  }
  assert.ok(!check('evaluation', common + questions + lines[189]).pass);
  for (const [stage, system] of [['recognition', common], ['evaluation', common + questions],
    ['selection', common + block(38, 115)], ['generation', common]] as const) {
    const inserted = stage === 'evaluation' ? common + block(170, 176) : system + block(173, 173);
    for (const r of [check(stage, inserted), check(stage, system, lines[172])]) {
      assert.deepEqual(r.rows.flatMap(row => row.forbidden), [173], stage);
    }
  }
});

test('C preserves selection blocks and rejects question rows and misplaced instructions', () => {
  assert.ok(check('selection', common + block(38, 115)).pass);
  assert.ok(!check('selection', common + block(38, 115).replace('\n\n', '\n')).pass);
  assert.ok(!check('selection', common + block(38, 115), lines[169]).pass);
  assert.ok(!check('selection', '', common + block(38, 115)).pass);
});

test('generation checks the executed plan against decoded material, including the neutral case', () => {
  assert.ok(check('generation', common).pass);
  const directives = [block(53, 55), block(68, 70), block(77, 77), block(108, 108), block(115, 115)];
  for (const [i, action] of actions.entries()) {
    assert.ok(check('generation', common, directives[i], [action]).pass);
    assert.ok(!check('generation', common, directives[i].trimEnd(), [action]).pass);
    assert.ok(!audit(lines, { stage: 'generation', actions: [action], messages: [
      { role: 'system', content: common }, { role: 'user', content: JSON.stringify({ other: directives[i] }) }] }).pass);
    assert.ok(!check('generation', common, directives[i]).pass);
    assert.ok(!check('generation', common + directives[i], '', [action]).pass);
    assert.ok(!check('generation', common, directives[i] + lines[78], [action]).pass);
  }
});

test('all v42 requests pass the agreed-line audit, including generation after intervention', async () => {
  // CI has the model-facing sections and the original seven question rows. Locally check the full agreed file.
  const source = process.env.V41_AGREED_PATH ? readAgreed(process.env.V41_AGREED_PATH)
    : [...V42_AGREED_INSTRUCTIONS.split('\n'), ...lines.slice(128, 169), ...V42_QUESTIONS.split('\n'), ...lines.slice(177)];
  const samples = {} as Parameters<typeof probes>[0];
  for (const id of additions) samples[id] = id.startsWith('p3-') ? ['fixture_' + id]
    : [id === 'accept' ? LONG_NAME : 'prefix', 'fixture_' + id];
  const { requests, table } = await auditBoth(source, samples);
  assert.equal(new Set(requests.map(r => r.scene)).size, 24);
  assert.deepEqual(['recognition', 'evaluation', 'selection', 'generation'].map(stage =>
    requests.filter(r => r.stage === stage).length), [24, 15, 15, 48]);
  const headers = table.split('\n').filter(line => line.startsWith('| lines |'));
  assert.equal(headers.length, 2);
  for (const [i, condition] of ['bypass-enabled', 'repair-first'].entries()) {
    const generated = requests.filter(r => r.stage === 'generation' && r.condition === condition);
    assert.equal(generated.length, 24);
    const columns = headers[i].split('|').map(cell => cell.trim()).filter(cell => cell.startsWith('D/'));
    const total = columns.reduce((sum, cell) => sum + Number(/\((\d+)\)$/u.exec(cell)?.[1]), 0);
    assert.equal(total, generated.length, condition);
    assert.ok(columns.includes('D/gather (2)'), condition);
    if (condition === 'repair-first') assert.ok(columns.includes('D/hold → gather (2)'));
  }
  for (const request of requests) {
    const { rows } = audit(source, request);
    assert.deepEqual(rows.filter(r => !r.pass), [], [request.scene, request.stage, request.condition].join('/'));
  }
});

test('mock service binding captures the combined v40 decision and six distinct generation plans', async () => {
  const samples = await negativeControl();
  assert.equal(samples.size, 7);
  assert.ok(samples.has('recognition') && !samples.has('selection'));
  for (const a of actions) assert.ok(samples.has('generation-' + a));
  const reports = [...samples.values()].map(s => audit(lines, s));
  assert.ok(reports.every(r => !r.pass && r.rows[0].missing));
  assert.match(auditTable(reports), /generation\/revisit/u);
});
