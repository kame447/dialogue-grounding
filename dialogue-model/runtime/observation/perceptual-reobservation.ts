// v29 (perceptual parts, decision 0009): the re-observation request of a v29 turn whose memo carries a rotation memory.
// observe.ts keeps its bytes (S4 binds the whole file for every earlier version), so the v29 request is built here and sent through
// the same observer: the same input validation, deadline, abort and parsing (parseReobservation) as every re-observation.
// Only two things differ from buildReobservationMessages: the usage sentence says the regions are perceived groupings of the
// silhouette (not drawn lines), and the figures carry the rotation memory's roles layer (each region's place and role in a whole).
import { hasRotationMemory, rotationLegendEntry, withRotationLayer } from "../decision/rotation-memory-guidance.ts";
import { ownImageMessage } from "../judgment/instructions.mjs";
import { observationContextMessages, OBSERVATION_TARGETED_INSTRUCTIONS } from "./observe.ts";
import type { ObservationMessage } from "./observe.ts";
import { withPartDescriptions } from "./part-consumers.ts";
import { hasReviewedOwnParts, PART_OBSERVATION_INSTRUCTIONS, REVIEWED_PART_OBSERVATION_INSTRUCTIONS } from "./parts.ts";
import type { ReobservationInput } from "./contract.ts";

export const PERCEPTUAL_REOBSERVATION_LAYER = "roles";
export const PERCEPTUAL_REOBSERVATION_USE = "figuresのrotationの領域は、自分の図形を見たときのまとまりの候補で、内部に描かれた線を示すものではありません。" +
  "形・位置・つながりを手掛かりに、画像の外形からその部分が何の形に見えるかを判断してください。" +
  "内部の線が描かれていないことだけを、contradictsやunknownの理由にしないでください。線そのものを問われたときは、実際に見える線と推定したまとまりを区別してください。";

/** The v29 re-observation request. The caller (the observer) has already validated `input` with the re-observation's own checks. */
export function buildPerceptualReobservationMessages(input: ReobservationInput): ObservationMessage[] {
  const ids = new Set(input.figureIds);
  const shown = (hasReviewedOwnParts(input.ownParts) ? withPartDescriptions(input.memo).figures : input.memo.figures).filter(f => ids.has(f.id));
  // Figures without a rotation memory keep the earlier request: the perceptual sentence is about the rotation memory's regions only.
  const rotation = hasRotationMemory({ figures: shown });
  return [{ role: "system", content: OBSERVATION_TARGETED_INSTRUCTIONS + (rotation ? "\n" + PERCEPTUAL_REOBSERVATION_USE : "") },
    ...(input.ownParts ? [{ role: "user" as const, content: hasReviewedOwnParts(input.ownParts) ? REVIEWED_PART_OBSERVATION_INSTRUCTIONS : PART_OBSERVATION_INSTRUCTIONS }] : []),
    ...observationContextMessages(JSON.stringify({
      figureIds: [...input.figureIds], issue: input.issue, ownAnchors: input.ownAnchors.filter(a => ids.has(a.id)),
      ...(rotation ? rotationLegendEntry({ figures: shown }, PERCEPTUAL_REOBSERVATION_LAYER) : {}),
      figures: rotation ? withRotationLayer({ figures: shown }, PERCEPTUAL_REOBSERVATION_LAYER).figures : shown,
    })), ...ownImageMessage(input.ownImage) as ObservationMessage[]];
}
