import assert from 'node:assert/strict';
import test from 'node:test';
import type { AiPublicApplication } from '../dialogue-model/runtime/local-grounding/contract.ts';
import { validateAiPublicState } from '../dialogue-model/runtime/local-grounding/verify-ai.ts';
import { applyReferenceUpdate } from '../dialogue-model/runtime/memory/reference-graph.mjs';
import type { ObservationInput, ObservationMemo } from '../dialogue-model/runtime/observation/contract.ts';
import { extractionDigest } from '../dialogue-model/runtime/v2/deferred-ai-extraction.ts';
import { V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V26_ROLE_HISTORY_RUNTIME_VERSION, V26_ROLE_HISTORY_STATE_VERSION,
  V26_STATE_VERSION, V26_STRATEGY_POLICY } from '../dialogue-model/runtime/v26/contract.ts';
import type { QuestionAnswer, Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import { createV26DeferredExtraction, v26AiPublicResearch } from '../dialogue-model/runtime/v26/deferred.ts';
import { v26RuntimeVersion } from '../dialogue-model/runtime/v26/profile.ts';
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
const secondQuestion = '細長いですか？';
const thirdQuestion = '先は丸いですか？';
const answer = '折りたたんだ定規に見えます。細長い形です。';
const humanText = question + secondQuestion + thirdQuestion;
const publicTurns = [{ turn: 1, speaker: 'human', text: humanText }] as const;
const events: V26Event[] = [
  { id: 'event-1', seq: 1, speaker: 'human', text: humanText },
  { id: 'event-2', seq: 2, speaker: 'ai', text: answer },
];
const nextEvents: V26Event[] = [...events, { id: 'event-3', seq: 3, speaker: 'human', text: 'なるほど。' }];
const pair: QuestionAnswer = { id: 'q:1:1', askedBy: 'human', questionTurn: 1, questionQuote: question, figures: [slots[0]],
  status: 'open', answer: null, issueId: null };
const profileSha256 = 'a'.repeat(64);
const application: AiPublicApplication = { aiSeq: null, status: 'none', reasons: [], claims: [], nameIds: [], nameRejections: [] };
const selectedKey = 'ai_answered_question';
type TestProfile = { roleHistory?: boolean; issueScoped?: boolean };

function fixture(strategy: Strategy, qa: readonly QuestionAnswer[] = [pair],
  { roleHistory = false, issueScoped = roleHistory }: TestProfile = {}) {
  const strategyPolicy = issueScoped ? V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY : V26_STRATEGY_POLICY;
  const runtimeVersion = roleHistory ? V26_ROLE_HISTORY_RUNTIME_VERSION : v26RuntimeVersion(strategyPolicy);
  const stateVersion = roleHistory ? V26_ROLE_HISTORY_STATE_VERSION : V26_STATE_VERSION;
  const state = createV26PrivateState(slots, strategy, memo, strategyPolicy, stateVersion);
  state.memory = { ...state.memory, qa };
  state.graph = applyReferenceUpdate(state.graph, { expectedRevision: 0, turn: 1, operations: [] },
    { generationSucceeded: true, publicTurns });
  const textSha256 = extractionDigest(answer);
  state.judgments.push({
    turnIndex: 1, lastEventId: 'event-1', status: 'committed',
    generationGuard: { violations: [], regenerated: false, fallback: false },
    jevTurn: { version: runtimeVersion, attemptNumber: 1, executed: [],
      plan: { troubles: [], destination: null, naming: [], close: false, revisitIssueId: null, humanLead: 'none' },
      intervention: { strategy, humanLedKept: [], replaced: [], destinationDropped: false } },
    aiPublic: { aiSeq: 2, textSha256 },
  });
  state.deferredAiExtraction = {
    schemaVersion: 'deferred_ai_extraction_v1', eventId: 'event-2', aiSeq: 2, textSha256, humanEventId: 'event-1', requestSeq: 1,
    memoSha256: extractionDigest(JSON.stringify(memo)), publicTurnsSha256: extractionDigest(JSON.stringify(publicTurns)),
    profileSha256, graphRevision: state.graph.revision, state: 'running', error: null,
  };
  const binding: Parameters<typeof validateV26PrivateState>[1] = { slots, strategy, profileSha256, own, strategyPolicy, runtimeVersion, stateVersion };
  return { state, binding };
}

async function classify(strategy: Strategy, choice: string | null | Record<string, string | null> = 'question_0',
  qa?: readonly QuestionAnswer[], { roleHistory = false, issueScoped = roleHistory, failClassification = false }:
    TestProfile & { failClassification?: boolean } = {}) {
  const { state, binding } = fixture(strategy, qa, { roleHistory, issueScoped });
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
      if (failClassification) return new Response(null, { status: 502 });
      const payload = JSON.parse(body) as { questions: Record<string, { criteria: Record<string, string> }> };
      const answers = Object.fromEntries(Object.entries(payload.questions).flatMap(([key, { criteria }]) => {
        const labels = Object.keys(criteria);
        const selected = key.startsWith(selectedKey) ? choice !== null && typeof choice === 'object' ? choice[key] : choice
          : key.endsWith('_act') ? 'construe' :
          key.endsWith('_antecedent') ? 'none' : 'expressed';
        if (selected === null || selected === undefined) return [];
        return [[key, { type: 'choice', choice: selected,
          probabilities: Object.fromEntries(labels.map(label => [label, Number(label === selected)])) }]];
      }));
      return Response.json({ model: 'typesafe/jev-1.14', id: 'gen-v26-deferred-qa', usage: { cost: 0.001 }, answers });
    },
  }, own, 2000, { roleHistory });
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

test('v26.3 classifies several answered questions in one call and applies them independently', async () => {
  const questions = [pair, { ...pair, id: 'q:1:2', questionQuote: secondQuestion },
    { ...pair, id: 'q:1:3', questionQuote: thirdQuestion }];
  const choices = { [`${selectedKey}_0`]: 'answered', [`${selectedKey}_1`]: 'answered', [`${selectedKey}_2`]: 'none' };
  const repair = await classify('repair-first', choices, questions, { roleHistory: true });
  const bypass = await classify('bypass-enabled', choices, questions, { roleHistory: true });
  const legacy = await classify('repair-first', 'question_0', questions);
  const issueIndependence = await classify('repair-first', 'question_0', questions, { issueScoped: true });
  assert.deepEqual(issueIndependence.requests, legacy.requests);
  assert.deepEqual(Object.keys(JSON.parse(legacy.requests[0]).questions), ['segment_0_act', 'segment_0_antecedent', selectedKey]);
  assert.deepEqual(bypass.requests, repair.requests);
  const { state, binding, pending, research, requests } = repair;
  assert.equal(requests.length, 2);
  assert.deepEqual(Object.keys(JSON.parse(requests[0]).questions), ['segment_0_act', 'segment_0_antecedent', ...Object.keys(choices)]);
  assert.deepEqual(research.qaAnswer, { aiSeq: 2, questionIds: ['q:1:1', 'q:1:2'] });
  state.aiPublic.pending = pending;
  state.pendingQaAnswer = research.qaAnswer!;
  delete state.deferredAiExtraction;
  issueIndependence.state.aiPublic.pending = pending;
  issueIndependence.state.pendingQaAnswer = research.qaAnswer!;
  delete issueIndependence.state.deferredAiExtraction;
  assert.throws(() => validateV26PrivateState(issueIndependence.state, issueIndependence.binding, events), { code: 'invalid_state' });
  const restored = validateV26PrivateState(JSON.parse(JSON.stringify(state)), binding, events);
  assert.equal(consumeV26DeferredQaAnswer(restored, events), restored);
  const next = consumeV26DeferredQaAnswer(restored, nextEvents);
  assert.deepEqual(next.memory.qa.map(q => q.status), ['answered', 'answered', 'open']);
  assert.deepEqual(next.memory.qa.map(q => q.answer?.turn), [2, 2, undefined]);
  assert.deepEqual(next.memory.common, restored.memory.common);
  validateV26PrivateState(next, binding, nextEvents);
  for (const questionIds of [['q:1:1', 'q:1:1'], ['q:1:1', 'missing']]) {
    assert.throws(() => consumeV26DeferredQaAnswer({ ...restored, pendingQaAnswer: { aiSeq: 2, questionIds } }, nextEvents),
      { code: 'invalid_state' });
  }
});

test('v26.3 classification failure keeps questions open and records the failed stage', async () => {
  const { state, pending, research, requests } = await classify('repair-first', 'none', undefined,
    { roleHistory: true, failClassification: true });
  assert.equal(requests.length, 1);
  assert.deepEqual(state.memory.qa, [pair]);
  assert.equal(research.qaAnswer, undefined);
  assert.equal(pending.status, 'failed');
  assert.deepEqual(pending.reasons, ['ai_function_upstream_error']);
  validateAiPublicState({ ...state.aiPublic, pending }, slots, 2, state.graph);
});

test('v26.3 extraction deadline settles even when the chat transport ignores cancellation', async t => {
  const { state, binding } = fixture('repair-first', undefined, { roleHistory: true });
  const research = v26AiPublicResearch(memo, application);
  let release!: (value: { text: string }) => void;
  const delayed = new Promise<{ text: string }>(resolve => { release = resolve; });
  const watchdog = setTimeout(() => release({ text: '[]' }), 2000);
  t.after(() => { clearTimeout(watchdog); release({ text: '[]' }); });
  let reads = 0;
  const extract = createV26DeferredExtraction({ complete: () => delayed }, {
    readKey: async () => { reads++; throw new Error('unexpected classification'); },
  }, own, 25, { roleHistory: true });
  const pending = await extract(validateV26PrivateState(state, binding, events), events, research);
  assert.equal(pending.status, 'failed');
  assert.deepEqual(pending.reasons, ['ai_extraction_timeout']);
  assert.deepEqual(pending.candidates, []);
  assert.equal(research.qaAnswer, undefined);
  validateAiPublicState({ ...state.aiPublic, pending }, slots, 2, state.graph);

  const saved = structuredClone(research);
  release({ text: '[]' });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(research, saved);
  assert.equal(reads, 0);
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
