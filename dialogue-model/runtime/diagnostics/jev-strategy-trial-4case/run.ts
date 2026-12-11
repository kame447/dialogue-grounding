import { captureScenes } from "./capture.ts";

/**
 * node run.ts            local capture of scenes A, B, C1, C2 (no network, no key)
 * node run.ts --json     the same, as JSON
 * node run.ts --live     refused: no approved live route exists for this trial yet
 */
const args = process.argv.slice(2);
if (args.includes("--live")) {
  process.stderr.write("live は未実装です。承認済みの経路・上限・研究者の承認が必要で、この実行器は送信しません。\n");
  process.exit(2);
}
const reports = await captureScenes();
if (args.includes("--json")) {
  process.stdout.write(JSON.stringify(reports.map(({ id, checks, conditions }) => ({
    id, checks, conditions: conditions.map(({ calls, generationBytes: _, ...rest }) => ({ ...rest, calls: calls.map(({ body: __, ...call }) => call) })),
  })), null, 2) + "\n");
} else {
  for (const report of reports) {
    process.stdout.write(`\n## 場面 ${report.id}: ${report.title}\n`);
    for (const check of report.checks) process.stdout.write(`${check.ok ? "ok  " : "FAIL"} ${check.name}${check.detail ? ` [${check.detail}]` : ""}\n`);
  }
}
process.exitCode = reports.every(report => report.checks.every(check => check.ok)) ? 0 : 1;
