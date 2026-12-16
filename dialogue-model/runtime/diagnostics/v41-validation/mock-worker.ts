import { createWorkerParticipantRuntime, resolveWorkerV40, type ParticipantService } from '../../../../workers/tangram-experiment/src/participant-runtime.ts';
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from '../../observation/initial-observation-generation.ts';
import { ParticipantUsageLedger, type ParticipantUsageSnapshot } from '../../web/participant-usage.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 } from '../../web/terra-service-tier.ts';
import { V40_PARTICIPANT_PROFILE } from '../../jev-strategy-trial/visual-contract.ts';
import { mechanismBoard, VALIDATION_SLOTS, type ValidationScene } from '../v40-vision-validation/cases.ts';
import { runCasePair } from '../v40-vision-validation/run-cases.ts';
import { visualStage } from '../v40-vision-validation/transport.ts';
import type { Action, Capture } from './audit.ts';

export const mockModel = 'gpt-6.1-terra';
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' };
export function recognize(focus: string, turn: { turn: number; text: string }, gap: boolean, existingIssueId: string | null = null) {
  const quoteId = 'q_' + turn.turn + '_0_' + turn.text.length;
  return {
    target: { figures: [focus], center: focus, comparisonFigures: [] },
    references: [{ quoteId, role: 'target', figures: [focus] }],
    observations: [{ figureId: focus, shapeFacts: ['mock'], uncertain: [] }],
    replies: [{ quoteId, kind: 'answer' }], naming: [] as object[], proposeNamesFor: [] as string[],
    gaps: gap ? [{ existingIssueId, quoteId, figures: [focus], aspect: 'whole', gap: 'explicit',
      ownView: 'mock1', partnerView: 'mock2', discrepancy: 'mock3', evidence: [quoteId],
      status: 'open', humanLed: 'none', humanLedQuoteId: null }] : [],
    movement: { ...stay, quoteId: null }, close: 'continue',
  };
}

export function select(messages: Capture['messages'], action?: Action, issueId?: string) {
  const ids: string[] = [];
  for (const { content } of messages) {
    if (typeof content !== 'string' || !content.startsWith('{')) continue;
    const part = JSON.parse(content);
    if (Array.isArray(part.decide)) ids.push(...part.decide);
    if (part.path?.[0] === 'decide') ids.push(...part.material);
  }
  return { handling: ids.map(id => ({ id, action: action ?? 'in_progress', actual: 'unknown',
    transition: 'unknown', continueHere: 'partner_detail', benefitElsewhere: 'unknown' })),
    movement: action === 'carry' ? { ...stay, kind: 'advance', choose: 'ai' }
      : action === 'revisit' ? { ...stay, kind: 'revisit', issueId } : stay };
}

// Exercise the Worker chat client, metering and service binding. Only the binding is a mock.
export async function capturePair(scene: ValidationScene, action?: Action) {
  const board = mechanismBoard();
  const pin = { schemaVersion: 'participant_model_pin_v3' as const, terraModelId: mockModel, jevModelId: 'typesafe/jev-1.14-20261014' };
  const policy = TERRA_TIER_PRE_PUBLICATION_FAST_V1;
  const v40Resolved = resolveWorkerV40({ modelPin: pin, rotationMode: 'relative_90_180_270', terraServiceTierPolicy: policy });
  let saved: ParticipantUsageSnapshot | undefined;
  const usage = await ParticipantUsageLedger.open({
    async read() { return structuredClone(saved); },
    async update(update) { saved = structuredClone(update(saved)); return structuredClone(saved); },
  }, 'v41-mock-capture', pin);
  const captures: Capture[] = [];
  const focus = scene.expected.target ?? VALIDATION_SLOTS[1];
  const turn = scene.publicTurns.at(-1)!;
  const prior = scene.prior.issues[0]?.id;
  const recognition = recognize(focus, turn, !!action && action !== 'revisit', prior ?? null);
  if (action === 'practical') recognition.proposeNamesFor = [focus];
  let publication = 'mock';
  if (scene.expected.name) {
    const { name, correctedSourceQuoteId, previousNameInHistory } = scene.expected;
    const quoteId = recognition.references[0].quoteId;
    const offer = scene.prior.naming.proposals.find(p => p.figureId === focus && p.proposedBy === 'ai' && p.name === name);
    recognition.naming = [{ kind: offer ? 'accept' : correctedSourceQuoteId ? 'correct' : previousNameInHistory ? 'rename' : 'propose', quoteId, figureId: focus,
      name: correctedSourceQuoteId || offer ? null : name, priorQuoteId: correctedSourceQuoteId ?? offer?.quoteId ?? null,
      handling: 'adopt', mode: 'full', correctReferent: !!correctedSourceQuoteId }];
    const withdrawal = previousNameInHistory ? '\n##撤回 ' + quoteId + ' ' + focus + ' ' + previousNameInHistory : '';
    publication = name + withdrawal + (offer ? '\n##合意 ' : '\n##採用 ') + (correctedSourceQuoteId ?? quoteId) + ' ' + focus + ' ' + name;
  }
  const reject = async (): Promise<never> => { throw Error('unexpected_route'); };
  const proxy: ParticipantService = {
    participantPolicy: reject, participantChat: reject, participantChoices: reject,
    participantUsagePolicyV3: async () => pin, participantUsageChoices: reject,
    async participantUsageGeneration(payload, expected, tier) {
      if (expected !== mockModel || !tier || !['visual_decision', 'generation'].includes(tier.phase)) return reject();
      const { messages } = payload as Pick<Capture, 'messages'>;
      const stage = tier.phase === 'generation' ? 'generation' : visualStage(messages);
      captures.push({ stage, actions: [], messages });
      const content = stage === 'generation' ? publication : JSON.stringify(stage === 'recognition'
        ? recognition : select(messages, action, prior));
      return { status: 200, data: { model: mockModel, choices: [{ message: { content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 20 }, serviceTier: { requested: 'fast', served: 'fast' }, service_tier: 'fast' } };
    },
  };
  const { client } = createWorkerParticipantRuntime({ pin, proxy, usage, own: board.own, v40Resolved,
    participantDialogueProfile: V40_PARTICIPANT_PROFILE, initialObservationGeneration: INITIAL_OBSERVATION_STRUCTURED_V2,
    terraServiceTier: { policy, calls: [] }, cache: { async read() { return undefined; }, async putIfAbsent(_key, entry) { return entry; } } });
  const result = await runCasePair(scene, {
    get calls() { return captures.length; }, stopped: null, usage: { inputTokens: 0, outputTokens: 0, unknownUsage: 0 }, async flush() {},
    async complete({ messages }, options) {
      const { text } = await client.complete([...(messages as Capture['messages'])], { phase: options.phase, timeoutMs: 30000 });
      return { text, model: mockModel, finishReason: 'stop', usage: { inputTokens: 100, outputTokens: 20 },
        serviceTier: { requested: 'fast', served: 'fast' } };
    },
  }, mockModel, board);
  const generations = captures.filter(c => c.stage === 'generation');
  for (const [index, condition] of result.conditions.entries()) {
    if (condition.status !== 'published') throw Error('mock_publication');
    const execution = condition.projection.execution;
    const required = execution.issues.flatMap(({ action: a }): Action[] => {
      if (a.kind === 'hold' || a.kind === 'carry') return a.origin.kind === 'ai' ? [a.kind] : [];
      return a.kind === 'repair_now' || a.kind === 'practical' ? [a.kind] : [];
    });
    if (execution.root.kind === 'revisit') required.push('revisit');
    generations[index].actions = required;
  }
  return { result, captures };
}
