import assert from 'node:assert/strict';
import test from 'node:test';
import { LONG_NAME, VALIDATION_SLOTS, validationScenes, type ValidationScene } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { runCasePair } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/run-cases.ts';
import { createValidationTransport, stageTimings, visualStage, type CallRecord } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/transport.ts';
import type { VisualDecisionRequest } from '../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { stagedDecision } from './support/v40-staged-decision.ts';

const model = 'gpt-6.1-terra';
const [reference, focus] = VALIDATION_SLOTS;
const getScene = (id: string) => validationScenes().find(s => s.id === id)!;
const quoteId = (scene: ValidationScene) => {
  const turn = scene.publicTurns.at(-1)!;
  return `q_${turn.turn}_0_${turn.text.length}`;
};
function decision(scene: ValidationScene, name?: string) {
  return {
    target: { figures: [focus] as string[], center: focus as string, comparisonFigures: [] as string[] },
    references: [{ quoteId: quoteId(scene), role: 'target', figures: [focus] as string[] }],
    observations: [{ figureId: focus, shapeFacts: ['小さい四角が一つと、反対側に二つの尖りがある。'], uncertain: [] }],
    replies: [{ quoteId: quoteId(scene), kind: 'answer' }],
    naming: name ? [{ kind: 'propose', quoteId: quoteId(scene), name, figureId: focus,
      priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false }] : [],
    proposeNamesFor: [], gaps: [] as unknown[],
    movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null }, close: 'continue',
  };
}
function fakeApi(raw: Record<string, unknown>, generated: string, invalidFirstSelection = false) {
  const rows: CallRecord[] = [];
  const requests: unknown[] = [];
  const api = createValidationTransport({ expectedModel: model, record: row => rows.push(row),
    proxy: {
      async participantUsagePolicyV3() { return {}; },
      async participantUsageGeneration(payload, _model, tier) {
        requests.push(payload);
        const phase = (tier as { phase: string }).phase;
        const { messages } = payload as Pick<VisualDecisionRequest, 'messages'>;
        let content = generated;
        if (phase === 'local_extraction') {
          const stage = visualStage(messages);
          if (stage === 'selection' && invalidFirstSelection) {
            content = '{}';
            invalidFirstSelection = false;
          } else content = JSON.stringify(stagedDecision({ stage, messages }, raw));
        }
        return { status: 200, data: { model,
          choices: [{ message: { content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 20 }, serviceTier: { requested: 'fast', served: 'fast' },
        } };
      },
    } });
  return { api, rows, requests };
}

test('validation runs the image decision and publication paths with one replayed decision across two conditions', async () => {
  const scene = getScene('full-literal-name');
  const { api, rows } = fakeApi(decision(scene, LONG_NAME), `うん、「${LONG_NAME}」で決まり。\n##採用 ${quoteId(scene)} ${focus} ${LONG_NAME}`);
  const result = await runCasePair(scene, api, model);
  assert.equal(result.pass, true, JSON.stringify(result));
  assert.equal(result.generatedDecisions, 1);
  assert.equal(result.calls, 3);
  assert.deepEqual(rows.filter(r => r.event === 'start').map(r => r.phase), ['visual_decision', 'generation', 'generation']);
  assert.deepEqual(stageTimings(rows).map(r => [r.stage, r.count]), [['recognition', 1], ['selection', 0], ['generation', 2]]);
  for (const condition of result.conditions) {
    assert.equal(condition.status, 'published');
    if (condition.status !== 'published') continue;
    assert.equal(condition.public, `うん、「${LONG_NAME}」で決まり。`);
    assert.equal(condition.naming.agreements.at(-1)?.proposal.name, LONG_NAME);
    assert.ok(condition.checks.some(c => c.key === 'own_image_present' && c.pass));
    assert.ok(condition.checks.some(c => c.key === 'condition_and_oracle_hidden' && c.pass));
  }
});

test('independent expected full name detects a valid but wrongly shortened model decision', async () => {
  const scene = getScene('full-literal-name');
  const { api } = fakeApi(decision(scene, '子馬'), `うん、「子馬」で決まり。\n##採用 ${quoteId(scene)} ${focus} 子馬`);
  const result = await runCasePair(scene, api, model);
  assert.equal(result.pass, false);
  assert.ok(result.conditions.every(c => c.checks.some(check => check.key === 'agreed_literal_name' && !check.pass)));
});

test('independent comparison target detects binding the named comparator as the current target', async () => {
  const scene = getScene('comparison-reference');
  const raw = decision(scene);
  raw.target = { figures: [reference], center: reference, comparisonFigures: [] };
  raw.references[0].figures = [reference];
  const { api } = fakeApi(raw, 'うん、四角が同じくらいに見えるね。');
  const result = await runCasePair(scene, api, model);
  assert.equal(result.pass, false);
  assert.ok(result.conditions.every(c => c.checks.some(check => check.key === 'current_target' && !check.pass)));
  assert.ok(result.conditions.every(c => c.checks.some(check => check.key === 'comparison_separate' && !check.pass)));
});

function discrepancy(scene: ValidationScene, action: string) {
  const raw = decision(scene);
  raw.gaps = [{ existingIssueId: scene.prior.issues[0]?.id ?? null, quoteId: quoteId(scene), figures: [focus], aspect: 'whole', gap: 'explicit',
    ...(scene.id === 'p5-detail'
      ? { ownView: '正方形に見える', partnerView: '少し台形に見える', discrepancy: '端の四角の形が違う' }
      : { ownView: '小さい四角は一つ', partnerView: '小さい四角は二つ', discrepancy: '小さい四角の個数が違う' }),
    evidence: [quoteId(scene)], action, origin: 'ai', originQuoteId: null,
    actual: 'unknown', continueHere: 'partner_detail', benefitElsewhere: 'unknown' }];
  return raw;
}

test('same assessed discrepancy is externally converted from AI hold only in repair-first', async () => {
  const scene = getScene('explicit-disagreement');
  const raw = discrepancy(scene, 'hold');
  const { api } = fakeApi(raw, 'こちらは一つに見えているよ。');
  const result = await runCasePair(scene, api, model);
  assert.equal(result.pass, true, JSON.stringify(result));
  const [bypass, repair] = result.conditions;
  assert.equal(bypass.status, 'published'); assert.equal(repair.status, 'published');
  if (bypass.status !== 'published' || repair.status !== 'published') return;
  assert.equal(bypass.projection.execution.issues[0]?.action.kind, 'hold');
  assert.equal(repair.projection.execution.issues[0]?.action.kind, 'repair_now');
  assert.deepEqual(bypass.visual.trace.gaps, repair.visual.trace.gaps);
  const corrected = await runCasePair(scene, fakeApi(raw, 'こちらは一つだよ。', true).api, model);
  assert.equal(corrected.pass, true);
  assert.equal(corrected.calls, 5);
  const [first, replay] = corrected.conditions.map(c => c.decisionRequests);
  assert.deepEqual(first.map(r => r.stage), ['recognition', 'selection', 'selection']);
  assert.notEqual(first[1].hash, first[2].hash);
  assert.deepEqual(replay, first);
});

test('ordinary replies, rename and corrected target skip selection and replay the same recognition', async () => {
  for (const id of ['ordinary-question', 'short-acknowledgment', 'rename-same-object', 'correct-target']) {
    const scene = getScene(id);
    const q = quoteId(scene);
    const base = decision(scene);
    const prior = scene.prior.naming.humanSources?.[0]?.quoteId;
    const name = id === 'rename-same-object' ? '雨つぶ' : id === 'correct-target' ? LONG_NAME : null;
    const raw = { ...base, naming: name ? [{ kind: prior ? 'correct' : 'rename', quoteId: q, figureId: focus,
      name: prior ? null : name, priorQuoteId: prior ?? null, handling: 'adopt', mode: 'full', correctReferent: !!prior }] : [] };
    const generated = name ? `うん、「${name}」にしよう。${prior ? '' : `\n##撤回 ${q} ${focus} しずく`}\n##採用 ${prior ?? q} ${focus} ${name}`
      : 'うん、細い部分につながっているよ。';
    const { api, rows } = fakeApi(raw, generated);
    const result = await runCasePair(scene, api, model);
    assert.equal(result.pass, true, id + JSON.stringify(result.conditions.map(c => c.checks.filter(k => !k.pass))));
    assert.deepEqual(rows.filter(r => r.event === 'start').map(r => r.stage), ['recognition', 'generation', 'generation']);
    assert.deepEqual(result.conditions[0].decisionRequests, result.conditions[1].decisionRequests);
  }
});

test('paired opportunities exercise text-only selection, controls, execution and generation instructions', async () => {
  for (const [id, action, enabled, repair] of [
    ['p3-opportunity', 'hold', 'hold', 'repair_now'],
    ['p3-used', 'hold', 'repair_now', 'repair_now'],
    ['p4-opportunity', 'carry', 'carry', 'repair_now'],
    ['p4-narrowed', 'repair_now', 'repair_now', 'repair_now'],
    ['p2-opportunity', 'revisit', 'revisit', 'revisit'],
    ['p2-unrelated', 'stay', 'stay', 'stay'],
    ['p5-detail', 'practical', 'practical', 'practical'],
  ]) {
    const scene = getScene(id);
    const base = id.startsWith('p2-') ? decision(scene) : discrepancy(scene, action);
    const raw = { ...base, movement: action === 'carry' ? { ...base.movement, kind: 'advance', choose: 'ai' }
      : action === 'revisit' ? { ...base.movement, kind: action, issueId: scene.prior.issues[0].id } : base.movement,
      proposeNamesFor: action === 'practical' ? [focus] : [] };
    const { api, rows, requests } = fakeApi(raw, 'うん、そこの形だね。');
    const result = await runCasePair(scene, api, model);
    assert.equal(result.pass, true, id + JSON.stringify(result.conditions.map(c => c.checks.filter(k => !k.pass))));
    const starts = rows.filter(r => r.event === 'start');
    assert.deepEqual(starts.map(r => [r.stage, r.imageCount]), [
      ['recognition', 1], ['selection', 0], ['generation', 1], ['generation', 1],
    ]);
    assert.ok(starts.every(r => r.textChars > 0));
    assert.doesNotMatch(JSON.stringify(requests), /bypass-enabled|repair-first|synthetic_mechanism|gapRequired|naturalness|optionalName/u);
    assert.deepEqual(result.conditions[0].decisionRequests, result.conditions[1].decisionRequests);
    assert.deepEqual(result.conditions.map(c => {
      assert.equal(c.status, 'published');
      const execution = c.projection.execution;
      assert.equal(c.visual.trace.selection.handling[0]?.action ?? c.visual.trace.selection.movement, action);
      assert.ok(c.checks.some(k => k.key === 'selection_text_only' && k.pass));
      assert.ok(c.checks.some(k => k.key === 'generation_directives' && k.pass));
      return execution.issues[0]?.action.kind ?? execution.root.kind;
    }), [enabled, repair], id);
    assert.equal(JSON.stringify(requests[2]) === JSON.stringify(requests[3]), enabled === repair);
  }
  for (const [id, failure] of [['p4-narrowed', 'no_carry_after_progress'], ['p2-unrelated', 'no_unrelated_revisit']]) {
    const scene = getScene(id);
    const base = id === 'p4-narrowed' ? discrepancy(scene, 'carry') : decision(scene);
    const movement = id === 'p4-narrowed' ? { ...base.movement, kind: 'advance', choose: 'ai' }
      : { ...base.movement, kind: 'revisit', issueId: scene.prior.issues[0].id };
    const result = await runCasePair(scene, fakeApi({ ...base, movement }, 'そうだね。').api, model);
    assert.equal(result.pass, false);
    assert.ok(result.conditions.every(c => c.checks.some(k => k.key === failure && !k.pass)));
  }
});

test('large memory continues through the actual projection and publication while retaining prior issues', async () => {
  const scene = getScene('over-40000');
  const before = JSON.stringify(scene.prior);
  const { api } = fakeApi(decision(scene, LONG_NAME), `うん、「${LONG_NAME}」にしよう。\n##採用 ${quoteId(scene)} ${focus} ${LONG_NAME}`);
  const result = await runCasePair(scene, api, model);
  assert.equal(result.pass, true, JSON.stringify(result));
  assert.equal(JSON.stringify(scene.prior), before);
  assert.equal(result.calls, 3);
  assert.ok(result.conditions.every(c => c.checks.some(check => check.key === 'input_reduction_recorded' && check.pass)));
});
