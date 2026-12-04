import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeAttention, describeAttentionChange, enumerateAttentionChoices,
} from '../dialogue-model/runtime/jev-strategy-trial/attention.ts';
import type { Attention } from '../dialogue-model/runtime/jev-strategy-trial/attention.ts';

const figures = ['s-0001', 's-0002', 's-0003', 's-0004', 's-0005', 's-0006'];

for (const [size, expected] of [[4, 45], [5, 108], [6, 251]]) {
  test(`${size} figures offer all valid scope and center pairs within the transport limit`, () => {
    const board = figures.slice(0, size);
    const choices = enumerateAttentionChoices(board);
    const labels = Object.keys(choices.question.criteria);
    assert.equal(labels.length, expected);
    assert.ok(labels.length <= 256);
    assert.ok(labels.every(label => /^[A-Za-z0-9_-]{1,128}$/u.test(label)));
    assert.deepEqual(labels, Object.keys(choices.byLabel));

    const centersBySet = new Map<string, (string | null)[]>();
    for (const label of labels) {
      const selected = decodeAttention(choices, label);
      assert.ok(selected);
      assert.ok(selected.figures.every(figure => board.includes(figure)));
      switch (selected.mode) {
        case 'global':
          assert.deepEqual(selected.figures, board);
          assert.equal(selected.center, null);
          break;
        case 'single':
          assert.deepEqual(selected.figures, [selected.center]);
          break;
        case 'undetermined':
          assert.deepEqual(selected.figures, []);
          assert.equal(selected.center, null);
          break;
        case 'compare': {
          const key = JSON.stringify(selected.figures);
          const centers = centersBySet.get(key) ?? [];
          centers.push(selected.center);
          centersBySet.set(key, centers);
          break;
        }
      }
    }
    assert.equal(centersBySet.size, 2 ** size - size - 1);
    for (const [subset, centers] of centersBySet) {
      const memberIds: string[] = JSON.parse(subset);
      assert.ok(memberIds.length >= 2);
      assert.deepEqual(memberIds, board.filter(figure => memberIds.includes(figure)));
      assert.deepEqual(centers, [null, ...memberIds]);
    }
    assert.deepEqual(centersBySet.get(JSON.stringify(board)), [null, ...board]);
  });
}

test('explicit selections can clear the center while keeping the scope; missing labels do not choose a fallback', () => {
  const choices = enumerateAttentionChoices(figures.slice(0, 4));
  const focused = decodeAttention(choices, 'cmp12_1');
  const cleared = decodeAttention(choices, 'cmp12');
  assert.ok(focused && cleared);
  assert.deepEqual(focused, { mode: 'compare', figures: figures.slice(0, 2), center: figures[0] });
  assert.deepEqual(cleared, { mode: 'compare', figures: figures.slice(0, 2), center: null });
  assert.deepEqual(describeAttentionChange(focused, cleared), { scope: 'maintain', center: 'clear' });
  assert.equal(decodeAttention(choices, 'cmp12_3'), null);
  assert.equal(decodeAttention(choices, 'toString'), null);
  assert.equal(decodeAttention(choices, ''), null);
  assert.throws(() => enumerateAttentionChoices([...figures, 's-0007']), /invalid_v34_attention_figures/u);
  assert.throws(() => enumerateAttentionChoices([figures[0], figures[0]]), /invalid_v34_attention_figures/u);
});

test('records scope changes by set inclusion and distinguishes global exploration from full-board comparison', () => {
  const board = figures.slice(0, 4);
  const choices = enumerateAttentionChoices(board);
  function selected(label: string): Attention {
    const answer = decodeAttention(choices, label);
    assert.ok(answer);
    return answer;
  }
  const single = selected('single_1');
  const pair = selected('cmp12_2');
  const otherPair = selected('cmp13');
  const disjoint = selected('cmp34');
  const all = selected('cmp1234');
  const global = selected('global');
  const unknown = selected('unknown');

  assert.deepEqual(describeAttentionChange(single, pair), { scope: 'expand', center: 'switch' });
  assert.deepEqual(describeAttentionChange(pair, single), { scope: 'shrink', center: 'switch' });
  assert.deepEqual(describeAttentionChange(pair, otherPair), { scope: 'switch', center: 'clear' });
  assert.deepEqual(describeAttentionChange(otherPair, disjoint), { scope: 'switch', center: 'maintain' });
  assert.deepEqual(describeAttentionChange(selected('cmp12'), pair), { scope: 'maintain', center: 'set' });
  assert.equal(all.mode, 'compare');
  assert.equal(global.mode, 'global');
  assert.deepEqual(describeAttentionChange(all, global), { scope: 'maintain', center: 'maintain' });
  assert.equal(describeAttentionChange(pair, unknown), null);
  assert.equal(describeAttentionChange(unknown, pair), null);
  assert.equal(describeAttentionChange(null, pair), null);
});
