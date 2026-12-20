import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTrialV2, modelView, trialStimulusV2 } from '../dialogue-model/runtime/stimuli/scatter-v2.mjs';
import { materialRows, runBCases, type Send } from '../dialogue-model/runtime/diagnostics/v41-validation/b-live.ts';
import { B_REAL_LIMITS, prepareRealPlan, requestSha256 } from '../dialogue-model/runtime/diagnostics/v41-validation/b-real-live.ts';
import type { RealCase, RealPlan } from '../dialogue-model/runtime/diagnostics/v41-validation/b-real-cases.ts';
import type { V42PriorRecognition } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';

// Synthetic record and plan only: real dialogue never enters the repository.
const options = { rotationMode: 'relative_pm90', figureSelection: { bankVersion: 'tangram-bank-v1', mode: 'preset', setId: 'pilot-four-v1',
  selectionSeed: null, figureIds: ['F1', 'F2', 'F3', 'F4'] } };
const trial = createTrialV2({ seed: 7, ...options });
const [figure] = modelView(trial).anchors.map((a: { id: string }) => a.id);
const texts = ['どれから話しますか？', '左の図形、先が右に尖ってるよ。', 'こちらでは先が左に尖って見えます。', '回したら同じだった。違うのは向きだけ。',
  'それなら同じ形かもしれませんね。', 'うん、同じだと思う。'];
const events = texts.map((text, i) => ({ id: `event-${i + 1}`, seq: i + 1, turn: i + 1, speaker: i % 2 ? 'human' : 'ai', text, at: '2026-12-18T00:00:00.000Z' }));
const record = { recordId: 'rec-synthetic', seed: 7, options, stimulus: trialStimulusV2(trial), startedAt: '2026-12-18T00:00:00.000Z', events };
const view = (turn: number, gap: 'explicit' | 'suspected' | 'undetermined', evidenceTurns: number[]) =>
  ({ turn, gap, figures: [figure], ownView: '先が左に尖る', partnerView: '先が右に尖る', discrepancy: '先の向きが逆', evidenceTurns });
function realCase(id: string, over: Partial<RealCase> = {}): RealCase {
  return { id, source: 'X', cutoff: 4, repeats: 1, call: true, naming: [],
    issue: { id: 'issue_2_local_1', figures: [figure], point: '先の向き', firstTurn: 2, evidenceTurns: [2], origin: 'explicit' },
    previous: view(2, 'explicit', [2]),
    current: { ...view(4, 'explicit', [2, 4]), status: 'open', observations: ['先が尖っている'] },
    expected: { basis: 'gap', allowedTransition: ['narrowed', 'unchanged', 'widened', 'unknown'],
      transition: { accept: ['narrowed'], reject: ['widened'] }, progress: { accept: ['advanced'], reject: ['none'] } }, ...over };
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
function fixture(cases: RealCase[], mutate: (r: typeof record) => object = r => r) {
  const dir = mkdtempSync(join(tmpdir(), 'v42-b-real-'));
  const recordText = JSON.stringify(mutate(record));
  writeFileSync(join(dir, 'record.json'), recordText);
  const plan: RealPlan = { version: 'v41_b_real_cases_v1', cases,
    sources: { X: { path: join(dir, 'record.json'), sha256: sha(JSON.stringify(record)), trialIndex: null, recordId: 'rec-synthetic', board: 'scatter_v2' } } };
  const planText = JSON.stringify(plan);
  writeFileSync(join(dir, 'plan.json'), planText);
  return { dir, path: join(dir, 'plan.json'), sha: sha(planText) };
}

test('a real case is cut at its human turn, gets the fixed recognitions, and only cases on the B route are sendable', t => {
  const f = fixture([realCase('X-2-4'),
    realCase('X-off', { call: false, repeats: 0, expected: null, current: { ...view(4, 'explicit', [2, 4]), status: 'resolved', observations: [] } })]);
  t.after(() => rmSync(f.dir, { recursive: true }));
  const { prepared, routes } = prepareRealPlan(f.path, f.sha);
  assert.deepEqual(routes, [{ id: 'X-off', evaluation: false }]);
  assert.equal(prepared.length, 1);
  const wire = prepared[0].request.messages.map(m => m.content as string).join('\n');
  assert.ok(wire.includes(texts[3]));
  assert.ok(!wire.includes(texts[4]) && !wire.includes(texts[5]), 'no turn after the cutoff');
  assert.doesNotMatch(wire, /X-2-4|"accept"|"reject"|"judge"/u);
  const [row] = materialRows<V42PriorRecognition>(prepared[0].request.messages, 'priorRecognitions');
  assert.deepEqual([row.basis, row.previous?.turn, row.now], ['gap', 2, 'explicit']);
});

test('the plan, the record, the stimulus and the cutoff are checked before anything is built', t => {
  const good = fixture([realCase('X-2-4')]);
  const changed = fixture([realCase('X-2-4')], r => ({ ...r, events: [...r.events.slice(0, 5), { ...r.events[5], text: '別の文' }] }));
  const stimulus = fixture([realCase('X-2-4')], r => ({ ...r, stimulus: { ...r.stimulus, angles: {} } }));
  const aiTurn = fixture([realCase('X-2-5', { cutoff: 5 })]);
  t.after(() => { for (const f of [good, changed, stimulus, aiTurn]) rmSync(f.dir, { recursive: true }); });
  assert.throws(() => prepareRealPlan(good.path, '0'.repeat(64)), /plan_hash/u);
  assert.throws(() => prepareRealPlan(changed.path, changed.sha), /source_hash/u);
  // A record whose saved stimulus differs from the deterministic one is refused (its hash is taken as given here).
  writeFileSync(join(stimulus.dir, 'record.json'), JSON.stringify({ ...record, stimulus: { ...record.stimulus, angles: {} } }));
  const plan = JSON.stringify({ version: 'v41_b_real_cases_v1', cases: [realCase('X-2-4')], sources: { X: { path: join(stimulus.dir, 'record.json'),
    sha256: sha(JSON.stringify({ ...record, stimulus: { ...record.stimulus, angles: {} } })), trialIndex: null, recordId: 'rec-synthetic', board: 'scatter_v2' } } });
  writeFileSync(stimulus.path, plan);
  assert.throws(() => prepareRealPlan(stimulus.path, sha(plan)), /stimulus/u);
  assert.throws(() => prepareRealPlan(aiTurn.path, aiTurn.sha), /cutoff/u);
});

test('answers are scored as accepted, rejected or left for review, and the run stops at the new 12-call budget', async t => {
  const f = fixture([realCase('X-2-4', { repeats: 3 })]);
  t.after(() => rmSync(f.dir, { recursive: true }));
  const { prepared } = prepareRealPlan(f.path, f.sha);
  const answers = [['narrowed', 'advanced'], ['widened', 'none'], ['unchanged', 'partial']];
  let n = 0;
  const send: Send = async messages => {
    const [row] = materialRows<V42PriorRecognition>(messages, 'priorRecognitions');
    const [transition, progress] = answers[n++];
    return { text: JSON.stringify({ evaluations: [{ id: row.id, progress, transition, partnerContinuation: 'medium', continuation: 'medium',
      benefitElsewhere: 'low', namingImpact: 'unknown' }] }), usage: { inputTokens: 1, outputTokens: 1 } };
  };
  const rows: any[] = [];
  const summary = await runBCases(prepared, send, (_, r) => rows.push(r), { calls: () => n, output: () => 0 }, B_REAL_LIMITS);
  assert.deepEqual(rows.map(r => [r.verdict.transition, r.verdict.progress]), [['accept', 'accept'], ['reject', 'reject'], ['other', 'other']]);
  assert.deepEqual([summary.transitionMatch, summary.rejected, summary.other], [1, { transition: 1, progress: 1 }, { transition: 1, progress: 1 }]);
  assert.deepEqual([B_REAL_LIMITS.calls, B_REAL_LIMITS.input, B_REAL_LIMITS.output], [12, 250_000, 16_000]);
  await assert.rejects(runBCases(prepared, send, () => {}, { calls: () => 12, output: () => 0 }, B_REAL_LIMITS), /call_budget/u);
  await assert.rejects(runBCases(prepared, send, () => {}, { calls: () => 0, output: () => 16_000 - 4096 + 1 }, B_REAL_LIMITS), /output_budget_next/u);
});

test('a frozen plan pins the restored image and each rebuilt B request; any mismatch or missing pin stops before sending', t => {
  const dir = mkdtempSync(join(tmpdir(), 'v42-b-real-'));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, 'record.json'), JSON.stringify(record));
  const source = { path: join(dir, 'record.json'), sha256: sha(JSON.stringify(record)), trialIndex: null, recordId: 'rec-synthetic', board: 'scatter_v2' as const };
  const write = (plan: object) => { const text = JSON.stringify(plan); writeFileSync(join(dir, 'plan.json'), text); return sha(text); };
  const base = { version: 'v41_b_real_cases_v1', cases: [realCase('X-2-4')], sources: { X: source } };
  const open = prepareRealPlan(join(dir, 'plan.json'), write(base));
  assert.equal(open.boards.X, createHash('sha256').update(modelView(trial).png).digest('hex'));
  assert.throws(() => prepareRealPlan(join(dir, 'plan.json'), write(base), true), /board_hash_missing/u);
  const pinnedBoard = { ...base, sources: { X: { ...source, boardSha256: open.boards.X } } };
  assert.throws(() => prepareRealPlan(join(dir, 'plan.json'), write(pinnedBoard), true), /request_hash:X-2-4/u);
  const frozen = { ...pinnedBoard, cases: [{ ...realCase('X-2-4'), requestSha256: open.requests['X-2-4'] }] };
  assert.equal(prepareRealPlan(join(dir, 'plan.json'), write(frozen), true).prepared.length, 1);
  // An otherwise identical pre-point plan must not silently accept a newly built request.
  const beforePoint = open.prepared[0].request.messages.map(message => {
    if (typeof message.content !== 'string' || !message.content.startsWith('{')) return message;
    const part = JSON.parse(message.content);
    const [gap] = part.recognized.gaps;
    assert.deepEqual([gap.existingIssueId, gap.point], ['issue_2_local_1', '先の向き']);
    delete gap.point;
    return { ...message, content: JSON.stringify(part) };
  });
  const previous = { ...frozen, cases: [{ ...frozen.cases[0], requestSha256: requestSha256(beforePoint) }] };
  assert.throws(() => prepareRealPlan(join(dir, 'plan.json'), write(previous), true), /request_hash:X-2-4/u);
  const otherRequest = { ...frozen, cases: [{ ...frozen.cases[0], requestSha256: '0'.repeat(64) }] };
  assert.throws(() => prepareRealPlan(join(dir, 'plan.json'), write(otherRequest), true), /request_hash:X-2-4/u);
  const otherImage = { ...frozen, sources: { X: { ...source, boardSha256: '0'.repeat(64) } } };
  assert.throws(() => prepareRealPlan(join(dir, 'plan.json'), write(otherImage), true), /board_hash:X/u);
});
