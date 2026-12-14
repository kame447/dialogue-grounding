import type { PublicTurn } from "../v26/contract.ts";
import type { QuoteRef } from "./evidence.ts";
import { textBoundary, windowTerraHistory } from "./terra-history-window.ts";
import type { HistoryMessage } from "./terra-history-window.ts";
import type { V38Context } from "./v38-variant.ts";

type SemanticSource = "terra" | "fallback_sentence_split";
export type SemanticUnit = QuoteRef & Readonly<{
  kind: "semantic_unit" | "whole_utterance_guard";
  source: SemanticSource;
}>;
type HumanTurn = PublicTurn & { speaker: "human" };
export type SemanticUnitOptions = Readonly<{
  maxUnits?: number; maxUnitChars?: number; maxPromptChars?: number;
  recentTurns?: number; requiredQuotes?: readonly QuoteRef[]; retries?: number; timeoutMs?: number; signal?: AbortSignal;
}>;
export type SemanticExtractionPort = (messages: readonly HistoryMessage[], signal: AbortSignal) => Promise<unknown>;

function boundedInteger(value: number, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new TypeError("invalid_semantic_unit_options");
  return value;
}

function unit(turn: HumanTurn, start: number, end: number, source: SemanticSource, kind: SemanticUnit["kind"] = "semantic_unit"): SemanticUnit {
  return { id: `q_${turn.turn}_${start}_${end}`, turn: turn.turn, speaker: turn.speaker, start, end, text: turn.text.slice(start, end), kind, source };
}

export function buildSemanticPrompt(turn: HumanTurn, history: readonly PublicTurn[], options: SemanticUnitOptions = {}, v38?: V38Context) {
  const limit = boundedInteger(options.maxPromptChars ?? 20_000, 1, 20_000);
  const maxUnits = boundedInteger(options.maxUnits ?? 5, 1, 1000);
  const instructions = [
    v38
      ? "最新の相手の発話を、別々に判断したり返答したりできる論点ごとに分けます。同じ図形でも独立した点や別の点への依頼は分け、同じ点の説明・理由・言い換え・質問は続いていれば一つにまとめてください。別の点を挟む箇所は離れたまま引用し、応答だけの発話もそのまま残してください。"
      : "最新の相手の発話を、独立した意味のまとまりに分けます。異議・直接の依頼・質問・説明は区別してください。",
    "過去の公開対話は文脈です。引用は最新の発話だけから取り、原文どおりにコピーしてください。",
    `最大 ${maxUnits} 件。重複しない範囲を JSON {"units":[{"start":0,"end":1,"text":"…"}]} だけで返してください。start と end は UTF-16 の位置で、end は範囲外側です。`,
  ].join("\n");
  const remaining = limit - instructions.length - turn.text.length;
  if (remaining < 0) return null;
  const publicHistory = windowTerraHistory(history.filter(previous => previous.turn < turn.turn), {
    maxChars: remaining, maxMessages: 32, recentTurns: options.recentTurns ?? 8,
  }, (options.requiredQuotes ?? []).filter(quote => quote.turn < turn.turn));
  const messages: HistoryMessage[] = [{ role: "system", content: instructions }, ...publicHistory.messages, { role: "user", content: turn.text }];
  return { messages, history: publicHistory };
}

export function parseSemanticUnits(turn: HumanTurn, output: unknown, maxUnits = 5): SemanticUnit[] {
  const decoded: unknown = typeof output === "string" ? JSON.parse(output) : output;
  const units = (decoded as { units?: unknown } | null)?.units;
  if (!Array.isArray(units) || units.length < 1 || units.length > maxUnits) throw new TypeError("invalid_semantic_units");
  const parsed = units.map(candidate => {
    if (!candidate || typeof candidate !== "object") throw new TypeError("invalid_semantic_unit");
    const { start, end, text } = candidate;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > turn.text.length ||
      !textBoundary(turn.text, start) || !textBoundary(turn.text, end) || typeof text !== "string" || !text.trim() ||
      text !== turn.text.slice(start, end)) throw new TypeError("invalid_semantic_span");
    return unit(turn, start, end, "terra");
  }).sort((a, b) => a.start - b.start);
  if (parsed.some(({ start }, i) => i > 0 && parsed[i - 1].end > start)) throw new TypeError("overlapping_semantic_units");
  return parsed;
}

export function fallbackSemanticUnits(turn: HumanTurn, options: SemanticUnitOptions = {}): SemanticUnit[] {
  if (!turn.text.trim()) return [];
  const maxUnits = boundedInteger(options.maxUnits ?? 5, 1, 1000);
  const maxChars = boundedInteger(options.maxUnitChars ?? 2_000, 2, 20_000);
  const spans: [number, number][] = [];
  const ends = [...turn.text.matchAll(/[。！？!?]+/gu)].map(match => match.index + match[0].length);
  if (ends.length) {
    for (const end of ends) spans.push([spans.at(-1)?.[1] ?? 0, end]);
    const last = spans.at(-1)!;
    if (turn.text.slice(last[1]).trim()) spans.push([last[1], turn.text.length]);
    else last[1] = turn.text.length;
    if (spans.length > maxUnits) spans.splice(maxUnits - 1, spans.length, [spans[maxUnits - 1][0], turn.text.length]);
  } else {
    for (let start = 0; start < turn.text.length;) {
      let end = Math.min(turn.text.length, start + maxChars);
      if (!textBoundary(turn.text, end)) end--;
      spans.push([start, end]);
      start = end;
    }
  }
  return spans.filter(([start, end]) => turn.text.slice(start, end).trim())
    .map(([start, end]) => unit(turn, start, end, "fallback_sentence_split"));
}

export async function extractSemanticUnits(turn: HumanTurn, history: readonly PublicTurn[], port: SemanticExtractionPort,
  options: SemanticUnitOptions = {}, v38?: V38Context) {
  const retries = boundedInteger(options.retries ?? 1, 0, 10);
  const timeoutMs = boundedInteger(options.timeoutMs ?? 3_000, 1, 60_000);
  const prompt = turn.text.trim() ? buildSemanticPrompt(turn, history, options, v38) : null;
  function result(units: SemanticUnit[], source: SemanticSource, attempts: number) {
    return { units, source, attempts, guard: turn.text.trim() ? unit(turn, 0, turn.text.length, source, "whole_utterance_guard") : null };
  }
  options.signal?.throwIfAborted();
  let attempts = 0;
  while (prompt && attempts <= retries) {
    attempts++;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("semantic_extraction_timeout"));
        }, timeoutMs);
      });
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
      const output = await Promise.race([port(structuredClone(prompt.messages), signal), timeout]);
      options.signal?.throwIfAborted();
      return result(parseSemanticUnits(turn, output, options.maxUnits), "terra", attempts);
    } catch {
      options.signal?.throwIfAborted();
      // Invalid outputs and unavailable extraction both use the original text after the short retry.
    } finally {
      clearTimeout(timer);
    }
  }
  return result(fallbackSemanticUnits(turn, options), "fallback_sentence_split", attempts);
}

/** The judge cites the actual subspan it used, including when reviewing the whole-utterance guard. */
export type SemanticFinding = Readonly<{
  unit: SemanticUnit;
  evidence: QuoteRef;
  judgment: { kind: "continues"; issueId: string } | { kind: "new_objection" | "direct_request"; point: string };
}>;

export function deduplicateSemanticFindings(findings: readonly SemanticFinding[]): SemanticFinding[] {
  const seen = new Set<string>();
  return [...findings].sort((a, b) => Number(a.unit.kind === "whole_utterance_guard") - Number(b.unit.kind === "whole_utterance_guard"))
    .filter(({ unit: origin, evidence, judgment }) => {
      const { turn, speaker, start, end, text } = evidence;
      if (turn !== origin.turn || speaker !== origin.speaker || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < origin.start || end > origin.end || end <= start || !text.trim() ||
        !textBoundary(origin.text, start - origin.start) || !textBoundary(origin.text, end - origin.start) ||
        evidence.id !== `q_${turn}_${start}_${end}` || origin.text.slice(start - origin.start, end - origin.start) !== text)
        throw new TypeError("invalid_semantic_evidence");
      const key = JSON.stringify([evidence.id, judgment.kind, judgment.kind === "continues" ? judgment.issueId : null]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
