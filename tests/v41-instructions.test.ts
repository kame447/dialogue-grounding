import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as instructions from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { V40_PARTICIPANT_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/generation.ts';

test('v41 assigns agreed lines to the intended stages and keeps the existing participant safeguards', () => {
  const { V41_RECOGNITION_INSTRUCTIONS: A, V41_EVALUATION_INSTRUCTIONS: B, V41_SELECTION_INSTRUCTIONS: C,
    V41_PARTICIPANT_INSTRUCTIONS: D, V41_GENERATION_LINES: lines } = instructions;
  const source = instructions.V41_AGREED_INSTRUCTIONS.split('\n');
  const section = (start: number, end = start) => source.slice(start - 1, end).join('\n') + '\n';
  for (const prompt of [A, B, C, D]) {
    assert.ok(prompt.length < 20_000);
    for (const text of [section(1, 12), section(14, 27), section(29, 36), section(117, 127)]) assert.ok(prompt.includes(text));
    assert.equal(prompt.includes(section(38, 46)), prompt === C);
    assert.equal(prompt.includes(instructions.V41_QUESTIONS), prompt === B);
    assert.doesNotMatch(prompt, /同じ論点でAI主導の hold は一回まで/);
  }
  assert.ok(A.includes(section(49, 51)) && A.includes(section(73, 75)));
  assert.ok(C.includes(instructions.V41_AGREED_INSTRUCTIONS));
  assert.deepEqual(lines, { repair_now: section(53, 55), revisit: section(68, 70), hold: section(77),
    carry: section(108), practical: section(115) });
  for (const line of V40_PARTICIPANT_INSTRUCTIONS.split('\n').slice(-3)) assert.ok(D.includes(line));
  assert.match(D, /自分が誤った説明をしたり/);
  assert.match(D, /資料に記載されていない特徴が存在しないとは限りません/);
});

test('v41 agreed sections preserve headings, tables, blank lines and final line feeds', () => {
  const sha = (value: string) => createHash('sha256').update(value).digest('hex');
  assert.equal(sha(instructions.V41_COMMON), 'd2e4a6fec9751721c181708a75b2a6868dc619dc1105c362b2dc91f86f0c4ac5');
  assert.equal(sha(instructions.V41_FIGURES), 'ded022e235e7e0ad2b51296943b5785af5a904010fcd07c0cd32f6f6efc13946');
  assert.equal(sha(instructions.V41_CONVERSATION), '9233cb60439857a0160e1073c9b102edf3b5ac2a2861130965d9947d1e2235d4');
  assert.equal(sha(instructions.V41_CRITERIA), '49d68943878961e8f5f2ca9c9fcfb621a18597cafdea890e3563079a7f355d51');
  assert.equal(sha(instructions.V41_P1), '4625fef60a367db4f3eec42e3a09a35bfc1306a9b1af5b7d3d109ced669d3827');
  assert.equal(sha(instructions.V41_P2), 'bcd8ee556ed1c26d0aca9015a7b5874527b54cb80ea67e4d02df5e977745ed61');
  assert.equal(sha(instructions.V41_P3), '88d4b7ff69eda0f062c3748d83334e0577cfa06efe32370e5d5b7ae6bc07b9b8');
  assert.equal(sha(instructions.V41_P4), '4c3942fbff7a4c02762972bdc30db5d2ac27b5f28ba7a2d4c3f391414efd97f2');
  assert.equal(sha(instructions.V41_P5), '59c881bbf599116f1a6586550deb65aba9f4439cfd2b46895fbc1276b5236e35');
  assert.equal(sha(instructions.V41_SAME_LIKE), 'a539f82277a0c67a8e340e6b4438ffca72591208d0db178de38881ecb830631f');
  assert.equal(sha(instructions.V41_QUESTIONS), 'b5f564ae5ae0626a974b1e7bd1dc9e76dec7141da7d321d94fa89d17910c2cb6');
  assert.equal(sha(instructions.V41_AGREED_INSTRUCTIONS), 'fdfa52f29ad7acf0c1f7f6ff9b492d7b07ea3029690f5c963ce0e2db9e80b602');
});
