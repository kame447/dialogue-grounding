// D-only comparison runner for v41: utterance generation alone, with A/B/C replayed from saved responses.
// It compares the hold (P3) instruction methods H0 (provisional default), H1 (function only) and H2 (function plus varied
// examples), and runs D-only verification scenes (P1/P2/P4/P5/gather/human-led) through the same path.
// Nothing here is connected to production. Only the dry run on a mock proxy is approved; live execution needs the parent's order.
//
// node dialogue-model/runtime/diagnostics/v41-validation/d-compare.ts --plan <plan.json> <sha256>
// node dialogue-model/runtime/diagnostics/v41-validation/d-compare.ts --dry-run d-dry-YYYYMMDD-HHMMSS --plan <plan.json> <sha256>
// node dialogue-model/runtime/diagnostics/v41-validation/d-compare.ts --execute-live d-live-YYYYMMDD-HHMMSS --tree <tree> --plan <plan.json> <sha256>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Attention } from '../../jev-strategy-trial/attention.ts';
import type { TrialMemory } from '../../jev-strategy-trial/memory.ts';
import { directiveIssues, readTrialGeneration } from '../../jev-strategy-trial/generation.ts';
import type { TrialTurnPorts } from '../../jev-strategy-trial/turn.ts';
import { V41_PARTICIPANT_INSTRUCTIONS, type V41HoldVariant } from '../../jev-strategy-trial/v41-instructions.ts';
import type { RequestMessage, PublicTurn } from '../../v26/contract.ts';
import { mechanismBoard } from '../v40-vision-validation/cases.ts';
import { createValidationTransport, openRemoteValidationProxy, ValidationTransportError, type ValidationProxy } from '../v40-vision-validation/transport.ts';
import { v41CallOptions, visible } from './pair.ts';
import { harness, task } from './runtime.ts';

export type DMethod = 'H0' | V41HoldVariant;
export type DScene = {
  id: string;
  /** p3: compared across methods and shown to the researcher blind. verify: D-only behaviour scene, H0 only. */
  group: 'p3' | 'verify';
  methods: DMethod[];
  /** bypass-enabled executes C's choice as saved. repair-first applies the condition manipulation. */
  strategy: 'bypass-enabled' | 'repair-first';
  repeats: number;
  publicTurns: PublicTurn[];
  previousAttention: Attention | null;
  prior: TrialMemory;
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
export type DPlan = { version: 'v41_d_compare_v1'; model: string; limits: DLimits; seed: number; scenes: DScene[] };
export const D_MODEL = 'gpt-6.1-terra';
/** No verifiable unit price for the pinned Terra model is recorded in this repository. */
export const D_PRICE = 'unknown';
export const dPrivateRoot = join(homedir(), 'Research/dialogue-grounding/private-runs/v41-d-generation-20261219/runs');

function stop(code: string): never { throw new ValidationTransportError(code); }
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
export const requestSha256 = (messages: readonly unknown[]) => sha256(JSON.stringify(messages));

/** Only D may be sent: D's fixed common instruction first, and exactly the AI's own image. */
export function isDRequest(messages: readonly RequestMessage[]): boolean {
  const images = messages.flatMap(m => typeof m.content === 'string' ? [] : m.content.filter(p => p.type === 'image_url'));
  return messages[0]?.role === 'system' && messages[0].content === V41_PARTICIPANT_INSTRUCTIONS && images.length === 1;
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
  const ids = new Set<string>();
  for (const s of plan.scenes) {
    // The id keys the requests and the frozen hashes, so it must be a plain string and unique.
    if (typeof s.id !== 'string' || !SCENE_ID.test(s.id)) stop('plan_scene_id');
    const bad = ids.has(s.id) || !['p3', 'verify'].includes(s.group) || !Array.isArray(s.methods) || !s.methods.length ||
      s.methods.some(m => !['H0', 'H1', 'H2'].includes(m)) || new Set(s.methods).size !== s.methods.length ||
      !Number.isSafeInteger(s.repeats) || s.repeats < 1 ||
      (s.group === 'verify' && (s.methods.length !== 1 || s.methods[0] !== 'H0' || !Array.isArray(s.expectActions) ||
        !s.expectActions.every(a => typeof a === 'string'))) ||
      (s.failureStage !== undefined && (s.group !== 'verify' || !['recognition', 'evaluation', 'selection'].includes(s.failureStage)));
    if (bad) stop('plan_scene:' + s.id);
    ids.add(s.id);
  }
}

export function loadDPlan(path: string, planSha256: string): DPlan {
  const bytes = readFileSync(path);
  if (sha256(bytes) !== planSha256) stop('plan_hash');
  const plan = JSON.parse(bytes.toString('utf8')) as DPlan;
  validateDPlan(plan);
  return plan;
}

/** Rebuild the D request of one scene and method from the saved A/B/C replies. No network and no model call. */
export async function buildDRequest(scene: DScene, method: DMethod) {
  const board = mechanismBoard();
  const image = board.own.ownImage!;
  const url = 'data:' + image.mimeType + ';base64,' + image.base64;
  let captured: readonly RequestMessage[] | undefined;
  const replayed: string[] = [];
  const ports: Pick<TrialTurnPorts, 'decideVisual' | 'generate'> & { v41HoldVariant?: V41HoldVariant } = {
    async decideVisual(request) {
      const raw = scene.saved[request.stage as keyof DScene['saved']];
      if (raw === undefined) stop('saved_missing:' + scene.id + ':' + request.stage);
      replayed.push(request.stage);
      return raw;
    },
    async generate({ messages }) { captured = messages; return 'mock'; },
    ...(method !== 'H0' && { v41HoldVariant: method }),
  };
  const turns = harness('v41', D_MODEL, board)(ports);
  const prepared = await turns.prepareTurn({ task, publicTurns: scene.publicTurns, prior: structuredClone(scene.prior),
    previousAttention: scene.previousAttention });
  const visual = prepared.visualDecision;
  if (!visual) stop('no_visual_decision');
  const { projection } = await turns.stages.generateStagedTurn(prepared, visual.selected, scene.strategy);
  if (!captured) stop('no_generation');
  visible('generation', captured, scene.id, url);
  if (!isDRequest(captured)) stop('stage_refused');
  const { execution } = projection;
  const { trace } = visual;
  // How each replayed stage ended, and what C chose and what was executed.
  // Read from the trace, not from what was replayed: a stage whose saved reply is missing is requested but never replayed.
  const stages = { recognition: trace.status, evaluation: trace.evaluation?.status ?? 'not_called', selection: trace.selection.status };
  const selectionHold = trace.selection.status === 'ok' && trace.selection.handling.some(h => h.action === 'hold');
  const context = prepared.generationContext;
  const rows = directiveIssues(execution, context);
  const holds = execution.issues.filter(i => i.action.kind === 'hold');
  const arrival = execution.arrival?.kind === 'issue' ? execution.arrival : null;
  return { messages: captured, replayed, actions: execution.issues.map(i => i.action.kind), root: execution.root.kind, stages, selectionHold,
    executedAiHold: [...holds, ...(arrival?.issue.action.kind === 'hold' ? [arrival.issue] : [])].some(i => i.action.kind === 'hold' && i.action.origin.kind === 'ai'),
    humanHold: [...holds, ...(arrival?.issue.action.kind === 'hold' ? [arrival.issue] : [])].some(i => i.action.kind === 'hold' && i.action.origin.kind === 'human'),
    holdRows: rows.flatMap((issue, index) => issue.action.kind === 'hold' ? [index] : []),
    arrivalHold: arrival?.issue.action.kind === 'hold' ? arrival.dependency : null };
}

/** The same request with every issue-instruction text blanked: methods may differ only there. */
export function withoutIssueInstructions(messages: readonly RequestMessage[]) {
  return JSON.stringify(messages.map(m => {
    if (typeof m.content !== 'string' || !m.content.startsWith('{')) return m;
    const part = JSON.parse(m.content);
    if (Array.isArray(part.論点への指示)) part.論点への指示 = part.論点への指示.map((row: object) => ({ ...row, 指示: '' }));
    return { ...m, content: JSON.stringify(part) };
  }));
}

/**
 * The same request with only the hold rows' instruction text blanked. Methods may differ there and nowhere else: every other
 * row, field and message must be identical.
 */
export function withoutHoldInstructions(messages: readonly RequestMessage[], hold: { holdRows: readonly number[]; arrivalHold: 'arrival' | 'independent' | null }) {
  const blank = (row: object) => ({ ...row, 指示: '' });
  return JSON.stringify(messages.map(m => {
    if (typeof m.content !== 'string' || !m.content.startsWith('{')) return m;
    const part = JSON.parse(m.content);
    if (Array.isArray(part.論点への指示)) part.論点への指示 = part.論点への指示.map((row: object, i: number) => hold.holdRows.includes(i) ? blank(row) : row);
    if (hold.arrivalHold === 'arrival' && Array.isArray(part.着地後に扱う論点への指示)) part.着地後に扱う論点への指示 = part.着地後に扱う論点への指示.map(blank);
    if (hold.arrivalHold === 'independent' && Array.isArray(part.独立に扱う論点への指示)) part.独立に扱う論点への指示 = part.独立に扱う論点への指示.map(blank);
    return { ...m, content: JSON.stringify(part) };
  }));
}

type Job = { scene: DScene; method: DMethod; repeat: number };
export async function prepareDPlan(plan: DPlan, frozen = false) {
  validateDPlan(plan);
  const jobs: Job[] = [];
  for (let repeat = 1; repeat <= Math.max(...plan.scenes.map(s => s.repeats)); repeat++)
    for (const scene of plan.scenes) if (repeat <= scene.repeats) for (const method of scene.methods) jobs.push({ scene, method, repeat });
  if (jobs.length > plan.limits.calls) stop('plan_budget');
  const requests = new Map<string, { messages: readonly RequestMessage[]; sha256: string; chars: number; actions: string[]; root: string }>();
  for (const scene of plan.scenes) {
    const built: Record<string, Awaited<ReturnType<typeof buildDRequest>>> = {};
    for (const method of scene.methods) {
      const row = built[method] = await buildDRequest(scene, method);
      // Every replayed stage must have completed, unless the scene says that stage is meant to fail. A missing or unusable saved reply is not a normal scene.
      for (const stage of ['recognition', 'evaluation', 'selection'] as const) {
        const status = row.stages[stage];
        if (stage === scene.failureStage ? status === 'ok' : status !== 'ok' && status !== 'not_called') stop('stage_' + (stage === scene.failureStage ? 'not_failed:' : 'failed:') + scene.id + ':' + stage);
      }
      const sha = requestSha256(row.messages);
      const pinned = scene.requestSha256?.[method];
      if (pinned === undefined ? frozen : pinned !== sha) stop('request_hash:' + scene.id + ':' + method);
      requests.set(requestKey(scene.id, method), { messages: row.messages, sha256: sha, chars: JSON.stringify(row.messages).length,
        actions: row.actions, root: row.root });
    }
    const [first, ...rest] = scene.methods.map(m => built[m]);
    // Same dialogue, same replayed A/B/C, same executed plan; only the hold rows' instruction text may differ.
    if (rest.some(r => withoutHoldInstructions(r.messages, r) !== withoutHoldInstructions(first.messages, first) ||
        JSON.stringify(r.actions) !== JSON.stringify(first.actions))) stop('methods_differ:' + scene.id);
    if (scene.group === 'p3') {
      // A P3 comparison is about the AI's own hold that C chose and that was executed. A partner-requested hold is not one.
      if (!first.actions.includes('hold') || !first.selectionHold || !first.executedAiHold) stop('not_hold:' + scene.id);
      if (first.humanHold) stop('human_hold:' + scene.id);
    } else if (JSON.stringify(first.actions) !== JSON.stringify(scene.expectActions)) stop('unexpected_action:' + scene.id);
  }
  return { jobs, requests, frozen };
}

const requestKey = (id: string, method: DMethod) => JSON.stringify([id, method]);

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

export function blindedTable(results: readonly { job: Job; text: string }[], seed: number) {
  const rows = shuffle(results.filter(r => r.job.scene.group === 'p3'), seed).map((r, i) => ({ label: 'R' + String(i + 1).padStart(2, '0'), ...r }));
  const context = (job: Job) => job.scene.publicTurns.slice(-3).map(t => `- ${t.speaker === 'human' ? '相手' : '自分'}：${t.text}`).join('\n');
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
    if (!isDRequest(request.messages)) stop('stage_refused');
    // What is about to be sent must be the request that was frozen for this scene and method.
    if (requestSha256(request.messages) !== request.sha256 ||
        prepared.frozen && job.scene.requestSha256?.[job.method] !== request.sha256) stop('request_hash:' + job.scene.id + ':' + job.method);
    const started = Date.now();
    const reply = await send(request.messages);
    log('results.jsonl', { scene: job.scene.id, group: job.scene.group, method: job.method, repeat: job.repeat, requestSha256: request.sha256,
      elapsedMs: Date.now() - started, model: reply.model, finishReason: reply.finishReason, usage: reply.usage, text: reply.text,
      publicText: publicSpeech(reply.text), actions: request.actions, root: request.root });
    // Check this response now, the last one included: an unknown usage, a cut-off reply or an overshoot ends the run as incomplete.
    if (reply.usage.inputTokens === null || reply.usage.outputTokens === null || budget.unknown() > 0) stop('unknown_usage');
    if (reply.finishReason === 'length') stop('finish_length');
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

/** One run into a new private directory. mode=dry-run uses the mock proxy; mode=live additionally needs the clean reviewed tree. */
export async function executeDCompare(options: { mode: 'dry-run' | 'live'; plan: DPlan; planPath: string; planSha256: string;
  privateRoot: string; directory: string; tree?: string; proxy?: ValidationProxy }) {
  const { mode, plan, privateRoot, directory } = options;
  // The plan that runs is the file whose hash was approved, whoever calls this.
  const approved = loadDPlan(options.planPath, options.planSha256);
  if (JSON.stringify(approved) !== JSON.stringify(plan)) stop('plan_mismatch');
  if (mode === 'live') {
    if (!options.tree || execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() !== options.tree ||
        execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) stop('tree');
  }
  const prepared = await prepareDPlan(plan, mode === 'live');
  mkdirSync(privateRoot, { recursive: true, mode: 0o700 });
  if (realpathSync(privateRoot) !== privateRoot) stop('private_directory');
  const root = join(privateRoot, directory);
  mkdirSync(root, { mode: 0o700 });
  for (const file of ['usage.jsonl', 'requests.jsonl', 'results.jsonl', 'summary.json'])
    writeFileSync(join(root, file), '', { flag: 'wx', mode: 0o600 });
  const log: Log = (file, row) => appendFileSync(join(root, file), JSON.stringify(row) + '\n', { mode: 0o600, flush: true });
  log('requests.jsonl', { mode, plan: { path: options.planPath, sha256: options.planSha256 }, limits: plan.limits, price: D_PRICE, fixedOutputReserve: plan.limits.outputReserve,
    jobs: prepared.jobs.map(j => ({ scene: j.scene.id, method: j.method, repeat: j.repeat,
      requestSha256: prepared.requests.get(requestKey(j.scene.id, j.method))!.sha256 })) });
  const remote = mode === 'live' ? await openRemoteValidationProxy(root)
    : { proxy: options.proxy ?? mockProxy(), model: D_MODEL, dispose: async () => {} };
  let ledger: ReturnType<typeof createValidationTransport> | undefined;
  const started = Date.now();
  const write = (status: string, extra: object = {}) => writeFileSync(join(root, 'summary.json'),
    JSON.stringify({ status, mode, model: remote.model, price: D_PRICE, limits: plan.limits, elapsedMs: Date.now() - started,
      calls: ledger?.calls ?? 0, usage: ledger?.usage ?? null, ...extra }, null, 2) + '\n', { mode: 0o600 });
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
    const { table, key } = blindedTable(results, plan.seed);
    writeFileSync(join(root, 'researcher-table.md'), table, { flag: 'wx', mode: 0o600 });
    writeFileSync(join(root, 'key.json'), JSON.stringify(key, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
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
    console.log(JSON.stringify({ limits: plan.limits, calls: prepared.jobs.length, requests: [...prepared.requests].map(([k, r]) => ({ k, chars: r.chars,
      requestSha256: r.sha256, actions: r.actions, root: r.root })) }));
    return;
  }
  if (args.length === 5 && args[0] === '--dry-run' && /^d-dry-\d{8}-\d{6}$/u.test(args[1]) && args[2] === '--plan') {
    const plan = loadDPlan(args[3], sha(args[4]));
    console.log(JSON.stringify(await executeDCompare({ mode: 'dry-run', plan, planPath: args[3], planSha256: args[4], privateRoot: dPrivateRoot, directory: args[1] })));
    return;
  }
  const [mode, directory, treeFlag, tree, planFlag, planPath, planSha256] = args;
  if (args.length !== 7 || mode !== '--execute-live' || !/^d-live-\d{8}-\d{6}$/u.test(directory) || treeFlag !== '--tree' ||
      !/^[0-9a-f]{40}$/u.test(tree) || planFlag !== '--plan') stop('explicit_mode');
  const plan = loadDPlan(planPath, sha(planSha256));
  console.log(JSON.stringify(await executeDCompare({ mode: 'live', plan, planPath, planSha256, privateRoot: dPrivateRoot, directory, tree })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof ValidationTransportError ? error.code : error instanceof Error ? error.message : 'runtime_or_binding');
    process.exitCode = 1;
  });
}
