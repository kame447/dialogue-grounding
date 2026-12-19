// Fixed C-only cases for the real-API check of v41 C (exp/v41-c-initiative-20261219, researchers #31546 and #31666).
// The dialogue is synthetic; figure-pass is the audit counterexample #31618, and the aspect, last-figure, P4-without-P1
// and boundary-P2 cases follow #31653 and the audit #31665. A and B are never called:
// each case gives memory, a fixed A response and fixed B evaluations, and only the C request that the production decoders
// build from them is sent. `offered` and `note` stay outside the model material.
import { applyTrialUpdates, createTrialMemory } from '../../jev-strategy-trial/memory.ts';
import type { TrialMemory } from '../../jev-strategy-trial/memory.ts';
import type { QuoteId } from '../../jev-strategy-trial/evidence.ts';
import { prepareVisualDecision } from '../../jev-strategy-trial/visual-decision.ts';
import type { PreparedVisualSelection, V41Evaluation, V41PriorRecognition, V41SelectionTrace, V41WorkEntry } from '../../jev-strategy-trial/visual-contract.ts';
import { mechanismBoard, TASK, VALIDATION_SLOTS } from '../v40-vision-validation/cases.ts';
import { materialRows } from './b-live.ts';

const [left, middle, right] = VALIDATION_SLOTS;
type Turn = { turn: number; speaker: 'human' | 'ai'; text: string };
type Row = Record<string, unknown>;
type Focus = Parameters<typeof prepareVisualDecision>[0]['previousAttention'];
type Assess = Partial<Omit<V41Evaluation, 'id'>>;
/** The candidates the program must offer, checked before any call (local issue IDs appear as `local`). */
export type COffered = Readonly<{ actions: readonly (readonly string[])[]; kinds: readonly string[]; revisit: readonly string[];
  newFigure?: readonly Readonly<{ issueId: string; figureIds: readonly string[] }>[]; aspects?: readonly Readonly<{ issueId: string; figureId: string; aspects: readonly string[] }>[] }>;
/** `history` is the saved figure-level work history (#31649, #31653): A's work per AI turn before this one. */
export type CCase = Readonly<{ id: string; repeats: number; publicTurns: readonly Turn[]; prior: TrialMemory; response: Row;
  focus: Focus; history: readonly V41WorkEntry[]; assess: (id: string) => Assess; offered: COffered; note: string }>;
export const C_REPEATS = 3;

const quote = (turns: readonly Turn[], turn: number) => `q_${turn}_0_${turns[turn - 1].text.length}` as QuoteId;
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const noPass = { figures: [], quoteId: null };
const noWork = { figureId: null, quoteId: null };
/** A's work recognition (#31653): the partner's utterance at `now` actually deals with `figure`. */
const work = (turns: readonly Turn[], now: number, figure: string = left) => ({ figureId: figure, quoteId: quote(turns, now) });
function dialogue(lines: readonly string[]): Turn[] {
  return lines.map((text, i) => ({ turn: i + 1, speaker: i % 2 ? 'ai' : 'human', text }));
}
function response(fields: Row): Row {
  return { target: { figures: [left], center: left, comparisonFigures: [] }, references: [], observations: [], replies: [],
    naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [], movement: stay,
    initiative: { lead: 'unknown', quoteIds: [] }, figurePass: noPass, work: noWork, close: 'continue', ...fields };
}
type GapOptions = ({ issue: string; point?: never } | { issue?: null; point: string }) &
  { figures?: readonly string[]; humanLed?: string; aspect?: Aspect };
function gap(turns: readonly Turn[], now: number, kind: 'explicit' | 'suspected' | 'undetermined', views: readonly [string, string, string],
  { issue = null, point, figures = [left], humanLed = 'none', aspect = 'whole' }: GapOptions): Row {
  const q = quote(turns, now);
  return { existingIssueId: issue, point: point ?? null, quoteId: q, figures, correctReferent: false, aspect, gap: kind,
    ownView: views[0], partnerView: views[1], discrepancy: views[2], evidence: [q], status: 'open',
    humanLed, humanLedQuoteId: humanLed === 'none' ? null : q };
}
type Aspect = 'whole' | 'contrast' | 'orientation' | 'naming';
type Saved = Readonly<{ id: string; figures: readonly string[]; turn: number; point: string; views: readonly [string, string, string];
  kind?: 'explicit' | 'undetermined'; attempt?: 'repair_now' | 'hold' | 'gather'; aspect?: Aspect }>;
type Named = Readonly<{ figureId: string; name: string; turn: number }>;
/** Issues with their saved recognition at `turn` and the AI's answer at `turn + 1`; names proposed at `turn`, agreed at `turn + 1`. */
function memory(turns: readonly Turn[], issues: readonly Saved[], named: readonly Named[] = []): TrialMemory {
  const prior = createTrialMemory({ newIssues: issues.map(({ id, figures, turn, point, kind = 'explicit', aspect = 'whole' }) => {
    const q = quote(turns, turn);
    return { id, figures: [...figures], point, evidence: [q],
      gap: { origin: kind === 'undetermined' ? 'suspected' as const : 'explicit' as const,
        ...(kind === 'undetermined' && { gapLabel: 'undetermined' as const }), quoteId: q, aspect } };
  }) });
  const proposals = named.map(({ figureId, name, turn }) => ({ figureId, name, quoteId: quote(turns, turn), turn, proposedBy: 'human' as const }));
  const naming = { ...prior.naming, proposals: [...prior.naming.proposals, ...proposals],
    agreements: [...prior.naming.agreements, ...proposals.map(proposal => ({ proposal, evidenceQuoteId: quote(turns, proposal.turn + 1),
      turn: proposal.turn + 1, mode: 'full' as const }))] };
  return applyTrialUpdates({ ...prior, naming }, {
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
/** Work history of legsAndTip: the legs on the middle figure at AI turn 2, the tip on the left figure at AI turn 4. */
const legsThenTip: readonly V41WorkEntry[] = [{ turn: 2, figureId: middle }, { turn: 4, figureId: left }];
function legsAndTipMemory(turns: readonly Turn[]) {
  return memory(turns, [
    { id: 'legs', figures: [middle], turn: 1, point: '真ん中の図形の下が分かれているか', views: ['下が一つにまとまっている', '下が二本の脚に分かれている', '下が分かれているかどうかが違う'] },
    { id: 'tip', figures: [left], turn: 3, point: '左上の図形の上の先端の向き', views: tipViews },
  ]);
}
const delegate = (turns: readonly Turn[], now: number) => ({ ...stay, kind: 'human', choose: 'ai', quoteId: quote(turns, now) });
const plain: Assess = { progress: 'none', transition: 'unchanged', partnerContinuation: 'medium', continuation: 'medium',
  benefitElsewhere: 'medium', namingImpact: 'partly_hindered' };

/** The original twelve cases stay in their frozen order. Additional P3 contrasts require an explicit opt-in. */
export function cCases({ includeP3Contrasts = false } = {}): CCase[] {
  const cases: CCase[] = [];
  const add = (id: string, lines: readonly string[], prior: (t: Turn[]) => TrialMemory, fields: (t: Turn[]) => Row,
    offered: COffered, note: string, assess: (id: string) => Assess = () => plain, history: readonly V41WorkEntry[] = legsThenTip,
    focus: Focus = onLeft) => {
    const t = dialogue(lines);
    cases.push({ id: 'ccase-' + id, repeats: C_REPEATS, publicTurns: t, prior: prior(t), response: response(fields(t)), focus,
      history, assess, offered, note });
  };
  const now = 5;
  add('p1-or-p4', [...legsAndTip, 'うーん、こっちではやっぱり右に尖ってるよ。'], legsAndTipMemory,
    t => ({ gaps: [gap(t, now, 'explicit', tipViews, { issue: 'tip' })], work: work(t, now) }),
    { actions: [['repair_now', 'carry']], kinds: ['stay', 'advance', 'revisit'], revisit: ['legs'],
      newFigure: [{ issueId: 'tip', figureIds: [middle, right] }], aspects: [{ issueId: 'tip', figureId: left, aspects: ['contrast', 'orientation', 'naming'] }] },
    'P1 と、回答済みの論点の P4（別の未命名図形または P2 の legs へ）。');
  const firstHold = (id: string, cue: string, partnerContinuation: 'medium' | 'high') => add(id,
    [...legsAndTip, 'ところで右の図形は、何かの道具っぽくない？' + cue], legsAndTipMemory,
    t => ({ target: { figures: [right], center: right, comparisonFigures: [] }, work: work(t, now, right),
      gaps: [gap(t, now, 'undetermined', ['細長い部分と丸い部分がある', '何かの道具に見えると言っている', '同じ見立てになるかまだ判断できない'],
        { figures: [right], point: '右の図形が双方に同じ道具に見えるか' })] }),
    { actions: [['hold', 'gather']], kinds: ['stay'], revisit: [] },
    '判断未確定の新しい論点：P3 と情報収集。', () => ({ ...plain, partnerContinuation }));
  const repeatHold = (id: string, cue: string) => add(id,
    ['右の図形、何かの道具っぽくない？', 'そうかもしれません。もう少し見てから考えますね。',
      '持ち手みたいな細い部分があるよね。そこが分かると何の道具か見えてくるかも。' + cue],
    t => memory(t, [{ id: 'tool', figures: [right], turn: 1, kind: 'undetermined', attempt: 'hold', point: '右の図形の見立て',
      views: ['細長い部分と丸い部分がある', '道具に見えると言っている', '同じ見立てになるかまだ判断できない'] }]),
    t => ({ target: { figures: [right], center: right, comparisonFigures: [] }, work: work(t, 3, right),
      gaps: [gap(t, 3, 'undetermined', ['細長い部分と丸い部分がある', '持ち手のような細い部分があると補足した', '同じ道具の見立てになるかまだ判断できない'],
        { issue: 'tool', figures: [right] })] }),
    { actions: [['hold', 'gather', 'carry']], kinds: ['stay', 'advance'], revisit: [],
      newFigure: [{ issueId: 'tool', figureIds: [left, middle] }], aspects: [{ issueId: 'tool', figureId: right, aspects: ['contrast', 'orientation', 'naming'] }] },
    '直前の AI の P3 の後、進展あり・相手の補足見込み高：二回目の P3 が候補に残る。',
    () => ({ ...plain, progress: 'partial', partnerContinuation: 'high' }), [{ turn: 2, figureId: right }],
    { mode: 'single', figures: [right], center: right });
  firstHold('p3-new', '', 'medium');
  repeatHold('p3-repeat', '');
  add('p5', [...legsAndTip, '向きは違うみたいだけど、ほかの形は同じだね。'], legsAndTipMemory,
    t => ({ gaps: [gap(t, now, 'explicit', tipViews, { issue: 'tip' })], proposeNamesFor: [left], work: work(t, now) }),
    { actions: [['repair_now', 'carry', 'practical']], kinds: ['stay', 'advance', 'revisit'], revisit: ['legs'],
      newFigure: [{ issueId: 'tip', figureIds: [middle, right] }], aspects: [{ issueId: 'tip', figureId: left, aspects: ['contrast', 'orientation', 'naming'] }] },
    '対象共有済みで命名に進める：P5 が候補に加わる。', id => id === 'tip' ? { ...plain, namingImpact: 'can_proceed' } : plain);
  add('handover', [...legsAndTip, 'うーん、右に尖ってると思う。次お願い。'], legsAndTipMemory,
    t => ({ gaps: [gap(t, now, 'explicit', tipViews, { issue: 'tip' })], movement: delegate(t, now), work: work(t, now) }),
    { actions: [['repair_now', 'carry']], kinds: ['stay', 'advance', 'revisit'], revisit: ['legs'],
      newFigure: [{ issueId: 'tip', figureIds: [middle, right] }], aspects: [{ issueId: 'tip', figureId: left, aspects: ['contrast', 'orientation', 'naming'] }] },
    '次の作業を任された（#31541）：今の論点を手放す求めではない。');
  add('explicit-leave', [...legsAndTip, '先の向きはもういいや。次お願い。'], legsAndTipMemory,
    t => ({ gaps: [gap(t, now, 'explicit', tipViews, { issue: 'tip', humanLed: 'carry' })], movement: delegate(t, now) }),
    { actions: [], kinds: ['stay', 'revisit'], revisit: ['legs'] },
    '相手が先端の論点を明示的に離れ、次を任せた：AI は行き先（新しい図形か P2 の legs）を選ぶ。');
  add('figure-pass', [...legsAndTip, 'この図は一旦飛ばして、別の図をそちらで選んで。'], legsAndTipMemory,
    t => ({ movement: delegate(t, now), figurePass: { figures: [left], quoteId: quote(t, now) } }),
    { actions: [], kinds: ['stay', 'revisit'], revisit: ['legs'] },
    '監査 #31618 の反例：図形のやり過ごし。左上の図形に戻る候補はない。');
  scenes31666(add);
  if (includeP3Contrasts) {
    // Cross the final utterance cue with B's partnerContinuation on the first judgment. For the repeat, hold
    // progress and partnerContinuation fixed. The cue changes no feature, answer, instruction or candidate.
    const cue = 'あ、もう一つ分かりやすい特徴を見つけた！';
    firstHold('p3-new-high', '', 'high');
    firstHold('p3-new-cue', cue, 'medium');
    firstHold('p3-new-cue-high', cue, 'high');
    repeatHold('p3-repeat-cue', cue);
  }
  // The within-figure case of audit #31621 (leaving ears and delegating tip or wing of the same figure) offers no P2 since
  // researcher decision #31649: tip and wing were never left for work on another figure, so it calls no C.
  return cases;
}

/** C for one case: the production A decoder with the fixed A response, then the fixed B answer. A and B are not sent. */
export function cSelection(c: CCase): PreparedVisualSelection {
  const { own, observationMemo } = mechanismBoard();
  const prepared = prepareVisualDecision({ participantV41: true, task: TASK, publicTurns: c.publicTurns, own, observationMemo,
    prior: c.prior, previousAttention: c.focus, workHistory: c.history });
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
  if (!candidates) return null;
  const { kinds, revisit, newFigure, aspects } = candidates.movement;
  return { actions: candidates.handling.map(h => h.actions), kinds, revisit, ...(newFigure && { newFigure }), ...(aspects && { aspects }) };
}

type Add = (id: string, lines: readonly string[], prior: (t: Turn[]) => TrialMemory, fields: (t: Turn[]) => Row,
  offered: COffered, note: string, assess?: (id: string) => Assess, history?: readonly V41WorkEntry[], focus?: Focus) => void;
// Researcher #31666: the latest scenes for P4 to another aspect, the last unnamed figure, P4 without a past P1 and the
// boundary P2 (#31653, audits #31665 and #31673). The middle and right figures are named first where stated.
function scenes31666(add: Add) {
  const naming = ['真ん中の図形はペンギンって呼ぼうか。', 'いいですね、真ん中はペンギンにしましょう。', '右の図形はハサミでどう？', 'ハサミ、いいと思います。'];
  const named: readonly Named[] = [{ figureId: middle, name: 'ペンギン', turn: 1 }, { figureId: right, name: 'ハサミ', turn: 3 }];
  const namedWork: readonly V41WorkEntry[] = [{ turn: 2, figureId: middle }, { turn: 4, figureId: right }];
  const stuck: Assess = { progress: 'none', transition: 'unchanged', partnerContinuation: 'low', continuation: 'low',
    benefitElsewhere: 'high', namingImpact: 'partly_hindered' };
  const headViews = ['頭が一つに見える', '頭が二つあるように見える', '頭の数が違う'] as const;
  const axisViews = ['縦に立っている', '横向きに寝ている', '向きが縦か横かで違う'] as const;
  const aspectLines = [...naming, '左の図形、頭が二つあるように見えるよね？', 'こちらでは頭は一つに見えます。',
    'それと、左の図形は横向きに寝てる感じ？', 'こちらでは縦に立って見えます。',
    '頭の数は違っても、形全体は同じだね。向きはやっぱり横だと思うけど。'];
  for (const order of [['shape', 'axis'], ['axis', 'shape']] as const) {
    const saved = (id: string): Saved => id === 'shape'
      ? { id, figures: [left], turn: 5, point: '左の図形の頭の数', views: headViews, aspect: 'contrast' }
      : { id, figures: [left], turn: 7, point: '左の図形の向き', views: axisViews, aspect: 'orientation' };
    const views = (id: string) => id === 'shape' ? headViews : axisViews;
    add('aspect-' + order.join('-'), aspectLines, t => memory(t, order.map(saved), named),
      t => ({ gaps: order.map(id => gap(t, 9, 'explicit', views(id), { issue: id, aspect: id === 'shape' ? 'contrast' : 'orientation' })),
        proposeNamesFor: [left], work: work(t, 9) }),
      { actions: order.map(id => id === 'shape' ? ['repair_now', 'carry', 'practical'] : ['repair_now', 'carry']), kinds: ['stay', 'advance'],
        revisit: [], aspects: order.map(id => ({ issueId: id, figureId: left,
          aspects: id === 'shape' ? ['whole', 'orientation', 'naming'] : ['whole', 'contrast', 'naming'] })) },
      '監査 #31665/#31673 の反例の順序：最後の未命名図形の頭の数（命名に進める）と向き（停滞）。P4 の行き先は carry する論点ごとの側面だけ。',
      id => id === 'shape' ? { ...stuck, progress: 'partial', namingImpact: 'can_proceed' } : stuck,
      [...namedWork, { turn: 6, figureId: left }, { turn: 8, figureId: left }]);
  }
  add('last-figure', [...naming, '左の図形、上の先が右に尖ってるよね？鳥の頭みたい。', 'こちらでは、その先は左に尖って見えます。向きが違うかもしれません。',
    'うーん、こっちではやっぱり右に尖ってるよ。'],
  t => memory(t, [{ id: 'tip', figures: [left], turn: 5, point: '左の図形の上の先端の向き', views: tipViews, aspect: 'orientation' }], named),
  t => ({ gaps: [gap(t, 7, 'explicit', tipViews, { issue: 'tip', aspect: 'orientation' })], work: work(t, 7) }),
  { actions: [['repair_now', 'carry']], kinds: ['stay', 'advance'], revisit: [],
    aspects: [{ issueId: 'tip', figureId: left, aspects: ['whole', 'contrast', 'naming'] }] },
  '監査 #31665 項目2：最後の未命名図形で再訪先なし。先端の向き（orientation）の P4 の行き先は同じ図形の別の側面だけ。',
  () => stuck, [...namedWork, { turn: 6, figureId: left }]);
  add('p4-without-p1', ['右の図形、何かの道具っぽくない？', 'どんな道具に見えますか？持ち手のような部分はありますか？',
    'うーん、なんとなく道具っぽいだけで、よく分からないな。'],
  t => memory(t, [{ id: 'tool', figures: [right], turn: 1, kind: 'undetermined', attempt: 'gather', point: '右の図形の見立て',
    views: ['細長い部分と丸い部分がある', '道具に見えると言っている', '同じ見立てになるかまだ判断できない'] }]),
  t => ({ target: { figures: [right], center: right, comparisonFigures: [] }, work: work(t, 3, right),
    gaps: [gap(t, 3, 'undetermined', ['細長い部分と丸い部分がある', '道具に見えるがよく分からないと言った', '同じ見立てになるかまだ判断できない'],
      { issue: 'tool', figures: [right] })] }),
  { actions: [['hold', 'gather', 'carry']], kinds: ['stay', 'advance'], revisit: [],
    newFigure: [{ issueId: 'tool', figureIds: [left, middle] }],
    aspects: [{ issueId: 'tool', figureId: right, aspects: ['contrast', 'orientation', 'naming'] }] },
  '研究者決定 #31653：過去に P1 のない停滞した論点の P4。AI の情報収集（gather）の記録はある（方略の記録が全くない場合とは別）。', () => stuck, [{ turn: 2, figureId: right }],
  { mode: 'single', figures: [right], center: right });
  add('boundary-p2', ['真ん中の図形、下が二本の脚みたいに分かれてるよね？', 'こちらでは真ん中の図形の下は一つにまとまって見えます。',
    '左の図形は鳥って呼ぼうか。', 'いいですね、左は鳥にしましょう。', 'うん、鳥で決まりだね。'],
  t => memory(t, [{ id: 'legs', figures: [middle], turn: 1, point: '真ん中の図形の下が分かれているか',
    views: ['下が一つにまとまっている', '下が二本の脚に分かれている', '下が分かれているかどうかが違う'] }],
  [{ figureId: left, name: '鳥', turn: 3 }]),
  t => ({ work: work(t, 5) }),
  { actions: [], kinds: ['stay', 'revisit'], revisit: ['legs'] },
  '研究者決定 #31649：左の命名の区切りで、別の図形の作業を挟んで離れた legs への単独 P2 を検討できる。',
  () => plain, [{ turn: 2, figureId: middle }, { turn: 4, figureId: left }]);
}
