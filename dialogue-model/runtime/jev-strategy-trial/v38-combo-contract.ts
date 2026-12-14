import type {
  ExtractionAttemptStats, ExtractionPhase, ExtractionPorts, ExtractionRepairCode, ExtractionSpec, ExtractionStats,
} from "./extraction-contract.ts";
import type { V38Variant } from "./v38-variant.ts";

export type ComboBits = `${0|1}${0|1}${0|1}`;
export type ComboId = Readonly<{ table: "reference" | "proposed"; bits: ComboBits }>;
export type ComboE = "c_v1" | "c3_29812452" | "split_r1";
export type ComboN = "next_532a5550" | "next_6302ca9b" | "next_r1";
export type ComboG = "intro_532a5550" | "intro_f71e611b" | "intro_r1";
export type ComboVersions = Readonly<{ e: ComboE; n: ComboN; g: ComboG }>;
export type ComboPrestageText = Readonly<{
  delegate: string; humanSelects: string; unspecified: string; criteria: string;
}>;
export type ComboNextText = Readonly<{
  version: ComboN;
  before: ComboPrestageText;
  after: ComboPrestageText;
  plan: Readonly<{ noDestination: string; withCandidates: string; withoutCandidates: string }>;
}>;
export type ComboGenerationText = Readonly<{ version: ComboG; intro: string; repair: string }>;
export type ComboText = Readonly<{ next: ComboNextText; generation: ComboGenerationText }>;
export type ComboBuild = ExtractionPorts["build"];
export type ComboObserveDecode = (overflowDeclared: boolean | null) => void;
export type ComboBinding = Readonly<{ text: ComboText; build: ComboBuild; observeDecode: ComboObserveDecode }>;

export type ComboManifest = ComboId & ComboVersions & Readonly<{
  name: "v38_combo_research_v1"; version: 1;
  participantProfile: string; variant: V38Variant; rotationMode: string; observationVersion: string;
  extraction: Readonly<{
    spec: ExtractionSpec; contract: string; alignment: string; boundary: string; prompt: string;
    schemaSha256: string; transport: string; systems: Readonly<Record<"initial" | ExtractionRepairCode, string>>;
  }>;
  nextSha256: string; generationSha256: string;
  transport: Readonly<{
    route: "mock_v1"; terraPurpose: "visual_observation"; terraModel: string; jevModel: string; jevResponseModel: string;
    localMs: number; decisionMs: number; generationMs: number; observationMs: number; lunaAttemptMs: number;
    retries: number; serviceTier: "fast" | null; maxCompletionTokens: number | null; redirect: "error";
  }>;
}>;
export type ComboProfile = Readonly<{
  manifest: ComboManifest; seed: string; profileSha256: string; spec: ExtractionSpec; binding: ComboBinding;
}>;

export type ComboCell = ComboVersions & Readonly<{
  runId: string; table: ComboId["table"]; caseId: string; repetition: number; plannedCell: string;
  profileSha256: string; strategy: "bypass-enabled" | "repair-first"; inputId: string; boardId: string;
}>;
export type ComboExtractionKey = Readonly<{
  cell: ComboCell; eventId: string; requestSeq: number; phase: ExtractionPhase;
}>;
export type ComboAbort = "budget" | "model_mismatch" | "aborted";
export type ComboExtraction = ComboExtractionKey & Pick<ExtractionStats,
  "targetLength" | "keptTurns" | "omittedTurns" | "firstAttemptOk" | "acceptedAttempt" |
  "repairSkipped" | "finalStage" | "finalCode"> & Readonly<{
  turn: number; speaker: "human" | "ai"; deadlineMs: number; elapsedMs: number | null; finalOk: boolean | null;
  acceptedUnits: number | null; coveredLength: number | null; missingLength: number | null; overlapLength: number | null;
  fallback: "whole_utterance_guard" | "unassessed" | "none" | null;
  publishedStatus: "running" | "assessed" | "unassessed" | null;
  logicalAttempts: number | null; rejectedAttempt: 1 | 2 | null; rejection: ComboAbort | null;
}>;
export type ComboQuote = Readonly<{
  turn: number; speaker: "human" | "ai"; quoteId: string; start: number; end: number;
  kind: "semantic_unit" | "whole_utterance_guard"; source: "terra" | "fallback_whole" | null;
  accepted: boolean | null; presented: boolean | null; selected: boolean | null;
}>;
export type ComboAttempt = ComboExtractionKey & Pick<ExtractionAttemptStats,
  "attempt" | "repairCode" | "failureStage" | "code" | "elapsedMs" | "rawJsonOk" | "exactConcat" |
  "gapCount" | "gapUnits" | "unitCount"> & Readonly<{ posts: readonly number[]; overflowDeclared: boolean | null }>;
export type ComboStage = ExtractionPhase | "prestage" | "plan" | "detail" | "generation" | "reobservation";
export type ComboPost = Readonly<{
  seq: number; attempt: number; stage: ComboStage; httpStatus: number | null; modelMatched: boolean | null;
  late: boolean | null; hasFinishReason: boolean | null; hasUsage: boolean | null; transport: "mock" | "live";
}>;
export type ComboRequest = Readonly<{ seq: number; stage: ComboStage; page: number | null; bytes: number; equal: boolean | null }>;
export type ComboTurn = Readonly<{
  cell: ComboCell; turn: number; requests: readonly ComboRequest[] | null;
  quoteIds: readonly string[] | null; choiceIds: readonly string[] | null;
  planId: string | null; intervention: boolean | null; destinationId: string | null; publishedEventId: string | null;
  namingBefore: readonly string[] | null; namingAfter: readonly string[] | null;
  completed: boolean; diagnosticAbort: ComboAbort | null; missingStage: ComboStage | null;
}>;
