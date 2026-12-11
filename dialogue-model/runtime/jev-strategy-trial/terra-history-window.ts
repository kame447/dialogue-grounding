import type { PublicTurn } from "../v26/contract.ts";
import type { QuoteRef } from "./evidence.ts";

export type HistoryMessage = Readonly<{ role: "system" | "user" | "assistant"; content: string }>;
type Limits = Readonly<{ maxMessages: number; maxChars: number; maxMessageChars?: number; recentTurns?: number }>;
const ARCHIVE = "【以前の公開対話・原文】\n";
const EVIDENCE = "【以前の公開根拠・原文】\n";

export function textBoundary(text: string, index: number): boolean {
  const before = text.charCodeAt(index - 1);
  const after = text.charCodeAt(index);
  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}

function turnRanges(turns: readonly PublicTurn[]) {
  const ranges: { start: number; end: number }[] = [];
  for (const { turn } of turns) {
    const last = ranges.at(-1);
    if (last && last.end + 1 === turn) last.end = turn;
    else ranges.push({ start: turn, end: turn });
  }
  return ranges;
}

/** Limits are the capacity left after the caller's fixed prompt messages. Whole turns are retained or omitted. */
export function windowTerraHistory(
  publicTurns: readonly PublicTurn[],
  limits: Limits,
  requiredQuotes: readonly QuoteRef[] = [],
) {
  const { maxMessages, maxChars, maxMessageChars = 20_000, recentTurns = 16 } = limits;
  if (![maxMessages, maxChars, maxMessageChars, recentTurns].every(value => Number.isSafeInteger(value) && value >= 0))
    throw new TypeError("invalid_terra_history_limits");
  if (publicTurns.some(({ turn }, index) => index > 0 && turn <= publicTurns[index - 1].turn))
    throw new TypeError("invalid_terra_history_order");

  const turns = new Map(publicTurns.map(turn => [turn.turn, turn]));
  const quotes = new Map<string, QuoteRef>();
  for (const quote of requiredQuotes) {
    const source = turns.get(quote.turn);
    if (!source || source.speaker !== quote.speaker || !Number.isSafeInteger(quote.start) ||
      !Number.isSafeInteger(quote.end) || quote.start < 0 || quote.start >= quote.end || quote.end > source.text.length ||
      !textBoundary(source.text, quote.start) || !textBoundary(source.text, quote.end) ||
      !quote.text.trim() || source.text.slice(quote.start, quote.end) !== quote.text ||
      quote.id !== `q_${quote.turn}_${quote.start}_${quote.end}`) throw new TypeError("invalid_terra_public_quote");
    quotes.set(quote.id, quote);
  }

  const messages: HistoryMessage[] = [];
  let chars = 0;
  const push = (role: HistoryMessage["role"], content: string) => {
    if (messages.length >= maxMessages || chars + content.length > maxChars || content.length > maxMessageChars) return false;
    messages.push({ role, content });
    chars += content.length;
    return true;
  };
  const native = (turn: PublicTurn) => push(turn.speaker === "human" ? "user" : "assistant", turn.text);
  const label = (turn: number, speaker: PublicTurn["speaker"]) => `【${turn}・${speaker === "human" ? "相手" : "自分"}】`;
  const presented = new Set<number>();
  const restored = new Map<string, QuoteRef>();

  const archive = (prefix: string, record: string, pages: HistoryMessage[]) => {
    const last = pages.at(-1);
    if (last && last.content.length + record.length <= maxMessageChars && chars + record.length <= maxChars) {
      pages[pages.length - 1] = { role: "system", content: prefix + record + last.content.slice(prefix.length) };
      chars += record.length;
      return true;
    }
    if (!push("system", prefix + record)) return false;
    pages.push(messages.at(-1)!);
    return true;
  };

  if (publicTurns.length <= maxMessages && publicTurns.every(turn => turn.text.length <= maxMessageChars) &&
    publicTurns.reduce((sum, turn) => sum + turn.text.length, 0) <= maxChars) {
    for (const turn of publicTurns) {
      native(turn);
      presented.add(turn.turn);
    }
  } else {
    const evidencePages: HistoryMessage[] = [];
    const archivePages: HistoryMessage[] = [];
    const recent: HistoryMessage[] = [];
    let oldestNative = publicTurns.length;
    const retainRecent = () => {
      const turn = publicTurns[oldestNative - 1];
      if (!turn || !native(turn)) return false;
      recent.push(messages.at(-1)!);
      presented.add(turn.turn);
      oldestNative--;
      return true;
    };
    if (recentTurns > 0) retainRecent();
    for (const quote of [...quotes.values()].sort((a, b) => b.turn - a.turn || b.start - a.start)) {
      if (!presented.has(quote.turn) &&
          archive(EVIDENCE, `${label(quote.turn, quote.speaker)} [${quote.start},${quote.end})\n${quote.text}\n`, evidencePages)) restored.set(quote.id, quote);
    }
    // In overflow, leave one slot for the archive when possible.
    while (messages.length < maxMessages - 1 && oldestNative > 0 && recent.length < recentTurns && retainRecent()) {
      // Each pass retains the next newest turn in its native role.
    }
    for (let index = oldestNative - 1; index >= 0; index--) {
      const turn = publicTurns[index];
      if (!archive(ARCHIVE, `${label(turn.turn, turn.speaker)}\n${turn.text}\n`, archivePages)) break;
      presented.add(turn.turn);
    }
    messages.splice(0, messages.length, ...archivePages.reverse(), ...evidencePages.reverse(), ...recent.reverse());
  }

  return {
    messages, chars, presented: turnRanges(publicTurns.filter(turn => presented.has(turn.turn))),
    omitted: turnRanges(publicTurns.filter(turn => !presented.has(turn.turn))),
    restoredQuotes: [...restored.values()],
    omittedQuoteIds: [...quotes.values()].filter(quote => !presented.has(quote.turn) && !restored.has(quote.id)).map(quote => quote.id),
  };
}
