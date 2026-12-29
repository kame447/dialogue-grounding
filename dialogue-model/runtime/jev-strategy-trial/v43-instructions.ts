import { V42_RECOGNITION_INSTRUCTIONS, V42_RECOGNITION_SHAPE } from './v42-instructions.ts';

// v43 = v42's instructions plus the parts below. B's, C's and D's common instructions are v42's own bytes.
// The wording follows dialogue-model/proposals/2026-12-29-p5-intervention-design.md. Every text here is fixed by the v43 pin.

/** A (2.3): who keeps the decision to settle on the name an utterance is about. It is judged apart from `handling`. */
export const V43_JUDGMENT_RIGHT_RECOGNITION = [
  'naming の各行（withdraw を除く）と、humanLed=practical の gaps 行には judgmentRight を記す。相手の命名に関する発話（命名案、以前の案の再確認、訂正、名称変更、こちらの案への受け入れ、細部の違いを残して名前を決めようとする求め）について、その名前にするかどうかの判断がこちらにも残されているなら ai_retained、相手が決めたこととして伝えて先へ進もうとしているなら human_settled とする。',
  '「〜にしない？」「〜でいい？」は ai_retained、「〜って呼ぼう」「〜で決まり」は human_settled に当たることが多い。ただし語尾だけで決めず、発話全体と前後の流れから、ふつうに読んで判断する。どちらとも読める発話を一律にどちらかへ寄せない。',
  'judgmentRight は handling とは別の判断である。handling は対象を共有できていて採用可能かどうかを、judgmentRight は決める判断が誰に残っているかを表す。judgmentRight によって handling や対象共有の基準を変えない。',
].join('\n');

/** A (2.4): when an existing issue counts as resolved. An undetermined issue keeps v42's line alone. */
export const V43_RESOLUTION_CRITERIA = [
  '解消（status=resolved）は、その論点の対応関係が互いに共有され、その点について共通基盤が成立したと判断できたときに記す。自分と相手の内部の捉え方が完全に一致している必要はない。',
  '解消前の認定が explicit の論点は、食い違っていた点について、どれがどれに当たるかの対応が互いに共有されたと、公開のやり取りから判断できた場合に解消とする。',
  '解消前の認定が suspected の論点は、確かめた結果、食い違いがないと判断できた場合、またはその点の共有が成立した場合に解消とする。',
  '対象の図形を共有できていること、命名に支障がないこと、名前が決まったことだけを理由に、解けていない下位の論点を解消済みにしない。その場合は open のままにし、上位の問題に含めてよいかは parentCoverage で別に判断する。',
].join('\n');

export const V43_RECOGNITION_SHAPE = {
  ...V42_RECOGNITION_SHAPE,
  naming: [{ ...V42_RECOGNITION_SHAPE.naming[0], judgmentRight: 'ai_retained|human_settled; null for withdraw' }],
  gaps: [{ ...V42_RECOGNITION_SHAPE.gaps[0], judgmentRight: 'ai_retained|human_settled for humanLed=practical; otherwise null' }],
} as const;

/** Add a text after the one v42 line that starts with `anchor`. Every other byte of v42's instructions stays as it is. */
function addAfter(instructions: string, anchor: string, addition: string): string {
  const lines = instructions.split('\n');
  const found = lines.flatMap((line, index) => line.startsWith(anchor) ? [index] : []);
  if (found.length !== 1) throw new TypeError('invalid_v43_instruction_anchor');
  lines.splice(found[0] + 1, 0, addition);
  return lines.join('\n');
}

function withShape(instructions: string): string {
  const shape = JSON.stringify(V42_RECOGNITION_SHAPE);
  if (!instructions.endsWith('\n' + shape)) throw new TypeError('invalid_v43_instruction_anchor');
  return instructions.slice(0, -shape.length) + JSON.stringify(V43_RECOGNITION_SHAPE);
}

export const V43_RECOGNITION_INSTRUCTIONS = withShape(addAfter(
  addAfter(V42_RECOGNITION_INSTRUCTIONS, 'status=resolved は入力の issues にある既存論点の解消にだけ使い', V43_RESOLUTION_CRITERIA),
  '人が主導した保留・移行は humanLed とその公開引用で記す。', V43_JUDGMENT_RIGHT_RECOGNITION));

/** D (4.1): the repair directive by A's kind of the point. The agreed P1 lines (V42_GENERATION_LINES.repair_now) follow it. */
export const V43_REPAIR_DIRECTIVES = {
  explicit: 'この点は食い違いが確認できています。認定された具体的な違い（今回の認定、なければ過去の認定の「違い」）を解消するために扱ってください。自分の見え方を示す、相手の説明を受けて訂正する、確かめる、を必要に応じて使い分け、質問だけに偏らないでください。自分の側にそれらしい図形が見当たらないことは認識差の候補として扱えますが、特徴の一部の差だけで別の図形と断定しないでください。',
  suspected: 'この点は食い違いの疑いで、食い違いがあるとはまだ確認できていません。食い違いがある前提で訂正や説得をせず、疑いのもとになった具体的な点（今回の認定、なければ過去の認定の「違い」）について、食い違いがあるかどうかを確かめてください。自分の見え方を短く示して照らし合わせても、相手の見え方を尋ねても構いません。食い違いがないと分かれば、それで足ります。特徴の一部の差だけで別の図形と断定しないでください。',
} as const;

/** D (4.2): the lines for a figure whose naming was restricted. One continuation at most follows the common line. */
export const V43_NAMING_RESTRICTION_LINES = {
  common: '命名の制限：図形 {図形ID} には、解けていない食い違い、またはその疑いが残っています。この手番では、この図形の名前をこちらから提案せず、相手の案を採用せず、こちらの案への相手の受け入れを合意として確定せず、名前が決まったようにも言わないでください。相手の発話は受け止めるにとどめてください。',
  /** The figure has a repair_now row. */
  repair: '名前より先に、「論点への指示」に挙げたこの図形の点を扱ってください。',
  /** The figure has neither a repair_now row nor a blocking issue that is still the revisit's destination. */
  partner: 'この点の確認や修復はこちらから持ち出さず、相手の求めた進行に応じてください。',
} as const;

/** `next` says what the execution does with the figure's open points. A revisit has its own instruction, so nothing follows. */
export function v43NamingRestriction(figureId: string, next: 'repair' | 'revisit' | 'partner'): string {
  const common = V43_NAMING_RESTRICTION_LINES.common.replace('{図形ID}', () => figureId);
  return next === 'revisit' ? common : common + V43_NAMING_RESTRICTION_LINES[next];
}
