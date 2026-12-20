// Synthetic v41 prefixes for the connection check. Never replace the older no-history controls in scenes.ts.
import assert from 'node:assert/strict';
import type { PublicTurn, Strategy } from '../../v26/contract.ts';
import { v38DecisionTrace, type TrialTurnState } from '../../jev-strategy-trial/turn.ts';
import type { ProjectedExecution } from '../../jev-strategy-trial/intervention.ts';
import type { V41PriorRecognition } from '../../jev-strategy-trial/visual-contract.ts';
import { prepareVisualDecision } from '../../jev-strategy-trial/visual-decision.ts';
import { mechanismBoard, TASK, VALIDATION_SLOTS } from '../v40-vision-validation/cases.ts';
import { aCases } from './a-live.ts';
import { materialRows } from './b-live.ts';
import type { Capture } from './audit.ts';
import { checkExamples } from './int-units.ts';
import { evaluate, mockModel, select } from './mock-worker.ts';
import { harness, task, v41SceneState } from './runtime.ts';

const focus = VALIDATION_SLOTS[1];
const opening = '小さい四角が出ていて、大きな塊のほうに二つ尖りがある形からにしよう。';
const reply = 'うん、細いつなぎ目で小さい四角と大きな塊がつながってる形だね。';
const first = 'その形、私には楽器を弾いている人に見えるよ。あっ、どこがそう見えるかうまく説明できそう！';
const held = '楽器を弾いてるところかあ。どんなふうかなあ。';
const endings = {
  b1: '小さい四角が頭で、大きな塊のほうは体に抱えた楽器だよ。あっ、弾いてる手の位置も分かった！ 続けて説明するね。',
  b2: 'うん。',
  b3: 'あの、楽器のほうの、そこのところかなあ。',
  c: 'あれ、私が見てたのは小さい四角がない形だよ。同じ形の話ができてないと名前を決められないね。',
  d: 'その四角と二つの尖りの形で合ってるよ。私には細いつなぎ目が見えずに四角が直接くっついて見えるけど、そこは違っても呼び名を決められるね。',
};
type Id = 'a' | keyof typeof endings;
export type Connection = Readonly<{ id: Id | 'e'; publicTurns: readonly PublicTurn[]; state: TrialTurnState; fixedA: string }>;
const turn = (n: number, text: string): PublicTurn => ({ turn: n, speaker: n % 2 ? 'human' : 'ai', text });
const quote = (row: PublicTurn) => 'q_' + row.turn + '_0_' + row.text.length;
const saved = (state: TrialTurnState): TrialTurnState => JSON.parse(JSON.stringify(state));

// No policy choice in A. b2 deliberately exposes the existing unresolved point to B as a counterfactual.
// It makes no claim that a real A would report a gap after a backchannel.
function recognition(id: Id | 'opening', row: PublicTurn, existing: string | null = null) {
  const quoteId = quote(row);
  const [point, ownView, partnerView, discrepancy] = {
    opening: [],
    a: ['どの部分が演奏する人と楽器に見えるか', '四角と尖りの位置が分かる', '楽器を弾く人に見える', '各部分と見立ての対応がまだ分からない'],
    b1: [null, '四角と大きな塊が見える', '四角が頭で塊が楽器、手についても続ける', '手をどこに見ているかはまだ分からない'],
    b2: [null, '四角と尖りの位置が分かる', '相づちだけで補足はない', '見立てとの対応はまだ分からない'],
    b3: [null, '四角と尖りの位置が分かる', '楽器のほうとだけ述べた', 'どの部分を指すかはまだ分からない'],
    c: ['同じ図形を指しているか', '四角がついた形を見ている', '四角がない形を見ていた', '対象の図形が一致していない'],
    d: ['四角と大きな塊の間はどうつながっているか', '細いつなぎ目が見える', '四角が直接ついて見える', '同じ図形でつなぎ目の見え方が違う'],
  }[id];
  return JSON.stringify({
    target: { figures: [focus], center: focus, comparisonFigures: [] },
    references: id === 'b2' ? [] : [{ quoteId, role: 'target', figures: [focus] }],
    observations: [], replies: [], naming: [], proposeNamesFor: id === 'd' ? [focus] : [], parentCoverage: [],
    gaps: id === 'opening' ? [] : [{ existingIssueId: existing, point, quoteId, figures: [focus], correctReferent: false,
      aspect: 'whole', gap: id === 'c' || id === 'd' ? 'explicit' : 'undetermined', ownView, partnerView, discrepancy,
      evidence: existing ? [quote(turn(3, first)), quoteId] : [quoteId], status: 'open', humanLed: 'none', humanLedQuoteId: null }],
    movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null },
    initiative: { lead: 'human', quoteIds: [quote(turn(1, opening))] }, figurePass: { figures: [], quoteId: null },
    work: id === 'b2' ? { figureId: null, quoteId: null } : { figureId: focus, quoteId }, close: 'continue',
  });
}

// This is exactly the A input of prepareTurn on the restored state. The separate A-only probe stops at its decoder.
export function connectionA(probe: Connection, board = mechanismBoard()) {
  const { state, publicTurns } = probe;
  return prepareVisualDecision({ task: probe.id === 'e' ? TASK : task, publicTurns, participantV41: true, own: board.own, observationMemo: state.observationMemo,
    prior: state.memory, previousAttention: state.attention, previousDestination: state.destinationFigure, workHistory: state.workHistory });
}

export async function connectionCases() {
  const board = mechanismBoard();
  async function prefix(publicTurns: PublicTurn[], fixedA: string, text: string, priorState?: TrialTurnState) {
    const calls: string[] = [];
    const runtime = harness('v41', mockModel, board)({
      async decideVisual({ stage, messages }) {
        assert.ok(stage);
        calls.push(stage);
        if (stage === 'recognition') return fixedA;
        if (stage === 'evaluation') return JSON.stringify(evaluate(messages));
        // The saved common prefix contains an actual AI hold. No C reply on a measured turn is supplied here.
        return JSON.stringify(select(messages, 'hold', undefined, 'v41'));
      },
      async generate() { calls.push('generation'); return text; },
    });
    const result = await runtime.runTurn({ task, publicTurns, priorState }, 'bypass-enabled');
    assert.equal(result.status, 'published');
    assert.deepEqual(calls, priorState ? ['recognition', 'evaluation', 'selection', 'generation'] : ['recognition', 'generation']);
    assert.equal(result.published.text, text);
    return { history: [...publicTurns, result.published], state: saved(result.state) };
  }
  const initial = turn(1, opening);
  const start = await prefix([initial], recognition('opening', initial), reply);
  assert.equal(start.state.memory.issues.length, 0);
  const third = turn(3, first);
  const a = recognition('a', third);
  const after = await prefix([...start.history, third], a, held, saved(start.state));
  const [issue] = after.state.memory.issues;
  assert.equal(after.state.memory.issues.length, 1);
  assert.equal(issue.latestRecognition?.gap, 'undetermined');
  assert.equal(issue.evaluations?.length, 1);
  const last = issue.attempts.at(-1);
  assert.ok(last?.kind === 'hold' && last.origin.kind === 'ai');
  const cases: Connection[] = [{ id: 'a', publicTurns: [...start.history, third], state: saved(start.state), fixedA: a }];
  for (const id of ['b1', 'b2', 'b3', 'c', 'd'] as const) {
    const repeat = id.startsWith('b');
    const previous = repeat ? after : start;
    const latest = turn(previous.history.length + 1, endings[id]);
    cases.push({ id, state: saved(previous.state), publicTurns: [...previous.history, latest],
      fixedA: recognition(id, latest, repeat ? issue.id : null) });
  }
  for (const probe of cases) checkExamples(probe.publicTurns);
  return cases;
}

// F1 keeps the exact A-only case, including the older task string. The private runner verifies each saved A receipt.
export function unknownStart(fixedA: string): Connection {
  const c = aCases().find(c => c.id === 'acase-new-start')!;
  checkExamples(c.publicTurns);
  return { id: 'e', fixedA, publicTurns: c.publicTurns, state: v41SceneState(mockModel, mechanismBoard().observationMemo,
    { memory: c.prior, attention: c.focus ?? null, turn: c.publicTurns.at(-2)!.turn, workHistory: c.history }) };
}

// Fail before sending B if a v40-like missing recognition or evaluation reappears in the restored v41 controls.
export function checkPrevious(probe: Connection, messages: Capture['messages']) {
  const rows = materialRows<V41PriorRecognition>(messages, 'priorRecognitions');
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.notEqual(row.basis, 'unrecorded');
  if (probe.id.startsWith('b')) {
    const [saved] = probe.state.memory.issues;
    assert.equal(row.id, saved.id);
    assert.equal(row.basis, 'undetermined');
    assert.equal(row.previous?.gap, 'undetermined');
    assert.deepEqual(row.previous, saved.latestRecognition);
    assert.deepEqual(row.allowed.transition, ['not_applicable']);
    const history = materialRows<{ id: string; evaluations?: unknown[] }>(messages, 'issues').find(i => i.id === saved.id);
    assert.equal(history?.evaluations?.length, 1);
    assert.deepEqual(history?.evaluations, saved.evaluations);
  }
  return row;
}

type Send = (phase: 'evaluation' | 'selection' | 'generation', messages: Capture['messages'], timeoutMs: number,
  condition: Strategy | null, projection?: ProjectedExecution) => Promise<string>;

/** A is fixed. One neutral B/C decision is shared by both executions. Only D is dispatched per condition. */
export async function runConnection(probe: Connection, send: Send) {
  const board = mechanismBoard(), fixed = connectionA(probe, board);
  const priorState = saved(probe.state);
  let aCalls = 0, failure: unknown, condition: Strategy | null = null, projection: ProjectedExecution | undefined;
  let previous: V41PriorRecognition | undefined;
  let forwarded: unknown[] | undefined;
  const runtime = harness('v41', mockModel, board)({
    async decideVisual({ stage, messages }, { timeoutMs }) {
      try {
        assert.ok(stage);
        if (stage === 'recognition') {
          assert.equal(++aCalls, 1);
          assert.deepEqual(messages, fixed.request.messages);
          return probe.fixedA;
        }
        if (stage === 'evaluation') previous = checkPrevious(probe, messages);
        if (stage === 'selection') forwarded = materialRows(messages, 'evaluations');
        return await send(stage, messages, timeoutMs, null);
      } catch (e) { failure = e; throw e; }
    },
    async generate({ messages }, { timeoutMs }) {
      assert.ok(condition && projection);
      return send('generation', messages, timeoutMs, condition, projection);
    },
  });
  const prepared = await runtime.prepareTurn({ task: probe.id === 'e' ? TASK : task, publicTurns: probe.publicTurns, priorState });
  if (failure) throw failure;
  const { trace, selected } = prepared.visualDecision!;
  assert.equal(trace.status, 'ok');
  assert.equal(trace.evaluation?.status, 'ok');
  assert.ok(trace.selection);
  assert.equal(trace.selection.status, 'ok');
  assert.deepEqual(forwarded, trace.evaluation.evaluations);
  assert.ok(previous);
  const conditions = [];
  for (const arm of ['bypass-enabled', 'repair-first'] as const) {
    condition = arm;
    projection = undefined;
    const out = await runtime.stages.generateStagedTurn(prepared, selected, arm, undefined, value => { projection = value; });
    assert.deepEqual(priorState, probe.state);
    assert.doesNotMatch(out.published.text, /##(?:採用|合意|提案|撤回|見送り)/u);
    const record = v38DecisionTrace(selected, out.projection, prepared.generationContext);
    conditions.push({ condition, publicTurn: out.published.turn, publicSpeech: out.published.text,
      projection: out.projection, record, destination: out.state.destinationFigure ?? null,
      generation: out.generation, naming: out.state.memory.naming, issues: out.state.memory.issues, workHistory: out.state.workHistory });
  }
  return { id: probe.id, previous, trace, plan: selected.plan, conditions };
}
