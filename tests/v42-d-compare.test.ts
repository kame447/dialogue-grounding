import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildDRequest, blindedTable, estimateInput, executeDCompare, isDRequest, leakFindings, loadDPlan, loadDSources, mockProxy, prepareDPlan, requestSha256, runDCompare,
  sceneMaterial, withoutHoldInstructions, withoutIssueInstructions, validateDPlan, publicSpeech, D_MODEL, type DMethod, type DPlan, type DScene } from '../dialogue-model/runtime/diagnostics/v41-validation/d-compare.ts';
import { chooseH0, h0Candidates, h0Overlaps, previousH0, H0_BEFORE, H0_SEED, H0_RULES } from '../dialogue-model/runtime/diagnostics/v41-validation/d-h0-selection.ts';
import { H0_PROTOCOL, updateBefore } from '../dialogue-model/runtime/diagnostics/v41-validation/d-h0-pair.ts';
import { blindH0, countSpeech, h0Pairs, measureH0, type H0Result } from '../dialogue-model/runtime/diagnostics/v41-validation/d-h0-measures.ts';
import { evaluate, recognize, select } from '../dialogue-model/runtime/diagnostics/v41-validation/mock-worker.ts';
import { harness } from '../dialogue-model/runtime/diagnostics/v41-validation/runtime.ts';
import { createTrialV2, modelView, trialStimulusV2 } from '../dialogue-model/runtime/stimuli/scatter-v2.mjs';
import { mechanismBoard, validationScenes, VALIDATION_SLOTS } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { V42_HOLD_H0, V42_HOLD_H1, V42_HOLD_H2, V42_GENERATION_LINES, V42_D_FUNCTION_LINES } from '../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';

// v42 D stage 4: the D-only comparison harness. Everything runs on a mock proxy; no real API is called.
const focus = VALIDATION_SLOTS[1];

/** Record mock A/B/C replies for a scene, the way saved real replies would be stored. */
async function record(id: string, action: string, source = 'ordinary-question', pad = 0): Promise<DScene> {
  const base = validationScenes().find(s => s.id === source)!;
  // pad > 0: that many long utterances come first and the scene's own turns keep their order (turn numbers shift).
  const filler = Array.from({ length: pad }, (_, i) => ({ turn: i + 1, speaker: (i % 2 === 0 ? 'human' : 'ai') as 'human' | 'ai',
    text: `前置きの発話${i}：` + 'この図形の見え方について、細かい点まで順に話してきました。'.repeat(40) }));
  const shifted = base.publicTurns.map(t => ({ ...t, turn: t.turn + pad }));
  const scene: DScene = { id, group: 'p3', methods: ['H0', 'H1', 'H2'], strategy: 'bypass-enabled', repeats: 2,
    publicTurns: structuredClone([...filler, ...shifted]), previousAttention: base.previousAttention, prior: structuredClone(base.prior), saved: { recognition: '' } };
  const saved: DScene['saved'] = { recognition: '' };
  const turn = scene.publicTurns!.at(-1)!;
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
  await turns.prepareTurn({ task: '', publicTurns: scene.publicTurns!, prior: structuredClone(scene.prior), previousAttention: scene.previousAttention });
  return { ...scene, saved };
}
const planOf = (scenes: DScene[], extra: Partial<DPlan['limits']> = {}): DPlan => ({ version: 'v41_d_compare_v1', model: D_MODEL, seed: 7, scenes,
  limits: { calls: 20, input: 2_000_000, output: 100_000, timeoutMs: 5000, outputReserve: 8192, ...extra } });
const holdRow = (messages: readonly { content: unknown }[]) => {
  for (const m of messages) if (typeof m.content === 'string' && m.content.startsWith('{')) {
    const part = JSON.parse(m.content);
    if (Array.isArray(part.論点への指示)) return part.論点への指示[0].指示 as string;
  }
  throw Error('no_row');
};
const quiet = async <T>(run: () => Promise<T>) => { const code = process.exitCode; try { return await run(); } finally { process.exitCode = code; } };
const privateRoot = () => realpathSync(mkdtempSync(join(tmpdir(), 'v42-d-compare-')));
/** Run the way the CLI does: the plan is a file, and its hash is what is approved. */
let runNumber = 0;
function execute(plan: DPlan, extra: { proxy?: ReturnType<typeof mockProxy>; planFile?: string; sha?: string } = {}) {
  const text = JSON.stringify(plan);
  const planPath = join(privateRoot(), 'plan.json');
  writeFileSync(planPath, text);
  return quiet(() => executeDCompare({ mode: 'dry-run', plan, planPath: extra.planFile ?? planPath,
    planSha256: extra.sha ?? createHash('sha256').update(text).digest('hex'), privateRoot: privateRoot(),
    directory: `d-dry-20261219-${String(100000 + ++runNumber).slice(1)}`, ...(extra.proxy && { proxy: extra.proxy }) }));
}
const sceneOf = async (id: string, action = 'hold') => record(id, action);

test('H0 is the adopted text; H1 and H2 replace only the hold instruction text', async () => {
  const scene = await record('p3-a', 'hold');
  const [h0, h1, h2] = await Promise.all((['H0', 'H1', 'H2'] as DMethod[]).map(m => buildDRequest(scene, m)));
  assert.deepEqual(h0.actions, ['hold']);
  const rows = [h0, h1, h2].map(r => holdRow(r.messages));
  // H0: the adopted example-bearing text (researcher decision #31722), exactly V42_HOLD_H0.
  assert.equal(rows[0].match(/・人「/gu)?.length, 6);
  assert.match(rows[0], /以下は応答の方向性を示す例です/);
  assert.ok(rows[0].startsWith(V42_HOLD_H1.split('\n\n特定の言い回し')[0]));
  // H1: function only; H2: function plus examples of varied form. Both are followed by the same lines as H0.
  assert.ok(rows[1].startsWith(V42_HOLD_H1) && rows[2].startsWith(V42_HOLD_H2));
  assert.equal(rows[1].match(/・人「/gu), null);
  assert.equal(rows[2].match(/・人「/gu)?.length, 5);
  for (const row of rows) {
    assert.match(row, /保留する点には追加の特徴や質問を足さないでください/);
    assert.ok(row.endsWith(V42_GENERATION_LINES.hold));
  }
  // Same dialogue, same replayed A/B/C, same executed plan: nothing else differs.
  assert.equal(withoutIssueInstructions(h0.messages), withoutIssueInstructions(h1.messages));
  assert.equal(withoutIssueInstructions(h0.messages), withoutIssueInstructions(h2.messages));
  assert.deepEqual(h0.replayed, h1.replayed);
  assert.notEqual(requestSha256(h0.messages), requestSha256(h1.messages));
  // H2's example replies are not all of one form: no shared ending and different lengths.
  const replies = V42_HOLD_H2.split('\n').filter(l => l.startsWith('・人「')).map(l => l.split('→')[1]);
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
  const outcome = await execute(plan);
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
  await assert.rejects(execute(planOf([scene], { calls: 5 })), (error: Error) => error.message.includes('plan_budget'));
  // The second call fails: the run stops with exactly two calls, never retrying and never sending the third.
  const inner = mockProxy();
  let proxyCalls = 0;
  const flaky = { ...inner, async participantUsageGeneration(...args: Parameters<typeof inner.participantUsageGeneration>) {
    proxyCalls++;
    return proxyCalls === 2 ? { status: 500, data: {} } : inner.participantUsageGeneration(...args);
  } };
  const failed = await execute(planOf([scene]), { proxy: flaky });
  assert.equal(failed.status, 'stopped');
  assert.equal(proxyCalls, 2);
  assert.equal(JSON.parse(readFileSync(join(failed.root, 'summary.json'), 'utf8')).code, 'http_500');
  assert.equal(readdirSync(failed.root).includes('researcher-table.md'), false);
  // 12 output tokens per call: with an 8,200-token limit and the fixed 8,192-token reserve only one call fits.
  const bounded = await execute(planOf([scene], { output: 8200, outputReserve: 8192 }));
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
  assert.doesNotMatch(wiring, /v42HoldVariant|V42_HOLD_H/);
});


// ---- Fix round 1 (audit B5–B7) ----------------------------------------------------------------------------------------------

test('F13: scene ids must be plain unique strings, and the request about to be sent must be the frozen one', async () => {
  const scene = await sceneOf('p3-a');
  // The audit's counterexample: a numeric id and a string id that print the same.
  const numeric = { ...scene, id: 98427711 } as unknown as DScene;
  assert.throws(() => loadPlan(numeric), /plan_scene_id/);
  await assert.rejects(prepareDPlan(planOf([numeric, { ...scene, id: '98427711' }])), /plan_scene_id/);
  assert.throws(() => loadPlan({ ...scene, id: 'has space' }), /plan_scene_id/);
  assert.throws(() => loadPlan({ ...scene, id: '' }), /plan_scene_id/);
  await assert.rejects(prepareDPlan(planOf([scene, { ...scene }])), /plan_scene/);
  // Control: an ordinary string id passes.
  assert.equal((await prepareDPlan(planOf([{ ...scene, id: '98427711' }]))).jobs.length, 6);
  // Send time: swap in a request that no longer matches its frozen hash, or whose scene pins another hash.
  const pinned: DScene = { ...scene, repeats: 1, requestSha256: Object.fromEntries(await Promise.all((['H0', 'H1', 'H2'] as DMethod[]).map(async m =>
    [m, requestSha256((await buildDRequest(scene, m)).messages)]))) };
  const plan = planOf([pinned]);
  const prepared = await prepareDPlan(plan, true);
  const ledger = { calls: () => 0, input: () => 0, output: () => 0, unknown: () => 0 };
  const sent: unknown[] = [];
  const send = async (messages: unknown) => { sent.push(messages); return reply(); };
  const key = JSON.stringify([pinned.id, 'H1']);
  const swapped = { ...prepared, requests: new Map(prepared.requests) };
  swapped.requests.set(key, { ...prepared.requests.get(key)!, messages: prepared.requests.get(JSON.stringify([pinned.id, 'H0']))!.messages });
  await assert.rejects(runDCompare({ plan, prepared: swapped, send, log: () => {}, budget: ledger }), /request_hash/);
  const repinned = { ...prepared, jobs: prepared.jobs.map(j => j.method === 'H2' ? { ...j, scene: { ...j.scene, requestSha256: { ...j.scene.requestSha256, H2: '1'.repeat(64) } } } : j) };
  await assert.rejects(runDCompare({ plan, prepared: repinned, send, log: () => {}, budget: ledger }), /request_hash/);
  // Control: the unchanged frozen run sends all three.
  sent.length = 0;
  assert.equal((await runDCompare({ plan, prepared, send, log: () => {}, budget: ledger })).length, 3);
});

test('F14: a P3 scene needs C\'s own-hold choice that was executed; partner holds and duplicate methods are refused; methods differ only in hold rows', async () => {
  const scene = await sceneOf('p3-a');
  // A partner-requested hold is executed as a hold, but C did not choose it and it is not the AI's.
  const recognition = JSON.parse(scene.saved.recognition);
  recognition.gaps[0].humanLed = 'hold';
  recognition.gaps[0].humanLedQuoteId = recognition.gaps[0].quoteId;
  const human = { ...scene, id: 'p3-human', saved: { ...scene.saved, recognition: JSON.stringify(recognition) } };
  const { actions } = await buildDRequest(human, 'H0');
  assert.ok(actions.includes('hold'), 'the audit\'s counterexample: it is a hold in the executed plan');
  await assert.rejects(prepareDPlan(planOf([human])), /not_hold|human_hold/);
  // Control: the AI's own hold chosen by C passes; a refused hold that became gather does not.
  assert.equal((await prepareDPlan(planOf([scene]))).jobs.length, 6);
  await assert.rejects(prepareDPlan(planOf([{ ...scene, strategy: 'repair-first' }])), /not_hold/);
  assert.throws(() => loadPlan({ ...scene, methods: ['H0', 'H0'] }), /plan_scene/);
  // Methods may differ in the hold row's instruction only.
  const [h0, h1] = await Promise.all((['H0', 'H1'] as DMethod[]).map(m => buildDRequest(scene, m)));
  assert.equal(withoutHoldInstructions(h0.messages, h0), withoutHoldInstructions(h1.messages, h1));
  assert.notEqual(JSON.stringify(h0.messages), JSON.stringify(h1.messages));
  const tampered = h1.messages.map(m => typeof m.content === 'string' && m.content.startsWith('{') && JSON.parse(m.content).課題 !== undefined
    ? { ...m, content: JSON.stringify({ ...JSON.parse(m.content), 課題: '別の課題' }) } : m);
  assert.notEqual(withoutHoldInstructions(h0.messages, h0), withoutHoldInstructions(tampered, h1), 'a difference outside the hold row is caught');
  const otherRow = h1.messages.map(m => {
    if (typeof m.content !== 'string' || !m.content.startsWith('{')) return m;
    const part = JSON.parse(m.content);
    if (!Array.isArray(part.論点への指示)) return m;
    return { ...m, content: JSON.stringify({ ...part, 論点への指示: part.論点への指示.map((row: object) => ({ ...row, 対象: ['別'] })) }) };
  });
  assert.notEqual(withoutHoldInstructions(h0.messages, h0), withoutHoldInstructions(otherRow, h1), 'the hold row\'s other fields are compared too');
});

test('F15: a missing or unusable saved reply is not a normal scene; an intended failure must say so and must happen', async () => {
  const scene = await sceneOf('p3-a');
  const missingC = { ...scene, saved: { ...scene.saved, selection: undefined } };
  const missingB = { ...scene, saved: { ...scene.saved, evaluation: undefined } };
  const emptyA = { ...scene, saved: { ...scene.saved, recognition: '{}' } };
  await assert.rejects(prepareDPlan(planOf([missingC])), /stage_failed:p3-a:selection/);
  await assert.rejects(prepareDPlan(planOf([missingB])), /stage_failed:p3-a:evaluation/);
  await assert.rejects(prepareDPlan(planOf([emptyA])), /stage_failed:p3-a:recognition|no_visual_decision/);
  // A verify scene states the action it expects; an intended failure names the stage and then really must fail.
  const verify = (extra: Partial<DScene>): DScene => ({ ...scene, id: 'verify-a', group: 'verify', methods: ['H0'], repeats: 1, ...extra });
  assert.equal((await prepareDPlan(planOf([verify({ expectActions: ['hold'] })]))).jobs.length, 1);
  await assert.rejects(prepareDPlan(planOf([verify({ expectActions: ['repair_now'] })])), /unexpected_action/);
  assert.throws(() => loadPlan(verify({})), /plan_scene/);
  const intended = verify({ saved: missingC.saved, failureStage: 'selection', expectActions: ['in_progress'] });
  assert.equal((await prepareDPlan(planOf([intended]))).jobs.length, 1);
  await assert.rejects(prepareDPlan(planOf([verify({ failureStage: 'selection', expectActions: ['hold'] })])), /stage_not_failed:verify-a:selection/);
  // The intended failure does not excuse another stage failing.
  await assert.rejects(prepareDPlan(planOf([verify({ saved: { ...missingC.saved, evaluation: undefined }, failureStage: 'selection',
    expectActions: ['in_progress'] })])), /stage_failed:verify-a:evaluation/);
  assert.throws(() => loadPlan({ ...scene, failureStage: 'selection' }), /plan_scene/);
});

const reply = (extra: { usage?: { inputTokens: number | null; outputTokens: number | null }; finishReason?: string | null } = {}) => ({
  text: '模擬', model: D_MODEL, finishReason: 'stop', usage: { inputTokens: 100, outputTokens: 12 }, serviceTier: { requested: 'fast' as const, served: 'fast' }, ...extra });
/** A proxy that returns the mock reply but lets a test change the Nth response. */
function proxyWith(change: (n: number, data: Record<string, unknown>) => Record<string, unknown>) {
  const inner = mockProxy();
  let n = 0;
  const payloads: Record<string, unknown>[] = [];
  const proxy = { ...inner, async participantUsageGeneration(...args: Parameters<typeof inner.participantUsageGeneration>) {
    payloads.push(args[0] as Record<string, unknown>);
    const result = await inner.participantUsageGeneration(...args);
    return { ...result, data: change(++n, result.data as Record<string, unknown>) };
  } };
  return { proxy, payloads };
}

test('F16: the last response is checked too; unknown usage, a cut-off reply or an overshoot ends the run as incomplete', async () => {
  const plan = planOf([await sceneOf('p3-a')]);
  const last = 6;
  const noUsage = await execute(plan, { proxy: proxyWith((n, data) => n === last ? { ...data, usage: undefined } : data).proxy });
  assert.equal(noUsage.status, 'stopped');
  assert.equal(JSON.parse(readFileSync(join(noUsage.root, 'summary.json'), 'utf8')).code, 'unknown_usage');
  assert.equal(readdirSync(noUsage.root).includes('researcher-table.md'), false);
  const cut = await execute(plan, { proxy: proxyWith((n, data) => ({ ...data, choices: [{ ...(data.choices as object[])[0], finish_reason: n === last ? 'length' : 'stop' }] })).proxy });
  assert.equal(cut.status, 'stopped');
  assert.equal(JSON.parse(readFileSync(join(cut.root, 'summary.json'), 'utf8')).code, 'finish_length');
  assert.equal(readdirSync(cut.root).includes('researcher-table.md'), false);
  // The audit's overshoot: a response that reports more output than the whole run may use.
  const over = await execute(planOf([await sceneOf('p3-a')], { output: 8300 }), { proxy: proxyWith((n, data) => ({ ...data,
    usage: { prompt_tokens: 100, completion_tokens: n === 1 ? 9000 : 12 } })).proxy });
  assert.equal(over.status, 'stopped');
  assert.equal(readdirSync(over.root).includes('researcher-table.md'), false);
  // Control: a clean run with the same plan completes and writes the table.
  const clean = await execute(plan);
  assert.equal(clean.status, 'complete');
  assert.equal(readdirSync(clean.root).includes('researcher-table.md'), true);
});

test('F17: the output reserve is one fixed value; below it the run stops without sending, and no call is sent with a smaller cap', async () => {
  const scene = await sceneOf('p3-a');
  // The audit's plan (limit 30, reserve 5) shrank the cap per call. It is not a valid plan any more.
  assert.throws(() => loadPlan(scene, { output: 30, outputReserve: 5 }), /plan_shape/);
  assert.throws(() => loadPlan(scene, { output: 100, outputReserve: 8191 }), /plan_shape/);
  assert.throws(() => loadPlan(scene, { output: 8000, outputReserve: 8192 }), /plan_shape/);
  // Every call of every method carries the same generation settings: none has a cap of its own.
  const calm = proxyWith((_n, data) => data);
  const done = await execute(planOf([scene]), { proxy: calm.proxy });
  assert.equal(done.status, 'complete');
  assert.equal(calm.payloads.length, 6);
  assert.ok(calm.payloads.every(payload => !('max_completion_tokens' in payload)));
  // When the remaining budget is below the reserve the next call is not sent at all (and still carries no cap before that).
  const tight = proxyWith((_n, data) => data);
  const stopped = await execute(planOf([scene], { output: 8200, outputReserve: 8192 }), { proxy: tight.proxy });
  assert.equal(stopped.status, 'stopped');
  assert.equal(tight.payloads.length, 1);
  assert.ok(tight.payloads.every(payload => !('max_completion_tokens' in payload)));
  assert.equal(JSON.parse(readFileSync(join(stopped.root, 'summary.json'), 'utf8')).code, 'output_budget_next');
});

test('F18: calling executeDCompare directly re-reads the plan file and checks its hash like the CLI', async () => {
  const plan = planOf([await sceneOf('p3-a')]);
  const base = join(privateRoot(), 'plan.json');
  writeFileSync(base, JSON.stringify(plan));
  const sha = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
  assert.equal((await execute(plan, { planFile: base, sha })).status, 'complete');
  // A different hash than the file's, a file that was edited after approval, and a plan object that is not the file's.
  await assert.rejects(execute(plan, { planFile: base, sha: '0'.repeat(64) }), /plan_hash/);
  const edited = join(privateRoot(), 'plan.json');
  writeFileSync(edited, JSON.stringify({ ...plan, seed: 8 }));
  await assert.rejects(execute(plan, { planFile: edited, sha }), /plan_hash/);
  const other = join(privateRoot(), 'plan.json');
  const otherText = JSON.stringify({ ...plan, seed: 9 });
  writeFileSync(other, otherText);
  await assert.rejects(execute(plan, { planFile: other, sha: createHash('sha256').update(otherText).digest('hex') }), /plan_mismatch/);
  // Nothing was written for a refused plan beyond the earlier complete run.
  await assert.rejects(execute(plan, { planFile: join(privateRoot(), 'absent.json'), sha }));
});

test('F19: the researcher table shows the public speech only; the raw reply stays in the private record', async () => {
  const plan = planOf([await sceneOf('p3-a')]);
  const { proxy } = proxyWith((n, data) => ({ ...data, choices: [{ message: { content: `まだわからないな。${n}\n##提案 なし\n##提案 ${VALIDATION_SLOTS[0]} 鳥\n##採用 q_1_0_5 ${VALIDATION_SLOTS[1]} 猫` },
    finish_reason: 'stop' }] }));
  const outcome = await execute(plan, { proxy });
  assert.equal(outcome.status, 'complete');
  const table = readFileSync(join(outcome.root, 'researcher-table.md'), 'utf8');
  assert.doesNotMatch(table.replace(/^## R\d\d$/gmu, ''), /##|提案|採用|q_\d+_|s-\d{4}/u);
  assert.match(table, /発話：まだわからないな。\d/u);
  const rows = readFileSync(join(outcome.root, 'results.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.ok(rows.every(row => row.text.includes('##提案') && !row.publicText.includes('##')));
  // A reply that is only private lines is shown as having no public speech, never as the lines themselves.
  assert.match(blindedTable([{ job: { scene: plan.scenes[0], method: 'H0', repeat: 1 }, text: '##提案 なし' }], 7).table, /（公開発話なし）/);
});

function loadPlan(scene: DScene, limits: Partial<DPlan['limits']> = {}) {
  const path = join(privateRoot(), 'plan.json');
  const text = JSON.stringify(planOf([scene], limits));
  writeFileSync(path, text);
  return loadDPlan(path, createHash('sha256').update(text).digest('hex'));
}


// ---- Live preparation: scenes cut from a record, with the AI-side board restored from it ------------------------------------
// Synthetic record only (as in the B real-case tests): real dialogue never enters the repository. The restore_v41 board path is the
// existing restoreBoard (record.ts) and needs a full v42 record; here the scatter_v2 path, which shares the loader, is exercised.
const recOptions = { rotationMode: 'relative_pm90', figureSelection: { bankVersion: 'tangram-bank-v1', mode: 'preset', setId: 'pilot-four-v1',
  selectionSeed: null, figureIds: ['F1', 'F2', 'F3', 'F4'] } };
const recTrial = createTrialV2({ seed: 7, ...recOptions });
const recAnchors = modelView(recTrial).anchors as { id: string }[];
const recTexts = ['どれから話しますか？', '左の図形、先が右に尖ってるよ。', 'こちらでは先が左に尖って見えます。', '回したら同じだった。違うのは向きだけ。',
  'それなら同じ形かもしれませんね。', 'うん、同じだと思う。うん、同じだと思う。'];
const recEvents = recTexts.map((text, i) => ({ id: `event-${i + 1}`, seq: i + 1, turn: i + 1, speaker: i % 2 ? 'human' : 'ai', text, at: '2026-12-18T00:00:00.000Z' }));
const recRecord = { recordId: 'rec-synthetic', seed: 7, options: recOptions, stimulus: trialStimulusV2(recTrial), startedAt: '2026-12-18T00:00:00.000Z', events: recEvents };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** A plan whose scene is cut from the synthetic record at its fourth turn (a human turn). */
async function sourceScene(dir: string, over: Partial<DScene> = {}, boardPinned = true) {
  const recordPath = join(dir, 'record.json');
  const recordText = JSON.stringify(recRecord);
  writeFileSync(recordPath, recordText);
  const sources = { X: { path: recordPath, sha256: sha(recordText), trialIndex: null, recordId: 'rec-synthetic', board: 'scatter_v2' as const } };
  const probe = loadDSources({ sources } as unknown as DPlan);
  const board = probe.get('X')!.board;
  const focus = recAnchors[0].id;
  const turns = recEvents.slice(0, 4).map(e => ({ turn: e.turn, speaker: e.speaker as 'ai' | 'human', text: e.text }));
  const recognition = recognize(focus, turns[3], true);
  recognition.gaps[0].gap = 'undetermined';
  const saved: DScene['saved'] = { recognition: '' };
  const runtime = harness('v41', D_MODEL, board)({
    async decideVisual(request) {
      const raw = request.stage === 'recognition' ? JSON.stringify(recognition) : request.stage === 'evaluation' ? JSON.stringify(evaluate(request.messages))
        : JSON.stringify(select(request.messages, 'hold', undefined, 'v41'));
      saved[request.stage as 'recognition'] = raw;
      return raw;
    },
    async generate() { return 'mock'; },
  });
  await runtime.prepareTurn({ task: '', publicTurns: turns, prior: structuredClone(createTrialMemoryEmpty()), previousAttention: null });
  const scene: DScene = { id: 'from-record', group: 'p3', methods: ['H0', 'H1', 'H2'], strategy: 'bypass-enabled', repeats: 1, source: 'X', cutoff: 4,
    previousAttention: null, prior: createTrialMemoryEmpty(), saved, ...over };
  const boardSha256 = probe.get('X')!.boardSha256;
  const plan: DPlan = { ...planOf([scene]), sources: { X: { ...sources.X, ...(boardPinned && { boardSha256 }) } } };
  return { plan, scene, boardSha256, recordPath };
}
function createTrialMemoryEmpty() {
  return JSON.parse(JSON.stringify({ version: 'v34_memory_v1', issues: [], qa: [], naming: { proposals: [], agreements: [], withdrawals: [] } }));
}

test('a scene cut from a record reads only the turns through its human cutoff, and the restored board is hashed and pinned', async () => {
  const dir = privateRoot();
  const { plan, scene, boardSha256 } = await sourceScene(dir);
  const material = sceneMaterial(scene, loadDSources(plan, true));
  assert.deepEqual(material.publicTurns.map(x => x.text), recTexts.slice(0, 4));
  assert.deepEqual(material.later, recTexts.slice(4));
  assert.equal(material.boardSha256, boardSha256);
  const prepared = await prepareDPlan(plan);
  const [row] = prepared.requests.values();
  assert.equal(row.boardSha256, boardSha256);
  const wire = JSON.stringify(row.messages);
  assert.ok(wire.includes(recTexts[3]));
  assert.ok(!wire.includes(recTexts[4]) && !wire.includes('うん、同じだと思う'), 'nothing after the cutoff');
  assert.doesNotMatch(wire, /from-record|rec-synthetic|record\.json/u);
  // The frozen run needs the pinned request hashes as before; the board pin is checked when present and required when frozen.
  const pinned = { ...plan, scenes: [{ ...scene, requestSha256: Object.fromEntries([...prepared.requests].map(([k, v]) => [JSON.parse(k)[1], v.sha256])) }] };
  assert.equal((await prepareDPlan(pinned, true)).jobs.length, 3);
  const unpinned = await sourceScene(privateRoot(), {}, false);
  assert.throws(() => loadDSources(unpinned.plan, true), /board_hash/);
  assert.equal(loadDSources(unpinned.plan, false).size, 1);
  assert.throws(() => loadDSources({ ...plan, sources: { X: { ...plan.sources!.X, boardSha256: '0'.repeat(64) } } }), /board_hash/);
});

test('a record that changed, a wrong record ID, an AI-turn cutoff and a scene that carries both kinds of turns are all refused', async () => {
  const dir = privateRoot();
  const { plan, scene } = await sourceScene(dir);
  assert.throws(() => loadDSources({ ...plan, sources: { X: { ...plan.sources!.X, sha256: '1'.repeat(64) } } }), /source_hash/);
  assert.throws(() => loadDSources({ ...plan, sources: { X: { ...plan.sources!.X, recordId: 'other' } } }), /record_id/);
  const aiTurn = { ...plan, scenes: [{ ...scene, cutoff: 5 }] };
  await assert.rejects(prepareDPlan(aiTurn), /cutoff/);
  for (const bad of [{ ...scene, publicTurns: [{ turn: 1, speaker: 'human' as const, text: 'x' }] }, { ...scene, source: 'Missing' }, { ...scene, cutoff: undefined }])
    await assert.rejects(prepareDPlan({ ...plan, scenes: [bad] }), /plan_scene/);
  assert.equal(await prepareDPlan({ ...plan, scenes: [scene] }).then(p => p.jobs.length), 3);
});

test('the leak check finds later utterances, names, expectations and record references, and ignores a repeated phrase', async () => {
  const { plan, scene } = await sourceScene(privateRoot());
  const sources = loadDSources(plan);
  const material = sceneMaterial(scene, sources);
  const prefix = material.publicTurns.map(x => x.text);
  const text = (content: string) => [{ role: 'system' as const, content }];
  const check = (content: string, s = scene) => leakFindings(text(content), s, plan, material.later, prefix);
  assert.deepEqual(check('ふつうの要求。' + prefix[3]), []);
  assert.deepEqual(check('x ' + recTexts[4]), ['later_utterance']);
  assert.ok(check('名前 from-record').includes('scene_id'));
  assert.ok(check('方式 H1 の指示').includes('method_name'));
  assert.deepEqual(check('H10は別の語'), [], 'a longer token is not a method name');
  assert.ok(check('rec-synthetic').includes('record_reference'));
  assert.ok(check('{"expectActions":["hold"]}').includes('expectation_or_scoring'));
  assert.ok(check('採点').includes('expectation_or_scoring'));
  // A phrase that is also said before the cutoff is not a leak even if it is said again later.
  const repeated = { ...scene, cutoff: 4 };
  assert.deepEqual(leakFindings(text(prefix[1]), repeated, plan, [prefix[1]], prefix), []);
  // Image data is not text: the base64 body is never searched for names.
  const image = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'ok' }, { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,AH1H0H2' } }] }];
  assert.deepEqual(leakFindings(image, scene, plan, material.later, prefix), []);
});

test('the request is refused before any call when a later utterance of the record would reach D', async () => {
  // The later phrase is put into the scene's saved A reply, so it travels into D as the recognized view.
  const { plan, scene } = await sourceScene(privateRoot());
  const recognition = JSON.parse(scene.saved.recognition);
  recognition.gaps[0].partnerView = recTexts[4];
  await assert.rejects(prepareDPlan({ ...plan, scenes: [{ ...scene, saved: { ...scene.saved, recognition: JSON.stringify(recognition) } }] }), /leak:from-record:H0:later_utterance/);
  assert.equal((await prepareDPlan(plan)).jobs.length, 3);
});

test('the input estimate and the per-request board hash are reported, and a source scene runs through the dry run with a blinded table', async () => {
  const dir = privateRoot();
  const { plan, boardSha256 } = await sourceScene(dir);
  const prepared = await prepareDPlan(plan);
  const estimate = estimateInput(prepared);
  assert.equal(estimate.calls, 3);
  assert.ok(estimate.tokensLow > 0 && estimate.tokensHigh >= estimate.tokensLow && estimate.longestTextChars > 0);
  assert.ok([...prepared.requests.values()].every(r => r.boardSha256 === boardSha256 && r.imageChars > 0 && r.textChars < r.chars));
  const text = JSON.stringify(plan);
  const planPath = join(dir, 'plan.json');
  writeFileSync(planPath, text);
  const outcome = await quiet(() => executeDCompare({ mode: 'dry-run', plan, planPath, planSha256: sha(text), privateRoot: privateRoot(), directory: 'd-dry-20261219-200000' }));
  assert.equal(outcome.status, 'complete');
  const table = readFileSync(join(outcome.root, 'researcher-table.md'), 'utf8');
  assert.match(table, /回したら同じだった/);
  assert.doesNotMatch(table, /from-record|H0|H1|H2/u);
  const requests = JSON.parse(readFileSync(join(outcome.root, 'requests.jsonl'), 'utf8').trim());
  assert.ok(requests.jobs.every((j: { boardSha256: string }) => j.boardSha256 === boardSha256));
  assert.equal(requests.estimate.calls, 3);
});

// E2 (audit R5, long P3 scene). Since v42 sends everything in full, a real scene's material is split into path-addressed
// fragments, and where a fragment ends depends on the text length. The methods may still differ only in the hold rows'
// instruction text, and the check is not weakened: it compares the rebuilt material, and a difference elsewhere still stops.
test('E2: a long scene split into fragments is compared after it is rebuilt; only the hold instruction may differ', async () => {
  const scene = await record('p3-long', 'hold', 'ordinary-question', 26);
  const [h0, h1, h2] = await Promise.all((['H0', 'H1', 'H2'] as DMethod[]).map(m => buildDRequest(scene, m)));
  const fragments = (messages: readonly { role: string; content: unknown }[]) => messages.filter(m => m.role === 'system' && String(m.content).startsWith('{"path"')).length;
  assert.ok(fragments(h0.messages) > 1, 'the material is split into fragments');
  assert.equal(h0.messages.length > 4, true);
  assert.equal(withoutIssueInstructions(h0.messages), withoutIssueInstructions(h1.messages));
  assert.equal(withoutIssueInstructions(h0.messages), withoutIssueInstructions(h2.messages));
  const hold = { holdRows: [0], arrivalHold: null } as const;
  assert.equal(withoutHoldInstructions(h0.messages, hold), withoutHoldInstructions(h1.messages, hold));
  assert.equal(withoutHoldInstructions(h0.messages, hold), withoutHoldInstructions(h2.messages, hold));
  assert.notEqual(requestSha256(h0.messages), requestSha256(h1.messages));
  // Not weakened: a method that changed anything besides the hold instruction would differ. Here the history text differs.
  const altered = h1.messages.map(m => typeof m.content === 'string' && m.content.startsWith('{"path"') && m.content.includes('前置きの発話3')
    ? { ...m, content: m.content.replace('前置きの発話3', '前置きの発話X') } : m);
  assert.notEqual(withoutHoldInstructions(h0.messages, hold), withoutHoldInstructions(altered, hold));
  // The whole plan prepares (it stopped at methods_differ before), and a dry run completes.
  const prepared = await prepareDPlan(planOf([scene]), false);
  assert.equal(prepared.jobs.length, 6);
  assert.equal((await execute(planOf([scene]))).status, 'complete');
});

// #31746. These tests use synthetic turns and the published instructions. No private dialogue or archive is needed in CI.
const exchange = (turn: number, text: string) => [{ turn, speaker: 'human' as const, text },
  { turn: turn + 1, speaker: 'ai' as const, text: '応答の例' }];

test('the H0 screen covers both sides of a cutoff, both speakers, and the earlier and current replies', () => {
  const turns = [...exchange(1, '右端に三角がある'), ...exchange(3, 'じゃあ多分それかな？'),
    { turn: 5, speaker: 'ai' as const, text: '鳥かぁ うーん' }, { turn: 6, speaker: 'ai' as const, text: 'くちばしか、 なるほど！' }];
  assert.deepEqual(h0Overlaps(turns), [{ turn: 3, speaker: 'human', match: 'exact' },
    { turn: 5, speaker: 'ai', match: 'exact' }, { turn: 6, speaker: 'ai', match: 'normalized' }]);
  const screen = h0Candidates('R', turns, []);
  assert.ok(screen.candidates.every(r => r.excluded.includes('record_overlap')));
  assert.deepEqual(h0Overlaps(exchange(1, 'じゃあ　多分それかな。')).map(r => r.match), ['normalized']);
  const clean = exchange(1, '上側に小さい丸が見える');
  assert.ok(h0Candidates('N', clean, []).candidates[0].excluded.includes('source'));
  assert.ok(h0Candidates('R', clean, [1]).candidates[0].excluded.includes('previous_scene'));
  assert.ok(h0Candidates('H', exchange(1, 'じゃあ多分それかも'), []).candidates[0].excluded.includes('near_example'));
  assert.ok(h0Candidates('R', exchange(1, 'その図形だと思う'), []).candidates[0].excluded.includes('confirmation_only'));
});

test('the predeclared ranking keeps records distinct when possible and never skips an earlier unreviewed row', () => {
  const r = h0Candidates('R', [...exchange(1, '右の先から下に伸びている'), ...exchange(3, '両端が丸くなっている')], []).candidates;
  const h = h0Candidates('H', exchange(1, '左の端から上に伸びている'), []).candidates;
  const review = { 'R:1': 'include', 'R:3': 'include', 'H:1': 'include' };
  assert.equal(new Set(chooseH0([...r, ...h], review).map(x => x.source)).size, 2);
  assert.deepEqual(chooseH0([...h, ...r], { ...review, 'H:1': 'excluded' }), r);
  assert.throws(() => chooseH0(r, {}), /review_missing/);
});

test('the earlier D is accepted only as part of a pinned pair and only the stated instruction changes reconstruct H0', async () => {
  const scene = await sceneOf('p3-compare');
  const pair: DScene = { ...scene, methods: ['H0-before', 'H0'], repeats: 3 };
  assert.throws(() => validateDPlan(planOf([pair])), /plan_scene/);
  const plan: DPlan = { ...planOf([pair]), seed: H0_SEED, sources: {},
    h0Pair: { phase: 'first', before: H0_BEFORE, rules: H0_RULES, protocol: H0_PROTOCOL } };
  assert.throws(() => validateDPlan(plan), /pair_scenes/);
  assert.throws(() => validateDPlan({ ...plan, seed: 1 }), /pair_shape/);
  await assert.rejects(buildDRequest(scene, 'H0-before'), /pair_required/);
  const current = (await buildDRequest(scene, 'H0')).messages;
  const line = V42_D_FUNCTION_LINES[2];
  const oldLine = line + '「作業の主導」は今の作業を誰が進めているかの認定です。「移行の依頼」の依頼者と、任された後に作業を進める人は別です。「作業の主導」に「移譲」がある場合、相手は次の作業の選択を任せており、次の作業と次の応答はAIが主導します（「認定」は任される前の作業の主導者のままです）。「離れる論点」は相手が明示的に離れるよう求めた範囲で、それ以外の論点を手放す求めではありません。';
  const old = current.map((m, i) => {
    if (typeof m.content !== 'string') return m;
    if (i === 0) return { ...m, content: m.content.replace(line, oldLine) };
    if (i === current.length - 1) return { ...m, content: m.content.replace('私用行「##見送り', '見送る場合は理由の説明は不要です。私用行「##見送り') };
    if (i !== current.length - 2) return m;
    const part = JSON.parse(m.content);
    part.論点への指示[0].指示 = part.論点への指示[0].指示.replace(V42_HOLD_H0, previousH0);
    return { ...m, content: JSON.stringify(part) };
  });
  assert.equal(isDRequest(old), false);
  assert.equal(isDRequest(old, 'H0-before'), true);
  assert.equal(isDRequest(current, 'H0-before'), false);
  assert.deepEqual(updateBefore(old, '', 'p3'), current);
  const changed = old.map((m, i) => i !== old.length - 2 ? m : { ...m, content: JSON.stringify({
    ...JSON.parse(m.content as string), 課題: '別の課題' }) });
  assert.notDeepEqual(updateBefore(changed, '', 'p3'), current);
  assert.throws(() => updateBefore(current, '', 'p3'), /pair_common/);
});

function syntheticPairs(delta: number[], repeats: 3 | 5) {
  const hashes = new Map<string, string>();
  const rows: H0Result[] = [];
  for (const [i, difference] of delta.entries()) for (let repeat = 1; repeat <= repeats; repeat++) {
    const scene = 'hidden-' + i;
    for (const method of ['H0-before', 'H0']) {
      const key = JSON.stringify([scene, method]);
      const sha = createHash('sha256').update(key).digest('hex');
      hashes.set(key, sha);
      const length = 4 + (method === 'H0' ? repeat === 1 ? -difference : difference : 0);
      rows.push({ scene, method, repeat, requestSha256: sha, publicText: publicSpeech('字'.repeat(length) + '\n##提案 なし') });
    }
  }
  return { rows, hashes };
}

test('paired measures count public code points and punctuation and extend all scenes once only when the rule applies', () => {
  assert.deepEqual(countSpeech('  𠮷！\n次?？  '), { characters: 6, sentences: 2, questionMarks: 1, empty: false });
  assert.deepEqual(countSpeech(publicSpeech('##見送り q_1_0_3')), { characters: 0, sentences: 0, questionMarks: 0, empty: true });
  for (const [delta, unclear] of [
    [[1, 1, 1, -1], false], [[-1, -1, -1, 0], false], [[1, 1, -1, -1], true], [[0, 0, 0, 0], true],
  ] as const) {
    for (const n of [3, 5] as const) {
      const { rows, hashes } = syntheticPairs([...delta], n);
      const stats = measureH0(h0Pairs(rows.reverse(), hashes, n));
      assert.deepEqual(stats.scenes.map(s => s.medianDifference.characters), delta);
      assert.equal(stats.unclear, unclear);
      assert.equal(stats.addTwoPairsPerScene, n === 3 && unclear);
    }
  }
});

test('blind H0 pairs keep only the last three public turns, omit the key and reject a missing, repeated or different request', () => {
  const { rows, hashes } = syntheticPairs([1, 0, -1, 0], 3);
  const pairs = h0Pairs(rows, hashes, 3);
  const turns = () => [...exchange(1, '表示範囲の外'), ...exchange(3, '末尾の発話')];
  const { key, table } = blindH0(pairs, turns);
  assert.equal(key.length, 12);
  assert.equal(table.match(/末尾の発話/gu)?.length, 12);
  assert.doesNotMatch(table, /表示範囲の外|H0|hidden-|私用|##提案|sha256|repeat/);
  assert.deepEqual(blindH0([...pairs].reverse(), turns), { key, table });
  assert.deepEqual(new Set(key.map(k => k.left)), new Set(['H0', 'H0-before']));
  assert.throws(() => h0Pairs(rows.slice(1), hashes, 3), /pair_results/);
  assert.throws(() => h0Pairs([...rows.slice(1), rows[1]], hashes, 3), /pair_results/);
  assert.throws(() => h0Pairs([{ ...rows[0], requestSha256: 'changed' }, ...rows.slice(1)], hashes, 3), /pair_results/);
});
