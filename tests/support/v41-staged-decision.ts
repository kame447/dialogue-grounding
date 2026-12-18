import type { V41Evaluation, V41PriorRecognition, VisualDecisionRequest } from '../../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import { stagedDecision as splitV40 } from './v40-staged-decision.ts';

type Fixture = Record<string, unknown>;
export const evaluation: Omit<V41Evaluation, 'id'> = {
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
    // v41 packs top-level entries as {path: [], entries} when the request would otherwise exceed the message limit.
    if (part.path?.length === 0 && Array.isArray(part.entries?.[key])) return part.entries[key];
    if (part.path?.length === 1 && part.path[0] === key) result.push(...part.material ?? []);
  }
  return result;
}

/** The default answer stays inside each row's offered comparison cases; an explicit assess is sent unchanged. */
function withinAllowed(row: Omit<V41Evaluation, 'id'>, allowed?: V41PriorRecognition['allowed']): Omit<V41Evaluation, 'id'> {
  if (!allowed) return row;
  return { ...row, progress: allowed.progress.includes(row.progress) ? row.progress : allowed.progress[0],
    transition: allowed.transition.includes(row.transition) ? row.transition : allowed.transition[0] };
}

/** Use the offered IDs, including previously untouched issues evaluated at a boundary. */
export function stagedDecision(request: Pick<VisualDecisionRequest, 'stage' | 'messages'>, fixture: Fixture,
  assess?: (id: string, index: number) => Omit<V41Evaluation, 'id'>) {
  if (request.stage === 'evaluation') {
    const allowed = new Map(stageRows<V41PriorRecognition>(request.messages, 'priorRecognitions').map(row => [row.id, row.allowed]));
    return { evaluations: stageRows<string>(request.messages, 'evaluate').map((id, i) =>
      ({ id, ...(assess ? assess(id, i) : withinAllowed(evaluation, allowed.get(id))) })) };
  }
  const result = splitV40(request, fixture);
  // A's initiative recognition (v41 C commit): fixtures without one answer unknown with no quote.
  if (request.stage === 'recognition') return { initiative: { lead: 'unknown', quoteIds: [] }, ...result } as Fixture;
  return { ...result, handling: (result.handling as Fixture[]).map(({ id, action }) => ({ id, action })) };
}
