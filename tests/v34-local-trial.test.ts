import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { COMPARISON_MEMORY_VERSION, COMPARISON_VALIDATION_VERSION, comparisonProjectionDigest } from
  "../dialogue-model/runtime/jev-strategy-trial/comparison.ts";
import type { ComparisonBundleContent } from "../dialogue-model/runtime/jev-strategy-trial/comparison.ts";
import { V34_PARTICIPANT_PROFILE } from "../dialogue-model/runtime/jev-strategy-trial/contract.ts";
import { approveLocalJevStrategyTrial, createLocalJevStrategyTrial, loadLocalJevStrategyTrial } from "../dialogue-model/runtime/jev-strategy-trial/local-trial.ts";
import type { LocalJevStrategyTrialSettings } from "../dialogue-model/runtime/jev-strategy-trial/local-trial.ts";
import { rotationInitialMemo } from "../dialogue-model/runtime/observation/rotation-memo.ts";
import { projectOwnRotationMemory, rotationMemoryPin } from "../dialogue-model/runtime/stimuli/rotation-memory.ts";
import { researchHash } from "../dialogue-model/runtime/v2/research-profile.ts";
import { anchors, ownImage } from "./support/v26-scenarios/fixtures.ts";

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const digest = sha256("synthetic comparison provenance");
const approvedAt = new Date("2000-01-02T00:00:00.000Z");
const settings: LocalJevStrategyTrialSettings = {
  modelPin: { schemaVersion: "participant_model_pin_v3", terraModelId: "gpt-6.1-terra-2026-11-01", jevModelId: "typesafe/jev-1.14-20261014" },
  terraServiceTierPolicy: null,
  progressMode: "facts_and_judgment",
  timeouts: { localMs: 1_000, observationMs: 2_000, decisionMs: 3_000, generationMs: 4_000 },
};

function assets(firstBankKey = "F1") {
  const bankKeys = [firstBankKey, "F2", "F3"];
  const rotations = new Map(anchors.flatMap(({ id }, index) => {
    const rotation = projectOwnRotationMemory({ figureKey: bankKeys[index], rotation: 0 });
    return rotation ? [[id, rotation] as const] : [];
  }));
  const bundle: ComparisonBundleContent = {
    version: COMPARISON_MEMORY_VERSION,
    provenance: {
      board: "synthetic-board", sourceCommit: "a".repeat(40), bankVersion: "synthetic-bank",
      rotationMemoryPin: rotationMemoryPin(),
      render: { revision: "synthetic-render", renderer: "synthetic", width: 400, height: 400, padding: 36 },
      observer: { model: "synthetic", route: "synthetic", effort: "synthetic", instructionsSha256: digest },
      validationVersion: COMPARISON_VALIDATION_VERSION, inputDigest: digest, outputSha256: digest,
    },
    figures: anchors.map(({ id }, index) => ({
      view: { bankKey: bankKeys[index], absoluteRotation: 0, renderRevision: "synthetic-render" },
      slot: id, imageSha256: sha256(id), regionsSha256: digest,
      rotationObservationSha256: rotations.has(id) ? sha256(JSON.stringify(rotations.get(id))) : digest,
      regionIds: rotations.get(id)?.regions.map(region => region.id) ?? [],
    })),
    pairs: [],
    sets: [],
  };
  const comparisonDigest = sha256(JSON.stringify(bundle));
  const comparisonBytes = Buffer.from(JSON.stringify({ ...bundle, digest: comparisonDigest }));
  return {
    own: { ownImage, ownAnchors: anchors },
    observationMemo: rotationInitialMemo(anchors, rotations, approvedAt.toISOString()),
    ownViews: Object.fromEntries(bundle.figures.map(({ slot, view, imageSha256 }) => [slot, { ...view, imageSha256 }])),
    comparisonBytes,
    comparisonPin: { version: bundle.version, digest: comparisonDigest, fileSha256: sha256(comparisonBytes) },
    syntheticMaterial: Buffer.from("synthetic trial prefix"),
  };
}

test("approval pins versions, own material and the prepared comparison; loading uses the stored record", () => {
  const input = assets();
  const approval = approveLocalJevStrategyTrial(input, settings, approvedAt);
  const loaded = loadLocalJevStrategyTrial(JSON.parse(JSON.stringify(approval)), input);
  assert.equal(approval.participantDialogueProfile, V34_PARTICIPANT_PROFILE);
  assert.equal(approval.runtimeVersion, "dialogue_v34_jev_strategy_v3_root_only");
  assert.equal(approval.approvedAt, approvedAt.toISOString());
  assert.equal(approval.progressMode, "facts_and_judgment");
  assert.deepEqual(approval.modelPin, settings.modelPin);
  assert.deepEqual(approval.rotationMemory, rotationMemoryPin());
  assert.deepEqual(approval.comparisonPin, input.comparisonPin);
  assert.equal(approval.comparisonProjectionSha256, comparisonProjectionDigest(loaded.comparisonIndex));
  assert.equal(approval.syntheticMaterialSha256, sha256(input.syntheticMaterial));
  assert.equal(approval.observationMemoSha256, researchHash(input.observationMemo));
  assert.deepEqual(loaded.approval, approval);
  assert.deepEqual(loaded.observationMemo, input.observationMemo);
  assert.notEqual(loaded.observationMemo, input.observationMemo);
  assert.deepEqual(Object.keys(loaded.comparisonIndex.recognition.figures), anchors.map(anchor => anchor.id));
  assert.doesNotMatch(JSON.stringify(approval), /synthetic trial prefix|synthetic-render|base64/u);
  assert.equal(Object.hasOwn(loaded, "syntheticMaterial"), false);
});

test("a stored approval pins the synthetic bytes, own board, comparison, and projection version", () => {
  const input = assets();
  const approval = approveLocalJevStrategyTrial(input, settings, approvedAt);
  assert.throws(() => loadLocalJevStrategyTrial(approval, { ...input, syntheticMaterial: Buffer.from("different prefix") }),
    /invalid_local_jev_strategy_approval/u);
  const own = { ...input.own, ownImage: { ...ownImage, base64: Buffer.from("different board").toString("base64") } };
  assert.throws(() => loadLocalJevStrategyTrial(approval, { ...input, own }), /invalid_local_jev_strategy_approval/u);
  const comparisonBytes = Buffer.concat([input.comparisonBytes, Buffer.from("\n")]);
  assert.throws(() => loadLocalJevStrategyTrial(approval, { ...input, comparisonBytes }), /invalid_comparison_bundle:file_sha256/u);
  const { sha256: _sha256, ...body } = approval;
  const changed = { ...body, comparisonProjectionVersion: "unapproved-version" };
  assert.throws(() => loadLocalJevStrategyTrial({ ...changed, sha256: researchHash(changed) }, input),
    /invalid_local_jev_strategy_approval/u);
  const preWordingChange = { ...body, runtimeVersion: "dialogue_v34_jev_strategy_v1" };
  assert.throws(() => loadLocalJevStrategyTrial({ ...preWordingChange, sha256: researchHash(preWordingChange) }, input),
    /invalid_local_jev_strategy_approval/u);
});

test("approval rejects a bundle bound to the wrong own slots or to different rotation observations", () => {
  const input = assets();
  const [{ id: first }, { id: second }] = anchors;
  const { [first]: firstView, ...rest } = input.ownViews;
  assert.throws(() => approveLocalJevStrategyTrial({ ...input, ownViews: { ...rest, other: firstView } }, settings, approvedAt),
    /invalid_local_jev_strategy_own_views/u);
  input.observationMemo.figures.find(figure => figure.id === first)!.rotation =
    input.observationMemo.figures.find(figure => figure.id === second)!.rotation;
  assert.throws(() => approveLocalJevStrategyTrial(input, settings, approvedAt), /invalid_local_jev_strategy_rotation_observation/u);
});

test("a rotated own view requires its current rotation memo at approval and loading", () => {
  const input = assets();
  const [first] = anchors;
  const { bankKey } = input.ownViews[first.id];
  input.ownViews[first.id] = { ...input.ownViews[first.id], absoluteRotation: 90, imageSha256: sha256("rotated own view") };
  const figure = input.observationMemo.figures[0];
  const stale = figure.rotation;
  const current = projectOwnRotationMemory({ figureKey: bankKey, rotation: 90 });
  assert.ok(current);
  figure.rotation = current;

  const approval = approveLocalJevStrategyTrial(input, settings, approvedAt);
  assert.deepEqual(loadLocalJevStrategyTrial(approval, input).observationMemo.figures[0].rotation, current);
  figure.rotation = stale;
  assert.throws(() => approveLocalJevStrategyTrial(input, settings, approvedAt), /invalid_local_jev_strategy_rotation_observation/u);
  assert.throws(() => loadLocalJevStrategyTrial(approval, input), /invalid_local_jev_strategy_rotation_observation/u);
});

test("only figures absent from the pinned source can omit their rotation memo", () => {
  const withMissingMemo = assets();
  delete withMissingMemo.observationMemo.figures[0].rotation;
  assert.throws(() => approveLocalJevStrategyTrial(withMissingMemo, settings, approvedAt),
    /invalid_local_jev_strategy_rotation_observation/u);
  const withoutSourceEntry = assets("synthetic-bank-figure-without-rotation-memo");
  const approval = approveLocalJevStrategyTrial(withoutSourceEntry, settings, approvedAt);
  assert.equal(loadLocalJevStrategyTrial(approval, withoutSourceEntry).observationMemo.figures[0].rotation, undefined);
});

test("the local approval requires the dated Jev response model ID", () => {
  const input = assets();
  const modelPin = { ...settings.modelPin, jevModelId: "typesafe/jev-1.14" };
  assert.throws(() => approveLocalJevStrategyTrial(input, { ...settings, modelPin }, approvedAt),
    /invalid_local_jev_strategy_model_pin/u);
  const { sha256: _sha256, ...body } = approveLocalJevStrategyTrial(input, settings, approvedAt);
  const aliasRecord = { ...body, modelPin };
  assert.throws(() => loadLocalJevStrategyTrial({ ...aliasRecord, sha256: researchHash(aliasRecord) }, input),
    /invalid_local_jev_strategy_model_pin/u);
});

test("the approved local entry captures prestage and prepares the same plan the harness decodes", async () => {
  const input = assets();
  const approval = approveLocalJevStrategyTrial(input, settings, approvedAt);
  const called: string[] = [];
  const runtime = createLocalJevStrategyTrial(approval, input, {
    jev: async (request, stage) => {
      called.push(stage);
      return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
        const labels = Object.keys(question.criteria);
        return [field, { type: "choice", choice: labels[0],
          probabilities: Object.fromEntries(labels.map((label, index) => [label, index === 0 ? 1 : 0])) }];
      }));
    },
  });
  const prepared = await runtime.prepareTurn({ task: "図形の呼び名を決める", publicTurns: [{ turn: 1, speaker: "human", text: "高さは？" }] });
  assert.deepEqual(called, ["prestage"]);
  assert.strictEqual(prepared.plan.request, prepared.planRequest);
  assert.equal(prepared.recognition.status, "ok");
  assert.match(prepared.prestageRequest.state, /比較|自側/u);
  assert.doesNotMatch(JSON.stringify(prepared.prestageRequest), /synthetic trial prefix|synthetic-bank|base64/u);
});
