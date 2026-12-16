import assert from 'node:assert/strict';
import test from 'node:test';
import { actions, audit, auditTable, type Capture } from '../dialogue-model/runtime/diagnostics/v41-validation/audit.ts';
import { negativeControl } from '../dialogue-model/runtime/diagnostics/v41-validation/capture.ts';

const lines = Array.from({ length: 190 }, (_, i) => [50, 54, 69, 74].includes(i + 1) ? '' : '<' + (i + 1) + '>');
const block = (a: number, b: number) => lines.slice(a - 1, b).join('\n') + '\n';
const common = block(1, 12) + block(14, 27) + block(29, 36) + block(117, 127);
const check = (stage: Capture['stage'], system: string, user = '', actions: Capture['actions'] = []) =>
  audit(lines, { stage, actions, messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(
    actions.includes('revisit') ? { 次の作業: { 指示: user } } : { 論点への指示: [{ 指示: user }] }) }] });

test('stage-specific blocks preserve blank lines and reject individual forbidden rows', () => {
  const a = common + block(49, 51) + block(73, 75);
  assert.ok(check('recognition', a).pass);
  assert.ok(!check('recognition', a.replace('\n\n', '\n')).pass);
  assert.ok(!check('recognition', a, lines[56]).pass);
  assert.ok(check('evaluation', common + block(170, 176)).pass);
  assert.ok(!check('evaluation', common + block(170, 176) + lines[189]).pass);
  assert.ok(check('selection', common + block(38, 115)).pass);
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

test('mock service binding captures the two v40 decisions and six distinct generation plans', async () => {
  const samples = await negativeControl();
  assert.equal(samples.size, 8);
  for (const a of actions) assert.ok(samples.has('generation-' + a));
  const reports = [...samples.values()].map(s => audit(lines, s));
  assert.ok(reports.every(r => !r.pass && r.rows[0].missing));
  assert.match(auditTable(reports), /generation\/revisit/u);
});
