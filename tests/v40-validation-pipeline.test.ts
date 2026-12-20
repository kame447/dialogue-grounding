import assert from 'node:assert/strict';
import test from 'node:test';
import { LONG_NAME, VALIDATION_SLOTS, validationScenes, type ValidationScene } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { runCasePair } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/run-cases.ts';
import { createValidationTransport, type CallRecord } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/transport.ts';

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
function fakeApi(raw: unknown, generated: string) {
  const rows: CallRecord[] = [];
  const requests: unknown[] = [];
  const api = createValidationTransport({ expectedModel: model, record: row => rows.push(row),
    proxy: {
      async participantUsagePolicyV3() { return {}; },
      async participantUsageGeneration(payload, _model, tier) {
        requests.push(payload);
        const phase = (tier as { phase: string }).phase;
        return { status: 200, data: { model,
          choices: [{ message: { content: phase === 'local_extraction' ? JSON.stringify(raw) : generated }, finish_reason: 'stop' }],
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

test('same assessed discrepancy is externally converted from AI hold only in repair-first', async () => {
  const scene = getScene('explicit-disagreement');
  const raw = decision(scene);
  raw.gaps = [{ existingIssueId: null, quoteId: quoteId(scene), figures: [focus], aspect: 'whole', gap: 'explicit',
    ownView: '小さい四角は一つ', partnerView: '小さい四角は二つ', discrepancy: '小さい四角の個数が違う',
    evidence: [quoteId(scene)], action: 'hold', origin: 'ai', originQuoteId: null,
    actual: 'unknown', continueHere: 'partner_detail', benefitElsewhere: 'unknown' }];
  const { api } = fakeApi(raw, 'こちらは一つに見えているよ。');
  const result = await runCasePair(scene, api, model);
  assert.equal(result.pass, true, JSON.stringify(result));
  const [bypass, repair] = result.conditions;
  assert.equal(bypass.status, 'published'); assert.equal(repair.status, 'published');
  if (bypass.status !== 'published' || repair.status !== 'published') return;
  assert.equal(bypass.projection.execution.issues[0]?.action.kind, 'hold');
  assert.equal(repair.projection.execution.issues[0]?.action.kind, 'repair_now');
  assert.deepEqual(bypass.visual.trace.gaps, repair.visual.trace.gaps);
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
