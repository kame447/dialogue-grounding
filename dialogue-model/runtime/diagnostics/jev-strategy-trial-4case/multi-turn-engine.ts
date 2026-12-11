import { createHash, randomInt } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { JevChoiceInput } from "../../local-grounding/jev-local-test.ts";
import { approveLocalJevStrategyTrial, createLocalJevStrategyTrial } from "../../jev-strategy-trial/local-trial.ts";
import type { LocalJevStrategyTrialSettings } from "../../jev-strategy-trial/local-trial.ts";
import { currentNamingAgreement } from "../../jev-strategy-trial/naming.ts";
import type { NamingAuthority } from "../../jev-strategy-trial/naming.ts";
import type { TrialGenerationOutput } from "../../jev-strategy-trial/generation.ts";
import { aiHoldUsed, issueStatus } from "../../jev-strategy-trial/memory.ts";
import type { TrialMemory, TrialOrigin } from "../../jev-strategy-trial/memory.ts";
import type { TrialTurnState } from "../../jev-strategy-trial/turn.ts";
import type { PublicTurn, Strategy } from "../../v26/contract.ts";
import type { LoadedBoard } from "./board.ts";
import type { Choices, Stage } from "./scenes.ts";

/**
 * A multi-turn dialogue on a prepared board. The AI side is the real runtime: each turn is one `runTurn`, and the text it
 * publishes (plus its state) is what the next turn is built from. The partner side is a deterministic responder that
 * only reads what the AI published and what the memory recorded; it never forces the AI toward a branch by turn count.
 */
export const TASK = "二人で自分の図形と相手の図形を照合し、同じ図形には同じ名前を付けます。相手側の配置と向きは自分側と異なります。";
export type JevCallRecord = Readonly<{ stage: Stage; questions: number; maxChoices: number; stateChars: number; bytes: number; sha256: string; kind: "triage" | "other" }>;
export type TurnRecord = Readonly<{
  aiTurn: number;
  status: string;
  branch: string | null;
  root: string | null;
  /** The figure (or issue) an advance or revisit goes to, when the plan names one. */
  destination: string | null;
  actions: readonly string[];
  /** Existing issues the plan left waiting this turn (not touched by the partner's utterance). */
  waiting: readonly string[];
  waitingIssueCount: number;
  revisitOpportunity: boolean;
  advanceOffered: boolean;
  practicalOffered: boolean;
  namingAuthority: NamingAuthority;
  planInputMode: "compact_with_evidence" | "paged_full";
  planPageCount: number;
  jevPermittedNames: readonly string[];
  /** Figures Terra was instructed to propose, including any required by P5. */
  jevCommandedNames: readonly string[];
  practicalNameFigures: readonly string[];
  terraProposalStatus: TrialGenerationOutput["proposal"] | null;
  terraProposedName: TrialGenerationOutput["recordedProposal"];
  practicalOrigins: readonly Readonly<{ issueId: string; origin: TrialOrigin }>[];
  issueStatuses: Readonly<Record<string, ReturnType<typeof issueStatus>>>;
  planIssues: readonly Readonly<{ id: string; action: string }>[];
  text: string | null;
  proposal: Readonly<{ figure: string; name: string }> | null;
  agreed: readonly string[];
  /** How each current agreement was reached (full, practical or elimination), by figure. */
  agreementModes: Readonly<Record<string, string>>;
  /** An AI-led hold has been used on some issue, according to the memory after this turn. */
  holdUsed: boolean;
  retracted: number;
  jev: readonly JevCallRecord[];
  humanReply: string | null;
  generationBytes: string;
}>;
export type DialogueRecord = Readonly<{
  scene: string; strategy: Strategy; namingAuthority: NamingAuthority; turns: readonly TurnRecord[]; failure: string | null; publicTurns: readonly PublicTurn[];
}>;
export type ReplyContext = Readonly<{
  ai: string;
  proposal: Readonly<{ figure: string; name: string }> | null;
  memory: TrialMemory;
  aiTurns: number;
  agreed: readonly string[];
  retracted: number;
  history: readonly PublicTurn[];
}>;
export type Observation = Readonly<{ name: string; ok: boolean | null; detail?: string }>;
export type DialogueScene = Readonly<{
  id: string;
  title: string;
  board: "b0" | "b1";
  seed: readonly PublicTurn[];
  prior: TrialMemory;
  /** The most AI turns to play. The partner may end earlier by answering null. */
  maxTurns: number;
  strategies?: readonly Strategy[];
  respond(context: ReplyContext): string | null;
  /** What the scripted offline run does: the Terra text and the Jev choices at each AI turn. */
  offline: Readonly<{ ai: readonly string[]; repairFirstAi?: readonly string[]; choose(turn: number, stage: Stage, request: JevChoiceInput): Choices }>;
  observe(record: DialogueRecord): readonly Observation[];
}>;
export type Clients = Readonly<{
  jev(request: JevChoiceInput, stage: Stage, context: Readonly<{ scene: string; strategy: Strategy; turn: number }>): Promise<unknown>;
  terra(messages: unknown, context: Readonly<{ scene: string; strategy: Strategy; turn: number; offlineText?: string }>): Promise<string>;
  leaks?(text: string): boolean;
}>;
const baseSettings = (jevModelId: string, terraModelId: string, timeouts: LocalJevStrategyTrialSettings["timeouts"], namingAuthority: NamingAuthority): LocalJevStrategyTrialSettings => ({
  modelPin: { schemaVersion: "participant_model_pin_v3", terraModelId, jevModelId },
  terraServiceTierPolicy: null,
  progressMode: "facts_and_judgment", namingAuthority, planStateMode: "compact_with_evidence",
  timeouts,
});

const destinationOf = (root: Readonly<{ kind: string; destination?: object | null }> | undefined): string | null => {
  const target = root?.destination as Readonly<Record<string, unknown>> | null | undefined;
  if (!target) return null;
  return String(target.figureId ?? target.issueId ?? target.kind);
};

const agreedFigures = (memory: TrialMemory) => [...new Set(memory.naming.agreements.map(agreement => agreement.proposal.figureId))]
  .filter(figureId => currentNamingAgreement(memory.naming, figureId));

export async function playDialogue(
  board: LoadedBoard, scene: DialogueScene, strategy: Strategy, clients: Clients,
  options: Readonly<{ jevModelId: string; terraModelId: string; timeouts: LocalJevStrategyTrialSettings["timeouts"]; offline?: boolean; namingAuthority?: NamingAuthority }>,
): Promise<DialogueRecord> {
  const namingAuthority = options.namingAuthority ?? "jev_permit";
  const assets = { ...board, syntheticMaterial: Buffer.from(JSON.stringify({ scene: scene.id, turns: scene.seed })) };
  const approval = approveLocalJevStrategyTrial(assets, baseSettings(options.jevModelId, options.terraModelId, options.timeouts, namingAuthority), new Date("2000-01-02T00:00:00.000Z"));
  let turnNumber = 0;
  let calls: JevCallRecord[] = [];
  let generation = "";
  const trial = createLocalJevStrategyTrial(approval, assets, {
    jev: async (request, stage) => {
      calls.push({
        stage, questions: Object.keys(request.questions).length,
        maxChoices: Math.max(0, ...Object.values(request.questions).map(question => Object.keys(question.criteria).length)),
        stateChars: request.state.length, bytes: Buffer.byteLength(JSON.stringify({ model: "typesafe/jev-1.14", ...request })),
        sha256: createHash("sha256").update(JSON.stringify(request)).digest("hex"),
        kind: Object.keys(request.questions).some(name => name.startsWith("triage_")) ? "triage" : "other",
      });
      return clients.jev(request, stage as Stage, { scene: scene.id, strategy, turn: turnNumber });
    },
    generate: async request => {
      generation = JSON.stringify(request.messages);
      const scripted = strategy === "repair-first" ? scene.offline.repairFirstAi ?? scene.offline.ai : scene.offline.ai;
      return clients.terra(request.messages, { scene: scene.id, strategy, turn: turnNumber, offlineText: options.offline ? scripted[turnNumber - 1] : undefined });
    },
    leaks: clients.leaks,
  });
  const publicTurns: PublicTurn[] = [...scene.seed];
  const turns: TurnRecord[] = [];
  let state: TrialTurnState | undefined;
  let failure: string | null = null;
  for (let index = 1; index <= scene.maxTurns; index++) {
    turnNumber = index;
    calls = [];
    generation = "";
    const result = await trial.runTurn(state ? { task: TASK, publicTurns, priorState: state } : { task: TASK, publicTurns, prior: scene.prior }, strategy);
    const executed = result.projection?.execution.issues ?? [];
    const planIssues = executed.map(({ subject, action }) => ({ id: subject.id, action: action.kind }));
    const offered = result.prepared.plan;
    const namingRequest = result.generationRequest;
    const base = {
      aiTurn: index, status: result.status, branch: result.selected?.branch ?? null, root: result.projection?.execution.root.kind ?? null,
      destination: destinationOf(result.projection?.execution.root),
      actions: planIssues.filter(({ action }) => action !== "unrelated_this_turn").map(({ action }) => action),
      waiting: planIssues.filter(({ action }) => action === "unrelated_this_turn").map(({ id }) => id),
      waitingIssueCount: offered.waitingIssueCount, revisitOpportunity: offered.revisitOpportunity,
      advanceOffered: !offered.ordinary && Object.entries(offered.routeRequest.questions).some(([name, question]) =>
        name.endsWith("turn_plan") && Object.hasOwn(question.criteria, "advance")),
      practicalOffered: !offered.ordinary && Object.values(offered.request.questions).some(question =>
        Object.hasOwn(question.criteria, "practical")),
      namingAuthority, planInputMode: result.planInputMode ?? "compact_with_evidence", planPageCount: result.planPageCount ?? 0,
      jevPermittedNames: namingRequest?.permittedNameFigures ?? [],
      jevCommandedNames: namingRequest?.requiredNameFigures ?? [],
      practicalNameFigures: namingRequest?.practicalNameFigures ?? [],
      practicalOrigins: executed.flatMap(({ subject, action }) =>
        action.kind === "practical" ? [{ issueId: subject.id, origin: action.origin }] : []),
      planIssues, jev: calls, generationBytes: generation,
    };
    if (result.status !== "published") {
      failure = `${result.stage}:${result.kind}`;
      turns.push({ ...base, text: null, proposal: null, terraProposalStatus: null, terraProposedName: null, issueStatuses: {}, agreed: [], agreementModes: {}, holdUsed: false, retracted: 0, humanReply: null });
      break;
    }
    state = result.state;
    publicTurns.push(result.published);
    const proposal = result.generation.recordedProposal;
    const memory = result.state.memory;
    const agreed = agreedFigures(memory);
    const retracted = memory.naming.withdrawals.length;
    const reply = scene.respond({ ai: result.published.text, proposal, memory, aiTurns: index, agreed, retracted, history: publicTurns });
    if (reply !== null) publicTurns.push({ turn: result.published.turn + 1, speaker: "human", text: reply });
    const agreementModes = Object.fromEntries(agreed.map(figure => [figure, currentNamingAgreement(memory.naming, figure)!.mode]));
    const issueStatuses = Object.fromEntries(memory.issues.map(issue => [issue.id, issueStatus(issue, memory.naming)]));
    turns.push({ ...base, text: result.published.text, proposal, terraProposalStatus: result.generation.proposal,
      terraProposedName: proposal, issueStatuses, agreed, agreementModes, holdUsed: memory.issues.some(aiHoldUsed), retracted, humanReply: reply });
    if (reply === null) break;
  }
  return { scene: scene.id, strategy, namingAuthority, turns, failure, publicTurns };
}

const WIRE = { questions: 128, choices: 256, stateChars: 40_000, bodyBytes: 1_048_576 } as const;
export type Check = Readonly<{ name: string; ok: boolean; detail?: string }>;

/** Structure checks that hold for any run, scripted or live. */
export function structureChecks(records: readonly DialogueRecord[], leaks: (text: string) => boolean): Check[] {
  return records.flatMap(record => {
    const label = `${record.scene}/${record.strategy}`;
    const calls = record.turns.flatMap(turn => turn.jev);
    const numbers = record.publicTurns.map(turn => turn.turn);
    return [
      { name: `${label}: 全ターン公開成功`, ok: record.failure === null && record.turns.every(turn => turn.status === "published"), detail: record.failure ?? undefined },
      { name: `${label}: 公開履歴の手番番号が連続し、発話者が交互`, ok: numbers.every((value, index) => value === (record.publicTurns[0]?.turn ?? 1) + index) &&
        record.publicTurns.every((turn, index) => index === 0 || turn.speaker !== record.publicTurns[index - 1].speaker) },
      { name: `${label}: 全 Jev 送信が設問${WIRE.questions}・選択肢${WIRE.choices}・state ${WIRE.stateChars}字・本文 ${WIRE.bodyBytes} バイト以内`,
        ok: calls.every(call => call.questions <= WIRE.questions && call.maxChoices <= WIRE.choices && call.stateChars <= WIRE.stateChars && call.bytes <= WIRE.bodyBytes),
        detail: `${calls.length} calls / max ${Math.max(0, ...calls.map(call => call.questions))} questions` },
      { name: `${label}: Terra の要求に条件名・内部情報がない`, ok: record.turns.every(turn => !leaks(turn.generationBytes)) },
    ];
  });
}

/**
 * Both conditions start from the same context, so the first-stage requests of the first turn (triage and prestage) must be
 * byte-identical. Later stages depend on the answers Jev gave in each branch, so they are not compared.
 */
export function firstTurnSameJev(first: DialogueRecord, second: DialogueRecord): boolean {
  const front = (record: DialogueRecord) => (record.turns[0]?.jev ?? []).filter(call => call.stage === "prestage").map(call => call.sha256);
  return front(first).length > 0 && isDeepStrictEqual(front(first), front(second));
}

/** Randomize the case and dialogue order. The review file contains only published Terra utterances. */
export function blindTerraReport(records: readonly DialogueRecord[]) {
  function shuffled<T>(values: readonly T[]): T[] {
    const output = [...values];
    for (let index = output.length - 1; index > 0; index--) {
      const other = randomInt(index + 1);
      [output[index], output[other]] = [output[other], output[index]];
    }
    return output;
  }
  const groups = new Map<string, DialogueRecord[]>();
  for (const record of records) {
    const group = groups.get(record.scene) ?? [];
    group.push(record);
    groups.set(record.scene, group);
  }
  const key = [];
  const markdown = ["# Terra 発話の比較", ""];
  for (const [caseIndex, group] of shuffled([...groups.values()]).entries()) {
    markdown.push(`## 場面 ${caseIndex + 1}`, "");
    for (const [dialogueIndex, record] of shuffled(group).entries()) {
      const label = `${caseIndex + 1}-${dialogueIndex + 1}`;
      key.push({ label, scene: record.scene, strategy: record.strategy, namingAuthority: record.namingAuthority });
      markdown.push(`### 対話 ${label}`, "");
      for (const { aiTurn, text } of record.turns) {
        if (text !== null) markdown.push(`**手番 ${aiTurn}**`, "", ...text.split("\n").map(line => `> ${line}`), "");
      }
    }
  }
  return { markdown: markdown.join("\n"), key };
}
