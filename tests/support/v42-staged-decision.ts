import assert from 'node:assert/strict';
import type { V42Evaluation, V42PriorRecognition, VisualDecisionRequest } from '../../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' };

type Fixture = Record<string, unknown>;
export const evaluation: Omit<V42Evaluation, 'id'> = {
  progress: 'partial', transition: 'narrowed', partnerContinuation: 'high',
  continuation: 'unknown', benefitElsewhere: 'low', namingImpact: 'partly_hindered',
};

/** Read a top-level array also when large fixed material was split into several messages. */
export function stageRows<T>(messages: VisualDecisionRequest['messages'], key: string): T[] {
  const result: T[] = [];
  for (const { content } of messages) {
    if (typeof content !== 'string' || !content.startsWith('{')) continue;
    const part = JSON.parse(content);
    if (Array.isArray(part[key])) return part[key];
    // v42 packs top-level entries as {path: [], entries} when the request would otherwise exceed the message limit.
    if (part.path?.length === 0 && Array.isArray(part.entries?.[key])) return part.entries[key];
    if (part.path?.length === 1 && part.path[0] === key) result.push(...part.material ?? []);
  }
  return result;
}

/** The default answer stays inside each row's offered comparison cases; an explicit assess is sent unchanged. */
function withinAllowed(row: Omit<V42Evaluation, 'id'>, allowed?: V42PriorRecognition['allowed']): Omit<V42Evaluation, 'id'> {
  if (!allowed) return row;
  return { ...row, progress: allowed.progress.includes(row.progress) ? row.progress : allowed.progress[0],
    transition: allowed.transition.includes(row.transition) ? row.transition : allowed.transition[0] };
}

/** Use the offered IDs, including previously untouched issues evaluated at a boundary. */
export function stagedDecision(request: Pick<VisualDecisionRequest, 'stage' | 'messages'>, fixture: Fixture,
  assess?: (id: string, index: number) => Omit<V42Evaluation, 'id'>) {
  if (request.stage === 'evaluation') {
    const allowed = new Map(stageRows<V42PriorRecognition>(request.messages, 'priorRecognitions').map(row => [row.id, row.allowed]));
    return { evaluations: stageRows<string>(request.messages, 'evaluate').map((id, i) =>
      ({ id, ...(assess ? assess(id, i) : withinAllowed(evaluation, allowed.get(id))) })) };
  }
  const gaps = fixture.gaps as Fixture[];
  const movement = fixture.movement as Fixture;
  if (request.stage === 'recognition') {
    return { initiative: { lead: 'unknown', quoteIds: [] }, ...fixture,
      gaps: gaps.map(({ action, origin, originQuoteId, actual, continueHere, benefitElsewhere, transition, ...gap }) => {
        const human = origin === 'human' && action !== 'resolve';
        return { ...gap, status: action === 'resolve' ? 'resolved' : 'open',
          humanLed: human ? action : 'none', humanLedQuoteId: human ? originQuoteId : null };
      }), movement: movement.kind === 'advance' || movement.kind === 'revisit' ? { ...stay, quoteId: null } : movement } as Fixture;
  }
  if (request.stage !== 'selection') throw Error('missing_visual_stage');
  const ids = stageRows<string>(request.messages, 'decide');
  const handling = gaps.filter(g => g.action !== 'resolve' && g.origin !== 'human')
    .map(({ action }, index) => ({ id: ids[index], action }));
  const { quoteId, ...destination } = movement;
  return { handling, movement: movement.kind === 'human' ? stay : destination };
}

/**
 * The C request as 71c6f32b built it: the v42 C commit adds the candidate lines and gather to the C instruction and the
 * code-built candidates and A's initiative to the material. Removing exactly those must restore the earlier bytes.
 */
export function withoutV42CCandidates<T extends Pick<VisualDecisionRequest, 'messages'>>(request: T, lines: readonly string[],
  shape: string, previousRevisitCandidates?: readonly string[]): T {
  const oldLine = 'P1 は repair_now、P2 は revisit（issueId を指定する）、P3 は hold、P4 は carry、P5 は practical。方略を指定せず続ける場合は in_progress。';
  const newLine = 'P1 は repair_now、P2 は revisit（issueId を指定する）、P3 は hold、P4 は carry、P5 は practical。判断が未確定の論点を通常の対話として確かめ、判断に必要な情報を能動的に集める場合は gather。gather は修復ではなく、ずれを認定したことも意味しない。';
  const once = (text: string, from: string, to: string) => {
    if (text.split(from).length !== 2) throw Error('substitution:' + from.slice(0, 20));
    return text.replace(from, () => to);
  };
  const [system, ...rest] = request.messages;
  let content = once(system.content as string, newLine + '\n' + lines.join('\n'), oldLine);
  content = once(content, shape, shape.replace('repair_now|gather|hold|carry|practical', 'repair_now|hold|carry|practical|in_progress'));
  const material = rest.flatMap(m => {
    if (typeof m.content !== 'string' || !m.content.startsWith('{')) return [m];
    const part = JSON.parse(m.content);
    if (['candidates', 'initiative'].includes(part.path?.[0])) return [];
    if (previousRevisitCandidates && part.path?.length === 1 && part.path[0] === 'revisitCandidates')
      return [{ ...m, content: JSON.stringify({ ...part, material: previousRevisitCandidates }) }];
    if (!('candidates' in part) && !('initiative' in part)) return [m];
    delete part.candidates;
    delete part.initiative;
    // 71c6f32b listed every open untouched issue; the C commit lists only eligible P2 targets.
    if (previousRevisitCandidates) part.revisitCandidates = previousRevisitCandidates;
    return [{ ...m, content: JSON.stringify(part) }];
  });
  return { ...request, messages: [{ ...system, content }, ...material] };
}

/** Historical digests include the local stage version. Check its new value, then restore only that field. */
export function historicalRequest(request: Readonly<Record<string, unknown>>) {
  const { stage } = request;
  assert.ok(stage === 'recognition' || stage === 'evaluation' || stage === 'selection');
  assert.equal(request.version, 'terra_v42_' + stage + '_v1');
  return { ...request, version: 'terra_v41_' + stage + '_v1' };
}
