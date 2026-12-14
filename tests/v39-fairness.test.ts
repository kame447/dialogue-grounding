import assert from 'node:assert/strict';
import test from 'node:test';
import { assertJevLimits } from '../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import type { V39Opportunities } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { createTrialMemory, type TrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import type { PublicTurn, Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import { resolveWorkerV39 } from '../workers/tangram-experiment/src/participant-runtime.ts';
import { anchors, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';

const resolved = resolveWorkerV39({
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' },
  rotationMode: 'relative_0',
});
const { manifest, binding } = resolved;
const trial = {
  approval: { sha256: resolved.pin.profileSha256, progressMode: 'facts_and_judgment',
    planStateMode: 'compact_with_evidence', timeouts: manifest.transport },
  own: { ownAnchors: anchors, ownImage }, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
} as const;
type Scene = { history: PublicTurn[]; memory: TrialMemory };
type Script = { parts: string[]; choices: Record<string, string>; scene?: Scene; unavailable?: boolean };

async function execute(strategy: Strategy, { parts, choices, scene, unavailable }: Script) {
  const sent: string[] = [];
  const observed: V39Opportunities[] = [];
  const history = scene?.history ?? [];
  const target = { turn: history.length + 1, speaker: 'human', text: parts.join('') } as const;
  const publicTurns = [...history, target];
  const answered = new Set<string>();
  const runtime = createTrialTurns(trial, {
    async jev(request, stage) {
      assertJevLimits(request);
      sent.push(JSON.stringify({ stage, request }));
      if (unavailable && stage === 'prestage') throw new Error('synthetic');
      return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
        answered.add(field);
        const labels = Object.keys(criteria);
        const choice = choices[field] ?? (field.startsWith('triage_') ? 'active' : labels[0]);
        assert.ok(labels.includes(choice), field + ' missing ' + choice);
        return [field, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(k => [k, Number(k === choice)])) }];
      }));
    },
    async generate() { return '先端は丸く見えるね。'; },
  }, { agreedFixes: true, disableAutoMerge: true, strictPrestage: !unavailable,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  let end = 0;
  const spans = [...(parts.length > 1 ? parts.map(text => {
    const start = end;
    end += text.length;
    return { start, end, kind: 'semantic_unit' as const, text };
  }) : []), { start: 0, end: target.text.length, kind: 'whole_utterance_guard' as const, text: target.text }];
  const prepared = await runtime.prepareTurn({
    task: '呼び名を決めよう。', publicTurns, prior: scene?.memory, extractionVersion: resolved.spec.version,
    semanticUnits: spans.map(span => ({ ...target, ...span, id: `q_${target.turn}_${span.start}_${span.end}`, source: 'terra' })),
  });
  const { stages } = runtime;
  const route = await stages.planRoute(prepared);
  const details = await stages.planDetails(prepared, route.answers);
  for (const field of Object.keys(choices)) assert.ok(answered.has(field), field);
  const selected = stages.decodeStagedPlan(prepared, route.answers, details.answers, row => observed.push(row));
  assert.equal(observed.length, 1);
  assert.deepEqual(stages.decodeStagedPlan(prepared, route.answers, details.answers), selected);
  assert.deepEqual(stages.decodeStagedPlan(prepared, route.answers, details.answers, () => { throw Error('observer'); }), selected);
  const { projection, state, published } = await stages.generateStagedTurn(prepared, selected, strategy);
  return { sent, selected, opportunities: observed[0], ...projection, status: prepared.recognition.status,
    next: { history: [...publicTurns, published], memory: state.memory } };
}

async function compare(script: Script) {
  const enabled = await execute('bypass-enabled', script);
  const repair = await execute('repair-first', script);
  assert.deepEqual(repair.sent, enabled.sent);
  assert.deepEqual(repair.selected, enabled.selected);
  assert.deepEqual(repair.opportunities, enabled.opportunities);
  assert.deepEqual(enabled.changes, []);
  return { enabled, repair, offered: enabled.opportunities };
}

const first = 'issue_1_local_1';
const gap = { new_gap_local_1: 'doubtful' };

test('v39 observes no opportunity for an ordinary response and distinguishes a failed prestage', async () => {
  const { enabled, offered } = await compare({ parts: ['こんにちは。'], choices: {} });
  assert.equal(enabled.selected.branch, 'ordinary');
  assert.deepEqual(offered, { routeCarryOffered: false, destinationCount: 0, noDestinationOffered: false, rows: [] });
  const fallback = await compare({ parts: ['もう一度。'], choices: {}, unavailable: true });
  assert.equal(fallback.enabled.status, 'unavailable');
  assert.notEqual(fallback.enabled.selected.frame, 'recognized');
  for (const run of [enabled, fallback.enabled]) for (const value of run.sent) {
    const fields = Object.keys(JSON.parse(value).request.questions);
    assert.ok(fields.every(field => !field.startsWith('reply_') && field !== 'close' && field !== 'confirm_direction'));
  }
});

test('v39 revisits an unfinished figure at a next-topic request without adding another hold', async () => {
  const text = '猫っぽい図形の耳が分からない。';
  const quoteId = `q_1_0_${text.length}` as const;
  const scene: Scene = { history: [
    { turn: 1, speaker: 'human', text }, { turn: 2, speaker: 'ai', text: '二つの突起が見えるよ。' },
    { turn: 3, speaker: 'human', text: '胴体は大きな三角形になってる？' }, { turn: 4, speaker: 'ai', text: 'うん、大きな三角形だよ。' },
    { turn: 5, speaker: 'human', text: '別の図形は船に見える。' }, { turn: 6, speaker: 'ai', text: '帆があるように見えるね。' },
    ...Array.from({ length: 8 }, (_, i): PublicTurn => ({
      turn: i + 7, speaker: i % 2 ? 'ai' : 'human', text: i % 2 ? '帆は三角形に見える。' : '帆が大きい形だね。',
    })),
  ], memory: createTrialMemory({ newIssues: [{ id: 'cat_ears', figures: [anchors[0].id], point: text, evidence: [quoteId] }],
    attempts: [{ issueId: 'cat_ears', attempt: { id: 'repair_cat', kind: 'repair_now', turn: 2, evidence: [quoteId] } }] }) };
  const { enabled, repair } = await compare({ scene, parts: ['次は何にする？'], choices: {
    request_direction: 'advance_0_5', turn_plan: 'revisit', revisit_destination: 'revisit_3',
  } });
  for (const run of [enabled, repair]) {
    assert.deepEqual(run.execution.root, { kind: 'revisit', destination: { kind: 'issue', issueId: 'cat_ears' } });
    assert.equal(run.execution.arrival, null);
    const issue = run.next.memory.issues[0];
    assert.equal(issue.resolution, null);
    assert.deepEqual(issue.attempts.map(attempt => attempt.kind), ['repair_now', 'revisit']);
    const planned = run.sent.map(sent => JSON.parse(sent)).find(row => row.request.questions.revisit_destination);
    const state = JSON.parse(planned.request.state);
    assert.ok(!state.revisitContext.turns.some((turn: PublicTurn) => turn.turn === 3));
    for (const turn of scene.history.slice(1, 4)) {
      const id = `q_${turn.turn}_0_${turn.text.length}`;
      assert.equal(state.evidence.quotes[id].text, turn.text);
      assert.ok(state.waitingEvidence.cat_ears.context.includes(id));
    }
    const movedQuote = `q_3_0_${scene.history[2].text.length}` as const;
    assert.ok(!state.subjects.find((row: any) => row.id === 'cat_ears').evidence.includes(movedQuote));
    assert.ok(!issue.evidence.includes(movedQuote));
    assert.match(state.revisitContext.guide, /進行優先や保留の記録の有無では決めず/);
    for (const sent of run.sent) {
      const questions = JSON.parse(sent).request.questions;
      assert.ok(Object.keys(questions).every(field => !field.startsWith('at_revisit_')));
      assert.ok(Object.values(questions).every((question: any) => !('repair_before_revisit' in question.criteria) && !('confirm_request' in question.criteria)));
    }
  }
  for (const request_direction of ['advance_0_0', 'advance_0_6']) {
    const fixed = await compare({ scene, parts: ['次の図形へ。'], choices: { request_direction, turn_plan: 'human' } });
    for (const sent of fixed.enabled.sent) assert.ok(!JSON.parse(sent).request.questions.revisit_destination);
  }
  const current = await compare({ scene, parts: ['船の胴は三角に見えない。'], choices: { new_gap_local_1: 'explicit' } });
  for (const sent of current.enabled.sent) assert.ok(!JSON.parse(sent).request.questions.revisit_destination);
});

test('v39 can revisit at a resolved issue boundary within the same figure', async () => {
  const ear = '耳が二つあるように見える。';
  const body = '胴体は大きな三角形になってる？';
  const firstQuote = `q_1_0_${ear.length}` as const;
  const bodyQuote = `q_3_0_${body.length}` as const;
  const scene: Scene = { history: [
    { turn: 1, speaker: 'human', text: ear }, { turn: 2, speaker: 'ai', text: 'こちらでは一つに見えるな。' },
    { turn: 3, speaker: 'human', text: body }, { turn: 4, speaker: 'ai', text: 'うん、大きな三角形になってる。' },
  ], memory: createTrialMemory({ newIssues: [
    { id: 'ears', figures: [anchors[0].id], point: ear, evidence: [firstQuote] },
    { id: 'body', figures: [anchors[0].id], point: body, evidence: [bodyQuote] },
  ], attempts: [
    { issueId: 'ears', attempt: { id: 'repair_ears', kind: 'repair_now', turn: 2, evidence: [firstQuote] } },
    { issueId: 'body', attempt: { id: 'repair_body', kind: 'repair_now', turn: 4, evidence: [bodyQuote] } },
  ] }) };
  const { enabled, repair } = await compare({ scene, parts: ['胴体の形は同じだね。'], choices: {
    resolve_1: 'basis_1', turn_plan: 'revisit', revisit_destination: 'revisit_3',
  } });
  for (const run of [enabled, repair]) {
    assert.deepEqual(run.execution.root, { kind: 'revisit', destination: { kind: 'issue', issueId: 'ears' } });
    assert.deepEqual(run.next.memory.issues[0].attempts.map(attempt => attempt.kind), ['repair_now', 'revisit']);
    assert.ok(run.next.memory.issues[1].resolution);
    const planned = run.sent.map(sent => JSON.parse(sent)).find(row => row.request.questions.revisit_destination);
    const state = JSON.parse(planned.request.state);
    const facts = state.progress.issueFacts.find((row: any) => row.issue.id === 'ears').trial;
    assert.deepEqual(facts.otherWorkSinceLast, { count: 1, issueIds: ['body'], latestTurn: 4 });
  }
});

test('v39 counts offered AI holds even if not selected, and preserves a human hold', async () => {
  for (const choice of ['hold', 'repair_now', 'human']) {
    const human = choice === 'human';
    const { enabled, repair, offered } = await compare({ parts: ['翼のようだね。'],
      choices: { ...gap, turn_plan: 'stay', ...(human ? { hold_binding_0: 'hold_0' } : { row_stay_0: choice }) } });
    assert.deepEqual(offered, { routeCarryOffered: true, destinationCount: 2, noDestinationOffered: false, rows: [
      { issueId: first, dependency: 'issue', row: 'ordinary', origin: human ? 'human' : 'ai',
        aiHoldUsed: false, holdOffered: true, carryOffered: false },
    ] });
    assert.equal(enabled.execution.issues[0].action.kind, human ? 'hold' : choice);
    assert.equal(repair.execution.issues[0].action.kind, human ? 'hold' : 'repair_now');
    assert.deepEqual(repair.changes, choice === 'hold' ?
      [{ issueId: first, dependency: 'issue', from: 'hold', to: 'repair_now' }] : []);
  }
});

test('v39 carry offers one independent new-figure route without deciding the figure', async () => {
  const { enabled, repair, offered } = await compare({ parts: ['翼のようだね。'], choices: {
    ...gap, turn_plan: 'advance', advance_destination: 'advance_0',
  } });
  assert.equal(offered.destinationCount, 2);
  assert.deepEqual(enabled.execution.root, { kind: 'advance', destination: { kind: 'ai_choice', figures: anchors.map(({ id }) => id) } });
  assert.equal(enabled.execution.arrival, null);
  assert.deepEqual(repair.execution.root, { kind: 'stay' });
  assert.equal(repair.execution.arrival, null);
  assert.ok(repair.changes.some(change => change.from === 'carry' && change.to === 'repair_now'));
  const menu = enabled.sent.map(value => JSON.parse(value)).find(row => row.request.questions.advance_destination);
  assert.ok(menu);
  assert.equal(Object.values(menu.request.questions.advance_destination.criteria).filter((criterion) =>
    String(criterion).includes('どの図形にするかはTerraが選ぶ')).length, 1);
  assert.ok(Object.values(menu.request.questions.advance_destination.criteria).every((criterion) =>
    !anchors.some(({ id }) => String(criterion).includes(id))));
});

test('v39 records a prior AI hold separately from the hold still offered', async () => {
  const { next: scene } = await execute('bypass-enabled', { parts: ['翼のようだね。'], choices: { ...gap, row_stay_0: 'hold' } });
  const { offered } = await compare({ scene, parts: ['先が少し丸い。'],
    choices: { new_gap_local_1: 'continues_0', turn_plan: 'stay', row_stay_0: 'repair_now' } });
  assert.deepEqual(offered.rows, [{ issueId: first, row: 'ordinary', dependency: 'issue', origin: 'ai',
    holdOffered: true, carryOffered: false, aiHoldUsed: true }]);
});

test('v39 distinguishes choosing no destination from having none left', async () => {
  const history: PublicTurn[] = [];
  const agreements = anchors.map(({ id }, i) => {
    const name = ['丸', '角', '波'][i];
    const text = name + 'にしよう。';
    const turn = history.length + 1;
    const quoteId = `q_${turn}_0_${text.length}` as const;
    history.push({ turn, speaker: 'human', text }, { turn: turn + 1, speaker: 'ai', text: name + 'で決まり。' });
    return { proposal: { figureId: id, name, quoteId, turn, proposedBy: 'human' as const },
      evidenceQuoteId: quoteId, turn: turn + 1, mode: 'full' as const };
  });
  const memory = createTrialMemory({ naming: { agreements, proposals: agreements.map(row => row.proposal), withdrawals: [] } });
  for (const scene of [undefined, { memory, history }]) {
    const { enabled, offered } = await compare({ scene, parts: ['続きは？'],
      choices: { request_direction: 'advance_0_6', turn_plan: 'human', human_destination: 'human_0' } });
    assert.deepEqual(offered, { routeCarryOffered: false, destinationCount: scene ? 0 : 1, noDestinationOffered: true, rows: [] });
    assert.equal(enabled.execution.root.kind, 'human');
    assert.equal(enabled.execution.root.destination, null);
  }
});

test('v39 separates source alternatives, protected holds and arrival loss under repair-first', async () => {
  const { next: scene } = await execute('bypass-enabled', { parts: ['翼のようだね。'], choices: { ...gap, row_stay_0: 'repair_now' } });
  const { enabled, repair, offered } = await compare({ scene, parts: ['頭が二つある？', '羽の名前は迷う。'], choices: {
    new_gap_local_1: 'explicit', new_gap_local_2: 'doubtful', new_gap_local_3: 'same_as_units',
    hold_binding_2: 'hold_1', turn_plan: 'advance', advance_destination: 'advance_3',
    source_advance_3: 's1_carry_else_repair_now', row_advance_3_2: 'carry_keep_requested_hold',
    at_advance_3: 'on_arrival_hold_else_repair_now',
  } });
  assert.deepEqual(offered.rows.map(o => [o.issueId, o.row, o.dependency, o.origin, o.holdOffered, o.carryOffered]), [
    ['issue_3_local_1', 'source', 'issue', 'ai', false, true],
    ['issue_3_local_2', 'source', 'issue', 'ai', false, true],
    ['issue_3_local_2', 'ordinary', 'issue', 'human', true, false],
    [first, 'arrival', 'arrival', 'ai', true, false],
    [first, 'arrival', 'independent', 'ai', true, false],
  ]);
  assert.equal(enabled.execution.root.kind, 'advance');
  assert.equal(enabled.execution.arrival?.kind, 'issue');
  assert.equal(repair.execution.root.kind, 'stay');
  assert.equal(repair.execution.arrival, null);
  assert.deepEqual(repair.changes.map(c => [c.issueId, c.from, c.to, c.dependency]), [
    ['issue_3_local_1', 'carry', 'repair_now', 'issue'],
    ['issue_3_local_2', 'carry', 'keep_requested_hold', 'issue'],
    [first, 'hold', 'without_arrival', 'arrival'],
  ]);
});

test('v39 counts every paged destination once and excludes inactive issue rows', async () => {
  const text = '耳があるね。';
  const history: PublicTurn[] = [{ turn: 1, speaker: 'human', text }, { turn: 2, speaker: 'ai', text: 'そうだね。' }];
  const memory = createTrialMemory({ newIssues: Array.from({ length: 75 }, (_, i) => ({
    id: 'waiting_' + i, point: '耳の向き' + i, figures: [anchors[i % anchors.length].id], evidence: [`q_1_0_${text.length}` as const],
  })) });
  const current = '羽が丸いね。';
  const { enabled, offered } = await compare({ parts: [current], scene: { history, memory },
    choices: { new_gap_local_1: 'explicit', turn_plan: 'stay',
      ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => ['link_' + i + '_q_3_0_' + current.length, 'raises_issue'])) } });
  const pages = enabled.sent.map(s => JSON.parse(s)).filter(p => p.stage === 'plan');
  assert.ok(pages.length > 1);
  const labels = new Set(pages.flatMap(p => Object.keys(p.request.questions.advance_destination?.criteria ?? {})));
  assert.equal(labels.size, 66);
  assert.equal(offered.destinationCount, labels.size);
  assert.equal(offered.routeCarryOffered, true);
  assert.deepEqual(offered.rows.map(row => row.issueId), [...memory.issues.slice(0, 10).map(row => row.id), 'issue_3_local_1']);
});
