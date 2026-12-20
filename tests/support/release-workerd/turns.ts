// All outbound traffic stays in Lab. Use the existing v36/v39 and staged fixtures unchanged.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Response as LocalResponse } from 'miniflare';
import type { ReceptionPlanV3 } from '../../../dialogue-model/runtime/v2/reception.ts';
import { createTrialV2 } from '../../../dialogue-model/runtime/stimuli/scatter-v2.mjs';
import type { Participant } from '../v39-workerd/run.ts';
import { installUpstream } from '../v41-int/upstream.ts';

async function visualTurn(p: Participant, index: number, human: string, ai: string) {
  const { upstream } = p.lab;
  const offset = upstream.posts.length;
  upstream.step = index;
  upstream.allow = true;
  try {
    await p.api('/api/message', { expectedRecordId: p.record, clientId: crypto.randomUUID(), text: human });
    const deadline = Date.now() + 45_000;
    do {
      const { trial } = await p.state();
      assert.equal(trial.sessionId, p.record);
      if (trial.aiStatus === 'idle' && !trial.replyPending && trial.events.length === 2 * index + 3) {
        const record = await p.export();
        const trace = record.jevTraces.at(-1);
        if (record.events.length === trial.events.length && trace?.status === 'committed') {
          assert.equal(record.events.at(-2).text, human);
          assert.equal(record.events.at(-1).text, ai);
          assert.equal(trace.research.visualDecision.status, 'ok');
          p.calls.push(...upstream.posts.slice(offset));
          return record;
        }
      }
      await delay(100);
    } while (Date.now() < deadline);
    assert.fail('visual turn did not commit');
  } finally { upstream.allow = false; }
}

// Main's v40 combines recognition and decision. No gap, so only one visual request and one utterance.
export async function legacyTurn(p: Participant, index: 0 | 1) {
  if (p.profile !== 'participant_dialogue_v40_visual_strategy') return p.turn(index);
  const { upstream } = p.lab;
  const original = upstream.reply;
  const offset = upstream.posts.length;
  const human = index ? 'どちらに向いている？' : '最初の図は「帆」でどう？';
  const ai = index ? 'こちらでは上に向いているよ。' : 'うん、「帆」にしよう。';
  let figureId = '', quoteId = '';
  upstream.reply = async request => {
    try {
      assert.ok(upstream.allow && request.method === 'POST' && request.url === 'https://api.openai.com/v1/chat/completions');
      const body = await request.json() as { model: string; service_tier: string; messages: { content: unknown }[] };
      assert.equal(body.model, 'gpt-6.1-terra-2026-11-01');
      assert.equal(body.service_tier, 'fast');
      const material = body.messages.flatMap(({ content }) =>
        typeof content === 'string' && content.startsWith('{') ? [JSON.parse(content)] : []).find(row => row.ownFigures);
      let content: string;
      if (material) {
        assert.equal(upstream.posts.length, offset);
        assert.equal(material.currentHuman.at(-1).text, human);
        figureId = material.ownFigures[0].id;
        quoteId = material.currentHuman.at(-1).id;
        content = JSON.stringify({ target: { figures: [figureId], center: figureId, comparisonFigures: [] },
          references: [{ quoteId, role: 'target', figures: [figureId] }], observations: [],
          replies: index ? [{ quoteId, kind: 'answer' }] : [], gaps: [], proposeNamesFor: [],
          naming: index ? [] : [{ kind: 'propose', quoteId, name: '帆', figureId, priorQuoteId: null,
            handling: 'adopt', mode: 'full', correctReferent: false }],
          movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null },
          close: 'continue' });
      } else {
        assert.ok(figureId && quoteId && upstream.posts.length === offset + 1);
        content = ai + (index ? '' : '\n##採用 ' + quoteId + ' ' + figureId + ' 帆');
      }
      upstream.posts.push({ phase: material ? 'visual_decision' : 'generation', model: body.model, tier: body.service_tier });
      return LocalResponse.json({ model: body.model, service_tier: body.service_tier, usage: { prompt_tokens: 6, completion_tokens: 2 },
        choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
    } catch { return upstream.reject(); }
  };
  try {
    const r = await visualTurn(p, index, human, ai);
    assert.deepEqual(upstream.posts.slice(offset).map(row => row.phase), ['visual_decision', 'generation']);
    assert.deepEqual(r.ownLedger[figureId], { status: 'agreed', name: '帆' });
  } finally { upstream.reply = original; }
}

export async function stagedTrial(p: Participant, trial: ReceptionPlanV3['trials'][number], restart: () => Promise<void>) {
  const { upstream } = p.lab;
  const original = upstream.reply;
  try {
    const { steps, receipts } = installUpstream(p.lab, createTrialV2(trial), 'carry', trial.strategy === 'repair-first');
    assert.equal(steps.length, 3);
    for (const [i, { human, ai }] of steps.entries()) {
      const start = receipts.length;
      await visualTurn(p, i, human, ai);
      assert.deepEqual(receipts.slice(start).map(r => r.stage), i ? ['A', 'B', 'C', 'D'] : ['A', 'D']);
      if (i === 1) await restart();
    }
    upstream.step = steps.length;
    await p.finish();
    assert.equal(receipts.at(-1)?.stage, 'final_submission');
  } finally { upstream.reply = original; }
}
