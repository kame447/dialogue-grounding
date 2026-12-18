import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildDRequest, blindedTable, executeDCompare, isDRequest, loadDPlan, mockProxy, prepareDPlan, requestSha256, withoutIssueInstructions,
  D_MODEL, type DMethod, type DPlan, type DScene } from '../dialogue-model/runtime/diagnostics/v41-validation/d-compare.ts';
import { evaluate, recognize, select } from '../dialogue-model/runtime/diagnostics/v41-validation/mock-worker.ts';
import { harness } from '../dialogue-model/runtime/diagnostics/v41-validation/runtime.ts';
import { mechanismBoard, validationScenes, VALIDATION_SLOTS } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { V41_HOLD_H1, V41_HOLD_H2, V41_GENERATION_LINES } from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';

// v41 D stage 4: the D-only comparison harness. Everything runs on a mock proxy; no real API is called.
const focus = VALIDATION_SLOTS[1];

/** Record mock A/B/C replies for a scene, the way saved real replies would be stored. */
async function record(id: string, action: string, source = 'ordinary-question'): Promise<DScene> {
  const base = validationScenes().find(s => s.id === source)!;
  const scene: DScene = { id, group: 'p3', methods: ['H0', 'H1', 'H2'], strategy: 'bypass-enabled', repeats: 2,
    publicTurns: structuredClone([...base.publicTurns]), previousAttention: base.previousAttention, prior: structuredClone(base.prior), saved: { recognition: '' } };
  const saved: DScene['saved'] = { recognition: '' };
  const turn = scene.publicTurns.at(-1)!;
  const recognition = recognize(focus, turn, true);
  recognition.gaps[0].gap = 'undetermined';
  const turns = harness('v41', D_MODEL, mechanismBoard())({
    async decideVisual(request) {
      const raw = request.stage === 'recognition' ? JSON.stringify(recognition)
        : request.stage === 'evaluation' ? JSON.stringify(evaluate(request.messages))
        : JSON.stringify(select(request.messages, action as 'hold', undefined, 'v41'));
      saved[request.stage as 'recognition'] = raw;
      return raw;
    },
    async generate() { return 'mock'; },
  });
  await turns.prepareTurn({ task: '', publicTurns: scene.publicTurns, prior: structuredClone(scene.prior), previousAttention: scene.previousAttention });
  return { ...scene, saved };
}
const planOf = (scenes: DScene[], extra: Partial<DPlan['limits']> = {}): DPlan => ({ version: 'v41_d_compare_v1', model: D_MODEL, seed: 7, scenes,
  limits: { calls: 20, input: 2_000_000, output: 1000, timeoutMs: 5000, outputReserve: 100, ...extra } });
const holdRow = (messages: readonly { content: unknown }[]) => {
  for (const m of messages) if (typeof m.content === 'string' && m.content.startsWith('{')) {
    const part = JSON.parse(m.content);
    if (Array.isArray(part.論点への指示)) return part.論点への指示[0].指示 as string;
  }
  throw Error('no_row');
};
const quiet = async <T>(run: () => Promise<T>) => { const code = process.exitCode; try { return await run(); } finally { process.exitCode = code; } };
const privateRoot = () => realpathSync(mkdtempSync(join(tmpdir(), 'v41-d-compare-')));

test('H0 keeps the provisional text; H1 and H2 replace only the hold instruction text', async () => {
  const scene = await record('p3-a', 'hold');
  const [h0, h1, h2] = await Promise.all((['H0', 'H1', 'H2'] as DMethod[]).map(m => buildDRequest(scene, m)));
  assert.deepEqual(h0.actions, ['hold']);
  const rows = [h0, h1, h2].map(r => holdRow(r.messages));
  // H0: the example-bearing provisional text, unchanged.
  assert.equal(rows[0].match(/・人「/gu)?.length, 5);
  assert.match(rows[0], /以下は応答の方向性を示す例です/);
  assert.ok(rows[0].startsWith(V41_HOLD_H1.split('\n\n特定の言い回し')[0]));
  // H1: function only; H2: function plus examples of varied form. Both are followed by the same lines as H0.
  assert.ok(rows[1].startsWith(V41_HOLD_H1) && rows[2].startsWith(V41_HOLD_H2));
  assert.equal(rows[1].match(/・人「/gu), null);
  assert.equal(rows[2].match(/・人「/gu)?.length, 5);
  for (const row of rows) {
    assert.match(row, /保留する点には追加の特徴や質問を足さないでください/);
    assert.ok(row.endsWith(V41_GENERATION_LINES.hold));
  }
  // Same dialogue, same replayed A/B/C, same executed plan: nothing else differs.
  assert.equal(withoutIssueInstructions(h0.messages), withoutIssueInstructions(h1.messages));
  assert.equal(withoutIssueInstructions(h0.messages), withoutIssueInstructions(h2.messages));
  assert.deepEqual(h0.replayed, h1.replayed);
  assert.notEqual(requestSha256(h0.messages), requestSha256(h1.messages));
  // H2's example replies are not all of one form: no shared ending and different lengths.
  const replies = V41_HOLD_H2.split('\n').filter(l => l.startsWith('・人「')).map(l => l.split('→')[1]);
  assert.equal(new Set(replies.map(r => r.slice(-4))).size, replies.length);
  assert.ok(new Set(replies.map(r => r.length)).size >= 4);
});

test('a frozen plan needs the request SHA-256 of every method, and a mismatch stops before any call', async () => {
  const scene = await record('p3-a', 'hold');
  const plan = planOf([scene]);
  await assert.rejects(prepareDPlan(plan, true), (error: Error) => error.message.includes('request_hash'));
  const pinned: DScene = { ...scene, requestSha256: Object.fromEntries(await Promise.all((['H0', 'H1', 'H2'] as DMethod[]).map(async m =>
    [m, requestSha256((await buildDRequest(scene, m)).messages)]))) };
  assert.equal((await prepareDPlan(planOf([pinned]), true)).jobs.length, 6);
  const wrong = { ...pinned, requestSha256: { ...pinned.requestSha256, H1: '0'.repeat(64) } };
  await assert.rejects(prepareDPlan(planOf([wrong]), true), (error: Error) => error.message.includes('request_hash'));
  // A P3 scene whose executed plan has no hold is not a P3 comparison.
  const gather = await record('p3-gather', 'gather');
  await assert.rejects(prepareDPlan(planOf([{ ...gather, methods: ['H0'] }])), (error: Error) => error.message.includes('not_hold'));
});

test('the dry run writes the private files, hides the method in the researcher table and keeps the key apart', async () => {
  const scene = await record('p3-a', 'hold');
  const plan = planOf([scene, await record('p3-b', 'hold')]);
  const outcome = await quiet(() => executeDCompare({ mode: 'dry-run', plan, planPath: 'plan.json', planSha256: '0'.repeat(64),
    privateRoot: privateRoot(), directory: 'd-dry-20261219-000000' }));
  assert.equal(outcome.status, 'complete');
  assert.equal(outcome.calls, 12);
  const files = readdirSync(outcome.root).sort();
  assert.deepEqual(files, ['key.json', 'requests.jsonl', 'researcher-table.md', 'results.jsonl', 'summary.json', 'usage.jsonl']);
  const table = readFileSync(join(outcome.root, 'researcher-table.md'), 'utf8');
  assert.equal(table.match(/^## R\d\d$/gmu)?.length, 12);
  assert.doesNotMatch(table, /H0|H1|H2|hold|p3-a|p3-b|保留/);
  const key = JSON.parse(readFileSync(join(outcome.root, 'key.json'), 'utf8')) as { label: string; method: string }[];
  assert.equal(key.length, 12);
  assert.deepEqual([...new Set(key.map(k => k.method))].sort(), ['H0', 'H1', 'H2']);
  // The order is shuffled by the plan's seed and is the same for the same seed.
  const results = key.map(k => ({ job: { scene, method: k.method as DMethod, repeat: 1 }, text: k.label }));
  assert.equal(blindedTable(results, 7).table, blindedTable(results, 7).table);
  const order = (seed: number) => blindedTable(results, seed).key.map(k => k.method).join();
  assert.ok(new Set([1, 2, 3, 4, 5, 6].map(order)).size > 1);
});

test('limits: the plan must fit the call budget, a failed call is never sent again, and the output budget stops the next call', async () => {
  const scene = await record('p3-a', 'hold');
  await assert.rejects(executeDCompare({ mode: 'dry-run', plan: planOf([scene], { calls: 5 }), planPath: 'p', planSha256: '0'.repeat(64),
    privateRoot: privateRoot(), directory: 'd-dry-20261219-000001' }), (error: Error) => error.message.includes('plan_budget'));
  // The second call fails: the run stops with exactly two calls, never retrying and never sending the third.
  const inner = mockProxy();
  let proxyCalls = 0;
  const flaky = { ...inner, async participantUsageGeneration(...args: Parameters<typeof inner.participantUsageGeneration>) {
    proxyCalls++;
    return proxyCalls === 2 ? { status: 500, data: {} } : inner.participantUsageGeneration(...args);
  } };
  const failed = await quiet(() => executeDCompare({ mode: 'dry-run', plan: planOf([scene]), planPath: 'p', planSha256: '0'.repeat(64),
    privateRoot: privateRoot(), directory: 'd-dry-20261219-000002', proxy: flaky }));
  assert.equal(failed.status, 'stopped');
  assert.equal(proxyCalls, 2);
  assert.equal(JSON.parse(readFileSync(join(failed.root, 'summary.json'), 'utf8')).code, 'http_500');
  assert.equal(readdirSync(failed.root).includes('researcher-table.md'), false);
  // 12 output tokens per call: with a 20-token limit and a 10-token reserve only one call fits.
  const bounded = await quiet(() => executeDCompare({ mode: 'dry-run', plan: planOf([scene], { output: 20, outputReserve: 10 }), planPath: 'p',
    planSha256: '0'.repeat(64), privateRoot: privateRoot(), directory: 'd-dry-20261219-000003' }));
  assert.equal(bounded.status, 'stopped');
  assert.equal(bounded.calls, 1);
});

test('verification scenes use H0 only, and only D requests with the AI\'s own image pass the gate', async () => {
  const scene = await record('verify-a', 'hold');
  assert.throws(() => loadPlan({ ...scene, group: 'verify', methods: ['H0', 'H1'] }), /plan_scene/);
  const { messages } = await buildDRequest(scene, 'H0');
  assert.ok(isDRequest(messages));
  assert.equal(isDRequest([{ role: 'system', content: 'other' }, ...messages.slice(1)]), false);
  assert.equal(isDRequest(messages.filter(m => typeof m.content === 'string')), false);
});

test('the candidates are reachable only through the comparison port, never from production wiring', async () => {
  const wiring = readFileSync(new URL('../workers/tangram-experiment/src/participant-runtime.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(wiring, /v41HoldVariant|V41_HOLD_H/);
});

function loadPlan(scene: DScene) {
  const path = join(privateRoot(), 'plan.json');
  const text = JSON.stringify(planOf([scene]));
  writeFileSync(path, text);
  return loadDPlan(path, createHash('sha256').update(text).digest('hex'));
}
