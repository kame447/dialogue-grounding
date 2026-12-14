import assert from 'node:assert/strict';
import test from 'node:test';
import { V38_PARTICIPANT_PROFILE, V38_RUNTIME_VERSION } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { V39_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { resolveV39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import { renderTurnSheet } from '../workers/tangram-experiment/src/admin/turn-sheet.ts';
import { summarizeLatency } from '../workers/tangram-experiment/src/admin/latency.ts';
import { escapeHtml } from '../workers/tangram-experiment/src/admin/render.ts';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { createV39TurnRuntime } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import type { CandidateState } from '../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import type { V39TurnRow } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { issueStatus } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import type { Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';
import { anchors, observationMemo, ownImage, slots } from './support/v26-scenarios/fixtures.ts';

const own = { ownAnchors: anchors, ownImage };
const profile = profileFor(own);
const modelPin = { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } as const;
const rotationMode = 'relative_0';
const resolved = resolveV39({ profile, modelPin, rotationMode });

type Choices = Record<string, string>;
async function session(strategy: Strategy) {
  const events: V26Event[] = [{ seq: 1, id: 'event-1', speaker: 'ai', nonReferential: true, text: 'どれから話そう？' }];
  const requests: string[] = [], generations: string[] = [];
  let script: Choices = {}, text = '', seq = 0;
  let row: V39TurnRow;
  const make = () => createV39TurnRuntime({
    strategy, own, timeouts: profile.timeouts,
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail(); } },
    async onPersistInFlight() {},
    onV39Turn(value) { if (!value.ai) row = value; },
    v39: { participantDialogueProfile: V39_PARTICIPANT_PROFILE, resolved,
      runLogicalExtraction: (_, run) => run(),
      async sendOnce(messages) {
        const target = JSON.parse(messages[1].content).targetText;
        return { kind: 'ok', model: modelPin.terraModelId, finishReason: 'stop', refusal: 'absent', postCount: 1, httpStatus: 200,
          usage: { inputTokens: null, outputTokens: null }, serviceTier: { requested: null, served: null },
          text: JSON.stringify({ overflow: false, units: [target] }) };
      },
      async jev(request) {
        requests.push(JSON.stringify(request));
        return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
          const labels = Object.keys(question.criteria);
          const key = script[field];
          const choice = key?.endsWith('*') ? labels.find(label => label.startsWith(key.slice(0, -1)))
            : key ?? labels[0];
          assert.ok(choice && labels.includes(choice), field + ' ' + key + ' / ' + labels.join(','));
          return [field, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(k => [k, Number(k === choice)])) }];
        }));
      },
    },
    client: { async complete(messages) { generations.push(JSON.stringify(messages)); return { text }; } },
  });
  let runtime = make(), state = await runtime.initializePrivateState() as CandidateState;
  function restore() {
    const snapshot = runtime.snapshot(state);
    runtime = make();
    state = runtime.restorePrivateState(snapshot, events, researchHash(observationMemo));
  }
  function add(speaker: V26Event['speaker'], value: string) {
    const n = events.length + 1;
    events.push({ seq: n, id: 'event-' + n, speaker, text: value });
  }
  async function send(human: string, reply: string, choices: Choices = {}) {
    script = choices;
    text = reply;
    add('human', human);
    const result = await runtime.runAiTurn({ events, lastEventId: events.at(-1)!.id, privateState: state, requestSeq: ++seq });
    add('ai', result.text);
    state = await runtime.completeDeferredAiExtraction(result.privateState, events, null);
    assert.equal(row.requestSeq, seq);
    const memory = state.trialState!.memory;
    return { row: JSON.parse(JSON.stringify(row)) as V39TurnRow, memory, ledger: state.ledger, speech: result.text,
      statuses: memory.issues.map(issue => issueStatus(issue, memory.naming)) };
  }
  return { send, restore, requests, generations };
}

const strategies = ['bypass-enabled', 'repair-first'] as const;
const [a] = slots;
for (const strategy of strategies) {
  test(strategy + ' human proposal, adoption, restart, delegated next task and selective withdrawal', async () => {
    const h = await session(strategy);
    const gap = { new_gap_local_1: 'explicit', new_target_local_1: 'figures_1' };
    await h.send('首が短く見えるけど、同じ図形？', 'こちらでは長く見えるよ。', gap);
    await h.send('背中の端の向きも違うかな？', 'こちらでは下向きだよ。', gap);
    const human = '首の長さは同じだった。名前は山で。', id = 'q_6_0_' + human.length;
    const start = human.indexOf('山');
    const adopted = await h.send(human, '山でいいね。\n##採用 ' + id + ' ' + a + ' 山', {
      resolve_0: 'basis_0', parent_coverage_0: 'on_adoption_0', parent_coverage_1: 'on_adoption_0',
      partner_name_proposal: 'adopt_full_' + id, ['referent_m_6_0_' + human.length]: 'figures_1',
      partner_name_start: 'n_' + start, partner_name_end: 'n_' + (start + 1),
    });
    assert.deepEqual(adopted.statuses, ['resolved', 'covered']);
    assert.deepEqual(adopted.ledger[a], { status: 'agreed', name: '山' });
    h.restore();
    const next = await h.send('次は？', '鳥みたいな形もあるよ。', { request_direction: 'advance_0_4', turn_plan: 'human' });
    assert.equal(next.row.priorAgreement, true);
    assert.equal(next.row.recognized?.requestedWork, 'delegate_to_ai');
    assert.deepEqual(next.row.planned, next.row.recognized);
    assert.deepEqual(next.row.after?.destination, { kind: 'ai_choice', figures: slots.slice(1) });
    const menu = h.requests.map(value => JSON.parse(value)).filter(request => request.questions.human_destination).at(-1);
    assert.ok(menu);
    assert.deepEqual(Object.keys(menu.questions.human_destination.criteria), ['human_0']);
    const messages = JSON.parse(h.generations.at(-1)!);
    const payload = JSON.parse(messages.findLast((message: { role: string; content: unknown }) =>
      message.role === 'user' && typeof message.content === 'string').content);
    assert.deepEqual(payload.次の作業.行き先, { kind: 'ai_choice', 候補: slots.slice(1) });
    assert.match(payload.次の作業.指示, /自分で一つ選び、全体の見立て/);
    assert.deepEqual(next.memory.naming.agreements, adopted.memory.naming.agreements);
    const withdrawal = '山はやめよう。';
    const withdrawn = await h.send(withdrawal, `取り消そう。\n##撤回 q_10_0_${withdrawal.length} ${a} 山`, { naming_0: 'retract_*' });
    assert.deepEqual(withdrawn.statuses, ['resolved', 'open']);
    assert.equal(withdrawn.memory.naming.withdrawals.length, 1);
    assert.equal(withdrawn.ledger[a].status, 'unassigned');
    h.restore();
    const acceptance = 'やっぱり山がいい。';
    const again = await h.send(acceptance, `山にしよう。\n##合意 q_12_0_${acceptance.length} ${a} 山`, { naming_0: 'agree_full_*' });
    assert.equal(again.memory.naming.agreements.length, 2);
    assert.equal(again.memory.naming.agreements[1].proposal.quoteId, id);
    assert.deepEqual(again.statuses, ['resolved', 'open']);
  });

  test(strategy + ' AI proposal and human acceptance keep the original source across restart', async () => {
    const h = await session(strategy);
    const first = await h.send('何て呼ぼう？', '「丘」はどう？\n##提案 ' + a + ' 丘', { naming_0: 'may_propose' });
    assert.equal(first.memory.naming.agreements.length, 0);
    h.restore();
    const acceptance = '丘でいいよ。', speech = '次は、羽を広げた鳥みたいなのはある？';
    const agreed = await h.send(acceptance, `${speech}\n##合意 q_4_0_${acceptance.length} ${a} 丘`, { naming_0: 'agree_full_*' });
    assert.equal(agreed.speech, speech);
    assert.doesNotMatch(agreed.speech, /丘|##|q_4/);
    assert.deepEqual(agreed.ledger[a], { status: 'agreed', name: '丘' });
    assert.equal(agreed.memory.naming.agreements[0].proposal.proposedBy, 'ai');
    h.restore();
    const next = await h.send('次はどれ？', '舟の形もあるよ。', { request_direction: 'advance_0_4', turn_plan: 'human' });
    assert.deepEqual(next.memory.naming.agreements, agreed.memory.naming.agreements);
    assert.equal(next.row.priorAgreement, true);
  });
}

test('v39 commits only the naming operation reported with the matching public evidence and target', async () => {
  for (const kind of ['missing', 'wrong_name', 'wrong_figure', 'wrong_quote', 'conflict', 'duplicate'] as const) {
    const h = await session('bypass-enabled');
    await h.send('耳の形が違うかな。', 'こっちでは先が尖って見える。', {
      new_gap_local_1: 'explicit', new_target_local_1: 'figures_1',
    });
    await h.send('胴は同じだね。何て呼ぼう？', `「丘」はどう？\n##提案 ${a} 丘`, { naming_0: 'may_propose' });
    const acceptance = '丘でいいよ。', quote = `q_6_0_${acceptance.length}`;
    const valid = `##合意 ${quote} ${a} 丘`;
    const report = kind === 'missing' ? '' : kind === 'wrong_name' ? `##合意 ${quote} ${a} 山`
      : kind === 'wrong_figure' ? `##合意 ${quote} ${slots[1]} 丘`
      : kind === 'wrong_quote' ? `##合意 q_2_0_1 ${a} 丘`
      : kind === 'conflict' ? `${valid}\n##撤回 ${quote} ${a} 丘` : `${valid}\n${valid}`;
    const next = await h.send(acceptance, `次は鳥みたいな図形はある？\n${report}`, {
      naming_0: 'agree_full_*', parent_coverage_0: 'covered',
    });
    const committed = kind === 'duplicate';
    assert.equal(next.memory.naming.agreements.length, Number(committed), kind);
    assert.deepEqual(next.statuses, [committed ? 'covered' : 'open'], kind);
    assert.equal(next.memory.issues[0].parentCoverage.length, Number(committed), kind);
    assert.doesNotMatch(next.speech, /##|q_6|q_2|丘|山/);
    h.restore();
  }
});

test('v39 does not withdraw an established name when Terra did not report the withdrawal', async () => {
  const h = await session('bypass-enabled');
  const human = '山にしよう。', quote = `q_2_0_${human.length}`;
  await h.send(human, `山でいいね。\n##採用 ${quote} ${a} 山`, {
    partner_name_proposal: `adopt_full_${quote}`, partner_name_start: 'n_0', partner_name_end: 'n_1',
    [`referent_m_2_0_${human.length}`]: 'figures_1',
  });
  const next = await h.send('山はやめよう。', 'どんな名前がいいかな。', { naming_0: 'retract_*' });
  assert.equal(next.memory.naming.withdrawals.length, 0);
  assert.deepEqual(next.ledger[a], { status: 'agreed', name: '山' });
});

test('carry substitution and lost arrival are separate from a second repair', async () => {
  let reference: string[] | undefined;
  for (const strategy of strategies) {
    const h = await session(strategy);
    await h.send('鳥かな。', 'くちばしがあるよ。', { new_gap_local_1: 'doubtful' });
    const { row } = await h.send('船の先が見づらい。', '三角に見えるよ。', {
      new_gap_local_1: 'explicit', turn_plan: 'advance', advance_destination: 'advance_3',
      at_advance_3: 'on_arrival_hold_else_repair_now',
    });
    if (reference) assert.deepEqual(h.requests, reference);
    reference = h.requests;
    const replaced = strategy === 'repair-first';
    assert.equal(row.opportunities?.routeCarryOffered, true);
    assert.equal(row.opportunities?.rows.filter(o => o.row === 'source' && o.carryOffered).length, 1);
    assert.ok(row.opportunities?.rows.some(o => o.dependency === 'arrival' && o.holdOffered));
    assert.equal(row.before?.arrival, 'hold');
    assert.equal(row.after?.arrival, replaced ? null : 'issue');
    assert.deepEqual(row.issues?.map(i => [i.dependency, i.selected, i.executed, i.replacement]), [
      ['issue', 'carry', replaced ? 'repair_now' : 'carry', replaced ? 'repair_now' : null],
      ['arrival', 'hold', replaced ? null : 'hold', replaced ? 'without_arrival' : null],
    ]);
  }
});

test('the strategy replaces only an AI hold and preserves a requested hold', async () => {
  for (const strategy of strategies) for (const human of [true, false]) {
    const h = await session(strategy);
    const { row, memory, statuses } = await h.send('鳥かな。', '別の形も見よう。', {
      new_gap_local_1: 'doubtful', ...(human ? { hold_binding_0: 'hold_0' } : { row_stay_0: 'hold' }),
    });
    const change = !human && strategy === 'repair-first';
    assert.deepEqual(row.opportunities?.rows.map(o => [o.origin, o.holdOffered, o.carryOffered]),
      [[human ? 'human' : 'ai', true, false]]);
    assert.equal(row.issues?.[0].origin, human ? 'human' : 'ai');
    assert.equal(row.issues?.[0].replacement, change ? 'repair_now' : null);
    assert.equal(row.issues?.[0].executed, change ? 'repair_now' : 'hold');
    assert.deepEqual(statuses, ['open']);
    assert.equal(memory.issues[0].attempts.length, human ? 0 : 1);
    assert.ok(memory.issues[0].evidence.includes('q_2_0_4'));
    const next = await h.send('次は？', '舟に見えるね。');
    assert.equal(next.row.pending?.length, change || human ? 0 : 1);
  }
});

test('a human-requested carry retains its issue and evidence without recording a strategy attempt', async () => {
  for (const strategy of strategies) {
    const h = await session(strategy);
    await h.send('耳はどんな形？', 'こちらでは先が尖っているよ。', { new_gap_local_1: 'explicit' });
    const text = 'その点は置いて、次の図形へ。';
    const moved = await h.send(text, '船のような図形があるよ。', {
      request_direction: 'advance_0_1', affected_scope_0: 'included', turn_plan: 'human', row_human_0_0: 'carry_requested',
    });
    assert.equal(moved.row.issues?.[0].executed, 'carry');
    assert.equal(moved.row.issues?.[0].replacement, null);
    assert.deepEqual(moved.statuses, ['open']);
    assert.deepEqual(moved.memory.issues[0].attempts.map(attempt => attempt.kind), ['repair_now']);
    assert.ok(moved.memory.issues[0].evidence.includes(`q_4_0_${text.length}`));
    h.restore();
    const next = await h.send('船の先は丸いね。', 'こちらでも丸く見える。');
    assert.equal(next.memory.issues[0].resolution, null);
  }
});
test('delegation, unspecified selection, confirmation and waiting for the partner remain distinguishable', async () => {
  for (const strategy of strategies) {
    const instructions: (string | undefined)[] = [];
    for (const [direction, selection, work] of [
      ['advance_0_4', 'human_0', 'delegate_to_ai'],
      ['advance_0_6', 'human_1', 'unspecified'],
      ['advance_0_6', 'human_0', 'unspecified'],
      ['advance_0_5', 'human_0', 'human_selects_next'],
    ] as const) {
      const h = await session(strategy);
      await h.send('丸にしよう。', '丸で決まり。\n##採用 q_2_0_6 ' + a + ' 丸', {
        partner_name_start: 'n_0', partner_name_end: 'n_1', partner_name_proposal: 'adopt_full_q_2_0_6',
        referent_m_2_0_6: 'figures_1',
      });
      h.restore();
      const { row } = await h.send('次は？', 'どれかな。', {
        request_direction: direction, turn_plan: 'human', human_destination: selection,
      });
      assert.equal(row.priorAgreement, true);
      assert.equal(row.recognized?.requestedWork, work);
      assert.equal(row.planned?.requestedWork, work);
      const moves = instructions.length < 2;
      assert.deepEqual(row.after?.destination, moves ? { kind: 'ai_choice', figures: slots.slice(1) } : null);
      if (work === 'unspecified') {
        assert.equal(row.opportunities?.destinationCount, 1);
        assert.equal(row.opportunities?.noDestinationOffered, true);
      }
      const messages = JSON.parse(h.generations.at(-1)!);
      // The per-turn naming permission is a trailing system message; read the existing user payload.
      const payload = messages.findLast((message: { role: string; content: unknown }) =>
        message.role === 'user' && typeof message.content === 'string');
      assert.ok(payload);
      instructions.push(JSON.parse(payload.content).次の作業?.指示);
    }
    assert.equal(instructions[0], instructions[1]);
    assert.equal(instructions[2], undefined);
    assert.equal(instructions[3], undefined);
  }
});

test('an explicitly requested figure remains specified, even when already named', async () => {
  for (const strategy of strategies) {
    const h = await session(strategy);
    await h.send('丸にしよう。', '丸で決まり。\n##採用 q_2_0_6 ' + a + ' 丸', {
      partner_name_start: 'n_0', partner_name_end: 'n_1', partner_name_proposal: 'adopt_full_q_2_0_6',
      referent_m_2_0_6: 'figures_1',
    });
    const { row } = await h.send('丸の図形に戻ろう。', '丸の図形だね。', {
      request_direction: 'advance_0_0', turn_plan: 'human', human_destination: 'human_0',
    });
    assert.equal(row.recognized?.requestedWork, 'specified');
    assert.deepEqual(row.after?.destination, { kind: 'figure', figureId: a });
    const messages = JSON.parse(h.generations.at(-1)!);
    const payload = JSON.parse(messages.findLast((message: { role: string; content: unknown }) =>
      message.role === 'user' && typeof message.content === 'string').content);
    assert.deepEqual(payload.次の作業.行き先, { kind: 'figure', figure: a });
    assert.equal(payload.次の作業.指示, undefined);
  }
});

test('turn sheet labels v39 only from the participant profile while keeping the engine trace intact', () => {
  const data = {
    events: [
      { id: 'event-1', speaker: 'human', seq: 1, text: '次は？', at: '2026-01-01T00:00:00Z' },
      { id: 'event-2', speaker: 'ai', seq: 2, text: '舟だよ。', at: '2026-01-01T00:00:01Z' },
    ],
    jevTraces: [{ version: V38_RUNTIME_VERSION, turnIndex: 1, lastEventId: 'event-1', status: 'committed', attemptNumber: 1 }],
  };
  function render(participantDialogueProfile: string) {
    const record = { ...data, options: { participantDialogueProfile } };
    return renderTurnSheet(record, summarizeLatency(record), { escape: escapeHtml, time: String });
  }
  assert.equal(render(V39_PARTICIPANT_PROFILE).match(/>v39<\/div>/gu)?.length, 2);
  assert.doesNotMatch(render(V38_PARTICIPANT_PROFILE), />v39<\/div>/u);
  assert.equal(data.jevTraces[0].version, V38_RUNTIME_VERSION);
  assert.ok(!('v39Research' in data));
});
