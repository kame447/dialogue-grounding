import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInteractiveSession, prepareBoard, projectPublic } from '../dialogue-model/runtime/diagnostics/v40-longrun/session.ts';
import { createActorServer, defaultPlan, validatePlan } from '../dialogue-model/runtime/diagnostics/v40-longrun/server.ts';
import { actorCommand } from '../dialogue-model/runtime/diagnostics/v40-longrun/actor.ts';
import { createValidationTransport } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/transport.ts';

const model = 'gpt-6.1-terra';
test('plan pairs share seeds but conditions remain researcher-owned, and all default boards have six different relative views', () => {
  const plan = validatePlan(defaultPlan());
  assert.equal(plan.length, 10);
  for (const label of new Set(plan.map(s => s.caseLabel))) {
    const pair = plan.filter(s => s.caseLabel === label);
    assert.equal(pair.length, 2); assert.equal(pair[0].seed, pair[1].seed);
    assert.notEqual(pair[0].strategy, pair[1].strategy);
    const { trial, own, scene } = prepareBoard(pair[0].seed);
    assert.equal(scene.shapes.length, 6); assert.equal(own.ownAnchors.length, 6);
    assert.notDeepEqual(trial.human.png, trial.ai.png);
  }
  assert.throws(() => validatePlan([{ ...plan[0], extra: 'actor must not choose this' }]));
  assert.throws(() => validatePlan([plan[0], plan[0]]));
});

test('public projection drops completed scores, opposite-side information, seed and condition', () => {
  const view = projectPublic('f'.repeat(32), '/actor/board.png', {
    scene: { width: 1200, height: 800, shapes: [{ id: 's-a001', centroid: { x: 10, y: 20 }, figureId: 'F1', rotation: 90 }] },
    events: [{ seq: 1, speaker: 'ai', text: 'こんにちは', strategy: 'PRIVATE_CONDITION', trace: 'PRIVATE_TRACE' }],
    submitted: true, result: { success: true, figures: ['PRIVATE_ORACLE'] }, aiStatus: 'idle',
    seed: 123, trialId: 'SEED_DERIVED_ID', ownLedger: { 's-b001': 'PRIVATE_NAME' }, aiImage: 'PRIVATE_IMAGE', strategy: 'PRIVATE_CONDITION',
  });
  assert.deepEqual(Object.keys(view).sort(), ['events', 'figures', 'height', 'imagePath', 'session', 'status', 'width']);
  assert.equal(view.status, 'submitted');
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE_|SEED_DERIVED|figureId|rotation|result|seed|strategy|ownLedger|s-b001/);
});

test('actual v40 task, queue, cold restore and final submission stay independent and scores never reach the actor', { timeout: 60_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'v40-longrun-'));
  const sessionsToStop: { stop(): void }[] = [];
  let serverToStop: ReturnType<typeof createActorServer> | undefined;
  t.after(() => {
    for (const s of sessionsToStop) s.stop();
    serverToStop?.closeAllConnections(); serverToStop?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const wire: { phase: string; body: string }[] = [];
  const replies = new Map<string, string>();
  const api = createValidationTransport({ expectedModel: model, maxCalls: 26, proxy: {
    async participantUsagePolicyV3() { return { schemaVersion: 'participant_model_pin_v3', terraModelId: model }; },
    async participantUsageGeneration(payload: any, _expected, tier: any) {
      const messages = payload.messages as any[], phase = tier.phase as string;
      wire.push({ phase, body: JSON.stringify(messages) });
      let text: string;
      const materials = messages.flatMap(m => typeof m.content === 'string' && m.content.startsWith('{') ? [JSON.parse(m.content)] : []);
      if (phase === 'local_extraction') {
        const material = materials.find(m => m.ownFigures);
        const quote = material.currentHuman.at(-1);
        const name = quote.text.match(/「([^」]+)」/u)[1];
        const index = Number(name.at(-1)) - 1, figureId = material.ownFigures[index].id;
        const family = name.slice(0, 2);
        assert.doesNotMatch(JSON.stringify(material), family === '甲名' ? /乙名/u : /甲名/u);
        replies.set(family, `うん、「${name}」にしよう。\n##採用 ${quote.id} ${figureId} ${name}`);
        text = JSON.stringify({ target: { figures: [figureId], center: figureId, comparisonFigures: [] },
          references: [{ quoteId: quote.id, role: 'target', figures: [figureId] }],
          observations: [{ figureId, shapeFacts: ['角がある'], uncertain: [] }], replies: [],
          naming: [{ kind: 'propose', quoteId: quote.id, name, figureId, priorQuoteId: null,
            handling: 'adopt', mode: 'full', correctReferent: false }], proposeNamesFor: [], gaps: [],
          movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null }, close: 'continue' });
      } else if (phase === 'generation') {
        const json = JSON.stringify(messages);
        text = replies.get(json.includes('甲名') ? '甲名' : '乙名')!;
      } else {
        assert.equal(phase, 'final_submission');
        const material = materials.find(m => m.ownLedger);
        assert.ok(material);
        assert.doesNotMatch(JSON.stringify(messages), /humanSubmission|scoring|"key"|matchedCount/);
        text = JSON.stringify(Object.fromEntries(Object.entries(material.ownLedger).map(([id, v]: [string, any]) => [id, v.name])));
      }
      return { status: 200, data: { model, usage: { prompt_tokens: 2, completion_tokens: 1 },
        serviceTier: { requested: 'fast', served: 'priority' }, choices: [{ message: { content: text }, finish_reason: 'stop' }] } };
    },
  } });
  const seed = 40121501;
  const make = (strategy: 'repair-first' | 'bypass-enabled') => createInteractiveSession({ caseLabel: 'pair-test', seed, strategy },
    { model, complete: api.complete }, directory, { observationReadAt: '2026-12-15T00:00:00.000Z' });
  const a = await make('repair-first'), b = await make('bypass-enabled');
  sessionsToStop.push(a, b);
  assert.equal(api.calls, 0, 'initial observation uses the existing static bundle');
  assert.notEqual(a.session, b.session);
  assert.deepEqual(readFileSync(a.view().imagePath), readFileSync(b.view().imagePath));
  const before = a.view();
  for (let i = 1; i <= 6; i++) {
    const av = await a.step(`これは「甲名${i}」でどう？`, 'a-' + i);
    const bv = await b.step(`これは「乙名${i}」でどう？`, 'b-' + i);
    assert.equal(av.status, 'dialogue', readFileSync(join(a.privateDir, 'diagnostics.json'), 'utf8'));
    assert.equal(bv.status, 'dialogue', readFileSync(join(b.privateDir, 'diagnostics.json'), 'utf8'));
    assert.doesNotMatch(JSON.stringify(av), /乙名/u); assert.doesNotMatch(JSON.stringify(bv), /甲名/u);
    assert.match(av.events.at(-1)!.text, new RegExp('甲名' + i));
    assert.doesNotMatch(av.events.at(-1)!.text, /##/);
  }
  assert.equal(before.events.length, 1, 'returned views are snapshots');
  assert.equal(api.calls, 24);
  await a.step('これは「甲名6」でどう？', 'a-6');
  assert.equal(api.calls, 24, 'a duplicate delivery does not run the same turn again');
  const board = prepareBoard(seed);
  const finalFor = (prefix: string) => Object.fromEntries(Object.entries(board.trial.key.human).map(([humanId, bankId]) => {
    const index = board.own.ownAnchors.findIndex((anchor: any) => board.trial.key.ai[anchor.id] === bankId);
    return [humanId, prefix + (index + 1)];
  }));
  const wrong = finalFor('乙名'), ids = Object.keys(wrong);
  [wrong[ids[0]], wrong[ids[1]]] = [wrong[ids[1]], wrong[ids[0]]];
  const server = createActorServer(new Map([[a.session, a], [b.session, b]]));
  serverToStop = server;
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/session/`;
  const configPath = join(a.humanDir, 'connection.json'), textPath = join(a.humanDir, 'message.txt');
  writeFileSync(configPath, JSON.stringify({ endpoint: endpoint + a.session, imagePath: a.view().imagePath }));
  writeFileSync(textPath, 'これは「甲名6」でどう？');
  const cliView = await actorCommand(['--config', configPath, 'view']);
  assert.equal(cliView.status, 200); assert.deepEqual(cliView.data, a.view());
  const cliRepeat = await actorCommand(['--config', configPath, 'step', '--text-file', textPath, '--client-id', 'a-6']);
  assert.equal(cliRepeat.status, 200); assert.equal(api.calls, 24);
  const submit = (session: string, names: unknown) => fetch(endpoint + session + '/submit', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-V40-Actor': '1' },
    body: JSON.stringify({ names, done: true, reason: 'declared_complete' }) });
  assert.equal((await submit(a.session, { wrong_id: 'not a complete input' })).status, 400);
  assert.equal(a.view().status, 'dialogue', 'an invalid submission format remains editable');
  assert.equal(api.calls, 24);
  for (const [session, names] of [[a.session, finalFor('甲名')], [b.session, wrong]] as const) {
    const response = await submit(session, names), body = await response.json();
    assert.equal(response.status, 200); assert.equal(body.status, 'submitted');
    assert.doesNotMatch(JSON.stringify(body), /matchedCount|success|provisional|aiSubmission|humanSubmission|strategy|seed|"key"/);
  }
  const recordA = JSON.parse(readFileSync(join(a.privateDir, 'record.json'), 'utf8'));
  const recordB = JSON.parse(readFileSync(join(b.privateDir, 'record.json'), 'utf8'));
  assert.equal(recordA.status, 'completed'); assert.equal(recordB.status, 'completed');
  assert.deepEqual(recordA.queueState.privateState.observationMemo, recordB.queueState.privateState.observationMemo);
  assert.equal(recordA.scoring.result.success, true); assert.equal(recordB.scoring.result.success, false);
  assert.equal(recordA.scoring.result.matchedCount, 6); assert.equal(recordB.scoring.result.matchedCount, 4);
  for (const s of [a, b]) {
    const diagnostic = JSON.parse(readFileSync(join(s.privateDir, 'diagnostics.json'), 'utf8'));
    assert.equal(diagnostic.observationLoads, 1); assert.equal(diagnostic.restorationChecks, 6);
    assert.deepEqual(diagnostic.stageCounts, { recognition: 6, generation: 6, final_submission: 1 });
    assert.equal(diagnostic.turns.every((turn: any) => turn.published && turn.error === null), true);
  }
  assert.equal(api.calls, 26);
  assert.equal(wire.filter(c => c.phase === 'final_submission').length, 2);
  assert.equal(wire.some(c => c.body.includes(board.trial.human.png.toString('base64'))), false);
  await assert.rejects(api.complete({ messages: [{ role: 'user', content: 'unused' }] }, { phase: 'visual_decision' }), { code: 'budget' });
  assert.equal(api.calls, 26, 'the shared cap includes vision, generation and final submission in both sessions');
  const injection = await fetch(endpoint + a.session + '/step', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-V40-Actor': '1' },
    body: JSON.stringify({ text: 'unused', clientId: 'unused', strategy: 'bypass-enabled' }) });
  assert.equal(injection.status, 400);
});
