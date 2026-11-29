import type { ApplyStrategy, ExecutedHandling, InterventionRecord } from "./contract.ts";

export const applyStrategy: ApplyStrategy = (plan, troubles, strategy) => {
  const candidates = new Map(troubles.map(candidate => [candidate.id, candidate]));
  const practicalNames = new Map(plan.naming
    .filter(move => move.move === "agree" && move.mode === "practical")
    .map(move => [move.figureId, move.name]));
  const humanLeadsHandling = plan.humanLead === "move_on" || plan.humanLead === "hold";
  const humanLedKept: string[] = [];
  const replaced: InterventionRecord["replaced"][number][] = [];
  const executed: ExecutedHandling[] = [];

  for (const item of plan.troubles) {
    if (item.handling === "none") continue;
    const candidate = candidates.get(item.source);
    if (!candidate) throw new Error("Plan handling has no trouble candidate");
    let handling = item.handling;
    const humanLed = humanLeadsHandling && (handling === "hold" || handling === "carry");
    if (handling === "hold" || handling === "carry") {
      if (humanLed) {
        humanLedKept.push(item.source);
      } else if (strategy === "repair-first") {
        replaced.push({ source: item.source, from: handling, to: item.ifRefused });
        handling = item.ifRefused;
      }
    }
    executed.push({
      source: candidate.id,
      handling,
      figures: candidate.figures,
      point: candidate.point,
      evidence: candidate.evidence,
      destination: handling === "carry" ? plan.destination : null,
      name: handling === "practical" && candidate.figures.length === 1
        ? practicalNames.get(candidate.figures[0]) ?? null : null,
      humanLed,
    });
  }

  return {
    executed,
    record: { strategy, humanLedKept, replaced, destinationDropped: plan.destination !== null && replaced.some(item => item.from === "carry") },
    naming: plan.naming,
    close: plan.humanLead === "close" || plan.close,
  };
};
