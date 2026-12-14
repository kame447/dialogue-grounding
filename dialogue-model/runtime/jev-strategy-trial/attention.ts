import type { ChoiceQuestion } from '../local-grounding/jev-local-test.ts';
import type { FigureId } from '../v26/contract.ts';

/** Candidate figures keyed by the reference ID of each public mention. */
export type Referents = Readonly<Partial<Record<string, readonly FigureId[]>>>;

/** An actual selected work destination. The attention scope never determines this choice. */
export type WorkTarget =
  | Readonly<{ kind: 'figure'; figureId: FigureId }>
  | Readonly<{ kind: 'issue'; issueId: string }>
  /** A different question about the same figure. It needs no pre-registered issue. */
  | Readonly<{ kind: 'aspect'; figureId: FigureId; aspect: 'whole' | 'contrast' | 'orientation' | 'naming' }>
  | Readonly<{ kind: 'partner_choice' }>
  // v39: the strategy chooses to move, but Terra chooses the actual new figure.
  | Readonly<{ kind: 'ai_choice'; figures: readonly FigureId[] }>;

export type Attention =
  | Readonly<{ mode: 'global'; figures: readonly FigureId[]; center: null }>
  | Readonly<{ mode: 'compare'; figures: readonly [FigureId, FigureId, ...FigureId[]]; center: FigureId | null }>
  | Readonly<{ mode: 'single'; figures: readonly [FigureId]; center: FigureId }>
  | Readonly<{ mode: 'undetermined'; figures: readonly []; center: null }>;

export type AttentionChange = Readonly<{
  scope: 'maintain' | 'expand' | 'shrink' | 'switch';
  center: 'maintain' | 'set' | 'clear' | 'switch';
}>;

export type AttentionChoices = Readonly<{
  question: ChoiceQuestion;
  byLabel: Readonly<Record<string, Attention>>;
}>;

const ATTENTION_INSTRUCTIONS = 'いま実際に調べている図形の範囲と中心を選ぶ。全体の探索、参照先の曖昧さ、意図的な比較を区別する。比較には全図形を含めてよい。比較中に中心がなければ「中心なし」。今回の範囲が判別できなければ「不明」。';

/** Offer only structurally valid whole selections in the current board's figure order. */
export function enumerateAttentionChoices(figures: readonly FigureId[]): AttentionChoices {
  // Six figures occupy 251 of the participant transport's 256 choices for a single question.
  if (!figures.length || figures.length > 6 || new Set(figures).size !== figures.length) {
    throw new TypeError('invalid_v34_attention_figures');
  }
  const criteria: Record<string, string> = {};
  const byLabel: Record<string, Attention> = {};
  function add(label: string, criterion: string, attention: Attention): void {
    criteria[label] = criterion;
    byLabel[label] = attention;
  }
  add('global', '盤面全体を探索。中心なし。', { mode: 'global', figures: [...figures], center: null });
  add('unknown', 'いまの範囲は不明。', { mode: 'undetermined', figures: [], center: null });
  figures.forEach((figure, index) => add(`single_${index + 1}`, `${figure} 一枚。`, { mode: 'single', figures: [figure], center: figure }));

  const positions = figures.map((figure, index) => ({ figure, position: index + 1 }));
  for (let mask = 1; mask < (1 << figures.length); mask++) {
    const members = positions.filter((_, index) => mask & (1 << index));
    const [first, second, ...remaining] = members;
    if (!second) continue;
    const compared: Attention & { mode: 'compare' } = {
      mode: 'compare', figures: [first.figure, second.figure, ...remaining.map(({ figure }) => figure)], center: null,
    };
    const label = `cmp${members.map(({ position }) => position).join('')}`;
    const caption = `${compared.figures.join('・')}を比較。`;
    add(label, `${caption}中心なし。`, compared);
    for (const { figure, position } of members) {
      add(`${label}_${position}`, `${caption}中心は ${figure}。`, { ...compared, center: figure });
    }
  }

  return { question: { type: 'choice', instructions: ATTENTION_INSTRUCTIONS, criteria }, byLabel };
}

/** Resolve the explicit answer against the same menu that went to Jev. */
export function decodeAttention(choices: AttentionChoices, label: string): Attention | null {
  return Object.hasOwn(choices.byLabel, label) ? choices.byLabel[label] : null;
}

/** Describe two known selections for the record. The current selection is always retained as chosen. */
export function describeAttentionChange(previous: Attention | null, current: Attention): AttentionChange | null {
  if (!previous || previous.mode === 'undetermined' || current.mode === 'undetermined') return null;
  const before = new Set(previous.figures);
  const after = new Set(current.figures);
  const keptAll = previous.figures.every(figure => after.has(figure));
  const addedAny = current.figures.some(figure => !before.has(figure));
  const scope = keptAll ? (addedAny ? 'expand' : 'maintain') : (addedAny ? 'switch' : 'shrink');

  let center: AttentionChange['center'] = 'maintain';
  if (previous.center !== current.center) {
    if (current.center === null) center = 'clear';
    else center = previous.center === null ? 'set' : 'switch';
  }
  return { scope, center };
}
