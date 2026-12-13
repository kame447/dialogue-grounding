import type { PublicTurn } from "../v26/contract.ts";
import type { QuoteId, QuoteRef } from "./evidence.ts";
import type { CandidateHumanUnit, CheckedPartition, CheckedShape, EnvelopeResult, ExtractionMode } from "./extraction-contract.ts";
import { HUMAN_MAX_CHARS, MAX_EXTRACTION_UNITS, isBlankUnitText, isInternalGapChar,
  isWellFormedUtf16, stripRfc8259Whitespace } from "./extraction-contract.ts";
import { textBoundary } from "./terra-history-window.ts";

/** 構文検査済み JSON を走査する。配列はキーのスコープを作らない。 */
export function hasDuplicateJsonKey(jsonText: string): boolean {
  const scopes: Set<string>[] = [];
  for (let i = 0; i < jsonText.length; i++) {
    const ch = jsonText[i];
    if (ch === "{") scopes.push(new Set());
    if (ch === "}") scopes.pop();
    if (ch !== '"') continue;
    const start = i;
    for (i++; i < jsonText.length && jsonText[i] !== '"'; i++) {
      if (jsonText[i] === "\\") i++;
    }
    let next = i + 1;
    while (/[ \t\r\n]/.test(jsonText[next] ?? "")) next++;
    if (jsonText[next] !== ":") continue;
    const key: string = JSON.parse(jsonText.slice(start, i + 1));
    const scope = scopes[scopes.length - 1];
    if (scope.has(key)) return true;
    scope.add(key);
  }
  return false;
}

export function decodeEnvelope(raw: string, mode: ExtractionMode): EnvelopeResult {
  let candidate = stripRfc8259Whitespace(raw);
  const fenceSeen = candidate.startsWith("```");
  if (fenceSeen) {
    const lines = candidate.split(/\r?\n/);
    const inner = lines.slice(1, -1);
    if (mode === "proxy_strict" || lines.length < 2 ||
        (lines[0] !== "```" && lines[0] !== "```json") || lines.at(-1) !== "```" ||
        inner.some(line => /^[ \t]*```/u.test(line))) {
      return { ok: false, syntaxCode: "invalid_wrapper", fenceSeen, fenceStripped: false, rawJsonOk: false };
    }
    candidate = inner.join("\n");
  }
  // RFC 空白の除去は構文の成否を変えず、フェンス付きの原文は必ず JSON 構文に失敗する。
  const flags = { fenceSeen, fenceStripped: fenceSeen };
  let value: unknown;
  try {
    value = JSON.parse(fenceSeen ? candidate : raw);
  } catch {
    return { ok: false, syntaxCode: "json", ...flags, rawJsonOk: false };
  }
  const rawJsonOk = !fenceSeen;
  return hasDuplicateJsonKey(candidate)
    ? { ok: false, syntaxCode: "duplicate_key", ...flags, rawJsonOk }
    : { ok: true, value, ...flags, rawJsonOk };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function checkShape(value: unknown): CheckedShape {
  if (!isRecord(value) || !(Object.hasOwn(value, "units") || Object.hasOwn(value, "overflow")) ||
      Object.keys(value).some(key => key !== "units" && key !== "overflow")) {
    return { ok: false, hasContractKey: false, code: "shape" };
  }
  const { overflow, units } = value;
  if (overflow === true) {
    return { ok: false, hasContractKey: true,
      code: Array.isArray(units) && units.length === 0 ? "unit_limit" : "overflow_conflict" };
  }
  if (Array.isArray(units) && units.length > MAX_EXTRACTION_UNITS) {
    return { ok: false, hasContractKey: true, code: "unit_limit" };
  }
  const invalid = { ok: false, hasContractKey: true, code: "shape" } as const;
  if (overflow !== false || !Array.isArray(units)) return invalid;
  if (!units.length) return { ok: false, hasContractKey: true, code: "empty_units" };
  for (let i = 0; i < units.length; i++) {
    if (!Object.hasOwn(units, i) || typeof units[i] !== "string" || isBlankUnitText(units[i])) return invalid;
  }
  return { ok: true, units: [...units] };
}

function quoteId(turn: number, start: number, end: number): QuoteId {
  return `q_${turn}_${start}_${end}`;
}

export function alignPartition(target: PublicTurn, units: readonly string[],
  options?: { segmenterFactory?: () => Intl.Segmenter | null }): CheckedPartition {
  if (!units.length) return { ok: false, code: "tail_missing" };
  const badBoundary = { ok: false, code: "bad_boundary" } as const;
  if (units.some(x => !isWellFormedUtf16(x))) return badBoundary;
  const segmenter = options?.segmenterFactory ? options.segmenterFactory() :
    typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter("ja", { granularity: "grapheme" }) : null;
  if (!segmenter) return { ok: false, code: "boundary_unavailable" };
  const { text, turn, speaker } = target;
  if (!isWellFormedUtf16(text)) return badBoundary;
  const boundaries = new Set([0, text.length]);
  for (const { index } of segmenter.segment(text)) {
    if (textBoundary(text, index)) boundaries.add(index);
  }
  const mismatch = { ok: false, code: "copy_mismatch" } as const;
  if (units.some(isBlankUnitText)) return mismatch;

  // 完全一致でも全端点を検査する。不一致時だけ内部空白の連続区間全体を飛ばせる。
  const exact = units.join("") === text;
  const quotes: QuoteRef[] = [];
  let cursor = 0, gapCount = 0, gapUnits = 0;
  for (const fragment of units) {
    let start = cursor;
    if (!exact && !text.startsWith(fragment, cursor)) {
      if (!cursor || isInternalGapChar(text.charCodeAt(cursor - 1)) ||
          isInternalGapChar(fragment.charCodeAt(0)) || !isInternalGapChar(text.charCodeAt(cursor))) return mismatch;
      while (isInternalGapChar(text.charCodeAt(start))) start++;
      gapCount++;
      gapUnits += start - cursor;
    }
    const end = start + fragment.length;
    const slice = text.slice(start, end);
    if (slice !== fragment) return mismatch;
    if (!boundaries.has(start) || !boundaries.has(end)) return badBoundary;
    quotes.push({ id: quoteId(turn, start, end), turn, speaker, start, end, text: slice });
    cursor = end;
  }
  if (cursor !== text.length) return { ok: false, code: "tail_missing" };
  return { ok: true, quotes, gapCount, gapUnits };
}

const savedKeys = ["id", "turn", "speaker", "start", "end", "text", "kind", "source"];

function validSavedUnit(target: PublicTurn, value: unknown): value is CandidateHumanUnit {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== savedKeys.length || !keys.every(key => savedKeys.includes(key))) return false;
  const { start, end, source, kind } = value;
  return value.turn === target.turn && value.speaker === "human" &&
    (source === "terra" || source === "fallback_whole") &&
    (kind === "semantic_unit" || kind === "whole_utterance_guard") &&
    typeof start === "number" && typeof end === "number" && Number.isInteger(start) && Number.isInteger(end) &&
    0 <= start && start < end && end <= target.text.length &&
    value.text === target.text.slice(start, end) && value.id === quoteId(target.turn, start, end);
}

export function verifyCandidateHumanUnits(target: PublicTurn, units: unknown):
  { ok: true; units: readonly CandidateHumanUnit[] } | { ok: false; reason: string } {
  if (target.speaker !== "human" || !Number.isSafeInteger(target.turn) || target.turn < 1 ||
      typeof target.text !== "string" || target.text.length > HUMAN_MAX_CHARS || isBlankUnitText(target.text)) {
    return { ok: false, reason: "invalid_target" };
  }
  if (!Array.isArray(units) || !units.length || units.length === 2 || units.length > MAX_EXTRACTION_UNITS + 1) {
    return { ok: false, reason: "invalid_count" };
  }
  const checked: CandidateHumanUnit[] = [];
  const ids = new Set<QuoteId>();
  for (let i = 0; i < units.length; i++) {
    const unit: unknown = units[i];
    if (!Object.hasOwn(units, i) || !validSavedUnit(target, unit) || ids.has(unit.id)) {
      return { ok: false, reason: "invalid_unit" };
    }
    ids.add(unit.id);
    checked.push(unit);
  }
  const guard = checked[checked.length - 1];
  if (guard.kind !== "whole_utterance_guard" || guard.start !== 0 || guard.end !== target.text.length) {
    return { ok: false, reason: "invalid_guard" };
  }
  if (checked.length === 1) {
    if (guard.source === "terra" && !isWellFormedUtf16(target.text)) return { ok: false, reason: "invalid_unicode" };
    return { ok: true, units: checked };
  }
  const children = checked.slice(0, -1);
  if (checked.some(unit => unit.source !== "terra") || children.some(unit => unit.kind !== "semantic_unit")) {
    return { ok: false, reason: "invalid_children" };
  }
  const aligned = alignPartition(target, children.map(unit => unit.text));
  if (!aligned.ok) return { ok: false, reason: aligned.code };
  // 各保存値は同じ原文・話者・手番から再検証済み。ID が両端点を一意に決める。
  if (aligned.quotes.some((quote, i) => quote.id !== children[i].id)) return { ok: false, reason: "invalid_order" };
  return { ok: true, units: checked };
}
