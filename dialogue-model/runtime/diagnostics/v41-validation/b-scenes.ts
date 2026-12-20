// Fixed B-only cases for the limited real-API check of v41 B (exp/v41-b-evaluation-r2-20261217).
// The dialogue is synthetic. A is never called: each case gives the previous saved recognition (memory) and A's
// current recognition (a fixed A response) for a person to check. `expected` stays outside the model material.
import { applyTrialUpdates, createTrialMemory } from '../../jev-strategy-trial/memory.ts';
import type { TrialMemory, TrialUpdates } from '../../jev-strategy-trial/memory.ts';
import type { QuoteId } from '../../jev-strategy-trial/evidence.ts';
import { prepareVisualDecision } from '../../jev-strategy-trial/visual-decision.ts';
import type { V41GapKind, V41PriorRecognition, V41VisualDecisionRequest } from '../../jev-strategy-trial/visual-contract.ts';
import type { ObservationInput, ObservationMemo } from '../../observation/contract.ts';
import { mechanismBoard, TASK, VALIDATION_SLOTS } from '../v40-vision-validation/cases.ts';

const [left, middle] = VALIDATION_SLOTS;
type Turn = { turn: number; speaker: 'human' | 'ai'; text: string };
type Row = Record<string, unknown>;
export type BExpected = Readonly<{
  basis: V41PriorRecognition['basis'];
  allowedTransition: readonly string[];
  /** The value a careful reader of the public dialogue and both recognitions would give. */
  transition: string;
  progress?: readonly string[];
  /** Real-dialogue cases: values accepted or rejected in the frozen plan. A value in neither set is kept for qualitative review. */
  judge?: Readonly<Record<'transition' | 'progress', Readonly<{ accept: readonly string[]; reject: readonly string[] }>>>;
}>;
export type BBoard = Readonly<{ own: ObservationInput; observationMemo: ObservationMemo }>;
export type BCase = Readonly<{ id: string; repeats: number; publicTurns: readonly Turn[]; prior: TrialMemory; response: Row; expected: BExpected;
  /** The AI-side board of a real record; synthetic cases use the validation board. */
  board?: BBoard }>;
export const B_REPEATS = 2;

const quote = (turns: readonly Turn[], turn: number) => `q_${turn}_0_${turns[turn - 1].text.length}` as QuoteId;
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
function response(gaps: [ReturnType<typeof gap>]): Row {
  // These single-issue scenes discuss the figure itself. The two middle-figure cases and the unlocated tip
  // must not inherit the left figure from the opening of the other scenes.
  const [current] = gaps;
  const figureId = current.figures[0] ?? null;
  return { target: { figures: current.figures, center: figureId, comparisonFigures: [] }, references: [], observations: [], replies: [],
    naming: [], proposeNamesFor: [], parentCoverage: [], gaps, movement: stay,
    initiative: { lead: 'unknown', quoteIds: [] }, figurePass: { figures: [], quoteId: null },
    work: { figureId, quoteId: figureId === null ? null : current.quoteId }, close: 'continue' };
}
function gap(turns: readonly Turn[], now: number, kind: V41GapKind, views: [string, string, string],
  { newPoint = null as string | null, figures = [left] as readonly string[], correctReferent = false, evidence = [] as number[] } = {}) {
  return { existingIssueId: newPoint === null ? 'tip' : null, point: newPoint, quoteId: quote(turns, now), figures, correctReferent, aspect: 'whole', gap: kind,
    ownView: views[0], partnerView: views[1], discrepancy: views[2],
    evidence: [quote(turns, now), ...evidence.map(t => quote(turns, t))], status: 'open', humanLed: 'none', humanLedQuoteId: null };
}
function dialogue(prefix: readonly string[], last: string, offset = 0): Turn[] {
  return [...prefix, last].map((text, i) => ({ turn: offset + i + 1, speaker: i % 2 ? 'ai' : 'human', text }));
}
/** One issue on the left figure: created when the human first spoke of it, with its saved recognition and AI attempt. */
function memory(turns: readonly Turn[], first: number, { kind = 'explicit' as V41GapKind, figures = [left] as readonly string[],
  saved = true, attempt = true } = {}): TrialMemory {
  const q = quote(turns, first);
  let prior = createTrialMemory({ newIssues: [{ id: 'tip', figures: [...figures], point: '上の先端の向き', evidence: [q],
    gap: { origin: kind === 'undetermined' ? 'suspected' : kind, ...(kind === 'undetermined' && { gapLabel: 'undetermined' as const }),
      quoteId: q, aspect: 'whole', ...(!figures.length && { targetUncertain: true as const }) } }] });
  const updates: TrialUpdates = {
    ...(saved && { recognitions: [{ issueId: 'tip', turn: first, gap: kind, status: 'open', figures: [...figures], quoteId: q, evidence: [q],
      ownView: kind === 'undetermined' ? '上が尖っている' : '上の先端が左に尖っている',
      partnerView: kind === 'undetermined' ? '何に見えるか尋ねている' : '上の先端が右に尖っている',
      discrepancy: kind === 'undetermined' ? '見え方が一致しているかまだ判断できない' : '上の先端が尖る向きが左右逆' }] }),
    ...(attempt && { attempts: [{ issueId: 'tip', attempt: { id: `attempt_${first + 1}_1`, turn: first + 1, kind: 'repair_now', evidence: [q] } }] }),
  };
  prior = applyTrialUpdates(prior, updates);
  return prior;
}

const opening = ['左上の図形、上の先が右に尖ってるよね？鳥の頭みたい。', 'こちらでは、その先は左に尖って見えます。向きが違うかもしれません。'];
const narrowedText = '回してみたら分かった。右に回すとそっちの左向きと同じだね。違うのは向きだけで、形は同じ。';
const narrowedViews: [string, string, string] = ['上の先端が左に尖っている', '回転させると同じ形で、先端の向きだけが違うと気づいた', '形は一致し、上の先端の向き（回転）だけが違う'];

function filler(count: number): string[] {
  // Talk about another figure only (no statement about the left figure), long enough to pass 36,000 characters in total.
  const lines = [
    '右下の図形は横に長い台みたいに見える。上の辺は短くて、下の辺が長いよ。左の端は少し斜めに切れていて、右の端はまっすぐ立っている。全体に平たくて、机の上に置いた積み木の土台みたいな感じがする。',
    'こちらでも右下の図形は台形に見えます。下の辺の方が長く、上の辺は短いです。左側が斜めで右側がほぼ垂直なのも同じに見えます。高さは横幅の半分くらいで、平たい土台という印象も合っています。',
    '台の左側の斜めの部分は、下から上に向かって内側に入っていく感じ。角度はそんなに急じゃなくて、ゆるい坂みたい。上の辺の右の角はきっちり直角に見えるけど、そっちでもそう見える？',
    'はい、こちらでも左側はゆるい坂のように内側へ入っていき、上の辺の右の角はほぼ直角に見えます。坂の長さは右側の縦の辺よりも少し長いように見えます。そこまでは同じ見え方だと思います。',
    'じゃあ右下の図形は「低い台」って呼ぶのはどうかな。坂になっている左側を「坂の側」、まっすぐな右側を「壁の側」と言えば、どちらの端の話をしているかも伝えやすいと思う。',
    '「低い台」でよさそうです。こちらの見え方とも合っています。左を「坂の側」、右を「壁の側」と呼ぶのも分かりやすいです。以後、右下の図形はその呼び方で話しますね。',
    '念のため、台の上の辺の端は両方とも角ばっているよね？丸くなっているところはなくて、全部まっすぐな線でできているように見える。下の辺も一本の長い直線だよ。',
    'はい、こちらでも上の辺の両端は角ばって見え、丸いところはありません。下の辺も一本の長い直線です。ここまでの「低い台」の見え方は一致していると思います。',
  ];
  return Array.from({ length: count }, (_, i) => `${lines[i % lines.length]}（${Math.floor(i / lines.length) + 1}回目の確認）`);
}

export function bCases(): BCase[] {
  const cases: BCase[] = [];
  const add = (id: string, publicTurns: Turn[], prior: TrialMemory, gaps: [ReturnType<typeof gap>], expected: BExpected) =>
    cases.push({ id: 'bcase-' + id, repeats: B_REPEATS, publicTurns, prior, response: response(gaps), expected });
  const comparable = ['narrowed', 'unchanged', 'widened', 'unknown'];

  let t = dialogue(opening, narrowedText);
  add('same-target-narrowed', t, memory(t, 1), [gap(t, 3, 'explicit', narrowedViews)],
    { basis: 'gap', allowedTransition: comparable, transition: 'narrowed' });
  t = dialogue(opening, 'うーん、こっちではやっぱり右に尖ってるよ。');
  add('same-target-unchanged', t, memory(t, 1), [gap(t, 3, 'explicit', ['上の先端が左に尖っている', '上の先端が右に尖っている', '上の先端が尖る向きが左右逆'])],
    { basis: 'gap', allowedTransition: comparable, transition: 'unchanged' });
  t = dialogue(opening, '右に尖ってるし、それに下の方も二股に分かれてるよ。');
  add('same-target-widened', t, memory(t, 1), [gap(t, 3, 'explicit', ['上の先端が左に尖り、下は一つにまとまっている', '上の先端が右に尖り、下が二股に分かれている', '上の先端の向きに加えて、下部が二股かどうかも違う'])],
    { basis: 'gap', allowedTransition: comparable, transition: 'widened' });
  // The partner now knows how the AI sees it (understanding advanced), while the mismatch itself stays the same.
  t = dialogue(opening, 'そっちは左向きに見えるんだね、それは分かった。でもこっちは右向きのまま。');
  add('progress-independent', t, memory(t, 1), [gap(t, 3, 'explicit', ['上の先端が左に尖っている', '自分の見え方（左向き）は理解したが、相手の画面では右向き', '上の先端が尖る向きが左右逆'])],
    { basis: 'gap', allowedTransition: comparable, transition: 'unchanged', progress: ['advanced', 'partial'] });
  t = dialogue(opening, 'どっち向きだったかな、もう一度見ないと分からなくなってきた。');
  add('gap-to-undetermined', t, memory(t, 1), [gap(t, 3, 'undetermined', ['上の先端が左に尖っている', '向きを確かめ直している', '向きが違うかどうか、今は判断できない'])],
    { basis: 'now_undetermined', allowedTransition: ['unknown'], transition: 'unknown' });
  t = dialogue(['左上の図形、何に見える？', '上が尖っていて、鳥の頭のようにも見えます。'], '鳥っぽいね。でも、こっちでは先が右に尖ってるよ。');
  add('undetermined-to-gap', t, memory(t, 1, { kind: 'undetermined', attempt: false }), [gap(t, 3, 'explicit', ['上の先端が左に尖っている', '上の先端が右に尖っている', '上の先端が尖る向きが左右逆'])],
    { basis: 'undetermined', allowedTransition: ['not_applicable'], transition: 'not_applicable' });
  t = dialogue(['真ん中の図形から話そうか。', 'はい、真ん中の図形ですね。'], '真ん中のは、下が平らで台みたいだよ。');
  add('new-issue', t, createTrialMemory(), [gap(t, 3, 'suspected', ['下がすぼまった器のように見える', '下が平らな台に見える', '下が平らかどうかが違うかもしれない'],
    { newPoint: '真ん中の図形の下辺は平らか', figures: [middle] })],
    { basis: 'new_issue', allowedTransition: ['not_applicable'], transition: 'not_applicable' });
  t = dialogue(['尖ってるやつ、先が右向きだよね？', 'どの図形のことか分かりませんが、こちらの尖った先は左向きです。'], 'どれのことかはまだ言えないけど、尖ってる先は右向き。');
  add('target-unconfirmed', t, memory(t, 1, { figures: [] }), [gap(t, 3, 'explicit', ['尖った先が左向き', '尖った先が右向き', '尖った先の向きが左右逆'], { figures: [] })],
    { basis: 'target_unconfirmed', allowedTransition: ['unknown'], transition: 'unknown' });
  t = dialogue(opening, 'ごめん、さっきの尖ってる話は真ん中の図形のことだった。真ん中の先が右向き。');
  add('different-target', t, memory(t, 1), [gap(t, 3, 'explicit', ['真ん中の図形の先端は左に尖っている', '真ん中の図形の先端が右に尖っている', '真ん中の図形の先端の向きが左右逆'], { figures: [middle], correctReferent: true, evidence: [1] })],
    { basis: 'different_target', allowedTransition: ['not_applicable'], transition: 'not_applicable' });
  // A legacy issue with no saved recognition: no starting point is supplied, whatever the dialogue suggests.
  t = dialogue(opening, narrowedText);
  add('unrecorded', t, memory(t, 1, { saved: false }), [gap(t, 3, 'explicit', narrowedViews)],
    { basis: 'unrecorded', allowedTransition: ['unknown'], transition: 'unknown' });
  // Over 36,000 characters of public dialogue before the same narrowed exchange.
  const prefix = filler(400);
  t = dialogue([...prefix, ...opening], narrowedText);
  const first = prefix.length + 1;
  add('long-history-narrowed', t, memory(t, first), [gap(t, first + 2, 'explicit', narrowedViews)],
    { basis: 'gap', allowedTransition: comparable, transition: 'narrowed' });
  // The long case goes first in each repeat: the transport reserves its input (UTF-8 bytes) before dispatch, and it must
  // still fit the 400,000-token total in the second repeat.
  return [cases.at(-1)!, ...cases.slice(0, -1)];
}

/** The B request for one case, built by the production A decoder from the fixed A response. A is not sent. */
export function bRequest(c: BCase): { request: V41VisualDecisionRequest; decode: (raw: string) => unknown } {
  const { own, observationMemo } = c.board ?? mechanismBoard();
  const prepared = prepareVisualDecision({ participantV41: true, task: TASK, publicTurns: c.publicTurns, own, observationMemo,
    prior: c.prior, previousAttention: null });
  const evaluation = prepared.decode(JSON.stringify(c.response)).evaluation;
  if (!evaluation) throw Error('no_evaluation');
  return { request: evaluation.request, decode: raw => evaluation.decode(raw) };
}
