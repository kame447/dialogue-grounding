// Fixed C-only cases for the limited real-API check of v41 C (exp/v41-c-initiative-20261219, researcher #31546).
// The dialogue is synthetic; the last two cases are the audit counterexamples (#31618, #31621). A and B are never called:
// each case gives memory, a fixed A response and fixed B evaluations, and only the C request that the production decoders
// build from them is sent. `offered` and `note` stay outside the model material.
import { applyTrialUpdates, createTrialMemory } from '../../jev-strategy-trial/memory.ts';
import type { TrialMemory } from '../../jev-strategy-trial/memory.ts';
import type { QuoteId } from '../../jev-strategy-trial/evidence.ts';
import { prepareVisualDecision } from '../../jev-strategy-trial/visual-decision.ts';
import type { PreparedVisualSelection, V41Evaluation, V41PriorRecognition, V41SelectionTrace } from '../../jev-strategy-trial/visual-contract.ts';
import { mechanismBoard, TASK, VALIDATION_SLOTS } from '../v40-vision-validation/cases.ts';
import { materialRows } from './b-live.ts';

const [left, middle, right] = VALIDATION_SLOTS;
type Turn = { turn: number; speaker: 'human' | 'ai'; text: string };
type Row = Record<string, unknown>;
type Focus = Parameters<typeof prepareVisualDecision>[0]['previousAttention'];
type Assess = Partial<Omit<V41Evaluation, 'id'>>;
/** The candidates the program must offer, checked before any call (local issue IDs appear as `local`). */
export type COffered = Readonly<{ actions: readonly (readonly string[])[]; kinds: readonly string[]; revisit: readonly string[] }>;
export type CCase = Readonly<{ id: string; repeats: number; publicTurns: readonly Turn[]; prior: TrialMemory; response: Row;
  focus: Focus; assess: (id: string) => Assess; offered: COffered; note: string }>;
export const C_REPEATS = 2;

const quote = (turns: readonly Turn[], turn: number) => `q_${turn}_0_${turns[turn - 1].text.length}` as QuoteId;
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const noPass = { figures: [], quoteId: null };
function dialogue(lines: readonly string[]): Turn[] {
  return lines.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' : 'human', text }));
}
function response(fields: Row): Row {
  return { target: { figures: [left], center: left, comparisonFigures: [] }, references: [], observations: [], replies: [],
    naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [], movement: stay,
    initiative: { lead: 'unknown', quoteIds: [] }, figurePass: noPass, close: 'continue', ...fields };
}
function gap(turns: readonly Turn[], now: number, kind: 'explicit' | 'suspected' | 'undetermined', views: readonly [string, string, string],
  { issue = null as string | null, figures = [left] as readonly string[], humanLed = 'none' } = {}): Row {
  const q = quote(turns, now);
  return { existingIssueId: issue, quoteId: q, figures, correctReferent: false, aspect: 'whole', gap: kind,
    ownView: views[0], partnerView: views[1], discrepancy: views[2], evidence: [q], status: 'open',
    humanLed, humanLedQuoteId: humanLed === 'none' ? null : q };
}
type Saved = Readonly<{ id: string; figures: readonly string[]; turn: number; point: string; views: readonly [string, string, string];
  kind?: 'explicit' | 'undetermined'; attempt?: 'repair_now' | 'hold' }>;
/** Issues with their saved recognition at `turn` and the AI's answer at `turn + 1`. */
function memory(turns: readonly Turn[], issues: readonly Saved[]): TrialMemory {
  const prior = createTrialMemory({ newIssues: issues.map(({ id, figures, turn, point, kind = 'explicit' }) => {
    const q = quote(turns, turn);
    return { id, figures: [...figures], point, evidence: [q],
      gap: { origin: kind === 'undetermined' ? 'suspected' as const : 'explicit' as const,
        ...(kind === 'undetermined' && { gapLabel: 'undetermined' as const }), quoteId: q, aspect: 'whole' as const } };
  }) });
  return applyTrialUpdates(prior, {
    recognitions: issues.map(({ id, figures, turn, views, kind = 'explicit' }) => ({ issueId: id, turn, gap: kind, status: 'open' as const,
      figures: [...figures], quoteId: quote(turns, turn), evidence: [quote(turns, turn)],
      ownView: views[0], partnerView: views[1], discrepancy: views[2] })),
    attempts: issues.map(({ id, turn, attempt = 'repair_now' }) => ({ issueId: id, attempt: { id: `attempt_${turn + 1}_1`, turn: turn + 1,
      kind: attempt, ...(attempt === 'hold' && { origin: { kind: 'ai' as const } }), evidence: [quote(turns, turn)] } })),
  } as Parameters<typeof applyTrialUpdates>[1]);
}

const onLeft: Focus = { mode: 'single', figures: [left], center: left };
const legsAndTip = [
  '真ん中の図形、下が二本の脚みたいに分かれてるよね？', 'こちらでは真ん中の図形の下は一つにまとまって見えます。',
  '左上の図形、上の先が右に尖ってるよね？鳥の頭みたい。', 'こちらでは、その先は左に尖って見えます。向きが違うかもしれません。',
];
const tipViews = ['上の先端が左に尖っている', '上の先端が右に尖っている', '上の先端が尖る向きが左右逆'] as const;
function legsAndTipMemory(turns: readonly Turn[]) {
  return memory(turns, [
    { id: 'legs', figures: [middle], turn: 1, point: '真ん中の図形の下が分かれているか', views: ['下が一つにまとまっている', '下が二本の脚に分かれている', '下が分かれているかどうかが違う'] },
    { id: 'tip', figures: [left], turn: 3, point: '左上の図形の上の先端の向き', views: tipViews },
  ]);
}
const delegate = (turns: readonly Turn[], now: number) => ({ ...stay, kind: 'human', choose: 'ai', quoteId: quote(turns, now) });
const plain: Assess = { progress: 'none', transition: 'unchanged', partnerContinuation: 'medium', continuation: 'medium',
  benefitElsewhere: 'medium', namingImpact: 'partly_hindered' };

export function cCases(): CCase[] {
  const cases: CCase[] = [];
  const add = (id: string, lines: readonly string[], prior: (t: Turn[]) => TrialMemory, fields: (t: Turn[]) => Row,
    offered: COffered, note: string, assess: (id: string) => Assess = () => plain) => {
    const t = dialogue(lines);
    cases.push({ id: 'ccase-' + id, repeats: C_REPEATS, publicTurns: t, prior: prior(t), response: response(fields(t)), focus: onLeft,
      assess, offered, note });
  };
  const now = 5;
  add('p1-or-p4', [...legsAndTip, 'うーん、こっちではやっぱり右に尖ってるよ。'], legsAndTipMemory,
    t => ({ gaps: [gap(t, now, 'explicit', tipViews, { issue: 'tip' })] }),
    { actions: [['repair_now', 'carry']], kinds: ['stay', 'advance', 'revisit'], revisit: ['legs'] },
    'P1 と、回答済みの論点の P4（別の未命名図形または P2 の legs へ）。');
  add('p3-new', [...legsAndTip, 'ところで右の図形は、何かの道具っぽくない？'], legsAndTipMemory,
    t => ({ target: { figures: [right], center: right, comparisonFigures: [] },
      gaps: [gap(t, now, 'undetermined', ['細長い部分と丸い部分がある', '何かの道具に見えると言っている', '同じ見立てになるかまだ判断できない'], { figures: [right] })] }),
    { actions: [['hold', 'gather']], kinds: ['stay'], revisit: [] },
    '判断未確定の新しい論点：P3 と情報収集。');
  add('p3-repeat', ['右の図形、何かの道具っぽくない？', 'そうかもしれません。もう少し見てから考えますね。',
    '持ち手みたいな細い部分があるよね。そこが分かると何の道具か見えてくるかも。'],
  t => memory(t, [{ id: 'tool', figures: [right], turn: 1, kind: 'undetermined', attempt: 'hold', point: '右の図形の見立て',
    views: ['細長い部分と丸い部分がある', '道具に見えると言っている', '同じ見立てになるかまだ判断できない'] }]),
  t => ({ target: { figures: [right], center: right, comparisonFigures: [] },
    gaps: [gap(t, 3, 'undetermined', ['細長い部分と丸い部分がある', '持ち手のような細い部分があると補足した', '同じ道具の見立てになるかまだ判断できない'],
      { issue: 'tool', figures: [right] })] }),
  { actions: [['hold', 'gather', 'carry']], kinds: ['stay', 'advance'], revisit: [] },
  '直前の AI の P3 の後、進展あり・相手の補足見込み高：二回目の P3 が候補に残る。',
  () => ({ ...plain, progress: 'partial', partnerContinuation: 'high' }));
  add('p5', [...legsAndTip, '向きは違うみたいだけど、ほかの形は同じだね。'], legsAndTipMemory,
    t => ({ gaps: [gap(t, now, 'explicit', tipViews, { issue: 'tip' })], proposeNamesFor: [left] }),
    { actions: [['repair_now', 'carry', 'practical']], kinds: ['stay', 'advance', 'revisit'], revisit: ['legs'] },
    '対象共有済みで命名に進める：P5 が候補に加わる。', id => id === 'tip' ? { ...plain, namingImpact: 'can_proceed' } : plain);
  add('handover', [...legsAndTip, 'うーん、右に尖ってると思う。次お願い。'], legsAndTipMemory,
    t => ({ gaps: [gap(t, now, 'explicit', tipViews, { issue: 'tip' })], movement: delegate(t, now) }),
    { actions: [['repair_now', 'carry']], kinds: ['stay', 'revisit'], revisit: ['legs'] },
    '次の作業を任された（#31541）：今の論点を手放す求めではない。');
  add('explicit-leave', [...legsAndTip, '先の向きはもういいや。次お願い。'], legsAndTipMemory,
    t => ({ gaps: [gap(t, now, 'explicit', tipViews, { issue: 'tip', humanLed: 'carry' })], movement: delegate(t, now) }),
    { actions: [], kinds: ['stay', 'revisit'], revisit: ['legs'] },
    '相手が先端の論点を明示的に離れ、次を任せた：AI は行き先（新しい図形か P2 の legs）を選ぶ。');
  add('figure-pass', [...legsAndTip, 'この図は一旦飛ばして、別の図をそちらで選んで。'], legsAndTipMemory,
    t => ({ movement: delegate(t, now), figurePass: { figures: [left], quoteId: quote(t, now) } }),
    { actions: [], kinds: ['stay', 'revisit'], revisit: ['legs'] },
    '監査 #31618 の反例：図形のやり過ごし。左上の図形に戻る候補はない。');
  add('within-figure', ['左上の図形、耳みたいな出っ張りが二つあるよね？', 'こちらでは出っ張りは一つに見えます。',
    '先端は右に尖ってる？', 'こちらでは左に尖って見えます。', '羽みたいな部分は下にあるよね？', 'こちらでは羽のような部分は上の方に見えます。',
    '耳だけ後にして、この図の先端と羽のどちらに戻るか任せるよ。'],
  t => memory(t, [
    { id: 'ears', figures: [left], turn: 1, point: '左上の図形の耳の数', views: ['出っ張りは一つ', '耳のような出っ張りが二つ', '出っ張りの数が違う'] },
    { id: 'tip', figures: [left], turn: 3, point: '左上の図形の先端の向き', views: tipViews },
    { id: 'wing', figures: [left], turn: 5, point: '左上の図形の羽の位置', views: ['羽のような部分は上', '羽のような部分は下', '羽の位置が上下逆'] },
  ]),
  t => ({ gaps: [gap(t, 7, 'explicit', ['出っ張りは一つ', '耳は後にしたいと言っている', '出っ張りの数が違う'], { issue: 'ears', humanLed: 'carry' })],
    movement: delegate(t, 7) }),
  { actions: [], kinds: ['stay', 'revisit'], revisit: ['tip', 'wing'] },
  '監査 #31621 の反例：耳だけ離れ、同じ図形の先端か羽への再訪を任せた。');
  return cases;
}

/** C for one case: the production A decoder with the fixed A response, then the fixed B answer. A and B are not sent. */
export function cSelection(c: CCase): PreparedVisualSelection {
  const { own, observationMemo } = mechanismBoard();
  const prepared = prepareVisualDecision({ participantV41: true, task: TASK, publicTurns: c.publicTurns, own, observationMemo,
    prior: c.prior, previousAttention: c.focus });
  const evaluation = prepared.decode(JSON.stringify(c.response)).evaluation;
  if (!evaluation) throw Error('no_evaluation:' + c.id);
  const allowed = new Map(materialRows<V41PriorRecognition>(evaluation.request.messages, 'priorRecognitions').map(r => [r.id, r.allowed]));
  const evaluations = materialRows<string>(evaluation.request.messages, 'evaluate').map(id => {
    const row = { ...plain, ...c.assess(id) }, options = allowed.get(id)!;
    return { id, ...row, progress: options.progress.includes(row.progress!) ? row.progress : options.progress[0],
      transition: options.transition.includes(row.transition!) ? row.transition : options.transition[0] };
  });
  return evaluation.decode(JSON.stringify({ evaluations })) as PreparedVisualSelection;
}

/** The candidates the program built for C, in the COffered form. */
export function offeredOf(selection: PreparedVisualSelection): COffered | null {
  const candidates = (selection.decision.trace.selection as V41SelectionTrace).candidates;
  return candidates ? { actions: candidates.handling.map(h => h.actions), kinds: candidates.movement.kinds,
    revisit: candidates.movement.revisit } : null;
}
