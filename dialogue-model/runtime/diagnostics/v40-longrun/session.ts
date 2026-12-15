import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createNamingTaskV2, validateNamesV2 } from '../../v2/naming-task-v2.mjs';
import { outsideRepositoryDirectory } from '../../naming-task.mjs';
import { createTrialV2, modelView, participantView, trialStimulusV2 } from '../../stimuli/scatter-v2.mjs';
import { resolveFigureSelection } from '../../stimuli/figure-bank.ts';
import { CLAIM_PRUNE_V3 } from '../../memory/reference-graph.mjs';
import { SCRIPTED_OPENING_MODE } from '../../v2/opening-mode.ts';
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from '../../observation/initial-observation-generation.ts';
import { createRotationMemoryObserver } from '../../observation/rotation-memo.ts';
import type { ObservationObserver } from '../../observation/contract.ts';
import { ParticipantUsageLedger, type ParticipantUsageSnapshot } from '../../web/participant-usage.ts';
import { PARTICIPANT_PRODUCTION_PROFILE } from '../../web/participant-usage-policy.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 } from '../../web/terra-service-tier.ts';
import { V40_PARTICIPANT_PROFILE } from '../../jev-strategy-trial/visual-contract.ts';
import { validateV40Record } from '../../jev-strategy-trial/participant-runtime.ts';
import { createWorkerParticipantRuntime, resolveWorkerV40, type ParticipantService, type ParticipantTerraServiceTier } from '../../../../workers/tangram-experiment/src/participant-runtime.ts';
import { projectOwnFigures, rotationMemorySource } from '../../../../workers/tangram-experiment/src/rotation-memory-source.ts';
import type { ParticipantModelPin } from '../../v2/participant-model-pin.ts';
import type { Strategy } from '../../v26/contract.ts';
import { visualStage, type ValidationCallOptions, type ValidationChatReply, type ValidationChatRequest } from '../v40-vision-validation/transport.ts';

export type LongrunSpec = Readonly<{ caseLabel: string; seed: number; strategy: Strategy }>;
export type PublicView = Readonly<{
  session: string; imagePath: string; width: number; height: number;
  figures: readonly Readonly<{ id: string; centroid: Readonly<{ x: number; y: number }> }>[];
  events: readonly Readonly<{ seq: number; speaker: 'human' | 'ai'; text: string }>[];
  status: 'dialogue' | 'submitted' | 'unavailable' | 'turn_limit';
}>;
export type ModelPort = Readonly<{
  model: string;
  complete(request: ValidationChatRequest, options: ValidationCallOptions): Promise<ValidationChatReply>;
}>;
export class LongrunError extends Error {
  code: string;
  constructor(code: string) { super('v40_longrun_' + code); this.code = code; }
}
export const safeCode = (cause: unknown): string => cause instanceof LongrunError ? cause.code :
  cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' && /^[a-z_0-9]{1,60}$/u.test(cause.code)
    ? cause.code : 'operation';
export function writeJson(path: string, value: unknown) {
  const temp = path + '.next';
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  renameSync(temp, path);
}

/** Same actual silhouette generator and static own-side observation bundle as the app. */
export function prepareBoard(seed: number) {
  const rotationMode = 'relative_90_180_270' as const;
  const figureSelection = resolveFigureSelection({ mode: 'seeded_random', selectionSeed: seed, figureCount: 6 });
  const trial = createTrialV2({ seed, rotationMode, figureSelection });
  const model = modelView(trial), scene = participantView(trial);
  const own = { ownAnchors: model.anchors, ownImage: { mimeType: model.mimeType, base64: model.png.toString('base64') } };
  return { trial, own, scene, rotationMode, figureSelection };
}

/** Explicit projection: even completed getState() contains scores that the actor must not see. */
export function projectPublic(session: string, imagePath: string, state: any,
  override?: PublicView['status']): PublicView {
  return {
    session, imagePath, width: state.scene.width, height: state.scene.height,
    figures: state.scene.shapes.map((s: any) => ({ id: s.id, centroid: { x: s.centroid.x, y: s.centroid.y } })),
    events: state.events.map((e: any, index: number) => ({ seq: index + 1, speaker: e.speaker, text: e.text })),
    status: override ?? (state.submitted ? 'submitted' : state.aiStatus === 'error' ? 'unavailable' : 'dialogue'),
  };
}

/** No human image/key/condition is accepted by the model port. All source and outcome records stay researcher-side. */
export async function createInteractiveSession(spec: LongrunSpec, ports: ModelPort, directory: string,
  { session = randomUUID(), maxHumanTurns = 120, observationReadAt = new Date().toISOString() }:
    { session?: string; maxHumanTurns?: number; observationReadAt?: string } = {}) {
  if (!/^[A-Za-z0-9_-]{1,64}$/u.test(spec.caseLabel) || !Number.isSafeInteger(spec.seed) ||
      !['repair-first', 'bypass-enabled'].includes(spec.strategy) || !/^[a-z0-9-]{16,64}$/u.test(session) ||
      !Number.isSafeInteger(maxHumanTurns) || maxHumanTurns < 1 || maxHumanTurns > 300 ||
      !Number.isFinite(Date.parse(observationReadAt))) throw new LongrunError('configuration');
  directory = await outsideRepositoryDirectory(directory);
  const { trial, own, rotationMode, figureSelection } = prepareBoard(spec.seed);
  const humanDir = join(directory, 'actor', session), privateDir = join(directory, 'researcher', session);
  if (existsSync(humanDir) || existsSync(privateDir)) throw new LongrunError('existing_session');
  mkdirSync(humanDir, { recursive: true, mode: 0o700 }); mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  const imagePath = join(humanDir, 'board.png');
  writeFileSync(imagePath, trial.human.png, { mode: 0o600 });
  writeFileSync(join(privateDir, 'ai-board.png'), trial.ai.png, { mode: 0o600 });
  writeJson(join(privateDir, 'setup.json'), { ...spec, session, stimulus: trialStimulusV2(trial),
    key: trial.key, rotationMode, figureSelection, maxHumanTurns, observationReadAt, model: ports.model,
    layer: 'production_task_queue_runtime_submission_scoring_without_browser',
    humanImageSha256: createHash('sha256').update(trial.human.png).digest('hex'),
    aiImageSha256: createHash('sha256').update(trial.ai.png).digest('hex') });
  const pin: ParticipantModelPin = { schemaVersion: 'participant_model_pin_v3', terraModelId: ports.model,
    jevModelId: 'typesafe/jev-1.14-20261014' };
  const resolved = resolveWorkerV40({ modelPin: pin, rotationMode,
    terraServiceTierPolicy: TERRA_TIER_PRE_PUBLICATION_FAST_V1 });
  let usageSaved: ParticipantUsageSnapshot | undefined;
  const usage = await ParticipantUsageLedger.open({
    async read() { return structuredClone(usageSaved); },
    async update(update) {
      usageSaved = structuredClone(update(usageSaved));
      writeJson(join(privateDir, 'usage.json'), usageSaved);
      return structuredClone(usageSaved);
    },
  }, session, pin);
  let latest: any = null, task: Awaited<ReturnType<typeof createNamingTaskV2>>;
  let observationLoads = 0, restorationChecks = 0, requestNumber = 0;
  const stageCounts: Record<string, number> = {};
  let busy = false, terminal: PublicView['status'] | undefined;
  const turns: { clientId: string; inputSha256: string; humanSeq: number; published: boolean; elapsedMs: number; error: string | null }[] = [];
  const tier: ParticipantTerraServiceTier = { policy: TERRA_TIER_PRE_PUBLICATION_FAST_V1, calls: [] };
  const rejected = async (): Promise<never> => { throw new LongrunError('unexpected_model_route'); };
  const proxy: ParticipantService = {
    participantPolicy: rejected, participantChat: rejected, participantChoices: rejected,
    participantUsagePolicyV3: async () => pin, participantUsageChoices: rejected,
    async participantUsageGeneration(payload: any, expected, policy: any) {
      if (expected !== ports.model || !['visual_decision', 'generation', 'final_submission'].includes(policy?.phase))
        throw new LongrunError('unexpected_model_route');
      const messages = payload?.messages;
      if (!Array.isArray(messages)) throw new LongrunError('request');
      for (const m of messages) if (Array.isArray(m?.content)) for (const part of m.content) {
        if (part?.type === 'image_url' && part.image_url?.url !== `data:${own.ownImage.mimeType};base64,${own.ownImage.base64}`)
          throw new LongrunError('foreign_image');
      }
      const n = ++requestNumber;
      const stage = policy.phase === 'visual_decision' ? visualStage(messages) : undefined;
      const name = stage ?? policy.phase;
      stageCounts[name] = (stageCounts[name] ?? 0) + 1;
      // These private records are not reachable through the actor API.
      writeJson(join(privateDir, `request-${String(n).padStart(4, '0')}.json`), { phase: policy.phase, stage: name, messages });
      const response = await ports.complete({ messages }, { phase: policy.phase, stage,
        transportPhase: policy.phase === 'visual_decision' ? 'local_extraction' : policy.phase });
      writeJson(join(privateDir, `response-${String(n).padStart(4, '0')}.json`), response);
      return { status: 200, data: { model: response.model, choices: [{ message: { content: response.text }, finish_reason: response.finishReason }],
        usage: { prompt_tokens: response.usage.inputTokens, completion_tokens: response.usage.outputTokens },
        serviceTier: response.serviceTier, service_tier: response.serviceTier.served } };
    },
  };
  const construct = async (restore: any = null) => {
    const config = createWorkerParticipantRuntime({ pin, own, proxy, usage,
      cache: { async read() { return undefined; }, async putIfAbsent(_key, entry) { return entry; } },
      participantDialogueProfile: V40_PARTICIPANT_PROFILE, initialObservationGeneration: INITIAL_OBSERVATION_STRUCTURED_V2,
      terraServiceTier: tier, v40Resolved: resolved });
    const source = rotationMemorySource();
    if (!source) throw new LongrunError('observation_bundle');
    const rotation = createRotationMemoryObserver({ base: config.jevResearch.observer, own,
      project: () => projectOwnFigures(trial, own.ownAnchors, source), now: () => new Date(observationReadAt) });
    const observer: ObservationObserver = { ...rotation, async observeAll(input, options) {
      observationLoads++; return rotation.observeAll(input, options);
    } };
    const taskOptions = { ...config, jevResearch: { ...config.jevResearch, observer }, strategy: spec.strategy, seed: spec.seed, figureSelection,
      rotationMode, referenceMemory: true, memoryPruneVersion: CLAIM_PRUNE_V3 as 'claim_prune_v3', openingMode: SCRIPTED_OPENING_MODE as 'scripted_v1',
      runDir: null, createTrial: () => trial, restore,
      async onPersist(record: any) {
        // Same frozen transport/observation metadata the Worker attaches outside createNamingTaskV2.
        // These identify the actual ports and bundle used here, never a reception that did not happen.
        latest = structuredClone({ ...record, options: { ...record.options,
          participantModelPin: pin, initialObservationGeneration: INITIAL_OBSERVATION_STRUCTURED_V2,
          rotationMemory: { pin: source.pin(), used: source.pin() }, participantRuntimeProfile: PARTICIPANT_PRODUCTION_PROFILE,
          participantDialogueProfile: V40_PARTICIPANT_PROFILE, terraServiceTierPolicy: tier.policy },
          terraServiceTierCalls: tier.calls.slice() });
        writeJson(join(privateDir, 'record.json'), latest);
      },
    };
    return createNamingTaskV2(taskOptions);
  };
  task = await construct();
  const publicState = () => projectPublic(session, imagePath, task.getState(), terminal);
  const saveStatus = () => {
    writeJson(join(humanDir, 'public.json'), publicState());
    writeJson(join(privateDir, 'diagnostics.json'), { ...spec, session, terminal: terminal ?? null,
      observationLoads, restorationChecks, requests: requestNumber, stageCounts, turns,
      status: task.getState().status, publicEventCount: task.getState().events.length,
      model: ports.model, profileSha256: resolved.pin.profileSha256 });
  };
  async function restoreAfterPublication() {
    await task.persistNow();
    validateV40Record(latest, spec.strategy, resolved.pin);
    const priorEvents = JSON.stringify(latest.events), priorState = JSON.stringify(latest.queueState.privateState);
    const priorCalls = requestNumber, snapshot = structuredClone(latest);
    task.stopForAdmin();
    task = await construct(snapshot);
    if (JSON.stringify(latest.events) !== priorEvents || JSON.stringify(latest.queueState.privateState) !== priorState || requestNumber !== priorCalls)
      throw new LongrunError('restore_mismatch');
    restorationChecks++;
  }
  async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (busy) throw new LongrunError('busy');
    busy = true;
    try { return await fn(); } finally { busy = false; saveStatus(); }
  }
  saveStatus();
  return {
    session, humanDir, privateDir, spec,
    view: publicState,
    async step(text: string, clientId: string): Promise<PublicView> {
      if (typeof text !== 'string' || !text.trim() || text.length > 2000 ||
          typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/u.test(clientId)) throw new LongrunError('input');
      return exclusive(async () => {
        if (terminal) throw new LongrunError('closed');
        const inputSha256 = createHash('sha256').update(text.trim()).digest('hex');
        const previous = turns.find(t => t.clientId === clientId);
        if (previous) {
          if (previous.inputSha256 !== inputSha256) throw new LongrunError('input');
          return publicState();
        }
        if (turns.length >= maxHumanTurns) { terminal = 'turn_limit'; return publicState(); }
        const started = performance.now();
        const turn = { clientId, inputSha256, humanSeq: task.getState().events.length + 1, published: false, elapsedMs: 0, error: null as string | null };
        turns.push(turn);
        try {
          task.message(text, clientId);
          await task.whenIdle({ signal: AbortSignal.timeout(600_000) });
          const view = task.getState();
          turn.published = view.events.slice(turn.humanSeq).some((e: any) => e.speaker === 'ai');
          if (!turn.published || view.replyPending || view.aiStatus === 'error') throw new LongrunError('reply_unavailable');
          await restoreAfterPublication();
        } catch (cause) {
          turn.error = safeCode(cause); terminal = 'unavailable';
          task.stopForAdmin();
        } finally { turn.elapsedMs = Math.round(performance.now() - started); }
        return publicState();
      });
    },
    async submit(names: unknown, done: boolean, reason: 'declared_complete' | 'cannot_continue' | 'turn_limit'): Promise<PublicView> {
      if (done !== true || !['declared_complete', 'cannot_continue', 'turn_limit'].includes(reason)) throw new LongrunError('input');
      return exclusive(async () => {
        if (task.getState().submitted) return publicState();
        if (terminal === 'unavailable') throw new LongrunError('unavailable');
        let valid;
        try { valid = validateNamesV2(names, task.getState().scene.shapes.map((s: any) => s.id)); }
        catch { throw new LongrunError('input'); }
        writeJson(join(privateDir, 'human-finish.json'), { done, reason, names: valid, at: new Date().toISOString(), publicEventCount: task.getState().events.length });
        try {
          await task.submitHuman({ names: valid });
          await task.whenIdle({ signal: AbortSignal.timeout(600_000) });
          const state = task.getState();
          if (state.status !== 'completed' || !state.submitted || !state.aiSubmitted) throw new LongrunError('submission_unavailable');
          validateV40Record(latest, spec.strategy, resolved.pin);
          terminal = 'submitted';
        } catch (cause) {
          writeJson(join(privateDir, 'submission-error.json'), { code: safeCode(cause) });
          terminal = 'unavailable';
        }
        task.stopForAdmin();
        return publicState();
      });
    },
    stop() { task.stopForAdmin(); saveStatus(); },
  };
}
