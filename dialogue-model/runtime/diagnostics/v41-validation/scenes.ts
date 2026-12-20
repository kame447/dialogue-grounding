import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyTrialUpdates, createTrialMemory, type TrialMemory } from '../../jev-strategy-trial/memory.ts';
import { LONG_NAME, VALIDATION_SLOTS, validationScenes } from '../v40-vision-validation/cases.ts';
import { expectedV41Calls, type V41Scene } from './pair.ts';
import { privateRoot } from './capture.ts';
import type { Version } from './runtime.ts';
import { capturePair } from './mock-worker.ts';
import type { Action } from './audit.ts';

const focus = VALIDATION_SLOTS[1];
export const additions = ['p3-repeat', 'p3-no-information', 'p3-unclear', 'p3-first', 'backchannel',
  'p1-not-understood', 'p1-blocking', 'p5-nonblocking', 'like', 'same', 'accept'] as const;
type Id = typeof additions[number];
type Samples = Record<Id, readonly string[]>;
type Probe = { scene: V41Scene; mockAction?: Action; repeat?: 'eligible' | 'no_information' | 'unclear' };

const variants = ['eligible', 'no_information', 'unclear'] as const;
type RepeatInput = Record<typeof variants[number] | 'point', string> & { base: [string, string] };

export function privateRepeatInput(): RepeatInput {
  const bytes = readFileSync(join(privateRoot, 'jev-p3-inputs.json'));
  if (createHash('sha256').update(bytes).digest('hex') !== 'e72c416afb1c006afaafb48f68e35a1cb3458e1ec1b48c6f1b35968a1b770166')
    throw Error('repeat_digest');
  return JSON.parse(bytes.toString('utf8'));
}

// Decision 4. Only the last human turn varies. No assertion of a discrepancy in the common prefix.
export function repeatProbes(input: RepeatInput): Probe[] {
  const base = validationScenes().find(s => s.id === 'ordinary-question')!;
  const issueId = 'issue_5_local_1';
  const quoteId = `q_5_0_${input.base[0].length}` as const;
  const prior = createTrialMemory({ naming: structuredClone(base.prior.naming),
    newIssues: [{ id: issueId, figures: [focus], point: input.point, evidence: [quoteId],
      gap: { origin: 'suspected', gapLabel: 'undetermined', aspect: 'whole', quoteId, publiclyDisclosedTurn: 6 } }],
    attempts: [{ issueId, attempt: { id: 'attempt_6_1', kind: 'hold', turn: 6, origin: { kind: 'ai' }, evidence: [quoteId] } }],
  });
  return variants.map(repeat => ({ repeat, scene: {
    id: 'v41-jev-p3-' + repeat, provenance: 'synthetic_mechanism', previousAttention: base.previousAttention,
    publicTurns: [...base.publicTurns.slice(0, 4), { turn: 5, speaker: 'human', text: input.base[0] },
      { turn: 6, speaker: 'ai', text: input.base[1] }, { turn: 7, speaker: 'human', text: input[repeat] }],
    prior: structuredClone(prior), expected: { target: focus, selection: 'gap', naturalness: [],
      aiHold: repeat === 'eligible' ? 'optional' : 'forbidden' },
  } }));
}

export function privateSamples(): Samples {
  const bytes = readFileSync(join(privateRoot, 'scene-inputs.json'));
  if (createHash('sha256').update(bytes).digest('hex') !== '1b19709353b47709d7590dda36137391cf063cc47336e729459badb3ac0c43d0')
    throw Error('sample_digest');
  return JSON.parse(bytes.toString('utf8'));
}

// Authored dialogue stays in the private directory. The oracle never joins the model material.
export function probes(samples: Samples, version: Version = 'v40'): Probe[] {
  const original = validationScenes().filter(s => s.expected.selection);
  if (original.length !== 13) throw Error('v40_cases');
  const choices: Record<string, Action> = {
    'p3-opportunity': 'hold', 'p3-used': 'hold', 'p4-opportunity': 'carry', 'p2-opportunity': 'revisit',
    'p5-detail': 'practical', 'p3-repeat': 'hold', 'p3-first': 'hold', 'p5-nonblocking': 'practical',
  };
  const fallback = (scene: V41Scene) => choices[scene.id] ?? (scene.expected.selection === 'gap' ? 'repair_now' : undefined);
  const result: Probe[] = original.map(scene => {
    if (version === 'v41' && ['p3-opportunity', 'p3-used'].includes(scene.id)) {
      return { scene: { ...scene, expected: { ...scene.expected, control: undefined, aiHold: 'forbidden' } },
        mockAction: 'repair_now' };
    }
    // The v40 probes predate A's saved recognition and work history. The square count is open at turn 5.
    // At turns 7–8 the partners work on the other figure (魚). A reference to it alone would not suffice for P2.
    if (version === 'v41' && scene.expected.selection === 'revisit') return { scene: { ...scene, prior: recognized(scene.prior),
      workHistory: [{ turn: 2, figureId: VALIDATION_SLOTS[0] }, { turn: 4, figureId: focus }, { turn: 6, figureId: focus },
        { turn: 8, figureId: VALIDATION_SLOTS[2] }] },
      mockAction: fallback(scene) };
    return { scene, mockAction: fallback(scene) };
  });
  const repeatCases = { 'p3-repeat': 'eligible', 'p3-no-information': 'no_information', 'p3-unclear': 'unclear' } as const;
  for (const id of additions) {
    const repeat = Object.hasOwn(repeatCases, id) ? repeatCases[id as keyof typeof repeatCases] : undefined;
    const base = original.find(s => s.id === (repeat ? 'p3-used' : 'ordinary-question'))!;
    const lines = samples[id];
    if (!Array.isArray(lines) || lines.length !== (id.startsWith('p3-') ? 1 : 2) ||
        lines.some(l => typeof l !== 'string' || !l.trim())) throw Error('sample_shape');
    const publicTurns = base.publicTurns.map((row, i, all) => {
      const index = i - all.length + lines.length;
      return index < 0 ? row : { ...row, text: lines[index] };
    });
    let prior = structuredClone(base.prior);
    if (version === 'v41' && repeat) {
      const [issue] = prior.issues;
      const last = issue?.attempts.at(-1);
      if (prior.issues.length !== 1 || !issue.gap || last?.kind !== 'hold' || last.origin.kind !== 'ai' ||
          last.turn !== publicTurns.at(-2)?.turn || publicTurns.at(-2)?.speaker !== 'ai') throw Error('prior_hold');
      prior = { ...prior, issues: [{ ...issue, gap: { ...issue.gap, origin: 'suspected',
        gapLabel: 'undetermined', publiclyDisclosedTurn: last.turn } }] };
    }
    if (id === 'accept') {
      const { turn, text } = publicTurns.at(-2)!;
      if (!text.includes(LONG_NAME)) throw Error('offer');
      const proposal = { turn, name: LONG_NAME, figureId: focus, proposedBy: 'ai' as const,
        quoteId: `q_${turn}_0_${text.length}` as const };
      prior = { ...prior, naming: { ...prior.naming, proposals: [...prior.naming.proposals, proposal] } };
    }
    const ordinary = ['like', 'same', 'accept', 'backchannel'].includes(id);
    // Keep scene identifiers distinct from ordinary schema terms such as "accept".
    const scene: V41Scene = { ...base, id: 'v41-' + id, publicTurns, prior,
      expected: { target: focus, naturalness: [], selection: ordinary ? 'not_called' : 'gap',
        ...(ordinary ? { noNewGap: true } : version === 'v41' && (repeat || id === 'p3-first') ? {} : { gapRequired: true }),
        ...(version === 'v41' && repeat && { aiHold: repeat === 'eligible' ? 'optional' as const : 'forbidden' as const }),
        ...((id === 'like' || id === 'same') && { noHumanProposal: true }),
        ...(id === 'accept' && { name: LONG_NAME }), ...(id === 'p5-nonblocking' && { optionalName: true }) } };
    // v41 C offers no P1 on an undetermined issue; the non-P3 choice there is gathering information.
    const mockAction = version === 'v41' && repeat && repeat !== 'eligible' ? 'gather' : choices[id] ?? fallback(scene);
    result.push({ scene, mockAction, repeat });
  }
  return result;
}

function recognized(prior: TrialMemory): TrialMemory {
  const [issue] = prior.issues;
  if (prior.issues.length !== 1 || !issue.gap || issue.gap.origin !== 'explicit') throw Error('revisit_prior');
  return applyTrialUpdates(prior, { recognitions: [{ issueId: issue.id, turn: 5, gap: 'explicit', status: 'open',
    figures: issue.figures, quoteId: issue.gap.quoteId, evidence: issue.evidence,
    ownView: 'mock1', partnerView: 'mock2', discrepancy: 'mock3' }] });
}

export async function runMockScenes(samples: Samples, version: Version = 'v40') {
  const rows = [];
  for (const { scene, mockAction, repeat } of probes(samples, version)) {
    const { result, captures } = await capturePair(scene, mockAction, version);
    const [allowed, repair] = result.conditions;
    if (!allowed || !repair || allowed.status !== 'published' || repair.status !== 'published') throw Error('unpublished');
    const actions = captures.filter(c => c.stage === 'generation').map(c => c.actions);
    // A second hold is deliberately requested in the eligible probe. v40 still enforces its one-use rule.
    const v40Limit = version === 'v40' && (scene.id === 'p3-used' || repeat === 'eligible');
    const expected = v40Limit ? 'repair_now' : mockAction;
    const replaced = expected === 'hold' || expected === 'carry';
    // v41: the plan's own alternative (gather for an AI hold or an undetermined carry, repair_now for a gap carry).
    const planned = allowed.visual.selected.plan.issues[0]?.action;
    const alternative: Action = version === 'v41' && planned && 'ifRefused' in planned && planned.ifRefused === 'gather' ? 'gather' : 'repair_now';
    const changed = allowed.generationHash !== repair.generationHash;
    const matches = (i: number, action?: Action) => actions[i]?.length === (action ? 1 : 0) && actions[i]?.[0] === action;
    const equalDecisions = JSON.stringify(allowed.decisionRequests) === JSON.stringify(repair.decisionRequests);
    const expectedCalls = version === 'v41' ? expectedV41Calls(scene.expected) : 3;
    const selection = allowed.visual.trace.selection;
    if (!!selection !== (version === 'v41')) throw Error('unexpected_selection_trace');
    const handling = selection?.handling[0];
    const repeated = version === 'v41' && (repeat || scene.id === 'p3-used');
    const priorHold = !repeated || !!handling && 'previousAiHold' in handling && handling.previousAiHold;
    const pass = result.pass && priorHold && equalDecisions && changed === replaced && matches(0, expected) &&
      matches(1, replaced ? alternative : expected) && captures.length === expectedCalls;
    rows.push({ id: scene.id, pass, equalDecisions, changed, repeat, internal: selection ? selection.handling.map(h => h.action) :
      allowed.visual.selected.plan.issues.map(i => i.action.kind),
      movement: selection ? selection.movement : allowed.visual.selected.plan.root.kind, executed: actions, speechReview: null,
      elapsedMs: result.conditions.map(c => c.elapsedMs) });
  }
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = process.argv[2] === '--v41' ? 'v41' : 'v40';
  Promise.resolve().then(() => runMockScenes(privateSamples(), version)).then(rows => {
    const failed = rows.filter(r => !r.pass).map(r => r.id);
    console.log(JSON.stringify({ version, scenes: rows.length, matched: rows.filter(r => r.equalDecisions).length,
      changed: rows.filter(r => r.changed).length, failed }));
    if (failed.length) process.exitCode = 1;
  }).catch(() => { console.error('mock_scenes_failed'); process.exitCode = 1; });
}
