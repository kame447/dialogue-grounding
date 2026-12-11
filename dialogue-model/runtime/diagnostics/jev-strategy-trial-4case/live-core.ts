import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JevChoiceInput } from "../../local-grounding/jev-local-test.ts";
import { participantUsageChoices } from "../../../../workers/research-ai-proxy/src/participant-transport.ts";
import { approveLocalJevStrategyTrial, createLocalJevStrategyTrial } from "../../jev-strategy-trial/local-trial.ts";
import type { LocalJevStrategyTrialSettings } from "../../jev-strategy-trial/local-trial.ts";
import type { TrialTurnResult } from "../../jev-strategy-trial/turn.ts";
import type { Strategy } from "../../v26/contract.ts";
import { keychainKeyReader } from "../jev-shadow-eval/local-openrouter.ts";
import { loadBoard } from "./board.ts";
import type { LoadedBoard } from "./board.ts";
import type { Scene, Stage } from "./scenes.ts";

/**
 * Shared live runner. It is executed by the parent only, never by an implementation child; the entry points
 * (live-run.ts, unseen.ts) refuse to start without `--execute-live --out <dir>` before anything is read.
 * Secrets (proxy token, OpenRouter key) stay in memory: they are never printed, saved or put in an error message.
 */
export type LiveLimits = Readonly<{ REPS: number; MAX_JEV_POSTS: number; MAX_JEV_USD: number; MAX_TERRA_POSTS: number; MAX_TERRA_USD: number }>;
export type LiveRow = Readonly<{
  scene: string; rep: number; stages: string[]; holdProb: number | null; stayProb: number | null; choseStay: boolean; exclusionViolated: boolean;
  conditions: readonly Readonly<{ strategy: string; status: string; branch: string | null; rootKind: string | null; actions: readonly string[]; terraText: string | null }>[];
}>;
export type LiveConfig = Readonly<{
  scenes: readonly Scene[];
  limits: LiveLimits;
  criteria: (input: Readonly<{ rows: readonly LiveRow[]; reps: number; leakDetected: boolean }>) => Record<string, unknown>;
}>;
const ENV_FILE = "/Users/Shogo/Developer/dialogue-grounding/.env";
const JEV_MODEL = "typesafe/jev-1.14-20261014";
const TERRA_PIN = "gpt-6.1-terra-2026-11-01";
const TERRA_RETURNED = /^gpt-6\.1-terra(?:-\d{4}-\d{2}-\d{2})?$/u;
const KEY_SHAPE = /^sk-or-[A-Za-z0-9_-]{16,256}$/u;
const LEAK_RE = /bypass-enabled|repair-first|ifRefused|hold_alternative|requestedHold|gold|\bF(?:7|8|9|10)\b|正解/u;
// s-0001..s-0004 are the model-visible slot ids of the own figures, so they appear in every legitimate request and are not a leak marker.
const TASK = "二人で自分の図形と相手の図形を照合し、同じ図形には同じ名前を付けます。相手側の配置と向きは自分側と異なります。";
const SETTINGS: LocalJevStrategyTrialSettings = {
  modelPin: { schemaVersion: "participant_model_pin_v3", terraModelId: TERRA_PIN, jevModelId: JEV_MODEL },
  terraServiceTierPolicy: null,
  progressMode: "facts_and_judgment",
  timeouts: { localMs: 5_000, observationMs: 30_000, decisionMs: 60_000, generationMs: 90_000 },
};
const STRATEGIES: readonly Strategy[] = ["bypass-enabled", "repair-first"];

class Stop extends Error {
  constructor(code: string) { super(`live_run_stopped:${code}`); this.name = "Stop"; }
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const stripImages = (text: string) => text.replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+\/=]+/gu, match => `data:image;length=${match.length}`);

type JevRecord = Readonly<{
  stage: Stage; requestSha256: string; questions: number; request: JevChoiceInput; response: Readonly<{ answers: unknown; usage: unknown; model: unknown; id: unknown }>; costUsd: number; latencyMs: number;
}>;
type TerraRecord = Readonly<{ messagesSha256: string; model: string; text: string; usage: unknown; latencyMs: number }>;

function readEnvFile(): Readonly<{ baseUrl: string; proxyToken: string }> {
  const values = new Map<string, string>();
  for (const line of readFileSync(ENV_FILE, "utf8").split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/u.exec(line);
    if (match) values.set(match[1], match[2].replace(/^(['"])(.*)\1$/u, "$2"));
  }
  const baseUrl = values.get("RESEARCH_AI_BASE_URL")?.replace(/\/+$/u, "");
  const proxyToken = values.get("RESEARCH_PROXY_TOKEN");
  if (!baseUrl || !proxyToken) throw new Stop("env_missing");
  return { baseUrl, proxyToken };
}

/** The authenticated real clients and the shared spend counters. Opened by the parent's live entry points only. */
export async function openLive(outDir: string, limits: Omit<LiveLimits, "REPS"> & Partial<Pick<LiveLimits, "REPS">>) {
  const { REPS = 1, MAX_JEV_POSTS, MAX_JEV_USD, MAX_TERRA_POSTS, MAX_TERRA_USD } = limits;
  process.umask(0o077);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  chmodSync(outDir, 0o700);
  const { baseUrl, proxyToken } = readEnvFile();
  const openRouterKey = await keychainKeyReader()();
  if (!KEY_SHAPE.test(openRouterKey)) throw new Stop("key_shape");
  const secrets = [proxyToken, openRouterKey];
  const containsSecret = (text: string) => secrets.some(secret => text.includes(secret));
  const leaks = (text: string) => containsSecret(text) || LEAK_RE.test(stripImages(text));

  const results: Record<string, unknown>[] = [];
  const state = { jevPosts: 0, jevUsd: 0, terraPosts: 0, terraUsd: 0, terraCostUnreported: 0, leakDetected: false };
  const writeOut = (extra: Record<string, unknown>) => {
    writeFileSync(join(outDir, "results.json"), JSON.stringify({ limits: { REPS, MAX_JEV_POSTS, MAX_JEV_USD, MAX_TERRA_POSTS, MAX_TERRA_USD }, totals: state, ...extra, results }, null, 2), { mode: 0o600 });
  };
  const bearer = { Authorization: `Bearer ${proxyToken}` };

  // Free gate: the proxy must report the pinned Terra model as ready.
  const policy = await fetch(`${baseUrl}/model-policy?purpose=visual_observation`, { headers: bearer, redirect: "manual" });
  const policyBody = policy.status === 200 ? await policy.json() as { model?: unknown; ready?: unknown } : null;
  if (!policyBody || policyBody.model !== "gpt-6.1-terra" || policyBody.ready !== true) throw new Stop("model_policy_gate");

  const participantEnv = {
    PARTICIPANT_MODEL_PIN_JSON: JSON.stringify({
      schemaVersion: "participant_model_pin_v1", lunaModelId: "gpt-6-luna-2026-10-01", terraModelId: TERRA_PIN, jevModelId: JEV_MODEL,
    }),
    UPSTREAM_PROVIDER: "openai", UPSTREAM_API_KEY: "unused-in-this-run", DIALOGUE_MODEL: "gpt-6-luna", VISION_MODEL: "gpt-6.1-terra",
    RESEARCH_PROXY_TOKEN: proxyToken, RESEARCH_DECISIONS_ENABLED: "true", OPENROUTER_DECISIONS_API_KEY: openRouterKey,
  };

  async function realJev(request: JevChoiceInput, stage: Stage, records: JevRecord[]): Promise<unknown> {
    if (state.jevPosts + 1 > MAX_JEV_POSTS || state.jevUsd >= MAX_JEV_USD) throw new Stop("jev_limit");
    const input = { model: "typesafe/jev-1.14", state: request.state, questions: request.questions };
    const body = JSON.stringify(input);
    if (leaks(body)) { state.leakDetected = true; throw new Stop("leak_before_jev"); }
    state.jevPosts += 1;
    const started = Date.now();
    const response = await participantUsageChoices(participantEnv, input, JEV_MODEL, globalThis.fetch);
    if (response.status !== 200 || !("answers" in response.data)) throw new Stop(`jev_${response.status}`);
    const data = response.data as { answers: unknown; model: unknown; id: unknown; usage: { cost: number | null } };
    if (typeof data.usage.cost !== "number") throw new Stop("jev_cost_unreported");
    state.jevUsd += data.usage.cost;
    if (state.jevUsd > MAX_JEV_USD) throw new Stop("jev_usd");
    records.push({
      stage, requestSha256: sha256(body), questions: Object.keys(request.questions).length, request,
      response: { answers: data.answers, usage: data.usage, model: data.model, id: data.id }, costUsd: data.usage.cost, latencyMs: Date.now() - started,
    });
    return data.answers;
  }

  function replayJev(records: readonly JevRecord[]) {
    let next = 0;
    return async (request: JevChoiceInput, stage: Stage): Promise<unknown> => {
      const record = records[next++];
      const body = JSON.stringify({ model: "typesafe/jev-1.14", state: request.state, questions: request.questions });
      if (!record || record.stage !== stage || record.requestSha256 !== sha256(body)) throw new Stop("replay_mismatch");
      return record.response.answers;
    };
  }

  async function realTerra(messages: unknown): Promise<TerraRecord> {
    if (state.terraPosts + 1 > MAX_TERRA_POSTS || state.terraUsd >= MAX_TERRA_USD) throw new Stop("terra_limit");
    const body = JSON.stringify({ purpose: "visual_observation", messages });
    if (leaks(body)) { state.leakDetected = true; throw new Stop("leak_before_terra"); }
    state.terraPosts += 1;
    const started = Date.now();
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(90_000),
      headers: { ...bearer, "Content-Type": "application/json" }, body,
    });
    if (response.status !== 200) throw new Stop(`terra_${response.status}`);
    const data = await response.json() as { model?: unknown; choices?: { message?: { content?: unknown } }[]; usage?: { cost?: unknown } };
    if (typeof data.model !== "string" || !TERRA_RETURNED.test(data.model)) throw new Stop("terra_model_mismatch");
    const content = data.choices?.[0]?.message?.content;
    const text = typeof content === "string" ? content
      : Array.isArray(content) ? content.map(part => typeof part?.text === "string" ? part.text : "").join("") : "";
    if (!text.trim()) throw new Stop("terra_empty");
    if (containsSecret(text)) { state.leakDetected = true; throw new Stop("leak_in_terra_reply"); }
    if (typeof data.usage?.cost === "number") {
      state.terraUsd += data.usage.cost;
      if (state.terraUsd > MAX_TERRA_USD) throw new Stop("terra_usd");
    } else state.terraCostUnreported += 1;
    return { messagesSha256: sha256(JSON.stringify(messages)), model: data.model, text, usage: data.usage ?? null, latencyMs: Date.now() - started };
  }

  return { state, results, writeOut, realJev, replayJev, realTerra, leaks, sha256, outDir, limits: { REPS, MAX_JEV_POSTS, MAX_JEV_USD, MAX_TERRA_POSTS, MAX_TERRA_USD } };
}
export type LiveClients = Awaited<ReturnType<typeof openLive>>;
export const LiveStop = Stop;

export async function runLive(outDir: string, config: LiveConfig): Promise<number> {
  const { REPS } = config.limits;
  const { state, results, writeOut, realJev, replayJev, realTerra, leaks } = await openLive(outDir, config.limits);
  type Turn = Readonly<{ result: TrialTurnResult; request: NonNullable<TrialTurnResult["generationRequest"]> }>;
  async function runTurn(board: LoadedBoard, scene: Scene, strategy: Strategy, jev: (request: JevChoiceInput, stage: Stage) => Promise<unknown>, reply: string): Promise<Turn> {
    const assets = { ...board, syntheticMaterial: Buffer.from(JSON.stringify({ scene: scene.id, turns: scene.publicTurns })) };
    const approval = approveLocalJevStrategyTrial(assets, SETTINGS, new Date("2000-01-02T00:00:00.000Z"));
    const trial = createLocalJevStrategyTrial(approval, assets, { jev, generate: async () => reply, leaks });
    const result = await trial.runTurn({ task: TASK, publicTurns: scene.publicTurns, prior: scene.prior }, strategy);
    if (!result.generationRequest) throw new Stop(`no_generation_request:${result.status}`);
    return { result, request: result.generationRequest };
  }

  const boards = new Map<string, LoadedBoard>();
  const boardFor = (scene: Scene) => { const id = scene.board ?? "b0"; if (!boards.has(id)) boards.set(id, loadBoard(id)); return boards.get(id)!; };
  const summaries: Record<string, ReturnType<typeof summarize>[]> = {};
  function summarize(result: TrialTurnResult, strategy: Strategy, terra: TerraRecord | null) {
    const issues = result.projection?.execution.issues ?? [];
    const actions = issues.filter(({ action }) => action.kind !== "unrelated_this_turn").map(({ action }) => action.kind);
    return {
      strategy, status: result.status, branch: result.status === "published" ? result.prepared.plan.ordinary?.branch ?? null : null,
      rootKind: result.projection?.execution.root.kind ?? null, actions,
      memoryGap: result.status === "published" ? result.state.memory.issues.find(row => row.gap)?.gap ?? null : null,
      terraText: terra?.text ?? null, publishedText: result.status === "published" ? result.published.text : null,
    };
  }
  const rowStay = (request: JevChoiceInput) => {
    return Object.entries(request.questions).filter(([field]) => field.startsWith("row_stay_")).map(([, question]) => Object.keys(question.criteria ?? {}));
  };

  let failure: string | null = null;
  const blind: string[] = [];
  try {
    for (const scene of config.scenes) {
      const board = boardFor(scene);
      summaries[scene.id] = [];
      for (let rep = 1; rep <= REPS; rep++) {
        // 1. bypass-enabled with the real Jev; its answers are recorded for replay.
        const jevRecords: JevRecord[] = [];
        const first = await runTurn(board, scene, "bypass-enabled", (request, stage) => realJev(request, stage, jevRecords), "（未送信）");
        // 2. repair-first replays the identical Jev answers and must send identical Jev requests.
        const second = await runTurn(board, scene, "repair-first", replayJev(jevRecords), "（未送信）");
        // 3. Terra: one shared call when both Terra requests are byte-identical.
        const hashes = [first, second].map(turn => sha256(JSON.stringify(turn.request.messages)));
        const terra = [await realTerra(first.request.messages)];
        terra.push(hashes[0] === hashes[1] ? terra[0] : await realTerra(second.request.messages));
        // 4. Complete both turns with the real Terra replies.
        const finalFirst = await runTurn(board, scene, "bypass-enabled", replayJev(jevRecords), terra[0].text);
        const finalSecond = await runTurn(board, scene, "repair-first", replayJev(jevRecords), terra[1].text);
        const detail = jevRecords.find(record => record.stage === "plan_details");
        const detailAnswers = (detail?.response.answers ?? null) as Record<string, { probabilities?: Record<string, number> }> | null;
        const holdProb = detailAnswers?.row_stay_0?.probabilities?.hold ?? null;
        const planAnswers = (jevRecords.find(record => record.stage === "plan")?.response.answers ?? null) as Record<string, { choice?: string; probabilities?: Record<string, number> }> | null;
        const stayProb = planAnswers?.turn_plan?.probabilities?.stay ?? null;
        const choseStay = planAnswers?.turn_plan?.choice === "stay";
        const detailState = detail ? detailSummary(detail.request) : null;
        const rows = detail ? rowStay(detail.request) : [];
        const entry = {
          scene: scene.id, rep, stages: jevRecords.map(record => record.stage), jev: jevRecords.map(({ request: _request, ...record }) => record),
          holdProb, stayProb, choseStay, 
          rowStayLabels: rows,
          exclusionViolated: rows.some(labels => labels.some(name => ["no_issue", "in_progress", "consult", "resolve"].includes(name))),
          comparisonSummary: detailState?.comparison ?? null,
          onIssues: detailState?.onIssues ?? null,
          sameTerraRequest: hashes[0] === hashes[1],
          terra: terra.map(record => ({ ...record, text: record.text })),
          conditions: [summarize(finalFirst.result, "bypass-enabled", terra[0]), summarize(finalSecond.result, "repair-first", terra[1])],
        };
        results.push(entry);
        summaries[scene.id].push(entry.conditions[0]);
        blind.push(`## ${scene.id} #${rep}\n\n### 候補 X\n\n${terra[0].text}\n\n### 候補 Y\n\n${terra[1].text}\n`);
        writeOut({ partial: true });
      }
    }
  } catch (error) {
    // Only the fixed stop code is kept; no upstream text, key or token.
    failure = error instanceof Stop ? error.message : "live_run_unknown_error";
  }

  const preRegisteredCriteria = config.criteria({ rows: results as unknown as readonly LiveRow[], reps: REPS, leakDetected: state.leakDetected });
  writeOut({ partial: false, failure, preRegisteredCriteria, model: { terra: TERRA_PIN, jev: JEV_MODEL } });
  writeFileSync(join(outDir, "terra-outputs.md"), "# Terra 出力（条件名を伏せた対比）\n\n" + blind.join("\n"), { mode: 0o600 });
  process.stdout.write(`${failure ?? "完了"}: Jev POST ${state.jevPosts} (${state.jevUsd.toFixed(4)} USD) / Terra POST ${state.terraPosts}\n${JSON.stringify(preRegisteredCriteria, null, 2)}\n`);
  return failure ? 1 : 0;
}

/** What the third-stage request showed, reduced to counts and ids so nothing private is saved. */
function detailSummary(request: JevChoiceInput): { comparison: unknown; onIssues: unknown } {
  const state = JSON.parse(request.state) as { comparison?: unknown; onIssues?: unknown };
  const comparison = state.comparison as { scope?: string; figures?: object; pairDifferences?: unknown[]; differenceTexts?: unknown[] } | undefined;
  return {
    comparison: comparison ? { scope: comparison.scope ?? "narrowed", figures: Object.keys(comparison.figures ?? {}), pairs: comparison.pairDifferences?.length ?? null, differenceTexts: comparison.differenceTexts?.length ?? null } : null,
    onIssues: state.onIssues ?? null,
  };
}
