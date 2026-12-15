import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChoiceQuestion, JevChoiceInput } from '../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import { fitStructuredInput } from '../dialogue-model/runtime/jev-strategy-trial/input-budget.ts';
import { assertJevLimits, boundedJevAnswers, jevInputDegradation, jevRequestSize, selectBoundedJevChoice } from '../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import { callAll, sendJev } from '../dialogue-model/runtime/jev-strategy-trial/jev-batch.ts';
import { pagePlanRoute } from '../dialogue-model/runtime/jev-strategy-trial/plan-paged.ts';
import { runtimeComparisonScenes, prepareRuntimeScene } from '../dialogue-model/runtime/diagnostics/jev-strategy-trial-4case/real-runtime-modes-compare.ts';

const choice = (criteria: Record<string, string>, instructions = '公開根拠から判断する。'): ChoiceQuestion => ({ type: 'choice', criteria, instructions });
function answers(request: JevChoiceInput, select = (_field: string, labels: string[]) => labels.at(-1)!) {
  assertJevLimits(request);
  return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
    const labels = Object.keys(question.criteria), selected = select(field, labels);
    return [field, { type: 'choice', choice: selected, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === selected)])) }];
  }));
}
const currentText = '名前を変えたい。前の鳥と同じ図形で、首下げた馬にしない？';
const currentId = `q_116_0_${currentText.length}`;
const currentQuote = { id: currentId, turn: 116, speaker: 'human', start: 0, end: currentText.length, text: currentText };
function longState() {
  return {
    task: '相手と見え方をすり合わせ、図形の共通の呼び名を決める。', condition: 'repair-first',
    currentHuman: [currentQuote], latestAi: null, figures: ['s-a', 's-b'],
    subjects: [{ id: 'current_issue', evidence: [currentId], point: currentText }, ...Array.from({ length: 130 }, (_, i) => ({
      id: `old_${i}`, evidence: [`q_${i + 1}_0_400`], point: `前の論点 ${i} ` + '説明'.repeat(200),
    }))],
    evidence: { currentHuman: [currentId], latestAi: null, quotes: {
      [currentId]: currentQuote,
      ...Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`q_${i + 1}_0_400`, { speaker: 'ai', text: '説明'.repeat(200) }])),
    } },
  };
}

test('ordinary requests retain exact bytes and pressure never edits source memory', () => {
  const exact = '{ "task": "命名", "currentHuman": [] }';
  assert.deepEqual(fitStructuredInput(exact, { maxChars: 40_000 }), { state: exact, report: null });
  const original = longState(), before = structuredClone(original), serialized = JSON.stringify(original);
  assert.ok(serialized.length > 40_000);
  const result = fitStructuredInput(serialized, { maxChars: 40_000, focusText: `current_issue ${currentId}` });
  const sent = JSON.parse(result.state);
  assert.ok(result.report && result.state.length <= 40_000);
  assert.deepEqual(sent.currentHuman, [currentQuote]);
  assert.equal(sent.condition, 'repair-first');
  assert.deepEqual(sent.evidence.quotes[currentId], currentQuote);
  assert.deepEqual(sent.subjects.map((row: { id: string }) => row.id), ['current_issue']);
  assert.equal(sent.inputBudget.judgmentIncomplete, true);
  assert.match(sent.inputBudget.guide, /ずれがない・解決済み・無関係・命名合意の証拠ではない/u);
  assert.deepEqual(original, before);
});

test('one relevant huge quote is an explicit excerpt while the current turn remains complete and IDs resolve', async () => {
  const oldId = 'q_1_0_100000';
  const state = { task: '命名', condition: 'bypass-enabled', currentHuman: [currentQuote], figures: ['s-a'],
    evidence: { currentHuman: [currentId], quotes: { [currentId]: currentQuote, [oldId]: { speaker: 'ai', text: '古い根拠'.repeat(25_000) } } },
    subjects: [{ id: 'current_issue', evidence: [oldId, currentId], point: '同じ図形の候補' }],
  };
  const input = { state: JSON.stringify(state), questions: { action: choice({ uncertain: '根拠を保留', repair: `論点 current_issue の ${oldId} と ${currentId} を比較` }) } };
  const source = structuredClone(input);
  const result = await boundedJevAnswers(input, async request => {
    const parsed = JSON.parse(request.state);
    assert.deepEqual(parsed.currentHuman, [currentQuote]);
    assert.equal(parsed.condition, 'bypass-enabled');
    assert.ok(parsed.evidence.quotes[oldId]);
    assert.equal(parsed.evidence.quotes[oldId].text, undefined);
    assert.match(parsed.evidence.quotes[oldId].anchoredExcerpt, /省略/u);
    assert.equal(jevInputDegradation(request)?.judgmentIncomplete, true);
    return answers(request, () => 'uncertain');
  });
  assert.equal(result.answers.action.choice, 'uncertain');
  assert.equal(result.inputDegradations?.length, 1);
  assert.deepEqual(input, source);
});

test('a latest utterance larger than the entire budget still sends valid JSON and an explicit incomplete quote', async () => {
  const text = '先頭の条件。' + '🐴'.repeat(50_000) + '最後の質問は名前を変えてよいか。';
  const id = `q_4_0_${text.length}`;
  const state = { task: '命名', condition: 'repair-first', currentHuman: [id], evidence: {
    currentHuman: [id], quotes: { [id]: { id, speaker: 'human', text } },
  } };
  let count = 0;
  await sendJev({ state: JSON.stringify(state), questions: { reply: choice({ answer: `現在の ${id} に応答する` }) } }, async request => {
    count++;
    const sent = JSON.parse(request.state), quote = sent.evidence.quotes[id];
    assert.ok(request.state.length <= 40_000);
    assert.equal(sent.condition, 'repair-first');
    assert.equal(quote.text, undefined);
    assert.ok(quote.anchoredExcerpt.startsWith('先頭の条件。'));
    assert.ok(quote.anchoredExcerpt.endsWith('最後の質問は名前を変えてよいか。'));
    assert.equal(quote.anchoredExcerpt.isWellFormed(), true);
    assert.equal(sent.inputBudget.mode, 'minimal');
    return answers(request);
  });
  assert.equal(count, 1);
  assert.equal(state.evidence.quotes[id].text, text);
});

test('over 40k state, 128 fields and 256 choices retains every field and evaluates every offered label', async () => {
  const questions = Object.fromEntries(Array.from({ length: 132 }, (_, i) => [`field_${i}`, choice({ unsure: '未確定', agreed: '合意' })]));
  questions.wide = choice(Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`c${i}`, `現在の図形候補${i}`])));
  const visited = new Set<string>();
  let calls = 0;
  const result = await sendJev({ state: JSON.stringify(longState()), questions }, async request => {
    assert.ok(++calls < 150);
    for (const [field, question] of Object.entries(request.questions)) for (const label of Object.keys(question.criteria)) visited.add(`${field}/${label}`);
    return answers(request);
  });
  assert.deepEqual(Object.keys(result as object), Object.keys(questions));
  assert.equal(visited.size, 132 * 2 + 300);
  assert.equal((result as Record<string, { choice: string }>).wide.choice, 'c299');
});

test('an indivisible question body above 1 MiB uses marked excerpts and keeps its choice labels', async () => {
  const huge = '\\"輪郭🐦'.repeat(100_000);
  const question = choice({ uncertain: huge, repair: '根拠のない確定を避ける' }, huge);
  const seen: JevChoiceInput[] = [];
  const result = await selectBoundedJevChoice(JSON.stringify({ task: '命名', currentHuman: [currentQuote] }), 'action', question, async request => {
    seen.push(request);
    assert.ok(jevRequestSize(request).bodyBytes <= 1_048_576);
    return answers(request, (_field, labels) => labels.includes('repair') ? 'repair' : labels[0]);
  });
  assert.equal(result.choice, 'repair');
  assert.ok(seen.length > 0 && seen.length <= 3);
  assert.ok(result.inputDegradations?.some(row => row.questionFields?.includes('action')));
});

test('triage callAll no longer asserts before applying the request-only budget', async () => {
  const request = { state: JSON.stringify(longState()), questions: { triage_current_issue: choice({ active: '今の論点', uncertain: '不明', unrelated: '無関係' }) } };
  const result = await callAll([request, request], async sent => answers(sent, () => 'uncertain'));
  assert.equal(result.length, 2);
  assert.equal((result[0] as Record<string, { choice: string }>).triage_current_issue.choice, 'uncertain');
});

test('plan route with one question, one choice and oversized common material completes with auditable degradation', async () => {
  const scene = runtimeComparisonScenes().find(scene => scene.id === 'P50_old_revisit')!;
  const original = prepareRuntimeScene(scene).route;
  const state = JSON.parse(original.state);
  state.archiveDetail = '過去の詳細。'.repeat(30_000);
  state.condition = 'repair-first';
  let calls = 0;
  const result = await pagePlanRoute({ state: JSON.stringify(state), questions: { turn_plan: { ...original.questions.turn_plan, criteria: Object.fromEntries(Object.entries(original.questions.turn_plan.criteria).slice(0, 1)) } } }, {}, async request => {
    calls++;
    assert.equal(JSON.parse(request.state).condition, 'repair-first');
    return answers(request);
  }, new Map());
  assert.equal(calls, 1);
  assert.ok(result.answers.turn_plan);
  assert.equal(result.inputDegradations?.length, 1);
});
