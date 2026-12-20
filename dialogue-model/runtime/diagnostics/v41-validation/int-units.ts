// Fixed inputs for the integrated offline preflight. Nothing in this module dispatches to a remote model.
import assert from 'node:assert/strict';
import { V42_HOLD_H0 } from '../../jev-strategy-trial/v42-instructions.ts';
import { VALIDATION_SLOTS } from '../v40-vision-validation/cases.ts';
import { prepareACases } from './a-live.ts';
import { bCases } from './b-scenes.ts';
import { prepareBCases } from './b-live.ts';
import { cCases } from './c-scenes.ts';
import { prepareCCases } from './c-live.ts';
import { D_MODEL, prepareDPlan, requestSha256, type DPlan, type DScene } from './d-compare.ts';
import { capturePair, evaluate, recognize, select } from './mock-worker.ts';
import type { probes } from './scenes.ts';

type FixedCase = { id: string; response: Record<string, unknown> };
type Preview = { id: string; error: string; before: string; after: string };

// Only for previewing the merge at 2fd07b57 while the two owners update their fixtures. Native mode fails closed.
// The fixed utterances and the expectations stay unchanged. Every preview passes through the same native decoder.
function preview<T extends FixedCase, R>(c: T, prepare: (cases: T[]) => R[], allow: boolean, changed: Preview[]) {
  try { return prepare([c])[0]; }
  catch (error) {
    if (!allow || !(error instanceof Error) ||
        !/^invalid_v42_recognition:(?:existing_issue_point_must_be_null|new_issue_point_required)$/u.test(error.message)) throw error;
    const response = structuredClone(c.response);
    if (!Array.isArray(response.gaps)) throw error;
    for (const g of response.gaps) {
      if (Object.hasOwn(g, 'point')) continue;
      if (typeof g.existingIssueId === 'string') g.point = null;
      else if (g.existingIssueId === null && c.id === 'bcase-new-issue') g.point = '下が平らかどうか';
      else if (g.existingIssueId === null && c.id === 'ccase-p3-new') g.point = 'どんな道具に見えるか';
      else throw error;
    }
    const result = prepare([{ ...c, response }])[0];
    changed.push({ id: c.id, error: error.message, before: requestSha256([c.response]), after: requestSha256([response]) });
    return result;
  }
}

export function singleStages(allowPreview = false) {
  const previews: Preview[] = [];
  const a = prepareACases();
  const b = bCases().map(c => preview(c, prepareBCases, allowPreview, previews));
  const c = cCases().map(c => preview(c, prepareCCases, allowPreview, previews));
  return { a, b, c, previews };
}

const normalize = (text: string) => text.normalize('NFC').replace(/[\s\p{P}]/gu, '');
const examples = [...V42_HOLD_H0.matchAll(/・人「([^」]+)」→「([^」]+)」/gu)].flatMap(m => m.slice(1).map(normalize));
export function checkExamples(turns: readonly { text: string }[]) {
  assert.equal(examples.length, 12);
  if (turns.some(t => examples.includes(normalize(t.text)))) throw Error('h0_example_overlap');
}

// D-only functionality probes, never an independent quality comparison. Reconstruct the fixed replies used by
// capturePair, then require prepareDPlan to reproduce the exact D bytes (and to pass all native leak checks).
type Probe = ReturnType<typeof probes>[number];
type Pair = Awaited<ReturnType<typeof capturePair>>;
export function dUnitScenes({ scene, mockAction }: Probe, { captures, result }: Pair): DScene[] {
  const ids = ['ordinary-question', 'explicit-disagreement', 'p2-opportunity', 'p4-opportunity', 'p5-detail', 'v41-p3-first'];
  if (!ids.includes(scene.id)) return [];
  assert.equal(scene.provenance, 'synthetic_mechanism');
  checkExamples(scene.publicTurns);
  const focus = scene.expected.target ?? VALIDATION_SLOTS[1];
  const prior = scene.prior.issues[0]?.id;
  const recognition = recognize(focus, scene.publicTurns.at(-1)!, !!mockAction && mockAction !== 'revisit', prior ?? null);
  if (scene.id === 'v41-p3-first') recognition.gaps[0].gap = 'undetermined';
  if (mockAction === 'practical') recognition.proposeNamesFor = [focus];
  const saved: DScene['saved'] = { recognition: JSON.stringify(recognition) };
  for (const { stage, messages } of captures) {
    if (stage === 'evaluation') saved.evaluation = JSON.stringify(evaluate(messages, mockAction === 'practical' ? 'can_proceed' : undefined));
    if (stage === 'selection') saved.selection = JSON.stringify(select(messages, mockAction, prior, 'v41'));
  }
  const requests = captures.filter(c => c.stage === 'generation').map(c => requestSha256(c.messages));
  return result.conditions.flatMap((c, i) => {
    if (i && requests[i] === requests[0]) return [];
    if (c.status !== 'published') throw Error('unpublished');
    return [{ id: 'unit-' + scene.id + '-' + i, group: 'verify', methods: ['H0'], repeats: 2, strategy: c.strategy,
      publicTurns: [...scene.publicTurns], previousAttention: scene.previousAttention, prior: scene.prior, saved,
      expectActions: c.projection.execution.issues.map(r => r.action.kind), requestSha256: { H0: requests[i] } }];
  });
}

export async function freezeDUnits(scenes: DScene[]) {
  const plan: DPlan = { version: 'v41_d_compare_v1', model: D_MODEL, seed: 41, scenes,
    limits: { calls: scenes.reduce((n, s) => n + s.repeats, 0), input: 1_200_000, output: 200_000, timeoutMs: 120_000, outputReserve: 8192 } };
  const { requests } = await prepareDPlan(plan, true);
  return { plan, requests };
}
