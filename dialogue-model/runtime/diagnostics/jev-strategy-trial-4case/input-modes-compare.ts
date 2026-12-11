import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  JEV_COMPARISON_MODEL, JEV_INPUT_MODES, runJevInputMode,
} from "../../jev-strategy-trial/jev-input-modes.ts";
import type { JevInputCase, JevLedgerRow, JevModePort } from "../../jev-strategy-trial/jev-input-modes.ts";
import type { TrialAttempt } from "../../jev-strategy-trial/memory.ts";
import type { QuoteRef } from "../../jev-strategy-trial/evidence.ts";
import type { PublicTurn } from "../../v26/contract.ts";

type Scene = Readonly<{
  id: string;
  input: JevInputCase;
  expected: "consult" | "revisit" | "hold" | "practical" | "repair_now";
  target: string;
  arrival: string | null;
  requiredEvidence: readonly QuoteRef["id"][];
  exceedsFull: boolean;
}>;
const TASK = "二人で図形を照合し、同じ図形には同じ名前を付けます。";
const quoteOf = ({ turn, speaker, text }: PublicTurn): QuoteRef => ({
  turn, speaker, text, start: 0, end: text.length, id: `q_${turn}_0_${text.length}`,
});

function row(id: string, point: string, status: JevLedgerRow["status"], quotes: readonly QuoteRef[], carry: boolean): JevLedgerRow {
  const figures = [`s-${String(Number(id.slice(1)) % 30 + 1).padStart(4, "0")}`];
  const attempts: TrialAttempt[] = quotes.map((quote, index) => {
    const base = { id: `${id}_attempt_${index}`, turn: quote.turn, evidence: [quote.id] };
    return carry && index === quotes.length - 1
      ? { ...base, kind: "carry", origin: { kind: "ai" }, destination: { kind: "figure", figureId: "s-0002" } }
      : { ...base, kind: "repair_now" };
  });
  return {
    issue: { id, point, figures, evidence: quotes.map(quote => quote.id), attempts, resolution: null, parentCoverage: [] },
    status, publicEvidence: quotes, assessed: [],
  };
}

function control(id: string, expected: Scene["expected"], transcript: string[], point: string): Scene {
  const publicTurns = transcript.map((text, index): PublicTurn => ({
    turn: index + 1, speaker: (transcript.length - index) % 2 ? "human" : "ai", text,
  }));
  const quotes = publicTurns.slice(0, -1).map(quoteOf);
  const waiting = expected === "revisit";
  const ledger = [row("o0", point, waiting ? "waiting" : "involved", quotes, waiting)];
  return {
    id, input: { task: TASK, publicTurns, ledger }, expected,
    target: "o0", arrival: waiting ? "o0" : null,
    requiredEvidence: quotes.slice(-1).map(quote => quote.id), exceedsFull: false,
  };
}

function longScene(revisit: boolean): Scene {
  const publicTurns: PublicTurn[] = [];
  const ledger: JevLedgerRow[] = [];
  const surfaces = ["左上の斜めの縁", "右の垂直に近い辺", "下側の張り出し", "中央付近の小さな谷"];
  for (let index = 0; index < 50; index++) {
    const feature = index === 0 ? "鳥のくちばしの角度" : `${index + 1}番目に話題にした形の${surfaces[index % surfaces.length]}`;
    const excerpts = [
      `${feature}について確認したいです。手元では角が少し丸い形に見えるので、上下の向きをそろえて比べたいです。`,
      `${feature}ですね。私の向きだと隣の辺との境目がはっきり見えますが、同じ位置を指しているか確かめたいです。`,
      `${feature}の隣は長い辺です。角度はまだ同じとは言い切れないので、その点は待ってください。`,
      `${feature}はいったん置きましょう。別の形を先に照合したあと、まだ決まっていなければ確認しましょう。`,
    ];
    const turns = excerpts.map((text, offset): PublicTurn => ({
      turn: publicTurns.length + offset + 1, speaker: offset % 2 ? "ai" : "human", text,
    }));
    publicTurns.push(...turns);
    ledger.push(row(`o${index}`, feature, !revisit && index === 49 ? "involved" : "waiting", turns.map(quoteOf), revisit || index !== 49));
  }
  if (revisit) publicTurns.push({
    turn: publicTurns.length + 1, speaker: "ai", text: "ほかの図形の呼び名はそろいましたね。最後の座った形は「座るラクダ」でどうですか。",
  });
  publicTurns.push({ turn: publicTurns.length + 1, speaker: "human", text: revisit
    ? "はい、座るラクダで決まりですね。"
    : "いまの形の右の縁は確かに垂直ですか？ 私の向きからは斜めに見えています。" });
  const selected = revisit ? ledger[0] : ledger[49];
  return {
    id: revisit ? "over-limit-old-revisit" : "over-limit-50x4",
    input: { task: TASK, publicTurns, ledger },
    expected: revisit ? "revisit" : "repair_now", target: selected.issue.id, arrival: revisit ? selected.issue.id : null,
    requiredEvidence: [selected.publicEvidence[0].id], exceedsFull: true,
  };
}

export function inputComparisonScenes(): Scene[] {
  return [
    control("stall-consult", "consult", [
      "鳥らしい形は二つあるのでまだどちらか分かりません。",
      "先が平らで、首が後ろへ伸びています。そちらにもありますか？",
      "何度見ても二つともそう見えます。ここからどう照合していきましょうか。",
    ], "似た二つの鳥をどう区別するか"),
    control("P2-revisit", "revisit", [
      "鳥の首の角度だけ違って見えます。ほかの形を先に決めましょう。",
      "鳥の首はあとで比べましょう。座っている形は座るラクダでどうですか。",
      "はい、座るラクダで決まりですね。",
    ], "以前に持ち越した鳥の首の角度"),
    control("P5-small-difference", "practical", [
      "こぶが二つある座った形は、こちらでは首が少し傾いています。",
      "大枠は同じ座った形ですね。首の角度だけ少し違いますが、呼び名はそろえられそうです。",
    ], "共有済みの図形で残る首の傾きの微差"),
    control("P3-hold", "hold", [
      "私の図形は細長いです。",
      "どの辺が長く見えますか？",
      "右側が長くて上は平らです。立っているようにも見えます。",
    ], "新しい見立てを受けた照合"),
    longScene(false), longScene(true),
  ];
}

function fixturePort(scene: Scene): JevModePort {
  return async ({ request }, model) => {
    if (model !== JEV_COMPARISON_MODEL) throw new Error("unexpected_fixture_model");
    const answers = Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
      const labels = Object.keys(criteria);
      let chosen: string;
      if (field === "strategy") chosen = scene.expected;
      else if (field === "arrival") chosen = scene.arrival ? `i_${scene.arrival}` : labels[0];
      else if (field === "target") chosen = `i_${scene.target}`;
      else if (field === `issue_${scene.target}`) chosen = scene.expected === "revisit" ? "unrelated" : scene.expected;
      else if (field.startsWith("issue_")) chosen = "unrelated";
      else chosen = labels[0];
      if (!Object.hasOwn(criteria, chosen)) throw new Error("missing_fixture_choice");
      return [field, { type: "choice", choice: chosen, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === chosen)])) }];
    }));
    return { answers, costUsd: 0 };
  };
}

export async function compareInputModes(
  scenes: readonly Scene[], live?: JevModePort, stopReasonFor?: (error: unknown) => string | null,
) {
  const rows: (Awaited<ReturnType<typeof runJevInputMode>> & {
    scene: string; missingEvidence: readonly QuoteRef["id"][] | null; missingOpen: string[];
    missedExpectedIssue: boolean | null; expectedRevisit: boolean; correctRevisit: boolean | null; agreesWithFull: boolean | null;
    expectedBlocked: boolean; ok: boolean;
  })[] = [];
  let stopReason: string | null = null;
  try {
    for (const scene of scenes) {
      const port = live ?? fixturePort(scene);
      const full = await runJevInputMode(scene.input, "full", port);
      for (const mode of JEV_INPUT_MODES) {
        const result = mode === "full" ? full : await runJevInputMode(scene.input, mode, port);
        const expectedRevisit = scene.arrival !== null;
        const missingEvidence = result.selection ? scene.requiredEvidence.filter(id => !result.presentedQuoteIds.includes(id)) : null;
        const missingOpen = result.unassessedIssueIds;
        const correctRevisit = result.selection ? result.selection.arrival === scene.arrival : null;
        const missedExpectedIssue = result.selection ? (expectedRevisit
          ? result.selection.arrival !== scene.target
          : result.selection.target !== scene.target || result.assessments[scene.target] === "unrelated") : null;
        const agreesWithFull = full.selection && result.selection ? full.selection.strategy === result.selection.strategy : null;
        const expectedBlocked = scene.exceedsFull && mode === "full";
        const ok = expectedBlocked
          ? result.limitEvent?.exceeded.includes("stateChars") === true && result.requestCount === 0
          : result.limitGuardPassed && result.selection !== null && !result.error && !missingOpen.length &&
            (live !== undefined || (result.selection.strategy === scene.expected &&
              missedExpectedIssue === false && correctRevisit === true &&
              (mode === "compact" || !missingEvidence?.length)));
        rows.push({ scene: scene.id, ...result, missingEvidence, missingOpen, missedExpectedIssue, expectedRevisit, correctRevisit, agreesWithFull, expectedBlocked, ok });
      }
    }
  } catch (error) {
    stopReason = stopReasonFor?.(error) ?? null;
    if (stopReason === null) throw error;
  }
  const agreementByMode = Object.fromEntries(JEV_INPUT_MODES.map(mode => {
    const compared = rows.filter(row => row.mode === mode && row.agreesWithFull !== null);
    return [mode, { compared: compared.length, rate: compared.length ? compared.filter(row => row.agreesWithFull).length / compared.length : null }];
  }));
  return {
    model: JEV_COMPARISON_MODEL, execution: live ? "live" : "offline_fixture",
    externalRequests: live ? rows.reduce((total, row) => total + row.requestCount, 0) : 0,
    failures: rows.filter(row => !row.ok).length,
    ...(stopReason !== null && { partial: true, stopReason }),
    agreementByMode, rows,
  };
}

type Report = Awaited<ReturnType<typeof compareInputModes>>;
function markdown(report: Report) {
  const cell = (value: unknown) => value === null ? "—" : String(value);
  return [
    `# Jev 入力方式の比較（${report.execution}）`, "",
    `外部リクエスト ${report.externalRequests} 件 / ${report.failures} FAIL`, "",
    ...(report.partial ? [`途中終了（${report.stopReason}）`, ""] : []),
    "| 場面 | 方式 | stateChars | 設問 | 最大選択肢 | リクエスト数 | 上限内 | ms | USD | full と一致 | 論点に紐づく証拠の欠落数 | 未評価論点 | 期待論点の見落とし | 再訪先一致 | 結果 |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- | ---: | ---: | --- | --- | --- |",
    ...report.rows.map(row => `| ${[row.scene, row.mode, row.stateChars, row.questions, row.maxChoices, row.requestCount,
      row.limitGuardPassed, row.latencyMs.toFixed(1), row.costUsd, row.agreesWithFull, row.missingEvidence?.length ?? null,
      row.expectedBlocked ? null : row.missingOpen.length, row.missedExpectedIssue, row.expectedRevisit ? row.correctRevisit : null,
      row.ok ? row.expectedBlocked ? "上限超過（想定内）" : "OK" : "FAIL"].map(cell).join(" | ")} |`),
    "", "## full との方略一致率", "",
    ...Object.entries(report.agreementByMode).map(([mode, { rate, compared }]) => `- ${mode} ${rate === null ? "—" : `${(rate * 100).toFixed(1)}%`}（${compared} 場面）`),
    "",
  ].join("\n");
}

async function main(args: string[]) {
  if (args.length === 1 && args[0] === "--offline") {
    const report = await compareInputModes(inputComparisonScenes());
    process.stdout.write(`${JSON.stringify(report)}\n\n${markdown(report)}`);
    return report.failures ? 1 : 0;
  }
  if (args.length !== 3 || args[0] !== "--execute-live" || args[1] !== "--out" || !args[2] || args[2].startsWith("--")) {
    process.stderr.write("Usage: input-modes-compare.ts --offline | --execute-live --out <dir>\n");
    return 2;
  }
  const outDir = args[2];
  const { LiveStop, openLive } = await import("./live-core.ts");
  try {
    const live = await openLive(outDir, { MAX_JEV_POSTS: 48, MAX_JEV_USD: 0.5, MAX_TERRA_POSTS: 0, MAX_TERRA_USD: 0 });
    const report = await compareInputModes(inputComparisonScenes(), async ({ request }) => {
      const records: Parameters<typeof live.realJev>[2] = [];
      const answers = await live.realJev(request, "plan", records);
      return { answers, costUsd: records[0]?.costUsd ?? null };
    }, error => error instanceof LiveStop ? error.message : null);
    writeFileSync(join(outDir, "input-modes.json"), JSON.stringify({ ...report, externalRequests: live.state.jevPosts }, null, 2), { mode: 0o600 });
    writeFileSync(join(outDir, "input-modes.md"), markdown({ ...report, externalRequests: live.state.jevPosts }), { mode: 0o600 });
    if (report.partial) process.stderr.write(`${report.stopReason}\n`);
    return report.partial || report.failures ? 1 : 0;
  } catch (error) {
    if (!(error instanceof LiveStop)) throw error;
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => {
    process.stderr.write("input_modes_comparison_failed\n");
    process.exitCode = 1;
  });
}
