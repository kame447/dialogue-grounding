import { figureRotation } from "../decision/rotation-memory-guidance.ts";
import { REFERENCE_EVIDENCE_MAX_CHARS } from "../local-grounding/reference-evidence.ts";
import type { ObservationMemo } from "../observation/contract.ts";
import type { OwnRotationRegion } from "../stimuli/rotation-memory-shape.ts";
import type { BuildGenerationContext, FigureId, Quote, TerraFigureView, V26Memory } from "./contract.ts";

const WINDOW_SIZE = 20;
// Same count as the retained excerpts in local-grounding/reference-evidence.ts.
const MAX_OUTSIDE_QUOTES = 16;

function invariantShape(figure: unknown): string[] {
  const regions = figureRotation(figure)?.regions ?? [];
  const label = (region: OwnRotationRegion) => `${region.shapeName}（面積の${region.areaPercent}%）`;
  const labelsById = new Map(regions.map(region => [region.id, label(region)]));
  const uniqueLabel = (region: OwnRotationRegion) => regions.filter(other => label(other) === label(region)).length === 1;
  const regionDescriptions = regions.map(region => `${label(region)}${region.concave ? "、輪郭にくぼみがある" : ""}`);
  const contacts = regions.flatMap((region, index) => regions.slice(index + 1)
    .filter(other => region.adjacent.includes(other.id) && uniqueLabel(region) && uniqueLabel(other))
    .map(other => `${labelsById.get(region.id)}と${labelsById.get(other.id)}が辺で接する`));
  return regions.length ? [`補助メモ上の分け方では、${regionDescriptions.join("、")}`, ...new Set(contacts)] : [];
}

function construalsFor(memory: V26Memory, figureId: FigureId, aiTurn: number): TerraFigureView["construals"] {
  const entries = memory.own.filter(entry => entry.figureId === figureId);
  const lastPrevious = entries.filter(entry => entry.status === "previous").at(-1);
  const lastLens = entries.filter(entry => entry.status === "partner_lens").at(-1);
  return entries.filter(entry => entry.status === "current" || entry.updatedTurn === aiTurn || entry === lastPrevious || entry === lastLens)
    .map(({ id, noun, description, status, fits, misfits, source, publiclyStated, updatedTurn }) => ({
      id, noun, description, status, fits: [...fits], misfits: [...misfits], source,
      publiclyStated: publiclyStated !== null, updatedThisTurn: updatedTurn === aiTurn,
    }));
}

export const buildGenerationContext: BuildGenerationContext = ({ events, memory, agreedNames, observationMemo, canPropose, aiTurn }) => {
  const turns = events.filter(event => event.turn < aiTurn).sort((a, b) => a.turn - b.turn);
  const lastAiIndex = turns.map(event => event.speaker).lastIndexOf("ai");
  const start = Math.min(Math.max(0, turns.length - WINDOW_SIZE), lastAiIndex + 1);
  const window = turns.slice(start).map(({ turn, speaker, text }) => ({ turn, speaker, text }));
  const sources = new Map(turns.map(turn => [turn.turn, turn]));
  const hasQuote = (quote: Quote) => {
    const source = sources.get(quote.turn);
    return source?.speaker === quote.speaker && quote.quote.trim().length > 0 && source.text.includes(quote.quote);
  };

  const questions = memory.qa.filter(pair => pair.status === "open" &&
    hasQuote({ turn: pair.questionTurn, speaker: pair.askedBy, quote: pair.questionQuote }));
  const nameSources = memory.common.names.filter(entry => entry.status === "agreed" && agreedNames[entry.figureId] === entry.name)
    .flatMap(entry => [entry.proposalTurn, entry.agreementTurn].flatMap(turn => {
      const source = turn === null ? undefined : sources.get(turn);
      if (!source?.text.trim()) return [];
      // Preserve the wording around the name when a single utterance would fill the reference budget.
      const nameIndex = Math.max(0, source.text.indexOf(entry.name));
      const quote = source.text.length <= 240 ? source.text : source.text.slice(Math.max(0, nameIndex - 40), nameIndex + entry.name.length + 40);
      return [{ turn: source.turn, speaker: source.speaker, quote }];
    }));
  const issueSources = memory.common.issues.filter(issue => issue.state !== "resolved" && issue.state !== "practically_adopted")
    .flatMap(issue => issue.evidence.filter(quote => quote.turn === issue.sourceTurn));
  const questionSources = questions.map(pair => ({ turn: pair.questionTurn, speaker: pair.askedBy, quote: pair.questionQuote }));
  const outsideQuotes: Quote[] = [];
  const seen = new Set<string>();
  for (const group of [questionSources, nameSources, issueSources]) {
    for (const quote of group.sort((a, b) => b.turn - a.turn)) {
      if (quote.turn >= (window[0]?.turn ?? aiTurn) || !hasQuote(quote)) continue;
      const key = JSON.stringify([quote.turn, quote.quote]);
      if (seen.has(key) || outsideQuotes.length >= MAX_OUTSIDE_QUOTES ||
          JSON.stringify([...outsideQuotes, quote]).length > REFERENCE_EVIDENCE_MAX_CHARS) continue;
      outsideQuotes.push({ turn: quote.turn, speaker: quote.speaker, quote: quote.quote });
      seen.add(key);
    }
  }
  outsideQuotes.sort((a, b) => a.turn - b.turn);

  const observations = (observationMemo as ObservationMemo | null | undefined)?.figures ?? [];
  const figureIds = new Set([
    ...observations.map(figure => figure.id), ...memory.own.map(entry => entry.figureId),
    ...Object.keys(agreedNames), ...memory.common.names.map(entry => entry.figureId), ...canPropose,
  ]);
  const figures = [...figureIds].map((figureId): TerraFigureView => {
    const jointName = Object.hasOwn(agreedNames, figureId) ? agreedNames[figureId] : undefined;
    const entry = memory.common.names.find(name => name.figureId === figureId);
    const name = jointName !== undefined
      ? { name: jointName, status: "agreed" as const, turn: entry?.agreementTurn ?? null, mode: entry?.mode ?? null }
      : entry && entry.status !== "agreed" ? { name: entry.name, status: entry.status, turn: entry.agreementTurn ?? entry.proposalTurn, mode: entry.mode } : null;
    const partnerClaims = new Map<string, TerraFigureView["partnerClaims"][number]>();
    for (const claim of memory.partner) {
      if (!claim.candidateFigures.includes(figureId) || !hasQuote({ ...claim, speaker: "human" })) continue;
      const earlier = partnerClaims.get(claim.kind);
      if (earlier && earlier.turn > claim.turn) continue;
      partnerClaims.set(claim.kind, { turn: claim.turn, quote: claim.quote, kind: claim.kind });
    }
    return {
      figureId, shape: invariantShape(observations.find(figure => figure.id === figureId)),
      construals: construalsFor(memory, figureId, aiTurn), partnerClaims: [...partnerClaims.values()], name,
      canPropose: jointName === undefined && entry?.status !== "agreed" && canPropose.includes(figureId),
    };
  });
  return { window, outsideQuotes, memo: { figures, currentFigure: memory.common.currentFigure,
    unansweredPartnerQuestions: questions.filter(pair => pair.askedBy === "human").map(pair => ({ turn: pair.questionTurn, quote: pair.questionQuote })),
    awaitingAiQuestions: questions.filter(pair => pair.askedBy === "ai").map(pair => ({ turn: pair.questionTurn, quote: pair.questionQuote })),
  } };
};
