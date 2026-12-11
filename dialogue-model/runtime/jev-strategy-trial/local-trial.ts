import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ObservationInput, ObservationMemo } from "../observation/contract.ts";
import { snapshotObservationInput, validateObservationMemo } from "../observation/observe.ts";
import { projectOwnRotationMemory, rotationMemoryPin } from "../stimuli/rotation-memory.ts";
import type { RotationMemoryPin } from "../stimuli/rotation-memory-shape.ts";
import { validateParticipantModelPin } from "../v2/participant-model-pin.ts";
import type { AllTerraParticipantModelPin } from "../v2/participant-model-pin.ts";
import { researchHash } from "../v2/research-profile.ts";
import { sameRotationMemoryPin } from "../v2/rotation-memory-pin.ts";
import type { V26TurnOptions } from "../v26/turn.ts";
import { isTerraServiceTierPolicy } from "../web/terra-service-tier.ts";
import type { TerraServiceTierPolicy } from "../web/terra-service-tier.ts";
import { buildComparisonIndex, comparisonProjectionDigest, readPinnedComparison } from "./comparison.ts";
import type { ComparisonIndex, ComparisonOwnView, ComparisonPin } from "./comparison.ts";
import {
  V34_COMPARISON_PROJECTION, V34_GENERATION_VERSION, V34_MEMORY_VERSION, V34_PARTICIPANT_PROFILE,
  V34_RUNTIME_VERSION, V34_STATE_VERSION, V34_STRATEGY_POLICY,
} from "./contract.ts";
import { createTrialTurns } from "./turn.ts";
import type { PlanStateMode } from "./plan.ts";
import type { NamingAuthority } from "./naming.ts";
import type { TrialTurnPorts } from "./turn.ts";

const versions = {
  schemaVersion: "v34_local_trial_approval_v1",
  participantDialogueProfile: V34_PARTICIPANT_PROFILE,
  runtimeVersion: V34_RUNTIME_VERSION,
  stateVersion: V34_STATE_VERSION,
  memoryVersion: V34_MEMORY_VERSION,
  generationVersion: V34_GENERATION_VERSION,
  strategyPolicy: V34_STRATEGY_POLICY,
  comparisonProjectionVersion: V34_COMPARISON_PROJECTION,
} as const;

export type TrialProgressMode = "facts" | "facts_and_judgment";
export type LocalJevStrategyTrialSettings = Readonly<{
  modelPin: AllTerraParticipantModelPin;
  terraServiceTierPolicy: TerraServiceTierPolicy | null;
  progressMode: TrialProgressMode;
  namingAuthority?: NamingAuthority;
  planStateMode?: PlanStateMode;
  timeouts: Readonly<V26TurnOptions["timeouts"]>;
}>;

export type LocalJevStrategyTrialAssets = Readonly<{
  own: ObservationInput;
  observationMemo: unknown;
  // Prepared by the same own-side asset loader as the board image and anchors.
  ownViews: Readonly<Record<string, ComparisonOwnView>>;
  comparisonBytes: Uint8Array;
  // Approval binds the case bytes. This buffer is never returned as model material.
  syntheticMaterial: Uint8Array;
}>;

type ApprovalBody = typeof versions & LocalJevStrategyTrialSettings & Readonly<{
  approvedAt: string;
  rotationMemory: Readonly<RotationMemoryPin>;
  comparisonPin: ComparisonPin;
  comparisonProjectionSha256: string;
  observationMemoSha256: string;
  ownAssetsSha256: string;
  syntheticMaterialSha256: string;
}>;
export type TrialApproval = Readonly<ApprovalBody & { sha256: string }>;

export type PreparedLocalJevStrategyTrial = Readonly<{
  approval: TrialApproval;
  own: ObservationInput;
  observationMemo: ObservationMemo;
  comparisonIndex: ComparisonIndex;
}>;

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const approvalError = () => new TypeError("invalid_local_jev_strategy_approval");

function validateSettings(input: LocalJevStrategyTrialSettings): LocalJevStrategyTrialSettings {
  const { progressMode, terraServiceTierPolicy, namingAuthority, planStateMode } = input;
  const { localMs, observationMs, decisionMs, generationMs } = input.timeouts;
  const timeouts = { localMs, observationMs, decisionMs, generationMs };
  if ((progressMode !== "facts" && progressMode !== "facts_and_judgment") ||
      (planStateMode !== undefined && planStateMode !== "legacy" && planStateMode !== "compact_with_evidence") ||
      (namingAuthority !== undefined && namingAuthority !== "jev_permit" && namingAuthority !== "jev_command") ||
      (terraServiceTierPolicy !== null && !isTerraServiceTierPolicy(terraServiceTierPolicy)) ||
      Object.values(timeouts).some(ms => !Number.isSafeInteger(ms) || ms < 1)) {
    throw new TypeError("invalid_local_jev_strategy_settings");
  }
  const modelPin = validateParticipantModelPin(input.modelPin);
  if (modelPin.schemaVersion !== "participant_model_pin_v3" || modelPin.jevModelId !== "typesafe/jev-1.14-20261014") {
    throw new TypeError("invalid_local_jev_strategy_model_pin");
  }
  return { modelPin, terraServiceTierPolicy, progressMode, timeouts,
    ...(namingAuthority !== undefined && { namingAuthority }), ...(planStateMode !== undefined && { planStateMode }) };
}

function prepare(assets: LocalJevStrategyTrialAssets, pin: ComparisonPin) {
  const own = snapshotObservationInput(assets.own);
  const observationMemo = validateObservationMemo(assets.observationMemo, own);
  if (Object.keys(assets.ownViews).length !== own.ownAnchors.length ||
      own.ownAnchors.some(({ id }) => !Object.hasOwn(assets.ownViews, id))) {
    throw new TypeError("invalid_local_jev_strategy_own_views");
  }
  const ownViews = Object.fromEntries(own.ownAnchors.map(({ id }) => {
    const { bankKey, absoluteRotation, renderRevision, imageSha256 } = assets.ownViews[id];
    return [id, { bankKey, absoluteRotation, renderRevision, imageSha256 }];
  }));
  const bundle = readPinnedComparison(assets.comparisonBytes, pin);
  const comparisonIndex = buildComparisonIndex(bundle, ownViews);
  const storedByBank = new Map(bundle.figures.map(figure => [figure.view.bankKey, figure]));
  const hasPinnedRotationSource = sameRotationMemoryPin(bundle.provenance.rotationMemoryPin, rotationMemoryPin());
  for (const { id, rotation } of observationMemo.figures) {
    const view = ownViews[id];
    const stored = storedByBank.get(view.bankKey)!;
    const expected = hasPinnedRotationSource
      ? projectOwnRotationMemory({ figureKey: view.bankKey, rotation: view.absoluteRotation })
      : undefined;
    if (expected && !isDeepStrictEqual(rotation, expected)) {
      throw new TypeError("invalid_local_jev_strategy_rotation_observation");
    }
    if (rotation && view.absoluteRotation === stored.view.absoluteRotation &&
        sha256(JSON.stringify(expected ?? rotation)) !== stored.rotationObservationSha256) {
      throw new TypeError("invalid_local_jev_strategy_rotation_observation");
    }
  }
  if (!(assets.syntheticMaterial instanceof Uint8Array) || !assets.syntheticMaterial.byteLength) {
    throw new TypeError("invalid_local_jev_strategy_synthetic_material");
  }
  const pins = {
    rotationMemory: { ...bundle.provenance.rotationMemoryPin },
    comparisonPin: { version: bundle.version, digest: bundle.digest, fileSha256: pin.fileSha256 },
    comparisonProjectionSha256: comparisonProjectionDigest(comparisonIndex),
    observationMemoSha256: researchHash(observationMemo),
    ownAssetsSha256: researchHash({ ...own, ownViews }),
    syntheticMaterialSha256: sha256(assets.syntheticMaterial),
  };
  return { own, observationMemo, comparisonIndex, pins };
}

function approvalRecord(body: ApprovalBody): TrialApproval {
  return { ...body, sha256: researchHash(body) };
}

/** Pure approval. Prepare the comparison bundle and own observations before calling this function. */
export function approveLocalJevStrategyTrial(
  assets: LocalJevStrategyTrialAssets & Readonly<{ comparisonPin: ComparisonPin }>,
  settings: LocalJevStrategyTrialSettings,
  now = new Date(),
): TrialApproval {
  const { pins } = prepare(assets, assets.comparisonPin);
  if (!sameRotationMemoryPin(pins.rotationMemory, rotationMemoryPin())) {
    throw new TypeError("invalid_local_jev_strategy_rotation_pin");
  }
  return approvalRecord({ ...versions, approvedAt: now.toISOString(), ...pins, ...validateSettings(settings) });
}

/** Load exactly the approved local inputs. No observation, inference, file I/O or publication happens here. */
export function loadLocalJevStrategyTrial(saved: unknown, assets: LocalJevStrategyTrialAssets): PreparedLocalJevStrategyTrial {
  if (!saved || Object.getPrototypeOf(saved) !== Object.prototype) throw approvalError();
  const record = saved as TrialApproval;
  const { approvedAt, comparisonPin } = record;
  const time = typeof approvedAt === "string" ? Date.parse(approvedAt) : NaN;
  if (!Number.isFinite(time) || new Date(time).toISOString() !== approvedAt || !comparisonPin) throw approvalError();
  const { own, observationMemo, comparisonIndex, pins } = prepare(assets, comparisonPin);
  const approval = approvalRecord({ ...versions, approvedAt, ...pins, ...validateSettings(record) });
  if (!isDeepStrictEqual(saved, approval)) throw approvalError();
  return { approval, own, observationMemo, comparisonIndex };
}

/** Explicit local entry point. The caller supplies the already approved provider or capture ports. */
export function createLocalJevStrategyTrial(saved: unknown, assets: LocalJevStrategyTrialAssets, ports: TrialTurnPorts) {
  const prepared = loadLocalJevStrategyTrial(saved, assets);
  return { approval: prepared.approval, ...createTrialTurns(prepared, ports) };
}
