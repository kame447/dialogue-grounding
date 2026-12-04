import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { glob, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promptSourceManifest } from "../dialogue-model/runtime/diagnostics/parity-live/audit.ts";
import { buildGroundingEvidence } from "../dialogue-model/runtime/grounding/evidence.ts";
import type { GroundingNote } from "../dialogue-model/runtime/grounding/evidence.ts";
import { V34_PARTICIPANT_PROFILE } from "../dialogue-model/runtime/jev-strategy-trial/contract.ts";
import { resolveFigureSelection } from "../dialogue-model/runtime/stimuli/figure-bank.ts";
import { isPilot012ParticipantDialogueProfile, validateReceptionProtocolV3 } from "../dialogue-model/runtime/v2/reception.ts";
import {
  V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY, V26_RUNTIME_VERSION,
  V26_STRATEGY_POLICY, V27_RUNTIME_VERSION, V28_RUNTIME_VERSION, V29_RUNTIME_VERSION, V30_RUNTIME_VERSION,
} from "../dialogue-model/runtime/v26/contract.ts";
import type { V26StrategyPolicy } from "../dialogue-model/runtime/v26/contract.ts";
import { isV26ParticipantProfile } from "../dialogue-model/runtime/v26/profile.ts";
import { scenarios } from "./support/v26-scenarios/fixtures.ts";
import { adapter as v26Adapter } from "./support/v26-scenarios/integrated.ts";
import { replayScenario, STRATEGIES } from "./support/v26-scenarios/replay.ts";
import type { ReplayAdapter } from "./support/v26-scenarios/replay.ts";
import { roleHistoryAdapterFor } from "./support/v26-scenarios/role-history.ts";

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const laterVersions = [V27_RUNTIME_VERSION, V28_RUNTIME_VERSION, V29_RUNTIME_VERSION, V30_RUNTIME_VERSION] as const;
const versions = [
  { version: V26_RUNTIME_VERSION, adapter: v26Adapter, policy: V26_STRATEGY_POLICY },
  { version: V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, adapter: v26Adapter, policy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY },
  ...laterVersions.map(version => ({
    version, adapter: roleHistoryAdapterFor(version), policy: V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY,
  } as const)),
] as const;

// The frozen v33 replay cases still produce these digests on 33935443, including both conditions.
// Only timing telemetry is omitted. The payload strings, saved state and public text are kept in order.
const baseline = {
  [V26_RUNTIME_VERSION]: "1255e3b8804d02433732deda146b54a5adb0e102cdb30e2eba59d0ca9aa7d09c",
  [V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION]: "47aa39bfbfe2791ee775afa8c1973ecfc74f9e04f8ddc419907794f724dfaf18",
  [V27_RUNTIME_VERSION]: "b9e373bbba0cddfb037e1b17ccc244f87078edf1128773107e663ebac0b6a767",
  [V28_RUNTIME_VERSION]: "25d0c1c77494d7d69be2ccf027a58a682196421a48f14a7c025d3e57a4731d75",
  [V29_RUNTIME_VERSION]: "7d4b8d7d61fba9299be67963f36135fa9a1b1bbdbad23d245ae9cd576d262b3d",
  [V30_RUNTIME_VERSION]: "f0e4241c45abfb2cbc2790b0915b7fbd3513010e8980e4a23319a5aa49a6516f",
} as const;

async function capture(adapter: ReplayAdapter, strategyPolicy: V26StrategyPolicy) {
  const inputs = scenarios.filter(scenario => scenario.id === "ordinary-question-and-answer" ||
    scenario.id === "difficulty-repaired-by-rephrasing");
  assert.equal(inputs.length, 2);
  const saved: unknown[] = [];
  const captures: unknown[] = [];
  for (const scenario of inputs) {
    const turns = await replayScenario(scenario, {
      ...adapter,
      readPublishedTurn(runtime, state, requests) {
        saved.push(state);
        return adapter.readPublishedTurn(runtime, state, requests);
      },
    }, { strategyPolicy });
    for (const pair of turns) {
      for (const strategy of STRATEGIES) {
        const turn = pair[strategy];
        assert.equal(turn.status, "published");
        const requests = turn.requests.map(({ provider, phase, body }) => ({ provider, phase, body }));
        assert.ok(requests.some(request => request.phase === "prestage"));
        assert.ok(requests.some(request => request.phase === "plan"));
        assert.ok(requests.some(request => request.provider === "terra" && request.phase.startsWith("generation")));
        captures.push({ requests, record: turn.record, speech: turn.publication });
      }
    }
  }
  return sha256(JSON.stringify({ captures, saved }, (key, value: unknown) =>
    key === "timings" || key === "latencyMs" ? undefined : value));
}

for (const { version, adapter, policy } of versions) {
  test(`${version} keeps its requests, saved state and publication bytes`, async () => {
    assert.equal(await capture(adapter, policy), baseline[version]);
  });
}

test("the local v34 profile is outside the participant reception and v26 runtime profile lists", () => {
  assert.equal(isPilot012ParticipantDialogueProfile(V34_PARTICIPANT_PROFILE), false);
  assert.equal(isV26ParticipantProfile(V34_PARTICIPANT_PROFILE), false);
});

test("the #328 five-figure reception, selection and grounding evidence keep their bytes on 33935443", () => {
  const protocol = validateReceptionProtocolV3({
    schemaVersion: "reception_protocol_v3", protocolId: "44444444-4444-4444-8444-444444444444", revision: 2,
    allowedOrders: [["repair-first", "bypass-enabled"]], seedPolicy: "shared", referenceMemory: true,
    betweenTrials: "none", receptionNumberFormat: "daily_seq3", rotationMode: "relative_pm90", figureSetPolicy: "per_trial",
    figureSelection: {
      mode: "custom_per_trial", trialFigureIds: [["F10", "F2", "F6", "F4", "F8"], ["F9", "F7", "F5", "F3", "F1"]],
    },
  });
  const seeded = resolveFigureSelection({ mode: "seeded_random", selectionSeed: 5, figureCount: 5 });
  const ownNamingNotes: Record<string, GroundingNote> = Object.fromEntries(seeded.figureIds.map((_, index) =>
    ["s-000" + (index + 1), { status: "unassigned", name: null }]));
  const grounding = buildGroundingEvidence({
    events: [{ seq: 1, speaker: "human", text: "先に細長い輪郭の図形を見ましょう。" }], asOfSeq: 1, ownNamingNotes,
  });
  assert.equal(sha256(JSON.stringify({ protocol, seeded, grounding })), "cf9d7ab9aed93a1fbe216be6649ce9ee8debcf84a81e7089985a1755b7384eda");
});

test("the S4 prompt manifest and version table keep their bytes on 33935443", async () => {
  assert.equal(sha256(JSON.stringify(await promptSourceManifest())), "e975d1b799b9b0a1e47ce61ce4b7dabbdad50acb6266f98fc5c19ecb8e0d4d29");
  const verifier = await readFile(new URL("../dialogue-model/runtime/diagnostics/parity-verify/intervention-records.ts", import.meta.url), "utf8");
  const start = verifier.indexOf("const PROMPT_VERSIONS:");
  const end = verifier.indexOf("\n];", start);
  assert.ok(start >= 0 && end > start, "expected the frozen PROMPT_VERSIONS declaration");
  assert.equal(sha256(verifier.slice(start, end + "\n];".length)), "7280bd85bd4d84c7a22a4cbfc33b847a97efa99b61b189d281237171e6fb1e87");
});

test("the frozen failure fixtures, including the #328 capture, keep their bytes on 33935443", async () => {
  const root = fileURLToPath(new URL("./fixtures/parity-verify/", import.meta.url));
  const files: string[] = [];
  for await (const file of glob("failure-path*/**/*.{json,jsonl}", { cwd: root })) files.push(file);
  files.sort();
  const snapshots = await Promise.all(files.map(async file => [file, sha256(await readFile(join(root, file)))]));
  assert.equal(snapshots.length, 226);
  assert.equal(sha256(JSON.stringify(snapshots)), "2ddeede8622c6147fb91705cf696e94bc9f4eddc4ce57e51314fdcf7f4f07d54");
});
