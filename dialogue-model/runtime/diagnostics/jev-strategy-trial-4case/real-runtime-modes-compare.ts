import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { JevChoiceInput } from "../../local-grounding/jev-local-test.ts";
import type { PublicTurn } from "../../v26/contract.ts";
import { buildEvidenceTable, withIssueEvidenceLinks } from "../../jev-strategy-trial/evidence.ts";
import type { EvidenceTable, IssueEvidenceLink, QuoteId } from "../../jev-strategy-trial/evidence.ts";
import { assertJevLimits, JevLimitError, jevLimitEvent, jevRequestSize } from "../../jev-strategy-trial/jev-limit-guard.ts";
import type { JevLimitEvent } from "../../jev-strategy-trial/jev-limit-guard.ts";
import { JEV_COMPARISON_MODEL } from "../../jev-strategy-trial/jev-input-modes.ts";
import { noRequests } from "../../jev-strategy-trial/human-requests.ts";
import { createTrialMemory } from "../../jev-strategy-trial/memory.ts";
import type { TrialAttempt, TrialMemory, TrialUpdates } from "../../jev-strategy-trial/memory.ts";
import { applyNamingChoices, emptyNamingLedger, namingSourceIds } from "../../jev-strategy-trial/naming.ts";
import { preparePlan } from "../../jev-strategy-trial/plan.ts";
import type { DecodedPlan, PlanInput, PlanSubject } from "../../jev-strategy-trial/plan.ts";
import { prepareJevRecognition } from "../../jev-strategy-trial/prestage.ts";
import type { RecognizedPrestage } from "../../jev-strategy-trial/prestage.ts";
import { buildProgressFacts } from "../../jev-strategy-trial/progress.ts";
import { pagePlanDetails, pagePlanRoute, planTargetId, readPlanAnswers, waitingPlanEvidence } from "../../jev-strategy-trial/plan-paged.ts";
import type { ChoiceAnswers } from "../../jev-strategy-trial/plan-paged.ts";
import { MULTI_TURN_SCENES } from "./multi-turn-scenes.ts";
import { quoteOf, S1, S2, S3, S4 } from "./scenes.ts";
import type { Choices, Stage } from "./scenes.ts";

export const REAL_RUNTIME_MODES = ["full", "compact_with_evidence", "paged_full"] as const;
type Mode = typeof REAL_RUNTIME_MODES[number];
type RequestStage = "route" | "route_page" | "route_final" | "details" | "details_page";

export type RuntimeComparisonPort = (request: JevChoiceInput, stage: RequestStage) => Promise<{ answers: unknown; costUsd: number | null }>;
type Expected = Readonly<{ root: "stay" | "revisit"; destination?: string; action?: "hold" | "practical" | "repair_now" }>;
export type RuntimeScene = Readonly<{
  id: string; publicTurns: readonly PublicTurn[]; memory: TrialMemory; expected: Expected; exceedsFull: boolean;
  prestage?: (request: JevChoiceInput) => Choices;
  involved?: string;
}>;
const FIGURES = [S1, S2, S3, S4];
const TASK = "二人で図形を照合し、同じ図形には同じ名前を付けます。";
const comparison = { guide: "自側の輪郭の資料。", figures: {}, differenceTexts: [], pairDifferences: [], relations: [] };

function crowdedScene(count: 20 | 50): RuntimeScene {
  const seed = MULTI_TURN_SCENES.find(scene => scene.id === "P20")!;
  const points = seed.prior.issues.map(issue => issue.point);
  const publicTurns: PublicTurn[] = [];
  const issues: NonNullable<TrialUpdates["newIssues"]>[number][] = [];
  const attempts: NonNullable<TrialUpdates["attempts"]>[number][] = [];
  const publish = (speaker: PublicTurn["speaker"], text: string) => {
    const turn = publicTurns.length + 1;
    publicTurns.push({ turn, speaker, text });
    return { id: quoteOf(turn, text), turn };
  };
  const revisit = count === 50;
  for (let index = 0; index < count; index++) {
    const id = `o${index}`;
    const point = index === 0 && revisit ? "鳥のくちばしの角度"
      : `${points[index % points.length].replace(/[。？]+$/u, "")}（${index + 1}件目）`;
    const start = publish("human", `${point}をまだそろえられていません。長い辺を下にして、同じ向きで見比べたいです。`);
    const samples = [
      publish("ai", `${point}は、隣の長い辺から順にたどって確かめましょう。私の図形では短い斜めの辺が続きます。`),
      publish("human", `${point}の隣は短い辺ではなく長く見えます。比較の起点が同じか確認したいです。`),
      publish("ai", `${point}の起点は下の角です。そこから時計回りにたどっても、こちらでは短い辺が続きます。`),
      publish("ai", index === 0
        ? `${point}は未決のまま置き、別の図形の呼び名を先に決めましょう。`
        : `${point}はまだ一致しません。さっきの長い辺と手元の向きをもう一度照合しました。`),
    ];
    issues.push({
      id, point, figures: [revisit ? S1 : index % 2 ? S3 : S1],
      evidence: [start.id, ...samples.map(sample => sample.id)],
      gap: { origin: "explicit", quoteId: start.id, aspect: "contrast", publiclyDisclosedTurn: samples[0].turn },
    });
    for (const [offset, sample] of samples.entries()) {
      const record = { id: `${id}_${offset}`, turn: sample.turn, evidence: [sample.id] };
      const attempt: TrialAttempt = index === 0 && offset === 3
        ? { ...record, kind: "carry", origin: { kind: "ai" }, destination: { kind: "figure", figureId: S2 } }
        : { ...record, kind: "repair_now" };
      attempts.push({ issueId: id, attempt });
    }
  }
  let naming = emptyNamingLedger();
  if (revisit) {
    const names = [[S2, "座るラクダ"], [S3, "歩くハト"], [S4, "帆船"]] as const;
    const proposed = publish("ai", "残りの三つは「座るラクダ」「歩くハト」「帆船」と呼びませんか。");
    const assent = publish("human", "はい、座るラクダ、歩くハト、帆船でお願いします。");
    const accepted = publish("ai", "ではその三つは、その呼び名で決まりですね。");
    naming = applyNamingChoices(naming, names.map(([figureId, name]) => ({
      kind: "agree", figureId, proposal: { figureId, name, quoteId: proposed.id, proposedBy: "ai", turn: proposed.turn },
      evidenceQuoteId: assent.id, mode: "full",
    })), accepted.turn);
    publish("human", "はい、三つともその呼び名で決まりましたね。");
  } else {
    publish("human", "今の右下の縁は、こちらでは上に向いて見えます。同じ向きになっていますか？");
  }
  return {
    id: revisit ? "P50_old_revisit" : "P20", publicTurns, memory: createTrialMemory({ newIssues: issues, attempts, naming }),
    expected: revisit ? { root: "revisit", destination: "o0" } : { root: "stay", action: "repair_now" },
    exceedsFull: true, ...(revisit ? {} : { involved: `o${count - 1}` }),
  };
}

export function runtimeComparisonScenes(): RuntimeScene[] {
  const controls: Record<string, Expected> = {
    M2: { root: "revisit", destination: "wait_1" },
    M3a_ai: { root: "stay", action: "practical" },
    M4a: { root: "stay", action: "hold" },
  };
  return [...Object.entries(controls).map(([id, expected]): RuntimeScene => {
    const fixture = MULTI_TURN_SCENES.find(scene => scene.id === id)!;
    return {
      id, publicTurns: fixture.seed, memory: fixture.prior, expected, exceedsFull: false,
      prestage: request => fixture.offline.choose(1, "prestage", request),
    };
  }), crowdedScene(20), crowdedScene(50)];
}

function scriptedAnswers(request: JevChoiceInput, choices: Choices): ChoiceAnswers {
  return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
    const options = Object.keys(question.criteria);
    const choice = choices[field] ?? options[0];
    if (!options.includes(choice)) throw new TypeError(`invalid_runtime_fixture_choice:${field}`);
    return [field, { type: "choice", choice, probabilities: Object.fromEntries(options.map(option => [option, Number(option === choice)])) }];
  }));
}

export function prepareRuntimeScene(scene: RuntimeScene) {
  const { memory, publicTurns } = scene;
  const initial = buildEvidenceTable({
    publicTurns, existingIssues: memory.issues.filter(issue => !issue.resolution)
      .map(({ id, point, figures, evidence, unlocatedEvidence }) => ({ id, point, figures, evidence, unlocatedEvidence })),
    quotes: namingSourceIds(memory.naming), qa: memory.qa,
  });
  let recognition: RecognizedPrestage;
  if (scene.prestage) {
    const front = prepareJevRecognition({
      task: TASK, figures: FIGURES, evidence: initial, memory, publicTurns, previousAttention: null,
      comparison, progressMode: "facts_and_judgment",
      progress: buildProgressFacts({ evidence: initial, memory, figures: FIGURES }),
    });
    recognition = front.decode(scriptedAnswers(front.request, scene.prestage(front.request)));
  } else {
    // Fix the recognized public relations so all three modes start from identical plan input.
    const assessed = initial.existingIssues.flatMap(({ id }) => initial.currentHuman.map(quoteId => ({
      issue: { kind: "existing" as const, id }, quoteId,
    })));
    const quoteLinks: IssueEvidenceLink[] = assessed.filter(row => row.issue.id === scene.involved)
      .map(row => ({ ...row, relation: "continues" }));
    recognition = {
      status: "ok", evidence: withIssueEvidenceLinks(initial, quoteLinks),
      relations: { status: "ok", assessed, quoteLinks }, attention: { mode: "global", figures: FIGURES, center: null },
      referents: { status: "recorded", throughTurn: initial.throughTurn, values: {}, unknown: [] },
      requests: noRequests, newIssues: [], replies: [], judgments: [], reobserve: null, resolutions: [], naming: [],
      namingLedger: memory.naming, parentCoverage: [],
    };
  }
  const progress = buildProgressFacts({ evidence: recognition.evidence, memory, figures: FIGURES });
  const input: PlanInput = { task: TASK, figures: FIGURES, recognition, comparison, progress, memory, publicTurns };
  const prepared = preparePlan(input);
  const compact = preparePlan({ ...input, planStateMode: "compact_with_evidence" });
  const route = compact.routePaging!.fullRequest;
  return { prepared, compact, route, memory, publicTurns };
}

type RuntimeState = {
  evidence: EvidenceTable; subjects: readonly PlanSubject[];
  onIssues: readonly { id: string; involvedNow: boolean }[];
};
type PreparedScene = ReturnType<typeof prepareRuntimeScene>;
const readState = (request: JevChoiceInput) => JSON.parse(request.state) as RuntimeState;
const destinationIssueId = (criterion: string) => /論点 ([^\s]+) /u.exec(criterion)?.[1];

function scriptFor(scene: RuntimeScene): RuntimeComparisonPort {
  return async (request, stage) => {
    const choices: Record<string, string> = {};
    for (const [field, { criteria }] of Object.entries(request.questions)) {
      if (field === "turn_plan") choices[field] = scene.expected.root;
      else if (field.endsWith("_destination") && scene.expected.destination) {
        const chosen = Object.entries(criteria).find(([, criterion]) => destinationIssueId(criterion) === scene.expected.destination)?.[0];
        if (chosen) choices[field] = chosen;
      } else if (field.startsWith("at_") && Object.hasOwn(criteria, "on_arrival_work")) {
        choices[field] = "on_arrival_work";
      } else if (field.startsWith("row_")) {
        const action = scene.expected.action;
        if (Object.hasOwn(criteria, "unrelated_this_turn")) choices[field] = "unrelated_this_turn";
        else if (action && Object.hasOwn(criteria, action)) choices[field] = action;
      }
    }
    if (stage !== "route_page" && stage !== "details_page") {
      // Assert that each main stage still exercises the real runtime layout.
      if (stage !== "details" && !Object.hasOwn(request.questions, "turn_plan")) throw new TypeError("missing_runtime_turn_plan");
    }
    return { answers: scriptedAnswers(request, choices), costUsd: 0 };
  };
}

type RequestMetrics = ReturnType<typeof jevRequestSize> & { stage: RequestStage; issueIds: readonly string[] };
function isLiveStop(error: unknown) {
  return error instanceof Error && error.name === "Stop" && error.message.startsWith("live_run_stopped:");
}

export async function runRuntimeMode(scene: RuntimeScene, plan: PreparedScene, mode: Mode, port: RuntimeComparisonPort = scriptFor(scene)) {
  const route = plan.route;
  const initial = readState(route);
  const waiting = initial.onIssues.filter(row => !row.involvedNow).map(row => row.id);
  const retained = waitingPlanEvidence(waiting, plan.memory, plan.publicTurns, initial.evidence);
  let selection: DecodedPlan | null = null;
  let error: string | null = null;
  let limitEvent: JevLimitEvent | null = null;
  const requestMetrics: RequestMetrics[] = [];
  const evaluatedWaiting = new Set<string>();
  const linkedRouteQuotes = new Set<string>();
  let costUsd: number | null = 0;
  let requestCount = 0;
  const started = performance.now();
  async function send(request: JevChoiceInput, stage: RequestStage, issueIds: readonly string[] = []) {
    requestMetrics.push({ stage, issueIds, ...jevRequestSize(request) });
    assertJevLimits(request);
    requestCount++;
    let result: Awaited<ReturnType<RuntimeComparisonPort>>;
    try {
      result = await port(structuredClone(request), stage);
    } catch (failure) {
      costUsd = null;
      throw failure;
    }
    costUsd = costUsd === null || result.costUsd === null ? null : costUsd + result.costUsd;
    const answers = readPlanAnswers(request, result.answers);
    if (stage === "route" || stage === "route_page" || stage === "route_final") {
      const state = readState(request);
      for (const { id, evidence } of state.subjects) {
        for (const quote of evidence) if (state.evidence.quotes[quote]) linkedRouteQuotes.add(`${id}:${quote}`);
        const departure = retained.get(id)?.departureQuote?.id;
        if (departure && state.evidence.quotes[departure]) linkedRouteQuotes.add(`${id}:${departure}`);
      }
      for (const id of stage === "route" ? waiting : issueIds) evaluatedWaiting.add(id);
    }
    return answers;
  }

  try {
    if (plan.prepared.ordinary) {
      selection = plan.prepared.ordinary;
    } else {
      const routeAnswers = mode === "paged_full" && jevLimitEvent(route)
        ? (await pagePlanRoute(route, plan.compact.routePaging!.issueChoices, send, retained)).answers
        : await send(mode === "compact_with_evidence" ? plan.compact.routeRequest : route, "route");
      const details = plan.compact.prepareDetails(routeAnswers);
      const request = mode === "compact_with_evidence" ? details.request : details.fullRequest!;
      const detailAnswers = !Object.keys(request.questions).length ? {} : mode === "paged_full" && jevLimitEvent(request)
        ? (await pagePlanDetails(request, details.issueChoices!, send, retained)).answers : await send(request, "details");
      selection = details.decode(detailAnswers);
    }
  } catch (failure) {
    if (isLiveStop(failure)) throw failure;
    if (failure instanceof JevLimitError) limitEvent = failure.event;
    else error = failure instanceof TypeError && failure.message === "missing_runtime_waiting_evidence"
      ? failure.message : "runtime_comparison_failed";
  }

  const root = selection?.plan.root;
  const selectedDestination = root ? planTargetId(root) : null;
  const required = [...retained].flatMap(([id, item]) =>
    [item.anchor, item.departureQuote].flatMap(quote => quote ? [`${id}:${quote.id}`] : []));
  return {
    mode, selectedRoot: root?.kind ?? null, selectedDestination,
    selectedActions: selection?.plan.issues.map(({ subject, action }) => ({ issueId: subject.id, action: action.kind })) ?? [],
    planRoot: root ?? null, requestMetrics, error, limitEvent, limitGuardPassed: !limitEvent,
    stateChars: Math.max(0, limitEvent?.size.stateChars ?? 0, ...requestMetrics.map(item => item.stateChars)),
    questions: Math.max(0, limitEvent?.size.questions ?? 0, ...requestMetrics.map(item => item.questions)),
    maxChoices: Math.max(0, limitEvent?.size.maxChoices ?? 0, ...requestMetrics.map(item => item.maxChoices)),
    requestCount, latencyMs: performance.now() - started, costUsd,
    missingEvidenceCount: selection ? required.filter(id => !linkedRouteQuotes.has(id)).length : null,
    unassessedWaitingIssueIds: waiting.filter(id => !evaluatedWaiting.has(id)),
    revisitTargetCorrect: scene.expected.destination && selection
      ? root?.kind === "revisit" && selectedDestination === scene.expected.destination : null,
  };
}

type Row = Awaited<ReturnType<typeof runRuntimeMode>> & {
  scene: string; agreesWithFull: boolean | null; expectedBlocked: boolean; ok: boolean;
};
export async function compareRuntimeModes(
  scenes: readonly RuntimeScene[], port?: RuntimeComparisonPort, rows: Row[] = [],
) {
  for (const scene of scenes) {
    const planned = prepareRuntimeScene(scene);
    const full = await runRuntimeMode(scene, planned, "full", port);
    for (const mode of REAL_RUNTIME_MODES) {
      const result = mode === "full" ? full : await runRuntimeMode(scene, planned, mode, port);
      const comparable = full.planRoot !== null && result.planRoot !== null;
      const agreesWithFull = comparable
        ? isDeepStrictEqual(full.planRoot, result.planRoot) && isDeepStrictEqual(full.selectedActions, result.selectedActions)
        : null;
      const expectedBlocked = mode === "full" && scene.exceedsFull;
      const selectedExpected = result.selectedRoot === scene.expected.root &&
        (!scene.expected.destination || result.revisitTargetCorrect) &&
        (!scene.expected.action || result.selectedActions.some(row => row.action === scene.expected.action));
      const ok = expectedBlocked ? result.limitEvent?.exceeded.includes("stateChars") === true && result.requestCount === 0
        : result.limitGuardPassed && !result.error && result.selectedRoot !== null &&
          result.missingEvidenceCount === 0 && !result.unassessedWaitingIssueIds.length &&
          (port !== undefined || (!!selectedExpected && agreesWithFull !== false));
      rows.push({ scene: scene.id, ...result, agreesWithFull, expectedBlocked, ok });
    }
  }
  return rows;
}

type Report = { model: string; partial: boolean; failure: string | null; externalRequests: number; failures: number; rows: readonly Row[] };
function reportFor(rows: readonly Row[], externalRequests: number, failure: string | null = null): Report {
  return { model: JEV_COMPARISON_MODEL, partial: failure !== null, failure, externalRequests, failures: rows.filter(row => !row.ok).length, rows };
}
function reportMarkdown(report: Report) {
  return [
    "# 実ランタイムの Jev 入力方式比較", "",
    `外部リクエスト ${report.externalRequests} 件 / ${report.failures} FAIL`,
    ...(report.partial ? [`途中結果（${report.failure}）`] : []), "",
    "| 場面 | 方式 | stateChars | 設問 | 最大選択肢 | 送信 | 上限内 | ms | USD | 進め方 | 行き先 | full と一致 | 根拠欠落 | 未評価 | 再訪先一致 | 結果 |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- | --- | --- | ---: | ---: | --- | --- |",
    ...report.rows.map(row => `| ${[row.scene, row.mode, row.stateChars, row.questions, row.maxChoices, row.requestCount, row.limitGuardPassed,
      row.latencyMs.toFixed(1), row.costUsd, row.selectedRoot, row.selectedDestination, row.agreesWithFull, row.missingEvidenceCount,
      row.expectedBlocked ? null : row.unassessedWaitingIssueIds.length, row.revisitTargetCorrect,
      row.ok ? row.expectedBlocked ? "上限超過（想定内）" : "OK" : "FAIL"].map(value => value ?? "—").join(" | ")} |`),
    "",
  ].join("\n");
}

async function main(args: string[]) {
  if (args.length === 1 && args[0] === "--offline") {
    const result = reportFor(await compareRuntimeModes(runtimeComparisonScenes()), 0);
    process.stdout.write(`${JSON.stringify(result)}\n\n${reportMarkdown(result)}`);
    return result.failures ? 1 : 0;
  }
  if (args.length !== 3 || args[0] !== "--execute-live" || args[1] !== "--out" || !args[2] || args[2].startsWith("--")) {
    process.stderr.write("Usage: real-runtime-modes-compare.ts --offline | --execute-live --out <dir>\n");
    return 2;
  }
  const outDir = args[2];
  const { openLive, LiveStop } = await import("./live-core.ts");
  const rows: Row[] = [];
  let live: Awaited<ReturnType<typeof openLive>> | undefined;
  function save(failure: string | null = null) {
    const result = reportFor(rows, live?.state.jevPosts ?? 0, failure);
    writeFileSync(join(outDir, "real-runtime-modes.json"), JSON.stringify(result, null, 2), { mode: 0o600 });
    writeFileSync(join(outDir, "real-runtime-modes.md"), reportMarkdown(result), { mode: 0o600 });
    return result.failures;
  }
  try {
    const client = live = await openLive(outDir, { MAX_JEV_POSTS: 48, MAX_JEV_USD: 0.5, MAX_TERRA_POSTS: 0, MAX_TERRA_USD: 0 });
    await compareRuntimeModes(runtimeComparisonScenes(), async (request, stage) => {
      const records: Parameters<typeof client.realJev>[2] = [];
      const nativeStage: Stage = stage.startsWith("details") ? "plan_details" : "plan";
      const answers = await client.realJev(request, nativeStage, records);
      return { answers, costUsd: records[0]?.costUsd ?? null };
    }, rows);
    return save() ? 1 : 0;
  } catch (error) {
    if (!(error instanceof LiveStop)) throw error;
    save(error.message);
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => {
    process.stderr.write("real_runtime_modes_comparison_failed\n");
    process.exitCode = 1;
  });
}
