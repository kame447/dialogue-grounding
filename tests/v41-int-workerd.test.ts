import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Lab, Participant } from './support/v39-workerd/run.ts';
import { digest, installUpstream, name, point, type Scenario } from './support/v41-int/upstream.ts';
import { V41_PARTICIPANT_PROFILE as profile } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { validateV41Record } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { createTrialV2 } from '../dialogue-model/runtime/stimuli/scatter-v2.mjs';

// Lab's directory-backed boot serves current sources, including unbuilt static HTML. No dist or Git checkout is needed.
async function setup(dir: string) {
  const root = resolve(import.meta.dirname, '..');
  const workers = join(dir, 'base/workers');
  const app = join(workers, 'tangram-experiment');
  await mkdir(app, { recursive: true });
  await symlink(join(root, 'workers/tangram-experiment/src'), join(app, 'src'));
  await symlink(join(root, 'workers/research-ai-proxy'), join(workers, 'research-ai-proxy'));
  await symlink(join(root, 'dialogue-model/runtime/web'), join(app, 'dist'));
}

async function configure(lab: Lab) {
  const form = new URLSearchParams({ expectedRevision: '0', seedPolicy: 'shared', figureSetPolicy: 'shared',
    referenceMemory: 'on', rotationMode: 'relative_90_180_270', betweenTrials: 'questionnaire_required',
    receptionNumberFormat: 'daily_seq3', figureMode: 'seeded_random', figureCount: '3', selectionSeed: '41' });
  form.append('orders', 'rf-be');
  form.append('orders', 'be-rf');
  assert.equal((await lab.admin('/admin/reception-settings/protocol', form)).status, 303);
  await lab.select(profile);
}

async function restored(p: Participant) {
  const { updatedAt, ...before } = await p.export();
  const posts = p.lab.upstream.posts.length;
  await p.lab.boot('base'); // dispose workerd, keep the SQLite-backed Durable Objects
  const state = await p.state();
  assert.equal(state.trial.sessionId, p.record);
  assert.equal(state.trial.aiStatus, 'idle');
  const { updatedAt: restoredAt, ...after } = await p.export();
  assert.equal(digest(JSON.stringify(after)), digest(JSON.stringify(before)), 'cold restore changed the saved record');
  assert.ok(Date.parse(restoredAt) >= Date.parse(updatedAt));
  assert.equal(p.lab.upstream.posts.length, posts);
}

async function committed(p: Participant, index: number) {
  const deadline = Date.now() + 45_000;
  do {
    const { trial } = await p.state();
    if (trial.aiStatus === 'idle' && !trial.replyPending && trial.events.length === 2 * index + 3) {
      const record = await p.export();
      if (record.events.length === trial.events.length && record.jevTraces.at(-1)?.status === 'committed') return record;
    }
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail('v41 turn did not commit: ' + index);
}

async function play(p: Participant, scenario: Scenario, index: number) {
  await p.start(index);
  const initial = await p.export();
  const plan = initial.assignment.source.plan;
  assert.equal(initial.options.profileSha256, plan.v41Pin.profileSha256);
  const [first, second] = plan.trials;
  assert.equal(first.seed, second.seed);
  assert.deepEqual(first.figureSelection, second.figureSelection);
  const repair = initial.strategy === 'repair-first';
  const { slots, receipts, steps, evaluations } = installUpstream(p.lab, createTrialV2(plan.trials[index]), scenario, repair);
  const upstream = p.lab.upstream;
  for (const [i, { human, ai, action }] of steps.entries()) {
    const start = receipts.length;
    const offset = upstream.posts.length;
    upstream.step = i;
    upstream.allow = true;
    const record = await (async () => {
      try {
        await p.api('/api/message', { expectedRecordId: p.record, clientId: crypto.randomUUID(), text: human });
        return await committed(p, i);
      } finally { upstream.allow = false; }
    })();
    p.calls.push(...upstream.posts.slice(offset));
    assert.deepEqual(receipts.slice(start).map(r => r.stage), i ? ['A', 'B', 'C', 'D'] : ['A', 'D']);
    validateV41Record(record, initial.strategy, plan.v41Pin);
    assert.equal(record.events.at(-2).text, human);
    assert.equal(record.events.at(-1).text, ai);
    const trace = record.jevTraces.at(-1);
    assert.equal(trace.publicSpeech, ai);
    assert.equal(trace.lastEventId, record.events.at(-2).id);
    const { visualDecision, plan: selected, execution } = trace.research;
    assert.equal(visualDecision.status, 'ok');
    assert.equal(visualDecision.evaluation.status, i ? 'ok' : 'not_called');
    assert.equal(visualDecision.selection.status, i ? 'ok' : 'not_called');
    const state = record.queueState.privateState.trialState;
    assert.equal(state.workHistory.length, i + 1);
    assert.equal(state.workHistory.at(-1).figureId, slots[Number(i > 0)]);
    assert.deepEqual(record.ownLedger[slots[0]], { status: 'agreed', name });
    const { proposal } = state.memory.naming.agreements[0];
    assert.equal(proposal.proposedBy, 'human');
    assert.equal(proposal.name, name);
    assert.equal(proposal.quoteId, 'q_2_0_' + steps[0].human.length);
    if (i) {
      const choice = i === steps.length - 1 ? scenario : 'repair_now';
      assert.deepEqual(visualDecision.evaluation.evaluations, [evaluations[i - 1]]);
      assert.equal(visualDecision.selection.handling[0].action, choice);
      assert.equal(selected.issues[0].action.kind, choice);
      assert.equal(execution.issues[0].action.kind, action);
      assert.equal(trace.intervention.length, Number(action !== choice));
      const issue = state.memory.issues[0];
      assert.equal(issue.id, evaluations[i - 1].id);
      assert.equal(issue.attempts.at(-1).kind, action);
      if (scenario === 'carry') assert.equal(issue.point, point);
      if (choice === 'carry') {
        assert.equal(selected.movement, 'start_independent_work');
        assert.equal(execution.movement, repair ? 'stay' : 'start_independent_work');
        assert.equal(execution.moveEstablishment, repair ? undefined : 'unconfirmed');
        if (!repair) assert.deepEqual(execution.root.destination, { kind: 'ai_choice', figures: [slots[2]] });
      }
    }
    if (i === steps.length - 2 || action === 'carry') await restored(p);
  }
  upstream.step = steps.length;
  await p.finish();
  assert.equal((await p.export()).status, 'completed');
  return receipts;
}

test('v41 Worker approval through submission: both orders, shared board, P3/P4, and cold restore', { timeout: 180_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'v41-int-workerd-'));
  const lab = new Lab(dir);
  try {
    await setup(dir);
    await lab.boot('base');
    await configure(lab);
    for (const [order, scenario] of (['carry', 'hold'] as const).entries()) {
      const p = new Participant(lab);
      await p.enter();
      await p.permit(profile, order);
      const left = await play(p, scenario, 0);
      const right = await play(p, scenario, 1);
      assert.equal((await p.state()).reception.status, 'finished');
      assert.deepEqual(left.map(r => r.stage), right.map(r => r.stage));
      assert.deepEqual(left.map(r => r.common), right.map(r => r.common));
      assert.deepEqual(left.flatMap((r, i) => r.sha256 === right[i].sha256 ? [] : [i]), [left.length - 2]);
      assert.deepEqual(left.slice(-2).map(r => r.stage), ['D', 'final_submission']);
    }
  } finally {
    try { await lab.stop(); } finally { await rm(dir, { recursive: true, force: true }); }
  }
});
