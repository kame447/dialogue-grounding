import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChoiceQuestion, JevChoiceInput } from '../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import type { PublicTurn, Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import { runtimeComparisonScenes, prepareRuntimeScene } from '../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/real-runtime-modes-compare.ts';
import { V34_RUNTIME_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { assertJevLimits, classifyTurnError, jevLimitEvent, jevRequestHash, selectBoundedJevChoice, selectGroupedJevChoice } from '../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import { pagePlanDetails, pagePlanRoute } from '../dialogue-model/runtime/jev-strategy-trial/plan-paged.ts';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { splitTerraFixedMaterial } from '../dialogue-model/runtime/jev-strategy-trial/generation.ts';
import { createTrialTurns } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import type { PreparedLocalJevStrategyTrial } from '../dialogue-model/runtime/jev-strategy-trial/local-trial.ts';
import { rotationMemoryPin } from '../dialogue-model/runtime/stimuli/rotation-memory.ts';
import { anchors, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';

const menu = (criteria: Record<string, string>): ChoiceQuestion => ({ type: 'choice', instructions: '公開資料を比較して選ぶ。', criteria });
const alternatives = (count: number, text = '根拠を比較する。') => Object.fromEntries(Array.from({ length: count }, (_, index) => [`c${index}`, `${index} ${text}`]));
function answers(request: JevChoiceInput, choose: (field: string, labels: string[]) => string = (_, labels) => labels[0]) {
  assertJevLimits(request);
  return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
    const labels = Object.keys(criteria);
    const choice = choose(field, labels);
    assert.ok(labels.includes(choice), `${field}: ${choice}`);
    return [field, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])), confidence: .75 }];
  }));
}
const chooseLast = (_field: string, labels: string[]) => labels.at(-1)!;

const trial: PreparedLocalJevStrategyTrial = {
  approval: {
    schemaVersion: 'v34_local_trial_approval_v1', participantDialogueProfile: 'participant_dialogue_v34_jev_strategy_trial',
    runtimeVersion: V34_RUNTIME_VERSION, stateVersion: 'dialogue_v34_state_v1', memoryVersion: 'v34_memory_v1',
    generationVersion: 'terra_generation_v34_jev_strategy_v2', strategyPolicy: 'v34_scoped_hold_carry_intervention_v2',
    comparisonProjectionVersion: 'v34_comparison_projection_v1', approvedAt: observationMemo.observedAt,
    rotationMemory: rotationMemoryPin(), comparisonPin: { version: 'tangram_comparison_memory_v1', digest: 'fixture', fileSha256: 'fixture' },
    comparisonProjectionSha256: 'fixture', observationMemoSha256: 'fixture', ownAssetsSha256: 'fixture',
    syntheticMaterialSha256: 'fixture', sha256: 'fixture',
    modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra-2026-11-01', jevModelId: 'typesafe/jev-1.14-20261014' },
    terraServiceTierPolicy: null, progressMode: 'facts_and_judgment', planStateMode: 'compact_with_evidence',
    timeouts: { localMs: 1000, observationMs: 1000, decisionMs: 1000, generationMs: 1000 },
  },
  own: { ownAnchors: anchors, ownImage }, observationMemo,
  comparisonIndex: { recognition: { guide: '合成比較の資料', figures: {}, pairDifferences: [], differenceTexts: [] }, groups: [], featureSources: {}, relations: {} },
};
const runtimeOptions = { strictPrestage: true, disableAutoMerge: true };
const choiceWith = (request: JevChoiceInput, field: string, wanted: string, labels: string[]) => labels.find(label => request.questions[field].criteria[label].includes(wanted)) ?? labels[0];

test('direct bytes, flat groups retain none, and restoration distinguishes true zero from elimination', async () => {
  const direct = menu({ none: '該当なし。', ...alternatives(4) });
  const received: JevChoiceInput[] = [];
  const ordinary = await selectBoundedJevChoice('{ "case": 1 }', 'field', direct, async request => {
    received.push(request);
    return answers(request, chooseLast);
  });
  assert.deepEqual(received, [{ state: '{ "case": 1 }', questions: { field: direct } }]);
  assert.deepEqual(ordinary.eliminatedLabels, []);
  assert.equal(ordinary.choice, 'c3');
  assert.equal(ordinary.probabilities.c0, 0);
  const huge = menu({ none: '該当なし。', ...alternatives(300) });
  const checks = new Set<string>();
  const best = await selectBoundedJevChoice('{}', 'field', huge, async request => answers(request, (_, labels) => {
    assert.ok(labels.includes('none'));
    labels.forEach(label => checks.add(label));
    return labels.at(-1)!;
  }));
  assert.equal(checks.size, 301);
  assert.equal(best.choice, 'c299');
  assert.ok(best.rounds >= 2);
  assert.equal(best.confidence, .75);
  assert.ok(best.eliminatedLabels.includes('c0'));
  assert.ok(!best.eliminatedLabels.includes('c254') && best.probabilities.c254 === 0);
  const none = await selectBoundedJevChoice('{}', 'field', huge, async request => answers(request, (_, labels) => {
    assert.ok(labels.includes('none'));
    return 'none';
  }));
  assert.equal(none.choice, 'none');
  assert.equal(none.eliminatedLabels.length, 300);
});

test('two individually legal finalists use a finite anchored comparison when their joint body is oversized', async () => {
  const large = '輪郭の根拠。'.repeat(38_000);
  const question = menu({ a: `一本 q_1_0_1 ${large}`, b: `二本 q_2_0_1 ${large}` });
  assert.deepEqual(jevLimitEvent({ state: '{}', questions: { field: question } })?.exceeded, ['bodyBytes']);
  const calls: JevChoiceInput[] = [];
  const send = async (request: JevChoiceInput) => {
    calls.push(request);
    assert.ok(calls.length <= 3);
    return answers(request, chooseLast);
  };
  const result = await selectBoundedJevChoice('{}', 'field', question, send);
  assert.equal(result.choice, 'b');
  assert.equal(result.summaryFinalistComparison, true);
  assert.equal(calls.length, 3);
  assert.ok(calls[2].questions.field.criteria.a.includes('q_1_0_1'));
  assert.ok(calls[2].questions.field.criteria.b.includes('q_2_0_1'));
  calls.length = 0;
  const grouped = await selectGroupedJevChoice('{}', '根拠を選ぶ。', [
    { id: 'group', description: '同じ論点', choices: question.criteria },
  ], async request => { calls.push(request); assert.ok(calls.length <= 5); return answers(request, chooseLast); });
  assert.deepEqual(grouped, { groupId: 'group', choiceId: 'b', summaryFinalistComparison: true });
});

test('decisions use semantic errors and the full normalized request for their per-send cache key', () => {
  const a = { state: '{"second": 2, "first": 1}', questions: { field: menu({ a: 'a', b: 'b' }) } };
  const b = { state: '{ "first": 1, "second": 2 }', questions: { field: menu({ b: 'b', a: 'a' }) } };
  assert.equal(jevRequestHash(a), jevRequestHash(b));
  assert.notEqual(jevRequestHash(a), jevRequestHash({ ...b, state: '{}' }));
  for (const error of [{ status: 400, error: 'invalid_request' }, new TypeError('invalid_v36_turn_checkpoint'), new Error('missing_runtime_waiting_evidence')])
    assert.equal(classifyTurnError(error), 'deterministic');
  for (const error of [{ status: 503, code: 'invalid_request' }, new Error('unsafe_generation'), new Error('invalid_upstream_response'), new Error('timeout')])
    assert.equal(classifyTurnError(error), 'transient');
});

const comparisonScene = runtimeComparisonScenes().find(scene => scene.id === 'P50_old_revisit')!;

test('route nominations are per field, protected waiting issues have no dummy send, and elimination is auditable', async () => {
  const original = prepareRuntimeScene(comparisonScene).route;
  const state = JSON.parse(original.state);
  const ids: string[] = state.onIssues.map((row: { id: string }) => row.id);
  const protectedId = ids.at(-1)!;
  const labels = Object.fromEntries(ids.slice(0, -1).map((id, index) => [`c${index}`, id]));
  const fields = ['revisit_destination', 'advance_destination', 'human_destination'];
  const questions = { turn_plan: original.questions.turn_plan, route_policy: menu(alternatives(300, '経路の根拠。'.repeat(220))), ...Object.fromEntries(fields.map(field => [field,
    menu(Object.fromEntries(Object.entries(labels).map(([label, id]) => [label, `論点 ${id} へ移る。`])))])) };
  const seen = new Map(fields.map(field => [field, new Set<string>()]));
  const result = await pagePlanRoute({ state: original.state, questions }, Object.fromEntries(fields.map(field => [field, labels])), async (request, stage, issueIds) => {
    assert.ok(Object.keys(request.questions).every(field => !field.startsWith('waiting_review_')));
    assert.ok(!issueIds.includes(protectedId));
    if (stage === 'route_page') for (const [field, question] of Object.entries(request.questions)) {
      const facts = JSON.parse(request.state);
      for (const label of Object.keys(question.criteria)) {
        seen.get(field)?.add(label);
        const row = facts.progress.issueFacts.find((value: any) => value.issue.id === labels[label]);
        assert.ok(row);
        assert.ok(row.quoteIds.every((quote: string) => facts.evidence.quotes[quote]));
      }
    }
    return answers(request, chooseLast);
  }, new Map());
  assert.deepEqual(result.excludedWaitingIssues, [{ id: protectedId, reason: 'protected_or_non_destination' }]);
  for (const field of fields) {
    assert.deepEqual([...seen.get(field)!], Object.keys(labels));
    assert.ok(result.pagedEliminatedLabels[field].length > 0);
    assert.ok(result.pagedEliminatedLabels[field].every(label => result.answers[field].probabilities[label] === 0));
    assert.ok(!result.pagedEliminatedLabels[field].includes(result.answers[field].choice));
  }
  assert.equal(result.answers.route_policy.choice, 'c299');
  assert.ok(result.pagedEliminatedLabels.route_policy.includes('c0'));
});

test('detail pages cover more than 128 fields and preserve all 300 alternatives with a body above 1 MiB', async () => {
  const original = prepareRuntimeScene(comparisonScene).route;
  const state = JSON.parse(original.state);
  const issueId: string = state.onIssues[0].id;
  const questions = { heavy: menu({ none: '該当なし。', ...alternatives(300, '根拠。'.repeat(420)) }),
    ...Object.fromEntries(Array.from({ length: 130 }, (_, index) => [`row_${index}`, menu({ repair: 'この論点に応じる。' })])) };
  const input = { state: original.state, questions };
  assert.deepEqual(jevLimitEvent(input)?.exceeded, ['stateChars', 'questions', 'maxChoices', 'bodyBytes']);
  const all = new Set<string>();
  const evidence = state.progress.issueFacts.find((row: any) => row.issue.id === issueId).quoteIds;
  const result = await pagePlanDetails(input, Object.fromEntries(Object.keys(questions).map(field => [field, [issueId]])),
    async (request, _, ids) => {
      assert.deepEqual(ids, [issueId]);
      const quotes = JSON.parse(request.state).evidence.quotes;
      for (const id of evidence) assert.deepEqual(quotes[id], state.evidence.quotes[id]);
      return answers(request, (field, labels) => {
        labels.forEach(label => all.add(`${field}/${label}`));
        if (field === 'heavy') assert.ok(labels.includes('none'));
        return labels.at(-1)!;
      });
    }, new Map());
  assert.equal(all.size, 431);
  assert.equal(Object.keys(result.answers).length, 131);
  assert.equal(result.answers.heavy.choice, 'c299');
  assert.ok(result.pagedEliminatedLabels.heavy.includes('c0'));
});

test('after a third bounded plan send fails, a retry only sends the remaining Jev requests', async () => {
  const scene = comparisonScene;
  const stored = new Map<string, unknown>();
  const beforeFailure: string[] = [];
  const retried: string[] = [];
  let fail = true;
  const runtime = createTrialTurns(trial, {
    async jev(request, stage) {
      if (stage === 'plan') {
        const hash = jevRequestHash(request);
        (fail ? beforeFailure : retried).push(hash);
        if (fail && beforeFailure.length === 3) throw new Error('request_failed');
      }
      return answers(request, (field, labels) => field.startsWith('link_') ? 'unrelated' : field === 'turn_plan' && labels.includes('revisit') ? 'revisit' :
        field === 'revisit_destination' ? choiceWith(request, field, '論点 o0 ', labels) : labels[0]);
    },
    generate: async () => '前の切れ込みを見ましょう。',
  }, { ...runtimeOptions, jevCallCache: { get: hash => stored.get(hash), async set(hash, answer) { stored.set(hash, answer); } } });
  const prior = { ...scene.memory,
    issues: [...scene.memory.issues, ...scene.memory.issues.slice(0, 30).map(issue => ({ ...issue, id: `extra_${issue.id}` }))] };
  const input = { task: '同じ図形の名前を決める。', publicTurns: scene.publicTurns, prior };
  const first = await runtime.runTurn(input, 'repair-first');
  assert.equal(first.status, 'failed');
  assert.equal(beforeFailure.length, 3);
  assert.ok(stored.has(beforeFailure[0]) && stored.has(beforeFailure[1]) && !stored.has(beforeFailure[2]));
  fail = false;
  const second = await runtime.runTurn(input, 'repair-first');
  assert.equal(second.status, 'published');
  assert.deepEqual(retried.slice(0, 1), beforeFailure.slice(2));
  assert.ok(!retried.includes(beforeFailure[0]) && !retried.includes(beforeFailure[1]));
});

test('one active issue with a 2,000-char human turn, a 12,000-char AI turn and 300 old criteria reaches both conditions', { timeout: 15_000 }, async () => {
  const human = '境界'.repeat(1000);
  const ai = '回答'.repeat(6000);
  const history: PublicTurn[] = Array.from({ length: 300 }, (_, i) => ({ turn: i + 1, speaker: i % 2 === 0 ? 'human' : 'ai', text: `公開根拠の断片${i + 1}です。` }));
  history.push({ turn: 301, speaker: 'ai', text: ai }, { turn: 302, speaker: 'human', text: human });
  const saved = history.slice(0, -2).map(({ turn, text }) => `q_${turn}_0_${text.length}` as const);
  const prior = createTrialMemory({ newIssues: [{ id: 'long_issue', point: history[0].text, figures: [anchors[0].id], evidence: saved,
    gap: { origin: 'explicit', quoteId: saved[0], aspect: 'whole' } }] });
  const comparisonIndex = { ...trial.comparisonIndex, recognition: { ...trial.comparisonIndex.recognition,
    figures: Object.fromEntries(anchors.map((anchor, index) => [anchor.id, { 輪郭: [
      [`visual_${index}`, '自側の観察。'.repeat(550)] as const,
    ] }])),
  } };
  const traces: string[][] = [];
  for (const condition of ['repair-first', 'bypass-enabled'] satisfies Strategy[]) {
    const jev: string[] = [];
    const checked = new Set<string>();
    const runtime = createTrialTurns({ ...trial, comparisonIndex }, {
      async jev(request, stage) {
        jev.push(JSON.stringify({ stage, request }));
        assertJevLimits(request);
        const state = JSON.parse(request.state);
        const fields = Object.keys(request.questions);
        if (stage === 'prestage' && !fields.every(field => field.startsWith('triage_'))) {
          assert.equal(state.evidence.quotes[`q_302_0_${human.length}`]?.text, human);
          assert.equal(state.evidence.quotes[`q_301_0_${ai.length}`]?.text, ai);
          for (const field of fields.filter(key => key.startsWith('resolve_saved_quote_'))) {
            for (const label of Object.keys(request.questions[field].criteria).filter(label => label !== 'none')) {
              checked.add(label);
              const original = history.find(row => label === `q_${row.turn}_0_${row.text.length}`);
              assert.equal(state.evidence.quotes[label]?.text, original?.text);
            }
          }
        }
        return answers(request, (field, labels) => field.startsWith('triage_') ? 'active' : field.startsWith('link_') ? 'continues' : labels[0]);
      }, generate: async ({ messages }) => {
        const fixed = messages.filter(message => message.role === 'system' && typeof message.content === 'string' && message.content.startsWith('{'));
        assert.ok(fixed.length > 1);
        for (const { content } of fixed) {
          assert.ok(typeof content === 'string' && content.length <= 20_000);
          assert.ok(JSON.parse(content).path.length > 0);
        }
        return '輪郭を見直しましょう。';
      },
    }, runtimeOptions);
    const result = await runtime.runTurn({ task: '図形を見比べる。', publicTurns: history, prior }, condition);
    assert.equal(result.status, 'published');
    assert.equal(checked.size, 300);
    assert.ok(jev.some(request => request.includes('"stage":"plan_details"')));
    traces.push(jev);
  }
  assert.deepEqual(traces[0], traces[1]);
});

test('Terra fixed material keeps all JSON values across semantic boundaries and preserves the ordinary bytes', () => {
  const small = { 課題: '見比べる。', 観察: [1, 2] };
  assert.deepEqual(splitTerraFixedMaterial(small), [{ role: 'user', content: JSON.stringify(small) }]);
  const material = { 課題: 'フィギュアを見比べる。', 観察: Array.from({ length: 25 }, (_, i) => ({ i, note: '特に長い輪郭。'.repeat(150) })),
    共有発話: '"\\🪐。'.repeat(4000) };
  const messages = splitTerraFixedMaterial(material);
  assert.ok(messages.length >= 4);
  const assembled = { 課題: '', 観察: [] as typeof material.観察, 共有発話: '' };
  for (const message of messages) {
    assert.equal(message.role, 'system');
    assert.ok(typeof message.content === 'string' && message.content.length <= 20_000);
    const part = JSON.parse(message.content);
    const property = part.path[0] as keyof typeof material;
    if (property === '観察') assembled.観察.splice(part.startIndex, part.material.length, ...part.material);
    else if (property === '課題') assembled.課題 = part.material;
    else {
      assert.equal(part.startOffset, assembled.共有発話.length);
      assembled.共有発話 += part.material;
    }
  }
  assert.deepEqual(assembled, material);
});

test('native prestage naming and QA return their original labels after oversized menus', async () => {
  const old = Array.from({ length: 6 }, (_, index) => ({ turn: index + 1, speaker: 'ai' as const, text: `候補の名は鳥${index}です。` }));
  const question = { turn: 7, speaker: 'ai' as const, text: '翼がありますか？' };
  const current = { turn: 8, speaker: 'human' as const, text: Array.from({ length: 20 }, (_, index) => `確認点${index}。`).join('') };
  const prior = createTrialMemory({
    naming: { agreements: [], withdrawals: [], proposals: old.map(({ turn, text }, index) => ({ figureId: anchors[0].id, proposedBy: 'ai',
      name: `鳥${index}`, turn, quoteId: `q_${turn}_0_${text.length}` })) },
    qa: [{ id: 'wing', questionQuoteId: `q_7_0_${question.text.length}`, issueId: null,
      status: 'open', figures: [anchors[0].id], answer: null }],
  });
  const seen = { naming_0: new Set<string>(), qa_0: new Set<string>() };
  const runtime = createTrialTurns(trial, { async jev(input) {
    const state = JSON.parse(input.state);
    return answers(input, (field, labels) => {
      if (field !== 'naming_0' && field !== 'qa_0') return labels[0];
      assert.ok(labels.includes('none'));
      for (const label of labels) {
        seen[field].add(label);
        for (const id of input.questions[field].criteria[label].match(/q_\d+_\d+_\d+/gu) ?? []) assert.ok(state.evidence.quotes[id]?.text);
      }
      if (field === 'naming_0') return labels.find(label => /^agree_full_6_/u.test(label)) ?? 'none';
      return labels.find(label => label.startsWith('mixed_')) ?? 'none';
    });
  } }, runtimeOptions);
  const prepared = await runtime.prepareTurn({ task: '呼び名と翼を確認する。', publicTurns: [...old, question, current], prior });
  for (const field of ['naming_0', 'qa_0'] as const) {
    const labels = Object.keys(prepared.prestageRequest.questions[field].criteria);
    assert.ok(labels.length > 300);
    assert.deepEqual(seen[field], new Set(labels));
  }
  assert.equal(prepared.recognition.status, 'ok');
  if (prepared.recognition.status !== 'ok') assert.fail();
  assert.ok(prepared.recognition.naming.some(decision => decision.kind === 'agree' && decision.proposal.name === '鳥5'));
  assert.equal(prepared.recognition.evidence.qa[0].answer?.polarity, 'mixed');
});
