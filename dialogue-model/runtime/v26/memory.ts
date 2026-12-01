import { figureRotation } from "../decision/rotation-memory-guidance.ts";
import type { ObservationMemo } from "../observation/contract.ts";
import { V26_MEMORY_VERSION, V28_MEMORY_VERSION } from "./contract.ts";
import type {
  ApplyPartnerClaims, ApplyQuestionAnswers, ApplyReobservation, ApplyTurnOutcome, ApplyUptake, CreateV26Memory,
  LocalIssue, OwnConstrual, PartnerClaimKind, PartnerClaimInput, Quote, UnresolvedClaim, V26Memory, ValidateV26Memory,
} from "./contract.ts";
import { gateNamingMoves, gateUnifiedNamingMoves } from "./naming-gate.ts";
import type { NamingEvidence } from "./naming-gate.ts";
import type { LocalHumanClaim } from "./prestage.ts";

const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const turnNumber = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" &&
  Object.getPrototypeOf(value) === Object.prototype;
const listOf = <T>(value: unknown, valid: (item: unknown) => item is T): value is readonly T[] =>
  Array.isArray(value) && [...value].every(valid);
const strings = (value: unknown): value is readonly string[] => listOf(value, nonempty);

export const createV26Memory: CreateV26Memory = ({ slots, observationMemo, version = V26_MEMORY_VERSION }) => {
  // The runtime owns validation of the observation memo and its reception pin.
  const figures = (observationMemo as ObservationMemo | null | undefined)?.figures ?? [];
  const own = slots.flatMap((figureId): OwnConstrual[] => {
    const figure = figures.find(row => row.id === figureId);
    const rotation = figureRotation(figure);
    const whole = rotation?.current.whole[0];
    const observation = rotation === null ? figure?.holistic?.[0] : undefined;
    if (!whole && !observation) return [];
    return [{
      id: JSON.stringify(["initial_memo", figureId]), figureId, noun: whole?.noun ?? null,
      description: whole ? `${whole.posture}。${whole.direction}` : observation!.construal,
      fits: whole ? rotation!.regions.flatMap(region => {
        const role = whole.roles[region.id];
        return role ? [`画面上で${region.at}の${region.shapeName}が${role}に見える`] : [];
      }) : [...observation!.basis], misfits: [],
      status: "current", source: "initial_memo", triggerTurn: null, publiclyStated: null, updatedTurn: 0,
    }];
  });
  const common = { issues: [], names: [], currentFigure: null };
  // v28 adds the unresolved classifications (and Issue.parentCoverage); v26_memory_v1 keeps its exact shape.
  return version === V28_MEMORY_VERSION ? { version, own, partner: [], qa: [], common, unresolvedClaims: [] }
    : { version: V26_MEMORY_VERSION, own, partner: [], qa: [], common };
};

function claimKind({ act, aspect }: PartnerClaimInput): PartnerClaimKind {
  switch (act) {
    case "construe": return "construal";
    case "ask": return "question";
    case "name_propose": return "name_proposal";
    case "agree": case "name_accept": return "acceptance";
    case "deny": case "withdraw": case "name_reject": return "rejection";
    case "difficulty": return "difficulty";
    case "progress": return "progress";
    case "assert": return aspect === "construal" ? "construal" : aspect === "progress" ? "progress" : "feature";
    default: return aspect === "progress" ? "progress" : "other";
  }
}

export const applyPartnerClaims: ApplyPartnerClaims = (memory, claims) => {
  const partner = new Map(memory.partner.map(claim => [claim.id, claim]));
  for (const claim of claims) {
    if (claim.speaker !== "human" || claim.verified === false || !nonempty(claim.quote) || !turnNumber(claim.turn)) continue;
    const candidateFigures = [...new Set(claim.targets)];
    const kind = claimKind(claim);
    const id = JSON.stringify([claim.turn, claim.quote, kind]);
    partner.set(id, {
      id, turn: claim.turn, quote: claim.quote, kind, candidateFigures,
      linkState: candidateFigures.length === 1 ? "linked" : candidateFigures.length ? "ambiguous" : "unlinked",
    });
  }
  return { ...memory, partner: [...partner.values()] };
};

export function applyUnresolvedClaims(memory: V26Memory, claims: readonly LocalHumanClaim[]): {
  memory: V26Memory; added: readonly UnresolvedClaim[];
} {
  if (memory.version !== V28_MEMORY_VERSION) return { memory, added: [] };
  const existing = memory.unresolvedClaims ?? [];
  const key = ({ turn, quote, act, reason }: UnresolvedClaim) => JSON.stringify([turn, quote, act, reason]);
  const seen = new Set(existing.map(key));
  const added: UnresolvedClaim[] = [];
  for (const claim of claims) {
    if (claim.speaker !== "human" || claim.verified !== false || !claim.unresolvedReason ||
        !nonempty(claim.quote) || !turnNumber(claim.turn)) continue;
    const entry: UnresolvedClaim = { turn: claim.turn, quote: claim.quote, act: claim.act, aspect: claim.aspect,
      targets: [...new Set(claim.targets)], name: claim.name, classifierRespondsToTurn: claim.classifierRespondsToTurn ?? null,
      extractedRespondsToTurn: claim.extractedRespondsToTurn ?? null, answersChecked: claim.answersChecked ?? null,
      reason: claim.unresolvedReason };
    const id = key(entry);
    if (seen.has(id)) continue;
    seen.add(id);
    added.push(entry);
  }
  if (!added.length) return { memory, added };
  const unresolvedClaims = [...existing, ...added].sort((a, b) => a.turn - b.turn).slice(-V28_UNRESOLVED_CLAIM_LIMIT);
  return { memory: { ...memory, unresolvedClaims }, added };
}

function putConstrual(own: readonly OwnConstrual[], next: OwnConstrual): readonly OwnConstrual[] {
  if (own.some(entry => entry.id === next.id)) return own;
  return [...own.map(entry => next.status === "current" && entry.figureId === next.figureId && entry.status === "current"
    ? { ...entry, status: "previous" as const, updatedTurn: next.updatedTurn }
    : entry), next];
}

export const applyUptake: ApplyUptake = (memory, uptake, aiTurn) => {
  if (uptake.status !== "ok") return memory;
  let own = memory.own;
  for (const [index, update] of uptake.updates.entries()) {
    if (update.relation === "does_not_fit") continue;
    if (!strings(update.fits) || !update.fits.length || !strings(update.misfits) || memory.version !== V28_MEMORY_VERSION && !update.misfits.length ||
        !nonempty(update.description) || !turnNumber(update.triggerTurn) || update.triggerTurn >= aiTurn) continue;
    const { figureId, noun, description, fits, misfits, triggerTurn } = update;
    own = putConstrual(own, {
      id: JSON.stringify(["partner_reinterpretation", figureId, aiTurn, index]), figureId, noun, description,
      fits: [...fits], misfits: [...misfits], status: update.relation === "replaces" ? "current" : "partner_lens",
      source: "partner_reinterpretation", triggerTurn, publiclyStated: null, updatedTurn: aiTurn,
    });
  }
  return own === memory.own ? memory : { ...memory, own };
};

export const applyReobservation: ApplyReobservation = (memory, result, figureId, aiTurn) => {
  if (!record(result) || !Array.isArray(result.figures) || !record(result.issue)) return memory;
  const figure: unknown = result.figures.find(row => record(row) && row.figureId === figureId);
  if (!record(figure) || !strings(figure.supports) || !strings(figure.contradicts) ||
      !figure.supports.length && !figure.contradicts.length) return memory;
  const { supports, contradicts } = figure;
  const noun = result.issue.partnerConstrual;
  if (noun !== null && !nonempty(noun)) return memory;
  const active = memory.own.filter(entry => entry.figureId === figureId && (noun === null || entry.noun === noun));
  const previous = active.find(entry => entry.status === "current") ?? (noun === null ? undefined : active.filter(entry => entry.status === "partner_lens").at(-1));
  if (!previous) {
    if (!supports.length) return memory;
    return { ...memory, own: putConstrual(memory.own, {
      id: JSON.stringify(["reobservation", figureId, aiTurn]), figureId, noun, description: supports.join("。"),
      fits: [...supports], misfits: [...contradicts], status: noun === null ? "current" : "partner_lens",
      source: "reobservation", triggerTurn: null, publiclyStated: null, updatedTurn: aiTurn,
    }) };
  }
  const own = memory.own.map(entry => entry !== previous ? entry : {
    ...entry, source: "reobservation" as const, updatedTurn: aiTurn,
    status: entry.status === "partner_lens" && supports.length === 0 ? "rejected" as const : entry.status,
    fits: [...new Set([...entry.fits, ...supports])], misfits: [...new Set([...entry.misfits, ...contradicts])],
  });
  return { ...memory, own };
};

export const applyQuestionAnswers: ApplyQuestionAnswers = (memory, qa) => {
  const pairs = new Map(memory.qa.map(pair => [pair.id, pair]));
  for (const pair of qa) pairs.set(pair.id, {
    ...pair, figures: [...pair.figures], answer: pair.answer && { ...pair.answer },
  });
  return { ...memory, qa: [...pairs.values()] };
};

type TurnOutcome = Parameters<ApplyTurnOutcome>[1] & { namingEvidence?: NamingEvidence };
const withQuotes = (previous: readonly Quote[], next: readonly Quote[]): Quote[] =>
  [...new Map([...previous, ...next].map(quote => [JSON.stringify([quote.turn, quote.speaker, quote.quote]), { ...quote }])).values()];

function nameUpdates(memory: Parameters<ApplyTurnOutcome>[0], outcome: TurnOutcome, hasQuote: (quote: Quote) => boolean) {
  const unified = memory.version === V28_MEMORY_VERSION;
  const names = new Map(memory.common.names.map(entry => [entry.figureId, entry]));
  const { aiTurn, naming, proposal, proposalRecorded, publishedText, publicTurns } = outcome;
  for (const claim of outcome.namingEvidence?.humanClaims ?? []) {
    if (claim.speaker !== "human" || claim.verified === false || claim.act !== "name_propose" ||
        claim.targets.length !== 1 || !nonempty(claim.name) || !claim.quote.includes(claim.name) ||
        claim.turn >= aiTurn || !hasQuote(claim)) continue;
    const [figureId] = claim.targets;
    const previous = names.get(figureId);
    if (previous?.status === "agreed" ||
        claim.turn < (previous?.proposalTurn ?? 0) || claim.turn <= (previous?.agreementTurn ?? 0)) continue;
    names.set(figureId, { figureId, name: claim.name, status: "proposed_by_human", proposalTurn: claim.turn,
      agreementTurn: null, mode: null, residualMismatch: null });
  }
  const confirmed = unified
    ? gateUnifiedNamingMoves(memory, naming, publicTurns, aiTurn, outcome.namingEvidence?.offered ?? []).confirmed
    : gateNamingMoves(memory, naming, publicTurns, aiTurn, outcome.namingEvidence);
  for (const move of confirmed) {
    const { figureId, evidenceTurn, name, mode } = move;
    const previous = names.get(figureId);
    if (move.move === "retract" && previous) {
      names.set(figureId, { ...previous, status: "withdrawn" });
      // v28: the partner may withdraw the agreed name and propose another one in the same turn. The proposal loop above skipped
      // that verified proposal (the figure was still agreed), so it stays the partner's pending proposal for the next plan.
      // Proposals from before the agreement are not revived.
      if (unified) {
        const agreedName = previous.name.normalize("NFKC").trim();
        let replacement: { name: string; turn: number } | null = null;
        for (const claim of outcome.namingEvidence?.humanClaims ?? []) {
          if (claim.speaker !== "human" || claim.verified === false || claim.act !== "name_propose" || claim.targets.length !== 1 ||
              claim.targets[0] !== figureId || !nonempty(claim.name) || !claim.quote.includes(claim.name) || claim.turn >= aiTurn ||
              claim.turn <= (previous.agreementTurn ?? 0) || !hasQuote(claim) || claim.name.normalize("NFKC").trim() === agreedName) continue;
          if (!replacement || claim.turn >= replacement.turn) replacement = { name: claim.name, turn: claim.turn };
        }
        if (replacement) names.set(figureId, { figureId, name: replacement.name, status: "proposed_by_human",
          proposalTurn: replacement.turn, agreementTurn: null, mode: null, residualMismatch: null });
      }
      continue;
    }
    if (move.move === "may_propose" && proposalRecorded && proposal?.figure === figureId && nonempty(proposal.name) &&
        publishedText.includes(proposal.name)) {
      if (unified && previous?.status === "proposed_by_human" &&
          proposal.name.normalize("NFKC").trim() === previous.name.normalize("NFKC").trim()) continue;
      names.set(figureId, { figureId, name: proposal.name, status: "proposed_by_ai", proposalTurn: aiTurn,
        agreementTurn: null, mode: null, residualMismatch: null });
      continue;
    }
    if (move.move === "may_propose" && name !== null && evidenceTurn !== null) {
      names.set(figureId, { figureId, name, status: "proposed_by_human", proposalTurn: evidenceTurn,
        agreementTurn: null, mode: null, residualMismatch: null });
      continue;
    }
    if (move.move !== "agree") continue;
    const practical = move.mode === "practical" ? outcome.executed.find(item => item.handling === "practical" &&
      item.figures.includes(figureId) && item.evidence.some(hasQuote)) : undefined;
    names.set(figureId, { figureId, name: move.name, status: "agreed", proposalTurn: move.proposalTurn,
      agreementTurn: aiTurn, mode: move.mode, residualMismatch: practical?.point ?? null });
  }
  return names;
}

const stateAfterHandling = {
  hold: "held", carry: "carried", repair_now: "open", revisit: "open", consult: "open", practical: "open",
} as const satisfies Record<TurnOutcome["executed"][number]["handling"], LocalIssue["state"]>;

export const applyTurnOutcome = (memory: Parameters<ApplyTurnOutcome>[0], outcome: TurnOutcome): ReturnType<ApplyTurnOutcome> => {
  const { aiTurn, publicTurns, publishedText, currentFigure } = outcome;
  const v28 = memory.version === V28_MEMORY_VERSION;
  const sources = new Map(publicTurns.filter(turn => turn.turn <= aiTurn).map(turn => [turn.turn, turn]));
  const publication = sources.get(aiTurn);
  if (publication?.speaker !== "ai" || !nonempty(publishedText) || publication.text !== publishedText) return memory;
  const hasQuote = ({ turn, speaker, quote }: Quote): boolean => {
    const source = sources.get(turn);
    return source?.speaker === speaker && nonempty(quote) && source.text.includes(quote);
  };
  const priorNames = new Map(memory.common.names.map(entry => [entry.figureId, entry]));
  const names = nameUpdates(memory, outcome, hasQuote);
  const issues = new Map(memory.common.issues.map(entry => [entry.id, entry]));
  const troubles = new Map(outcome.troubles.map(candidate => [candidate.id, candidate]));
  const focusEvidence = new Set([...names].filter(([id, entry]) => entry !== priorNames.get(id)).map(([id]) => id));

  const answerQuotes = (id: string): Quote[] => memory.qa.flatMap(pair => {
    if (pair.issueId !== id || pair.status !== "answered" || pair.answer === null ||
        !hasQuote({ turn: pair.questionTurn, speaker: pair.askedBy, quote: pair.questionQuote })) return [];
    const quote: Quote = { turn: pair.answer.turn, quote: pair.answer.quote, speaker: pair.askedBy === "ai" ? "human" : "ai" };
    return hasQuote(quote) ? [quote] : [];
  });
  const answeredTrial = (id: string, turn: number, answers: readonly Quote[]): boolean => memory.qa.some(pair =>
    pair.issueId === id && pair.askedBy === "ai" && pair.questionTurn === turn && pair.status === "answered" &&
    pair.answer !== null && answers.some(answer => answer.turn === pair.answer!.turn && answer.quote === pair.answer!.quote));

  for (const item of outcome.executed) {
    const candidate = troubles.get(item.source);
    if (!candidate) continue;
    const id = candidate.issueId ?? candidate.id;
    const previous = issues.get(id);
    if (candidate.issueId !== null && !previous) continue;
    const candidateQuotes = item.handling === "revisit" && !candidate.evidence.length ? previous?.evidence ?? [] : candidate.evidence;
    const evidence = candidateQuotes.filter(quote => quote.turn < aiTurn && hasQuote(quote));
    if (!evidence.length || previous?.tried.some(tried => tried.turn === aiTurn)) continue;
    if (candidate.kind === "naming_conflict" && candidate.figures.some(figure => {
      const agreedName = priorNames.get(figure);
      return agreedName?.status === "agreed" && !evidence.some(quote => quote.speaker === "human" && quote.turn > (agreedName.agreementTurn ?? 0));
    })) continue;
    const answers = answerQuotes(id);
    const latestEvidence = Math.max(previous?.sourceTurn ?? 0, ...(previous?.evidence.map(quote => quote.turn) ?? []));
    if ((previous?.state === "resolved" || previous?.state === "practically_adopted") &&
        !evidence.some(quote => quote.speaker === "human" && quote.turn > latestEvidence)) continue;
    const agreed = item.figures.some(figure => {
      const name = names.get(figure);
      return name?.status === "agreed" && name.mode === "practical" && name.agreementTurn === aiTurn;
    });
    const state = item.handling === "practical" && agreed ? "practically_adopted" : stateAfterHandling[item.handling];
    const what = item.humanLed && (item.handling === "hold" || item.handling === "carry")
      ? `human_led_${item.handling}` : item.handling;
    const tried = (previous?.tried ?? []).map(trial => answeredTrial(id, trial.turn, answers) ? { ...trial, answered: true } : trial);
    issues.set(id, { id, kind: previous?.kind ?? candidate.kind, figures: [...candidate.figures], point: candidate.point,
      sourceTurn: previous?.sourceTurn ?? Math.min(...evidence.map(quote => quote.turn)),
      evidence: withQuotes(previous?.evidence ?? [], [...evidence, ...answers]), state,
      tried: [...tried, { turn: aiTurn, what, answered: false }], ...(v28 ? { parentCoverage: null } : {}) });
    candidate.figures.forEach(figure => focusEvidence.add(figure));
  }

  for (const candidate of outcome.troubles) {
    const id = candidate.issueId;
    if (id === null || !outcome.resolvedIssueIds.includes(id)) continue;
    const issue = issues.get(id);
    if (!issue || issue.state === "resolved" || issue.state === "practically_adopted" ||
        issue.tried.some(trial => trial.turn === aiTurn)) continue;
    const answers = answerQuotes(id);
    const evidence = [...candidate.evidence.filter(hasQuote), ...answers];
    const lastAttempt = issue.tried.at(-1)?.turn ?? issue.sourceTurn;
    if (!evidence.some(quote => quote.turn > lastAttempt)) continue;
    issues.set(id, { ...issue, state: "resolved", evidence: withQuotes(issue.evidence, evidence),
      tried: issue.tried.map(trial => answeredTrial(id, trial.turn, answers) ? { ...trial, answered: true } : trial),
      ...(v28 ? { parentCoverage: null } : {}) });
    issue.figures.forEach(figure => focusEvidence.add(figure));
  }

  if (v28) {
    const coverage = outcome.parentCoverage;
    const decisions = new Map(coverage?.decisions.map(({ issueId, decision }) => [issueId, decision]));
    const stillAgreed = ({ figureId, name, agreementTurn }: NonNullable<LocalIssue["parentCoverage"]>["parents"][number]) => {
      const entry = names.get(figureId);
      return entry?.status === "agreed" && entry.name === name && entry.agreementTurn === agreementTurn;
    };
    for (const [id, issue] of issues) {
      if (issue.parentCoverage && !issue.parentCoverage.parents.every(stillAgreed)) {
        issues.set(id, { ...issue, parentCoverage: null });
      }
      const decision = decisions.get(id);
      if (!decision || !coverage || !["open", "held", "carried"].includes(issue.state) ||
          issue.tried.at(-1)?.turn === aiTurn || outcome.resolvedIssueIds.includes(id)) continue;
      const scope = issue.figures.length ? issue.figures : coverage.slots;
      const parents = scope.flatMap(figureId => {
        const entry = names.get(figureId);
        return entry?.status === "agreed" && entry.agreementTurn !== null
          ? [{ figureId, name: entry.name, agreementTurn: entry.agreementTurn }] : [];
      });
      if (parents.length > 0 && parents.length === scope.length) {
        issues.set(id, { ...issue, parentCoverage: { decision, turn: aiTurn, parents } });
      }
    }
  }

  const stated = new Set(outcome.statedConstrualIds);
  const own = memory.own.map(entry => stated.has(entry.id) && entry.updatedTurn <= aiTurn && (entry.publiclyStated ?? 0) <= aiTurn
    ? { ...entry, publiclyStated: aiTurn } : entry);
  const previousAiTurn = [...sources.values()].reduce((latest, turn) => turn.speaker === "ai" && turn.turn < aiTurn
    ? Math.max(latest, turn.turn) : latest, 0);
  const latestFigureClaim = memory.partner.some(claim => claim.turn > previousAiTurn && claim.candidateFigures.length === 1 &&
    claim.candidateFigures[0] === currentFigure && hasQuote({ ...claim, speaker: "human" }));
  return { ...memory, own, common: { issues: [...issues.values()], names: [...names.values()],
    currentFigure: currentFigure !== null && (focusEvidence.has(currentFigure) || latestFigureClaim) ? currentFigure : memory.common.currentFigure } };
};

function requireMemory(valid: unknown): asserts valid {
  if (!valid) throw new TypeError("invalid_v26_memory");
}

function fields(value: unknown, ...keys: string[]): Record<string, unknown> {
  requireMemory(record(value) && Reflect.ownKeys(value).length === keys.length);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    requireMemory(descriptor?.enumerable && Object.hasOwn(descriptor, "value"));
  }
  return value;
}

const oneOf = (value: unknown, ...choices: string[]): boolean => typeof value === "string" && choices.includes(value);
const speaker = (value: unknown): boolean => oneOf(value, "human", "ai");
const nullableTurn = (value: unknown): value is number | null => value === null || turnNumber(value);
const nullableString = (value: unknown): boolean => value === null || nonempty(value);
const agreementMode = (value: unknown): boolean => oneOf(value, "full", "practical", "elimination");
const unique = <T>(values: readonly T[]): boolean => new Set(values).size === values.length;

export const validateV26Memory: ValidateV26Memory = (value, slots, version = V26_MEMORY_VERSION) => {
  const v28 = version === V28_MEMORY_VERSION;
  const memory = v28 ? fields(value, "version", "own", "partner", "qa", "common", "unresolvedClaims")
    : fields(value, "version", "own", "partner", "qa", "common");
  requireMemory(memory.version === version);
  const common = fields(memory.common, "issues", "names", "currentFigure");
  const slot = (id: unknown): id is string => typeof id === "string" && slots.includes(id);
  const figures = (ids: unknown): ids is readonly string[] => listOf(ids, slot) && unique(ids);
  requireMemory(common.currentFigure === null || slot(common.currentFigure));
  requireMemory(Array.isArray(memory.own) && Array.isArray(memory.partner) && Array.isArray(memory.qa) &&
    Array.isArray(common.issues) && Array.isArray(common.names));

  const currentFigures: string[] = [];
  const ownIds = [...memory.own].map(value => {
    const entry = fields(value, "id", "figureId", "noun", "description", "fits", "misfits", "status", "source", "triggerTurn", "publiclyStated", "updatedTurn");
    requireMemory(nonempty(entry.id) && slot(entry.figureId) && nullableString(entry.noun) && nonempty(entry.description) &&
      strings(entry.fits) && strings(entry.misfits) && oneOf(entry.status, "current", "previous", "partner_lens", "rejected") &&
      oneOf(entry.source, "initial_memo", "partner_reinterpretation", "reobservation") && nullableTurn(entry.triggerTurn) &&
      nullableTurn(entry.publiclyStated) && (entry.updatedTurn === 0 || turnNumber(entry.updatedTurn)));
    requireMemory(entry.triggerTurn === null || entry.triggerTurn < entry.updatedTurn);
    requireMemory(entry.source !== "initial_memo" || entry.triggerTurn === null);
    requireMemory(entry.source !== "partner_reinterpretation" || entry.triggerTurn !== null && entry.fits.length > 0 && (v28 || entry.misfits.length > 0));
    requireMemory(entry.updatedTurn !== 0 || entry.source === "initial_memo" && entry.status === "current");
    if (entry.status === "current") currentFigures.push(entry.figureId);
    return entry.id;
  });
  requireMemory(unique(ownIds) && unique(currentFigures));

  const claimIds = [...memory.partner].map(value => {
    const claim = fields(value, "id", "turn", "quote", "kind", "candidateFigures", "linkState");
    requireMemory(nonempty(claim.id) && turnNumber(claim.turn) && nonempty(claim.quote) && figures(claim.candidateFigures) &&
      oneOf(claim.kind, "construal", "feature", "question", "name_proposal", "acceptance", "rejection", "difficulty", "progress", "other"));
    const count = claim.candidateFigures.length;
    requireMemory(claim.linkState === (count === 1 ? "linked" : count === 0 ? "unlinked" : "ambiguous"));
    return claim.id;
  });
  requireMemory(unique(claimIds));

  const questionIds = [...memory.qa].map(value => {
    const pair = fields(value, "id", "askedBy", "questionTurn", "questionQuote", "figures", "issueId", "answer", "status");
    requireMemory(nonempty(pair.id) && speaker(pair.askedBy) && turnNumber(pair.questionTurn) && nonempty(pair.questionQuote) &&
      figures(pair.figures) && nullableString(pair.issueId) && oneOf(pair.status, "open", "answered", "superseded"));
    if (pair.answer !== null) {
      const answer = fields(pair.answer, "turn", "quote", "polarity");
      // qa-link keeps an incomplete answer (partial / unknown) with its quote while the question stays open (audit F1: rejecting
      // that shape made every turn end in invalid_state and the recovery retry forever).
      requireMemory(turnNumber(answer.turn) && answer.turn > pair.questionTurn && nonempty(answer.quote) &&
        oneOf(answer.polarity, "yes", "no", "partial", "unknown", "content") &&
        (pair.status !== "open" || answer.polarity === "partial" || answer.polarity === "unknown"));
    } else requireMemory(pair.status !== "answered");
    return pair.id;
  });
  requireMemory(unique(questionIds));

  const issueIds = [...common.issues].map(value => {
    const issue = v28 ? fields(value, "id", "kind", "figures", "point", "sourceTurn", "evidence", "state", "tried", "parentCoverage")
      : fields(value, "id", "kind", "figures", "point", "sourceTurn", "evidence", "state", "tried");
    requireMemory(nonempty(issue.id) && figures(issue.figures) && nonempty(issue.point) && turnNumber(issue.sourceTurn) &&
      oneOf(issue.kind, "explicit_mismatch", "understanding_difficulty", "unidentified_referent", "denial_or_retraction", "insufficient_answer", "naming_conflict") &&
      oneOf(issue.state, "open", "held", "carried", "resolved", "practically_adopted") &&
      Array.isArray(issue.evidence) && issue.evidence.length > 0 && Array.isArray(issue.tried));
    let hasSource = false;
    for (const value of issue.evidence) {
      const quote = fields(value, "turn", "speaker", "quote");
      requireMemory(turnNumber(quote.turn) && speaker(quote.speaker) && nonempty(quote.quote));
      hasSource ||= quote.turn === issue.sourceTurn;
    }
    requireMemory(hasSource);
    let lastTurn = issue.sourceTurn;
    for (const value of issue.tried) {
      const attempt = fields(value, "turn", "what", "answered");
      requireMemory(turnNumber(attempt.turn) && attempt.turn > lastTurn && nonempty(attempt.what) && typeof attempt.answered === "boolean");
      lastTurn = attempt.turn;
    }
    if (v28 && issue.parentCoverage !== null) {
      const coverage = fields(issue.parentCoverage, "decision", "turn", "parents");
      requireMemory(oneOf(coverage.decision, "covered", "keep") && turnNumber(coverage.turn) && Array.isArray(coverage.parents) &&
        coverage.parents.length > 0 && ["open", "held", "carried"].includes(issue.state as string));
      const scope = (issue.figures as readonly string[]).length ? issue.figures as readonly string[] : slots;
      const parents = [...coverage.parents].map(parent => {
        const entry = fields(parent, "figureId", "name", "agreementTurn");
        requireMemory(slot(entry.figureId) && nonempty(entry.name) && turnNumber(entry.agreementTurn) &&
          entry.agreementTurn <= (coverage.turn as number));
        return entry.figureId;
      });
      requireMemory(unique(parents) && parents.length === scope.length && scope.every(figure => parents.includes(figure)));
    }
    return issue.id;
  });
  requireMemory(unique(issueIds));

  const namedFigures = [...common.names].map(value => {
    const entry = fields(value, "figureId", "name", "status", "proposalTurn", "agreementTurn", "mode", "residualMismatch");
    requireMemory(slot(entry.figureId) && nonempty(entry.name) && nullableTurn(entry.proposalTurn) && nullableTurn(entry.agreementTurn) &&
      oneOf(entry.status, "agreed", "proposed_by_ai", "proposed_by_human", "withdrawn") && nullableString(entry.residualMismatch));
    if (entry.status === "agreed" || entry.status === "withdrawn") {
      requireMemory(entry.agreementTurn !== null && agreementMode(entry.mode) &&
        (entry.proposalTurn === null || entry.proposalTurn < entry.agreementTurn) &&
        (entry.residualMismatch === null || entry.mode === "practical"));
    } else requireMemory(entry.proposalTurn !== null && entry.agreementTurn === null && entry.mode === null && entry.residualMismatch === null);
    return entry.figureId;
  });
  requireMemory(unique(namedFigures));
  if (v28) {
    requireMemory(Array.isArray(memory.unresolvedClaims) && memory.unresolvedClaims.length <= V28_UNRESOLVED_CLAIM_LIMIT);
    for (const value of memory.unresolvedClaims as unknown[]) {
      const claim = fields(value, "turn", "quote", "act", "aspect", "targets", "name", "classifierRespondsToTurn",
        "extractedRespondsToTurn", "answersChecked", "reason");
      requireMemory(turnNumber(claim.turn) && nonempty(claim.quote) && nonempty(claim.act) && nonempty(claim.aspect) &&
        figures(claim.targets) && nullableString(claim.name) && nullableTurn(claim.classifierRespondsToTurn) &&
        nullableTurn(claim.extractedRespondsToTurn) &&
        (claim.answersChecked === null || oneOf(claim.answersChecked, "yes", "no", "unknown")) && nonempty(claim.reason) &&
        (claim.classifierRespondsToTurn === null || claim.classifierRespondsToTurn < claim.turn) &&
        (claim.extractedRespondsToTurn === null || claim.extractedRespondsToTurn < claim.turn));
    }
  }
  return structuredClone(value) as ReturnType<ValidateV26Memory>;
};

/** v28: how many unresolved partner classifications the memory keeps (the latest ones). */
export const V28_UNRESOLVED_CLAIM_LIMIT = 16;
