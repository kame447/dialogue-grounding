// v39 の共有境界。実行時の検証と処理は各利用側に置く。
import type { AllTerraParticipantModelPin } from "../v2/participant-model-pin.ts";
import type { RotationMode } from "../v2/reception.ts";
import type { ResearchTrialProfileV3 } from "../v2/research-profile.ts";
import type { TerraServiceTierPolicy } from "../web/terra-service-tier.ts";
import type { V36_STATE_VERSION, V36_STRATEGY_POLICY, V38_RUNTIME_VERSION } from "./contract.ts";
import type {
  CandidateSnapshot, CandidateTurnRuntimeOptions, ExtractionAttemptStats, ExtractionPhase,
  ExtractionSendOnce, ExtractionSpec, ExtractionStats,
} from "./extraction-contract.ts";
import type { DirectionChoice, RequestedWork, TrialWorkTarget } from "./human-requests.ts";
import type { InterventionChange } from "./intervention.ts";
import type { IssueAction, PlanRoot } from "./plan.ts";
import type { ComboBinding, ComboManifest } from "./v38-combo-contract.ts";

export const V39_PARTICIPANT_PROFILE = "participant_dialogue_v39_jev_strategy";
export const V39_RUNTIME_VERSION = "dialogue_v39_jev_strategy_v1";
export const V39_GENERATION_VERSION = "terra_generation_v39_jev_strategy_v1";
export const V39_PIN_VERSION = "v39_pin_v1";
export const V39_RESEARCH_VERSION = 1;
export const V39_COMPOSITION = {
  table: "proposed", bits: "111", e: "split_r1", n: "next_r1", g: "intro_r1",
} as const;

// null は要求で上限を省略する印。Proxy の期待値は反映前の照合用。
export const V39_TRANSPORT = {
  route: "participant_rpc_v39_v1", terraPurpose: "dialogue_turn", observationPurpose: "visual_observation",
  jevModel: "typesafe/jev-1.14", localMs: 45000, decisionMs: 15000, generationMs: 40000,
  observationMs: 85000, lunaAttemptMs: 85000, upstreamMs: 85000,
  retries: 2, retryStatuses: [429, 503], retryPreconnect: true,
  extractionRetries: 0, jevRetries: 0, observationRetries: 0,
  maxCompletionTokens: null, expectedProxyMaxCompletionTokens: 8192,
  redirect: "error", upstreamRedirect: "manual",
  fastPhases: ["local_extraction", "uptake", "generation", "observation_targeted"],
} as const;

export type V39Pin = Readonly<{ version: typeof V39_PIN_VERSION; profileSha256: string }>;
export type V39ResolveInput = Readonly<{
  profile: Readonly<ResearchTrialProfileV3>;
  modelPin: AllTerraParticipantModelPin;
  rotationMode: RotationMode;
  terraServiceTierPolicy?: TerraServiceTierPolicy;
}>;
export type V39Manifest = typeof V39_COMPOSITION &
  Pick<ComboManifest, "variant" | "extraction" | "nextSha256" | "generationSha256"> & Readonly<{
    participantProfile: typeof V39_PARTICIPANT_PROFILE;
    runtimeVersion: typeof V39_RUNTIME_VERSION;
    generationVersion: typeof V39_GENERATION_VERSION;
    engineVersion: typeof V38_RUNTIME_VERSION;
    stateVersion: typeof V36_STATE_VERSION;
    strategyPolicy: typeof V36_STRATEGY_POLICY;
    agreedFixes: true;
    memoryPruneVersion: "claim_prune_v3";
    observationVersion: "structured_outputs_v2";
    openingMode: "scripted_v1";
    rotationMode: RotationMode;
    transport: typeof V39_TRANSPORT & Readonly<{
      terraModel: string; jevResponseModel: string; serviceTierPolicy: TerraServiceTierPolicy | null;
    }>;
  }>;
export type V39Resolved = Readonly<{
  base: string; manifest: V39Manifest; seed: string; spec: ExtractionSpec; pin: V39Pin;
  binding: Pick<ComboBinding, "text" | "build">;
}>;
export type ResolveV39 = (input: V39ResolveInput) => V39Resolved;
export type ResolveWorkerV39 = (input: Omit<V39ResolveInput, "profile">) => V39Resolved;

// logical は抽出全体で1回。sendOnce は形式修復を含め1試行ごとに1回。
export type V39Jev = Readonly<{
  participantDialogueProfile: typeof V39_PARTICIPANT_PROFILE;
  resolved: V39Resolved;
  jev: CandidateTurnRuntimeOptions["jev"];
  sendOnce: ExtractionSendOnce;
  runLogicalExtraction: <T>(phase: ExtractionPhase, run: () => Promise<T>) => Promise<T>;
}>;
export type V39Snapshot = Pick<CandidateSnapshot, "version" | "profileSha256">;
export type V39TurnRuntimeOptions = Omit<CandidateTurnRuntimeOptions,
  "rotationMode" | "spec" | "baseProfileSha256" | "sendOnce" | "jev" | "onHumanExtractionDiagnostic" | "onAiExtractionDiagnostic"
> & Readonly<{ v39: V39Jev; onV39Turn: (row: V39TurnRow) => void }>;

// 機会は確定した経路について数える。観測できないものは null、確定した空集合は []。
export type V39Origin = "human" | "ai";
export type V39OpportunityRow = Readonly<{
  issueId: string; dependency: InterventionChange["dependency"];
  row: "source" | "ordinary" | "arrival"; origin: V39Origin;
  holdOffered: boolean; carryOffered: boolean; aiHoldUsed: boolean | null;
}>;
export type V39Opportunities = Readonly<{
  routeCarryOffered: boolean | null; destinationCount: number | null;
  noDestinationOffered: boolean | null; rows: readonly V39OpportunityRow[];
}>;
export type ObserveV39Opportunities = (value: V39Opportunities) => void;

export type V39ExtractionAttempt = Pick<ExtractionAttemptStats,
  "attempt" | "repairCode" | "code" | "failureStage" | "unitCount" | "exactConcat" | "gapCount" | "gapUnits"
> & Readonly<{ overflowDeclared: boolean | null }>;
export type V39ExtractionRow = Readonly<{
  eventId: string; requestSeq: number; phase: ExtractionPhase;
  source: "terra" | "fallback_whole" | "unassessed" | null; usedUnitCount: number | null;
  result: (Pick<ExtractionStats, "targetLength" | "acceptedAttempt" | "firstAttemptOk" | "repairAttempted" |
    "repairSkipped" | "repairedOk" | "finalOk" | "finalCode" | "finalStage"> &
    Readonly<{ attempts: readonly V39ExtractionAttempt[] }>) | null;
}>;
export type V39IssueRow = Readonly<{
  issueId: string; dependency: InterventionChange["dependency"];
  selected: IssueAction["kind"]; origin: V39Origin | null;
  ifRefused: "repair_now" | "gather" | "keep_requested_hold" | null;
  executed: IssueAction["kind"] | null; executedOrigin: V39Origin | null;
  replacement: InterventionChange["to"] | null;
}>;
export type V39Movement = Readonly<{
  root: PlanRoot["kind"]; destination: TrialWorkTarget | null;
  confirmDirection: boolean; arrival: "work" | "hold" | "issue" | null;
}>;
export type V39Direction = Readonly<{
  direction: DirectionChoice["kind"]; requestedWork: RequestedWork["kind"] | null;
}>;
export type V39TurnRow = Readonly<{
  humanEventId: string; requestSeq: number; aiEventId: string | null;
  human: V39ExtractionRow | null; ai: V39ExtractionRow | null;
  priorAgreement: boolean | null;
  pending: readonly Readonly<{ issueId: string; action: "hold" | "carry"; origin: V39Origin }>[] | null;
  prestageStatus: "ok" | "unavailable" | null; recognized: V39Direction | null;
  planned: V39Direction | null; frame: string | null; branch: string | null;
  waitingIssueCount: number | null; revisitOpportunity: boolean | null;
  opportunities: V39Opportunities | null; before: V39Movement | null; after: V39Movement | null;
  issues: readonly V39IssueRow[] | null;
}>;
export type V39Research = Readonly<{
  version: typeof V39_RESEARCH_VERSION; turns: readonly V39TurnRow[];
}>;
