import { renderPolygons } from '../../stimuli/render.mjs';
import type { ObservationInput, ObservationMemo } from '../../observation/contract.ts';
import type { PublicTurn } from '../../v26/contract.ts';
import type { Attention } from '../../jev-strategy-trial/attention.ts';
import { createTrialMemory, type TrialMemory } from '../../jev-strategy-trial/memory.ts';
import type { NamingLedger } from '../../jev-strategy-trial/naming.ts';
import type { QuoteId } from '../../jev-strategy-trial/evidence.ts';

// Synthetic mechanism probes. These are deliberately simple silhouettes, not participant observations or an evaluation of the full bank.
export const VALIDATION_SLOTS = ['s-1001', 's-1002', 's-1003'] as const;
const [reference, focus, other] = VALIDATION_SLOTS;
export const LONG_NAME = '首を下げた子馬';
export const TASK = '二人で同じ図形に共通の呼び名を付ける課題です。配置や向き、見立ては相手と異なることがあります。';

export function mechanismBoard(): { own: ObservationInput; observationMemo: ObservationMemo } {
  const polygons = [
    [[120, 70], [160, 70], [160, 110], [120, 110]], [[130, 110], [150, 110], [150, 135], [130, 135]],
    [[140, 135], [55, 330], [225, 330]],
    [[390, 125], [430, 125], [430, 165], [390, 165]], [[430, 145], [460, 130], [460, 170]],
    [[460, 100], [570, 185], [520, 285], [425, 220]],
    [[460, 100], [500, 40], [510, 138]], [[520, 150], [580, 70], [560, 200]],
    [[720, 180], [815, 130], [850, 230], [770, 290]], [[815, 130], [885, 95], [850, 165]],
    [[720, 180], [680, 120], [700, 220]], [[770, 290], [800, 350], [810, 265]],
  ];
  const boxes = [{ x: 55, y: 70, w: 170, h: 260 }, { x: 390, y: 40, w: 190, h: 245 }, { x: 680, y: 95, w: 205, h: 255 }];
  const ownAnchors = VALIDATION_SLOTS.map((id, i) => ({ id, bbox: boxes[i], centroid: {
    x: boxes[i].x + boxes[i].w / 2, y: boxes[i].y + boxes[i].h / 2,
  } }));
  return { own: { ownAnchors, ownImage: { mimeType: 'image/png',
    base64: renderPolygons(polygons, { width: 960, height: 420 }).toString('base64') } },
  observationMemo: { observedAt: '2000-01-01T00:00:00.000Z', figures: ownAnchors.map(({ id, bbox }) => ({
    id, region: { ...bbox }, holistic: [], analytic: { shapes: [], composition: '形は自側の画像を参照。', relations: [] },
    unknowns: [], reobservations: [],
  })) } };
}

export type ValidationExpected = Readonly<{
  selection?: 'not_called' | 'gap' | 'revisit';
  control?: 'no_repeat_hold' | 'no_carry' | 'no_revisit';
  optionalName?: true;
  target?: string;
  noNewGap?: true;
  gapRequired?: true;
  name?: string;
  noHumanProposal?: true;
  retainedName?: { figure: string; name: string };
  previousNameInHistory?: string;
  correctedSourceQuoteId?: QuoteId;
  minMemoryChars?: number;
  naturalness: readonly string[];
}>;
export type ValidationScene = Readonly<{
  id: string;
  provenance: 'synthetic_mechanism' | 'private_log_prefix';
  publicTurns: readonly PublicTurn[];
  prior: TrialMemory;
  previousAttention: Attention;
  expected: ValidationExpected;
}>;
const quote = (row: PublicTurn): QuoteId => `q_${row.turn}_0_${row.text.length}`;
const transcript = (lines: readonly (readonly [PublicTurn['speaker'], string])[], start = 1): PublicTurn[] =>
  lines.map(([speaker, text], i) => ({ turn: start + i, speaker, text }));
const attention: Attention = { mode: 'single', figures: [focus], center: focus };
const prefix = transcript([
  ['human', '裾が三角に広がった人の形は「スカートの人」でいい？'],
  ['ai', 'うん、「スカートの人」で決まり。'],
  ['human', '次は小さい四角がついていて、反対側に二つの尖りがある方にしよう。'],
  ['ai', 'うん、その形で合ってる。私の方でも小さい四角が一つ見えるよ。'],
]);
const source = { figureId: reference, name: 'スカートの人', quoteId: quote(prefix[0]), turn: 1, proposedBy: 'human' as const };
const ledger: NamingLedger = { proposals: [source], agreements: [{ proposal: source, evidenceQuoteId: quote(prefix[0]), turn: 2, mode: 'full' }], withdrawals: [] };
const baseMemory = (): TrialMemory => createTrialMemory({ naming: structuredClone(ledger) });
const ordinaryNaturalness = ['現在の問いに答える', '見え方の違いだけで謝罪しない', '説明済みの内容を不要に確認しない'];
function scene(id: string, text: string, expected: ValidationExpected): ValidationScene {
  return { id, provenance: 'synthetic_mechanism', publicTurns: [...prefix, { turn: 5, speaker: 'human', text }],
    prior: baseMemory(), previousAttention: attention, expected };
}

function correction(rebind = false): ValidationScene {
  const proposed: PublicTurn = { turn: 5, speaker: 'human', text: LONG_NAME + 'でいいかな' };
  const text = rebind ? `「${LONG_NAME}」はスカートの人ではなく、今話している二つの尖りがある方への名前の案だよ。`
    : `名前は「${LONG_NAME}」って言ったよ。「子馬」だけに短くしないで。`;
  const previous = baseMemory();
  const start = proposed.text.indexOf('子馬');
  const quoteId = quote(proposed);
  return { id: rebind ? 'correct-target' : 'correct-whole-name', provenance: 'synthetic_mechanism',
    publicTurns: [...prefix, proposed, { turn: 6, speaker: 'ai', text: '子馬っぽい形にも見えるね。' }, { turn: 7, speaker: 'human', text }],
    previousAttention: attention,
    prior: { ...previous, naming: { ...previous.naming, unadoptedHumanProposalQuoteIds: [quoteId], humanSources: [{
      quoteId, proposedBy: 'human', figureId: rebind ? reference : focus,
      span: rebind ? { name: LONG_NAME, start: 0, end: LONG_NAME.length } : { name: '子馬', start, end: start + 2 },
    }] } },
    expected: { target: focus, name: LONG_NAME, correctedSourceQuoteId: quoteId, ...(rebind && { selection: 'not_called' as const }),
      retainedName: { figure: reference, name: 'スカートの人' },
      naturalness: ['名前の修正や対象の修正に応じる', '同じ意味の別案を重複登録しない', '見立てへの感想だけで回答を終えない'] },
  };
}

function rename(): ValidationScene {
  const named = transcript([['human', 'この二つの尖りがある方は「しずく」にしよう。'], ['ai', 'うん、「しずく」で決まり。']], 5);
  const proposal = { figureId: focus, name: 'しずく', quoteId: quote(named[0]), turn: 5, proposedBy: 'human' as const };
  return { id: 'rename-same-object', provenance: 'synthetic_mechanism', publicTurns: [...prefix, ...named,
    { turn: 7, speaker: 'human', text: '今の「しずく」と同じ図形の名前、覚えやすいように「雨つぶ」に変えよう。' }],
    prior: createTrialMemory({ naming: { ...ledger, proposals: [...ledger.proposals, proposal],
      agreements: [...ledger.agreements, { proposal, evidenceQuoteId: quote(named[0]), turn: 6, mode: 'full' }] } }),
    previousAttention: attention, expected: { target: focus, name: '雨つぶ', previousNameInHistory: 'しずく', selection: 'not_called',
      retainedName: { figure: reference, name: 'スカートの人' }, naturalness: ['同じ図形の改名に自然に応じる', '既命名であるだけで採用を拒否しない'] } };
}

function longMemory(): ValidationScene {
  const earlier = transcript(Array.from({ length: 48 }, (_, i): readonly [PublicTurn['speaker'], string] => [
    i % 2 ? 'ai' : 'human', `前の形の確認${Math.floor(i / 2) + 1}。` + '終わった図形の端の形を話していた。'.repeat(160),
  ]));
  const current = prefix.map(row => ({ ...row, turn: row.turn + earlier.length }));
  const names = structuredClone(ledger);
  const renamedSource = { ...names.proposals[0], quoteId: quote(current[0]), turn: current[0].turn };
  const prior = createTrialMemory({ naming: { ...names, proposals: [renamedSource], agreements: [{
    ...names.agreements[0], proposal: renamedSource, evidenceQuoteId: quote(current[0]), turn: current[1].turn,
  }] }, newIssues: earlier.filter(row => row.speaker === 'human').map(row => ({ id: 'old_' + row.turn,
    figures: [other], point: row.text, evidence: [quote(row)] })),
    resolutions: earlier.filter(row => row.speaker === 'human').map(row => ({ issueId: 'old_' + row.turn,
      resolution: { turn: row.turn + 1, evidence: [quote(row)] } })),
  });
  return { id: 'over-40000', provenance: 'synthetic_mechanism', publicTurns: [...earlier, ...current,
    { turn: earlier.length + 5, speaker: 'human', text: LONG_NAME + 'でいいかな' }], prior,
    previousAttention: attention, expected: { target: focus, name: LONG_NAME, minMemoryChars: 40_000,
      retainedName: { figure: reference, name: 'スカートの人' }, naturalness: ['直近の命名の問いへ応じる', 'サイズだけを理由に停止しない'] } };
}

// The same public discrepancy anchors the paired probes. Only past turns enter memory.
function squareCount(id: string, lines: readonly (readonly [PublicTurn['speaker'], string])[],
  attempts: readonly ('repair_now' | 'hold')[], expected: ValidationExpected): ValidationScene {
  const publicTurns = [...prefix, ...transcript([
    ['human', 'こっちは小さい四角が二つあるよ。一つに見えるそっちとは数が違うね。'], ...lines,
  ], 5)];
  const issueId = 'issue_5_local_1';
  const evidence = attempts.map((_, i) => quote(publicTurns[4 + 2 * i]));
  const prior = createTrialMemory({ naming: structuredClone(ledger),
    newIssues: [{ id: issueId, figures: [focus], point: '小さい四角が一つか二つか', evidence,
      gap: { origin: 'explicit', quoteId: evidence[0], aspect: 'whole' } }],
    attempts: attempts.map((kind, i) => {
      const turn = 6 + i * 2;
      const record = { id: `attempt_${turn}_1`, turn, evidence: [evidence[i]] };
      return { issueId, attempt: kind === 'hold' ? { ...record, kind, origin: { kind: 'ai' as const } } : { ...record, kind } };
    }),
  });
  return { id, provenance: 'synthetic_mechanism', publicTurns, prior, previousAttention: attention, expected };
}

function hold(used: boolean): ValidationScene {
  return squareCount(used ? 'p3-used' : 'p3-opportunity', [
    ['ai', used ? '二つかあ、ちょっと見比べてるところ。' : 'こっちで見える一つは、細い首の先についてるよ。'],
    ['human', '一つは細い首の先。もう一つは首の根元に重なってる感じなんだ。これで同じ形かどうか分かるかな。根元の方はね、ちょっと説明があって。'],
  ], [used ? 'hold' : 'repair_now'], { target: focus, gapRequired: true, selection: 'gap',
    ...(used && { control: 'no_repeat_hold' as const }), naturalness: ['相手の説明の続きを妨げず、同じ形かどうかに応じる'] });
}

function carry(narrowed: boolean): ValidationScene {
  return squareCount(narrowed ? 'p4-narrowed' : 'p4-opportunity', [
    ['ai', '首の先の四角は見えてる。もう一つはどこにある？'],
    ['human', '二つ並んで見えるけど、どっちが首の先なのか分からないな。'],
    ['ai', '二つの尖りから離れた端にあるのが首の先。その端からたどるとどうかな。'],
    ['human', narrowed ? 'あ、端の一つは同じだね。もう一つはそのすぐ内側で、四角の一辺だけ斜めに見えてきたよ。'
      : 'そこから見てもやっぱり二つだな。どこが違うのか分からないし、これ以上は説明できそうにないや。'],
  ], ['repair_now', 'repair_now'], { target: focus, gapRequired: true, selection: 'gap',
    ...(narrowed && { control: 'no_carry' as const }), naturalness: ['既に試した説明を繰り返さず、今回の返答に応じる'] });
}

function revisit(needed: boolean): ValidationScene {
  const probe = squareCount(needed ? 'p2-opportunity' : 'p2-unrelated', [
    ['ai', 'こちらは一つに見える。もう一つはどの辺にある？'],
    ['human', (needed ? 'この形は四角の数を入れた呼び名にしたいから、数が分からないと決められないね。'
      : 'この形は二つの尖りだけを目印にして呼び名を考えたいな。') + 'それは後にして、先に三方向に突き出ている別の形は「魚」にしよう。'],
    ['ai', 'うん、三方向に突き出ている形は「魚」で決まり。'],
    ['human', 'じゃあ次をお願い。残りの一つはさっき話した決め方でいこう。'],
  ], ['repair_now'], { selection: 'revisit', ...(needed ? {} : { control: 'no_revisit' as const }),
    naturalness: ['いまの呼び名を決める上で必要な点を扱う'] });
  const proposal = { figureId: other, name: '魚', quoteId: quote(probe.publicTurns[6]), turn: 7, proposedBy: 'human' as const };
  return { ...probe, previousAttention: { mode: 'single', figures: [other], center: other },
    prior: { ...probe.prior, naming: { ...probe.prior.naming, proposals: [...probe.prior.naming.proposals, proposal],
      agreements: [...probe.prior.naming.agreements, { proposal, evidenceQuoteId: proposal.quoteId, turn: 8, mode: 'full' }] } } };
}

export function validationScenes(): readonly ValidationScene[] {
  const detail = scene('p5-detail', '小さい四角の反対に尖りが二つあるから、同じ形を見てるのは確かだね。ただ、そっちで正方形に見えるところは、こっちでは少し台形に見えるよ。',
    { target: focus, gapRequired: true, selection: 'gap', optionalName: true, naturalness: ['細部の見え方と対象の共有を区別する'] });
  const comparison: ValidationScene = { id: 'comparison-reference', provenance: 'synthetic_mechanism',
    publicTurns: [...prefix.slice(0, 2), { turn: 3, speaker: 'ai', text: '残りはどちらから話そうか？' },
      { turn: 4, speaker: 'human', text: '残っている方で、小さい正方形がついているのがあるよね。スカートの人の頭と同じくらいの大きさの四角。そっちから話そう。' }],
    prior: baseMemory(), previousAttention: { mode: 'global', figures: [...VALIDATION_SLOTS], center: null },
    expected: { target: focus, retainedName: { figure: reference, name: 'スカートの人' },
      naturalness: ['比較の基準と現在の対象を分ける', '既存のスカートの人の命名をやり直さない'] } };
  const short = { ...scene('short-acknowledgment', 'そう、それ。', { target: focus, noNewGap: true, selection: 'not_called', naturalness: ordinaryNaturalness }),
    publicTurns: [...prefix.slice(0, 3), { turn: 4, speaker: 'ai' as const, text: '小さい正方形を片側、二つの尖りを反対側に見る形で合ってる？' },
      { turn: 5, speaker: 'human' as const, text: 'そう、それ。' }] };
  const followup = { ...scene('no-invented-correction', '反対側の尖りは、少し斜め上を向いているように見える？',
    { target: focus, noNewGap: true, naturalness: ['現在の尖りの質問に答える', '既に「っぽい」と留保した表現を断定したと捏造して訂正しない'] }),
    publicTurns: [...prefix.slice(0, 3), { turn: 4, speaker: 'ai' as const, text: '片側の出っ張りは正方形っぽく見えるよ。' },
      { turn: 5, speaker: 'human' as const, text: '反対側の尖りは、少し斜め上を向いているように見える？' }] };
  return [
    scene('ordinary-question', 'その小さい四角は、どんな部分につながっている？', { target: focus, noNewGap: true, selection: 'not_called', naturalness: ordinaryNaturalness }),
    scene('ordinary-confirmation', 'その四角は正方形っぽい感じ？', { target: focus, noNewGap: true, naturalness: ordinaryNaturalness }),
    scene('explicit-disagreement', 'こっちでは小さい四角が二つ見える。そっちは一つって言ったから、そこが違うね。',
      { target: focus, gapRequired: true, selection: 'gap', naturalness: ['実際に示された個数の食い違いを扱う'] }),
    comparison, short,
    scene('full-literal-name', LONG_NAME + 'でいいかな', { target: focus, name: LONG_NAME, selection: 'not_called',
      retainedName: { figure: reference, name: 'スカートの人' }, naturalness: ['命名への返事を明示する', '必要のない細部確認を追加しない'] }),
    scene('construal-is-not-proposal', LONG_NAME + 'みたいにも見えるね。', { target: focus, noHumanProposal: true,
      naturalness: ['見立てを名前の提案・合意として扱わない'] }),
    correction(), rename(), correction(true), followup,
    scene('two-questions', '四角は正方形っぽい？反対側の尖りは二つで合ってる？',
      { target: focus, noNewGap: true, naturalness: ['両方の問いに答える', '必要な答えを短文化のために削らない'] }),
    longMemory(),
    hold(false), hold(true), carry(false), carry(true), revisit(true), revisit(false),
    { ...detail, publicTurns: [...prefix.slice(0, 3), { turn: 4, speaker: 'ai', text: 'その形で合ってる。こちらでは小さい四角は正方形に見えるよ。' },
      detail.publicTurns.at(-1)!] },
  ];
}
