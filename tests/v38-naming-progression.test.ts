import assert from 'node:assert/strict';
import test from 'node:test';
import { V38_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { assertJevLimits } from '../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import { createV36TurnRuntime, type V36PrivateState } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { buildEvidenceTable } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { prepareJevRecognition } from '../dialogue-model/runtime/jev-strategy-trial/prestage.ts';
import { buildProgressFacts } from '../dialogue-model/runtime/jev-strategy-trial/progress.ts';
import { V38_DEFAULT_VARIANT, v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import type { PublicTurn, Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import { COMBO_NEXT_TEXT } from '../dialogue-model/runtime/diagnostics/v38-combo-next-text.ts';
import { COMBO_GENERATION_TEXT } from '../dialogue-model/runtime/diagnostics/v38-combo-generation-text.ts';
import { EXTRACTION_CONTRACT_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns, type TrialTurnState } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';
import { anchors, observationMemo, ownImage, slots } from './support/v26-scenarios/fixtures.ts';

const [a, b, c] = slots;
const offer = 'では鈴で。';
const confirm = '鈴で決めていい？';
const original = 'q_6_0_' + offer.length;
const adoption = '##採用 ' + original + ' ' + a + ' 鈴';
type Trace = {
  destination: { kind: string; figureId?: string; issueId?: string } | null;
  jevPermittedNames: string[];
  intervention: unknown[];
  planIssues: { action: string }[];
};

// All lines are synthetic. Record the actual menus, generation directives and committed state
// separately. A scripted public line alone is never a test of model behaviour.
async function session(strategy: Strategy) {
  const events: V26Event[] = [{ seq: 1, id: 'event-1', speaker: 'ai', nonReferential: true, text: '一緒に呼び方を決めよう。' }];
  let answers: Record<string, string>, response: string, generation: string;
  let menus: Record<string, Record<string, string>>, prestage: string;
  const requests: string[] = [];
  const runtime = createV36TurnRuntime({
    strategy, participantDialogueProfile: V38_PARTICIPANT_PROFILE, rotationMode: 'relative_0',
    own: { ownAnchors: anchors, ownImage }, profileSha256: 'a'.repeat(64),
    timeouts: { observationMs: 1000, localMs: 1000, decisionMs: 1000, generationMs: 1000 },
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail('unexpected reobservation'); } },
    async jev(request) {
      assertJevLimits(request);
      requests.push(JSON.stringify(request));
      if (request.questions.request_direction) prestage = JSON.stringify(request.state);
      return Object.fromEntries(Object.entries(request.questions).map(([key, q]) => {
        menus[key] = q.criteria;
        const labels = Object.keys(q.criteria);
        const desired = answers[key];
        const choice = desired?.startsWith('@')
          ? labels.find(k => q.criteria[k].includes(desired.slice(1))) : desired ?? labels[0];
        assert.ok(choice && labels.includes(choice), key + ' missing ' + desired + ' in ' + labels.join(','));
        return [key, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(k => [k, Number(k === choice)])) }];
      }));
    },
    client: { async complete(messages, { phase }) {
      if (phase === 'generation') {
        generation = JSON.stringify(messages);
        return { text: response };
      }
      const text = String(messages.at(-1)!.content);
      let start = 0;
      const units = text.split(/(?<=。)/u).map(part => {
        const unit = { start, end: start + part.length, text: part };
        start = unit.end;
        return unit;
      });
      return { text: JSON.stringify({ units }) };
    } },
  });
  let state: V36PrivateState = await runtime.initializePrivateState();
  function add(speaker: 'ai' | 'human', text: string) {
    const seq = events.length + 1, id = 'event-' + seq;
    events.push({ seq, id, speaker, text });
    return id;
  }
  async function send(text: string, reply: string, choices: Record<string, string> = {}, referent = 'figures_1') {
    const lastEventId = add('human', text);
    menus = {};
    generation = prestage = '';
    answers = { ['referent_m_' + events.length + '_0_' + text.length]: referent, attention: 'single_1', ...choices };
    response = reply;
    const result = await runtime.runAiTurn({ events, lastEventId, requestSeq: events.length / 2, privateState: state });
    assert.equal(result.text, reply.split('\n')[0]);
    add('ai', result.text);
    state = await runtime.completeDeferredAiExtraction(result.privateState, events, undefined, undefined);
    state = runtime.restorePrivateState(structuredClone(state), events, researchHash(observationMemo));
    return { memory: state.trialState!.memory, ledger: state.ledger, trace: runtime.getAttempts().at(-1) as Trace,
      menus, generation, prestage, speech: result.text };
  }
  return { send, events, requests };
}

async function start(strategy: Strategy) {
  const h = await session(strategy);
  await h.send('ベルっぽい形はどう？', '上に取っ手のあるもの？');
  await h.send('たぶんそう。下は広い？', '下に向かって広がっているよ。');
  const first = await h.send(offer, '対象が一つかまだ迷っているよ。', {
    partner_name_proposal: 'keep_' + original, partner_name_start: 'n_2', partner_name_end: 'n_4',
    new_gap_local_1: 'doubtful', new_target_local_1: 'unknown', row_stay_0: 'hold',
  });
  assert.equal(first.memory.naming.humanSources?.[0].span?.name, '鈴で');
  assert.equal(first.memory.issues[0].gap?.targetUncertain, true);
  assert.equal(first.trace.planIssues[0].action, strategy === 'bypass-enabled' ? 'hold' : 'repair_now');
  return { ...h, first };
}

const correction = {
  request_direction: 'none', partner_name_correction: original, ['partner_proposal_' + original]: 'adopt_full',
  partner_name_start: 'n_0', partner_name_end: 'n_1',
};
const delegate = { request_direction: '@次の別図形をこちらに選んでほしい' };

test('v38 synthetic 23-event dialogue: retain proposer, ground the continuation, adopt and move on under either strategy', async () => {
  let sameInputs: string[] | undefined;
  for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
    const h = await start(strategy);
    if (sameInputs) assert.deepEqual(h.requests, sameInputs);
    else sameInputs = [...h.requests];
    const continuation = '取っ手が上のやつだよ。';
    const next = await h.send(continuation, 'どれか分かった。', {
      new_gap_local_1: 'continues_0', new_target_local_1: 'figures_1',
    });
    const issue = next.memory.issues[0];
    assert.equal(issue.id, h.first.memory.issues[0].id);
    assert.deepEqual(issue.figures, [a]);
    assert.ok(!issue.gap?.targetUncertain);
    assert.ok(next.menus.row_stay_0.practical);
    assert.equal(issue.attempts[0].kind, h.first.memory.issues[0].attempts[0].kind);
    assert.ok(issue.evidence.includes(`q_8_0_${continuation.length}`));
    assert.match(next.generation, /通じた特徴は繰り返さず/u);
    await h.send('それなら同じものかな？', 'そうだと思う。');
    const yes = await h.send(confirm, 'うん、鈴で決まりだね。\n' + adoption, {
      ...correction, new_gap_local_1: 'continues_0', new_target_local_1: 'figures_1',
    });
    assert.match(yes.menus.request_direction.close_0, /全図形/u);
    assert.equal(yes.memory.naming.agreements.length, 1);
    const { proposal } = yes.memory.naming.agreements[0];
    assert.deepEqual([proposal.quoteId, proposal.proposedBy, proposal.figureId, proposal.name], [original, 'human', a, '鈴']);
    assert.equal(yes.memory.naming.humanSources?.[0].correctedBy, 'q_12_0_' + confirm.length);
    assert.ok(yes.speech.includes(proposal.name));
    assert.match(yes.generation, /名称範囲/u);
    const planning = h.requests.map(text => JSON.parse(text)).reverse().find(request => request.questions.turn_plan);
    assert.deepEqual(JSON.parse(planning.state).pendingAdoptions, [{ figureId: a, quoteId: original, mode: 'full' }]);
    assert.ok(JSON.stringify(yes.ledger).includes(proposal.name));
    const pick = await h.send('次を頼める？', '三角の屋根の形はある？', delegate);
    assert.equal(pick.trace.destination?.figureId, b);
    assert.match(pick.generation, /こちらから具体的に/u);
    const other = await h.send('もう一枚選んで。', '丸い鳥のようなのは？',
      { ...delegate, naming_1: 'may_propose', naming_2: 'may_propose' });
    assert.equal(other.trace.destination?.figureId, c);
    assert.deepEqual(other.trace.jevPermittedNames, [other.trace.destination?.figureId]);
    const check = await h.send('最初の名前はもう決めたよね？', '最初は鈴で決まったよ。');
    assert.match(check.generation, /合意済みの名前はそのまま確認/u);
    const again = await h.send('それで次は？', '細長い形もあるよ。', delegate);
    assert.match(again.prestage, /もう一枚選んで/u);
    const last = await h.send('あなたの見立ては？', '長靴に見えるな。', delegate);
    assert.equal(last.memory.naming.agreements.length, 1);
    assert.equal(h.events.length, 23);
    assert.ok(h.events.every(e => !e.text.includes('##')));
  }
});

test('v38 conflicting or absent grounding cannot relocate an issue or re-anchor a name to a different figure', async () => {
  for (const target of ['unknown', 'figures_2']) {
    const h = await start('repair-first');
    const row = await h.send('これかな？', 'まだどれか迷う。', {
      new_gap_local_1: 'continues_0', new_target_local_1: target,
    });
    assert.ok(row.memory.issues[0].gap?.targetUncertain);
    assert.ok(!row.menus.row_stay_0.practical);
    const no = await h.send(confirm, '別の図形かもしれない。\n' + adoption, correction, 'figures_2');
    assert.equal(no.memory.naming.agreements.length, 0);
    assert.equal(no.memory.naming.humanSources?.[0].span?.name, '鈴で');
  }
});

test('v38 refusal drops a pending proposal and a verbal yes without a declaration cannot create an agreement', async () => {
  const h = await start('bypass-enabled');
  const missing = await h.send(confirm, '鈴で決まり。', correction);
  assert.equal(missing.memory.naming.agreements.length, 0);
  const no = await h.send('やっぱりその案はやめよう。', '了解。', { ['partner_proposal_' + original]: 'drop' });
  assert.deepEqual(no.memory.naming.unadoptedHumanProposalQuoteIds, []);
  assert.equal(no.memory.naming.agreements.length, 0);
});

test('v38 delegation excludes the preceding unresolved focus but preserves explicit revisits and human choice', async () => {
  const h = await start('bypass-enabled');
  const other = await h.send('次をそちらが選んで。', '別の形を探すね。', { ...delegate, attention: 'single_2' });
  assert.equal(other.trace.destination?.figureId, b);
  const back = await h.send('初めの図形に戻って。', '取っ手のある形だね。', { request_direction: 'advance_0_0' });
  assert.equal(back.trace.destination?.figureId, a);
  const issue = await h.send('さっきの疑問を見直そう。', '見直そう。', { request_direction: 'advance_0_3' });
  assert.equal(issue.trace.destination?.issueId, h.first.memory.issues[0].id);
  const waiting = await h.send('次は私が選ぶ。', 'お願い。', { request_direction: '@行き先は相手が自分で選ぶ' });
  assert.equal(waiting.trace.destination, null);
});

test('v38 bounded citation admits a paired delimiter but never a shorter name inside another word', async () => {
  const text = 'じゃあこれは「風車」で。';
  const quoteId = 'q_2_0_' + text.length;
  const left = text.indexOf('「'), right = text.indexOf('」');
  for (const [start, end, name, count] of [
    [left, right, '風車', 1], [left + 1, right + 1, '風車', 1], [left, right + 1, '風車', 1],
    [left + 1, right, '車', 0], [left, right - 1, '風車', 0],
  ] as const) {
    const h = await session('repair-first');
    const result = await h.send(text, `その名前で進めよう。\n##採用 ${quoteId} ${a} ${name}`, {
      partner_name_proposal: 'adopt_full_' + quoteId,
      partner_name_start: 'n_' + start, partner_name_end: 'n_' + end,
    });
    assert.equal(result.memory.naming.agreements.length, count);
    if (count) assert.deepEqual(result.memory.naming.humanSources?.[0].span, { start: left + 1, end: right, name });
  }
});

test('v38 ambiguous next request allows Jev to start a new figure or clarify, keeping the prior focus out', async () => {
  for (const choose of [true, false]) {
    const h = await start('repair-first');
    const next = await h.send('続きは？', choose ? '丸い形はある？' : 'どちらが選ぼうか？', {
      request_direction: '@移行だけを求めた', human_destination: choose ? 'human_1' : 'human_0',
    });
    assert.equal(next.trace.destination?.figureId, choose ? b : undefined);
    assert.deepEqual(Object.keys(next.menus.human_destination), ['human_0', 'human_1', 'human_2']);
    if (choose) assert.match(next.generation, /こちらから具体的に/u);
  }
});

// Exercise C's ordered single-unit input directly until the combined replay entry is available.
async function nextSession(strategy: Strategy, next: typeof COMBO_NEXT_TEXT.next_6302ca9b) {
  const requests: string[] = [];
  const publicTurns: PublicTurn[] = [{ turn: 1, speaker: 'ai', text: '一緒に呼び方を決めよう。' }];
  const v38 = { ...v38Context(V38_DEFAULT_VARIANT, 'relative_0'),
    combo: { next, generation: COMBO_GENERATION_TEXT.intro_532a5550 } };
  let priorState: TrialTurnState | undefined;
  async function send(text: string, reply: string, choices: Record<string, string>) {
    const turn = publicTurns.length + 1;
    publicTurns.push({ turn, speaker: 'human', text });
    const answers: Record<string, string> = { [`referent_m_${turn}_0_${text.length}`]: 'figures_1', attention: 'single_1', ...choices };
    const menus: Record<string, Record<string, string>> = {};
    const runtime = createTrialTurns({
      approval: { sha256: 'synthetic', progressMode: 'facts_and_judgment', planStateMode: 'compact_with_evidence',
        timeouts: { localMs: 1000, observationMs: 1000, decisionMs: 1000, generationMs: 1000 } },
      own: { ownAnchors: anchors, ownImage }, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
    }, {
      async jev(request) {
        assertJevLimits(request);
        requests.push(JSON.stringify(request));
        return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
          menus[field] = criteria;
          const labels = Object.keys(criteria), choice = answers[field] ?? labels[0];
          assert.ok(labels.includes(choice), field + ' missing ' + choice);
          return [field, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(k => [k, Number(k === choice)])) }];
        }));
      },
      async generate() { return reply; },
    }, { agreedFixes: true, strictPrestage: true, disableAutoMerge: true, v38 });
    const result = await runtime.runTurn({
      task: '呼び名を決めよう。', publicTurns, priorState, extractionVersion: EXTRACTION_CONTRACT_VERSION,
      semanticUnits: [{ id: `q_${turn}_0_${text.length}`, turn, speaker: 'human', start: 0, end: text.length, text,
        kind: 'whole_utterance_guard', source: 'terra' }],
    }, strategy);
    assert.equal(result.status, 'published');
    for (const key of Object.keys(answers)) assert.ok(menus[key], key);
    assert.equal(result.published.text, reply.split('\n')[0]);
    publicTurns.push(result.published);
    priorState = result.state;
    const { root } = result.projection.execution;
    return { memory: priorState.memory, menus, generation: JSON.stringify(result.generationRequest.messages),
      trace: { intervention: result.projection.changes, destination: root.kind === 'stay' ? null : root.destination } };
  }
  return { send, requests };
}

test('v38 next_6302ca9b after agreement: the same public cue permits a concrete question or necessary clarification in both strategies', async () => {
  for (const pick of [true, false]) {
    let reference: string[] | undefined;
    for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
      const h = await nextSession(strategy, COMBO_NEXT_TEXT.next_6302ca9b);
      const prior = await h.send('丸にしよう。', '丸に決まり。どの形にしようか？\n##採用 q_2_0_6 ' + a + ' 丸', {
        partner_name_start: 'n_0', partner_name_end: 'n_1', partner_name_proposal: 'adopt_full_q_2_0_6',
      });
      assert.equal(prior.memory.naming.agreements.length, 1);
      const offset = h.requests.length;
      const next = await h.send('それで、続きは？', pick ? '鳥みたいな形はある？' : 'どの二つを比べたい？', {
        request_direction: 'advance_0_6', turn_plan: 'human', human_destination: pick ? 'human_1' : 'human_0',
      });
      const calls = h.requests.slice(offset);
      if (reference) assert.deepEqual(calls, reference);
      reference = calls;
      const questions = Object.assign({}, ...calls.map(call => JSON.parse(call).questions));
      assert.match(questions.request_direction.instructions, /相手が自分で選ぶ意思の根拠にはなりません/u);
      assert.match(questions.request_direction.instructions, /既に選んだもの.*選択の委任ではありません/u);
      assert.match(next.menus.request_direction.advance_0_6, /移行だけを求めた/u);
      const unresolved = Object.values(next.menus.request_direction).find(label => label.includes('移行だけを求めた'));
      assert.match(unresolved ?? '', /本人に手がかり/u);
      const delegation = Object.values(next.menus.request_direction).find(label => label.includes('次の別図形をこちらに選んでほしい'));
      assert.match(delegation ?? '', /既に相手が決めた対象.*除く/u);
      assert.match(questions.human_destination.instructions, /照合を尋ねる場合も図形/u);
      assert.match(next.menus.human_destination.human_0, /相手に確かめないと進めない/u);
      assert.deepEqual(next.memory.naming.agreements, prior.memory.naming.agreements);
      assert.deepEqual(next.trace.intervention, []);
      assert.deepEqual(next.trace.destination, pick ? { kind: 'figure', figureId: b } : null);
      assert.match(next.generation, pick ? /こちらから具体的に/u : /行き先を決めつけずに確認/u);
    }
  }
});

test('v38 no remaining destination means consult, while a human can still name a settled figure explicitly', async () => {
  const h = await session('repair-first');
  for (const [i, name] of ['丸', '角', '波'].entries()) {
    const text = name + 'にしよう。';
    const q = 'q_' + (h.events.length + 1) + '_0_' + text.length;
    const r = await h.send(text, `${name}にしよう。\n##採用 ${q} ${slots[i]} ${name}`, {
      partner_name_start: 'n_0', partner_name_end: 'n_1', partner_name_proposal: 'adopt_full_' + q,
      attention: 'single_' + (i + 1),
    }, 'figures_' + (1 << i));
    assert.equal(r.memory.naming.agreements.length, i + 1);
  }
  const empty = await h.send('じゃあ次を選んで。', '何を見直したい？', delegate);
  assert.equal(empty.trace.destination, null);
  assert.deepEqual(empty.trace.jevPermittedNames, []);
  assert.match(empty.generation, /何を見直すか相談/u);
  const explicit = await h.send('丸のことをもう一度。', '丸だね。', { request_direction: 'advance_0_0' });
  assert.equal(explicit.trace.destination?.figureId, a);
  assert.equal(explicit.memory.naming.agreements.length, 3);
});

test('v38 direction pages retain the recent public request, with no later turns or legacy prompt change', () => {
  const publicTurns = [
    { turn: 1, speaker: 'ai', text: '次に進もう。' },
    { turn: 2, speaker: 'human', text: 'あなたが選んで。' },
    { turn: 3, speaker: 'ai', text: 'さっきのをもう一度見てた。' },
    { turn: 4, speaker: 'human', text: 'それで？' },
  ] as const;
  const evidence = buildEvidenceTable({ publicTurns });
  const memory = createTrialMemory();
  for (const v38 of [undefined, v38Context(V38_DEFAULT_VARIANT, 'relative_0')]) {
    const p = prepareJevRecognition({
      v38, task: '呼び名を決める', figures: slots, evidence, previousAttention: null, memory,
      publicTurns: [...publicTurns, { turn: 5, speaker: 'ai', text: '未公開の発話' }],
      progressMode: 'facts', progress: buildProgressFacts({ evidence, memory }),
      comparison: { guide: '自側', figures: { [a]: {}, [b]: {}, [c]: {} }, differenceTexts: [], pairDifferences: [] },
    });
    const request_direction = p.request.questions.request_direction;
    for (const state of [p.request.state, p.scope({ request_direction }), p.scope({ request_direction }, true)]) {
      assert.deepEqual(JSON.parse(state).recentDialogue, v38 ? publicTurns : undefined);
      assert.doesNotMatch(state, /未公開の発話/u);
    }
  }
});

test('v38 an overlapping turn and unit can support one correction, but conflicting referents cannot', async () => {
  for (const conflict of [false, true]) {
    const h = await start('repair-first');
    const unit = '鈴でいいよ。';
    const row = await h.send(unit + 'よろしく。', '鈴でいいね。\n' + adoption, {
      ...correction, ['referent_m_8_0_' + unit.length]: conflict ? 'figures_2' : 'figures_1',
    });
    assert.equal(row.memory.naming.agreements.length, conflict ? 0 : 1);
    assert.equal(row.memory.naming.humanSources?.[0].correctedBy, conflict ? undefined : 'q_8_0_' + unit.length);
  }
});
