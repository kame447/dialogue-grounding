import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { participantUsageChoices } from '../workers/research-ai-proxy/src/participant-transport.ts';
import { splitTerraFixedMaterial } from '../dialogue-model/runtime/jev-strategy-trial/generation.ts';
import { V41_AGREED_INSTRUCTIONS, V41_SELECTION_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { LONG_NAME, validationScenes } from '../dialogue-model/runtime/diagnostics/v40-vision-validation/cases.ts';
import { outcome, prepareCCases, selectedCCases } from '../dialogue-model/runtime/diagnostics/v41-validation/c-live.ts';
import { additions, probes } from '../dialogue-model/runtime/diagnostics/v41-validation/scenes.ts';
import { capturePair } from '../dialogue-model/runtime/diagnostics/v41-validation/mock-worker.ts';
import { material } from '../dialogue-model/runtime/diagnostics/v41-validation/pair.ts';
import { readAgreed, type Capture } from '../dialogue-model/runtime/diagnostics/v41-validation/audit.ts';
import { selectWithJev, type JevRecord, type JevRecorder, type JevProxy } from '../dialogue-model/runtime/diagnostics/v41-validation/jev-selection.ts';

const model = 'typesafe/jev-1.14-20261014';
const env = {
  PARTICIPANT_MODEL_PIN_JSON: JSON.stringify({ schemaVersion: 'participant_model_pin_v1', jevModelId: model,
    lunaModelId: 'gpt-6-luna-2026-10-01', terraModelId: 'gpt-6.1-terra-2026-11-01' }),
  DIALOGUE_MODEL: 'gpt-6-luna', VISION_MODEL: 'gpt-6.1-terra', RESEARCH_DECISIONS_ENABLED: 'true',
  RESEARCH_PROXY_TOKEN: 'synthetic-v41-choices-test'.repeat(2), UPSTREAM_API_KEY: 'synthetic',
  OPENROUTER_DECISIONS_API_KEY: 'sk-or-synthetic-v41-choices-mock',
};
// CI has only the model-facing sections. Local validation can check all excluded lines too.
const lines = process.env.V41_AGREED_PATH ? readAgreed(process.env.V41_AGREED_PATH)
  : V41_AGREED_INSTRUCTIONS.split('\n').concat(Array.from({ length: 62 }, (_, i) => 'excluded_line_' + (129 + i)));
const section = (a: number, b: number) => lines.slice(a - 1, b).join('\n') + '\n';
const usage = { cost: 0.001, prompt_tokens: 123, completion_tokens: 4 };
function mock(choices: Record<string, string> = {}) {
  const rows: JevRecord[] = [], bodies: string[] = [];
  const proxy: JevProxy = {
    participantUsageChoices(payload, expected) {
      return participantUsageChoices(env, payload, expected, async (_, init) => {
        const body = String(init?.body);
        bodies.push(body);
        const { questions } = JSON.parse(body) as JevRecord['request'];
        const answers = Object.fromEntries(Object.entries(questions).map(([key, question]) => {
          const labels = Object.keys(question.criteria);
          const probabilities = Object.fromEntries(labels.map((label, i) => [label, i === 0 ? 0.91 : 0.01]));
          return [key, { type: 'choice', choice: choices[key] ?? labels[0], probabilities, confidence: 0.33 }];
        }));
        return Response.json({ id: 'gen-test', model, usage, answers });
      });
    },
  };
  const record: JevRecorder = { lines, check() {}, write(row) { rows.push(row); } };
  return { proxy, record, rows, bodies };
}

const evaluation = (id: string) => ({ id, progress: 'partial', transition: 'narrowed', partnerContinuation: 'unknown',
  continuation: 'low', benefitElsewhere: 'high', namingImpact: 'can_proceed' });
// v41 C: Terra's C material carries the code-built candidates; the Jev arm asks over exactly those.
const gapRow = (id: string) => ({ id, gap: 'explicit', actions: ['repair_now', 'carry', 'practical'], previousAiHold: false });
const undeterminedRow = (id: string) => ({ id, gap: 'undetermined', actions: ['hold', 'gather', 'carry'], previousAiHold: true });
const offer = (handling: { id: string; actions: string[] }[], revisit: string[], aspects?: object[]) => ({ handling,
  movement: { kinds: ['stay', 'advance', ...revisit.length ? ['revisit'] : []], revisit,
    newFigure: handling.filter(h => h.actions.includes('carry')).map(h => ({ issueId: h.id, figureIds: ['s-0002', 's-0003'] })),
    ...aspects && { aspects } } });
const base = { evaluate: ['a'], decide: ['a'], revisitCandidates: ['b', 'c'], evaluations: [evaluation('a')],
  candidates: offer([gapRow('a')], ['b', 'c']) };
const messages = (state: object): Capture['messages'] => [
  { role: 'system', content: V41_SELECTION_INSTRUCTIONS }, ...splitTerraFixedMaterial(state),
];

test('all mock scenes pass the preflight and real proxy validation whenever C is called', async () => {
  const samples = {} as Parameters<typeof probes>[0];
  for (const id of additions) samples[id] = id.startsWith('p3-') ? ['fixture_' + id]
    : [id === 'accept' ? LONG_NAME : 'prefix', 'fixture_' + id];
  const cases = probes(samples, 'v41');
  assert.equal(cases.length, 24);
  for (const { scene, mockAction } of cases) {
    const { captures } = await capturePair(scene, mockAction, 'v41');
    const selections = captures.filter(c => c.stage === 'selection');
    assert.equal(selections.length, scene.expected.selection === 'not_called' ? 0 : 1, scene.id);
    for (const c of selections) {
      const { proxy, record, bodies, rows } = mock();
      let checked = false;
      record.check = wire => {
        assert.equal(bodies.length, 0);
        assert.ok(!JSON.stringify(wire).includes(scene.id));
        checked = true;
      };
      const result = await selectWithJev(proxy, model, c.messages, record);
      assert.ok('text' in result && checked);
      assert.equal(bodies.length, 1);
      assert.equal(bodies[0], JSON.stringify(rows[0].request));
      assert.equal(rows[0].requestSha256, createHash('sha256').update(bodies[0]).digest('hex'));
      assert.equal(rows[0].request.state, c.messages[1].content);
      assert.equal(rows[0].request.model, 'typesafe/jev-1.14');
    }
  }
});

test('fixed C requests round-trip through Jev with the same point, eligible moves and condition projections', async () => {
  const cases: [string, Record<string, string>, string | null, string[]][] = [
    ['p1-or-p4', { handling_1: 'carry', movement: 'revisit_1' }, 'legs', ['repair_now']],
    ['p3-new', { handling_1: 'hold' }, null, ['gather']],
    ['p3-repeat', { handling_1: 'hold', movement: 'stay' }, null, ['gather']],
    ['handover', { handling_1: 'carry', movement: 'stay' }, 'ai_choice:s-1002,s-1003', ['repair_now']],
    ['figure-pass', { movement: 'revisit_1' }, 'legs', []],
    ['aspect-shape-axis', { handling_1: 'carry', handling_2: 'carry', movement: 'aspect_3' }, 'aspect:s-1001:naming', ['repair_now', 'repair_now']],
    ['aspect-axis-shape', { handling_1: 'carry', handling_2: 'carry', movement: 'aspect_3' }, 'aspect:s-1001:naming', ['repair_now', 'repair_now']],
    ['p4-without-p1', { handling_1: 'carry', movement: 'aspect_3' }, 'aspect:s-1003:naming', ['gather']],
  ];
  for (const [name, answers, destination, refused] of cases) {
    const [{ c, request, selection }] = prepareCCases(selectedCCases('ccase-' + name));
    const { proxy, record, rows } = mock(answers);
    const result = await selectWithJev(proxy, model, request.messages, record);
    assert.ok('text' in result, c.id);
    const { state, questions } = rows[0].request;
    assert.equal(state, request.messages[1].content);
    assert.deepEqual(Object.keys(questions), Object.keys(answers), c.id);
    const { recognized, candidates } = JSON.parse(state);
    const decision = selection.decode(result.text);
    const { plan } = decision.selected;
    assert.equal(plan.issues.length, candidates.handling.length);
    for (const [i, { subject, action }] of plan.issues.entries()) {
      const key = 'handling_' + (i + 1);
      assert.deepEqual(Object.keys(questions[key].criteria), candidates.handling[i].actions);
      assert.equal(action.kind, answers[key]);
      assert.equal(subject.id, candidates.handling[i].id);
      assert.equal(subject.point, recognized.gaps.find((g: { id: string }) => g.id === subject.id).point);
    }
    const { choice, projection } = outcome(decision);
    assert.equal(choice.to, destination, c.id);
    if (destination === 'legs') {
      assert.equal(plan.destinationSubject?.id, destination);
      assert.equal(plan.destinationSubject?.point, c.prior.issues.find(i => i.id === destination)!.point);
    }
    assert.deepEqual(projection['repair-first'].issues.map(([, action]) => action), refused);
    assert.equal(projection['repair-first'].root, name === 'figure-pass' ? 'revisit' : 'stay');
  }
});

test('split state, every B field, exact instructions and per-label probabilities survive the RPC', async () => {
  const state = { publicTurns: [{ text: '甲'.repeat(9000) }, { text: '乙'.repeat(9000) },
    { text: '丙'.repeat(9000) }], ...base, decide: ['a', 'z'], evaluate: ['a', 'z'],
    evaluations: [evaluation('z'), { ...evaluation('a'), progress: 'none' }],
    candidates: offer([gapRow('a'), undeterminedRow('z')], ['b', 'c']) };
  const { proxy, record, rows } = mock({ handling_1: 'carry', handling_2: 'hold', movement: 'revisit_2' });
  const result = await selectWithJev(proxy, model, messages(state), record);
  assert.ok('text' in result);
  assert.deepEqual(JSON.parse(result.text), { handling: [{ id: 'a', action: 'carry' }, { id: 'z', action: 'hold' }],
    movement: { kind: 'revisit', issueId: 'c', choose: 'none', figureId: null, aspect: null } });
  assert.deepEqual([result.inputTokens, result.outputTokens], [123, 4]);
  const [row] = rows;
  assert.equal(row.request.state, JSON.stringify(state));
  assert.deepEqual(row.usage, usage);
  assert.equal(row.id, 'gen-test');
  assert.equal(row.model, model);
  assert.ok(row.elapsedMs >= 0);
  assert.deepEqual(row.answers?.handling_2, { type: 'choice', choice: 'hold', confidence: 0.33,
    probabilities: { hold: 0.91, gather: 0.01, carry: 0.01 } });
  const q = row.request.questions;
  assert.deepEqual(Object.keys(q), ['handling_1', 'handling_2', 'movement']);
  assert.equal(q.handling_2.instructions, V41_SELECTION_INSTRUCTIONS.split('\n').slice(0, -2).join('\n') +
    '\nこの質問では、decide の論点 z への対応を一つ選んでください。');
  assert.deepEqual(q.handling_1.criteria, { repair_now: section(48, 57), carry: section(95, 108), practical: section(110, 115) });
  assert.deepEqual(Object.keys(q.handling_2.criteria), ['hold', 'gather', 'carry']);
  assert.equal(q.handling_2.criteria.hold, section(72, 93));
  assert.deepEqual(q.movement.criteria, { stay: '再訪しない。', revisit_1: section(59, 70) + '再訪する論点：b',
    revisit_2: section(59, 70) + '再訪する論点：c' });
});

test('long v41 histories preserve packed B and C rows in both conditions and in Jev', async () => {
  const scene = validationScenes().find(s => s.id === 'explicit-disagreement')!;
  const last = scene.publicTurns.at(-1)!;
  // Enough quote keys to require packed entries, with short turns to keep the full state within Jev's limit.
  const extra = Array.from({ length: 240 }, (_, i) => ({ turn: last.turn + i,
    speaker: i % 2 ? 'ai' as const : 'human' as const, text: i % 2 ? 'はい。' : 'うん。' }));
  const publicTurns = [...scene.publicTurns.slice(0, -1), ...extra, { ...last, turn: last.turn + extra.length }];
  const { result, captures } = await capturePair({ ...scene, publicTurns }, 'repair_now', 'v41');
  assert.ok(result.pass);
  assert.deepEqual(captures.map(c => c.stage), ['recognition', 'evaluation', 'selection', 'generation', 'generation']);
  const input = captures[2].messages;
  const parts = input.slice(1).map(m => JSON.parse(String(m.content)));
  assert.ok(parts.some(p => p.path.length === 0 && p.entries?.evaluations));
  assert.ok(parts.filter(p => p.path.join('.') === 'evidence.quotes' && p.entries).length > 1);
  const { proxy, record, rows, bodies } = mock({ handling_1: 'repair_now' });
  const answer = await selectWithJev(proxy, model, input, record);
  assert.ok('text' in answer);
  const state = JSON.parse(rows[0].request.state);
  assert.deepEqual(state.publicTurns.map((t: { quoteId: string }) => state.evidence.quotes[t.quoteId].text),
    publicTurns.map(t => t.text));
  assert.deepEqual(state.evaluations, material(input, 'evaluations'));
  assert.deepEqual(JSON.parse(answer.text).handling, [{ id: state.decide[0], action: 'repair_now' }]);
  // Duplicated and noncanonical fragments must still be refused before dispatch.
  await assert.rejects(selectWithJev(proxy, model, [...input, input.at(-1)!], record), /jev_selection_audit/);
  const padded = [...input.slice(0, -1), { ...input.at(-1)!, content: String(input.at(-1)!.content) + ' ' }];
  await assert.rejects(selectWithJev(proxy, model, padded, record), /jev_selection_audit/);
  assert.equal(bodies.length, 1);
});

test('nested string fragments round-trip and carry alone advances with AI choosing', async () => {
  const state = { ...base, publicTurns: [{ text: '長い。'.repeat(8000) }], revisitCandidates: [], candidates: offer([gapRow('a')], []) };
  const { proxy, record, rows } = mock({ handling_1: 'carry' });
  const result = await selectWithJev(proxy, model, messages(state), record);
  assert.ok('text' in result);
  assert.equal(rows[0].request.state, JSON.stringify(state));
  assert.deepEqual(JSON.parse(result.text).movement, { kind: 'advance', issueId: null, choose: 'ai', figureId: null, aspect: null });
});

test('a P4 move to another aspect of the carried issue\'s figure is one movement label per offered aspect (#31665)', async () => {
  const aspects = [{ issueId: 'a', figureId: 's-0001', aspects: ['contrast', 'naming'] }];
  for (const revisit of [[], ['b', 'c']]) {
    const state = { ...base, revisitCandidates: revisit, candidates: { ...offer([gapRow('a')], revisit, aspects),
      movement: { ...offer([gapRow('a')], revisit, aspects).movement, newFigure: [] } } };
    const { proxy, record, rows } = mock({ handling_1: 'carry', movement: 'aspect_2' });
    const result = await selectWithJev(proxy, model, messages(state), record);
    assert.ok('text' in result);
    assert.deepEqual(JSON.parse(result.text).movement, { kind: 'advance', figureId: 's-0001', issueId: null, aspect: 'naming', choose: 'none' });
    const q = rows[0].request.questions.movement;
    assert.equal(q.instructions, V41_SELECTION_INSTRUCTIONS.split('\n').slice(0, -2).join('\n') + '\nこの質問では、' +
      (revisit.length ? 'revisitCandidates の論点への再訪か、' : '') +
      'candidates.movement.aspects にある、carry する論点と同じ図形の独立した別の側面への移行をするかどうかを選んでください。');
    assert.deepEqual(Object.keys(q.criteria), ['stay', ...revisit.map((_, i) => 'revisit_' + (i + 1)), 'aspect_1', 'aspect_2']);
    assert.equal(q.criteria.aspect_2, section(95, 108) + '持ち越す論点：a、移る先：同じ図形 s-0001 の側面 naming');
    // Negative control: a carry with no move chosen and no other unnamed figure offered is an inconsistent answer.
    const stayed = mock({ handling_1: 'carry', movement: 'stay' });
    assert.deepEqual(await selectWithJev(stayed.proxy, model, messages(state), stayed.record), { unusable: 'jev_inconsistent_answer' });
    assert.equal(stayed.rows[0].unusable, 'jev_inconsistent_answer');
  }
  // Rows that do not belong to a decided issue stop before dispatch.
  const { proxy, record, bodies } = mock();
  await assert.rejects(selectWithJev(proxy, model, messages({ ...base, candidates: offer([gapRow('a')], ['b', 'c'],
    [{ issueId: 'z', figureId: 's-0001', aspects: ['contrast'] }]) }), record));
  assert.equal(bodies.length, 0);
});

test('failed correspondence, withheld data and malformed evaluations stop before dispatch', async () => {
  const { proxy, record, bodies } = mock();
  const altered = messages(base).slice(1);
  for (const input of [messages({ ...base, expected: true }), messages({ ...base, v39Research: {} }),
    messages({ ...base, image_url: 'x' }), messages({ ...base, evaluations: [] }),
    messages({ ...base, evaluations: [{ ...evaluation('a'), continuation: false }] }),
    [{ role: 'system' as const, content: V41_SELECTION_INSTRUCTIONS + 'changed' }, ...altered],
    [messages(base)[0], { role: 'user' as const, content: JSON.stringify(base) + ' ' }]]) {
    await assert.rejects(selectWithJev(proxy, model, input, record));
  }
  await assert.rejects(selectWithJev(proxy, model, messages(base), { ...record, check() { throw Error('future_text'); } }), /future_text/);
  assert.deepEqual(await selectWithJev(proxy, model, messages({ ...base, text: 'x'.repeat(41000) }), record),
    { unusable: 'jev_request_limit' });
  assert.equal(bodies.length, 0);
});

test('failed RPCs and undecodable choices are unusable without a second attempt', async () => {
  for (const response of [null, { status: 409 }, { status: 503 }, { status: 200, data: { model, answers: {} } },
    { status: 200, data: { model: 'different', answers: {} } }]) {
    const { record, rows } = mock();
    let calls = 0;
    const result = await selectWithJev({ async participantUsageChoices() {
      calls++;
      if (!response) throw Error('private');
      return response;
    } }, model, messages(base), record);
    assert.ok('unusable' in result);
    assert.equal(calls, 1);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].unusable, result.unusable);
    assert.equal(rows[0].answers, null);
  }
  const { proxy, record, bodies, rows } = mock({ handling_1: 'invalid' });
  assert.deepEqual(await selectWithJev(proxy, model, messages(base), record), { unusable: 'jev_http_502' });
  assert.equal(bodies.length, 1);
  assert.deepEqual(rows[0].usage, usage);
});
