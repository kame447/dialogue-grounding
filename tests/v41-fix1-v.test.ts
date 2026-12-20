import assert from 'node:assert/strict';
import test from 'node:test';
import { audit, readAgreed, type Capture } from '../dialogue-model/runtime/diagnostics/v41-validation/audit.ts';
import { evaluate, mockModel, recognize, select } from '../dialogue-model/runtime/diagnostics/v41-validation/mock-worker.ts';
import { harness, task } from '../dialogue-model/runtime/diagnostics/v41-validation/runtime.ts';
import { checkPrevious, connectionA, connectionCases, runConnection, unknownStart,
  type Connection } from '../dialogue-model/runtime/diagnostics/v41-validation/connection.ts';
import { aCases } from '../dialogue-model/runtime/diagnostics/v41-validation/a-live.ts';
import { mechanismBoard, VALIDATION_SLOTS } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { V41_AGREED_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { splitTerraFixedMaterial } from '../dialogue-model/runtime/jev-strategy-trial/generation.ts';
import type { PublicTurn, RequestMessage } from '../dialogue-model/runtime/v26/contract.ts';

const source = process.env.V41_AGREED_PATH ? readAgreed(process.env.V41_AGREED_PATH)
  : Array.from({ length: 190 }, (_, i) => V41_AGREED_INSTRUCTIONS.split('\n')[i] ?? '<line-' + (i + 1) + '>');
const p1 = source.slice(52, 55).join('\n') + '\n';
const check = (messages: Capture['messages']) => audit(source, { stage: 'generation', actions: ['repair_now'], messages });

async function p1Request(length: number) {
  const turns: PublicTurn[] = Array.from({ length }, (_, i) => ({
    turn: i + 1, speaker: i % 2 ? 'ai' : 'human', text: 'この三角の先は尖っているよ。'.repeat(30),
  }));
  const last = { turn: length + 1, speaker: 'human' as const, text: 'こちらでは先が丸いよ。尖っていない。' };
  const runtime = harness('v41', mockModel, mechanismBoard())({
    async decideVisual({ stage, messages }) {
      if (stage === 'evaluation') return JSON.stringify(evaluate(messages));
      if (stage === 'selection') return JSON.stringify(select(messages, 'repair_now', undefined, 'v41'));
      const a = recognize(VALIDATION_SLOTS[0], last, true);
      Object.assign(a.gaps[0], { point: '三角の先の形', ownView: '尖っている', partnerView: '丸い', discrepancy: '先の形が違う' });
      return JSON.stringify(a);
    },
    async generate() { return '三角の先がどこか、もう少し確かめよう。'; },
  });
  const result = await runtime.runTurn({ task, publicTurns: [...turns, last] }, 'bypass-enabled');
  assert.equal(result.status, 'published');
  const trace = result.prepared.visualDecision!.trace;
  assert.ok(trace.selection);
  assert.deepEqual([trace.status, trace.evaluation?.status, trace.selection.status], ['ok', 'ok', 'ok']);
  assert.deepEqual(result.projection.execution.issues.map(i => i.action.kind), ['repair_now']);
  return result.generationRequest.messages;
}

test('A06: the P1 directive in the split D material retains its exact agreed lines and all 49 turns', async () => {
  const messages = await p1Request(48);
  const chunks = messages.flatMap(m => m.role === 'system' && typeof m.content === 'string' &&
    m.content.startsWith('{"path"') ? [JSON.parse(m.content)] : []);
  assert.equal(chunks.filter(c => c.path[0] === '公開履歴').flatMap(c => c.material).length, 49);
  assert.ok(chunks.find(c => c.path[0] === '論点への指示').material[0].指示.includes(p1));
  assert.deepEqual(check(messages).rows.filter(r => !r.pass), []);
  const duplicate = { role: 'system' as const, content: p1 };
  assert.deepEqual(check([...messages, duplicate]).rows.flatMap(r => r.forbidden), [53, 55]);
});

test('A06: D joins only contiguous string chunks of one field, never a standalone system lookalike', async () => {
  const header = (await p1Request(40)).slice(0, 2);
  const chunks = splitTerraFixedMaterial({ 課題: task, 公開履歴: [],
    論点への指示: [{ 指示: ('先'.repeat(39) + '。').repeat(497) + p1 }] });
  const last = JSON.parse(String(chunks.at(-1)!.content));
  assert.ok(last.startOffset > 0 && !last.material.includes(p1));
  assert.ok(check([...header, ...chunks]).pass);
  // A long, splitter-shaped system block outside D's fixed-material slot is still system text.
  assert.ok(!check([header[0], { role: 'system', content: '通常の教示' }, ...chunks]).pass);
  last.startOffset++;
  assert.ok(!check([...header, ...chunks.slice(0, -1), { role: 'system', content: JSON.stringify(last) }]).pass);
  const fake = { role: 'system' as const, content: JSON.stringify({ path: ['論点への指示'], material: [{ 指示: p1 }] }) };
  assert.deepEqual(check([...header, fake]).rows.flatMap(r => r.forbidden), [53, 55]);
});

test('A06: unsplit D material still passes and ordinary system messages cannot supply or duplicate P1', async () => {
  const messages = await p1Request(40);
  assert.ok(messages.some(m => m.role === 'user' && typeof m.content === 'string' && m.content.includes('公開履歴')));
  assert.ok(check(messages).pass);
  const duplicate: RequestMessage = { role: 'system', content: p1 };
  // L54 is the blank line within the block. Only non-empty lines are listed as forbidden.
  assert.deepEqual(check([...messages, duplicate]).rows.flatMap(r => r.forbidden), [53, 55]);
  const misplaced: RequestMessage = { role: 'system', content: JSON.stringify({ 論点への指示: [{ 指示: p1 }] }) };
  const row = check([messages[0], misplaced]).rows.find(r => r.required?.[0] === 53)!;
  assert.ok(row.missing);
  assert.deepEqual(row.forbidden, [53, 55]);
});

test('A09: three endings share a serialized v41 state with the AI hold, its A recognition and its B evaluation', async () => {
  const [a, b1, b2, b3] = await connectionCases();
  assert.deepEqual([a.id, b1.id, b2.id, b3.id], ['a', 'b1', 'b2', 'b3']);
  assert.equal(a.state.memory.issues.length, 0);
  assert.equal(new Set([b1, b2, b3].map(b => b.publicTurns.at(-1)!.text)).size, 3);
  for (const b of [b1, b2, b3]) {
    assert.deepEqual(b.state, b1.state);
    assert.deepEqual(b.publicTurns.slice(0, -1), b1.publicTurns.slice(0, -1));
    assert.deepEqual(b.publicTurns.slice(0, -2), a.publicTurns);
    const first = connectionA(b);
    const messages = first.decode(b.fixedA).evaluation!.request.messages;
    const row = checkPrevious(b, messages);
    assert.equal(row.previous?.turn, 3);
    assert.equal(row.previous?.gap, 'undetermined');
    assert.deepEqual(row.allowed.transition, ['not_applicable']);
    assert.equal(b.state.memory.issues[0].attempts.at(-1)?.kind, 'hold');
    assert.doesNotMatch(JSON.stringify(first.request.messages), /"evaluations"|"previousAiHold"/u);
    // The old repeat fixture retained only the attempt. Neither a missing recognition nor a missing B row may pass.
    for (const key of ['latestRecognition', 'evaluations'] as const) {
      const incomplete = JSON.parse(JSON.stringify(b));
      delete incomplete.state.memory.issues[0][key];
      const broken = connectionA(incomplete).decode(incomplete.fixedA).evaluation!.request;
      assert.throws(() => checkPrevious(b, broken.messages));
    }
  }
});

async function exercise(probe: Connection, action: 'hold' | 'gather' | 'repair_now' | 'practical' | 'revisit' | undefined,
  progress = true) {
  const phases: string[] = [];
  const result = await runConnection(probe, async (stage, messages, _timeout, arm, projection) => {
    phases.push(arm ?? stage);
    if (stage === 'evaluation') {
      const b = evaluate(messages, probe.id === 'd' ? 'can_proceed' : 'hindered');
      if (!progress) for (const row of b.evaluations) Object.assign(row, { progress: 'none', partnerContinuation: 'low' });
      return JSON.stringify(b);
    }
    if (stage === 'selection') return JSON.stringify(select(messages, action, 'legs', 'v41'));
    assert.equal(arm, projection?.strategy);
    return 'いまその形を見ているよ。';
  });
  assert.deepEqual(phases, ['evaluation', 'selection', 'bypass-enabled', 'repair-first']);
  return result;
}

test('F2: one neutral decision feeds two D calls, including an unforced alternative to the intended P3', async () => {
  const [a, b1, b2, b3, c, d] = await connectionCases();
  for (const [probe, action, expected] of [[a, 'hold', 'gather'], [a, 'gather', 'gather'], [b1, 'hold', 'gather'],
    [b2, 'gather', 'gather'], [b3, 'gather', 'gather'], [c, 'repair_now', 'repair_now'], [d, 'practical', 'practical']] as const) {
    const result = await exercise(probe, action, probe !== b2 && probe !== b3);
    const selection = result.trace.selection;
    assert.ok('candidates' in selection && selection.candidates);
    const offered = selection.candidates.handling[0];
    assert.equal(offered.previousAiHold, probe.id.startsWith('b'));
    if (probe === b2 || probe === b3) assert.ok(!offered.actions.includes('hold'));
    assert.equal(selection.handling[0].action, action);
    assert.deepEqual(result.conditions.map(c => c.projection.execution.issues[0].action.kind), [action, expected]);
  }
});

test('F1: a fixed A with an unidentified new task exposes both possible C choices, without assigning one', async () => {
  const original = aCases().find(c => c.id === 'acase-new-start')!;
  const last = original.publicTurns.at(-1)!;
  const quoteId = 'q_' + last.turn + '_0_' + last.text.length;
  const fixed = { ...recognize(VALIDATION_SLOTS[0], last, false), observations: [], references: [], replies: [],
    target: { figures: [], center: null, comparisonFigures: [] }, work: { figureId: null, quoteId: null },
    figurePass: { figures: [VALIDATION_SLOTS[0]], quoteId }, parentCoverage: [],
    movement: { kind: 'human', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId } };
  const probe = unknownStart(JSON.stringify(fixed));
  for (const choice of [undefined, 'revisit'] as const) {
    const result = await exercise(probe, choice);
    const selection = result.trace.selection;
    assert.ok('candidates' in selection);
    assert.deepEqual(selection.candidates?.movement.revisit, ['legs']);
    assert.equal(selection.movement, choice ?? 'stay');
    assert.equal(result.conditions.every(c => c.projection.execution.root.kind === (choice ?? 'human')), true);
  }
});
