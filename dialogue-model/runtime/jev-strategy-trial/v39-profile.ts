import { createHash } from "node:crypto";
import { COMBO_GENERATION_TEXT } from "../diagnostics/v38-combo-generation-text.ts";
import { COMBO_NEXT_TEXT } from "../diagnostics/v38-combo-next-text.ts";
import { comboExtractionBuild, comboSystem } from "../diagnostics/v38-combo-extraction.ts";
import { validateParticipantModelPin } from "../v2/participant-model-pin.ts";
import { researchHash } from "../v2/research-profile.ts";
import { isTerraServiceTierPolicy } from "../web/terra-service-tier.ts";
import { V36_STATE_VERSION, V36_STRATEGY_POLICY, V38_PARTICIPANT_PROFILE, V38_RUNTIME_VERSION } from "./contract.ts";
import {
  EXTRACTION_ALIGNMENT_VERSION, EXTRACTION_BOUNDARY_VERSION, EXTRACTION_CONTRACT_VERSION,
  EXTRACTION_PROMPT_VERSION, EXTRACTION_TRANSPORT_POLICY, MAC_CANDIDATE_EXTRACTION_SPEC,
  ORDERED_PARTITION_V1_SCHEMA, candidateExtractionProfileHash,
} from "./extraction-contract.ts";
import type { ExtractionRepairCode } from "./extraction-contract.ts";
import { v36ParticipantProfileHash } from "./participant-runtime.ts";
import { V38_DEFAULT_VARIANT, v38OrientationFor } from "./v38-variant.ts";
import {
  V39_COMPOSITION, V39_GENERATION_VERSION, V39_PARTICIPANT_PROFILE, V39_PIN_VERSION,
  V39_RUNTIME_VERSION, V39_TRANSPORT,
} from "./v39-contract.ts";
import type { ResolveV39, V39Manifest } from "./v39-contract.ts";

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const composition = freeze(V39_COMPOSITION);
const transport = freeze(V39_TRANSPORT);

export const resolveV39: ResolveV39 = input => {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).some(key =>
    !["profile", "modelPin", "rotationMode", "terraServiceTierPolicy"].includes(String(key)))) {
    throw new TypeError("invalid_v39_input");
  }
  const { profile, rotationMode, terraServiceTierPolicy } = input;
  const pin = validateParticipantModelPin(input.modelPin);
  if (!profile || pin.schemaVersion !== "participant_model_pin_v3" ||
      (terraServiceTierPolicy !== undefined && !isTerraServiceTierPolicy(terraServiceTierPolicy))) {
    throw new TypeError("invalid_v39_input");
  }
  v38OrientationFor(rotationMode);
  const { e, n, g } = composition;
  const next = COMBO_NEXT_TEXT[n], generation = COMBO_GENERATION_TEXT[g];
  const fields = [next?.before, next?.after].flatMap(part =>
    [part?.delegate, part?.humanSelects, part?.unspecified, part?.criteria]);
  fields.push(next?.plan?.noDestination, next?.plan?.withCandidates, next?.plan?.withoutCandidates,
    generation?.intro, generation?.repair);
  if (next?.version !== n || generation?.version !== g || fields.some(value => typeof value !== "string" || !value.trim())) {
    throw new TypeError("invalid_v39_text");
  }
  const binding = { text: { next, generation }, build: comboExtractionBuild(e) };
  const spec = structuredClone(MAC_CANDIDATE_EXTRACTION_SPEC);
  const system = (repair?: ExtractionRepairCode) => digest(comboSystem(e, repair));
  const base = v36ParticipantProfileHash(profile, V38_PARTICIPANT_PROFILE);
  const manifest: V39Manifest = {
    ...composition, participantProfile: V39_PARTICIPANT_PROFILE, runtimeVersion: V39_RUNTIME_VERSION,
    generationVersion: V39_GENERATION_VERSION, engineVersion: V38_RUNTIME_VERSION,
    stateVersion: V36_STATE_VERSION, strategyPolicy: V36_STRATEGY_POLICY, agreedFixes: true,
    variant: V38_DEFAULT_VARIANT, rotationMode, memoryPruneVersion: "claim_prune_v3",
    observationVersion: "structured_outputs_v2", openingMode: "scripted_v1",
    extraction: {
      spec, contract: EXTRACTION_CONTRACT_VERSION, alignment: EXTRACTION_ALIGNMENT_VERSION,
      boundary: EXTRACTION_BOUNDARY_VERSION, prompt: EXTRACTION_PROMPT_VERSION,
      schemaSha256: researchHash(ORDERED_PARTITION_V1_SCHEMA), transport: EXTRACTION_TRANSPORT_POLICY,
      systems: {
        initial: system(), json: system("json"), shape: system("shape"), copy_mismatch: system("copy_mismatch"),
        tail_missing: system("tail_missing"), boundary: system("boundary"),
      },
    },
    nextSha256: digest(JSON.stringify(next)), generationSha256: digest(JSON.stringify(generation)),
    transport: { ...transport, terraModel: pin.terraModelId, jevResponseModel: pin.jevModelId,
      serviceTierPolicy: terraServiceTierPolicy ?? null },
  };
  const seed = researchHash({ base, manifest });
  return freeze({ base, manifest, seed, spec, binding,
    pin: { version: V39_PIN_VERSION, profileSha256: candidateExtractionProfileHash(seed, spec) } });
};
