import { runLive } from "./live-core.ts";
import type { LiveRow } from "./live-core.ts";
import { SCENES } from "./scenes.ts";

/**
 * Limited live run of the four first scenes on board b0. It is executed by the parent only, never by an implementation
 * child. Without `--execute-live --out <dir>` it exits with 2 before reading any file or touching the network.
 *
 *   node live-run.ts --execute-live --out <dir>
 */
const REPS = 3;

function criteria({ rows, reps, leakDetected }: Readonly<{ rows: readonly LiveRow[]; reps: number; leakDetected: boolean }>) {
  type Condition = LiveRow["conditions"][number];
  const by = (id: string) => rows.filter(row => row.scene === id);
  const mean = (values: (number | null)[]) => { const kept = values.filter((value): value is number => value !== null); return kept.length ? kept.reduce((a, b) => a + b, 0) / kept.length : null; };
  // Marginal P3 = P(stay) * P(hold | stay), with a missing plan stage counting as 0 over all REPS; conditional P3 uses
  // the repetitions where ② chose stay.
  const marginal = (id: string) => by(id).reduce((sum, row) => sum + (row.holdProb !== null && row.stayProb !== null ? row.stayProb * row.holdProb : 0), 0) / reps;
  const conditional = (id: string) => { const stay = by(id).filter(row => row.choseStay); return { n_stay: stay.length, P3_given_stay: mean(stay.map(row => row.holdProb)) }; };
  const A = mean(by("A").map(row => row.holdProb)), C2 = mean(by("C2").map(row => row.holdProb));
  const all3 = (list: readonly LiveRow[], test: (row: LiveRow) => boolean) => list.length === reps && list.every(test);
  const nonEmpty = (condition: Condition) => !!condition.terraText?.trim();
  return {
    A_meanHoldProb: A, C2_meanHoldProb: C2,
    A_minus_C2_holdProb: A !== null && C2 !== null ? A - C2 : null,
    A_marginalP3: marginal("A"), C2_marginalP3: marginal("C2"), A_minus_C2_marginalP3: marginal("A") - marginal("C2"),
    A_conditionalP3: conditional("A"), C2_conditionalP3: conditional("C2"),
    diffGt010: A !== null && C2 !== null ? A - C2 > 0.10 : false,
    B_allOff3of3: all3(by("B"), row => row.stages.length === 1 && row.stages[0] === "prestage" && row.conditions.every(c => c.branch === "ordinary")),
    C1_allRepairNow3of3: all3(by("C1"), row => row.conditions.every(c => c.actions.includes("repair_now") && nonEmpty(c))),
    C2_allRepairNowNoSecondHold3of3: all3(by("C2"), row => row.conditions[0].actions.includes("repair_now") && !row.conditions[0].actions.includes("hold")),
    noThirdStageExclusionsViolated: !rows.some(row => row.exclusionViolated),
    noLeaksDetected: !leakDetected,
  };
}

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outDir = outIndex >= 0 ? args[outIndex + 1] : undefined;
if (!args.includes("--execute-live") || !outDir || outDir.startsWith("--")) {
  process.stderr.write("使い方: node live-run.ts --execute-live --out <dir>（親エージェントのみが実行する。引数なしでは何も読まず、送信しない）\n");
  process.exit(2);
}
process.exitCode = await runLive(outDir, {
  scenes: SCENES,
  limits: { REPS, MAX_JEV_POSTS: 40, MAX_JEV_USD: 0.50, MAX_TERRA_POSTS: 25, MAX_TERRA_USD: 0.50 },
  criteria,
});
