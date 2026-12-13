import type { PublicTurn } from "../v26/contract.ts";
import type { ExtractionInput } from "../jev-strategy-trial/extraction-contract.ts";
import { isInternalGapChar, MAX_EXTRACTION_UNITS } from "../jev-strategy-trial/extraction-contract.ts";
import { alignPartition } from "../jev-strategy-trial/extraction-partition.ts";
import { FROZEN_EXTRACTION_PAIRS, EXTRACTION_RUBRICS } from "./v38-extraction-fixtures.ts";
import type { Rubric } from "./v38-extraction-fixtures.ts";
import { scoreAcceptedSpansAgainstRubric as score } from "./v38-extraction-paired.ts";

export type Arm = "C" | "C3";
export type Span = readonly [number, number];
export type SpeakerCase = ExtractionInput & Readonly<{
  id: string;
  first: Arm;
  rubric: Rubric;
  control: boolean;
}>;

function frozen<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) frozen(child);
    Object.freeze(value);
  }
  return value;
}

function existing(id: "H02" | "H09" | "H11" | "A03" | "A08", first: Arm): SpeakerCase {
  const row = FROZEN_EXTRACTION_PAIRS.flatMap(p => [p.human, p.ai]).find(c => c.caseId === id)!;
  return { id, first, target: row.target, prefix: row.prefix, rubric: EXTRACTION_RUBRICS[id],
    control: id === "H09" || id === "H11" || id === "A03" };
}

function synthetic(id: string, first: Arm, speaker: PublicTurn["speaker"],
  history: [PublicTurn["speaker"], string][], parts: [string, string][]): SpeakerCase {
  const prefix = history.map(([speaker, text], i) => ({ turn: i + 1, speaker, text }));
  const units = parts.map(([, text]) => text);
  const ids = parts.map(([name]) => name);
  const ranges = spansFor(units);
  const independentPoints = [...new Set(ids)].map(name => ({
    id: name, description: name,
    anchorSpans: ranges.filter((_, i) => ids[i] === name),
    mustMatchSubstrings: units.filter((_, i) => ids[i] === name),
  }));
  return {
    id, first, prefix, control: false, target: { turn: prefix.length + 1, speaker, text: units.join("") },
    rubric: { canonicalUnits: units, acceptableSplits: [units], splitPointIds: [ids], independentPoints },
  };
}

// All turns are synthetic. Only target and prefix ever enter the extraction builder.
export const SPEAKER_CASES: readonly SpeakerCase[] = frozen([
  synthetic("S01", "C", "human", [["ai", "その鳥、全体はどんな感じ？"]],
    [["description", "首は長い。脚は短い。"]]),
  existing("A08", "C3"),
  existing("H09", "C3"),
  synthetic("S04", "C", "ai", [["ai", "私には右向きの鳥に見えるよ。"], ["human", "その鳥、羽はどんな形？"]],
    [["wing", "羽は片方が大きいよ。"], ["correction", "さっき右向きって言ったのは左向きの間違い。"],
      ["wing", "大きい方の羽は先がとがってる。"]]),
  existing("H02", "C"),
  existing("A03", "C3"),
  synthetic("S02", "C3", "human", [["ai", "その鳥、首は長い？脚も長い？"]],
    [["neck", "首は長い。"], ["legs", "脚は短い。"]]),
  synthetic("S03", "C", "ai", [["human", "鳥のくちばしはどんな形？"]],
    [["beak", "くちばしは針みたいに細いよ。"], ["question", "そっちでも鳥の足は二本見える？"],
      ["beak", "くちばしの先は少し上に反っているよ。"]]),
  existing("H11", "C"),
  synthetic("S05", "C3", "ai", [["human", "首は左に伸びてるよね？名前も「サギ」でいい？"]],
    [["response", "そうかな。"]]),
]);

export const SPEAKER_PLAN = frozen(SPEAKER_CASES.flatMap((item, i) => {
  const order: Arm[] = item.first === "C" ? ["C", "C3"] : ["C3", "C"];
  return order.map((arm, j) => ({ slot: i * 2 + j + 1, id: item.id, arm }));
}));

export function spansFor(parts: readonly string[]): Span[] {
  let start = 0;
  return parts.map(part => [start, start += part.length] as const);
}

function trimGap(text: string, [start, end]: Span): Span {
  while (start < end && isInternalGapChar(text.charCodeAt(start))) start++;
  while (end > start && isInternalGapChar(text.charCodeAt(end - 1))) end--;
  return [start, end];
}

function bounds(text: string, ranges: readonly Span[]) {
  const trimmed = ranges.map(r => trimGap(text, r));
  return { fragments: trimmed, cuts: trimmed.slice(1).map(r => r[0]) };
}

// H02's optional split counts as one fixed point. The naming action stays visible
// in the separate action measure even if the single-span alternative was accepted.
export function actionUnits(item: SpeakerCase) {
  return item.id === "H02" ? item.rubric.acceptableSplits[1] : item.rubric.canonicalUnits;
}

export function scoreSpeakerCase(item: SpeakerCase, spans: readonly Span[]) {
  const { rubric, target } = item;
  const { text } = target;
  // Independently count every UTF-16 unit, including any omitted internal whitespace.
  const counts = new Uint8Array(text.length);
  const boundaries = new Set([text.length, ...Array.from(
    new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(text), part => part.index)]);
  let cursor = 0;
  if (spans.length > MAX_EXTRACTION_UNITS) throw Error("invalid_accepted_spans");
  for (const [start, end] of spans) {
    if (start < cursor || end <= start || !boundaries.has(start) || !boundaries.has(end)) {
      throw Error("invalid_accepted_spans");
    }
    for (let i = start; i < end; i++) counts[i]++;
    cursor = end;
  }
  const segments = spans.map(([a, b]) => text.slice(a, b));
  const aligned = alignPartition(target, segments);
  const accepted = spans.length > 0;
  if (accepted && (!aligned.ok || aligned.quotes.length !== spans.length ||
      aligned.quotes.some((q, i) => q.start !== spans[i][0] || q.end !== spans[i][1]))) {
    throw Error("invalid_accepted_spans");
  }
  const allowed = score(target, spans, rubric);
  const canonical = score(target, spans, { ...rubric, acceptableSplits: [rubric.canonicalUnits],
    splitPointIds: [rubric.splitPointIds[0]] });
  const promoted = item.id === "H02" && spans.length === 2 && allowed.structuralOk &&
    allowed.exactMatch && allowed.splitIndex === 1;
  const predicted = bounds(text, spans);
  const required = bounds(text, spansFor(rubric.canonicalUnits));
  const actions = bounds(text, spansFor(actionUnits(item)));
  const match = ([a, b]: Span) => predicted.fragments.some(([x, y]) => x === a && y === b);
  const actionHits = actions.fragments.map(match);
  const fullPoints = promoted ? 1 : rubric.independentPoints.filter(point =>
    point.anchorSpans.every(range => match(trimGap(text, range)))).length;
  const covered = counts.filter(n => n > 0).length;
  const overlap = counts.filter(n => n > 1).length;
  const outsideGap = counts.filter((n, i) => !n && !isInternalGapChar(text.charCodeAt(i))).length;
  if (accepted && (outsideGap || overlap)) throw Error("invalid_accepted_spans");
  return {
    exactMatch: accepted && allowed.exactMatch, splitIndex: accepted ? allowed.splitIndex : null,
    variableMatched: allowed.matchedPoints, variableExpected: allowed.expectedPoints,
    variablePredicted: allowed.predictedPoints, variableOver: accepted ? allowed.overSplit : null,
    variableUnder: accepted ? allowed.underSplit : null,
    canonical: canonical.matchedPoints, canonicalUnmatched: canonical.predictedPoints - canonical.matchedPoints,
    canonicalOver: accepted ? canonical.overSplit : null, canonicalUnder: accepted ? canonical.underSplit : null,
    expected: canonical.expectedPoints, fixed: promoted ? 1 : canonical.matchedPoints, promoted, fullPoints,
    fixedOver: accepted ? (promoted ? 0 : canonical.overSplit) : null,
    unmatched: promoted ? 0 : canonical.predictedPoints - canonical.matchedPoints,
    over: accepted ? predicted.cuts.filter(cut => !actions.cuts.includes(cut)).length : null,
    under: accepted ? required.cuts.filter(cut => !predicted.cuts.includes(cut)).length : null,
    actionCuts: actions.cuts.length, separated: actions.cuts.filter(cut => predicted.cuts.includes(cut)).length,
    actionHits, covered, missing: text.length - covered, outsideGap, overlap,
    exactCopy: accepted ? segments.join("") === text : null,
  };
}
