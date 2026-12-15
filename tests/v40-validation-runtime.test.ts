import assert from 'node:assert/strict';
import test from 'node:test';
import { mechanismBoard, LONG_NAME, VALIDATION_SLOTS } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { runRuntimeSession } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/run-runtime.ts';
import { createValidationTransport, stageTimings, type CallRecord } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/transport.ts';

// Mocked transport + actual runtime snapshot lifecycle. This test is not a semantic vision assessment.
test('runtime diagnostic persists, restarts and continues after each published turn without old extraction calls', async () => {
  const model = 'gpt-6.1-terra', focus = VALIDATION_SLOTS[1];
  const humans = [`二つの尖りと小さい四角がある形は「${LONG_NAME}」でいいかな。`, '今の名前、覚えやすいね。'];
  const q = humans.map((text, i) => `q_${2 + 2 * i}_0_${text.length}`);
  let visualCalls = 0, generationCalls = 0;
  const phases: string[] = [], persisted: string[] = [];
  const rows: CallRecord[] = [];
  const api = createValidationTransport({ expectedModel: model, record: row => rows.push(row), proxy: {
    async participantUsagePolicyV3() { return {}; },
    async participantUsageGeneration(_payload, _model, tier) {
      const phase = (tier as { phase: string }).phase;
      phases.push(phase);
      let text: string;
      if (phase === 'local_extraction') {
        const i = visualCalls++;
        text = JSON.stringify({ target: { figures: [focus], center: focus, comparisonFigures: [] },
          references: [{ quoteId: q[i], role: 'target', figures: [focus] }], observations: [], replies: [{ quoteId: q[i], kind: 'answer' }],
          naming: i === 0 ? [{ kind: 'propose', quoteId: q[i], name: LONG_NAME, figureId: focus, priorQuoteId: null,
            handling: 'adopt', mode: 'full', correctReferent: false }] : [], proposeNamesFor: [], gaps: [],
          movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null }, close: 'continue' });
      } else {
        assert.equal(phase, 'generation');
        text = generationCalls++ === 0 ? `うん、「${LONG_NAME}」で決まり。\n##採用 ${q[0]} ${focus} ${LONG_NAME}` : 'うん、見分けやすいね。';
      }
      return { status: 200, data: { model, choices: [{ message: { content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 20 } } };
    },
  } });
  const result = await runRuntimeSession({ ...mechanismBoard(), provenance: 'synthetic_dialogue_real_board', turns: humans.map(human => ({
    human, agreed: { figure: focus, name: LONG_NAME }, noNewGap: true, manualReview: [],
  })) }, 'repair-first', api, model, name => { persisted.push(name); });
  assert.equal(result.pass, true, JSON.stringify(result));
  assert.equal(result.calls, 4);
  assert.deepEqual(stageTimings(rows).map(r => [r.stage, r.count, r.outputTokens]), [
    ['recognition', 2, 40], ['selection', 0, 0], ['generation', 2, 40],
  ]);
  assert.equal(result.observations, 1);
  assert.equal(result.turns.length, 2);
  assert.deepEqual(phases, ['local_extraction', 'generation', 'local_extraction', 'generation']);
  assert.ok(result.turns.every(turn => turn.checks.some(check => check.key === 'restart_exact' && check.pass)));
  assert.equal(persisted.filter(name => name === 'snapshot').length, 2);
});
