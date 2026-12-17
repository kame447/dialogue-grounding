import type { VisualDecisionRequest } from '../../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';

type Fixture = Record<string, unknown>;
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' };

/** Use the actual IDs, including local IDs allocated after the public evidence table. */
function selectionIds(messages: VisualDecisionRequest['messages']): string[] {
  const ids: string[] = [];
  for (const { content } of messages) {
    if (typeof content !== 'string' || !content.startsWith('{')) continue;
    const part = JSON.parse(content);
    if (Array.isArray(part.decide)) return part.decide;
    if (part.path?.length === 0 && Array.isArray(part.entries?.decide)) return part.entries.decide;
    if (part.path?.[0] === 'decide') ids.push(...part.material);
  }
  return ids;
}

/** Split a combined fixture without changing any of its decisions. */
export function stagedDecision({ stage, messages }: Pick<VisualDecisionRequest, 'stage' | 'messages'>, fixture: Fixture): Fixture {
  const gaps = fixture.gaps as Fixture[];
  const movement = fixture.movement as Fixture;
  if (stage === 'recognition') {
    return { ...fixture, gaps: gaps.map(({ action, origin, originQuoteId, actual, continueHere, benefitElsewhere, transition, ...gap }) => {
      const human = origin === 'human' && action !== 'resolve';
      return { ...gap, status: action === 'resolve' ? 'resolved' : 'open',
        humanLed: human ? action : 'none', humanLedQuoteId: human ? originQuoteId : null };
    }), movement: movement.kind === 'advance' || movement.kind === 'revisit' ? { ...stay, quoteId: null } : movement };
  }
  const ids = selectionIds(messages);
  const handling = gaps.filter(g => g.action !== 'resolve' && g.origin !== 'human')
    .map(({ action, actual, transition, continueHere, benefitElsewhere }, index) =>
      ({ id: ids[index], action, actual, transition: transition ?? 'unknown', continueHere, benefitElsewhere }));
  const { quoteId, ...destination } = movement;
  return { handling, movement: movement.kind === 'human' ? stay : destination };
}
