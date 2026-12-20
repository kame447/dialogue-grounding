// D-only comparison runner for v41: utterance generation alone, with A/B/C replayed from saved responses.
// It compares the hold (P3) instructions H0, H1 and H2, or the pre-#31722 D and the current D with identical A/B/C.
// D-only verification scenes (P1/P2/P4/P5/gather/human-led) use the same path.
// Nothing here is connected to production. Only the dry run on a mock proxy is approved; live execution needs the parent's order.
//
// node dialogue-model/runtime/diagnostics/v41-validation/d-compare.ts --plan <plan.json> <sha256>
// node dialogue-model/runtime/diagnostics/v41-validation/d-compare.ts --dry-run d-dry-YYYYMMDD-HHMMSS --plan <plan.json> <sha256>
// node dialogue-model/runtime/diagnostics/v41-validation/d-compare.ts --execute-live d-live-YYYYMMDD-HHMMSS --tree <tree> --plan <plan.json> <sha256>
// For phase "more" append --first <first-run-directory-name>. No extension is sent automatically.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createTrialV2, modelView, trialStimulusV2 } from '../../stimuli/scatter-v2.mjs';
import type { ObservationInput, ObservationMemo } from '../../observation/contract.ts';
import type { Attention } from '../../jev-strategy-trial/attention.ts';
import type { TrialMemory } from '../../jev-strategy-trial/memory.ts';
import { directiveIssues, readTrialGeneration } from '../../jev-strategy-trial/generation.ts';
import type { TrialTurnPorts, TrialTurnState } from '../../jev-strategy-trial/turn.ts';
import { V41_PARTICIPANT_INSTRUCTIONS, type V41HoldVariant } from '../../jev-strategy-trial/v41-instructions.ts';
import type { RequestMessage, PublicTurn } from '../../v26/contract.ts';
import { v26Events, v26PublicTurns } from '../../v26/state.ts';
import { restoreBoard } from '../v41-record-replay/record.ts';
import { publicPrefix } from './b-real-cases.ts';
import { mechanismBoard } from '../v40-vision-validation/cases.ts';
import { createValidationTransport, openRemoteValidationProxy, ValidationTransportError, type ValidationProxy } from '../v40-vision-validation/transport.ts';
import { v41CallOptions, visible } from './pair.ts';
import { harness, task, v41SceneState } from './runtime.ts';
import { beforeSystem, checkH0Sources, loadBefore, updateBefore, validateH0Pair, type H0Pair } from './d-h0-pair.ts';
import { H0_PREVIOUS_PLAN } from './d-h0-selection.ts';
import { blindH0, h0Pairs, measureH0, type H0Result } from './d-h0-measures.ts';

export type DMethod = 'H0' | V41HoldVariant | 'H0-before';
/**
 * A real dialogue record kept in the private area (never in the repository). The same checks as the B real cases: the file's
 * SHA-256, the record ID, and the SHA-256 of the restored AI-side PNG (required before any live call).
 */
export type DSource = { path: string; sha256: string; trialIndex: number | null; recordId: string; board: 'restore_v41' | 'scatter_v2'; boardSha256?: string };
export type DScene = {
  id: string;
  /** p3: shown blind. verify: D-only behaviour scene, H0 (both versions for a paired check). */
  group: 'p3' | 'verify';
  methods: DMethod[];
  /** bypass-enabled executes C's choice as saved. repair-first applies the condition manipulation. */
  strategy: 'bypass-enabled' | 'repair-first';
  repeats: number;
  /** Synthetic scenes only. A scene cut from a record gives `source` and `cutoff` instead, and its turns are read from the record. */
  publicTurns?: PublicTurn[];
  /** Key into the plan's `sources`; with `cutoff`, the last public turn read (it must be a human turn). */
  source?: string;
  cutoff?: number;
  previousAttention: Attention | null;
  prior: TrialMemory;
  /** Reconstructed A work records, separate from the destination or an attempt to revisit it. */
  workHistory?: TrialTurnState['workHistory'];
  /** Raw A, B and C replies as saved. Replayed, never re-requested. */
  saved: { recognition: string; evaluation?: string; selection?: string };
  /** verify scenes: the executed action kinds this scene must produce, in order. */
  expectActions?: string[];
  /** verify scenes only: the stage whose saved reply is meant to be missing or unusable (an intended failure). Any other stage failing is an error. */
  failureStage?: 'recognition' | 'evaluation' | 'selection';
  /** SHA-256 of JSON.stringify(messages) of the exact D request, per method. Required before any live call. */
  requestSha256?: Partial<Record<DMethod, string>>;
};
export type DLimits = Readonly<{ calls: number; input: number; output: number; timeoutMs: number; outputReserve: number }>;
export type DPlan = { version: 'v41_d_compare_v1'; model: string; limits: DLimits; seed: number; scenes: DScene[];
  sources?: Record<string, DSource>; h0Pair?: H0Pair };
export const D_MODEL = 'gpt-6.1-terra';
/** No verifiable unit price for the pinned Terra model is recorded in this repository. */
export const D_PRICE = 'unknown';
export const dPrivateRoot = join(homedir(), 'Research/dialogue-grounding/private-runs/v41-d-generation-20261219/runs');
const outputRoot = (plan: DPlan) => plan.h0Pair
  ? join(homedir(), 'Research/dialogue-grounding/private-runs/v41-integration-20261220/runs') : dPrivateRoot;

function stop(code: string): never { throw new ValidationTransportError(code); }
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
export const requestSha256 = (messages: readonly unknown[]) => sha256(JSON.stringify(messages));

/** Only D may be sent: D's fixed common instruction first, and exactly the AI's own image. */
export function isDRequest(messages: readonly RequestMessage[], method: DMethod = 'H0'): boolean {
  const images = messages.flatMap(m => typeof m.content === 'string' ? [] : m.content.filter(p => p.type === 'image_url'));
  const system = messages[0]?.content;
  return messages[0]?.role === 'system' && typeof system === 'string' && images.length === 1 &&
    (method === 'H0-before' ? beforeSystem(system) : system === V41_PARTICIPANT_INSTRUCTIONS);
}

const SCENE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;
/** The fixed output reserve: below it the run stops before sending. It is at least the transport's own bounding threshold, so no call is ever sent with a shrunken cap. */
export const D_MIN_OUTPUT_RESERVE = 8192;

/** Shape checks that both the loader and a direct caller must pass. */
export function validateDPlan(plan: DPlan): void {
  const limits = plan?.limits;
  if (plan?.version !== 'v41_d_compare_v1' || plan.model !== D_MODEL || !Array.isArray(plan.scenes) || !plan.scenes.length ||
      !Number.isSafeInteger(plan.seed) || !limits || [limits.calls, limits.input, limits.output, limits.timeoutMs, limits.outputReserve]
        .some(n => !Number.isSafeInteger(n) || n < 1) || limits.outputReserve < D_MIN_OUTPUT_RESERVE || limits.output < limits.outputReserve) stop('plan_shape');
  const sources = plan.sources ?? {};
  if (typeof sources !== 'object' || Array.isArray(sources)) stop('plan_sources');
  for (const [key, src] of Object.entries(sources)) {
    if (!SCENE_ID.test(key) || typeof src?.path !== 'string' || !src.path.startsWith('/') || !/^[0-9a-f]{64}$/u.test(src.sha256) ||
        !(src.trialIndex === null || Number.isSafeInteger(src.trialIndex) && src.trialIndex >= 0) || typeof src.recordId !== 'string' ||
        !['restore_v41', 'scatter_v2'].includes(src.board) || src.boardSha256 !== undefined && !/^[0-9a-f]{64}$/u.test(src.boardSha256)) stop('plan_source:' + key);
  }
  const ids = new Set<string>();
  for (const s of plan.scenes) {
    // The id keys the requests and the frozen hashes, so it must be a plain string and unique.
    if (typeof s.id !== 'string' || !SCENE_ID.test(s.id)) stop('plan_scene_id');
    // A scene has its turns inline or cut from a source record, never both.
    const turnsOk = s.source === undefined ? Array.isArray(s.publicTurns) && s.publicTurns.length > 0 && s.cutoff === undefined
      : s.publicTurns === undefined && Object.hasOwn(sources, s.source) && Number.isSafeInteger(s.cutoff) && s.cutoff! >= 1;
    const bad = !turnsOk || ids.has(s.id) || !['p3', 'verify'].includes(s.group) || !Array.isArray(s.methods) || !s.methods.length ||
      s.methods.some(m => !['H0', 'H1', 'H2'].includes(m) && !(plan.h0Pair && m === 'H0-before')) || new Set(s.methods).size !== s.methods.length ||
      !Number.isSafeInteger(s.repeats) || s.repeats < 1 ||
      (s.group === 'verify' && (!plan.h0Pair && (s.methods.length !== 1 || s.methods[0] !== 'H0') || !Array.isArray(s.expectActions) ||
        !s.expectActions.every(a => typeof a === 'string'))) ||
      (s.failureStage !== undefined && (s.group !== 'verify' || !['recognition', 'evaluation', 'selection'].includes(s.failureStage)));
    if (bad) stop('plan_scene:' + s.id);
    ids.add(s.id);
  }
  if (plan.h0Pair) validateH0Pair(plan, plan.h0Pair);
}

export function loadDPlan(path: string, planSha256: string): DPlan {
  const bytes = readFileSync(path);
  if (sha256(bytes) !== planSha256) stop('plan_hash');
  const plan = JSON.parse(bytes.toString('utf8')) as DPlan;
  validateDPlan(plan);
  return plan;
}

type Board = { own: ObservationInput; observationMemo: ObservationMemo };
export type DSourceMaterial = { board: Board; events: unknown[]; boardSha256: string };
const pngSha256 = (board: Board) => sha256(Buffer.from(board.own.ownImage!.base64, 'base64'));

/** Older records: the layout is regenerated by the deterministic stimulus code and must equal the saved stimulus (as in the B real cases). */
function scatterBoard(record: any): Board {
  const trial = createTrialV2({ seed: record.seed, rotationMode: record.options.rotationMode, figureSelection: record.options.figureSelection });
  if (!isDeepStrictEqual(trialStimulusV2(trial), record.stimulus)) stop('stimulus');
  const model = modelView(trial);
  const own: ObservationInput = { ownAnchors: model.anchors, ownImage: { mimeType: model.mimeType, base64: model.png.toString('base64') } };
  // The records predate the observation memo; an empty memo keeps them from claiming one they never had.
  return { own, observationMemo: { observedAt: record.startedAt, figures: [] } };
}

/** Reads and checks each source record and restores its AI-side board. Frozen (live) runs need every board SHA-256 pinned. */
export function loadDSources(plan: DPlan, frozen = false) {
  const loaded = new Map<string, DSourceMaterial>();
  for (const [key, s] of Object.entries(plan.sources ?? {})) {
    const raw = readFileSync(s.path);
    if (sha256(raw) !== s.sha256) stop('source_hash:' + key);
    const data = JSON.parse(raw.toString('utf8'));
    const record = s.trialIndex === null ? data : data.trials?.[s.trialIndex]?.record;
    if (record?.recordId !== s.recordId) stop('record_id:' + key);
    const board = s.board === 'restore_v41' ? restoreBoard(record) : scatterBoard(record);
    const boardSha256 = pngSha256(board);
    if (s.boardSha256 === undefined ? frozen : s.boardSha256 !== boardSha256) stop('board_hash:' + key);
    loaded.set(key, { board, events: record.events, boardSha256 });
  }
  return loaded;
}

/** The board, the public turns through the cutoff, and (for the leak check) every later utterance of the record. */
export function sceneMaterial(scene: DScene, sources?: ReadonlyMap<string, DSourceMaterial>) {
  if (scene.source === undefined) {
    const board = mechanismBoard();
    return { board, publicTurns: scene.publicTurns!, boardSha256: pngSha256(board), later: [] as string[] };
  }
  const src = sources?.get(scene.source) ?? stop('source:' + scene.id);
  const publicTurns = publicPrefix(src.events, scene.cutoff!);
  const later = v26PublicTurns(v26Events(src.events), Number.MAX_SAFE_INTEGER).filter(t => t.turn > scene.cutoff!).map(t => t.text);
  return { board: src.board, publicTurns, boardSha256: src.boardSha256, later };
}

/** Rebuild the D request of one scene and method from the saved A/B/C replies. No network and no model call. */
export async function buildDRequest(scene: DScene, method: DMethod, sources?: ReadonlyMap<string, DSourceMaterial>,
  before?: Awaited<ReturnType<typeof loadBefore>>) {
  if (method === 'H0-before') stop('pair_required');
  const { board, publicTurns } = sceneMaterial(scene, sources);
  const image = board.own.ownImage!;
  const url = 'data:' + image.mimeType + ';base64,' + image.base64;
  let captured: readonly RequestMessage[] | undefined;
  const replayed: string[] = [];
  const ports: Pick<TrialTurnPorts, 'decideVisual' | 'generate'> & { v41HoldVariant?: V41HoldVariant } = {
    async decideVisual(request) {
      if (!request.stage) stop('stage_refused');
      const raw = scene.saved[request.stage];
      if (raw === undefined) stop('saved_missing:' + scene.id + ':' + request.stage);
      replayed.push(request.stage);
      return raw;
    },
    async generate({ messages }) { captured = messages; return 'mock'; },
    ...(method !== 'H0' && { v41HoldVariant: method }),
  };
  // A synthetic checkpoint requires one validated region per anchor. Older scatter records have no observation notes.
  // Record their absence explicitly. No synthetic descriptions, rotation memories or parts are inferred.
  const observationMemo = scene.workHistory !== undefined && !board.observationMemo.figures.length
    ? { observedAt: board.observationMemo.observedAt, figures: board.own.ownAnchors.map(({ id, bbox }) => ({
      id, region: bbox, holistic: [], analytic: { shapes: [], composition: '観察記録なし', relations: [] },
      unknowns: [], reobservations: [],
    })) } : board.observationMemo;
  const turns = harness('v41', D_MODEL, { own: board.own, observationMemo })(ports);
  const memory = structuredClone(scene.prior);
  const previous = scene.workHistory === undefined ? { prior: memory, previousAttention: scene.previousAttention } : {
    priorState: v41SceneState(D_MODEL, observationMemo, { memory, attention: scene.previousAttention,
      turn: [...publicTurns].reverse().find(t => t.speaker === 'ai')?.turn ?? 0, workHistory: scene.workHistory }),
  };
  const prepared = await turns.prepareTurn({ task, publicTurns, ...previous });
  const visual = prepared.visualDecision;
  if (!visual) stop('no_visual_decision');
  const { projection } = await turns.stages.generateStagedTurn(prepared, visual.selected, scene.strategy);
  if (!captured) stop('no_generation');
  visible('generation', captured, scene.id, url);
  if (!isDRequest(captured)) stop('stage_refused');
  const { execution } = projection;
  const { trace } = visual;
  if (!trace.selection) stop('stage_refused');
  // How each replayed stage ended, and what C chose and what was executed.
  // Read from the trace, not from what was replayed: a stage whose saved reply is missing is requested but never replayed.
  const stages = { recognition: trace.status, evaluation: trace.evaluation?.status ?? 'not_called', selection: trace.selection.status };
  const selectionHold = trace.selection.status === 'ok' && trace.selection.handling.some(h => h.action === 'hold');
  const context = prepared.generationContext;
  // The old D must accept the very same generation context and execution. No older decision code or adaptation.
  const beforeMessages = before?.capture(context, execution).messages;
  if (beforeMessages) {
    visible('generation', beforeMessages, scene.id, url);
    if (!isDRequest(beforeMessages, 'H0-before')) stop('stage_refused');
  }
  const offeredHold = 'candidates' in trace.selection && trace.selection.candidates?.handling.some(h =>
    h.gap === 'undetermined' && h.actions.includes('hold') && trace.selection.handling.some(c => c.id === h.id && c.action === 'hold'));
  const rows = directiveIssues(execution, context);
  const holds = execution.issues.filter(i => i.action.kind === 'hold');
  const arrival = execution.arrival?.kind === 'issue' ? execution.arrival : null;
  return { messages: captured, beforeMessages, replayed, actions: execution.issues.map(i => i.action.kind), root: execution.root.kind, stages,
    selectionHold, offeredHold,
    executedAiHold: [...holds, ...(arrival?.issue.action.kind === 'hold' ? [arrival.issue] : [])].some(i => i.action.kind === 'hold' && i.action.origin.kind === 'ai'),
    humanHold: [...holds, ...(arrival?.issue.action.kind === 'hold' ? [arrival.issue] : [])].some(i => i.action.kind === 'hold' && i.action.origin.kind === 'human'),
    holdRows: rows.flatMap((issue, index) => issue.action.kind === 'hold' ? [index] : []),
    arrivalHold: arrival?.issue.action.kind === 'hold' ? arrival.dependency : null };
}

/**
 * The request's fixed material as one value. A long material is sent as path-addressed fragments (splitTerraFixedMaterial), and
 * where a fragment ends depends on the text length, so two methods' fragments cannot be compared one by one. Rebuild the whole
 * material from its fragments in order (strings are joined, array slices concatenated), keep every other message as it is, and
 * let `edit` blank what a method may change. The rest of the request is compared byte for byte after the rebuild.
 */
function normalizedRequest(messages: readonly RequestMessage[], edit: (material: Record<string, unknown>) => void): string {
  const isFragment = (m: RequestMessage) => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('{"path"');
  let whole: Record<string, unknown> | null = null;
  const rows: unknown[] = [];
  for (const m of messages) {
    if (isFragment(m)) {
      const { path, material, startIndex, startOffset } = JSON.parse(m.content as string) as
        { path: (string | number)[]; material: unknown; startIndex?: number; startOffset?: number };
      if (whole === null) { whole = {}; rows.push({ role: 'system', fixedMaterial: true }); }
      let target = whole as Record<string | number, any>;
      for (let k = 0; k < path.length - 1; k++) target = target[path[k]] ??= typeof path[k + 1] === 'number' ? [] : {};
      const last = path[path.length - 1];
      if (startOffset !== undefined) target[last] = (target[last] ?? '') + (material as string);
      else if (startIndex !== undefined) target[last] = [...(target[last] ?? []), ...(material as unknown[])];
      else target[last] = material;
    } else if (typeof m.content === 'string' && m.content.startsWith('{')) {
      const part = JSON.parse(m.content);
      edit(part);
      rows.push({ ...m, content: JSON.stringify(part) });
    } else rows.push(m);
  }
  if (whole) edit(whole);
  return JSON.stringify({ rows, fixedMaterial: whole });
}

/** The same request with every issue-instruction text blanked: methods may differ only there. */
export function withoutIssueInstructions(messages: readonly RequestMessage[]) {
  return normalizedRequest(messages, part => {
    if (Array.isArray(part.論点への指示)) part.論点への指示 = part.論点への指示.map((row: object) => ({ ...row, 指示: '' }));
  });
}

/**
 * The same request with only the hold rows' instruction text blanked. Methods may differ there and nowhere else: every other
 * row, field and message must be identical. A material split into fragments is compared after it is put back together.
 */
export function withoutHoldInstructions(messages: readonly RequestMessage[], hold: { holdRows: readonly number[]; arrivalHold: 'arrival' | 'independent' | null }) {
  const blank = (row: object) => ({ ...row, 指示: '' });
  return normalizedRequest(messages, part => {
    if (Array.isArray(part.論点への指示)) part.論点への指示 = part.論点への指示.map((row: object, i: number) => hold.holdRows.includes(i) ? blank(row) : row);
    if (hold.arrivalHold === 'arrival' && Array.isArray(part.着地後に扱う論点への指示)) part.着地後に扱う論点への指示 = part.着地後に扱う論点への指示.map(blank);
    if (hold.arrivalHold === 'independent' && Array.isArray(part.独立に扱う論点への指示)) part.独立に扱う論点への指示 = part.独立に扱う論点への指示.map(blank);
  });
}

type Job = { scene: DScene; method: DMethod; repeat: number };
const textOf = (messages: readonly RequestMessage[]) => messages.flatMap(m => typeof m.content === 'string' ? [m.content]
  : m.content.flatMap(p => p.type === 'text' ? [p.text] : [])).join('\n');

/**
 * What must never reach D: a later utterance of the record, the scene or source names, the method names, a record ID or path,
 * and expectations or scoring. The image is checked separately (exactly the AI's own). Text only; the PNG's base64 is not text.
 */
export function leakFindings(messages: readonly RequestMessage[], scene: DScene, plan: DPlan, later: readonly string[], prefix: readonly string[]): string[] {
  const wire = textOf(messages);
  const found: string[] = [];
  const src = scene.source === undefined ? undefined : plan.sources![scene.source];
  // A later utterance counts only when it is not also said before the cutoff (a repeated "うん" is not a leak).
  if (later.some(t => t.length >= 6 && wire.includes(t) && !prefix.some(p => p.includes(t)))) found.push('later_utterance');
  if (wire.includes(scene.id)) found.push('scene_id');
  if (scene.source !== undefined && wire.includes(scene.source) && scene.source.length > 3) found.push('source_key');
  if (/(?<![A-Za-z0-9])H[012](?![A-Za-z0-9])/u.test(wire)) found.push('method_name');
  if (src && (wire.includes(src.recordId) || wire.includes(src.path))) found.push('record_reference');
  if (/expectActions|"scoring"|"gold"|"expected"|採点|正解の対応|正解対応/u.test(wire)) found.push('expectation_or_scoring');
  if (scene.expectActions?.length && wire.includes(JSON.stringify(scene.expectActions))) found.push('expect_actions');
  return found;
}

export async function prepareDPlan(plan: DPlan, frozen = false) {
  validateDPlan(plan);
  const sources = loadDSources(plan, frozen || !!plan.h0Pair);
  const controls = plan.h0Pair ? checkH0Sources(plan, loadDPlan(join(dPrivateRoot, 'plan-live-2.json'), H0_PREVIOUS_PLAN), sources) : undefined;
  const before = plan.h0Pair ? await loadBefore() : undefined;
  const jobs: Job[] = [];
  const offset = plan.h0Pair?.phase === 'more' ? 3 : 0;
  for (let repeat = 1; repeat <= Math.max(...plan.scenes.map(s => s.repeats)); repeat++)
    for (const scene of plan.scenes) if (repeat <= scene.repeats) for (const method of scene.methods) jobs.push({ scene, method, repeat: repeat + offset });
  if (jobs.length > plan.limits.calls) stop('plan_budget');
  const requests = new Map<string, { messages: readonly RequestMessage[]; sha256: string; chars: number; textChars: number; imageChars: number;
    boardSha256: string; actions: string[]; root: string }>();
  for (const scene of plan.scenes) {
    const built: Record<string, Awaited<ReturnType<typeof buildDRequest>>> = {};
    const material = sceneMaterial(scene, sources);
    const shared = before && await buildDRequest(scene, 'H0', sources, before);
    for (const method of scene.methods) {
      const row = built[method] = shared
        ? method === 'H0-before' ? { ...shared, messages: shared.beforeMessages! } : shared
        : await buildDRequest(scene, method, sources);
      const leaks = leakFindings(row.messages, scene, plan, material.later, material.publicTurns.map(t => t.text));
      if (leaks.length) stop('leak:' + scene.id + ':' + method + ':' + leaks.join(','));
      // Every replayed stage must have completed, unless the scene says that stage is meant to fail. A missing or unusable saved reply is not a normal scene.
      for (const stage of ['recognition', 'evaluation', 'selection'] as const) {
        const status = row.stages[stage];
        if (stage === scene.failureStage ? status === 'ok' : status !== 'ok' && status !== 'not_called') stop('stage_' + (stage === scene.failureStage ? 'not_failed:' : 'failed:') + scene.id + ':' + stage);
      }
      const sha = requestSha256(row.messages);
      if (method === 'H0-before' && scene.group === 'verify' && controls?.get(scene.id) !== sha) stop('control_hash:' + scene.id);
      const pinned = scene.requestSha256?.[method];
      if (pinned === undefined ? frozen : pinned !== sha) stop('request_hash:' + scene.id + ':' + method);
      const textChars = textOf(row.messages).length, chars = JSON.stringify(row.messages).length;
      const imageChars = row.messages.flatMap(m => typeof m.content === 'string' ? [] : m.content.flatMap(p => p.type === 'image_url' ? [p.image_url.url.length] : []))
        .reduce((a, b) => a + b, 0);
      requests.set(requestKey(scene.id, method), { messages: row.messages, sha256: sha, chars, textChars, imageChars,
        boardSha256: material.boardSha256, actions: row.actions, root: row.root });
    }
    const [first, ...rest] = scene.methods.map(m => built[m]);
    if (before) {
      const adjusted = updateBefore(first.messages, before.revisit, scene.group);
      if (JSON.stringify(adjusted) !== JSON.stringify(built.H0.messages)) stop('pair_material:' + scene.id);
      if (scene.group === 'p3' && (!first.offeredHold || first.actions.length !== 1 || first.root !== 'stay' ||
          Object.values(first.stages).some(status => status !== 'ok'))) stop('pair_hold:' + scene.id);
      if (scene.group === 'verify' && first.root !== 'revisit') stop('pair_revisit:' + scene.id);
    } else if (rest.some(r => withoutHoldInstructions(r.messages, r) !== withoutHoldInstructions(first.messages, first) ||
        JSON.stringify(r.actions) !== JSON.stringify(first.actions))) stop('methods_differ:' + scene.id);
    if (scene.group === 'p3') {
      // A P3 comparison is about the AI's own hold that C chose and that was executed. A partner-requested hold is not one.
      if (!first.actions.includes('hold') || !first.selectionHold || !first.executedAiHold) stop('not_hold:' + scene.id);
      if (first.humanHold) stop('human_hold:' + scene.id);
    } else if (JSON.stringify(first.actions) !== JSON.stringify(scene.expectActions)) stop('unexpected_action:' + scene.id);
  }
  return { jobs, requests, frozen, sources };
}

const requestKey = (id: string, method: DMethod) => JSON.stringify([id, method]);

/**
 * An estimate of the input tokens for the planned calls, for the parent to check against the limit before freezing. It is not a
 * measurement: Japanese text is counted between 0.5 and 1 token per character, and each image at a flat IMAGE_TOKENS. The real
 * count comes from the response usage.
 */
export const IMAGE_TOKENS = 1500;
export function estimateInput(prepared: Awaited<ReturnType<typeof prepareDPlan>>) {
  const rows = prepared.jobs.map(j => prepared.requests.get(requestKey(j.scene.id, j.method))!);
  const text = rows.reduce((a, r) => a + r.textChars, 0);
  const longest = Math.max(...rows.map(r => r.textChars));
  return { calls: rows.length, textChars: text, longestTextChars: longest, imageTokens: IMAGE_TOKENS,
    tokensLow: Math.ceil(text / 2) + rows.length * IMAGE_TOKENS, tokensHigh: text + rows.length * IMAGE_TOKENS };
}

type Log = (file: string, row: unknown) => void;
type Send = (messages: readonly RequestMessage[]) => Promise<{ text: string; model: string; finishReason: string | null;
  usage: { inputTokens: number | null; outputTokens: number | null }; serviceTier: { requested: 'fast' | null; served: string | null } }>;

function shuffle<T>(rows: readonly T[], seed: number) {
  let state = seed >>> 0;
  const next = () => { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const rest = [...rows];
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  return rest;
}

/** The researcher's table hides the method and the order. The key goes to a separate file. */
/** The public speech of a raw reply, separated the way a real turn separates it (private lines removed). */
export function publicSpeech(raw: string): string {
  return readTrialGeneration(raw, [], [], true, true, true, true).text;
}

export function blindedTable(results: readonly { job: Job; text: string }[], seed: number, turnsOf: (scene: DScene) => readonly PublicTurn[] = scene => scene.publicTurns!) {
  const rows = shuffle(results.filter(r => r.job.scene.group === 'p3'), seed).map((r, i) => ({ label: 'R' + String(i + 1).padStart(2, '0'), ...r }));
  const context = (job: Job) => turnsOf(job.scene).slice(-3).map(t => `- ${t.speaker === 'human' ? '相手' : '自分'}：${t.text}`).join('\n');
  const table = '# 発話の比較（方式は伏せてあります）\n\n' + rows.map(r =>
    `## ${r.label}\n\n${context(r.job)}\n\n発話：${publicSpeech(r.text).trim() || '（公開発話なし）'}\n`).join('\n');
  const key = rows.map(r => ({ label: r.label, scene: r.job.scene.id, method: r.job.method, repeat: r.job.repeat }));
  return { table, key };
}

export async function runDCompare(options: { plan: DPlan; prepared: Awaited<ReturnType<typeof prepareDPlan>>; send: Send; log: Log;
  budget: { calls: () => number; input: () => number; output: () => number; unknown: () => number }; }) {
  const { plan, prepared, send, log, budget } = options;
  const { limits } = plan;
  const results: { job: Job; text: string }[] = [];
  for (const job of prepared.jobs) {
    if (budget.calls() >= limits.calls) stop('call_budget');
    // The output reserve is one fixed value for the whole run. Below it nothing is sent, so no call ever gets a smaller cap.
    if (limits.output - budget.output() < limits.outputReserve) stop('output_budget_next');
    const request = prepared.requests.get(requestKey(job.scene.id, job.method))!;
    // The request is exactly the frozen one. A failure ends the run: nothing is ever sent a second time.
    if (!isDRequest(request.messages, job.method)) stop('stage_refused');
    // What is about to be sent must be the request that was frozen for this scene and method.
    if (requestSha256(request.messages) !== request.sha256 ||
        prepared.frozen && job.scene.requestSha256?.[job.method] !== request.sha256) stop('request_hash:' + job.scene.id + ':' + job.method);
    const started = Date.now();
    const reply = await send(request.messages);
    log('results.jsonl', { scene: job.scene.id, group: job.scene.group, method: job.method, repeat: job.repeat, requestSha256: request.sha256,
      elapsedMs: Date.now() - started, model: reply.model, finishReason: reply.finishReason, usage: reply.usage, text: reply.text,
      ...(plan.h0Pair && { serviceTier: reply.serviceTier }),
      publicText: publicSpeech(reply.text), actions: request.actions, root: request.root });
    // Check this response now, the last one included: an unknown usage, a cut-off reply or an overshoot ends the run as incomplete.
    if (reply.usage.inputTokens === null || reply.usage.outputTokens === null || budget.unknown() > 0) stop('unknown_usage');
    if (reply.finishReason === 'length') stop('finish_length');
    if (plan.h0Pair && (reply.model !== plan.model || reply.finishReason !== 'stop' ||
        reply.serviceTier.requested !== 'fast' || reply.serviceTier.served !== 'fast')) stop('pair_reply');
    if (budget.input() > limits.input || budget.output() > limits.output) stop('over_budget');
    results.push({ job, text: reply.text });
  }
  return results;
}

/** A mock proxy for the dry run. It never leaves the process and returns a fixed text per call. */
export function mockProxy(model = D_MODEL): ValidationProxy {
  let n = 0;
  return { async participantUsagePolicyV3() { return { schemaVersion: 'participant_model_pin_v3', terraModelId: model }; },
    async participantUsageGeneration(payload) {
      const chars = JSON.stringify((payload as { messages: unknown }).messages).length;
      return { status: 200, data: { model, choices: [{ message: { content: `（模擬応答 ${++n}）` }, finish_reason: 'stop' }],
        usage: { prompt_tokens: Math.ceil(chars / 2), completion_tokens: 12 }, serviceTier: { requested: 'fast', served: 'fast' } } };
    } };
}

/** Match the initial run by mode, model, tree and exact request hashes, and recalculate the predeclared trigger. */
function initialRows(options: { privateRoot: string; firstDirectory?: string; mode: 'dry-run' | 'live'; tree?: string; plan: DPlan },
  hashes: ReadonlyMap<string, string>): H0Result[] {
  const { plan, mode, firstDirectory } = options;
  if (plan.h0Pair?.phase !== 'more') {
    if (firstDirectory !== undefined) stop('unexpected_first');
    return [];
  }
  if (!firstDirectory || !/^d-(?:live|dry)-\d{8}-\d{6}$/u.test(firstDirectory)) stop('first_required');
  const root = join(options.privateRoot, firstDirectory);
  const summary = JSON.parse(readFileSync(join(root, 'summary.json'), 'utf8'));
  if (summary.status !== 'complete' || summary.mode !== mode || summary.phase !== 'first' || summary.model !== plan.model ||
      summary.limits.timeoutMs !== plan.limits.timeoutMs || summary.tree !== options.tree || summary.calls !== 24) stop('first_run');
  const prior = readFileSync(join(root, 'results.jsonl'), 'utf8').trim().split('\n').map(line => {
    const row = JSON.parse(line);
    if (row.model !== plan.model || row.finishReason !== 'stop' || row.serviceTier?.served !== 'fast' ||
        row.serviceTier?.requested !== 'fast' || row.publicText !== publicSpeech(row.text)) stop('first_reply');
    return row as H0Result;
  });
  if (!measureH0(h0Pairs(prior, hashes, 3)).addTwoPairsPerScene) stop('extension_not_needed');
  return prior;
}

/** One run into a new private directory. mode=dry-run uses the mock proxy; mode=live additionally needs the clean reviewed tree. */
export async function executeDCompare(options: { mode: 'dry-run' | 'live'; plan: DPlan; planPath: string; planSha256: string;
  privateRoot: string; directory: string; tree?: string; proxy?: ValidationProxy; firstDirectory?: string }) {
  const { mode, plan, privateRoot, directory } = options;
  // The plan that runs is the file whose hash was approved, whoever calls this.
  const approved = loadDPlan(options.planPath, options.planSha256);
  if (JSON.stringify(approved) !== JSON.stringify(plan)) stop('plan_mismatch');
  if (mode === 'live') {
    if (!options.tree || execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() !== options.tree ||
        execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) stop('tree');
  }
  const prepared = await prepareDPlan(plan, mode === 'live');
  const hashes = new Map([...prepared.requests].map(([k, r]) => [k, r.sha256]));
  const prior = initialRows(options, hashes);
  const pairedRun = plan.h0Pair ? { ...plan.h0Pair, seed: plan.seed, tree: options.tree, firstDirectory: options.firstDirectory,
    ...(mode === 'live' && { commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() }) } : undefined;
  mkdirSync(privateRoot, { recursive: true, mode: 0o700 });
  if (realpathSync(privateRoot) !== privateRoot) stop('private_directory');
  const root = join(privateRoot, directory);
  mkdirSync(root, { mode: 0o700 });
  for (const file of ['usage.jsonl', 'requests.jsonl', 'results.jsonl', 'summary.json'])
    writeFileSync(join(root, file), '', { flag: 'wx', mode: 0o600 });
  const log: Log = (file, row) => appendFileSync(join(root, file), JSON.stringify(row) + '\n', { mode: 0o600, flush: true });
  log('requests.jsonl', { mode, plan: { path: options.planPath, sha256: options.planSha256 }, limits: plan.limits, price: D_PRICE, fixedOutputReserve: plan.limits.outputReserve,
    pairedRun,
    jobs: prepared.jobs.map(j => ({ scene: j.scene.id, method: j.method, repeat: j.repeat,
      requestSha256: prepared.requests.get(requestKey(j.scene.id, j.method))!.sha256,
      boardSha256: prepared.requests.get(requestKey(j.scene.id, j.method))!.boardSha256 })), estimate: estimateInput(prepared) });
  const remote = mode === 'live' ? await openRemoteValidationProxy(root)
    : { proxy: options.proxy ?? mockProxy(), model: D_MODEL, dispose: async () => {} };
  let ledger: ReturnType<typeof createValidationTransport> | undefined;
  const started = Date.now();
  const write = (status: string, extra: object = {}) => writeFileSync(join(root, 'summary.json'),
    JSON.stringify({ status, mode, model: remote.model, price: D_PRICE, limits: plan.limits, elapsedMs: Date.now() - started,
      calls: ledger?.calls ?? 0, usage: ledger?.usage ?? null,
      ...pairedRun, ...extra }, null, 2) + '\n', { mode: 0o600 });
  try {
    if (remote.model !== plan.model) stop('model');
    ledger = createValidationTransport({ proxy: remote.proxy, expectedModel: remote.model, maxCalls: plan.limits.calls,
      tokenLimits: { input: plan.limits.input, output: plan.limits.output }, record: row => log('usage.jsonl', row) });
    const api = ledger;
    const send: Send = async messages => {
      // The transport sends one call per request and keeps a failed request from being sent again.
      const { stage: _stage, ...options } = v41CallOptions('generation', plan.limits.timeoutMs);
      const reply = await api.complete({ messages }, options);
      if (reply.serviceTier.requested !== 'fast') stop('tier_mismatch');
      return reply;
    };
    const results = await runDCompare({ plan, prepared, send, log, budget: { calls: () => api.calls,
      input: () => api.usage.inputTokens, output: () => api.usage.outputTokens, unknown: () => api.usage.unknownUsage } });
    // A response that is missing from the books never ends as a complete run. (The transport's own stopped flag also marks an
    // ordinary budget reached on the last call, so it is not used here; the per-response checks above cover the overshoot.)
    if (api.usage.unknownUsage) stop('unknown_usage');
    const saveTable = ({ table, key }: { table: string; key: unknown }) => {
      writeFileSync(join(root, 'researcher-table.md'), table, { flag: 'wx', mode: 0o600 });
      writeFileSync(join(root, 'key.json'), JSON.stringify(key, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    };
    const turnsOf = (scene: DScene) => sceneMaterial(scene, prepared.sources).publicTurns;
    if (!plan.h0Pair) saveTable(blindedTable(results, plan.seed, turnsOf));
    else if (plan.h0Pair.phase !== 'checks') {
      const rows = results.map(({ job, text }) => ({ scene: job.scene.id, method: job.method, repeat: job.repeat,
        publicText: publicSpeech(text), requestSha256: hashes.get(requestKey(job.scene.id, job.method))! }));
      const pairs = h0Pairs([...prior, ...rows], hashes, prior.length ? 5 : 3);
      saveTable(blindH0(pairs, id => turnsOf(plan.scenes.find(s => s.id === id)!)));
      writeFileSync(join(root, 'metrics.json'), JSON.stringify({ mode, ...measureH0(pairs) }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
    write('complete', { jobs: prepared.jobs.length });
    return { status: 'complete' as const, calls: api.calls, usage: api.usage, root };
  } catch (error) {
    const code = error instanceof ValidationTransportError ? error.code : 'runtime_or_binding';
    write('stopped', { code });
    process.exitCode = 1;
    return { status: 'stopped' as const, code, calls: ledger?.calls ?? 0, usage: ledger?.usage ?? null, root };
  } finally { await remote.dispose(); }
}

async function main(args: string[]) {
  const sha = (v: string | undefined) => v && /^[0-9a-f]{64}$/u.test(v) ? v : stop('explicit_mode');
  if (args.length === 3 && args[0] === '--plan') {
    const plan = loadDPlan(args[1], sha(args[2]));
    const prepared = await prepareDPlan(plan);
    console.log(JSON.stringify({ limits: plan.limits, calls: prepared.jobs.length, estimate: estimateInput(prepared),
      boards: Object.fromEntries([...prepared.sources].map(([k, v]) => [k, v.boardSha256])),
      requests: [...prepared.requests].map(([k, r]) => ({ k, chars: r.chars, textChars: r.textChars, requestSha256: r.sha256,
        boardSha256: r.boardSha256, actions: r.actions, root: r.root })) }));
    return;
  }
  const firstDirectory = args.at(-2) === '--first' ? args.at(-1) : undefined;
  if (firstDirectory !== undefined) args = args.slice(0, -2);
  if (args.length === 5 && args[0] === '--dry-run' && /^d-dry-\d{8}-\d{6}$/u.test(args[1]) && args[2] === '--plan') {
    const plan = loadDPlan(args[3], sha(args[4]));
    console.log(JSON.stringify(await executeDCompare({ mode: 'dry-run', plan, planPath: args[3], planSha256: args[4], privateRoot: outputRoot(plan), directory: args[1], firstDirectory })));
    return;
  }
  const [mode, directory, treeFlag, tree, planFlag, planPath, planSha256] = args;
  if (args.length !== 7 || mode !== '--execute-live' || !/^d-live-\d{8}-\d{6}$/u.test(directory) || treeFlag !== '--tree' ||
      !/^[0-9a-f]{40}$/u.test(tree) || planFlag !== '--plan') stop('explicit_mode');
  const plan = loadDPlan(planPath, sha(planSha256));
  console.log(JSON.stringify(await executeDCompare({ mode: 'live', plan, planPath, planSha256, privateRoot: outputRoot(plan), directory, tree, firstDirectory })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof ValidationTransportError ? error.code : error instanceof Error ? error.message : 'runtime_or_binding');
    process.exitCode = 1;
  });
}
