import { createHash } from "node:crypto";
import { researchHash } from "../v2/research-profile.ts";
import { INITIAL_OBSERVATION_STRUCTURED_V2 } from "../observation/initial-observation-generation.ts";
import { V38_PARTICIPANT_PROFILE } from "../jev-strategy-trial/contract.ts";
import { V38_DEFAULT_VARIANT } from "../jev-strategy-trial/v38-variant.ts";
import { v36ParticipantProfileHash } from "../jev-strategy-trial/participant-runtime.ts";
import {
  EXTRACTION_ALIGNMENT_VERSION, EXTRACTION_BOUNDARY_VERSION, EXTRACTION_CONTRACT_VERSION,
  EXTRACTION_PROMPT_VERSION, EXTRACTION_TRANSPORT_POLICY, MAC_CANDIDATE_EXTRACTION_SPEC,
  ORDERED_PARTITION_V1_SCHEMA, candidateExtractionProfileHash,
} from "../jev-strategy-trial/extraction-contract.ts";
import type { CandidateTurnRuntimeOptions, ExtractionRepairCode } from "../jev-strategy-trial/extraction-contract.ts";
import type { ComboId, ComboManifest, ComboObserveDecode, ComboProfile } from "../jev-strategy-trial/v38-combo-contract.ts";
import { profileFor } from "./v38-naming-live.mjs";
import { COMBO_GENERATION_TEXT } from "./v38-combo-generation-text.ts";
import { COMBO_NEXT_TEXT } from "./v38-combo-next-text.ts";
import { comboExtractionBuild, comboSystem } from "./v38-combo-extraction.ts";

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

// JSON.stringify preserves the registered fragment order, including nested keys.
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

function requireProposedText() {
  // Resolve even the disabled axes before admitting any row, including 000.
  comboSystem("split_r1");
  const next = COMBO_NEXT_TEXT.next_r1;
  const generation = COMBO_GENERATION_TEXT.intro_r1;
  const fields = [next?.before, next?.after].flatMap(part =>
    [part?.delegate, part?.humanSelects, part?.unspecified, part?.criteria]);
  fields.push(next?.plan?.noDestination, next?.plan?.withCandidates, next?.plan?.withoutCandidates,
    generation?.intro, generation?.repair);
  if (next?.version !== "next_r1" || generation?.version !== "intro_r1" ||
      fields.some(value => typeof value !== "string" || !value.trim())) {
    throw new TypeError("invalid_combo_text");
  }
}

export function resolveComboProfile(id: ComboId, own: CandidateTurnRuntimeOptions["own"],
  observeDecode: ComboObserveDecode): ComboProfile {
  if (!id || Object.getPrototypeOf(id) !== Object.prototype || Reflect.ownKeys(id).length !== 2 ||
      !Object.hasOwn(id, "table") || !Object.hasOwn(id, "bits") || typeof observeDecode !== "function") {
    throw new TypeError("invalid_combo_id");
  }
  const { table, bits } = id;
  if ((table !== "reference" && table !== "proposed") || typeof bits !== "string" || !/^[01]{3}$/u.test(bits)) {
    throw new TypeError("unregistered_combo_id");
  }
  const proposed = table === "proposed";
  if (proposed) requireProposedText();
  const e = bits[0] === "0" ? "c_v1" : proposed ? "split_r1" : "c3_29812452";
  const n = bits[1] === "0" ? "next_532a5550" : proposed ? "next_r1" : "next_6302ca9b";
  const g = bits[2] === "0" ? "intro_532a5550" : proposed ? "intro_r1" : "intro_f71e611b";
  const next = COMBO_NEXT_TEXT[n], generation = COMBO_GENERATION_TEXT[g];
  if (!next || next.version !== n || !generation || generation.version !== g) throw new TypeError("invalid_combo_text");
  const text = freeze(structuredClone({ next, generation }));
  const spec = freeze(structuredClone(MAC_CANDIDATE_EXTRACTION_SPEC));
  const system = (repair?: ExtractionRepairCode) => digest(comboSystem(e, repair));
  const profile = profileFor(own);
  const base = v36ParticipantProfileHash(profile, V38_PARTICIPANT_PROFILE);
  const manifest: ComboManifest = {
    name: "v38_combo_research_v1", version: 1, table, bits, e, n, g,
    participantProfile: V38_PARTICIPANT_PROFILE, variant: structuredClone(V38_DEFAULT_VARIANT),
    rotationMode: "relative_90_180_270", observationVersion: INITIAL_OBSERVATION_STRUCTURED_V2,
    extraction: {
      spec, contract: EXTRACTION_CONTRACT_VERSION, alignment: EXTRACTION_ALIGNMENT_VERSION,
      boundary: EXTRACTION_BOUNDARY_VERSION, prompt: EXTRACTION_PROMPT_VERSION,
      schemaSha256: researchHash(ORDERED_PARTITION_V1_SCHEMA), transport: EXTRACTION_TRANSPORT_POLICY,
      systems: {
        initial: system(), json: system("json"), shape: system("shape"), copy_mismatch: system("copy_mismatch"),
        tail_missing: system("tail_missing"), boundary: system("boundary"),
      },
    },
    nextSha256: digest(JSON.stringify(text.next)), generationSha256: digest(JSON.stringify(text.generation)),
    transport: {
      route: "mock_v1", terraPurpose: "visual_observation", terraModel: "gpt-6.1-terra",
      jevModel: "typesafe/jev-1.14", jevResponseModel: "typesafe/jev-1.14-20261014",
      localMs: 45000, decisionMs: 15000, generationMs: 40000, observationMs: 85000, lunaAttemptMs: 85000,
      // Ordinary Terra client retries. Extraction uses the separate single_attempt_v1 policy.
      retries: 2, serviceTier: null, maxCompletionTokens: null, redirect: "error",
    },
  };
  const seed = researchHash({ base, manifest });
  return freeze({
    manifest, seed, spec, profileSha256: candidateExtractionProfileHash(seed, spec),
    binding: { text, build: comboExtractionBuild(e), observeDecode },
  });
}
