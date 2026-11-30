import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildShards, discoverTestFiles } from "./test-shards.ts";

type Change = { status: string; path: string };
type Scope = { name: string; paths: RegExp; tests: RegExp; checks: readonly string[] };
type Selection = { mode: "full" | "focused" | "docs"; files: string[]; checks: string[]; reason: string };
const fullChecks = ["runtime", "worker", "proxy"];
// Only audited, bounded paths qualify. Unknown paths, shared runtime, data,
// security, state, storage, dependencies, and CI changes fail safe to full.
const scopes: readonly Scope[] = [
  {
    name: "participant-ui",
    paths: /^(dialogue-model\/runtime\/web\/(app\.js|index\.html|style\.css|tab-session\.js)|workers\/tangram-experiment\/build-assets\.mjs)$/u,
    tests: /^tests\/(web-|scattered-web-ui|i136-multitab-worker|i139-(explicit-start|reception-ui|reception-error-html|stale-tab)|i140-no-auto-delete|i206-stall-server-confirmed|reception-(history-ui|tab-session-client|tab-sessions-worker)|v2-(server|opening)|s5-base-http)/u,
    checks: ["assets"],
  },
  {
    name: "scripted-opening",
    paths: /^dialogue-model\/runtime\/v2\/opening-mode\.ts$/u,
    tests: /^tests\/(v2-opening|i139-explicit-start|i139-protocol-|i139-reception-worker|reception-tab-sessions-worker|v2-durable-restore|v26-issue-lead-profile|i209-independent-boundaries|participant-terra-worker-integration|part-observation-pipeline|rotation-memory-pin-reception|rotation-90-180-270-reception|rotation-legacy-bytes|prepared-observation-recipe|v26-participant-runtime|parity-failure-fixture)/u,
    checks: ["runtime", "worker"],
  },
  {
    name: "admin-render",
    paths: /^workers\/tangram-experiment\/src\/admin\/render\.ts$/u,
    tests: /^tests\/(admin-|i139-(admin-|reception-|protocol-settings-admin|protocol-worker)|i140-no-auto-delete|i159-|i180-admin|i209-independent-boundaries|grounding-no-name|jev-decision-failure-record|participant-(privacy-ablation|records|jev-tail|jev-wiring|terra-worker-)|prepared-observation-admin|reception-history-ui|rotation-90-180-270-admin|s5-base-(admin-auth|worker|http)|tangram-admin|three-figure-|v26-(admin-issue-lead|record-reporting))/u,
    checks: ["worker"],
  },
  {
    name: "v26-generation",
    paths: /^dialogue-model\/runtime\/v26\/generation\.ts$/u,
    tests: /^tests\/(v26-|v25-(generation-cleanup|profile)|participant-terra-worker-integration|participant-terra-worker-boundaries|participant-privacy-ablation|parity-failure-fixture|i184-no-cost-stop-acceptance|i209-independent-boundaries)/u,
    checks: ["runtime", "worker"],
  },
];
const document = /^(AGENTS\.md|README\.md|dialogue-model\/README\.md|workers\/(tangram-experiment|research-ai-proxy)\/README\.md|docs\/(?!review\/)[^\n]+\.md)$/u;
const newParityCapture = /^tests\/fixtures\/parity-verify\/failure-path-[a-z0-9-]+\/(capture-metadata|producer-records)\.json$/u;

export function parseChanges(raw: string): Change[] {
  if (!raw) return [];
  const parts = raw.split("\0");
  if (parts.pop() !== "" || parts.length % 2) throw new Error("Invalid git name-status output");
  const changes: Change[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    if (!/^[AMDTU]$/u.test(parts[i]) || !parts[i + 1]) throw new Error("Unexpected git change status");
    changes.push({ status: parts[i], path: parts[i + 1] });
  }
  return changes;
}

export function selectTests(changes: readonly Change[], all: readonly string[], forceFull = false): Selection {
  const full = (reason: string): Selection => ({ mode: "full", files: [...all], checks: [...fullChecks], reason });
  if (forceFull) return full("full requested or no trustworthy baseline");
  const selected = new Set<string>();
  const checks = new Set<string>();
  const reasons = new Set<string>();
  const known = new Set(all);
  for (const { status, path } of changes) {
    if (document.test(path) && /^[AMD]$/u.test(status)) continue;
    if (!/^[AM]$/u.test(status)) return full("removed or changed file type: " + path);
    if (known.has(path)) { selected.add(path); reasons.add("changed tests"); continue; }
    if (status === "A" && newParityCapture.test(path)) {
      const test = "tests/parity-failure-fixture.test.ts";
      if (!known.has(test)) return full("missing parity fixture test");
      selected.add(test); reasons.add("new parity capture"); continue;
    }
    const scope = scopes.find(rule => rule.paths.test(path));
    if (!scope) return full("unclassified or shared path: " + path);
    const matches = all.filter(file => scope.tests.test(file));
    if (!matches.length) return full("no tests found for scope: " + scope.name);
    for (const file of matches) selected.add(file);
    for (const check of scope.checks) checks.add(check);
    reasons.add(scope.name);
  }
  return { mode: selected.size ? "focused" : "docs", files: [...selected].sort(), checks: [...checks].sort(),
    reason: [...reasons].join(", ") || "documentation only or empty diff" };
}

function git(args: string[]): string | undefined {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : undefined;
}
function ancestor(base: unknown): base is string {
  return typeof base === "string" && /^[0-9a-f]{40}$/u.test(base) &&
    spawnSync("git", ["merge-base", "--is-ancestor", base, "HEAD"]).status === 0;
}
export function chooseBaseline(event: string, pullBase: unknown, head: string, successful: readonly string[],
  isAncestor: (sha: unknown) => sha is string = ancestor): string | undefined {
  if (event === "pull_request") return isAncestor(pullBase) ? pullBase : undefined;
  if (event !== "push") return undefined;
  // A failed/skipped predecessor is not a baseline. Select the newest
  // successful *main push* ancestor, not an arbitrary successful PR run.
  return successful.find(sha => sha !== head && isAncestor(sha));
}
function successfulMainHeads(): string[] {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/u.test(repo)) return [];
  const result = spawnSync("gh", ["api", "--method", "GET",
    `repos/${repo}/actions/workflows/dialogue-runtime-tests.yml/runs`,
    "-f", "branch=main", "-f", "event=push", "-f", "status=success", "-f", "per_page=50"],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) return [];
  try {
    const { workflow_runs: runs } = JSON.parse(result.stdout);
    return runs.filter((r: any) => r.event === "push" && r.head_branch === "main" &&
      r.status === "completed" && r.conclusion === "success" && r.head_repository?.full_name === repo)
      .map((r: any) => r.head_sha);
  } catch { return []; }
}

function main() {
  const event = process.env.GITHUB_EVENT_NAME ?? "";
  const payload = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : {};
  const head = git(["rev-parse", "HEAD"])?.trim() ?? "";
  const base = chooseBaseline(event, payload.pull_request?.base?.sha, head, event === "push" ? successfulMainHeads() : []);
  const raw = base ? git(["diff", "--name-status", "-z", "--no-renames", base, "HEAD", "--"]) : undefined;
  const files = discoverTestFiles(process.cwd());
  let selection: Selection;
  try { selection = selectTests(raw === undefined ? [] : parseChanges(raw), files, raw === undefined); }
  catch { selection = selectTests([], files, true); }
  const requested = Number(process.env.SHARD_COUNT ?? "4");
  if (!Number.isSafeInteger(requested) || requested < 1) throw new Error("Invalid shard count");
  const count = selection.files.length ? Math.min(requested, selection.files.length) : 0;
  const shards = count ? buildShards(selection.files, count) : [];
  console.error(`CI ${selection.mode}: ${selection.files.length}/${files.length} files; ${selection.reason}; base=${base ?? "none"}`);
  if (base) console.error(`Compared ${base} to ${head}`);
  console.error(selection.files.join("\n"));
  for (const [key, value] of Object.entries({
    mode: selection.mode, count, matrix: JSON.stringify(count ? shards.map((_, i) => i + 1) : [1]),
    shards: JSON.stringify(shards), files: JSON.stringify(selection.files), has_checks: String(selection.checks.length > 0),
    ...Object.fromEntries(["runtime", "worker", "proxy", "assets"].map(key => [key, String(selection.checks.includes(key))])),
  })) console.log(key + "=" + value);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
