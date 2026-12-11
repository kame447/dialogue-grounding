import { captureScenes } from "./capture.ts";
import { UNSEEN_SCENES } from "./unseen-scenes.ts";

/**
 * node unseen.ts [--capture]   local capture of the seven scenes on boards b1 and b0 (no network, no key)
 * node unseen.ts --json        the same, as JSON
 * node unseen.ts --execute-live --out <dir>   paid run: parent only (see below)
 */
const args = process.argv.slice(2);
if (args.includes("--execute-live")) {
  const out = args[args.indexOf("--out") + 1];
  if (!out || out.startsWith("--")) {
    process.stderr.write("usage: node unseen.ts --execute-live --out <dir>\n");
    process.exit(2);
  }
  const { runUnseenLive } = await import("./unseen-live.ts");
  process.exitCode = await runUnseenLive(out);
} else {
  const unknown = args.filter(arg => arg !== "--capture" && arg !== "--json");
  if (unknown.length) {
    process.stderr.write(`unknown argument: ${unknown[0]}\n`);
    process.exit(2);
  }
  const reports = await captureScenes({ scenes: UNSEEN_SCENES });
  if (args.includes("--json")) {
    process.stdout.write(JSON.stringify(reports.map(({ id, checks }) => ({ id, checks })), null, 2) + "\n");
  } else {
    for (const report of reports) {
      process.stdout.write(`\n## 場面 ${report.id}: ${report.title}\n`);
      for (const check of report.checks) process.stdout.write(`${check.ok ? "ok  " : "FAIL"} ${check.name}${check.detail ? ` [${check.detail}]` : ""}\n`);
    }
  }
  process.exitCode = reports.every(report => report.checks.every(check => check.ok)) ? 0 : 1;
}
