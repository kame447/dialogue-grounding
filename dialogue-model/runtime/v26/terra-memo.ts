import { figureRotation, hasRotationMemory } from "../decision/rotation-memory-guidance.ts";
import type { ObservationMemo } from "../observation/contract.ts";
import type { FigureId, OwnConstrual, PublicTurn, TerraFigureView, Turn, V26Memory } from "./contract.ts";

type TerraConstrual = Readonly<Pick<OwnConstrual, "id" | "noun" | "description" | "status" | "fits" | "misfits"> & {
  updatedThisTurn?: true;
  stated: boolean;
}>;

type FigureMaterial = Pick<TerraFigureView, "figureId" | "shape" | "name">;
type TerraGenerationFigure = Readonly<Pick<FigureMaterial, "figureId" | "shape"> & {
  construals: readonly TerraConstrual[];
  name: Pick<NonNullable<FigureMaterial["name"]>, "name" | "status"> | null;
  canPropose: boolean;
}>;

export type TerraGenerationMemo = Readonly<{
  figures: readonly TerraGenerationFigure[];
  topicFigureCandidate?: FigureId;
  perceptualParts?: true;
}>;

function latestTopicCandidate(latest: PublicTurn | undefined, claims: V26Memory["partner"], figures: readonly FigureMaterial[]) {
  if (latest?.speaker !== "human") return undefined;
  // A verified local target is a tentative topic cue, never an identification or a plan target.
  const candidates = new Set(claims.filter(claim => claim.turn === latest.turn &&
    claim.quote.trim() && latest.text.includes(claim.quote)).flatMap(claim => claim.candidateFigures));
  const [candidate] = candidates;
  return candidates.size === 1 && figures.some(figure => figure.figureId === candidate) ? candidate : undefined;
}

function currentConstruals(own: V26Memory["own"], figureId: FigureId, aiTurn: Turn): TerraConstrual[] {
  const entries = own.filter(entry => entry.figureId === figureId && entry.updatedTurn <= aiTurn);
  const latestPartnerLens = entries.filter(entry => entry.status === "partner_lens").at(-1);
  return entries.filter(entry => entry.status === "current" || entry.updatedTurn === aiTurn || entry === latestPartnerLens)
    .map(({ id, noun, description, status, fits, misfits, updatedTurn, publiclyStated }) => ({
      id, noun, description, status, fits, misfits, stated: publiclyStated !== null,
      ...(updatedTurn === aiTurn ? { updatedThisTurn: true as const } : {}),
    }));
}

/** Project only Terra's generation material. The caller has already built the Jev figure geometry and name state. */
export function buildTerraMemo({ events, memory, figures, canPropose, aiTurn, observationMemo }: Readonly<{
  events: readonly PublicTurn[];
  memory: V26Memory;
  figures: readonly FigureMaterial[];
  canPropose: readonly FigureId[];
  aiTurn: Turn;
  /** Only the v29 prepared-memo path supplies this (perceptual parts); earlier prompts keep their original bytes. */
  observationMemo?: ObservationMemo;
}>): Readonly<{ publicTurns: readonly PublicTurn[]; memo: TerraGenerationMemo }> {
  const publicTurns = events.filter(event => event.turn < aiTurn).sort((a, b) => a.turn - b.turn)
    .map(({ turn, speaker, text }) => ({ turn, speaker, text }));
  const topicFigureCandidate = latestTopicCandidate(publicTurns.at(-1), memory.partner, figures);
  const perceptualParts = hasRotationMemory(observationMemo);
  const perceivedShape = (figureId: FigureId, fallback: FigureMaterial["shape"]) => {
    const rotation = figureRotation(observationMemo?.figures.find(figure => figure.id === figureId));
    if (!rotation) return fallback;
    return rotation.regions.map(region => `${region.id}：${region.at}の${region.shapeName}（面積の${region.areaPercent}%）${region.tip ? `、頂点は${region.tip}向き` : ""}${region.concave ? "、くぼみあり" : ""}${region.adjacent.length ? `、接する部分：${region.adjacent.join("・")}` : ""}`);
  };
  return {
    publicTurns,
    memo: {
      figures: figures.map(({ figureId, shape, name }) => ({
        figureId, shape: perceptualParts ? perceivedShape(figureId, shape) : shape,
        construals: currentConstruals(memory.own, figureId, aiTurn),
        name: name === null ? null : { name: name.name, status: name.status },
        canPropose: name?.status !== "agreed" && canPropose.includes(figureId),
      })),
      ...(topicFigureCandidate === undefined ? {} : { topicFigureCandidate }),
      ...(perceptualParts ? { perceptualParts: true as const } : {}),
    },
  };
}
