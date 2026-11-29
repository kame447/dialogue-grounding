import assert from 'node:assert/strict';
import test from 'node:test';
import type { AiPublicApplication } from '../dialogue-model/runtime/local-grounding/contract.ts';
import { applyReferenceUpdate } from '../dialogue-model/runtime/memory/reference-graph.mjs';
import type { ObservationInput, ObservationMemo } from '../dialogue-model/runtime/observation/contract.ts';
import { extractionDigest } from '../dialogue-model/runtime/v2/deferred-ai-extraction.ts';
import { V26_RUNTIME_VERSION } from '../dialogue-model/runtime/v26/contract.ts';
import type { QuestionAnswer, Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import { createV26DeferredExtraction, v26AiPublicResearch } from '../dialogue-model/runtime/v26/deferred.ts';
import { consumeV26DeferredQaAnswer, createV26PrivateState, validateV26PrivateState } from '../dialogue-model/runtime/v26/state.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';

const slots = ['s-0001', 's-0002', 's-0003'];
const own: ObservationInput = {
  ownImage: { mimeType: 'image/png', base64: 'U1lOVEhFVElDX0lNQUdF' },
  ownAnchors: slots.map((id, x) => ({ id, bbox: { x, y: 0, w: 1, h: 1 }, centroid: { x, y: 0 } })),
};
const memo: ObservationMemo = {
  observedAt: '2026-01-01T00:00:00.000Z',
  figures: own.ownAnchors.map(anchor => ({
    id: anchor.id, region: { ...anchor.bbox },
    holistic: [{ construal: '定規', basis: ['横長の部分'], status: 'hypothesis' }],
    analytic: { shapes: ['横長'], composition: '二つの部分', relations: ['端で接する'] },
    unknowns: [], reobservations: [],
  })),
};
const question = '全体は何に見えますか？';
const answer = '折りたたんだ定規に見えます。';
const publicTurns = [{ turn: 1, speaker: 'human', text: question }] as const;
const events: V26Event[] = [
  { id: 'event-1', seq: 1, speaker: 'human', text: question },
  { id: 'event-2', seq: 2, speaker: 'ai', text: answer },
];
const nextEvents: V26Event[] = [...events, { id: 'event-3', seq: 3, speaker: 'human', text: 'なるほど。' }];
const pair: QuestionAnswer = { id: 'q:1:1', askedBy: 'human', questionTurn: 1, questionQuote: question, figures: [slots[0]],
  status: 'open', answer: null, issueId: null };
const profileSha256 = 'a'.repeat(64);
const application: AiPublicApplication = { aiSeq: null, status: 'none', reasons: [], claims: [], nameIds: [], nameRejections: [] };
const selectedKey = 'ai_answered_question';

function fixture(strategy: Strategy, qa: readonly QuestionAnswer[] = [pair]) {
  const state = createV26PrivateState(slots, strategy, memo);
  state.memory = { ...state.memory, qa };
  state.graph = applyReferenceUpdate(state.graph, { expectedRevision: 0, turn: 1, operations: [] },
    { generationSucceeded: true, publicTurns });
  const textSha256 = extractionDigest(answer);
  state.judgments.push({
    turnIndex: 1, lastEventId: 'event-1', status: 'committed',
    generationGuard: { violations: [], regenerated: false, fallback: false },
    jevTurn: { version: V26_RUNTIME_VERSION, attemptNumber: 1, executed: [],
      plan: { troubles: [], destination: null, naming: [], close: false, revisitIssueId: null, humanLead: 'none' },
      intervention: { strategy, humanLedKept: [], replaced: [], destinationDropped: false } },
    aiPublic: { aiSeq: 2, textSha256 },
  });
  state.deferredAiExtraction = {
    schemaVersion: 'deferred_ai_extraction_v1', eventId: 'event-2', aiSeq: 2, textSha256, humanEventId: 'event-1', requestSeq: 1,
    memoSha256: extractionDigest(JSON.stringify(memo)), publicTurnsSha256: extractionDigest(JSON.stringify(publicTurns)),
    profileSha256, graphRevision: state.graph.revision, state: 'running', error: null,
  };
  return { state, binding: { slots, strategy, profileSha256, own } };
}

async function classify(strategy: Strategy, choice: string | null = 'question_0', qa?: readonly QuestionAnswer[]) {
  const { state, binding } = fixture(strategy, qa);
  const requests: string[] = [];
  const research = v26AiPublicResearch(memo, application);
  const complete = createV26DeferredExtraction({
    async complete() {
      return { text: JSON.stringify([{ segmentId: 's1', quote: answer, targets: [slots[0]], aspect: 'construal',
        proposition: '折りたたんだ定規', name: null, linkedIssueId: null, respondsToTurn: 1 }]) };
    },
  }, {
    readKey: async () => 'sk-or-SYNTHETIC-v26-deferred-q-test',
    async fetchImpl(_url, init) {
      const body = String(init?.body);
      requests.push(body);
      const payload = JSON.parse(body) as { questions: Record<string, { criteria: Record<string, string> }> };
      const answers = Object.fromEntries(Object.entries(payload.questions).flatMap(([key, { criteria }]) => {
        if (key === selectedKey && choice === null) return [];
        const labels = Object.keys(criteria);
        const selected = key === selectedKey ? choice : key.endsWith('_act') ? 'construe' :
          key.endsWith('_antecedent') ? 'none' : 'expressed';
        return [[key, { type: 'choice', choice: selected,
          probabilities: Object.fromEntries(labels.map(label => [label, Number(label === selected)])) }]];
      }));
      return Response.json({ model: 'typesafe/jev-1.14', id: 'gen-v26-deferred-qa', usage: { cost: 0.001 }, answers });
    },
  }, own, 2000);
  const pending = await complete(validateV26PrivateState(state, binding, events), events, research);
  return { state, binding, pending, research, requests };
}

test('one existing classification call adds the same public answer choice in both conditions', async () => {
  const repair = await classify('repair-first');
  const bypass = await classify('bypass-enabled');
  assert.deepEqual(bypass.requests, repair.requests);
  assert.equal(repair.requests.length, 2);
  const [classification, support] = repair.requests.map(body => JSON.parse(body));
  assert.deepEqual(Object.keys(classification.questions), ['segment_0_act', 'segment_0_antecedent', selectedKey]);
  assert.deepEqual(Object.keys(classification.questions[selectedKey].criteria), ['none', 'question_0']);
  assert.deepEqual(JSON.parse(classification.state).openHumanQuestions, [{ turn: 1, quote: question }]);
  assert.equal(Object.hasOwn(support.questions, selectedKey), false);
  assert.equal(repair.pending.candidates[0].respondsTo, null);
  assert.equal(repair.pending.candidates[0].issueId, null);
  assert.deepEqual(repair.research.qaAnswer, { aiSeq: 2, questionId: 'q:1:1' });
});

test('an absent or invalid answer choice preserves the independently verified graph result', async () => {
  for (const choice of ['none', null, 'not_offered']) {
    const { pending, research } = await classify('repair-first', choice);
    assert.equal(pending.status, 'ready');
    assert.equal(pending.candidates.length, 1);
    assert.equal(research.qaAnswer, undefined);
  }
  const { requests } = await classify('repair-first', 'none', []);
  const payload = JSON.parse(requests[0]);
  assert.deepEqual(Object.keys(payload.questions), ['segment_0_act', 'segment_0_antecedent']);
  assert.equal(Object.hasOwn(JSON.parse(payload.state), 'openHumanQuestions'), false);
});

test('restored answer stays pending until the next human turn and closes only Q', async () => {
  const { state, binding, pending, research } = await classify('repair-first');
  state.aiPublic.pending = pending;
  state.pendingQaAnswer = research.qaAnswer!;
  delete state.deferredAiExtraction;
  const restored = validateV26PrivateState(JSON.parse(JSON.stringify(state)), binding, events);
  assert.equal(restored.memory.qa[0].status, 'open');
  assert.equal(consumeV26DeferredQaAnswer(restored, events), restored);
  const next = consumeV26DeferredQaAnswer(restored, nextEvents);
  assert.equal(Object.hasOwn(next, 'pendingQaAnswer'), false);
  assert.deepEqual(next.memory.qa, [{ ...pair, status: 'answered', answer: { turn: 2, quote: answer, polarity: 'content' } }]);
  assert.deepEqual(next.graph, restored.graph);
  assert.deepEqual(next.aiPublic, restored.aiPublic);
  assert.equal(restored.memory.qa[0].status, 'open');
  assert.equal(consumeV26DeferredQaAnswer(next, nextEvents), next);
  validateV26PrivateState(next, binding, nextEvents);
});

test('restore rejects an invalid question or the wrong publication', async () => {
  const { state, binding, pending } = await classify('repair-first');
  state.aiPublic.pending = pending;
  delete state.deferredAiExtraction;
  for (const selection of [{ aiSeq: 2, questionId: 'missing' }, { aiSeq: 1, questionId: pair.id }, null]) {
    assert.throws(() => validateV26PrivateState({ ...state, pendingQaAnswer: selection }, binding, events),
      { code: 'invalid_state' });
  }
});
