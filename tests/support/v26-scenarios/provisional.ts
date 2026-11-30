import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import type { LocalClaimView, LocalFunctionVerdict, LocalSegmentProposal } from "../../../dialogue-model/runtime/local-grounding/contract.ts";
import { createMemoAiExtractor } from "../../../dialogue-model/runtime/local-grounding/extract-ai.ts";
import { createMemoLocalExtractor } from "../../../dialogue-model/runtime/local-grounding/extract.ts";
import { createJevAiFunctionClassifier, createJevAiSupportChecker } from "../../../dialogue-model/runtime/local-grounding/jev-ai-public.ts";
import { createJevLocalTestClassifier } from "../../../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import type { JevLocalTestPayload } from "../../../dialogue-model/runtime/local-grounding/jev-local-test.ts";
import { priorClaimViews } from "../../../dialogue-model/runtime/local-grounding/derive.ts";
import { createReferenceGraph, previewReferenceUpdate, snapshotReferenceGraph } from "../../../dialogue-model/runtime/memory/reference-graph.mjs";
import { createLunaObserver } from "../../../dialogue-model/runtime/observation/observe.ts";
import { JevTurnError } from "../../../dialogue-model/runtime/v2/jev-turn.ts";
import { V26_RUNTIME_VERSION } from "../../../dialogue-model/runtime/v26/contract.ts";
import type {
  ApplyPartnerClaims, ApplyQuestionAnswers, ApplyReobservation, ApplyStrategy, ApplyTurnOutcome, ApplyUptake,
  BuildGenerationContext, BuildTroubleCandidates, CreateV26Memory, ExtractHumanBatch, LinkQuestionsAndAnswers,
  PartnerClaimInput, PlanTransport, PublicTurn, RequestGeneration, RequestPlan,
  RunPrestageJev, RunUptake, V26Memory, V26Runtime, V26TurnRecord,
} from "../../../dialogue-model/runtime/v26/contract.ts";
import { anchors, observationMemo, ownImage, slots } from "./fixtures.ts";
import type { ScriptedClaim, ScriptedTurn } from "./fixtures.ts";
import type { ReplayAdapter } from "./replay.ts";
import type { ReplayTransport } from "./transport.ts";

const runtimeDirectory = new URL("../../../dialogue-model/runtime/v26/", import.meta.url);
const moduleNames = ["memory", "memo-view", "qa-link", "troubles", "uptake", "reobservation-need", "prestage", "plan", "intervention", "generation"] as const;
const timeoutMs = 10000;
const observedAt = () => new Date(observationMemo.observedAt);

export async function fileExists(url: URL) {
  try {
    await access(url);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function scriptedPrestage(transport: ReplayTransport): PlanTransport {
  return { choose(input) {
    return transport.send("jev", "prestage", JSON.stringify(input), () => {
      const script = transport.currentScript();
      const state = JSON.parse(input.state) as { latestHuman: { text: string }; figures: Array<{ figureId: string; label: string }> };
      const targets = [...new Set(script.claims.filter(claim => state.latestHuman.text.includes(claim.extraction.quote)).flatMap(claim => claim.extraction.targets))];
      const referent = targets.length === 1 ? state.figures.find(figure => figure.figureId === targets[0])?.label : targets.length ? "multiple" : "none";
      assert.equal(Object.keys(input.questions).filter(key => key.startsWith("human_signal_")).length, script.human.length);
      let signalIndex = 0;
      const answers = Object.entries(input.questions).map(([key, { choices }]) => {
        let choice: string | undefined;
        if (key === "human_referent") choice = referent;
        else if (key === "reobservation_need") choice = script.reobservation ? "candidate_0" : "none";
        else if (key.startsWith("human_signal_")) choice = script.humanSignals?.[signalIndex++] ?? "none";
        assert.ok(choice && choices.includes(choice), `no scripted prestage answer for ${key}`);
        return [key, scores(choices, choice)];
      });
      return { scores: Object.fromEntries(answers), model: "synthetic-jev", choices: null };
    });
  } };
}

export async function loadProvisionalAdapter(directory = runtimeDirectory): Promise<{ adapter: ReplayAdapter } | { skip: string }> {
  const urls = moduleNames.map(name => new URL(`${name}.ts`, directory));
  const available = await Promise.all(urls.map(fileExists));
  const missing = moduleNames.filter((_, index) => !available[index]);
  if (missing.length) return { skip: `S2–S6 modules pending: ${missing.join(", ")}` };
  // Once present, module import, missing exports and execution errors must be visible.
  const modules = await Promise.all(urls.map(url => import(url.href)));
  return { adapter: provisionalAdapter(Object.assign({}, ...modules)) };
}

type Components = {
  createV26Memory: CreateV26Memory; applyPartnerClaims: ApplyPartnerClaims; applyUptake: ApplyUptake;
  applyReobservation: ApplyReobservation; applyQuestionAnswers: ApplyQuestionAnswers; applyTurnOutcome: ApplyTurnOutcome;
  buildGenerationContext: BuildGenerationContext; linkQuestionsAndAnswers: LinkQuestionsAndAnswers; buildTroubleCandidates: BuildTroubleCandidates;
  runUptake: RunUptake; extractHumanBatch: ExtractHumanBatch; runPrestageJev: RunPrestageJev;
  requestPlan: RequestPlan; applyStrategy: ApplyStrategy; requestGeneration: RequestGeneration;
};
type State = { memory: V26Memory; graph: ReturnType<typeof createReferenceGraph>; eliminationIdentified: string | null };
const publicTurns = (events: Parameters<V26Runtime["runAiTurn"]>[0]["events"]): PublicTurn[] => events.map(({ seq, speaker, text }) => ({ turn: seq, speaker, text }));

function wireSegments(claims: readonly ScriptedClaim[], text: string, previousAi: number | null): LocalSegmentProposal[] {
  return claims.filter(c => text.includes(c.extraction.quote)).map((c, i) => ({ ...c.extraction,
    segmentId: `s${i + 1}`, linkedIssueId: null, respondsToTurn: c.classification.answersPreviousAi ? previousAi : null }));
}

export function scriptedChat(transport: ReplayTransport) {
  return transport.chat((phase, body, script) => {
    if (phase === "observation_targeted") { assert.equal(script.reobservation, "fail"); return "{invalid"; }
    if (phase.startsWith("generation")) {
      assert.ok(script.generated, "a generation send needs a scripted answer");
      const { text, proposedName } = script.generated;
      return JSON.stringify({ text: typeof text === "string" ? text : text[transport.strategy], proposedName });
    }
    const material = JSON.parse((JSON.parse(body) as { messages: { role: string; content: string }[] }).messages[1].content);
    if (phase === "ai_extraction") return JSON.stringify(wireSegments(script.aiClaims ?? [], material.candidateText, null));
    const turns = material.publicTurns as PublicTurn[] | undefined;
    if (phase === "local_extraction") {
      const text = turns?.find(turn => turn.turn === material.turn && turn.speaker === "human")?.text;
      assert.ok(text, "the extraction request identifies its public utterance");
      return JSON.stringify(wireSegments(script.claims, text, turns?.filter(turn => turn.speaker === "ai").at(-1)?.turn ?? null));
    }
    assert.match(phase, /uptake/u, "unexpected Terra phase");
    const latestHuman = material.latestHuman as PublicTurn[];
    assert.ok(latestHuman?.length, "uptake includes the current human utterances");
    const reply = script.uptake?.(latestHuman.at(-1)!.turn) ?? { status: "no_update", updates: [], undecidable: [] };
    return typeof reply === "string" ? reply : JSON.stringify(reply);
  });
}

export function scriptedJev(transport: ReplayTransport, phase: string, select: (body: JevLocalTestPayload, key: string, labels: string[]) => string) {
  return {
    timeoutMs,
    readKey: async () => "sk-or-SYNTHETIC-offline-replay-key-0000",
    async fetchImpl(_url: string, init: RequestInit) {
      assert.equal(typeof init.body, "string");
      const body = init.body as string;
      return transport.send("jev", phase, body, () => {
        const payload = JSON.parse(body) as JevLocalTestPayload;
        const answers = Object.fromEntries(Object.entries(payload.questions).map(([key, question]) => {
          const labels = Object.keys(question.criteria);
          const choice = select(payload, key, labels);
          assert.ok(labels.includes(choice), `the scripted ${phase} choice ${choice} was not offered for ${key}`);
          return [key, { type: "choice", choice, probabilities: scores(labels, choice) }];
        }));
        return Response.json({ model: payload.model, id: `replay-${phase}`, usage: { cost: 0 }, answers });
      });
    },
  };
}

const scores = (choices: readonly string[], selected: string) => Object.fromEntries(choices.map(value => [value, value === selected ? 1 : 0]));

export function localChoice(payload: JevLocalTestPayload, key: string, claims: readonly ScriptedClaim[]) {
  const match = /^segment_(\d+)_(act|antecedent|answer)$/u.exec(key);
  assert.ok(match, `unexpected local question ${key}`);
  const state = JSON.parse(payload.state) as { segments: LocalSegmentProposal[]; priorClaims: { sourceTurn: number; proposition: string }[] };
  const segment = state.segments[Number(match[1])];
  const reply = claims.find(claim => claim.extraction.quote === segment.quote)?.classification;
  assert.ok(reply, `no scripted classification for ${segment.quote}`);
  if (match[2] === "act") return reply.act;
  if (match[2] === "answer") return reply.answersChecked === "yes" ? "answers_checked_point" : reply.answersChecked === "no" ? "not_an_answer" : "unknown";
  const matches = state.priorClaims.flatMap((claim, index) => claim.sourceTurn === segment.respondsToTurn &&
    (reply.antecedentProposition === undefined || claim.proposition === reply.antecedentProposition) ? [index] : []);
  if (reply.antecedentProposition !== undefined) assert.equal(matches.length, 1, `one antecedent matches ${reply.antecedentProposition}`);
  const [prior = -1] = matches;
  return prior >= 0 ? `claim_${prior}` : "none";
}

export function scriptedPlan(transport: ReplayTransport): PlanTransport {
  return { choose(input) {
    return transport.send("jev", "plan", JSON.stringify(input), () => {
      const plan = transport.currentScript().plan;
      if (plan?.failed) throw new Error("scripted Decisions failure");
      const state = JSON.parse(input.state) as Pick<Parameters<RequestPlan>[1], "namingCandidates" | "publicTurns" | "slots" | "troubles">;
      const selected = plan?.trouble;
      const target = selected ? state.troubles.findIndex(t => t.kind === selected.kind && JSON.stringify(t.figures) === JSON.stringify(selected.figures)) : -1;
      if (selected) assert.ok(target >= 0, "the expected scoped trouble is a candidate");
      const issueLeads = new Map(plan?.issueLeads?.map(issue => {
        const matches = state.troubles.flatMap((trouble, index) => trouble.kind === issue.kind &&
          trouble.figures.length === issue.figures.length && trouble.figures.every(figure => issue.figures.includes(figure)) &&
          trouble.evidence.some(evidence => evidence.quote === issue.quote) ? [index] : []);
        assert.equal(matches.length, 1, `one plan candidate matches ${issue.quote}`);
        return [matches[0], issue] as const;
      }));
      assert.equal(issueLeads.size, plan?.issueLeads?.length ?? 0, "scripted issues select distinct candidates");
      const destination = plan?.destinationFigure ?? selected?.destinationFigure;
      const name = plan?.naming;
      const namingIndex = name ? state.slots.indexOf(name.figureId) : -1;
      function choose(key: string) {
        const issueQuestion = /^(handling|alternative|human_request)_(\d+)$/u.exec(key);
        const issue = issueQuestion ? issueLeads.get(Number(issueQuestion[2])) : undefined;
        if (issue && issueQuestion?.[1] === "handling") return issue.handling;
        if (issue && issueQuestion?.[1] === "alternative") return issue.ifRefused;
        if (issueQuestion?.[1] === "human_request") {
          const request = issue?.humanRequest;
          return request ? `${request.kind}_${request.turn}` : "none";
        }
        if (key === `handling_${target}`) return selected!.handling;
        if (key.startsWith("alternative_")) return key === `alternative_${target}` ? selected!.ifRefused : "repair_now";
        if (key === "destination" && destination) return `figure_${state.slots.indexOf(destination)}`;
        if (key === `naming_${namingIndex}` && name) {
          if (name.move !== "agree") return name.move;
          const index = state.namingCandidates.findIndex(candidate => candidate.figureId === name.figureId && candidate.name === name.name);
          assert.ok(index >= 0, `the request must offer ${name.name} as a naming candidate`);
          const candidate = state.namingCandidates[index];
          const evidence = candidate.proposedBy === "human" ? candidate.proposalTurn : state.publicTurns.at(-1)?.turn;
          return `agree_${name.mode}_${index}_${evidence}`;
        }
        if (key === "close") return plan?.close ? "close" : "continue";
        if (key === "human_lead") return plan?.humanLead ?? "none";
        return "none";
      }
      const answers = Object.entries(input.questions).map(([key, { choices }]) => {
        const choice = choose(key);
        assert.ok(choices.includes(choice), `the scripted plan choice ${choice} was not offered for ${key}`);
        return [key, scores(choices, choice)];
      });
      return { scores: Object.fromEntries(answers), model: "synthetic-jev", choices: null };
    });
  } };
}

function fromAiView(claim: LocalClaimView): PartnerClaimInput {
  return { turn: claim.turn, speaker: "ai", quote: claim.quote, act: claim.act, aspect: claim.aspect, targets: claim.targets,
    name: claim.name, answersTurn: null, issueId: claim.issueId };
}

export function provisionalAdapter(components: Components): ReplayAdapter {
  return {
    createRuntime({ strategy, transport }) {
      const client = scriptedChat(transport);
      const extractor = createMemoLocalExtractor(client, { getMemo: () => observationMemo, timeoutMs });
      const classifier = createJevLocalTestClassifier({ enabled: true, ...scriptedJev(transport, "local_classification", (body, key) => localChoice(body, key, transport.currentScript().claims)) })!;
      const observer = createLunaObserver(client, { timeoutMs, now: observedAt });
      const aiExtractor = createMemoAiExtractor(client);
      const aiClassifier = createJevAiFunctionClassifier(scriptedJev(transport, "ai_classification", (body, key) => localChoice(body, key, transport.currentScript().aiClaims ?? [])));
      const aiSupport = createJevAiSupportChecker(scriptedJev(transport, "ai_support", () => "expressed"));
      const attempts: V26TurnRecord[] = [];
      const initialPrivateState = (): State => ({ memory: components.createV26Memory({ slots, observationMemo }),
        graph: createReferenceGraph({ slots }), eliminationIdentified: null });
      return {
        slots, initialPrivateState, async initializePrivateState() { return initialPrivateState(); },
        getAttempts() { return attempts; }, snapshotGraph(state) { return snapshotReferenceGraph((state as State).graph); },
        async finalRequest() { throw new Error("Final submission is outside the turn replay"); },
        async runAiTurn(input) {
          const initial = input.privateState as State;
          const events = publicTurns(input.events);
          const previousAi = events.filter(turn => turn.speaker === "ai").at(-1)?.turn ?? null;
          const latestHuman = events.filter(turn => turn.turn > (previousAi ?? 0) && turn.speaker === "human");
          const latestTurn = latestHuman.at(-1)!.turn;
          const aiTurn = latestTurn + 1;
          const options = { timeoutMs, signal: input.signal };
          const timings: Record<string, number> = {};
          async function timed<T>(phase: string, run: () => T | Promise<T>) {
            const start = performance.now();
            try { return await run(); } finally { timings[phase] = performance.now() - start; }
          }
          const batch = input.events.filter(event => event.seq > (previousAi ?? 0) && event.speaker === "human")
            .map(({ id, seq, text }) => ({ id, turn: seq, text }));
          const [extracted, uptake] = await Promise.all([
            timed("local", () => components.extractHumanBatch({ localGrounding: { extractor, classifier, ownImage, ownAnchors: anchors, timeoutMs } },
              { batch, publicTurns: events, graph: initial.graph, observationMemo, slots, signal: input.signal })),
            timed("uptake", () => components.runUptake(client, { latestHuman, recent: events, rotationMemory: observationMemo, memory: initial.memory, slots, aiTurn }, options)),
          ]);
          const { claims } = extracted;
          const graph = extracted.graphUpdate as State["graph"];
          const { reobservationNeed: need, signals } = await timed("prestage", () => components.runPrestageJev(scriptedPrestage(transport), {
            latestHuman: batch.at(-1)!, publicTurns: events, memoState: JSON.stringify({ memory: initial.memory, claims }), slots, undecidable: uptake.undecidable, batch,
          }, options));
          let memory = components.applyUptake(components.applyPartnerClaims(initial.memory, claims), uptake, aiTurn);
          let reobservation: V26TurnRecord["reobservation"]["status"] = "not_needed";
          if (need.needed && need.figureId && need.point) {
            const { figureId, point } = need;
            await timed("reobservation", async () => {
              try {
                const result = await observer.reobserve({ ownImage, ownAnchors: anchors, memo: observationMemo, figureIds: [figureId],
                  issue: { aspect: "part", question: point, partnerConstrual: null } }, options);
                memory = components.applyReobservation(memory, result, figureId, aiTurn);
                reobservation = "ok";
              } catch { reobservation = "failed"; }
            });
          }
          const { agreedNames, candidates, eliminationIdentified } = await timed("memory", () => {
            const aiClaims = priorClaimViews(graph).filter(claim => claim.speaker === "ai").map(fromAiView);
            const qa = components.linkQuestionsAndAnswers({ publicTurns: events, claims: [...aiClaims, ...claims], previous: memory.qa, latestTurn });
            memory = components.applyQuestionAnswers(memory, qa);
            const agreedNames = Object.fromEntries(memory.common.names.filter(name => name.status === "agreed").map(name => [name.figureId, name.name]));
            return { agreedNames, ...components.buildTroubleCandidates({ memory, claims, qa, publicTurns: events, signals, agreedNames, slots, latestTurn }) };
          });
          const namingCandidates: Parameters<RequestPlan>[1]["namingCandidates"][number][] = memory.common.names.flatMap(entry =>
            entry.status === "proposed_by_ai" && entry.proposalTurn !== null ? [{ figureId: entry.figureId, name: entry.name, proposalTurn: entry.proposalTurn, proposedBy: "ai" as const }] : []);
          for (const claim of claims) {
            const figureId = claim.targets.length === 1 ? claim.targets[0] : eliminationIdentified;
            if (claim.verified !== false && claim.act === "name_propose" && claim.name && figureId) namingCandidates.push({ figureId, name: claim.name, proposalTurn: claim.turn, proposedBy: "human" });
          }
          const openIssues = memory.common.issues.filter(issue => issue.state !== "resolved" && issue.state !== "practically_adopted" && !candidates.some(candidate => candidate.issueId === issue.id));
          const { plan, evidence } = await timed("plan", () => components.requestPlan(scriptedPlan(transport), { troubles: candidates,
            memoState: JSON.stringify(memory), publicTurns: events, namingCandidates, slots, agreedNames, openIssues, eliminationIdentified }, options));
          if (!plan || evidence.status === "failed") throw new JevTurnError("decision_failed");
          const { executed, record: intervention, naming } = await timed("intervention", () => components.applyStrategy(plan, candidates, strategy));
          const { output, regenerated, requestSha256, violations } = await timed("generation", async () => {
            const result = await components.requestGeneration(client, { figureCount: slots.length, ...components.buildGenerationContext({ events, memory, agreedNames,
              canPropose: naming.filter(move => move.move === "may_propose").map(move => move.figureId), observationMemo, aiTurn }), handlings: executed,
              agreements: naming.flatMap(move => move.move === "agree" && move.name && move.mode ? [{ figureId: move.figureId, name: move.name, mode: move.mode }] : []),
              retractions: naming.flatMap(move => move.move === "retract" && move.name ? [{ figureId: move.figureId, name: move.name }] : []),
              close: plan.close || plan.humanLead === "close" ? { initiator: plan.humanLead === "close" ? "human" : "ai", unresolvedFigures: slots.filter(slot => !Object.hasOwn(agreedNames, slot)) } : null,
            }, options);
            assert.ok(result.ok, "the synthetic generation is mechanically safe and valid JSON");
            return result;
          });
          memory = components.applyTurnOutcome(memory, { aiTurn, executed, naming, troubles: candidates,
            resolvedIssueIds: candidates.flatMap(candidate => candidate.issueId && plan.troubles.some(move => move.source === candidate.id && move.handling === "none") ? [candidate.issueId] : []),
            publicTurns: [...events, { turn: aiTurn, speaker: "ai", text: output.text }], publishedText: output.text,
            proposal: output.proposedName, proposalRecorded: output.proposalRecorded, statedConstrualIds: output.statedConstrualIds,
            currentFigure: eliminationIdentified ?? claims.find(claim => claim.targets.length === 1)?.targets[0] ?? memory.common.currentFigure,
          });
          const requestCounts = { terra: 0, jev: 0 };
          for (const request of transport.requests) requestCounts[request.provider]++;
          attempts.push({ version: V26_RUNTIME_VERSION, turnIndex: latestTurn, aiTurn, lastEventId: input.lastEventId ?? null,
            attemptNumber: input.requestSeq ?? 1, status: "staged", publicSpeech: output.text, local: extracted.research,
            generationGuard: { violations, regenerated, fallback: false }, strategy, uptake, reobservationNeed: need,
            reobservation: { status: reobservation }, troubles: candidates, plan, planEvidence: evidence, intervention, executed,
            generation: { proposedName: output.proposedName, proposalRecorded: output.proposalRecorded, violations, regenerated, requestSha256: requestSha256.at(-1) ?? null },
            timings, requestCounts });
          const state: State = { graph, memory, eliminationIdentified };
          return { text: output.text, privateState: state };
        },
        async completeDeferredAiExtraction(privateState, rawEvents) {
          const state = privateState as State;
          const events = publicTurns(rawEvents as Parameters<V26Runtime["runAiTurn"]>[0]["events"]);
          const ai = events.at(-1)!;
          const material = { aiSeq: ai.turn, turn: ai.turn - 1, candidateText: ai.text, publicTurns: events.slice(0, -1),
            ownSlots: slots, ownAnchors: anchors, observations: observationMemo, issueSummary: JSON.stringify(state.memory.common.issues), priorClaims: priorClaimViews(state.graph) };
          const options = { timeoutMs, signal: new AbortController().signal };
          const segments = await aiExtractor.extract(material, options);
          const verdicts = await aiClassifier.classify({ ...material, segments }, options);
          assert.equal(verdicts.length, segments.length);
          const support = await aiSupport.check({ ...material, segments, verdicts }, options);
          assert.equal(support.length, segments.length);
          const supported = new Set(support.filter(result => result.support === "expressed" || result.support === "expressed_responds").map(result => result.segmentId));
          const operations = segments.flatMap<Omit<LocalClaimView, "turn"> & { kind: "claim" }>((segment, i) => {
            const verdict: LocalFunctionVerdict = verdicts[i];
            if (verdict.act === "unknown" || !supported.has(segment.segmentId)) return [];
            const id = `${ai.turn}:ai${i + 1}`;
            return [{ kind: "claim", id, issueId: id, sourceTurn: ai.turn, speaker: "ai", source: "ai_hypothesis", act: verdict.act,
              aspect: segment.aspect, targets: segment.targets, proposition: segment.proposition, quote: segment.quote, name: null, respondsTo: verdict.respondsToClaimId }];
          });
          const proposal = state.memory.common.names.find(name => name.status === "proposed_by_ai" && name.proposalTurn === ai.turn);
          if (proposal) {
            const id = `${ai.turn}:name`;
            operations.push({ kind: "claim", id, issueId: id, sourceTurn: ai.turn, speaker: "ai", source: "ai_hypothesis", act: "name_propose",
              aspect: "name", targets: [proposal.figureId], proposition: ai.text, quote: ai.text, name: proposal.name, respondsTo: null });
          }
          const graph = previewReferenceUpdate(state.graph, { expectedRevision: state.graph.revision, turn: ai.turn, operations }, { publicTurns: events });
          const aiClaims = priorClaimViews(graph).filter(claim => claim.speaker === "ai").map(fromAiView);
          const qa = components.linkQuestionsAndAnswers({ publicTurns: events, claims: aiClaims, previous: state.memory.qa, latestTurn: ai.turn });
          return { ...state, graph, memory: components.applyQuestionAnswers(state.memory, qa) };
        },
      };
    },
    async afterPublication(runtime, state, events) { return runtime.completeDeferredAiExtraction!(state, events, null); },
    readPublishedTurn(runtime, state) {
      const { memory, eliminationIdentified } = state as State;
      return { record: runtime.getAttempts().at(-1) as V26TurnRecord, memory, eliminationIdentified };
    },
  };
}
