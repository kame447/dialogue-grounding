// Descriptive measures and paired blind presentation. The extension rule is fixed in d-h0-protocol.md.
import { createHash } from 'node:crypto';
import type { PublicTurn } from '../../v26/contract.ts';
import { ValidationTransportError } from '../v40-vision-validation/transport.ts';
import { H0_SEED } from './d-h0-selection.ts';

export type H0Result = { scene: string; repeat: number; method: string; publicText: string; requestSha256: string };
type Pair = { scene: string; repeat: number; before: string; after: string };
function stop(): never { throw new ValidationTransportError('pair_results'); }

export function h0Pairs(rows: readonly H0Result[], hashes: ReadonlyMap<string, string>, repeats: 3 | 5) {
  const groups = new Map<string, Map<string, string>>();
  const ids = new Set(rows.map(r => r.scene));
  if (ids.size !== 4 || rows.length !== repeats * 8) stop();
  for (const row of rows) {
    const pin = hashes.get(JSON.stringify([row.scene, row.method]));
    if (!pin || pin !== row.requestSha256 || typeof row.publicText !== 'string') stop();
    const id = JSON.stringify([row.scene, row.repeat]);
    const group = groups.get(id) ?? new Map<string, string>();
    if (group.has(row.method)) stop();
    group.set(row.method, row.publicText.trim());
    groups.set(id, group);
  }
  const pairs: Pair[] = [];
  for (const scene of [...ids].sort()) {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      const pair = groups.get(JSON.stringify([scene, repeat]));
      pairs.push({ scene, repeat, before: pair?.get('H0-before') ?? stop(), after: pair?.get('H0') ?? stop() });
    }
  }
  return pairs;
}

export function countSpeech(publicText: string) {
  const s = publicText.trim();
  return { characters: [...s].length, sentences: s.split(/[。！？!?\r\n]+/u).filter(part => part.trim()).length,
    questionMarks: s.match(/[?？]+/gu)?.length ?? 0, empty: !s.length };
}

function median(values: number[]) {
  const sorted = values.sort((a, b) => a - b);
  return (sorted[Math.floor((values.length - 1) / 2)] + sorted[Math.floor(values.length / 2)]) / 2;
}

type Difference = Omit<ReturnType<typeof countSpeech>, 'empty'>;
function medians(rows: Difference[]) {
  return { characters: median(rows.map(r => r.characters)), sentences: median(rows.map(r => r.sentences)),
    questionMarks: median(rows.map(r => r.questionMarks)) };
}

/** Only complete first and complete combined sets reach here. No per-scene extension. */
export function measureH0(pairs: readonly Pair[]) {
  const differences = pairs.map(pair => {
    const before = countSpeech(pair.before), after = countSpeech(pair.after);
    return { scene: pair.scene, repeat: pair.repeat, before, after, difference: {
      characters: after.characters - before.characters, sentences: after.sentences - before.sentences,
      questionMarks: after.questionMarks - before.questionMarks,
    } };
  });
  const scenes = [...new Set(pairs.map(p => p.scene))].map(scene => ({ scene,
    medianDifference: medians(differences.filter(d => d.scene === scene).map(d => d.difference)) }));
  const longer = scenes.filter(s => s.medianDifference.characters > 0).length;
  const shorter = scenes.filter(s => s.medianDifference.characters < 0).length;
  const unclear = Math.max(longer, shorter) < 3;
  return { differences, scenes, medianAcrossScenes: medians(scenes.map(s => s.medianDifference)),
    longer, shorter, unclear, addTwoPairsPerScene: pairs.length === 12 && unclear };
}

/** Only the displayed speech and the public prefix go into the table. The key is written separately. */
export function blindH0(pairs: readonly Pair[], turnsOf: (scene: string) => readonly PublicTurn[]) {
  const draw = (pair: Pair, kind: string) => createHash('sha256')
    .update([H0_SEED, kind, pair.scene, pair.repeat].join('|')).digest('hex');
  const ordered = [...pairs].sort((a, b) => draw(a, 'order').localeCompare(draw(b, 'order')));
  const key = ordered.map((p, i) => {
    const flip = parseInt(draw(p, 'side')[0], 16) % 2 !== 0;
    return { label: String(i + 1).padStart(2, '0'), scene: p.scene, repeat: p.repeat,
      left: flip ? 'H0' : 'H0-before', right: flip ? 'H0-before' : 'H0' };
  });
  const display = (s: string) => s ? s.replaceAll('|', '\\|').replace(/\r\n?|\n/gu, '<br>') : '（公開発話なし）';
  const table = '# 発話の比較\n\n' + ordered.map((p, i) => {
    const { label, left } = key[i];
    const context = turnsOf(p.scene).slice(-3).map(t => '- ' + (t.speaker === 'human' ? '相手　' : '自分　') + t.text).join('\n');
    const [a, b] = left === 'H0' ? [p.after, p.before] : [p.before, p.after];
    return '## ' + label + '\n\n' + context + '\n\n| 左 | 右 |\n| --- | --- |\n| ' + display(a) + ' | ' + display(b) + ' |\n';
  }).join('\n');
  return { table, key };
}
