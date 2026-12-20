import { isDeepStrictEqual } from 'node:util';
import { researchHash } from '../../v2/research-profile.ts';
import type { RequestMessage } from '../../v26/contract.ts';
import { mechanismBoard, type ValidationScene } from '../v40-vision-validation/cases.ts';
import { evaluateCase } from '../v40-vision-validation/run-cases.ts';
import { harness, task, v41SceneState } from './runtime.ts';
import type { V42WorkEntry } from '../../jev-strategy-trial/visual-contract.ts';
import { messageTexts, type Capture } from './audit.ts';

export type Dispatch = (stage: Capture['stage'], messages: readonly RequestMessage[], timeoutMs: number) => Promise<string>;
export type V41Scene = ValidationScene & {
  /** A's recorded work for a synthetic v41 checkpoint. An empty list means no work, even with a previous target. */
  workHistory?: readonly V42WorkEntry[];
  /**
   * `selection` is the expectation for C. `evaluation` is the one for B, when it differs from the usual pairing (both
   * skipped, or both called): only held issues remain after a successful B, so C is legitimately skipped.
   */
  expected: ValidationScene['expected'] & { aiHold?: 'optional' | 'forbidden'; evaluation?: 'ok' | 'not_called' };
};
type SelectionTrace = { status: string; decide: readonly string[]; held?: readonly string[];
  candidates?: { movement: { kinds: readonly string[] } } };

/** B's expected status: stated by the scene, or paired with C as usual. */
type StageExpectation = Pick<V41Scene['expected'], 'selection' | 'evaluation'>;
export function expectedEvaluation(expected: StageExpectation): 'ok' | 'not_called' {
  return expected.evaluation ?? (expected.selection === 'not_called' ? 'not_called' : 'ok');
}
/** v41 decision and generation calls: A, B when expected, C when expected, and D in both conditions. */
export function expectedV41Calls(expected: StageExpectation): number {
  return 1 + Number(expectedEvaluation(expected) === 'ok') + Number(expected.selection !== 'not_called') + 2;
}
/** C is legitimately skipped after B only when held issues leave nothing for C to choose. */
export function heldOnlySkip(selection: unknown, cReached: boolean): boolean {
  const trace = selection as SelectionTrace;
  return !cReached && trace.status === 'not_called' && !!trace.held?.length && !trace.decide.length &&
    (trace.candidates?.movement.kinds.length ?? 0) < 2;
}

// The deployed proxy uses the v40 diagnostic route for fast decisions.
export function v41CallOptions(stage: Capture['stage'], timeoutMs: number) {
  return { stage, timeoutMs, phase: stage === 'generation' ? 'generation' : 'visual_decision',
    transportPhase: stage === 'generation' ? 'generation' : 'local_extraction' };
}

export function material<T>(messages: readonly RequestMessage[], key: string) {
  const result: T[] = [];
  for (const { content } of messages) {
    if (typeof content !== 'string' || !content.startsWith('{')) continue;
    const part = JSON.parse(content);
    if (Array.isArray(part[key])) return part[key] as T[];
    if (part.path?.length === 0 && Array.isArray(part.entries?.[key])) return part.entries[key] as T[];
    if (part.path?.length === 1 && part.path[0] === key) result.push(...part.material);
  }
  return result;
}

export function visible(stage: Capture['stage'], messages: readonly RequestMessage[], id: string, ownUrl: string) {
  const images = messages.flatMap(m => typeof m.content === 'string' ? [] :
    m.content.flatMap(p => p.type === 'image_url' ? [p.image_url.url] : []));
  const expected = stage === 'recognition' || stage === 'generation' ? 1 : 0;
  if (images.length !== expected || images.some(url => url !== ownUrl)) throw Error('wrong_image');
  const wire = messageTexts(messages).map(m => m.value).join('\n');
  if (wire.includes(id) ||
      /bypass-enabled|repair-first|修復優先条件|やり過ごし許可条件|synthetic_mechanism|private_log_prefix|no_repeat_hold|no_carry|no_revisit|gapRequired|optionalName|noNewGap|manualReview|mockAction|"(?:aiHold|condition|strategy|expected|naturalness|caseId)"\s*:/u.test(wire))
    throw Error('oracle');
}

// Replay the entire A/B/C sequence, including contract corrections, against the second condition.
export async function runV41Pair(scene: V41Scene, model: string, dispatch: Dispatch, board = mechanismBoard()) {
  const bind = harness('v41', model, board);
  const image = board.own.ownImage!;
  const url = 'data:' + image.mimeType + ';base64,' + image.base64;
  const saved: { stage: string; hash: string; raw: string }[] = [];
  const conditions = [];
  for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
    const started = performance.now();
    const prior = structuredClone(scene.prior);
    const decisionRequests: { stage: string; hash: string }[] = [];
    let generationHash = '', failure: unknown;
    let forwarded: unknown[] | undefined;
    const turns = bind({
      async decideVisual(request, { timeoutMs }) {
        if (failure) throw failure;
        try {
          const { stage, messages } = request;
          if (!stage) throw Error('missing_visual_stage');
          visible(stage, messages, scene.id, url);
          if (stage === 'selection') forwarded = material(messages, 'evaluations');
          const hash = researchHash(request);
          const index = decisionRequests.push({ stage, hash }) - 1;
          if (strategy === 'repair-first') {
            if (saved[index]?.stage !== stage || saved[index]?.hash !== hash) throw Error('decision_replay');
            return saved[index].raw;
          }
          const raw = await dispatch(stage, messages, timeoutMs);
          saved.push({ stage, hash, raw });
          return raw;
        } catch (error) {
          failure = error ?? Error('dispatch');
          throw failure;
        }
      },
      async generate({ messages }, { timeoutMs }) {
        visible('generation', messages, scene.id, url);
        generationHash = researchHash(messages);
        return dispatch('generation', messages, timeoutMs);
      },
    });
    const previous = scene.workHistory === undefined ? { prior, previousAttention: scene.previousAttention } :
      { priorState: v41SceneState(model, board.observationMemo, { memory: prior, attention: scene.previousAttention,
        turn: scene.publicTurns.at(-2)!.turn, workHistory: scene.workHistory }) };
    const prepared = await turns.prepareTurn({ task, publicTurns: scene.publicTurns, ...previous });
    if (failure) throw failure;
    if (decisionRequests.length !== saved.length) throw Error('incomplete_replay');
    const trace = prepared.visualDecision?.trace;
    if (!prepared.visualDecision || !trace?.selection || !trace.evaluation) throw Error('missing_evaluation_trace');
    const visual = { ...prepared.visualDecision, trace };
    const evaluation = trace.evaluation;
    const skipped = heldOnlySkip(visual.trace.selection, forwarded !== undefined);
    if (evaluation.status === 'ok' ? !skipped && !isDeepStrictEqual(forwarded, evaluation.evaluations) : forwarded !== undefined)
      throw Error('evaluation_transfer');
    const generated = await turns.stages.generateStagedTurn(prepared, visual.selected, strategy);
    const { projection } = generated;
    // Project only the scoring input. Keep every issue in the original trace and in the plan.
    const gaps = visual.trace.gaps.filter(g => g.gap === 'explicit' || g.gap === 'suspected');
    const undetermined = visual.trace.gaps.filter(g => g.gap === 'undetermined').length;
    const scored = { ...prepared, visualDecision: { ...visual, trace: { ...visual.trace, gaps } } };
    const checks = evaluateCase(scene, scored, generated, isDeepStrictEqual(prior, scene.prior));
    checks.push({ key: 'no_hold_on_explicit', pass: !visual.trace.selection.handling.some(h =>
      h.action === 'hold' && visual.trace.gaps.some(g => g.issueId === h.id && g.gap === 'explicit')) });
    if (scene.expected.aiHold) {
      // Score the choice before intervention, also in the repair-first condition.
      const selected = visual.trace.selection.handling.some(h => h.action === 'hold');
      checks.push({ key: 'ai_hold_selected', actual: selected,
        pass: scene.expected.aiHold === 'optional' || !selected });
      const previous = prior.issues.find(i => i.gap?.gapLabel === 'undetermined');
      if (previous) checks.push({ key: 'previous_ai_hold_recognized', pass: visual.trace.selection.handling.some(h =>
        h.id === previous.id && 'previousAiHold' in h && h.previousAiHold) });
    }
    checks.push({ key: 'evaluation', pass: evaluation.status === expectedEvaluation(scene.expected) });
    checks.push({ key: 'intervention', pass: visual.selected.plan.issues.every(({ subject, action }) => {
      const replace = strategy === 'repair-first' && (action.kind === 'hold' || action.kind === 'carry') && action.origin.kind === 'ai';
      // v41 C: the plan's own alternative (gather for an AI hold or an undetermined carry, repair_now for a gap carry).
      return projection.execution.issues.find(i => i.subject.id === subject.id)?.action.kind ===
        (replace && 'ifRefused' in action ? action.ifRefused : action.kind);
    }) });
    if (conditions.length) checks.push({ key: 'generation_difference',
      pass: (conditions[0].generationHash !== generationHash) === (projection.changes.length > 0) });
    conditions.push({ status: 'published' as const, strategy, checks, decisionRequests, generationHash, visual, projection,
      discrepancies: gaps.length, undetermined,
      public: generated.published.text, elapsedMs: Math.round(performance.now() - started) });
  }
  return { conditions, pass: conditions.every(c => c.checks.every(check => check.pass)) };
}
