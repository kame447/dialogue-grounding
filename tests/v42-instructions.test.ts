import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as instructions from '../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';
import { V40_PARTICIPANT_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/generation.ts';
import { withoutV42CCandidates } from './support/v42-staged-decision.ts';

// The C instruction as 71c6f32b built it (tests/support/v42-staged-decision.ts removes exactly the C commit's lines).
const previousC = (C: string) => withoutV42CCandidates({ messages: [{ role: 'system', content: C }] },
  instructions.V42_SELECTION_CANDIDATE_LINES, JSON.stringify(instructions.V42_SELECTION_SHAPE)).messages[0].content as string;

test('v42 assigns agreed lines to the intended stages and keeps the existing participant safeguards', () => {
  const { V42_RECOGNITION_INSTRUCTIONS: A, V42_EVALUATION_INSTRUCTIONS: B, V42_SELECTION_INSTRUCTIONS: C,
    V42_PARTICIPANT_INSTRUCTIONS: D, V42_GENERATION_LINES: lines } = instructions;
  const source = instructions.V42_AGREED_INSTRUCTIONS.split('\n');
  const section = (start: number, end = start) => source.slice(start - 1, end).join('\n') + '\n';
  for (const prompt of [A, B, C, D]) {
    assert.ok(prompt.length < 20_000);
    for (const text of [section(1, 12), section(14, 27), section(29, 36), section(117, 127)]) assert.ok(prompt.includes(text));
    assert.equal(prompt.includes(section(38, 46)), prompt === C);
    // B uses six of the seven agreed rows; the row on changing one's own explanation reaches no stage.
    assert.equal(prompt.includes(instructions.V42_EVALUATION_QUESTIONS), prompt === B);
    assert.ok(!prompt.includes('| 自分の説明 |'));
    assert.doesNotMatch(prompt, /同じ論点でAI主導の hold は一回まで/);
  }
  // A only recognizes the current state: no P1–P5 or criteria lines, no partner-continuation or repair-timing judgment.
  const strategyLines = [instructions.V42_CRITERIA, instructions.V42_P1, instructions.V42_P2, instructions.V42_P3,
    instructions.V42_P4, instructions.V42_P5, instructions.V42_QUESTIONS].flatMap(s => s.split('\n').slice(1)).filter(Boolean);
  for (const line of strategyLines) assert.ok(!A.includes(line), line);
  assert.doesNotMatch(A, /後の段階で対応を選ぶ場面|背景のずれを理由に介入|今すぐ返答が必要かどうか|応答を求められていて判断が未確定/u);
  // Revised definitions (#31521): per point, a concrete cue and whether a gap is more likely are judged separately.
  for (const text of ['ずれなし：問題を疑う具体的なきっかけのない通常の情報交換。一致の証明は要らない。',
    '判断未確定（undetermined）：具体的な手がかりはあるが、ずれがある方が有力とまでは判断できず、結論が未確定。',
    'ずれの疑い（suspected）：確定ではないが、根拠からずれがある方が有力と判断できる。',
    '明示的なずれ（explicit）：その食い違い自体を根拠から確認できる。原因の解明は要らない。', '通常の情報不足と判断未確定を区別する。',
    'gap の種類は公開対話の根拠から今回の時点の状態に更新する。', '修復が必要か、いつ扱うか、相手が補足しそうかも判断せず',
    '人が主導した保留・移行は humanLed']) assert.ok(A.includes(text), text);
  for (const text of ['ずれなし：現在の相互理解に問題が認められない。', '食い違いを確認できないことだけを理由にずれなしとしない。',
    'ずれの可能性として扱えます。']) assert.ok(!A.includes(text), text);
  // explicit/suspected are both gaps, undetermined is separate, no issue means no row. Each row now names its point.
  assert.equal(instructions.V42_RECOGNITION_SHAPE.gaps[0].gap, 'explicit|suspected|undetermined');
  assert.equal(instructions.V42_RECOGNITION_SHAPE.gaps[0].point, 'short neutral question for a new issue; null for an existing issue');
  assert.ok(A.includes(JSON.stringify(instructions.V42_RECOGNITION_SHAPE)));
  assert.ok(A.includes(instructions.V42_SAME_LIKE));
  // D and its generation lines are byte-identical to ffed53b9. B and C change only by the B six-item revision,
  // proven against the ffed53b9/1218996a digests in the next test.
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  assert.equal(digest(B), '3cdc021ed6f1c22dac38c2fa807391b774537bd8fcc613885674abef2b8eb6e8');
  assert.equal(digest(C), '02fd480a0e8c3ac1f5b2496b511d7cbb5fc5f84332cfe257ec83440a2f6b49b8');
  assert.equal(digest(previousC(C)), '068691ce5a47bc2c42244377829bff0f02ada04ca2da36f2e9ce1122bef275c7');
  // D differs from ffed53b9 by the stage-2 function lines and the replaced naming lock line only (proof below).
  // The ffed53b9 general naming lock line ("修復を指示された図形は…命名は見送って", introduced by 6f2564dd) was removed in the
  // stage-3 change and is not replaced (D-2, researcher policy #31614); putting it back before the last line completes the proof.
  const oldLock = '論点への指示で今の疑問や食い違いを解消するよう指示された図形は、相手から名前を求められた場合を除き、同じ発話で名前を提案せず、その図形の命名は見送ってください。';
  const withoutFunctions = instructions.V42_D_FUNCTION_LINES.reduce((text, line) => {
    assert.equal(text.split(line + '\n').length, 2, line);
    return text.replace(line + '\n', () => '');
  }, D);
  assert.ok(!D.includes('命名は見送ってください'));
  const restored = withoutFunctions.split('\n');
  restored.splice(restored.length - 1, 0, oldLock);
  assert.equal(digest(restored.join('\n')), '4a2cf8216d29f8a4794287402d3cc72e5723723f46ee13d8837471de97a808c7');
  assert.equal(digest(D), 'd6348c84472c6b8083ac74ff0f3ca7ae792f4ac8c689a8db84c6c98399f34234');
  assert.equal(digest(JSON.stringify(lines)), '9db4ec55826984583671899e3f8d64f463ff9edbd9366711aeb48f672657d661');
  assert.notEqual(digest(A), '68257f692cbad8440459977eb74092884cdb319c790166738d506bb02adc1e51');
  assert.ok(C.includes(instructions.V42_AGREED_INSTRUCTIONS));
  assert.deepEqual(lines, { repair_now: section(53, 55), revisit: section(68, 70), hold: section(77),
    carry: section(108), practical: section(115) });
  // The third-to-last instruction was revised for the staged profile only.
  assert.ok(D.includes("判断が未評価であることや命名操作が未指定・見送りであることだけを、対象が共有できていない、見え方が食い違うという根拠にしないでください。確認や見送りの理由を説明する必要はありません。説明する場合は画像と公開対話に沿ってください。"));
  for (const line of V40_PARTICIPANT_INSTRUCTIONS.split('\n').slice(-2)) assert.ok(D.includes(line));
  assert.match(D, /自分が誤った説明をしたり/);
  assert.match(D, /資料に記載されていない特徴が存在しないとは限りません/);
});

test('v42 agreed sections preserve headings, tables, blank lines and final line feeds', () => {
  const sha = (value: string) => createHash('sha256').update(value).digest('hex');
  assert.equal(sha(instructions.V42_COMMON), 'd2e4a6fec9751721c181708a75b2a6868dc619dc1105c362b2dc91f86f0c4ac5');
  assert.equal(sha(instructions.V42_FIGURES), 'ded022e235e7e0ad2b51296943b5785af5a904010fcd07c0cd32f6f6efc13946');
  assert.equal(sha(instructions.V42_CONVERSATION), '9233cb60439857a0160e1073c9b102edf3b5ac2a2861130965d9947d1e2235d4');
  assert.equal(sha(instructions.V42_CRITERIA), '49d68943878961e8f5f2ca9c9fcfb621a18597cafdea890e3563079a7f355d51');
  assert.equal(sha(instructions.V42_P1), '4625fef60a367db4f3eec42e3a09a35bfc1306a9b1af5b7d3d109ced669d3827');
  assert.equal(sha(instructions.V42_P2), 'bcd8ee556ed1c26d0aca9015a7b5874527b54cb80ea67e4d02df5e977745ed61');
  assert.equal(sha(instructions.V42_P3), '88d4b7ff69eda0f062c3748d83334e0577cfa06efe32370e5d5b7ae6bc07b9b8');
  assert.equal(sha(instructions.V42_P4), '4c3942fbff7a4c02762972bdc30db5d2ac27b5f28ba7a2d4c3f391414efd97f2');
  assert.equal(sha(instructions.V42_P5), '59c881bbf599116f1a6586550deb65aba9f4439cfd2b46895fbc1276b5236e35');
  assert.equal(sha(instructions.V42_SAME_LIKE), 'a539f82277a0c67a8e340e6b4438ffca72591208d0db178de38881ecb830631f');
  assert.equal(sha(instructions.V42_QUESTIONS), 'b5f564ae5ae0626a974b1e7bd1dc9e76dec7141da7d321d94fa89d17910c2cb6');
  assert.equal(sha(instructions.V42_AGREED_INSTRUCTIONS), 'fdfa52f29ad7acf0c1f7f6ff9b492d7b07ea3029690f5c963ce0e2db9e80b602');
});

test('v42 B six items: putting back the removed row, field and lines restores the 1218996a B and C bytes', () => {
  const { V42_EVALUATION_INSTRUCTIONS: B, V42_SELECTION_INSTRUCTIONS: C, V42_QUESTIONS, V42_EVALUATION_QUESTIONS } = instructions;
  const sha = (value: string) => createHash('sha256').update(value).digest('hex');
  const replaceOnce = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, from);
    return text.replace(from, () => to);
  };
  // The agreed L170–176 table itself is unchanged; B drops exactly its fourth row.
  assert.deepEqual(V42_EVALUATION_QUESTIONS.split('\n'), V42_QUESTIONS.split('\n').filter((_, i) => i !== 3));
  const fieldsNow = 'partnerContinuation（相手の補足）、continuation（継続）';
  const fieldsBefore = 'partnerContinuation（相手の補足）、ownExplanationChange（自分の説明変更）、continuation（継続）';
  assert.equal(sha(replaceOnce(previousC(C), fieldsNow, fieldsBefore)), '096021731e3ee3e16fb896145fe5659dcb1cc9ba279572b10a9a50df9aaca025');
  const lines = B.split('\n');
  const intro = lines.findIndex(line => line.startsWith('あなたは同じ参加者の進展状況と見込みを評価する段階です。'));
  const added = lines.findIndex(line => line.startsWith('progress は今回のやり取りで相互理解が進んだか'));
  assert.ok(lines[added + 1].startsWith('priorRecognitions は') && lines[added + 2].startsWith('issues の gap は起票時の記録'));
  const before = [...lines];
  before[intro] = 'あなたは同じ参加者の進展状況と見込みを評価する段階です。公開対話と認定済みの内容（recognized）から evaluate の各論点について以下の7項目に独立に答えてください。各 ID に一行ずつ出し、方略選択や発話生成は行いません。';
  before.splice(added, 3, 'issues の lastAiAttempt はその論点で最後に実行した AI の対応と手番です。その対応と今回の返答を対にして実際の進展とずれの推移を評価してください。過去の evaluations はその時点の評価です。undetermined は認識のずれを認定していない論点です。');
  let old = replaceOnce(before.join('\n'), V42_EVALUATION_QUESTIONS, V42_QUESTIONS);
  old = replaceOnce(old, fieldsNow, fieldsBefore);
  old = replaceOnce(old, '"partnerContinuation":"high|medium|low|unknown",', '"partnerContinuation":"high|medium|low|unknown","ownExplanationChange":"high|medium|low|unknown",');
  assert.equal(sha(old), '113986bc0e18e797637df620242e2801ed93f7fedf6e1f17fffe012203776ecf');
  // The new B lines cover the agreed comparison cases.
  for (const text of ['basis=gap', 'unknown とする', 'resolved', 'undetermined', 'new_issue', 'different_target', 'now=not_recognized',
    '（unrecorded）は起点を補わず', 'basis が gap や unrecorded でも not_applicable とする', 'それ以外で basis=gap（以前も今回も', 'target_unconfirmed', 'now_undetermined', 'unknown だけを使う',
    '対象の図形が空であることを同じ対象の根拠にしない', '初めてずれが分かったことを widened としない', 'allowed にある値だけ',
    '一致か食い違いかが分かったことと、ずれが小さくなったことを区別する', '画像を見直したり認定をやり直したりせず',
    'どちらも最新の認定の代わりにしない']) assert.ok(B.includes(text), text);
  assert.ok(!B.includes('ownExplanationChange') && !C.includes('ownExplanationChange'));
});
