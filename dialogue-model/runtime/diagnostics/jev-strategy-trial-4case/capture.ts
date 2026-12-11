import { isDeepStrictEqual } from "node:util";
import type { JevChoiceInput } from "../../local-grounding/jev-local-test.ts";
import { participantChoices } from "../../../../workers/research-ai-proxy/src/participant-transport.ts";
import { approveLocalJevStrategyTrial, createLocalJevStrategyTrial } from "../../jev-strategy-trial/local-trial.ts";
import type { LocalJevStrategyTrialSettings } from "../../jev-strategy-trial/local-trial.ts";
import type { PublishedTrialTurn, TrialTurnResult } from "../../jev-strategy-trial/turn.ts";
import type { Strategy } from "../../v26/contract.ts";
import { loadBoard } from "./board.ts";
import type { LoadedBoard } from "./board.ts";
import { SCENES } from "./scenes.ts";
import type { Scene, Stage } from "./scenes.ts";

/**
 * Local capture of the first four scenes. No network: global fetch is replaced for the whole run, Jev answers come from
 * the scenes' scripted choices through the same transport validation the participant path uses, and Terra's request is
 * recorded rather than sent. A future live run swaps the two ports below; the checks stay the same.
 */
export type Mode = "capture";

const JEV_MODEL = "typesafe/jev-1.14-20261014";
const TASK = "二人で自分の図形と相手の図形を照合し、同じ図形には同じ名前を付けます。相手側の配置と向きは自分側と異なります。";
const SETTINGS: LocalJevStrategyTrialSettings = {
  modelPin: { schemaVersion: "participant_model_pin_v3", terraModelId: "gpt-6.1-terra-2026-11-01", jevModelId: JEV_MODEL },
  terraServiceTierPolicy: null,
  progressMode: "facts_and_judgment",
  timeouts: { localMs: 1_000, observationMs: 2_000, decisionMs: 3_000, generationMs: 4_000 },
};
const ENV = {
  PARTICIPANT_MODEL_PIN_JSON: JSON.stringify({
    schemaVersion: "participant_model_pin_v1", lunaModelId: "gpt-6-luna-2026-10-01",
    terraModelId: SETTINGS.modelPin.terraModelId, jevModelId: JEV_MODEL,
  }),
  UPSTREAM_PROVIDER: "openai", UPSTREAM_API_KEY: "local-placeholder", DIALOGUE_MODEL: "gpt-6-luna",
  VISION_MODEL: "gpt-6.1-terra", RESEARCH_PROXY_TOKEN: "synthetic-proxy-token-for-mock-use",
  RESEARCH_DECISIONS_ENABLED: "true", OPENROUTER_DECISIONS_API_KEY: "sk-or-local-staged-fixture",
};
const WIRE = { maxQuestions: 128, maxChoices: 256, maxStateChars: 40_000, maxBodyBytes: 1_048_576 } as const;
/** Anything naming a condition or exposing planning internals must stay out of both models' input. */
const leaks = (text: string) => LEAK.test(text.replace(/base64,[A-Za-z0-9+\/=]+/gu, "base64,"));
const LEAK = /bypass-enabled|repair-first|ifRefused|hold_alternative|requestedHold|gold|F7|F8|F9|F10|正解/u;

export type Check = Readonly<{ name: string; ok: boolean; detail?: string }>;
export type JevCall = Readonly<{ stage: Stage; body: string; questions: number; maxChoices: number; stateChars: number; bytes: number }>;
export type ConditionRun = Readonly<{
  strategy: Strategy;
  stages: readonly Stage[];
  calls: readonly JevCall[];
  status: TrialTurnResult["status"];
  branch: string | null;
  rootKind: string | null;
  actions: readonly string[];
  generationBytes: string;
  generationInstructions: readonly string[];
  memoryGap: unknown;
}>;
export type SceneReport = Readonly<{ id: string; title: string; conditions: readonly ConditionRun[]; checks: readonly Check[] }>;

function jevPort(scene: Scene, calls: JevCall[], clone: (value: unknown) => void) {
  return async (request: JevChoiceInput, stage: Stage): Promise<unknown> => {
    const body = JSON.stringify({ model: "typesafe/jev-1.14", ...request });
    calls.push({
      stage, body, questions: Object.keys(request.questions).length,
      maxChoices: Math.max(...Object.values(request.questions).map(question => Object.keys(question.criteria).length)),
      stateChars: request.state.length, bytes: Buffer.byteLength(body),
    });
    clone(request);
    const chosen = scene.choose(stage, request);
    const response = await participantChoices(ENV, { model: "typesafe/jev-1.14", ...request }, JEV_MODEL, async (_url, options) => {
      const { questions } = JSON.parse(String(options?.body)) as JevChoiceInput;
      const answers = Object.fromEntries(Object.entries(questions).map(([field, question]) => {
        const labels = Object.keys(question.criteria);
        const choice = chosen[field] ?? labels[0];
        if (!labels.includes(choice)) throw new Error(`scripted_choice_not_offered:${stage}:${field}=${choice}`);
        return [field, { type: "choice", choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
      }));
      return Response.json({ model: JEV_MODEL, usage: { cost: 0 }, answers });
    });
    if (response.status !== 200 || !("answers" in response.data)) throw new Error(`jev_transport_rejected:${response.status}`);
    return response.data.answers;
  };
}

async function run(board: LoadedBoard, scene: Scene, strategy: Strategy): Promise<{ condition: ConditionRun; result: TrialTurnResult }> {
  const assets = { ...board, syntheticMaterial: Buffer.from(JSON.stringify({ scene: scene.id, turns: scene.publicTurns })) };
  const approval = approveLocalJevStrategyTrial(assets, SETTINGS, new Date("2000-01-02T00:00:00.000Z"));
  const calls: JevCall[] = [];
  let generation = "";
  const trial = createLocalJevStrategyTrial(approval, assets, {
    jev: jevPort(scene, calls, () => undefined),
    generate: async request => {
      generation = JSON.stringify(request.messages);
      return "（capture）";
    },
  });
  const result = await trial.runTurn({ task: TASK, publicTurns: scene.publicTurns, prior: scene.prior }, strategy);
  const issues = result.status === "published" || result.projection ? result.projection?.execution.issues ?? [] : [];
  const message = result.generationRequest?.messages.find(item => item.role === "user" && typeof item.content === "string");
  const directives = message && typeof message.content === "string"
    ? ((JSON.parse(message.content) as { 論点への指示?: { 指示: string }[] }).論点への指示 ?? []).map(item => item.指示) : [];
  const issue = result.status === "published" ? result.state.memory.issues.find(row => row.gap) : undefined;
  return {
    result,
    condition: {
      strategy, stages: calls.map(call => call.stage), calls, status: result.status,
      branch: result.selected?.branch ?? null, rootKind: result.projection?.execution.root.kind ?? null,
      actions: issues.filter(({ action }) => action.kind !== "unrelated_this_turn").map(({ action }) => action.kind),
      generationBytes: generation, generationInstructions: directives, memoryGap: issue?.gap ?? null,
    },
  };
}

function wireChecks(conditions: readonly ConditionRun[]): Check[] {
  return conditions.flatMap(({ strategy, calls }) => calls.flatMap(call => {
    const state = JSON.parse(JSON.parse(call.body).state) as Record<string, unknown>;
    const label = `${strategy}/${call.stage}`;
    return [
      { name: `${label}: 設問数 ≤ ${WIRE.maxQuestions}`, ok: call.questions <= WIRE.maxQuestions, detail: String(call.questions) },
      { name: `${label}: 選択肢数 ≤ ${WIRE.maxChoices}`, ok: call.maxChoices <= WIRE.maxChoices, detail: String(call.maxChoices) },
      { name: `${label}: state ≤ ${WIRE.maxStateChars} 文字`, ok: call.stateChars <= WIRE.maxStateChars, detail: String(call.stateChars) },
      { name: `${label}: 本文 ≤ ${WIRE.maxBodyBytes} バイト`, ok: call.bytes <= WIRE.maxBodyBytes },
      { name: `${label}: 条件名・内部情報を含まない`, ok: !leaks(call.body) },
      ...(call.stage === "plan_details" ? [
        { name: `${label}: ③の state から revisitContext.guide を外す`, ok: !("guide" in ((state.revisitContext as object) ?? {})) },
        { name: `${label}: ③の state から destinations / rootDestinations / resolutionBases を外す`,
          ok: !["destinations", "rootDestinations", "resolutionBases"].some(key => key in state) },
        ...detailComparison(state, label),
        { name: `${label}: ③の row_stay_* に no_issue / in_progress / consult / resolve がない`, ok: rowStayLabels(call.body).every(labels => !labels.some(name => ["no_issue", "in_progress", "consult", "resolve"].includes(name))) },
      ] : []),
    ];
  }));
}

function rowStayLabels(body: string): string[][] {
  const questions = (JSON.parse(body) as { questions?: Record<string, { criteria?: Record<string, unknown> }> }).questions ?? {};
  return Object.entries(questions).filter(([field]) => field.startsWith("row_stay_")).map(([, question]) => Object.keys(question.criteria ?? {}));
}

function detailComparison(state: Record<string, unknown>, label: string): Check[] {
  const comparison = state.comparison as { scope?: string; differenceTexts?: string[]; figures?: Record<string, unknown>; pairDifferences?: unknown[][]; relations?: { figures: string[] }[] };
  const onIssues = (state.onIssues as { figures: string[]; involvedNow: boolean }[]).filter(row => row.involvedNow);
  const candidates = new Set(onIssues.flatMap(row => row.figures));
  if (comparison.scope) return [{ name: `${label}: 比較は絞込形式`, ok: comparison.scope === "target_unspecified" || comparison.scope === "all_candidates" }];
  const single = candidates.size === 1;
  const touches = (ids: readonly unknown[]) => single ? ids.some(id => candidates.has(String(id))) : ids.every(id => candidates.has(String(id)));
  const pairs = comparison.pairDifferences ?? [];
  const texts = comparison.differenceTexts ?? [];
  const referenced = new Set(pairs.flatMap(row => (row[2] as unknown[][]).map(hint => Number(hint[1]))));
  return [
    { name: `${label}: 比較の図形は候補（単一候補なら相手）だけ`,
      ok: [...candidates].every(id => id in (comparison.figures ?? {})) && (single || Object.keys(comparison.figures ?? {}).every(id => candidates.has(id))) },
    { name: `${label}: 比較関係は候補を含む組だけ`, ok: (comparison.relations ?? []).every(group => touches(group.figures)) &&
      pairs.every(([first, second]) => touches([first, second])) },
    { name: `${label}: differenceTexts に未参照の文がない`, ok: texts.length === referenced.size && [...referenced].every(index => index >= 0 && index < texts.length),
      detail: `${texts.length} texts / ${referenced.size} referenced` },
  ];
}

function sceneChecks(scene: Scene, runs: readonly { condition: ConditionRun; result: TrialTurnResult }[]): Check[] {
  const [bypass, repair] = runs;
  const { expect } = scene;
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });
  for (const { condition } of runs) {
    add(`${condition.strategy}: 公開成功`, condition.status === "published");
    add(`${condition.strategy}: Jev の段階が ${scene.stages.join("→")}`, isDeepStrictEqual(condition.stages, scene.stages), condition.stages.join("→"));
    add(`${condition.strategy}: 通常の応答は ${scene.stages.length === 1 ? "②③を送らない" : "計画を通る"}`,
      (condition.branch === "ordinary") === (scene.stages.length === 1), String(condition.branch));
    add(`${condition.strategy}: Terra の要求に条件名・内部情報がない`, !leaks(condition.generationBytes));
    add(`${condition.strategy}: Terra の共通指示に全体の見立てから入る方針がある`, /まず全体として何に見えるか/u.test(condition.generationBytes));
  }
  add("両条件の Jev 要求が同一", isDeepStrictEqual(bypass.condition.calls.map(call => call.body), repair.condition.calls.map(call => call.body)));
  const recognition = bypass.result.prepared.recognition;
  const found = recognition.status === "ok" ? recognition.newIssues : [];
  const existing = scene.prior.issues.filter(issue => issue.gap);
  if (expect.gap === "none") {
    add("① ズレ OFF（新規なし）", found.length === 0 && recognition.status === "ok");
  } else if (existing.length && !found.length) {
    add(`① 既存の論点が ${expect.gap} のまま続く`, existing[0].gap?.origin === expect.gap && isDeepStrictEqual([...existing[0].figures], [...expect.figures]));
  } else {
    add(`① ズレ ON（${expect.gap}）で候補 ${expect.figures.join("・")}`,
      found.length === 1 && found[0].gap === expect.gap && isDeepStrictEqual([...(found[0].figures ?? [])], [...expect.figures]),
      JSON.stringify(found.map(row => [row.gap, row.figures, row.evidence])));
  }
  if (expect.bypass !== null) {
    const root = expect.root ?? "stay";
    add(root === "stay" ? "② stay（対象論点なしの移行はしない）" : `② ${root}（過剰な抑止で選択肢が消えていない）`, bypass.condition.rootKind === root, String(bypass.condition.rootKind));
    // A revisit is decided in the second stage; the issue is worked on arrival, so no third-stage action is expected.
    const rootOnly = expect.bypass === root;
    if (!rootOnly) {
      add(`③ bypass-enabled の最上位は ${expect.bypass}`, bypass.condition.actions.includes(expect.bypass), bypass.condition.actions.join(","));
      add(`③ repair-first の実行は ${expect.repairFirst}`, repair.condition.actions.includes(expect.repairFirst!), repair.condition.actions.join(","));
    }
    const detail = bypass.condition.calls.find(call => call.stage === "plan_details");
    if (detail) {
      const on = (JSON.parse(JSON.parse(detail.body).state) as { onIssues: { aiHoldUsed: boolean; gap?: { origin: string } }[] }).onIssues;
      add("③ の state に ON のきっかけと holdUsed がある", on.length > 0 && on.every(row => row.gap !== undefined && typeof row.aiHoldUsed === "boolean"));
      if (expect.aiHoldUsed !== undefined) add(`③ holdUsed=${expect.aiHoldUsed}`, on.some(row => row.aiHoldUsed === expect.aiHoldUsed));
    }
    if (expect.bypass === "hold") {
      add("P3 の指示は言いさし・要素構成で、確認質問や不足の指摘を禁じる",
        bypass.condition.generationInstructions.some(text => /言いさし/u.test(text) && /確認質問/u.test(text) && /見比べている/u.test(text)));
      add("repair-first は P1 の指示（同じ問いにとどまる）",
        repair.condition.generationInstructions.some(text => /同じ問いにとどまって/u.test(text)) &&
        !repair.condition.generationInstructions.some(text => /言いさし/u.test(text)));
    }
    if (expect.bypass === "repair_now") {
      add("P1 の指示（同じ問いにとどまる・同じ聞き方を繰り返さない）",
        bypass.condition.generationInstructions.some(text => /同じ問いにとどまって/u.test(text) && /繰り返さない/u.test(text)));
    }
    const gap = bypass.condition.memoryGap as { publiclyDisclosedTurn?: number; origin?: string } | null;
    if (expect.gap === "suspected" && gap && root === "stay") add("未発話のズレは公開成功時点で公然化として記録される", typeof gap.publiclyDisclosedTurn === "number", String(gap.publiclyDisclosedTurn));
  }
  const moving = (expect.root ?? "stay") !== "stay";
  add("両条件の Terra 要求が" + (expect.sameGeneration ? "同一" : moving ? "異なる（行き先の扱い）" : "指示文だけ異なる"), expect.sameGeneration
    ? bypass.condition.generationBytes === repair.condition.generationBytes
    : bypass.condition.generationBytes !== repair.condition.generationBytes && (moving || differsOnlyInDirective(bypass.result, repair.result)));
  checks.push(...wireChecks(runs.map(run => run.condition)));
  return checks;
}

function differsOnlyInDirective(first: TrialTurnResult, second: TrialTurnResult): boolean {
  const body = (result: TrialTurnResult) => {
    const content = result.generationRequest?.messages[2]?.content;
    const parsed = JSON.parse(String(content)) as Record<string, unknown>;
    delete parsed.論点への指示;
    return JSON.stringify({ ...result.generationRequest, messages: [...result.generationRequest!.messages.slice(0, 2), parsed, ...result.generationRequest!.messages.slice(3)] });
  };
  return body(first) === body(second);
}

export async function captureScenes(options: Readonly<{ board?: LoadedBoard; scenes?: readonly Scene[] }> = {}): Promise<readonly SceneReport[]> {
  const boards = new Map<string, LoadedBoard>();
  const boardFor = (scene: Scene) => {
    if (options.board) return options.board;
    const id = scene.board ?? "b0";
    if (!boards.has(id)) boards.set(id, loadBoard(id));
    return boards.get(id)!;
  };
  const original = globalThis.fetch;
  let attempted = 0;
  globalThis.fetch = (async () => { attempted++; throw new Error("network_blocked_in_capture"); }) as typeof fetch;
  try {
    const reports: SceneReport[] = [];
    for (const scene of options.scenes ?? SCENES) {
      const board = boardFor(scene);
      const runs = [await run(board, scene, "bypass-enabled"), await run(board, scene, "repair-first")];
      const checks = sceneChecks(scene, runs);
      checks.push({ name: "外部通信を一度も試みていない", ok: attempted === 0 });
      reports.push({ id: scene.id, title: scene.title, conditions: runs.map(({ condition }) => condition), checks });
    }
    return reports;
  } finally {
    globalThis.fetch = original;
  }
}

export type { PublishedTrialTurn };
