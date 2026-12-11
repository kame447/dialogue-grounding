import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { LocalOwnAnchor } from "../../local-grounding/contract.ts";
import { rotationInitialMemo } from "../../observation/rotation-memo.ts";
import { FIGURE_BANK, FIGURE_BANK_VERSION } from "../../stimuli/figure-bank.ts";
import { transformPolygon } from "../../stimuli/geometry.mjs";
import { fitPolygons, renderFigure, renderPolygons } from "../../stimuli/render.mjs";
import { projectOwnRotationMemory, rotationMemoryPin } from "../../stimuli/rotation-memory.ts";
import type { OwnRotationMemory } from "../../stimuli/rotation-memory.ts";

/**
 * Own-side material for the prepared board `b0` (F7..F10 as s-0001..s-0004). The board, its rotation memory and its
 * comparison bundle live outside the repository; every file is checked against the digest recorded in the position
 * fixture before use. Nothing here reads a partner image, an answer key or a secret.
 */
const PRIVATE_RUNS = process.env.DG_PRIVATE_RUNS ?? "/Users/Shogo/Research/dialogue-grounding/private-runs";
export const DEFAULT_POSITIONS = join(PRIVATE_RUNS, "jev-strategy-redesign-20261204/verify/fixtures/positions.json");
export const DEFAULT_BUNDLE_DIR = join(PRIVATE_RUNS, "scope-progress-implementation-20261203/comparison-observation/bundles");

type Slot = Readonly<{
  slot: string; modelSlot: string; cell: readonly [number, number]; bankKey: string;
  rotation: 0 | 90 | 180 | 270; imageSha256: string; observationSha256: string;
}>;
type Recipe = Readonly<{ renderer: string; width: number; height: number; padding: number }>;
type Board = Readonly<{
  bundle: string; bundleSha256: string; bundlePin: Readonly<{ version: string; digest: string }>;
  rotationMemoryPin: unknown; inputDigest: string; renderRevision: string; slots: readonly Slot[];
}>;
export type PositionRow = Readonly<{
  id: string; board: string; publicHistory: readonly Readonly<{ turn: number; speaker: "human" | "ai"; text: string }>[];
}>;

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const OBSERVED_AT = "2000-01-01T00:00:00.000Z";

function check(condition: boolean, reason: string): asserts condition {
  if (!condition) throw new Error(`invalid_4case_board:${reason}`);
}

function buildBoard(board: Board, recipe: Recipe, comparisonBytes: Buffer) {
  check(isDeepStrictEqual(board.rotationMemoryPin, rotationMemoryPin()), "rotation_memory_pin");
  check(sha256(comparisonBytes) === board.bundleSha256, "bundle_sha256");
  const bundle = JSON.parse(comparisonBytes.toString("utf8")) as { digest?: string; provenance?: { inputDigest?: string; render?: { revision?: string } } };
  check(bundle.digest === board.bundlePin.digest && bundle.provenance?.inputDigest === board.inputDigest &&
    bundle.provenance.render?.revision === board.renderRevision, "bundle_provenance");
  const { width, height, padding } = recipe;
  check(board.slots.length === 4 && new Set(board.slots.map(row => row.modelSlot)).size === 4, "slots");
  const anchors: LocalOwnAnchor[] = [];
  const observations = new Map<string, OwnRotationMemory>();
  const ownViews = Object.fromEntries(board.slots.map(row => [row.modelSlot, {
    bankKey: row.bankKey, absoluteRotation: row.rotation, renderRevision: board.renderRevision, imageSha256: row.imageSha256,
  }]));
  const polygons = board.slots.flatMap(row => {
    const [y, x] = row.cell;
    const figure = FIGURE_BANK.find(item => item.id === row.bankKey);
    check(!!figure && sha256(renderFigure(figure, { width, height, padding, rotation: row.rotation })) === row.imageSha256, "figure_image");
    const memory = projectOwnRotationMemory({ figureKey: row.bankKey, rotation: row.rotation });
    check(!!memory && sha256(JSON.stringify(memory)) === row.observationSha256, "figure_observation");
    observations.set(row.modelSlot, memory);
    const fitting: Record<string, number> = { width, height, padding, x: x * width, y: y * height };
    const geometry: number[][][] = fitPolygons(
      figure.pieces.map(piece => transformPolygon(piece.points, { rotation: row.rotation })), fitting);
    const points = geometry.flat();
    const left = Math.floor(Math.min(...points.map(point => point[0])));
    const top = Math.floor(Math.min(...points.map(point => point[1])));
    const w = Math.ceil(Math.max(...points.map(point => point[0]))) - left;
    const h = Math.ceil(Math.max(...points.map(point => point[1]))) - top;
    anchors.push({ id: row.modelSlot, bbox: { x: left, y: top, w, h }, centroid: { x: left + w / 2, y: top + h / 2 } });
    return geometry;
  });
  const png = renderPolygons(polygons, { width: width * 2, height: height * 2 });
  return {
    own: { ownAnchors: anchors, ownImage: { mimeType: "image/png" as const, base64: png.toString("base64") } },
    ownViews,
    observationMemo: rotationInitialMemo(anchors, observations, OBSERVED_AT),
    comparisonBytes,
    comparisonPin: { version: "tangram_comparison_memory_v1" as const, digest: board.bundlePin.digest, fileSha256: board.bundleSha256 },
  };
}

export function loadBoard(boardId: string, paths: Readonly<{ positions?: string; bundleDir?: string }> = {}) {
  const positionsBytes = readFileSync(paths.positions ?? DEFAULT_POSITIONS);
  const data = JSON.parse(positionsBytes.toString("utf8")) as {
    format: string; positions: PositionRow[];
    provenance: { side: string; bankVersion: string; imageRecipe: Recipe };
    boards: Record<string, Board>;
  };
  check(data.format === "strategy-check.synthetic-positions.1" && data.provenance.side === "ai_own" &&
    data.provenance.bankVersion === FIGURE_BANK_VERSION, "fixture_provenance");
  const board = data.boards[boardId];
  check(!!board, "board_id");
  const assets = buildBoard(board, data.provenance.imageRecipe, readFileSync(join(paths.bundleDir ?? DEFAULT_BUNDLE_DIR, board.bundle)));
  return {
    ...assets,
    figures: assets.own.ownAnchors.map(({ id }) => id),
    positions: data.positions.filter(position => position.board === boardId),
    positionsSha256: sha256(positionsBytes),
  };
}
export type LoadedBoard = ReturnType<typeof loadBoard>;
