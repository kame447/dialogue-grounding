// The resolver in legacy-probe.ts routes these imports directly to the selected tree.
// Capture only at the boundary a fixture uses (participant client, staged ports, or a standalone builder).
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import * as participant from '../../../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import * as local from '../../../dialogue-model/runtime/jev-strategy-trial/local-trial.ts';
import * as turn from '../../../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import * as generation from '../../../dialogue-model/runtime/jev-strategy-trial/generation.ts';
import * as visual from '../../../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
import * as planning from '../../../dialogue-model/runtime/jev-strategy-trial/plan.ts';
import * as prestage from '../../../dialogue-model/runtime/jev-strategy-trial/prestage.ts';
import * as extraction from '../../../dialogue-model/runtime/jev-strategy-trial/extraction-prompt.ts';
import * as runner from '../../../dialogue-model/runtime/jev-strategy-trial/extraction-runner.ts';
import * as semantic from '../../../dialogue-model/runtime/jev-strategy-trial/semantic-units.ts';
import * as modes from '../../../dialogue-model/runtime/jev-strategy-trial/jev-input-modes.ts';
import * as limits from '../../../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import * as reception from '../../../dialogue-model/runtime/v2/reception.ts';
import { JEV_LOCAL_TEST_MODEL, type JevChoiceInput } from '../../../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import type { CandidateTurnRuntimeOptions, ExtractionSendOnce } from '../../../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import type { VisualDecisionPort } from '../../../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import type { V38Context } from '../../../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';

export * from '../../../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/local-trial.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/turn.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/generation.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/visual-decision.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/plan.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/prestage.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/extraction-prompt.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/extraction-runner.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/semantic-units.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/jev-input-modes.ts';
export * from '../../../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
export * from '../../../dialogue-model/runtime/v2/reception.ts';

const suite = basename(process.argv[1]).replace(/\.test\.(?:ts|mjs)$/u, '');
const version = (context?: V38Context) => context?.participantV39 ? 'v39' : context ? 'v38' : suite.slice(0, 3);
export function record(profile: string, stage: string, body: object) {
  const bytes = Buffer.from(JSON.stringify(body));
  // TAP may split or prefix stdout at arbitrary byte boundaries on the larger extraction fixtures.
  const hash = createHash('sha256').update(bytes).digest('hex');
  appendFileSync(join(process.env.V41_INT_CAPTURE!, suite), [profile, stage, bytes.length, hash].join('|') + '\n', { mode: 0o600 });
}
// Serialize the unchanged public request material with a fixed envelope in both runs. The v38 diagnostic
// replay uses visual_observation. The actual Worker payload (including its purpose) is also captured at the RPC.
function jev(profile: string, stage: string, { state, questions }: JevChoiceInput) {
  record(profile, stage, { model: JEV_LOCAL_TEST_MODEL, state, questions });
}
function terra(profile: string, stage: string, messages: readonly unknown[]) {
  record(profile, stage, { purpose: profile === 'v38' && suite.startsWith('v38-combo-') ? 'visual_observation' : 'dialogue_turn', messages });
}
function choices(profile: string, call: turn.TrialTurnPorts['jev']): typeof call {
  return (input, stage, options) => { jev(profile, stage, input); return call(input, stage, options); };
}
function once(profile: string, send: ExtractionSendOnce): ExtractionSendOnce {
  return (messages, options) => { terra(profile, options.phase, messages); return send(messages, options); };
}
function chat(profile: string, client: CandidateTurnRuntimeOptions['client']): typeof client {
  return { complete(messages, options) {
    const stage = options.phase === 'visual_decision' ? 'V40_SELECTION_INSTRUCTIONS' in visual &&
      messages[0].content === visual.V40_SELECTION_INSTRUCTIONS
      ? 'selection' : 'recognition' : options.phase;
    terra(profile, stage, messages);
    return client.complete(messages, options);
  } };
}
function vision(call: VisualDecisionPort): VisualDecisionPort {
  return (request, options) => { terra('v40', request.stage ?? 'visual_decision', request.messages); return call(request, options); };
}

// v34 is a local-only trial. Its approval pins the actual manifest and assets in place of a Worker profile.
export const approveLocalJevStrategyTrial: typeof local.approveLocalJevStrategyTrial = (...args) => {
  const approval = local.approveLocalJevStrategyTrial(...args);
  if (suite === 'v34-local-trial') {
    const { sha256, ...manifest } = approval;
    record('v34', 'manifest', manifest);
    record('v34', 'pin', { sha256 });
  }
  return approval;
};

// Only the asynchronous Worker approval fixture supplies fresh board seeds each run. Freeze that input in both arms.
// Tests passing their own explicit seed callbacks import the real reception module directly.
export const approveReception: typeof reception.approveReception = (value, options) => {
  let seed = 211;
  return reception.approveReception(value, { ...options, randomSeed: () => seed++ });
};

export const createV36TurnRuntime: typeof participant.createV36TurnRuntime = options => {
  const profile = options.participantDialogueProfile?.match(/v\d+/u)?.[0] ?? 'v36';
  return participant.createV36TurnRuntime({ ...options, client: chat(profile, options.client), jev: choices(profile, options.jev) });
};
function candidate(o: CandidateTurnRuntimeOptions) {
  if (typeof o.sendOnce !== 'function' || typeof o.jev !== 'function' || typeof o.client?.complete !== 'function') return o;
  return { ...o, client: chat('v38', o.client), jev: choices('v38', o.jev), sendOnce: once('v38', o.sendOnce) };
}
export const createCandidateTurnRuntime: typeof participant.createCandidateTurnRuntime = o => participant.createCandidateTurnRuntime(candidate(o));
export const createComboTurnRuntime: typeof participant.createComboTurnRuntime = (o, binding) => participant.createComboTurnRuntime(candidate(o), binding);
export const createV39TurnRuntime: typeof participant.createV39TurnRuntime = o => participant.createV39TurnRuntime({
  ...o, client: chat('v39', o.client), v39: { ...o.v39, jev: choices('v39', o.v39.jev), sendOnce: once('v39', o.v39.sendOnce) },
});
export const createV40TurnRuntime: typeof participant.createV40TurnRuntime = o => participant.createV40TurnRuntime({
  ...o, client: chat('v40', o.client), ...(o.decideVisual && { decideVisual: vision(o.decideVisual) }),
});
export const createTrialTurns: typeof turn.createTrialTurns = (trial, ports, options) => {
  const profile = ports.decideVisual ? 'v40' : version(options?.v38);
  const { generate, extractSemanticUnits, decideVisual } = ports;
  return turn.createTrialTurns(trial, { ...ports, jev: choices(profile, ports.jev),
    ...(decideVisual && { decideVisual: vision(decideVisual) }),
    ...(generate && { generate(request, call) {
      terra(profile, 'generation', request.messages);
      return generate(request, call);
    } }),
    ...(extractSemanticUnits && { extractSemanticUnits(messages, signal) {
      terra(profile, 'local_extraction', messages);
      return extractSemanticUnits(messages, signal);
    } }),
  }, options);
};

export const captureGeneration: typeof generation.captureGeneration = (...args) => {
  const output = generation.captureGeneration(...args);
  terra(args[0].participantV40 ? 'v40' : version(args[0].v38), 'generation', output.messages);
  return output;
};
export function prepareVisualDecision(input: Parameters<typeof visual.prepareVisualDecision>[0]) {
  const result = visual.prepareVisualDecision(input);
  terra('v40', result.request.stage ?? 'visual_decision', result.request.messages);
  return { ...result, decode(raw: string) {
    const next = result.decode(raw);
    if ('request' in next && next.request) terra('v40', next.request.stage, next.request.messages);
    return next;
  } };
}
export const preparePlan: typeof planning.preparePlan = input => {
  const result = planning.preparePlan(input), profile = version(input.v38);
  jev(profile, 'combined_plan', result.request);
  jev(profile, 'plan', result.routeRequest);
  return { ...result, prepareDetails(raw) {
    const next = result.prepareDetails(raw);
    jev(profile, 'plan_details', next.request);
    return next;
  } };
};
export const prepareJevRecognition: typeof prestage.prepareJevRecognition = (...args) => {
  const result = prestage.prepareJevRecognition(...args);
  jev(version(args[0].v38), 'prestage', result.request);
  return result;
};
export const buildExtractionMessages: typeof extraction.buildExtractionMessages = (...args) => {
  const result = extraction.buildExtractionMessages(...args);
  if (result.ok) terra('v38', args[0].target.speaker === 'ai' ? 'ai_extraction' : 'local_extraction', result.messages);
  return result;
};

export const createExtractionRunner: typeof runner.createExtractionRunner = ports => {
  const run = runner.createExtractionRunner(ports);
  return (input, spec, send, signal) => run(input, spec, once(version(), send), signal);
};
export const buildSemanticPrompt: typeof semantic.buildSemanticPrompt = (...args) => {
  const prompt = semantic.buildSemanticPrompt(...args);
  if (prompt) terra(version(args[3]), 'local_extraction', prompt.messages);
  return prompt;
};
export const extractSemanticUnits: typeof semantic.extractSemanticUnits = (human, history, port, options, context) =>
  semantic.extractSemanticUnits(human, history, (messages, signal) => {
    terra(version(context), 'local_extraction', messages);
    return port(messages, signal);
  }, options, context);
export const runJevInputMode: typeof modes.runJevInputMode = (input, mode, port) =>
  modes.runJevInputMode(input, mode, (row, model) => {
    record(version(), row.stage, { model, state: row.request.state, questions: row.request.questions });
    return port(row, model);
  });
export const selectGroupedJevChoice: typeof limits.selectGroupedJevChoice = (state, prompt, groups, call) =>
  limits.selectGroupedJevChoice(state, prompt, groups, request => {
    jev(version(), 'grouped', request);
    return call(request);
  });
