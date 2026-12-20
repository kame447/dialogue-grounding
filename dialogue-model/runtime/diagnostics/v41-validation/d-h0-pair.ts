// Compare just D before and after #31722. A, B, C, the intervention and the input to D are shared.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { RequestMessage } from '../../v26/contract.ts';
import { v26Events, v26PublicTurns } from '../../v26/state.ts';
import { V42_HOLD_H0, V42_PARTICIPANT_INSTRUCTIONS, V42_REVISIT_APPROACH } from '../../jev-strategy-trial/v42-instructions.ts';
import { ValidationTransportError } from '../v40-vision-validation/transport.ts';
import type { DPlan, DSourceMaterial } from './d-compare.ts';
import { H0_BEFORE, H0_RULES, H0_SEED, h0Candidates, previousH0 } from './d-h0-selection.ts';

export const H0_PROTOCOL = '149e5026e60eb73f6f3a2c286fc3ec041ec507167b0aac8106a0e9e0137b6fe9';
export type H0Pair = { phase: 'first' | 'more' | 'checks'; before: string; rules: string; protocol: string };
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function stop(code: string): never { throw new ValidationTransportError(code); }

/** The parent extracts these files into the ignored directory in the worktree that will run the comparison. */
const runtime = 'dialogue-model/runtime/';
const trial = runtime + 'jev-strategy-trial/';
const files = ['package.json', runtime + 'stimuli/rotation-memory-shape.ts',
  ...['comparison', 'contract', 'generation', 'human-requests', 'input-budget', 'memory', 'naming-v38', 'naming', 'options',
    'terra-history-window', 'v41-instructions'].map(name => trial + name + '.ts')];
const root = new URL('../../../../', import.meta.url);
const archive = new URL('private/v41d-before-6760ca57/', root);
export async function loadBefore() {
  for (const file of files) {
    const expected = execFileSync('git', ['show', H0_BEFORE + ':' + file], { cwd: root });
    if (!readFileSync(new URL(file, archive)).equals(expected)) stop('before_file:' + file);
  }
  const generation: typeof import('../../jev-strategy-trial/generation.ts') =
    await import(new URL(trial + 'generation.ts', archive).href);
  const instructions: { V41_REVISIT_APPROACH: string } =
    await import(new URL(trial + 'v41-instructions.ts', archive).href);
  // The archived D reads the original field names. Forward exactly the current values and execution.
  const capture: typeof generation.captureGeneration = (context, execution, authority) => {
    const { participantV42, v42Input, v42HoldVariant, ...shared } = context;
    const previous = { ...shared, participantV41: participantV42, v41Input: v42Input, v41HoldVariant: v42HoldVariant };
    return generation.captureGeneration(previous, execution, authority);
  };
  return { capture, revisit: instructions.V41_REVISIT_APPROACH };
}

export function validateH0Pair(plan: DPlan, pair: H0Pair) {
  if (pair.before !== H0_BEFORE || pair.rules !== H0_RULES || pair.protocol !== H0_PROTOCOL || plan.seed !== H0_SEED ||
      !['first', 'more', 'checks'].includes(pair.phase) || !plan.sources ||
      Object.keys(plan.sources).some(key => key !== 'R' && key !== 'H')) stop('pair_shape');
  const checks = pair.phase === 'checks';
  const repeats = checks ? 1 : pair.phase === 'first' ? 3 : 2;
  if ((checks ? plan.scenes.length > 3 : plan.scenes.length !== 4) ||
      new Set(plan.scenes.map(s => JSON.stringify([s.source, s.cutoff]))).size !== plan.scenes.length ||
      plan.scenes.some(s => !s.source || s.repeats !== repeats || s.failureStage !== undefined ||
        s.strategy !== 'bypass-enabled' || s.group !== (checks ? 'verify' : 'p3') ||
        !isDeepStrictEqual(s.methods, ['H0-before', 'H0']))) stop('pair_scenes');
}

/** The frozen external plan specifies the reviewed choices. Re-run the mechanical exclusions too. */
export function checkH0Sources(plan: DPlan, previous: DPlan, sources: ReadonlyMap<string, DSourceMaterial>) {
  if (sha(readFileSync(new URL('d-h0-selection.md', import.meta.url))) !== H0_RULES ||
      sha(readFileSync(new URL('d-h0-protocol.md', import.meta.url))) !== H0_PROTOCOL) stop('pair_documents');
  const checks = new Map<string, string>();
  for (const [key, source] of sources) {
    if (!isDeepStrictEqual(plan.sources![key], previous.sources?.[key])) stop('pair_source:' + key);
    const past = previous.scenes.filter(s => s.source === key);
    const screen = h0Candidates(key, v26PublicTurns(v26Events(source.events), Number.MAX_SAFE_INTEGER), past.map(s => s.cutoff!));
    if (screen.excluded.length) stop('pair_overlap:' + key);
    for (const scene of plan.scenes.filter(s => s.source === key)) {
      const candidate = screen.candidates.find(c => c.cutoff === scene.cutoff);
      if (scene.group === 'p3') {
        if (!candidate || candidate.excluded.length) stop('pair_candidate:' + scene.id);
      } else {
        const pin = past.find(s => s.group === 'verify' && s.id === scene.id && s.cutoff === scene.cutoff)?.requestSha256?.H0;
        if (key !== 'H' || !pin || !candidate || candidate.excluded.some(r => r === 'near_example' || r === 'confirmation_only'))
          stop('pair_control:' + scene.id);
        checks.set(scene.id, pin);
      }
    }
  }
  return checks;
}

export function beforeSystem(text: string) {
  return sha(text) === '5b9f179028a3c791bcfd99f5a09d6d62b8a5955df37d1b1c167ce2fd66734f73';
}

/** Reproduce the current request from the old request, changing only the known D instruction strings.
 * P1 and gather are outside these scenes. Neither material nor other directives may be blanked. */
export function updateBefore(messages: readonly RequestMessage[], revisit: string, group: 'p3' | 'verify'): RequestMessage[] {
  const initial = messages[0]?.content;
  if (typeof initial !== 'string' || !beforeSystem(initial) ||
      sha(V42_PARTICIPANT_INSTRUCTIONS) !== 'd6348c84472c6b8083ac74ff0f3ca7ae792f4ac8c689a8db84c6c98399f34234') stop('pair_common');
  let changed = 0;
  const updated = messages.map((m, i) => {
    if (i === 0) return { ...m, content: V42_PARTICIPANT_INSTRUCTIONS };
    if (typeof m.content !== 'string') return m;
    if (i === messages.length - 1 && m.role === 'system') return { ...m, content: m.content.replace(
      '見送る場合は理由の説明は不要です。私用行「##見送り 引用ID」', '私用行「##見送り 引用ID」') };
    // These short scenes have a single material message just before naming. Never edit a public turn.
    if (i !== messages.length - 2 || m.role !== 'user' || !m.content.startsWith('{')) return m;
    const part = JSON.parse(m.content);
    const rows = group === 'p3' ? part.論点への指示 : [part.次の作業];
    const oldText = group === 'p3' ? previousH0 : revisit;
    for (const row of rows ?? []) {
      if (typeof row?.指示 === 'string' && row.指示.includes(oldText)) {
        row.指示 = row.指示.replace(oldText, group === 'p3' ? V42_HOLD_H0 : V42_REVISIT_APPROACH);
        changed++;
      }
    }
    return { ...m, content: JSON.stringify(part) };
  });
  if (changed !== 1) stop('pair_directive');
  return updated;
}
