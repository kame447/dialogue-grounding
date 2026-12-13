import type { PublicTurn } from "../v26/contract.ts";
import type { QuoteId } from "./evidence.ts";
import type { CandidateHumanUnit, CandidatePublishedEvidence, ExtractionResult } from "./extraction-contract.ts";
import { HUMAN_MAX_CHARS, MAX_EXTRACTION_UNITS, isBlankUnitText, isWellFormedUtf16 } from "./extraction-contract.ts";

export function asHumanUnits(target: PublicTurn, result: ExtractionResult): readonly CandidateHumanUnit[] {
  const { speaker, turn, text } = target;
  if (speaker !== "human" || !Number.isSafeInteger(turn) || turn <= 0) throw new TypeError("invalid_human_turn");
  if (isBlankUnitText(text) || text.length > HUMAN_MAX_CHARS) return [];

  function guard(source: CandidateHumanUnit["source"]): CandidateHumanUnit {
    const id: QuoteId = `q_${turn}_0_${text.length}`;
    return { id, turn, speaker: "human", start: 0, end: text.length, text, kind: "whole_utterance_guard", source };
  }

  if (!result.ok || !isWellFormedUtf16(text) || !result.quotes.length || result.quotes.length > MAX_EXTRACTION_UNITS) {
    return [guard("fallback_whole")];
  }
  const units: CandidateHumanUnit[] = [];
  let cursor = 0;
  for (const q of result.quotes) {
    if (!q || q.turn !== turn || q.speaker !== speaker || !Number.isInteger(q.start) || !Number.isInteger(q.end) ||
        q.start < cursor || q.end <= q.start || q.end > text.length || (!units.length && q.start !== 0) ||
        q.id !== `q_${turn}_${q.start}_${q.end}` || q.text !== text.slice(q.start, q.end)) {
      return [guard("fallback_whole")];
    }
    units.push({ id: q.id, turn, speaker, start: q.start, end: q.end, text: q.text, kind: "semantic_unit", source: "terra" });
    cursor = q.end;
  }
  if (cursor !== text.length) return [guard("fallback_whole")];
  return units.length === 1 ? [guard("terra")] : [...units, guard("terra")];
}

export function asPublishedEvidence(eventId: string, result: ExtractionResult): CandidatePublishedEvidence {
  if (typeof eventId !== "string" || !eventId.trim()) throw new TypeError("invalid_event_id");
  return result.ok
    ? { eventId, status: "assessed", quotes: result.quotes.map(q => q.id) }
    : { eventId, status: "unassessed", quotes: [] };
}
