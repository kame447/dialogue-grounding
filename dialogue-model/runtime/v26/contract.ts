// v26 contract (v1.12, 2026-11-29 11:0x, PlumEdison). Copy verbatim to dialogue-model/runtime/v26/contract.ts.
// Types only (erasable syntax): no enums, no namespaces, no runtime code except string constants.
// Research labels (M0-M4, P1-P6) are NOT used as internal names on purpose.

export const V26_PARTICIPANT_PROFILE = "participant_dialogue_v26_recognition_split";
export const V26_RUNTIME_VERSION = "dialogue_v26_recognition_split_v1";
export const V26_GENERATION_VERSION = "terra_generation_v26";
/** v1.7: names recorded in options / state (never the old bypass_acceptance_* ids). */
export const V26_STATE_VERSION = "dialogue_v26_state_v1";
export const V26_MEMORY_VERSION = "v26_memory_v1";
export const V26_STRATEGY_POLICY = "v26_hold_carry_intervention_v1";
/** v2.0 (2026-11-29, issue independence, Issue #294): Jev judges per trouble whether the human asked to set THAT trouble aside or to
 * move away from it; only that per-trouble request keeps a hold / carry in the repair-first condition. A human reply is bound to an
 * existing issue through the quote of the claim it answered (F1), and several repair questions of one AI utterance are bound one to
 * one (F3). A separate profile, so receptions
 * approved under V26_PARTICIPANT_PROFILE (v1: plan.humanLead applies to every hold / carry of the turn) keep their behavior byte for
 * byte, and the data of the two specs never share a runtime version or a strategy policy. Generation, state, and memory versions are
 * shared (their shapes do not change; the plan's per-trouble field is told apart by strategyPolicy). */
export const V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE = "participant_dialogue_v26_issue_independence";
export const V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION = "dialogue_v26_recognition_split_v2";
export const V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY = "v26_hold_carry_intervention_v2";
/** v27 (2026-11-30, role history, decision 0007): Terra receives the public utterances as user / assistant messages in their own
 * words (in principle the whole history), the latest compact private memo, and this turn's handlings only on the turns that have them;
 * it answers in plain text, and a private trailing line (never published) declares a name proposal on a turn that permits one, and the
 * memo construals it voiced for the first time. Jev's materials, questions and the intervention are those of 2.0 (the same strategy
 * policy V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY). A failed post-publication extraction is settled as failed instead of blocking the
 * next turn, and one AI utterance may answer several open partner questions. Separate profile, runtime, generation and state versions,
 * so 1.x / 2.0 receptions, requests and records keep their bytes. v27 runs on this v26 runtime (only Terra's input and output change),
 * so its versions live here and the v26-runtime types and checks (V26ParticipantProfileId, isV26ParticipantProfile, ...) include it. */
export const V27_PARTICIPANT_PROFILE = "participant_dialogue_v27_role_history";
export const V27_RUNTIME_VERSION = "dialogue_v27_role_history_v1";
export const V27_GENERATION_VERSION = "terra_generation_v27_role_history_v1";
export const V27_STATE_VERSION = "dialogue_v27_state_v1";
/** v28 (2026-12-01, unified judgment, decision 0008): semantic judgments stay with Jev; the program keeps only formal, safety and
 * information-boundary checks and the condition's explicit intervention. On top of v27 (the same Terra request, 2.0's Jev questions plus
 * one parent-coverage question, the same strategy policy): the AI's recorded name proposal becomes an AI claim on the reference graph;
 * Jev's naming moves pass on formal public evidence only (no classifier label such as answersChecked); restating the partner's
 * proposal does not make the AI its proposer; a classification the local verification cannot make consistent is kept as unresolved
 * evidence for Jev instead of being dropped; an earlier issue is offered for a return only after the dialogue actually left it; and Jev
 * may judge that a sub-issue needs no pursuit because its parent task (the joint names of its figures) is settled (ParentCoverage,
 * independent of the issue state). Separate profile, runtime, state and memory versions, so v26 1.x / 2.0 and v27 receptions, requests
 * and records keep their bytes. The generation version and the strategy policy are v27's (their meaning does not change). */
export const V28_PARTICIPANT_PROFILE = "participant_dialogue_v28_unified_judgment";
export const V28_RUNTIME_VERSION = "dialogue_v28_unified_judgment_v1";
export const V28_STATE_VERSION = "dialogue_v28_state_v1";
export const V28_MEMORY_VERSION = "v28_memory_v1";
/** v29 (2026-12-01, perceptual parts, decision 0009): v28 plus one change of how the prepared rotation memo is read. Its regions are
 * perceived groupings of the silhouette, not drawn lines, so the AI may say a part looks like a square or a parallelogram from the outer
 * shape; only a question about the lines themselves (or a real difference of appearance) is about lines. The uptake may leave misfits
 * empty instead of inventing one, the re-observation and its need question say the same, and Terra's memo shows the perceived parts.
 * Separate profile, runtime and generation versions, so v28 receptions, requests and records keep their bytes; the state and memory
 * versions and the strategy policy are v28's (an empty misfits list of a partner reading is the only new memory value). */
export const V29_PARTICIPANT_PROFILE = "participant_dialogue_v29_perceptual_parts";
export const V29_RUNTIME_VERSION = "dialogue_v29_perceptual_parts_v1";
export const V29_GENERATION_VERSION = "terra_generation_v29_perceptual_parts_v1";
/** v30 (2026-12-01, own image and feature-based naming, decision 0011): v29 plus two changes adopted by the researcher. Terra's generation
 * request carries the AI's own figure image with the memo IDs' positions on it, and its base instruction says to answer from both the
 * image and the memo. Jev's naming question says when a name proposal is natural: the partner's public words and the own observation memo
 * share corresponding features (shape, position, size, protrusion, connection) and these distinguish the figure from the other candidates;
 * a complete match of construals is not required, and elimination, an explicit target or name from the partner and a practical name
 * stay as before. Agreement still needs public evidence. Separate profile, runtime and generation versions, so v29 receptions, requests
 * and records keep their bytes; the state and memory versions and the strategy policy are v29's (v28's). */
export const V30_PARTICIPANT_PROFILE = "participant_dialogue_v30_own_image_naming";
export const V30_RUNTIME_VERSION = "dialogue_v30_own_image_naming_v1";
export const V30_GENERATION_VERSION = "terra_generation_v30_own_image_v1";
export type V26ParticipantProfileId = typeof V26_PARTICIPANT_PROFILE | typeof V26_ISSUE_INDEPENDENCE_PARTICIPANT_PROFILE |
  typeof V27_PARTICIPANT_PROFILE | typeof V28_PARTICIPANT_PROFILE | typeof V29_PARTICIPANT_PROFILE | typeof V30_PARTICIPANT_PROFILE;
export type V26RuntimeVersion = typeof V26_RUNTIME_VERSION | typeof V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION |
  typeof V27_RUNTIME_VERSION | typeof V28_RUNTIME_VERSION | typeof V29_RUNTIME_VERSION | typeof V30_RUNTIME_VERSION;
export type V26StrategyPolicy = typeof V26_STRATEGY_POLICY | typeof V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY;
export type V26GenerationVersion = typeof V26_GENERATION_VERSION | typeof V27_GENERATION_VERSION | typeof V29_GENERATION_VERSION |
  typeof V30_GENERATION_VERSION;
export type V26StateVersion = typeof V26_STATE_VERSION | typeof V27_STATE_VERSION | typeof V28_STATE_VERSION;
export type V26MemoryVersion = typeof V26_MEMORY_VERSION | typeof V28_MEMORY_VERSION;

/** Opaque own-figure id (the existing slot id). Never shown to the partner. */
export type FigureId = string;
/** Public event sequence number. */
export type Turn = number;
export type Strategy = "repair-first" | "bypass-enabled";

export type PublicTurn = Readonly<{ turn: Turn; speaker: "human" | "ai"; text: string }>;
export type Quote = Readonly<{ turn: Turn; speaker: "human" | "ai"; quote: string }>;

// ---------------------------------------------------------------- memory layers

/** H: one hypothesis about how an own figure looks. */
export type ConstrualStatus = "current" | "previous" | "partner_lens" | "rejected";
export type ConstrualSource = "initial_memo" | "partner_reinterpretation" | "reobservation";
export type OwnConstrual = Readonly<{
  id: string;
  figureId: FigureId;
  /** Short noun phrase or null when only the whole shape is described. */
  noun: string | null;
  description: string;
  fits: readonly string[];
  misfits: readonly string[];
  status: ConstrualStatus;
  source: ConstrualSource;
  /** Partner turn that triggered a reinterpretation or a reobservation; null for the initial memo. */
  triggerTurn: Turn | null;
  /** AI turn where this construal was said publicly; null when never said. */
  publiclyStated: Turn | null;
  /** Turn index of the AI turn that last changed this entry (for the "updated this turn" mark). */
  updatedTurn: Turn;
}>;

/** P: what the partner said, kept as the partner's public claim (never an own-figure fact). */
export type PartnerClaimKind = "construal" | "feature" | "question" | "name_proposal" | "acceptance" | "rejection" |
  "difficulty" | "progress" | "other";
export type PartnerClaim = Readonly<{
  id: string;
  turn: Turn;
  quote: string;
  kind: PartnerClaimKind;
  /** Own figures the claim may refer to (AI interpretation). Empty = unspecified (NOT "all figures"). */
  candidateFigures: readonly FigureId[];
  linkState: "linked" | "ambiguous" | "unlinked";
}>;

/** Q: a public question and its answer. */
export type AnswerPolarity = "yes" | "no" | "partial" | "unknown" | "content";
export type QuestionAnswer = Readonly<{
  id: string;
  askedBy: "ai" | "human";
  questionTurn: Turn;
  questionQuote: string;
  figures: readonly FigureId[];
  issueId: string | null;
  answer: null | Readonly<{ turn: Turn; quote: string; polarity: AnswerPolarity }>;
  status: "open" | "answered" | "superseded";
}>;

/** C: common ground. Changed only by a Jev judgment plus public evidence (program-enforced). */
export type IssueState = "open" | "held" | "carried" | "resolved" | "practically_adopted";
export type LocalIssue = Readonly<{
  id: string;
  /** v1.4: the trouble kind of the candidate that opened the issue (a later candidate for this issue keeps this kind). */
  kind: TroubleKind;
  figures: readonly FigureId[];
  point: string;
  sourceTurn: Turn;
  evidence: readonly Quote[];
  state: IssueState;
  tried: readonly Readonly<{ turn: Turn; what: string; answered: boolean }>[];
  /** v28 only (the key is ABSENT in v26_memory_v1): see ParentCoverage. null = not judged for the current parent agreements. */
  parentCoverage?: ParentCoverage | null;
}>;
/** v28: Jev's closed-set judgment, for one unresolved issue, that it needs no further pursuit (covered) or still does (keep) now that
 * its parent task is settled: every figure in its scope (its figures, or all own figures when it names none) has an agreed name. It never
 * changes IssueState (an agreement does not resolve a sub-issue), it is void as soon as one of the recorded parent agreements changes
 * (a retraction or another name), and a new handling of the issue (it became important again) clears it. */
export type ParentCoverage = Readonly<{
  decision: "covered" | "keep";
  /** The AI turn whose plan made the judgment. */
  turn: Turn;
  parents: readonly Readonly<{ figureId: FigureId; name: string; agreementTurn: Turn }>[];
}>;
export type AgreementMode = "full" | "practical" | "elimination";
export type NameEntry = Readonly<{
  figureId: FigureId;
  name: string;
  status: "agreed" | "proposed_by_ai" | "proposed_by_human" | "withdrawn";
  proposalTurn: Turn | null;
  agreementTurn: Turn | null;
  mode: AgreementMode | null;
  residualMismatch: string | null;
}>;
export type CommonGround = Readonly<{
  issues: readonly LocalIssue[];
  names: readonly NameEntry[];
  currentFigure: FigureId | null;
}>;

export type V26Memory = Readonly<{
  version: V26MemoryVersion;
  own: readonly OwnConstrual[];
  partner: readonly PartnerClaim[];
  qa: readonly QuestionAnswer[];
  common: CommonGround;
  /** v28 only (the key is ABSENT in v26_memory_v1): the latest unresolved partner classifications (see UnresolvedClaim). */
  unresolvedClaims?: readonly UnresolvedClaim[];
}>;
/** v28: one part of a partner utterance whose classification the existing local verification rejected as inconsistent (or rewrote to a
 * bare acknowledgment). Kept with both readings (the classifier's antecedent turn and the extraction's turn) as evidence for Jev; it is
 * never a verified claim (P, the reference graph) and the program draws no semantic conclusion from it. */
export type UnresolvedClaim = Readonly<{
  turn: Turn;
  quote: string;
  act: string;
  aspect: string;
  targets: readonly FigureId[];
  name: string | null;
  /** The source turn of the antecedent the classifier chose (null when none or unusable). */
  classifierRespondsToTurn: Turn | null;
  /** The extraction's respondsToTurn (null when none). */
  extractedRespondsToTurn: Turn | null;
  answersChecked: "yes" | "no" | "unknown" | null;
  /** The verification's reason code (e.g. inconsistent_claim_response, act_aspect_mismatch) or acknowledged_by_verification. */
  reason: string;
}>;

// ---------------------------------------------------------------- stage 1 (recognition update)

export type UptakeUpdate = Readonly<{
  figureId: FigureId;
  noun: string | null;
  description: string;
  fits: readonly string[];
  misfits: readonly string[];
  /** also_fits: keep the own construal and add a partner lens; replaces: own view changes; does_not_fit: record misfits only. */
  relation: "also_fits" | "replaces" | "does_not_fit";
  triggerTurn: Turn;
}>;
export type UptakeResult = Readonly<{
  status: "ok" | "no_update" | "failed";
  updates: readonly UptakeUpdate[];
  /** Points that the geometry and memo cannot decide (material for the reobservation-need question). */
  undecidable: readonly Readonly<{ figureId: FigureId; point: string }>[];
  latencyMs: number | null;
}>;
export type ReobservationNeed = Readonly<{
  status: "ok" | "failed";
  needed: boolean;
  figureId: FigureId | null;
  point: string | null;
}>;

// ---------------------------------------------------------------- troubles, plan, intervention

export type TroubleKind = "explicit_mismatch" | "understanding_difficulty" | "unidentified_referent" |
  "denial_or_retraction" | "insufficient_answer" | "naming_conflict";
export type TroubleCandidate = Readonly<{
  id: string;
  kind: TroubleKind;
  /** Never widened to all own figures. Empty = figure-unspecific. */
  figures: readonly FigureId[];
  point: string;
  evidence: readonly Quote[];
  issueId: string | null;
  judgmentRelevant: boolean;
}>;

export type Handling = "none" | "repair_now" | "revisit" | "hold" | "carry" | "practical" | "consult";
export type RefusalReplacement = "repair_now" | "consult";
/** v2.0: Jev's per-trouble closed-set judgment, bound to ONE latest human public turn (a human turn after the previous AI turn):
 * the human explicitly asked to set this trouble aside ("hold") or to leave it for another figure / point ("move_on"), also when the
 * request covers a wider scope that contains this trouble's target and point. The program never infers it from the text. */
export type HumanRequest = Readonly<{ kind: "hold" | "move_on"; turn: Turn }>;
export type PlanTrouble = Readonly<{ source: string; handling: Handling; ifRefused: RefusalReplacement;
  /** v2.0 only (the key is ABSENT in v1 plans): null when the human did not ask this for this trouble. In v2 only this keeps a hold /
   * carry in the repair-first condition; it never changes Jev's handling. */
  humanRequest?: HumanRequest | null }>;
export type Destination = Readonly<{ kind: "partner_choice" | "other_figure" | "old_issue"; figureId: FigureId | null; issueId: string | null;
  /** v1.5: for old_issue, the point of that issue (copied from C by the program) so Terra can say what is taken up again; else null. */
  issuePoint: string | null }>;
export type NamingMove = Readonly<{
  figureId: FigureId;
  move: "none" | "may_propose" | "agree" | "retract";
  name: string | null;
  evidenceTurn: Turn | null;
  mode: AgreementMode | null;
  /** v28 agreements retain the selected candidate's source. */
  proposalTurn?: Turn;
  proposedBy?: "ai" | "human";
}>;
/** v28 adds `tried` (the issue's handling history) for Jev; absent before v28. */
export type OpenIssueRef = Readonly<Pick<LocalIssue, "id" | "kind" | "point" | "figures" | "state"> & { tried?: LocalIssue["tried"] }>;
/** v28: an unresolved earlier issue whose parent task is settled and not yet judged (RequestPlan namedIssues); parents are the agreed
 * names of the figures in its scope. */
export type NamedIssueRef = Readonly<OpenIssueRef & { tried: LocalIssue["tried"];
  parents: readonly Readonly<{ figureId: FigureId; name: string }>[] }>;
/** v28 (record only): the formal check of one naming move of the plan; reason is a short code when dropped, else null. */
export type NamingGateDecision = Readonly<{
  figureId: FigureId; move: NamingMove["move"]; name: string | null; evidenceTurn: Turn | null; mode: AgreementMode | null;
  result: "confirmed" | "dropped"; reason: string | null;
}>;
export type V26Plan = Readonly<{
  troubles: readonly PlanTrouble[];
  destination: Destination | null;
  naming: readonly NamingMove[];
  close: boolean;
  /** v1.6: an AI-initiated return to ONE earlier unresolved issue (from RequestPlan openIssues), common to both conditions and NOT
   * subject to the intervention. Kept only on a quiet turn: dropped (and recorded in resolutions) when any trouble of this turn has a
   * handling other than "none", unless it equals the old_issue destination of a carry. The runtime then adds a synthetic candidate
   * (kind/point/figures of that issue, issueId set, judgmentRelevant false) so the revisit flows as an ExecutedHandling "revisit". */
  revisitIssueId: string | null;
  /** v1.9: did the latest human utterance(s) explicitly ask to move on, to pause the current point, or to end? A Jev closed-set
   * judgment (as the existing human_move_on_source), common to both conditions; the program never infers it from the text.
   * v1 move_on / hold: this turn's hold and carry handlings are human-led and are NOT replaced in either condition (turn-wide).
   * v2.0 move_on / hold: recorded only; the exemption comes from PlanTrouble.humanRequest of each trouble.
   * close (v1 and v2): GenerationInput.close with initiator "human". */
  humanLead: "none" | "move_on" | "hold" | "close";
  /** v28 only (the key is ABSENT before v28): Jev's ParentCoverage decision for each issue offered in RequestPlan namedIssues. */
  parentCoverage?: readonly Readonly<{ issueId: string; decision: ParentCoverage["decision"] }>[];
}>;
export type PlanEvidence = Readonly<{
  status: "ok" | "failed";
  /** v1.2: deterministic resolutions of contradictory answers (e.g. "carry_destination_defaulted:<source>", "destination_dropped"); empty when none. */
  resolutions: readonly string[];
  /** Raw per-question scores as returned (uncalibrated; never thresholded). */
  scores: Readonly<Record<string, Readonly<Record<string, number>>>> | null;
  model: string | null;
  latencyMs: number | null;
}>;

export type InterventionRecord = Readonly<{
  strategy: Strategy;
  /** v1.9: hold / carry handlings kept because the human led the move (v1: plan.humanLead move_on / hold; v2.0: that trouble's
   * humanRequest); never replaced. */
  humanLedKept: readonly string[];
  replaced: readonly Readonly<{ source: string; from: "hold" | "carry"; to: RefusalReplacement }>[];
  /** v2.0 wording (same value as v1 there, where kept and replaced carries never mix): the plan had a destination, a carry was replaced,
   * and no executed carry still uses the destination. */
  destinationDropped: boolean;
}>;
/** What Terra receives per trouble after the intervention. No strategy name, no "replaced" flag. */
export type ExecutedHandling = Readonly<{
  source: string;
  handling: Exclude<Handling, "none">;
  figures: readonly FigureId[];
  point: string;
  evidence: readonly Quote[];
  destination: Destination | null;
  name: string | null;
  /** v1.9: true for a hold / carry that follows the partner's explicit lead (accept the partner's move; do not propose it).
   * v2.0: only when this trouble's humanRequest is not null. */
  humanLed: boolean;
}>;

// ---------------------------------------------------------------- generation

/** Compressed memo for Terra, built by the program from V26Memory (no LLM summary). */
export type TerraFigureView = Readonly<{
  figureId: FigureId;
  shape: readonly string[];
  construals: readonly Readonly<{ id: string; noun: string | null; description: string; status: ConstrualStatus; fits: readonly string[];
    misfits: readonly string[]; source: ConstrualSource; publiclyStated: boolean; updatedThisTurn: boolean }>[];
  partnerClaims: readonly Readonly<{ turn: Turn; quote: string; kind: PartnerClaimKind }>[];
  name: Readonly<{ name: string; status: NameEntry["status"]; turn: Turn | null; mode: AgreementMode | null }> | null;
  canPropose: boolean;
}>;
export type TerraMemoView = Readonly<{
  figures: readonly TerraFigureView[];
  currentFigure: FigureId | null;
  unansweredPartnerQuestions: readonly Readonly<{ turn: Turn; quote: string }>[];
  awaitingAiQuestions: readonly Readonly<{ turn: Turn; quote: string }>[];
}>;
export type GenerationInput = Readonly<{
  figureCount: number;
  /** v26.2 only; keep legacy v26 generation requests byte-identical. */
  matchPartnerTone?: boolean;
  window: readonly PublicTurn[];
  outsideQuotes: readonly Quote[];
  memo: TerraMemoView;
  handlings: readonly ExecutedHandling[];
  agreements: readonly Readonly<{ figureId: FigureId; name: string; mode: AgreementMode }>[];
  retractions: readonly Readonly<{ figureId: FigureId; name: string }>[];
  /** v1.5: an ending consultation. initiator "ai" when the plan chose close; "human" when the partner asked to end (both conditions accept it).
   * unresolvedFigures: own figures without an agreed name (the utterance must not claim everything is settled). */
  close: Readonly<{ initiator: "ai" | "human"; unresolvedFigures: readonly FigureId[] }> | null;
}>;
export type GenerationOutput = Readonly<{
  text: string;
  proposedName: null | Readonly<{ figure: FigureId; name: string }>;
  /** True only when proposedName was given and its name appears in text. */
  proposalRecorded: boolean;
  /** v1.7: memo construal ids Terra declares it voiced in this utterance (record only: unknown ids are dropped, it never gates or
   * rewrites anything). Feeds OwnConstrual.publiclyStated. Optional in Terra's JSON; [] when absent. */
  statedConstrualIds: readonly string[];
  /** v27 only: what Terra's private trailing lines declared (absent on the v26 JSON path). */
  privateRecord?: TerraPrivateRecord;
}>;
/** v27 (record only): Terra's private trailing lines, removed from the published text before any check. `proposal`:
 * not_requested = no proposal was permitted this turn; none = "##提案 なし"; named = a figure and a name were declared (recorded in C
 * only under the v26 rule: a permitted figure and the name literally in the published text); missing / malformed = a permitted turn
 * without one valid line after the one shared rewrite (a recorded gap: never read as "no proposal", nothing enters C). */
export type TerraPrivateRecord = Readonly<{
  proposal: "not_requested" | "none" | "named" | "missing" | "malformed";
  proposedRaw: Readonly<{ figure: string; name: string }> | null;
  /** Construal labels declared on "##見立て" (as written; GenerationOutput.statedConstrualIds holds the known ones mapped back). */
  construalLabels: readonly string[];
}>;

// ---------------------------------------------------------------- per-turn record

export type V26TurnRecord = Readonly<{
  /** v2.0: V26_RUNTIME_VERSION (v1 profile) or V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION (issue-scoped lead profile). */
  version: V26RuntimeVersion;
  /** v1.7 common envelope (same names/meaning as JevTurnTrace so settleJevTurnTraces & co. can be reused structurally). */
  turnIndex: Turn;
  /** The AI publication seq this attempt would publish at (turnIndex + 1). S2/S3 "aiTurn" is this value. */
  aiTurn: Turn;
  lastEventId: string | null;
  attemptNumber: number;
  status: "staged" | "committed" | "superseded" | "error" | "aborted";
  publicSpeech: string | null;
  generationGuard: Readonly<{ violations: readonly string[]; regenerated: boolean; fallback: boolean }>;
  local: unknown | null;
  aiPublic?: unknown;
  errorCode?: string;
  strategy: Strategy;
  uptake: UptakeResult;
  reobservationNeed: ReobservationNeed;
  reobservation: Readonly<{ status: "not_needed" | "ok" | "failed" }>;
  troubles: readonly TroubleCandidate[];
  plan: V26Plan | null;
  planEvidence: PlanEvidence;
  intervention: InterventionRecord;
  executed: readonly ExecutedHandling[];
  generation: Readonly<{ proposedName: GenerationOutput["proposedName"]; proposalRecorded: boolean; violations: readonly string[];
    regenerated: boolean; requestSha256: string | null;
    /** v27 only (record only). */
    privateRecord?: TerraPrivateRecord;
    /** v27 only: public turns moved, verbatim with their speakers, out of the role messages into one earlier-history system
     * message because the request would pass the proxy's 256-message limit (0 when every public turn kept its role). */
    foldedTurns?: number }>;
  timings: Readonly<Record<string, number>>;
  requestCounts: Readonly<{ terra: number; jev: number }>;
  /** v28 only (diagnostics, never read back): the formal check of each naming move (a dropped move keeps its reason). */
  namingGate?: readonly NamingGateDecision[];
  /** v28 only (diagnostics): the unresolved partner classifications of this turn (also kept in V26Memory.unresolvedClaims). */
  unresolvedClaims?: readonly UnresolvedClaim[];
}>;

// ---------------------------------------------------------------- module APIs (contract v1, 2026-11-29 08:2x)
// Each module exports exactly these names (extra private helpers are fine). Signatures may gain optional fields
// only after telling the parent. All functions are pure unless marked async; none may throw for a model failure:
// model failures become status "failed" values (the only exception is the plan, see requestPlan).

export type Message = Readonly<{ role: "system" | "user" | "assistant"; content: string }>;
/** v30 only: the AI's own figure image, presented once in the generation request (never the partner's image or the answer key). */
export type OwnImageMessage = Readonly<{ role: "user"; content: readonly (Readonly<{ type: "text"; text: string }> |
  Readonly<{ type: "image_url"; image_url: Readonly<{ url: string }> }>)[] }>;
export type RequestMessage = Message | OwnImageMessage;
export type ChatClientLike = Readonly<{
  complete(messages: Message[], options: { phase: string; timeoutMs: number; signal?: AbortSignal }): Promise<{ text: string }>;
}>;
/** Minimal view of an existing verified local claim (see local-grounding/contract.ts LocalClaimView); S2/S5 map it. */
export type PartnerClaimInput = Readonly<{
  turn: Turn; speaker: "human" | "ai"; quote: string; act: string; aspect: string;
  targets: readonly FigureId[]; name: string | null; answersTurn: Turn | null;
  /** v2.0: verified antecedent's public quote, used only in the local trouble-candidate input. */
  answersQuote?: string | null;
  /** v1.3: false when the existing local verification rejected the claim (it is then given only so qa-link can rebuild a public
   * answer from the public quote and the classification; P must not record it as a partner claim). Absent = verified. */
  verified?: boolean;
  /** v1.3: the existing classifier's answersChecked for this claim, when it has one. */
  answersChecked?: "yes" | "no" | "unknown" | null;
  /** v1.3: the local issue the classifier linked the claim to, when it has one (may be dropped by the old verification). */
  issueId?: string | null;
  /** v28 only, on a verified: false row: the verification's reason code (UnresolvedClaim.reason). */
  unresolvedReason?: string;
  /** v28 only, on a verified: false row: the extraction's respondsToTurn (answersTurn keeps the 1.3 classifier-first reading). */
  extractedRespondsToTurn?: Turn | null;
}>;

// memory.ts (S2)
export type CreateV26Memory = (input: Readonly<{ slots: readonly FigureId[]; observationMemo: unknown;
  /** v28: V28_MEMORY_VERSION adds unresolvedClaims and Issue.parentCoverage. Absent = V26_MEMORY_VERSION. */
  version?: V26MemoryVersion }>) => V26Memory;
export type ApplyPartnerClaims = (memory: V26Memory, claims: readonly PartnerClaimInput[]) => V26Memory;
export type ApplyUptake = (memory: V26Memory, uptake: UptakeResult, aiTurn: Turn) => V26Memory;
export type ApplyReobservation = (memory: V26Memory, result: unknown, figureId: FigureId, aiTurn: Turn) => V26Memory;
export type ApplyQuestionAnswers = (memory: V26Memory, qa: readonly QuestionAnswer[]) => V26Memory;
export type ApplyTurnOutcome = (memory: V26Memory, outcome: Readonly<{
  aiTurn: Turn; executed: readonly ExecutedHandling[]; naming: readonly NamingMove[];
  /** v1.1: public turns through aiTurn, to check evidenceTurn and AI public statements against the real public record. */
  publicTurns: readonly PublicTurn[];
  /** v1.2: this turn's trouble candidates; ExecutedHandling.source is a candidate id. A candidate with issueId continues that issue;
   * a candidate without issueId that was executed opens a new issue whose id is the candidate id. */
  troubles: readonly TroubleCandidate[];
  /** v1.2: issue ids Jev judged settled this turn (a candidate with issueId whose plan handling was "none"). */
  resolvedIssueIds: readonly string[];
  parentCoverage?: Readonly<{ slots: readonly FigureId[]; decisions: NonNullable<V26Plan["parentCoverage"]> }>;
  publishedText: string; proposal: GenerationOutput["proposedName"]; proposalRecorded: boolean;
  statedConstrualIds: readonly string[]; currentFigure: FigureId | null;
}>) => V26Memory;
export type ValidateV26Memory = (value: unknown, slots: readonly FigureId[], version?: V26MemoryVersion) => V26Memory;

// memo-view.ts (S2)
export type BuildGenerationContext = (input: Readonly<{
  events: readonly PublicTurn[]; memory: V26Memory; agreedNames: Readonly<Record<FigureId, string>>;
  /** v1.1: the pinned observation memo (with its rotation memory); G is read from it, never copied into V26Memory. */
  observationMemo: unknown;
  canPropose: readonly FigureId[]; aiTurn: Turn;
}>) => Readonly<{ window: readonly PublicTurn[]; outsideQuotes: readonly Quote[]; memo: TerraMemoView }>;

// qa-link.ts / troubles.ts (S5)
export type LinkQuestionsAndAnswers = (input: Readonly<{
  publicTurns: readonly PublicTurn[]; claims: readonly PartnerClaimInput[]; previous: readonly QuestionAnswer[]; latestTurn: Turn;
}>) => readonly QuestionAnswer[];
export type BuildTroubleCandidates = (input: Readonly<{
  memory: V26Memory; claims: readonly PartnerClaimInput[]; qa: readonly QuestionAnswer[];
  /** Absent or v1 preserves the turn-only fallback for related issue evidence. */
  strategyPolicy?: V26StrategyPolicy;
  /** v1.4: public turns through latestTurn (to avoid re-raising old unanswered points every turn). */
  publicTurns: readonly PublicTurn[];
  /** v1.10: Jev's per-utterance signals (difficulty -> understanding_difficulty, mismatch -> explicit_mismatch,
   * retraction -> denial_or_retraction, unidentified -> unidentified_referent). Semantic categories come ONLY from these signals,
   * the existing classification (act/aspect/targets) and Q; no regular expression over the utterance text decides a category. */
  signals: readonly HumanSignal[];
  agreedNames: Readonly<Record<FigureId, string>>; slots: readonly FigureId[]; latestTurn: Turn;
}>) => Readonly<{ candidates: readonly TroubleCandidate[]; eliminationIdentified: FigureId | null }>;

// uptake.ts / reobservation-need.ts (S6)
export type RunUptake = (client: ChatClientLike, input: Readonly<{
  latestHuman: readonly PublicTurn[]; recent: readonly PublicTurn[]; rotationMemory: unknown; memory: V26Memory;
  slots: readonly FigureId[]; aiTurn: Turn;
  /** v29 only: set by the turn runtime of a v29 reception whose memo carries a rotation memory (the perceptual reading of its regions).
   * Absent, the request and the reading of the reply keep the earlier bytes. */
  perceptualParts?: true;
}>, options: Readonly<{ timeoutMs: number; signal?: AbortSignal }>) => Promise<UptakeResult>;
export type BuildReobservationNeedQuestion = (undecidable: UptakeResult["undecidable"], slots: readonly FigureId[], perceptualParts?: boolean) =>
  Readonly<{ key: string; prompt: string; choices: readonly string[] }> | null;
export type ReadReobservationNeed = (answer: unknown, undecidable: UptakeResult["undecidable"]) => ReobservationNeed;

// prestage.ts (S6, v1.8)
export type HumanBatchTurn = Readonly<{ id: string; turn: Turn; text: string }>;
/** Every human utterance since the last AI publication, each through the EXISTING local grounding (extraction + classification +
 * verification), reused unchanged. Verified claims and the rejected-but-classified ones (verified: false) both come back. */
export type ExtractHumanBatch = (deps: Readonly<{ localGrounding: unknown }>, input: Readonly<{
  batch: readonly HumanBatchTurn[]; publicTurns: readonly PublicTurn[]; graph: unknown; observationMemo: unknown;
  slots: readonly FigureId[]; signal?: AbortSignal;
}>) => Promise<Readonly<{ status: "ok" | "partial" | "failed"; claims: readonly PartnerClaimInput[]; graphUpdate: unknown;
  research: readonly unknown[]; latencyMs: number | null }>>;
export type ReferentScores = Readonly<{ status: "ok" | "failed"; turn: Turn; scores: Readonly<Record<string, number>> | null;
  /** v1.12: the chosen label mapped back to an own slot id, "none" or "multiple" (the API choice when valid, else the highest score);
   * null on failure. Recorded only; never thresholded and never used as the action target. */
  choice: string | null }>;
/** ONE Jev request after extraction and uptake: the latest human utterance's referent distribution (own figures + none + multiple;
 * uncalibrated, recorded, never thresholded) and the reobservation need (only when uptake returned undecidable points). The two
 * questions do not depend on each other. Failure never throws: referent "failed", reobservationNeed not needed. */
/** v1.10: what each human utterance of the batch expresses, judged by Jev (closed set). The program never infers these from the text. */
export type HumanSignalKind = "none" | "difficulty" | "mismatch" | "retraction" | "unidentified";
export type HumanSignal = Readonly<{ turn: Turn; status: "ok" | "failed"; signal: HumanSignalKind | null;
  scores: Readonly<Record<string, number>> | null }>;
export type RunPrestageJev = (transport: PlanTransport, input: Readonly<{
  latestHuman: HumanBatchTurn; publicTurns: readonly PublicTurn[]; memoState: string; slots: readonly FigureId[];
  undecidable: UptakeResult["undecidable"];
  perceptualParts?: boolean;
  /** v1.10: every human utterance since the last AI publication (one signal question each; usually one). */
  batch: readonly HumanBatchTurn[];
}>, options: Readonly<{ timeoutMs: number; signal?: AbortSignal }>) => Promise<Readonly<{
  referent: ReferentScores; reobservationNeed: ReobservationNeed; model: string | null; latencyMs: number | null;
  /** v1.10: one per batch utterance; on failure status "failed", signal null (the turn continues without signal candidates). */
  signals: readonly HumanSignal[] }>>;

// plan.ts / intervention.ts (S4)
export type PlanTransport = Readonly<{
  /** One Decisions API request with several closed-set questions; resolves raw per-question scores or rejects. */
  choose(input: Readonly<{ state: string; questions: Readonly<Record<string, Readonly<{ prompt: string; choices: readonly string[] }>>> }>,
    options: Readonly<{ signal?: AbortSignal; timeoutMs: number }>): Promise<Readonly<{ scores: Readonly<Record<string, Readonly<Record<string, number>>>>; model: string | null;
    /** v1.11: the label the Decisions API itself chose for each question (authoritative, as in the existing versions); null for a
     * score-only transport (tests). A reader uses choices[key] when it is one of that question's labels, else the highest score
     * (ties by presentation order). Never re-select over a valid API choice. */
    choices: Readonly<Record<string, string>> | null }>>;
}>;
export type RequestPlan = (transport: PlanTransport, input: Readonly<{
  troubles: readonly TroubleCandidate[]; memoState: string; publicTurns: readonly PublicTurn[];
  /** v1.6: earlier unresolved issues (open / held / carried) that are not among this turn's troubles: the only allowed old_issue
   * destinations and revisit choices. */
  openIssues: readonly OpenIssueRef[];
  /** v1.7: from BuildTroubleCandidates: the one unnamed own figure left once agreed figures are excluded (material for an
   * "elimination" agreement or a name proposal; never an agreement by itself). */
  eliminationIdentified: FigureId | null;
  namingCandidates: readonly Readonly<{ figureId: FigureId; name: string; proposalTurn: Turn; proposedBy: "ai" | "human" }>[];
  slots: readonly FigureId[]; agreedNames: Readonly<Record<FigureId, string>>;
  /** v2.0: absent or V26_STRATEGY_POLICY gives the v1 question set and plan shape unchanged; V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY adds the
   * per-trouble human_request_<i> question and PlanTrouble.humanRequest. The same in both conditions; never sent to Jev. */
  strategyPolicy?: V26StrategyPolicy;
  /** v28 only: earlier unresolved issues whose parent task is settled and not yet judged; one parent_coverage_<i> question each. */
  namedIssues?: readonly NamedIssueRef[];
  /** v28 only: the v28 plan material (openIssues with tried, namedIssues, the unresolved-evidence note). Absent = the v27 request. */
  unifiedJudgment?: boolean;
  /** v30 only: the naming question says when a proposal is natural (corresponding features that distinguish the figure). Absent = v29. */
  featureNaming?: true;
}>, options: Readonly<{ signal?: AbortSignal; timeoutMs: number }>) => Promise<Readonly<{ plan: V26Plan | null; evidence: PlanEvidence }>>;
/** v2.0: policy absent or V26_STRATEGY_POLICY = v1 (turn-wide plan.humanLead); V26_ISSUE_INDEPENDENCE_STRATEGY_POLICY = per-trouble humanRequest. */
export type ApplyStrategy = (plan: V26Plan, troubles: readonly TroubleCandidate[], strategy: Strategy, policy?: V26StrategyPolicy) =>
  Readonly<{ executed: readonly ExecutedHandling[]; record: InterventionRecord; naming: readonly NamingMove[]; close: boolean }>;

// generation.ts (S3)
export type BuildGenerationMessages = (input: GenerationInput) => Message[];
export type ReadGenerationOutput = (text: string, memo: TerraMemoView) =>
  Readonly<{ ok: true; output: GenerationOutput } | { ok: false; reason: "not_json" | "bad_shape" | "empty" }>;
export type GenerationViolations = (text: string, messages: readonly Message[]) => readonly string[];
/** v1.1: one generation with at most ONE shared rewrite for a structure mismatch or a mechanical violation (as the existing OFF path).
 * No in-turn stall retry (the existing Jev path has none; the queue recovery retries the turn). Client errors (timeout, network)
 * propagate unchanged for the runtime to map with the existing normalizeGenerationErrorCode. An unknown/unlisted proposedName never
 * triggers a rewrite; it is only not recorded. */
export type GenerationResult =
  | Readonly<{ ok: true; output: GenerationOutput; violations: readonly string[]; regenerated: boolean; requestSha256: readonly string[];
    /** v27 only (see V26TurnRecord.generation.foldedTurns). */
    foldedTurns?: number }>
  | Readonly<{ ok: false; code: "unsafe_generation" | "empty_response"; violations: readonly string[]; regenerated: boolean; requestSha256: readonly string[];
    foldedTurns?: number }>;
export type RequestGeneration = (client: ChatClientLike, input: GenerationInput,
  options: Readonly<{ timeoutMs: number; signal?: AbortSignal }>) => Promise<GenerationResult>;

// turn.ts (S1): same outer shape as createJevTurnRuntime.
export type V26Runtime = Readonly<{
  slots: readonly FigureId[];
  initialPrivateState(): unknown;
  initializePrivateState(options?: { signal?: AbortSignal }): Promise<unknown>;
  runAiTurn(input: { events: readonly { id: string; seq: number; speaker: "human" | "ai"; text: string }[]; signal?: AbortSignal;
    privateState: unknown; lastEventId?: string | null; requestSeq?: number | null }): Promise<{ text: string; privateState: unknown }>;
  finalRequest(input: { events: readonly unknown[]; privateState: unknown }, retry?: boolean): Promise<{ text: string }>;
  completeDeferredAiExtraction?(privateState: unknown, events: readonly unknown[], research: unknown, signal?: AbortSignal): Promise<unknown>;
  getAttempts(): unknown[];
  snapshotGraph(state: unknown, events?: readonly unknown[]): unknown;
}>;
