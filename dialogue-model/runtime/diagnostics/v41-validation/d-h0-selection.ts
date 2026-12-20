// Offline selection for #31746. See d-h0-selection.md. Full records are used only to exclude contamination.
import { createHash } from 'node:crypto';
import { V42_HOLD_H0 } from '../../jev-strategy-trial/v42-instructions.ts';
import type { PublicTurn } from '../../v26/contract.ts';

export const H0_SEED = 20261220;
export const H0_PREVIOUS_PLAN = '50ce604d6e97fc07e556e46c8e86d9c785a47344ad7246b62e6cb3ad8a9cd63c';
export const H0_RULES = 'dabb10fdb6de0630c4997b1e3751c12a9dfa125ef4e2a6c4583aa4de92520596';
export const H0_BEFORE = '6760ca5730c5bfa86e30d6c2dbedaeed71f54d44';
export const H0_GROUPS = ['view', 'shape', 'other'] as const;
type Group = typeof H0_GROUPS[number];
type Candidate = { source: string; cutoff: number; group: Group; rank: string; excluded: string[] };

const examples = [...V42_HOLD_H0.matchAll(/^・人「([^」]+)」→「([^」]+)」$/gmu)];
if (examples.length !== 6) throw Error('h0_examples');
// The earlier five prompts are unchanged. Pin their earlier replies too, including spaces.
const oldReplies = ['白鳥かぁ どうだろうな', 'あーなんとなく方向性は分かるんだけど', 'くちばしか なるほど？',
  '鳥かぁ うーん', 'それっぽいの探してみるわ'];
export const previousH0 = V42_HOLD_H0.slice(0, V42_HOLD_H0.indexOf('・人「')) +
  oldReplies.map((reply, i) => `・人「${examples[i][1]}」→「${reply}」`).join('\n');
const lines = [...new Set([...examples.flatMap(([, prompt, reply]) => [prompt, reply]), ...oldReplies])];
const normalize = (s: string) => s.normalize('NFC').replace(/[\p{White_Space}\p{P}]/gu, '');
const humanExamples = examples.map(([, prompt]) => normalize(prompt));

/** Refuse a whole record even if the overlap occurred before this candidate or was spoken by the AI. */
export function h0Overlaps(turns: readonly PublicTurn[]) {
  return turns.flatMap(({ turn, speaker, text }) => {
    const match = lines.includes(text) ? 'exact' : lines.some(s => normalize(s) === normalize(text)) ? 'normalized' : null;
    return match ? [{ turn, speaker, match }] : [];
  });
}

function nearExample(text: string): boolean {
  const s = [...text];
  return humanExamples.some(example => {
    if (text.includes(example)) return true;
    const t = [...example], limit = Math.max(2, Math.floor(t.length / 4));
    if (Math.abs(t.length - s.length) > limit) return false;
    let row = Array.from({ length: t.length + 1 }, (_, i) => i);
    for (const [i, ch] of s.entries()) {
      const next = [i + 1];
      for (const [j, other] of t.entries()) next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + Number(ch !== other)));
      row = next;
    }
    return row[t.length] <= limit;
  });
}

/** Only an ordinal, group and exclusion reasons are exported. No dialogue, past decisions, or subsequent answers. */
export function h0Candidates(source: string, turns: readonly PublicTurn[], previousCutoffs: readonly number[]) {
  const overlaps = h0Overlaps(turns);
  const excluded: string[] = [];
  if (source !== 'H' && source !== 'R') excluded.push('source');
  if (overlaps.length) excluded.push('record_overlap');
  const candidates: Candidate[] = [];
  for (const [index, turn] of turns.entries()) {
    if (turn.speaker !== 'human') continue;
    const text = normalize(turn.text);
    const group: Group = /見え|みたい|っぽ|ような|感じ|似て|イメージ/u.test(text) ? 'view'
      : /[形角辺丸細長短上下左右端]|四角|三角|出っ張|突起|向き|斜め|くっつ|つなが|重な/u.test(text) ? 'shape' : 'other';
    const reasons = [...excluded];
    if (turns[index + 1]?.speaker !== 'ai') reasons.push('not_before_ai');
    if (previousCutoffs.includes(turn.turn)) reasons.push('previous_scene');
    if ([...text].length < 6) reasons.push('short');
    if (/[?？]|教えて|どう思|合って|同じですか|分かりますか|わかりますか/u.test(turn.text)) reasons.push('question');
    if (nearExample(text)) reasons.push('near_example');
    if (/^(?:じゃあ?|では|うん|あー?|そう|多分|たぶん|おそらく)*(?:それ|その形|その図形)(?:かな|かも|だね|だよね|ですね|っぽい|と思う|です|だと思う|な)*$/u.test(text))
      reasons.push('confirmation_only');
    const rank = createHash('sha256').update(`${H0_SEED}|${source}|${turn.turn}`).digest('hex');
    candidates.push({ source, cutoff: turn.turn, group, rank, excluded: reasons });
  }
  candidates.sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);
  return { source, overlaps, excluded, candidates };
}

/** Apply the predeclared order after the prefix-only review. An unreviewed earlier candidate cannot be skipped. */
export function chooseH0(rows: readonly Candidate[], review: Readonly<Record<string, string>>) {
  return H0_GROUPS.flatMap(group => {
    const ranked = rows.filter(r => r.group === group && !r.excluded.length).sort((a, b) => a.rank.localeCompare(b.rank));
    const picks: Candidate[] = [];
    for (const row of ranked) {
      const decision = review[`${row.source}:${row.cutoff}`];
      if (!decision?.trim()) throw Error('review_missing:' + row.source + ':' + row.cutoff);
      if (decision !== 'include') continue;
      picks.push(row);
      if (new Set(picks.map(p => p.source)).size === 2) break;
    }
    const other = picks.find(p => p.source !== picks[0].source);
    return other ? [picks[0], other] : picks.slice(0, 2);
  });
}
