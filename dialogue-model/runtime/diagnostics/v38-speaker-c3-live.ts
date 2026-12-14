// Local, one-shot entry point. No startup effects on import. No custom scenario or model flags.
import {
  closeSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadConfig } from "../config.mjs";
import { EXTRACTION_DETAILED_FAILURES } from "../jev-strategy-trial/extraction-contract.ts";
import { EXTRACTION_SYSTEM_PROMPT } from "../jev-strategy-trial/extraction-prompt.ts";
import { createDiagnosticBudget } from "./v38-extraction-paired.ts";
import { C3_SYSTEM_PROMPT } from "./v38-speaker-c3.ts";
import { SPEAKER_CASES, SPEAKER_PLAN, actionUnits, spansFor } from "./v38-speaker-c3-fixtures.ts";
import { ALLOCATION, BASE_URL, FIRST_ONLY, MODEL, runSpeakerComparison } from "./v38-speaker-c3-paired.ts";

const labels = new Set<string>([
  ...EXTRACTION_DETAILED_FAILURES, ...SPEAKER_CASES.map(c => c.id),
  "C", "C3", "human", "ai", "fallback_whole", "unassessed", "absent", "present", "unknown",
  "preflight", "transport", "envelope", "syntax", "alignment", "recovery",
  "stop", "length", "other", "budget", "model", "endpoint", "evidence", "record", "unexpected",
]);
const keys = new Set((
  "total extraction spentBefore dialogueReserved posts stop paired arms rows arm scheduled completed missing " +
  "accepted exactCopy overflow exactMatch fixed expectedObserved planned canonical unmatched controls evidence " +
  "separated cutsObserved over under covered lost tokensIn tokensOut unknownUsage slot id speaker control " +
  "targetLength started postSeq attempt httpStatus modelVerified result ok code stage elapsedMs finish refusal " +
  "rawJsonOk syntaxCode fenceStripped strictLocalOk overflowDeclared contextOnlyCopy spans fallback score " +
  "splitIndex variableMatched variableExpected variablePredicted canonicalUnmatched canonicalOver canonicalUnder " +
  "expected promoted fullPoints actionCuts actionHits outsideGap overlap variableOver variableUnder fixedOver " +
  "gapCount gapUnits totalMs"
).split(" "));

// Only projected local records go through this sink. No provider text, model errors or arbitrary strings.
export function safeLine(value: unknown, secret: string) {
  function check(v: unknown): void {
    if (v === null || typeof v === "boolean" || typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ||
        typeof v === "string" && labels.has(v)) return;
    if (v && typeof v === "object" && (Object.getPrototypeOf(v) === Object.prototype || Array.isArray(v))) {
      for (const [k, desc] of Object.entries(Object.getOwnPropertyDescriptors(v))) {
        if (!("value" in desc) || (Array.isArray(v) ? !/^(?:length|[0-9]+)$/u.test(k) : !keys.has(k))) {
          throw Error("unsafe_record");
        }
        check(desc.value);
      }
      return;
    }
    throw Error("unsafe_record");
  }
  check(value);
  const text = JSON.stringify(value);
  if (text.includes(secret) || /[^ -~]|\\|data:image|base64|image_url|##|s-[0-9a-f]{4}/iu.test(text)) {
    throw Error("unsafe_record");
  }
  return text + "\n";
}

const sha = (data: string) => createHash("sha256").update(data, "utf8").digest("hex");
const pretty = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const read = (path: string) => readFileSync(path, "utf8");
function exclusive(path: string, content: string) {
  writeFileSync(path, content, { flag: "wx", mode: 0o600, flush: true });
}

function installation() {
  const root = process.cwd();
  const dir = join(root, "private", "v38-speaker-c3-20261214");
  const branch = git("branch", "--show-current");
  if (process.platform !== "darwin" || root !== realpathSync(fileURLToPath(new URL("../../../", import.meta.url))) ||
      realpathSync(dir) !== dir || (statSync(dir).mode & 0o777) !== 0o700 ||
      !branch.startsWith("exp/v38-speaker-c3-") || git("status", "--porcelain") !== "") {
    throw Error("wrong_installation");
  }
  const inputs = pretty(SPEAKER_CASES.map(c => ({
    id: c.id, first: c.first, prefix: c.prefix, target: c.target, control: c.control,
    alternatives: c.rubric.acceptableSplits.map(spansFor), points: c.rubric.splitPointIds,
    actionSpans: spansFor(actionUnits(c)),
  })));
  const freeze = pretty({
    request: 31123, root, branch, commit: git("rev-parse", "HEAD"), node: process.version,
    protocolSha256: sha(read(join(dir, "protocol.md"))), corpusSha256: sha(inputs),
    C: sha(EXTRACTION_SYSTEM_PROMPT), C3: sha(C3_SYSTEM_PROMPT), model: MODEL, spec: FIRST_ONLY,
    budget: ALLOCATION, order: SPEAKER_PLAN, fixedDenominator: 20, controlPoints: 8, actionCuts: 14,
  });
  return { dir, inputs, freeze };
}

// An exclusive directory is the durable single-use lock, even on failure or power loss.
export function openRun(dir: string, secret: string) {
  if (!secret || realpathSync(dir) !== dir) throw Error("invalid_run");
  const run = join(dir, "live-31123");
  mkdirSync(run, { mode: 0o700 });
  if (realpathSync(run) !== run) throw Error("invalid_run");
  const ledger = openSync(join(run, "budget.jsonl"), "wx", 0o600);
  let events: number;
  try { events = openSync(join(run, "events.jsonl"), "wx", 0o600); }
  catch { closeSync(ledger); throw Error("record"); }
  function append(fd: number, value: unknown) {
    writeFileSync(fd, safeLine(value, secret));
    fsyncSync(fd);
  }
  return {
    issue(value: unknown) { append(ledger, value); },
    record(value: unknown) { append(events, value); },
    finish(value: unknown) { exclusive(join(run, "summary.json"), safeLine(value, secret)); },
    close() { try { closeSync(ledger); } finally { closeSync(events); } },
  };
}

async function main() {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !["--freeze", "--check", "--live"].includes(mode)) {
    throw Error("explicit_mode_required");
  }
  const { dir, inputs, freeze } = installation();
  const manifest = join(dir, "freeze.json"), corpus = join(dir, "inputs.json");
  if (mode === "--freeze") {
    exclusive(corpus, inputs);
    exclusive(manifest, freeze);
    return;
  }
  if (realpathSync(manifest) !== manifest || realpathSync(corpus) !== corpus ||
      read(manifest) !== freeze || read(corpus) !== inputs) throw Error("freeze_mismatch");
  if (mode === "--check") return;
  const cfg = loadConfig(process.env);
  if (cfg.provider !== "cloudflare" || cfg.baseUrl !== BASE_URL || cfg.model !== undefined) throw Error("endpoint");
  const out = openRun(dir, cfg.apiKey);
  try {
    out.issue(ALLOCATION);
    const result = await runSpeakerComparison({
      apiKey: cfg.apiKey, fetch: globalThis.fetch, issue: out.issue, record: out.record,
      budget: createDiagnosticBudget(ALLOCATION.extraction, 0),
    });
    out.finish(result);
    console.log(JSON.stringify({ posts: result.posts, paired: result.paired, stopped: !!result.stop }));
    if (result.stop || result.paired !== 10) process.exitCode = 2;
  } finally { out.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("speaker_comparison_aborted"); process.exitCode = 1; });
}
