import test from 'node:test';
import assert from 'node:assert/strict';
import { session, cell, names, humanQuotes, quotes, record, memoSha, type Played, type Fault } from './support/v38-combo/replay.ts';
import { scenarios, follow, rows, sensitivity, step } from './support/v38-combo/scenarios.ts';
import { expected } from './support/v38-combo/pins.ts';
import { slots } from './support/v26-scenarios/fixtures.ts';
import type { ComboCell } from '../dialogue-model/runtime/jev-strategy-trial/v38-combo-contract.ts';
import { ReplayAbort, jevBytes } from '../dialogue-model/runtime/diagnostics/v38-combo-replay.ts';
import { COMBO_NEXT_TEXT } from '../dialogue-model/runtime/diagnostics/v38-combo-next-text.ts';
import { COMBO_GENERATION_TEXT } from '../dialogue-model/runtime/diagnostics/v38-combo-generation-text.ts';
import { comboSystem } from '../dialogue-model/runtime/diagnostics/v38-combo-extraction.ts';

function audit(actual: ComboCell[]) {
  const matches = (row: ComboCell, pin: typeof expected[number]) => row.e === pin.e && row.n === pin.n && row.g === pin.g &&
    row.profileSha256 === pin.profileSha256 && row.strategy === pin.strategy;
  const counts = expected.map(pin => actual.filter(row => matches(row, pin)).length);
  return { missing: counts.filter(n => !n).length, duplicates: counts.reduce((sum, n) => sum + Math.max(0, n - 1), 0),
    wrong: actual.filter((row, i) => !matches(row, expected[i]) || row.plannedCell !== expected[i].bits + '/' + expected[i].strategy).length };
}
type Result = { out: Played; actual: ComboCell };
async function replay(id: string, index: number, run = index): Promise<Result> {
  const [bits, strategy] = rows[run];
  const h = session(bits, strategy);
  const steps = scenarios[id];
  for (const prep of steps.slice(0, -1)) await h.play(prep);
  const out = await h.play(steps.at(-1)!);
  assert.equal(out.initialStrategy, out.state.strategy);
  const actual = cell(h, id, rows[index].join('/'), out.state.strategy);
  assert.equal(out.state.judgments.length, steps.length);
  assert.equal(h.events.length, 1 + 2 * steps.length);
  assert.equal(out.state.pendingEvidence?.status, 'assessed');
  assert.equal(out.trace.intervention.length, 0);
  const detail = !['R4', 'R5', 'R7', 'R9'].includes(id);
  assert.deepEqual(out.exchange.sent.map(r => r.post.stage),
    ['local_extraction', 'prestage', ...(id === 'R8' ? ['reobservation'] : []), 'plan', ...(detail ? ['detail'] : []), 'generation', 'ai_extraction']);
  assert.equal(Object.keys(out.trace.research.detailChoices).length > 0, detail);
  if (id === 'R8') assert.equal(out.trace.research.prestage.observation.status, 'updated');
  const citations = quotes(out);
  assert.ok(citations.filter(q => q.speaker === 'human').every(q => q.presented));
  for (const d of out.exchange.diagnostics) {
    const human = d.stats.phase === 'local_extraction';
    const { row } = out.exchange.extraction(actual, d, out.seq + Number(!human), citations);
    assert.equal(row.eventId, 'event-' + row.turn);
    assert.equal(row.requestSeq, steps.length);
    assert.deepEqual([row.finalOk, row.missingLength, row.overlapLength, row.acceptedUnits], [true, 0, 0, id === 'R10' ? 2 : 1]);
  }
  const before = ['R6', 'R7', 'R8', 'R10'].includes(id) ? [] : id === 'R9' ? [...slots] : [slots[0]];
  assert.deepEqual(names(out.before), before);
  assert.deepEqual(out.state.ledger, out.before.ledger);
  const generation = out.exchange.sent.at(-2)!.body.toString();
  const directive = JSON.parse(JSON.parse(generation).messages[2].content);
  const target = directive.次の作業?.行き先;
  const destination = out.trace.destination;
  if (['R1', 'R2', 'R3', 'R6'].includes(id)) {
    assert.equal(destination?.figureId, slots[id === 'R6' ? 0 : 1]);
    assert.deepEqual(target, { kind: 'figure', figure: destination.figureId });
    assert.ok(generation.includes('こちらから具体的に'));
  } else if (id === 'R8') {
    assert.equal(destination?.issueId, 'issue_2_local_1');
    assert.equal(target.kind, 'issue');
    assert.equal(destination.issueId, out.before.trialState!.memory.issues[0].id);
  } else {
    assert.equal(destination, null);
    assert.equal(target, undefined);
    if (id === 'R5') assert.ok(generation.includes('相手が自分で選ぶ'));
    if (id === 'R4' || id === 'R7') assert.ok(generation.includes('行き先を決めつけずに確認'));
    if (id === 'R7') assert.equal(out.before.trialState?.memory.naming.withdrawals.length, 1);
    if (id === 'R9') {
      assert.ok(generation.includes('何を見直すか相談'));
      assert.deepEqual(out.trace.jevPermittedNames, []);
    }
  }
  if (id === 'R10') {
    assert.deepEqual(out.trace.research.prestage.replies,
      [{ quoteId: 'q_4_0_5', kind: 'answer' }, { quoteId: 'q_4_5_11', kind: 'clarify' }]);
    assert.deepEqual(out.state.pendingEvidence.quotes, ['q_5_0_6', 'q_5_6_14']);
    const next = await h.play(follow);
    const table = JSON.parse(JSON.parse(next.exchange.sent[1].body.toString()).state).evidence.quotes;
    for (const quote of out.state.pendingEvidence.quotes) assert.ok(Object.hasOwn(table, quote));
  }
  return { out, actual };
}
test('16 scheduled cells reject the former strategy confound and a two-row exchange', async () => {
  const wrong: ComboCell[] = [], swapped: ComboCell[] = [];
  for (const [i, [bits]] of rows.entries()) {
    wrong.push((await replay('R1', i, i - (i % 2) + Number(bits[1]))).actual);
    swapped.push((await replay('R1', i, i < 2 ? 1 - i : i)).actual);
  }
  assert.deepEqual(audit(wrong), { missing: 8, duplicates: 8, wrong: 8 });
  assert.deepEqual(audit(swapped), { missing: 0, duplicates: 0, wrong: 2 });
});

// Keep the original byte order. The only permitted edits to the control are the
// registered fragments in the stages prescribed for this synthetic scene.
function checkAxis(id: string, mask: number, a: Played, b: Played) {
  const { next_532a5550: base, next_6302ca9b: next } = COMBO_NEXT_TEXT;
  assert.equal(a.exchange.sent.length, b.exchange.sent.length);
  for (const [i, { post: { stage }, body }] of a.exchange.sent.entries()) {
    const other = b.exchange.sent[i];
    assert.equal(stage, other.post.stage);
    let expected = body.toString();
    function change(from: string, to: string, count = 1) {
      const parts = expected.split(from);
      assert.equal(parts.length, count + 1, id + '/' + stage);
      expected = parts.join(to);
    }
    if (mask === 8 && (stage === 'local_extraction' || stage === 'ai_extraction')) {
      change(JSON.stringify(comboSystem('c_v1')), JSON.stringify(comboSystem('c3_29812452')));
    }
    if (mask === 2 && stage === 'generation') {
      change(COMBO_GENERATION_TEXT.intro_532a5550.intro, COMBO_GENERATION_TEXT.intro_f71e611b.intro);
    }
    if (mask === 4 && stage === 'prestage' && ['R1', 'R2', 'R3', 'R4', 'R5', 'R9'].includes(id)) {
      for (const key of ['criteria', 'delegate', 'humanSelects', 'unspecified'] as const) {
        change(base.after[key], next.after[key]);
      }
    }
    if (mask === 4 && stage === 'plan' && ['R2', 'R4', 'R6', 'R7'].includes(id)) {
      change(base.plan.noDestination, next.plan.noDestination, 2);
      change(base.plan.withCandidates, next.plan.withCandidates);
    }
    assert.ok(Buffer.from(expected).equals(other.body), id + '/' + mask + '/' + stage);
  }
}

function identical(a: Played, b: Played) {
  assert.equal(a.exchange.sent.length, b.exchange.sent.length);
  assert.ok(a.exchange.requests(b.exchange).every(r => r.equal), 'wire mismatch');
}
for (const id of Object.keys(scenarios)) test(id + ' complete replay, 16 cells and 8 matched strategy pairs', async t => {
  t.mock.method(Date, 'now', () => 100);
  const results: Result[] = [];
  for (const i of rows.keys()) results.push(await replay(id, i));
  assert.deepEqual(audit(results.map(r => r.actual)), { missing: 0, duplicates: 0, wrong: 0 });
  assert.equal(new Set(results.map(r => r.actual.profileSha256)).size, 8);
  for (const [i, { out, actual }] of results.entries()) {
    const peer = results[i ^ 1].out;
    if (i % 2 === 0) identical(out, peer);
    assert.equal(out.exchange.diagnostics.length, 2);
    record(actual, out, peer);
    for (const mask of [8, 4, 2]) if (!(i & mask)) {
      const other = results[i ^ mask].out;
      assert.deepEqual(out.answers, other.answers);
      assert.deepEqual(out.state.ledger, other.state.ledger);
      assert.deepEqual(quotes(out), quotes(other));
      checkAxis(id, mask, out, other);
    }
  }
  if (id === 'R1') for (const i of [...rows.keys()].reverse()) {
    const reversed = await replay(id, i);
    identical(reversed.out, results[i].out);
    assert.ok(JSON.stringify(reversed.out.state) === JSON.stringify(results[i].out.state));
  }
});

test('key order and rotation are observable before replay', () => {
  const state = '{"a":1,"b":2}';
  const choice = { type: 'choice', instructions: '選択', criteria: { a: '一', b: '二' } } as const;
  const first = jevBytes({ state, questions: { a: choice, b: choice } });
  assert.ok(!first.equals(jevBytes({ state, questions: { b: choice, a: choice } })));
  assert.ok(!first.equals(jevBytes({ state: '{"b":2,"a":1}', questions: { a: choice, b: choice } })));
  assert.throws(() => session('000', 'repair-first', undefined, 'relative_0'), /invalid_combo_trial/);
});

test('S02 and H11 split sensitivity, separate citations and one full guard in both strategies', async () => {
  for (const { prompt, parts } of sensitivity) for (const n of [parts.length - 1, parts.length]) {
    const human = [...parts.slice(0, n - 1), parts.slice(n - 1).join('')];
    for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
      const h = session('111', strategy);
      h.events[0].text = prompt;
      const out = await h.play({ human, ai: ['見てみよう。'], choices: { ['reply_' + (n - 1)]: 'answer' } });
      const rows = quotes(out).filter(q => q.speaker === 'human');
      assert.equal(rows.filter(q => q.kind === 'whole_utterance_guard').length, 1);
      assert.ok(rows.every(q => q.presented));
      assert.deepEqual(rows.filter(q => q.accepted).map(q => human.join('').slice(q.start, q.end)), human);
      assert.deepEqual(out.trace.research.prestage.replies.map(r => r.quoteId), [rows[n - 1].quoteId]);
      assert.equal(rows.filter(q => q.selected).length, 1);
    }
  }
});

const sample = step('形を見よう。', '上の角かな？');
const faults: Fault[] = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10'];
for (const fault of faults) test(fault + ' both strategies', async () => {
  const pair: Played[] = [];
  for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
    const h = session('111', strategy);
    const actual = cell(h, fault, '111/' + strategy, strategy);
    if (fault === 'F9' || fault === 'F10') {
      const local = fault === 'F9';
      const phase = local ? 'local_extraction' : 'ai_extraction';
      await assert.rejects(h.play(sample, fault), { message: 'budget' });
      const x = h.exchange;
      const diagnostic = x.diagnostics.find(d => d.stats.phase === phase)!;
      assert.deepEqual(x.stopped, { reason: 'budget', phase, attempt: local ? 2 : 1 });
      assert.equal(h.events.length, local ? 2 : 3);
      assert.equal(x.sent.filter(r => r.post.stage === phase).length, Number(local));
      assert.equal(x.sent.at(-1)?.post.stage, local ? 'local_extraction' : 'generation');
      const { row, attempts } = x.extraction(actual, diagnostic, local ? 2 : 3, []);
      assert.deepEqual([row.logicalAttempts, row.rejectedAttempt, row.rejection, attempts.length],
        [local ? 2 : 1, local ? 2 : 1, 'budget', Number(local)]);
      assert.deepEqual([row.finalOk, row.fallback, row.publishedStatus], [null, null, local ? null : 'running']);
      assert.throws(() => x.send('generation', Buffer.alloc(0)), ReplayAbort);
      const accepted = local ? [] : humanQuotes(h);
      const lines = x.serialize({ cell: actual, turn: 2, requests: x.requests(), quoteIds: local ? null : accepted.map(q => q.quoteId),
        choiceIds: local ? null : Object.values(h.answers), planId: h.answers.turn_plan ?? null,
        intervention: null, destinationId: null, publishedEventId: local ? null : 'event-3', namingBefore: [], namingAfter: null,
        completed: false, diagnosticAbort: 'budget', missingStage: phase }, accepted);
      if (!local) {
        const human = lines.map(line => JSON.parse(line)).find(r => r.kind === 'extraction' && r.record.speaker === 'human');
        assert.equal(human.record.coveredLength, sample.human[0].length);
      }
      continue;
    }
    const out = await h.play(sample, fault);
    pair.push(out);
    assert.equal(h.events.length, 3);
    assert.equal(out.state.judgments.length, 1);
    const [local, ai] = out.exchange.diagnostics;
    const { row, attempts } = out.exchange.extraction(actual, local, 2, quotes(out));
    record(actual, out);
    assert.equal(attempts.length, fault === 'F1' || fault === 'F2' ? 2 : 1);
    assert.equal(ai.stats.attempts.length, fault === 'F8' ? 0 : 1);
    if (fault === 'F1' || fault === 'F2') {
      assert.equal(attempts[1].repairCode, 'copy_mismatch');
      const [first, second] = out.exchange.sent.map(r => JSON.parse(r.body.toString()));
      assert.ok(first.messages[0].content === comboSystem('c3_29812452'));
      assert.ok(second.messages[0].content === comboSystem('c3_29812452', 'copy_mismatch'));
      assert.ok(JSON.stringify(first.messages[1]) === JSON.stringify(second.messages[1]));
      assert.equal(row.acceptedAttempt, fault === 'F1' ? 2 : null);
    }
    if (['F2', 'F3', 'F4', 'F5', 'F6'].includes(fault)) {
      assert.equal(row.fallback, 'whole_utterance_guard');
      assert.deepEqual(quotes(out).filter(q => q.speaker === 'human').map(q => q.source), ['fallback_whole']);
      assert.equal(row.acceptedUnits, 0);
    }
    if (fault === 'F3' || fault === 'F4') {
      assert.equal(row.finalCode, 'unit_limit');
      assert.equal(attempts[0].overflowDeclared, fault === 'F3');
    }
    if (fault === 'F5') assert.equal(row.repairSkipped, 'insufficient_time');
    if (fault === 'F6') assert.deepEqual([row.finalCode, attempts[0].posts], ['network', [1]]);
    if (fault === 'F7' || fault === 'F8') {
      assert.deepEqual(out.state.pendingEvidence, { eventId: 'event-3', status: 'unassessed', quotes: [] });
      if (fault === 'F7') assert.deepEqual([ai.stats.finalCode, ai.stats.attempts[0].refusal], ['json', 'absent']);
      if (fault === 'F8') {
        assert.equal(ai.stats.finalCode, 'delivery_unknown');
        assert.equal(out.state.judgments[0].extractionFailure, 'prior_failure');
        assert.ok(!out.exchange.sent.some(r => r.post.stage === 'ai_extraction'));
      }
      const next = await h.play(follow);
      assert.ok(next.exchange.sent[1].body.includes(sample.ai[0]));
    }
  }
  if (pair.length) identical(pair[0], pair[1]);
});

test('cancellation and model mismatch cannot enter the fallback path', async () => {
  for (const reason of ['model_mismatch', 'aborted'] as const) {
    const h = session('111', 'repair-first');
    await assert.rejects(h.play(sample, reason), { message: reason });
    assert.equal(h.exchange.stopped?.reason, reason);
    assert.equal(h.events.length, 2);
    assert.equal(h.exchange.sent.length, 1);
    assert.equal(h.exchange.diagnostics.length, 0);
  }
});

test('paged requests preserve all five scripted issues per turn, with identical bytes and no provenance', async () => {
  const pair = [session('111', 'bypass-enabled'), session('111', 'repair-first')];
  for (let i = 0; i < 6; i++) {
    const human = ['一', '二', '三', '四', '五'].map(n => n + 'つの角。'.repeat(10));
    const choices: Record<string, string> = {};
    for (let j = 0; j < i * 5; j++) choices['row_stay_' + j] = 'unrelated_this_turn';
    for (let j = 1; j <= 5; j++) {
      choices['new_gap_local_' + j] = 'explicit';
      choices['new_target_local_' + j] = 'figures_1';
    }
    // Three groups of destinations, followed by the combined decision.
    const advancePages = i === 5 ? ['advance_8', 'advance_20', 'advance_30', 'advance_1'] : undefined;
    const results: Played[] = [];
    for (const h of pair) {
      const out = await h.play({ human, ai: ['角はどれかな？'], choices, advancePages });
      assert.equal(out.state.trialState?.memory.issues.length, (i + 1) * 5);
      assert.equal(out.trace.planInputMode, i === 5 ? 'paged_full' : 'compact_with_evidence');
      for (const stage of ['prestage', 'plan', 'detail']) {
        const pages = out.exchange.sent.filter(r => r.post.stage === stage);
        if (i === 5) assert.ok(pages.length > 1);
        for (const { body } of pages) {
          const state = JSON.parse(JSON.parse(body.toString()).state);
          for (const unit of state.semanticUnits ?? state.evidence?.semanticUnits ?? []) {
            assert.deepEqual(Object.keys(unit), ['id', 'kind']);
          }
        }
      }
      results.push(out);
    }
    identical(results[0], results[1]);
  }
});
