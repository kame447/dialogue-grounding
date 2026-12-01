// v29 (perceptual parts, decision 0009): the re-observation request of a v29 turn whose memo carries a rotation memory.
// observe.ts keeps its bytes (S4 binds the whole file for every earlier version), so the v29 request is built here and sent through
// the same observer: the same input validation, deadline, abort and parsing (parseReobservation) as every re-observation.
// Only two things differ from buildReobservationMessages: the usage sentences (the construals are prepared hypotheses, the regions are
// parts of a one-colour silhouette that help find the asked part, supports and contradicts are facts seen on its outline, inner lines
// only when asked), and the figures carry the rotation memory's roles layer (each region's place and role in a whole).
import { hasRotationMemory, rotationLegendEntry, withRotationLayer } from "../decision/rotation-memory-guidance.ts";
import { ownImageMessage } from "../judgment/instructions.mjs";
import { observationContextMessages, OBSERVATION_TARGETED_INSTRUCTIONS } from "./observe.ts";
import type { ObservationMessage } from "./observe.ts";
import { withPartDescriptions } from "./part-consumers.ts";
import { hasReviewedOwnParts, PART_OBSERVATION_INSTRUCTIONS, REVIEWED_PART_OBSERVATION_INSTRUCTIONS } from "./parts.ts";
import type { ReobservationInput } from "./contract.ts";

export const PERCEPTUAL_REOBSERVATION_LAYER = "roles";
export const PERCEPTUAL_REOBSERVATION_USE = "figuresのrotationのうち、見立て（whole・parts）は事前に用意した仮説で、今の画像上の根拠ではありません。" +
  "図形は一色で塗った影絵で、領域はその輪郭の出っ張りや折れ目から見分けた部分です。領域の形・位置・接続は、問いが指す部分を画像の上で見つける手がかりに使ってください。" +
  "supportsとcontradictsには、その部分の輪郭を画像で見て確かめた事実だけを書いてください。図形の内側に線があるかどうかを書くのは、内側の線そのものを問われたときだけです。";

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
