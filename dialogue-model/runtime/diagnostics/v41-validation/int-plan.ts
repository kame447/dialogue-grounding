// No live mode or remote binding. Execute from the reviewed checkout with a new physical private directory:
// node dialogue-model/runtime/diagnostics/v41-validation/int-plan.ts --agreed <agreed-20261216-1608.md> --out <0700 directory>
// On 2fd07b57 only, --preview-point allows a labelled rehearsal of B/C with incomplete fixtures.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createValidationTransport, type CallRecord } from '../v40-vision-validation/transport.ts';
import { agreedSha256, audit, readAgreed, type Capture } from './audit.ts';
import { requestSha256, type DScene } from './d-compare.ts';
import { capturePair, mockModel } from './mock-worker.ts';
import { expectedV41Calls, v41CallOptions } from './pair.ts';
import { privateSamples, probes } from './scenes.ts';
import { restoredDialogue } from './int-restore.ts';
import { checkExamples, dUnitScenes, freezeDUnits, singleStages } from './int-units.ts';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const arms = ['bypass-enabled', 'repair-first'] as const;
type Stage = Capture['stage'] | 'final_submission';
type Row = {
  group: 'A' | 'B' | 'C' | 'D' | 'pair' | 'v40' | 'restore';
  scene: string; stage: Stage; condition: typeof arms[number] | null;
  repeats: number; dependsOnReply: boolean; messages: Capture['messages'];
};

// Exercise the same argument serialization, tier selection and usage ledger as run-live.ts without loading Wrangler.
async function rehearse(rows: Row[]) {
  const counts: Record<string, number> = {};
  const log: CallRecord[] = [];
  const api = createValidationTransport({ expectedModel: mockModel, record: r => log.push(r),
    maxCalls: rows.reduce((n, row) => n + row.repeats, 0),
    proxy: {
      async participantUsagePolicyV3() { throw Error('unexpected_policy'); },
      async participantUsageGeneration(payload, model, tier) {
        assert.equal(model, mockModel);
        assert.equal((payload as { purpose: string }).purpose, 'dialogue_turn');
        const requested = (tier as { phase: string }).phase === 'final_submission' ? null : 'fast';
        return { status: 200, data: { model, choices: [{ message: { content: '模擬応答' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1 }, serviceTier: { requested, served: requested ?? 'default' } } };
      },
    },
  });
  const entries = [];
  for (const { messages, ...row } of rows) {
    const { stage, group, repeats } = row;
    const options = stage === 'final_submission' ? { phase: stage, transportPhase: stage } :
      { ...v41CallOptions(stage, 120_000), stage: stage === 'generation' ? undefined : stage };
    const wire = JSON.stringify({ purpose: 'dialogue_turn', messages });
    const rpcSha256 = sha256(wire);
    for (let i = 0; i < repeats; i++) {
      const reply = await api.complete({ messages }, options);
      assert.equal(reply.serviceTier.requested, stage === 'final_submission' ? null : 'fast');
      assert.equal(log.at(-2)?.event, 'start');
      assert.equal(log.at(-1)?.event, 'settle');
      assert.equal(log.at(-1)?.requestSha256, rpcSha256);
      assert.equal(log.at(-1)?.stage, stage);
      counts[group] = (counts[group] ?? 0) + 1;
    }
    entries.push({ ...row, transportPhase: options.transportPhase, bytes: Buffer.byteLength(wire),
      images: log.at(-1)!.imageCount, messagesSha256: requestSha256(messages), rpcSha256 });
  }
  await api.flush();
  assert.equal(api.stopped, null);
  return { counts, mockCalls: api.calls, realCalls: 0, entries };
}

export async function dryRun(samples: Parameters<typeof probes>[0], allowPreview = false, agreed?: string[]) {
  const { a, b, c, previews } = singleStages(allowPreview);
  const rows: Row[] = [];
  const drift: { scene: string; stage: string; rows: unknown[] }[] = [];
  function inspect(scene: string, request: Capture) {
    if (!agreed) return;
    const report = audit(agreed, request);
    if (!report.pass) drift.push({ scene, stage: request.stage, rows: report.rows.filter(r => !r.pass) });
  }
  for (const [group, unit] of [['A', a], ['B', b], ['C', c]] as const) {
    for (const { c: { id, repeats }, request: { stage, messages } } of unit) {
      inspect(id, { stage, messages, actions: [] });
      rows.push({ group, scene: id, condition: null, stage, messages, repeats, dependsOnReply: false });
    }
  }

  const units: DScene[] = [];
  const cases = probes(samples, 'v41');
  assert.equal(cases.length, 24);
  for (const probe of cases) {
    const { scene, mockAction } = probe;
    checkExamples(scene.publicTurns);
    const pair = await capturePair(scene, mockAction, 'v41');
    const [left, right] = pair.result.conditions;
    assert.ok(pair.result.pass, scene.id);
    assert.deepEqual(left.decisionRequests, right.decisionRequests);
    assert.equal(pair.captures.length, expectedV41Calls(scene.expected));
    assert.deepEqual(pair.captures.slice(-2).map(c => c.stage), ['generation', 'generation']);
    let generation = 0;
    for (const capture of pair.captures) {
      inspect(scene.id, capture);
      const { messages, stage } = capture;
      rows.push({ group: 'pair', scene: scene.id, stage, messages, repeats: 3,
        condition: stage === 'generation' ? arms[generation++] : null, dependsOnReply: stage !== 'recognition' });
    }
    units.push(...dUnitScenes(probe, pair));
  }

  const { plan: dPlan, requests } = await freezeDUnits(units);
  for (const unit of dPlan.scenes) {
    const request = requests.get(JSON.stringify([unit.id, 'H0']))!;
    rows.push({ group: 'D', scene: unit.id, stage: 'generation', messages: request.messages, condition: unit.strategy,
      repeats: unit.repeats, dependsOnReply: false });
  }

  // Same dialogue families on the previous profile. No old model replies are treated as integrated evidence.
  for (const { scene, mockAction } of probes(samples, 'v40')) {
    if (!['ordinary-question', 'explicit-disagreement', 'p4-opportunity'].includes(scene.id)) continue;
    const { captures, result } = await capturePair(scene, mockAction, 'v40');
    assert.ok(result.pass);
    let generation = 0;
    for (const { messages, stage } of captures) rows.push({ group: 'v40', scene: scene.id, stage, messages, repeats: 1,
      condition: stage === 'generation' ? arms[generation++] : null, dependsOnReply: stage !== 'recognition' });
  }

  // The two runs can diverge after D publishes. Reusing a decision across different public histories is invalid.
  for (const condition of arms) {
    const calls = await restoredDialogue(condition);
    for (const [i, { stage, messages }] of calls.entries()) rows.push({ group: 'restore',
      scene: 'v41-int-restore-' + (i < 2 ? 'name' : i === 6 ? 'submit' : 'gap'), condition, stage, messages,
      repeats: 1, dependsOnReply: i > 0 });
  }
  const ledger = await rehearse(rows);
  const requestsText = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  const dPlanText = JSON.stringify(dPlan) + '\n';
  const summary = { mode: 'offline', model: mockModel, ...ledger, previews, agreedSha256: agreed ? agreedSha256 : null,
    audit: agreed ? { drift, passed: !drift.length } : null, requestsSha256: sha256(requestsText), dPlanSha256: sha256(dPlanText) };
  return { summary, requestsText, dPlanText };
}

async function main(args: string[]) {
  const [sourceFlag, source, outFlag, out, extra] = args;
  if (args.length !== 4 && !(args.length === 5 && extra === '--preview-point') ||
      sourceFlag !== '--agreed' || outFlag !== '--out') throw Error('offline_options');
  const repo = resolve(import.meta.dirname, '../../../..');
  const names = ['requests.jsonl', 'd-unit.json', 'plan.json'];
  const st = statSync(out);
  if (realpathSync(out) !== out || !st.isDirectory() || st.mode & 0o077 || out === repo || out.startsWith(repo + '/') ||
      names.some(f => existsSync(join(out, f)))) throw Error('private_directory');
  const git = (...args: string[]) => execFileSync('git', ['--no-optional-locks', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const commit = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}'), dirty = !!git('status', '--porcelain');
  const { summary, requestsText, dPlanText } = await dryRun(privateSamples(), !!extra, readAgreed(source));
  const plan = JSON.stringify({ commit, tree, dirty, node: process.version, ...summary }, null, 2) + '\n';
  for (const [i, text] of [requestsText, dPlanText, plan].entries())
    writeFileSync(join(out, names[i]), text, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ commit, tree, dirty, planSha256: sha256(plan), dPlanSha256: summary.dPlanSha256,
    requestsSha256: summary.requestsSha256, previews: summary.previews.length, auditDrift: summary.audit!.drift.length,
    counts: summary.counts, mockCalls: summary.mockCalls, realCalls: summary.realCalls }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main(process.argv.slice(2));
