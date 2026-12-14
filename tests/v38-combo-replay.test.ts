import test from 'node:test';
import assert from 'node:assert/strict';
import { session, cell, tables, proposed, type Table, names, humanQuotes, quotes, record, memoSha, type Played, type Fault } from './support/v38-combo/replay.ts';
import { scenarios, follow, rows, sensitivity, step } from './support/v38-combo/scenarios.ts';
import { expected as reference } from './support/v38-combo/pins.ts';
import { slots } from './support/v26-scenarios/fixtures.ts';
import type { ComboCell } from '../dialogue-model/runtime/jev-strategy-trial/v38-combo-contract.ts';
import { ReplayAbort, jevBytes } from '../dialogue-model/runtime/diagnostics/v38-combo-replay.ts';
import { COMBO_NEXT_TEXT } from '../dialogue-model/runtime/diagnostics/v38-combo-next-text.ts';
import { COMBO_GENERATION_TEXT } from '../dialogue-model/runtime/diagnostics/v38-combo-generation-text.ts';
import { comboSystem } from '../dialogue-model/runtime/diagnostics/v38-combo-extraction.ts';

function audit(table: Table, actual: ComboCell[]) {
  const expected = table === 'reference' ? reference : proposed;
  const matches = (row: ComboCell, pin: typeof expected[number]) => row.table === table && row.e === pin.e && row.n === pin.n && row.g === pin.g &&
    row.profileSha256 === pin.profileSha256 && row.strategy === pin.strategy;
  assert.equal(actual.length, 16);
  const counts = expected.map(pin => actual.filter(row => matches(row, pin)).length);
  return { missing: counts.filter(n => !n).length, duplicates: counts.reduce((sum, n) => sum + Math.max(0, n - 1), 0),
    wrong: actual.filter((row, i) => !matches(row, expected[i]) || row.plannedCell !== expected[i].bits + '/' + expected[i].strategy).length };
}
type Result = { out: Played; prep?: Played; actual: ComboCell };
async function replay(table: Table, id: string, index: number, run = index): Promise<Result> {
  const [bits, strategy] = rows[run];
  const h = session(bits, strategy, table);
  if (table === 'proposed') assert.deepEqual(h.manifest, proposed[run].manifest);
  const steps = scenarios[id];
  let prep: Played | undefined;
  for (const step of steps.slice(0, -1)) prep = await h.play(step);
  const out = await h.play(steps.at(-1)!);
  assert.equal(out.initialStrategy, out.state.strategy);
  const actual = cell(h, id, rows[index].join('/'));
  assert.equal(actual.strategy, out.state.strategy);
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
  return { out, actual, prep };
}
for (const table of tables) test(table + ' rejects the strategy confound and swapped rows', async () => {
  const wrong: ComboCell[] = [], swapped: ComboCell[] = [];
  for (const [i, [bits]] of rows.entries()) {
    wrong.push((await replay(table, 'R1', i, i - (i % 2) + Number(bits[1]))).actual);
    swapped.push((await replay(table, 'R1', i, i < 2 ? 1 - i : i)).actual);
  }
  assert.deepEqual(audit(table, wrong), { missing: 8, duplicates: 8, wrong: 8 });
  assert.deepEqual(audit(table, swapped), { missing: 0, duplicates: 0, wrong: 2 });
});

const counts = () => ({ extraction: 0, prestage: 0, plan: 0, generation: 0 });
type Counts = ReturnType<typeof counts>;

// One axis within a table or all enabled axes across tables. Keep the original
// wire order and replace only the specified number of registered fragments.
function checkAxis(id: string, from: Result, to: Result, totals: Counts) {
  const { actual: left, out: a } = from, { actual: right, out: b } = to;
  const base = COMBO_NEXT_TEXT[left.n], next = COMBO_NEXT_TEXT[right.n];
  assert.deepEqual(a.answers, b.answers);
  assert.deepEqual(a.state.ledger, b.state.ledger);
  assert.deepEqual(a.trace.destination, b.trace.destination);
  assert.deepEqual(quotes(a), quotes(b));
  const order = (out: Played) => out.exchange.requests().map(({ seq, stage, page }) => [seq, stage, page]);
  assert.deepEqual(order(a), order(b));
  for (const [i, { post: { stage }, body }] of a.exchange.sent.entries()) {
    let expected = body.toString();
    function change(field: keyof Counts, oldText: string, newText: string, count = 1) {
      assert.notEqual(oldText, newText);
      const parts = expected.split(oldText);
      assert.equal(parts.length, count + 1, id + '/' + stage);
      expected = parts.join(newText);
      totals[field] += count;
    }
    if (left.e !== right.e && (stage === 'local_extraction' || stage === 'ai_extraction')) {
      change('extraction', JSON.stringify(comboSystem(left.e)), JSON.stringify(comboSystem(right.e)));
    }
    if (left.g !== right.g && stage === 'generation') {
      const before = COMBO_GENERATION_TEXT[left.g], after = COMBO_GENERATION_TEXT[right.g];
      change('generation', before.intro, after.intro);
      if (right.g === 'intro_r1') change('generation', before.repair, after.repair);
    }
    if (left.n !== right.n && stage === 'prestage' && ['R1', 'R2', 'R3', 'R4', 'R5', 'R9'].includes(id)) {
      for (const key of ['criteria', 'delegate', 'humanSelects', 'unspecified'] as const) {
        if (left.table !== right.table && key === 'humanSelects') assert.equal(base.after[key], next.after[key]);
        else change('prestage', base.after[key], next.after[key]);
      }
    }
    if (left.n !== right.n && stage === 'plan' && ['R2', 'R4', 'R6', 'R7'].includes(id)) {
      change('plan', base.plan.noDestination, next.plan.noDestination, 2);
      change('plan', base.plan.withCandidates, next.plan.withCandidates);
    }
    assert.ok(Buffer.from(expected).equals(b.exchange.sent[i].body), id + '/' + stage);
  }
}

function identical(a: Played, b: Played) {
  assert.equal(a.exchange.sent.length, b.exchange.sent.length);
  assert.ok(a.exchange.requests(b.exchange).every(r => r.equal), 'wire mismatch');
}

async function scene(table: Table, id: string, totals: Counts) {
  const results: Result[] = [];
  for (const i of rows.keys()) results.push(await replay(table, id, i));
  const cells = results.map(r => r.actual);
  assert.deepEqual(audit(table, cells), { missing: 0, duplicates: 0, wrong: 0 });
  assert.equal(audit(table === 'proposed' ? 'reference' : 'proposed', cells).wrong, 16);
  assert.equal(new Set(cells.map(c => c.profileSha256)).size, 8);
  for (const [i, result] of results.entries()) {
    const { out, actual } = result;
    const peer = results[i ^ 1].out;
    if (i % 2 === 0) identical(out, peer);
    assert.equal(out.exchange.diagnostics.length, 2);
    record(actual, out, peer);
    for (const mask of [8, 4, 2]) if (!(i & mask)) {
      const other = results[i ^ mask];
      checkAxis(id, result, other, totals);
      if (id === 'R2') checkAxis('prep', { ...result, out: result.prep! }, { ...other, out: other.prep! }, counts());
    }
  }
  if (id === 'R1') for (const i of [...rows.keys()].reverse()) {
    const reversed = await replay(table, id, i);
    identical(reversed.out, results[i].out);
    assert.ok(JSON.stringify(reversed.out.state) === JSON.stringify(results[i].out.state));
  }
  return results;
}

test('each table completes 160 targets, 80 strategy pairs and 80 pairs per axis', async t => {
  t.mock.method(Date, 'now', () => 100);
  const ref = counts(), prop = counts(), across = counts();
  assert.equal(Object.keys(scenarios).length, 10);
  for (const id of Object.keys(scenarios)) await t.test(id, async () => {
    const a = await scene('reference', id, ref);
    const b = await scene('proposed', id, prop);
    for (const i of rows.keys()) {
      checkAxis(id, a[i], b[i], across);
      if (id === 'R2') checkAxis('prep', { ...a[i], out: a[i].prep! }, { ...b[i], out: b[i].prep! }, counts());
    }
  });
  assert.deepEqual(ref, { extraction: 160, prestage: 192, plan: 96, generation: 80 });
  assert.deepEqual(prop, { extraction: 160, prestage: 192, plan: 96, generation: 160 });
  assert.deepEqual(across, { extraction: 160, prestage: 144, plan: 96, generation: 160 });
});

test('key order and rotation are observable before replay', () => {
  const state = '{"a":1,"b":2}';
  const choice = { type: 'choice', instructions: '選択', criteria: { a: '一', b: '二' } } as const;
  const first = jevBytes({ state, questions: { a: choice, b: choice } });
  assert.ok(!first.equals(jevBytes({ state, questions: { b: choice, a: choice } })));
  assert.ok(!first.equals(jevBytes({ state: '{"b":2,"a":1}', questions: { a: choice, b: choice } })));
  assert.throws(() => session('000', 'repair-first', 'reference', undefined, 'relative_0'), /invalid_combo_trial/);
});

for (const table of tables) test(table + ' S02 and H11 split sensitivity, separate citations and one full guard in both strategies', async () => {
  for (const { prompt, parts } of sensitivity) for (const n of [parts.length - 1, parts.length]) {
    const human = [...parts.slice(0, n - 1), parts.slice(n - 1).join('')];
    for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
      const h = session('111', strategy, table);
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

for (const table of tables) test(table + ' H11 leading merge removes only the separate tail citation', async () => {
  const { prompt, parts } = sensitivity[1];
  const text = parts.join('');
  const earEnd = parts[0].length, tailEnd = earEnd + parts[1].length;
  const ear = 'q_2_0_' + earEnd, tail = 'q_2_' + earEnd + '_' + tailEnd;
  const merged = 'q_2_0_' + tailEnd;
  for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
    for (const combine of [false, true]) {
      const human = combine ? [parts[0] + parts[1], ...parts.slice(2)] : parts;
      const h = session('111', strategy, table);
      h.events[0].text = prompt;
      const out = await h.play({ human, ai: ['見てみよう。'], choices: { reply_0: 'answer', reply_1: 'clarify' } });
      const spans = quotes(out).filter(q => q.speaker === 'human');
      assert.equal(spans.filter(q => q.kind === 'whole_utterance_guard').length, 1);
      assert.ok(spans.every(q => q.presented));
      assert.deepEqual(spans.filter(q => q.accepted).map(q => text.slice(q.start, q.end)), human);
      const { replies } = out.trace.research.prestage;
      assert.deepEqual(replies.map(r => r.kind), ['answer', 'clarify']);
      const request = JSON.parse(out.exchange.sent[1].body.toString());
      const shown: string[] = JSON.parse(request.state).currentHuman;
      assert.equal(shown.includes(tail), !combine);
      assert.equal(shown.includes(ear), !combine);
      assert.equal(shown.includes(merged), combine);
      const boat = 'q_2_' + tailEnd + '_' + (tailEnd + parts[2].length);
      assert.deepEqual(replies.map(r => r.quoteId), combine ? [merged, boat] : [ear, tail]);
      assert.equal(spans.some(q => q.start === earEnd && q.end === tailEnd), !combine);
    }
  }
});

for (const table of tables) test(table + ' S01 versus S02 transmits question context and scripted boundaries', async () => {
  for (const second of ['脚は短い。', '脚も長い。']) {
    const parts = ['首は長い。', second];
    for (const separate of [false, true]) {
      const prompt = separate ? sensitivity[0].prompt : 'その鳥、全体はどんな感じ？';
      const human = separate ? parts : [parts.join('')];
      for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
        const h = session('111', strategy, table);
        h.events[0].text = prompt;
        const out = await h.play({ human, ai: ['見てみよう。'], choices: {} });
        const sent = JSON.parse(JSON.parse(out.exchange.sent[0].body.toString()).messages[1].content);
        assert.ok(sent.targetText === parts.join('') && sent.context.length === 1 && sent.context[0].text === prompt);
        const spans = quotes(out).filter(q => q.speaker === 'human' && q.accepted && q.presented);
        assert.deepEqual(spans.map(q => [q.start, q.end]), separate
          ? [[0, parts[0].length], [parts[0].length, sent.targetText.length]] : [[0, sent.targetText.length]]);
      }
    }
  }
});

const sample = step('形を見よう。', '上の角かな？');
const faults: Fault[] = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10'];
for (const table of tables) for (const fault of faults) test(table + ' ' + fault + ' both strategies', async () => {
  const pair: Played[] = [];
  for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
    const h = session('111', strategy, table);
    const actual = () => cell(h, fault, '111/' + strategy);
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
      const { row, attempts } = x.extraction(actual(), diagnostic, local ? 2 : 3, []);
      assert.deepEqual([row.logicalAttempts, row.rejectedAttempt, row.rejection, attempts.length],
        [local ? 2 : 1, local ? 2 : 1, 'budget', Number(local)]);
      assert.deepEqual([row.finalOk, row.fallback, row.publishedStatus], [null, null, local ? null : 'running']);
      assert.throws(() => x.send('generation', Buffer.alloc(0)), ReplayAbort);
      const accepted = local ? [] : humanQuotes(h);
      const lines = x.serialize({ cell: actual(), turn: 2, requests: x.requests(), quoteIds: local ? null : accepted.map(q => q.quoteId),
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
    const { row, attempts } = out.exchange.extraction(actual(), local, 2, quotes(out));
    record(actual(), out);
    assert.equal(attempts.length, fault === 'F1' || fault === 'F2' ? 2 : 1);
    assert.equal(ai.stats.attempts.length, fault === 'F8' ? 0 : 1);
    if (fault === 'F1' || fault === 'F2') {
      assert.equal(attempts[1].repairCode, 'copy_mismatch');
      const [first, second] = out.exchange.sent.map(r => JSON.parse(r.body.toString()));
      assert.ok(first.messages[0].content === comboSystem(table === 'proposed' ? 'split_r1' : 'c3_29812452'));
      assert.ok(second.messages[0].content === comboSystem(table === 'proposed' ? 'split_r1' : 'c3_29812452', 'copy_mismatch'));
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

for (const table of tables) test(table + ' cancellation and model mismatch cannot enter the fallback path', async () => {
  for (const reason of ['model_mismatch', 'aborted'] as const) {
    const h = session('111', 'repair-first', table);
    await assert.rejects(h.play(sample, reason), { message: reason });
    assert.equal(h.exchange.stopped?.reason, reason);
    assert.equal(h.events.length, 2);
    assert.equal(h.exchange.sent.length, 1);
    assert.equal(h.exchange.diagnostics.length, 0);
  }
});

for (const table of tables) test(table + ' paged requests preserve all five scripted issues per turn, with identical bytes and no provenance', async () => {
  const pair = [session('111', 'bypass-enabled', table), session('111', 'repair-first', table)];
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
