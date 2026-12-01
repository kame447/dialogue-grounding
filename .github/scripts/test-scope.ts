import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildShards, discoverTestFiles } from "./test-shards.ts";

type Change = { status: string; path: string };
type Scope = { name: string; paths: RegExp; tests: RegExp; checks: readonly string[] };
type Selection = { mode: "full" | "focused" | "docs" | "reused"; files: string[]; checks: string[]; reason: string };
const statePath = "dialogue-model/runtime/v2/naming-task-v2.mjs";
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
    tests: /^tests\/(v2[6789]-|v30-|v25-(generation-cleanup|profile)|participant-terra-worker-integration|participant-terra-worker-boundaries|participant-privacy-ablation|parity-failure-fixture|i184-no-cost-stop-acceptance|i209-independent-boundaries)/u,
    checks: ["runtime", "worker"],
  },
];
// Only the reply-waiting display flag is a narrowly audited state projection.
// Include the API, browser, privacy, persistence and recovery boundaries.
const stateScope: Scope = {
  name: "participant-reply-display", paths: /^dialogue-model\/runtime\/v2\/naming-task-v2\.mjs$/u,
  tests: /^tests\/(web-|scattered-web-ui|human-message-queue|i136-|i139-|i140-|i180-figure-selection-log-restore|i184-|i206-|i209-|participant-|reception-|s5-base-|tangram-|three-figure-.*worker|v2-|v26-(participant-runtime|issue-lead-profile|deferred-qa)|local-server-persist|persist-|runbook-local-|naming-task|turn-latency|part-observation-pipeline|parity-failure-fixture|rotation-90-180-270-(admin-worker|reception)|rotation-memory-pin-reception)/u,
  checks: ["runtime", "worker"],
};

// A replyPending-only edit must preserve all other bytes (including recovery,
// public history, privacy, submission and persistence). Only a boolean expression
// over existing public-status inputs qualifies. General getState edits do not.
export function stateProjectionOnly(before: string, after: string): boolean {
  const start = "    getState() {\n      scheduleRecovery();\n";
  const end = "      });\n    },\n    async submitHuman({ names }) {";
  function normalize(source: string): string | undefined {
    const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
    if (a < 0 || b < 0 || source.lastIndexOf(start) !== a || source.lastIndexOf(end) !== b) return undefined;
    let block = source.slice(a + start.length, b);
    const field = /^        busy: thinking, replyPending,$/mu;
    const declaration = /^(?:      \/\/[^\n]*\n)*      const replyPending = ([^;\n]+);\n/mu;
    const match = declaration.exec(block);
    if (!match) return block.includes("replyPending") ? undefined : source;
    // Reject side effects, function calls, unknown variables, and private data.
    const tokens = match[1].replace(/\b(?:pendingPublicationId\s*(?:!==|===)\s*null|(?:snapshot\.pendingHumanEventIds\.length|cutoff)\s*(?:!==|===|>=|<=|>|<)\s*[0-9]+|closedDurable|openingUnavailable|recovering|thinking|savingSubmission|true|false)\b/gu, "#").replace(/\s/gu, "");
    if (!/^(?:#|!|&&|\|\||[()])+$/u.test(tokens) || /(?:#|\))\(/u.test(tokens) || !field.test(block)) return undefined;
    block = block.replace(declaration, "").replace(field, "        busy: thinking,");
    if (block.includes("replyPending")) return undefined;
    return source.slice(0, a + start.length) + block + source.slice(b);
  }
  const a = normalize(before), b = normalize(after);
  return before !== after && a !== undefined && a === b;
}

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

export function selectTests(changes: readonly Change[], all: readonly string[], forceFull = false, projectionOnly = false): Selection {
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
    const scope = projectionOnly && status === "M" && path === statePath ? stateScope : scopes.find(rule => rule.paths.test(path));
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
const workflowPath = ".github/workflows/dialogue-runtime-tests.yml";
const shaPattern = /^[0-9a-f]{40}$/u;
const idPattern = /^[1-9][0-9]*$/u;
type Proof = { schema: 1; tree: string; base: string; head: string; baseline: string; runId: string; attempt: string };
type Run = { id: number; run_attempt: number; event: string; status: string; conclusion: string; path: string; head_sha: string;
  head_repository?: { full_name?: string }; repository?: { full_name?: string } };

export function reusableRun(runs: readonly Run[], expected: Pick<Proof, "tree" | "base" | "head" | "baseline">, repo: string,
  readProof: (id: string, attempt: string) => unknown): string | undefined {
  // A PR result may cover a main merge only if its base has already passed
  // main CI, the merged tree is identical, and the same trusted workflow ran.
  if (expected.base !== expected.baseline || !Object.values(expected).every(v => shaPattern.test(v))) return undefined;
  for (const run of runs) {
    const id = String(run.id), attempt = String(run.run_attempt);
    if (!idPattern.test(id) || !idPattern.test(attempt) || run.event !== "pull_request" || run.status !== "completed" ||
        run.conclusion !== "success" || run.path !== workflowPath || run.head_sha !== expected.head ||
        run.head_repository?.full_name !== repo || run.repository?.full_name !== repo) continue;
    let proof: unknown;
    try { proof = readProof(id, attempt); } catch { continue; }
    if (!proof || typeof proof !== "object") continue;
    const p = proof as Partial<Proof>;
    if (p.schema === 1 && p.runId === id && p.attempt === attempt && p.tree === expected.tree &&
        p.base === expected.base && p.head === expected.head && p.baseline === expected.baseline) return id;
  }
  return undefined;
}
function readProofArtifact(repo: string, id: string, attempt: string): unknown {
  const dir = mkdtempSync(join(tmpdir(), "dialogue-ci-proof-"));
  try {
    const result = spawnSync("gh", ["run", "download", id, "--repo", repo, "--name", `ci-proof-${attempt}`, "--dir", dir],
      { encoding: "utf8", timeout: 15000, maxBuffer: 1024 * 1024 });
    if (result.status !== 0) return undefined;
    return JSON.parse(readFileSync(join(dir, "ci-proof.json"), "utf8"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
function reusableMainResult(changes: readonly Change[], base: string | undefined, tree: string): string | undefined {
  // The implementation of CI itself must be validated anew on main.
  if (!base || changes.some(c => c.path.startsWith(".github/"))) return undefined;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/u.test(repo)) return undefined;
  const parents = git(["rev-list", "--parents", "-n", "1", "HEAD"])?.trim().split(" ");
  if (parents?.length !== 3 || parents[1] !== base || !shaPattern.test(parents[2])) return undefined;
  const result = spawnSync("gh", ["api", "--method", "GET", `repos/${repo}/actions/workflows/dialogue-runtime-tests.yml/runs`,
    "-f", "event=pull_request", "-f", "status=success", "-f", `head_sha=${parents[2]}`, "-f", "per_page=10"],
    { encoding: "utf8", timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) return undefined;
  try {
    const { workflow_runs: runs } = JSON.parse(result.stdout);
    return reusableRun(runs, { tree, base: parents[1], head: parents[2], baseline: base }, repo, (id, attempt) => readProofArtifact(repo, id, attempt));
  } catch { return undefined; }
}
function successfulMainHeads(): string[] {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/u.test(repo)) return [];
  const result = spawnSync("gh", ["api", "--method", "GET",
    `repos/${repo}/actions/workflows/dialogue-runtime-tests.yml/runs`,
    "-f", "branch=main", "-f", "event=push", "-f", "status=success", "-f", "per_page=50"],
    { encoding: "utf8", timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
  if (result.status !== 0) return [];
  try {
    const { workflow_runs: runs } = JSON.parse(result.stdout);
    return runs.filter((r: any) => r.event === "push" && r.head_branch === "main" &&
      r.status === "completed" && r.conclusion === "success" && r.path === workflowPath &&
      r.head_repository?.full_name === repo && r.repository?.full_name === repo)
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
  let selection: Selection, reused = "", proof = "";
  const tree = git(["rev-parse", "HEAD^{tree}"])?.trim() ?? "";
  try {
    const changes = raw === undefined ? [] : parseChanges(raw);
    const before = changes.some(c => c.path === statePath && c.status === "M") && base ? git(["show", `${base}:${statePath}`]) : undefined;
    const after = before !== undefined ? git(["show", `HEAD:${statePath}`]) : undefined;
    const projectionOnly = before !== undefined && after !== undefined && stateProjectionOnly(before, after);
    selection = selectTests(changes, files, raw === undefined, projectionOnly);
    if (event === "push" && raw !== undefined) reused = reusableMainResult(changes, base, tree) ?? "";
    if (reused) selection = { mode: "reused", files: [], checks: [], reason: "identical tree passed PR CI run " + reused };
  } catch { selection = selectTests([], files, true); reused = ""; }
  // Only the tested synthetic merge commit (not the PR head tree) is evidence.
  const pull = payload.pull_request;
  const runId = process.env.GITHUB_RUN_ID ?? "", attempt = process.env.GITHUB_RUN_ATTEMPT ?? "";
  if (event === "pull_request" && base && base === pull?.base?.sha && pull?.base?.ref === "main" &&
      pull?.head?.repo?.full_name === process.env.GITHUB_REPOSITORY && pull?.base?.repo?.full_name === process.env.GITHUB_REPOSITORY &&
      shaPattern.test(tree) && shaPattern.test(pull?.head?.sha ?? "") && idPattern.test(runId) && idPattern.test(attempt)) {
    proof = JSON.stringify({ schema: 1, tree, base, head: pull.head.sha, baseline: base, runId, attempt } satisfies Proof);
  }
  const requested = Number(process.env.SHARD_COUNT ?? "4");
  if (!Number.isSafeInteger(requested) || requested < 1) throw new Error("Invalid shard count");
  const count = selection.files.length ? Math.min(requested, selection.files.length) : 0;
  const shards = count ? buildShards(selection.files, count) : [];
  console.error(`CI ${selection.mode}: ${selection.files.length}/${files.length} files; ${selection.reason}; base=${base ?? "none"}`);
  if (base) console.error(`Compared ${base} to ${head}`);
  console.error(selection.files.join("\n"));
  for (const [key, value] of Object.entries({
    mode: selection.mode, reused_run: reused, proof, count, matrix: JSON.stringify(count ? shards.map((_, i) => i + 1) : [1]),
    shards: JSON.stringify(shards), files: JSON.stringify(selection.files), has_checks: String(selection.checks.length > 0),
    ...Object.fromEntries(["runtime", "worker", "proxy", "assets"].map(key => [key, String(selection.checks.includes(key))])),
  })) console.log(key + "=" + value);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
