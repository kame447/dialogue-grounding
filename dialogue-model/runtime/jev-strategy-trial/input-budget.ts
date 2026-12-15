/** Request-only projections. The caller's durable memory and public history are never edited. */
export type InputBudgetReport = Readonly<{
  version: "dialogue_input_budget_v1";
  mode: "related" | "excerpts" | "minimal";
  originalChars: number;
  sentChars: number;
  omittedEntries: number;
  excerptedValues: number;
  changedPaths: readonly string[];
  changedPathCount: number;
  judgmentIncomplete: true;
}>;
export type StructuredInputBudget = Readonly<{
  maxChars: number;
  /** Offered questions, or the current decision, used only to retain explicitly referenced records. */
  focusText?: string;
  preserveKeys?: readonly string[];
}>;
type Row = Record<string, unknown>;
type Changes = { omittedEntries: number; excerptedValues: number; paths: Set<string> };
const object = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const quotedId = /^q_\d+_\d+_\d+$/u;
const quoteIds = (text: string) => text.match(/q_\d+_\d+_\d+/gu) ?? [];
const identifiers = new Set(["id", "figureId", "issueId", "quoteId", "sourceId", "proposalId", "kind", "status", "speaker", "condition", "strategy", "mode"]);
const preserved = ["task", "condition", "experimentalCondition", "strategy", "strategyPolicy", "strategyInstruction", "selectedPlan", "currentHuman", "latestAi", "figures", "previousAttention", "turn", "throughTurn"];
const issueCollections = new Set(["subjects", "onIssues", "existingIssues", "issueFacts", "progressJudgments", "issues"]);
const historyCollections = new Set(["attempts", "adjustments", "reobservations", "publicTurns", "recentDialogue", "history"]);
export const INPUT_BUDGET_GUIDE = "入力の一部を容量上限のため省略した。省略は不明であり、ずれがない・解決済み・無関係・命名合意の証拠ではない。断片や参照IDを完全な引用と扱わない。現在の発話への応答を優先し、根拠が足りない判断は確定しない。";

function refs(value: unknown, found = new Set<string>(), omitQuoteTables = false): Set<string> {
  if (typeof value === "string") for (const id of quoteIds(value)) found.add(id);
  else if (Array.isArray(value)) value.forEach(item => refs(item, found, omitQuoteTables));
  else if (object(value)) for (const [key, item] of Object.entries(value)) {
    if (omitQuoteTables && key === "quotes") continue;
    if (quotedId.test(key)) found.add(key);
    refs(item, found, omitQuoteTables);
  }
  return found;
}
function collectQuotes(value: unknown, result: Row = {}): Row {
  if (Array.isArray(value)) value.forEach(item => collectQuotes(item, result));
  else if (object(value)) for (const [key, item] of Object.entries(value)) {
    if (key === "quotes" && object(item)) Object.assign(result, item);
    else collectQuotes(item, result);
  }
  return result;
}
function recordId(value: unknown): string | null {
  if (!object(value)) return null;
  if (typeof value.id === "string") return value.id;
  if (typeof value.issueId === "string") return value.issueId;
  return object(value.issue) && typeof value.issue.id === "string" ? value.issue.id : null;
}
function mark(changes: Changes, path: string, omitted = 0, excerpted = 0) {
  changes.paths.add(path);
  changes.omittedEntries += omitted;
  changes.excerptedValues += excerpted;
}
function excerpt(text: string, chars: number): string {
  const points = Array.from(text);
  if (points.length <= chars) return text;
  const front = Math.ceil(chars * .65), back = chars - front;
  return `${points.slice(0, front).join("")} …[省略]… ${back ? points.slice(-back).join("") : ""}`;
}
function metadata(changes: Changes, mode: InputBudgetReport["mode"], originalChars: number) {
  return { version: "dialogue_input_budget_v1", mode, originalChars, judgmentIncomplete: true,
    omittedEntries: changes.omittedEntries, excerptedValues: changes.excerptedValues,
    changedPaths: [...changes.paths].slice(0, 16), changedPathCount: changes.paths.size, guide: INPUT_BUDGET_GUIDE };
}

/** Only pressure invokes retrieval/omission. Ordinary requests retain their exact original bytes. */
export function fitStructuredInput(input: string | Readonly<Record<string, unknown>>, options: StructuredInputBudget): { state: string; report: InputBudgetReport | null } {
  const state = typeof input === "string" ? input : JSON.stringify(input);
  if (!Number.isSafeInteger(options.maxChars) || options.maxChars < 1024) throw new TypeError("invalid_input_budget");
  if (state.length <= options.maxChars) return { state, report: null };
  let parsed: unknown;
  try { parsed = JSON.parse(state); } catch { parsed = { contextText: state }; }
  const original: Row = object(parsed) ? parsed : { context: parsed };
  const allQuotes = collectQuotes(original);
  const focus = options.focusText ?? "";
  const required = refs(focus);
  const current = new Set<string>();
  for (const key of ["currentHuman", "latestAi"]) {
    refs(original[key], current);
    if (object(original.evidence)) refs(original.evidence[key], current);
  }
  const keepKeys = new Set([...preserved, ...(options.preserveKeys ?? [])]);
  let changes: Changes = { omittedEntries: 0, excerptedValues: 0, paths: new Set() };
  const focused = (id: string) => focus.includes(id) || current.has(id) || required.has(id);
  const fullQuoteText = new Map(Object.entries(allQuotes).flatMap(([id, row]) =>
    object(row) && typeof row.text === "string" && row.text.length > 128 ? [[row.text, id] as const] : []));

  function relevant(value: unknown, path = "", inQuotes = false): unknown {
    if (Array.isArray(value)) {
      const key = path.split(".").at(-1)!;
      const chosen = issueCollections.has(key) ? value.filter(row => {
        const id = recordId(row);
        return !id || focused(id) || object(row) && row.involvedNow === true;
      }) : value;
      if (chosen.length !== value.length) mark(changes, path, value.length - chosen.length);
      return chosen.map((row, index) => relevant(row, `${path}.${index}`, inQuotes));
    }
    if (!object(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      const at = path ? `${path}.${key}` : key;
      // Deduplicate only exact public quotations. The reference continues to resolve in evidence.quotes.
      const duplicate = !inQuotes && ["point", "description", "statement"].includes(key) && typeof item === "string" ? fullQuoteText.get(item) : undefined;
      if (duplicate) { mark(changes, at); return [key, duplicate]; }
      return [key, relevant(item, at, inQuotes || key === "quotes")];
    }));
  }
  function withReferences(value: Row): Row {
    const needed = new Set([...required, ...current, ...refs(value, new Set(), true)]);
    const prune = (item: unknown, path = ""): unknown => {
      if (Array.isArray(item)) return item.map((row, index) => prune(row, `${path}.${index}`));
      if (!object(item)) return item;
      return Object.fromEntries(Object.entries(item).map(([key, child]) => {
        const at = path ? `${path}.${key}` : key;
        if (key !== "quotes" || !object(child)) return [key, prune(child, at)];
        const entries = Object.entries(child).filter(([id]) => needed.has(id));
        if (entries.length !== Object.keys(child).length) mark(changes, at, Object.keys(child).length - entries.length);
        return [key, Object.fromEntries(entries)];
      }));
    };
    const result = prune(value) as Row;
    const existing = collectQuotes(result);
    const missing = [...needed].filter(id => !Object.hasOwn(existing, id));
    if (missing.length) {
      const evidence = object(result.evidence) ? result.evidence : {};
      result.evidence = { ...evidence, quotes: { ...(object(evidence.quotes) ? evidence.quotes : {}),
        ...Object.fromEntries(missing.map(id => [id, allQuotes[id] ?? { id, unavailable: true }])) } };
    }
    return result;
  }
  function finish(value: Row, mode: InputBudgetReport["mode"]) {
    const sent = JSON.stringify({ ...value, inputBudget: metadata(changes, mode, state.length) });
    if (sent.length > options.maxChars) return null;
    const meta = metadata(changes, mode, state.length);
    const { guide: _guide, ...report } = meta;
    return { state: sent, report: { ...report, version: "dialogue_input_budget_v1" as const, judgmentIncomplete: true as const, sentChars: sent.length } };
  }
  const related = withReferences(relevant(original) as Row);
  let done = finish(related, "related");
  if (done) return done;

  function shorten(value: unknown, cap: number, path = "", protect = false): unknown {
    if (typeof value === "string") {
      if (protect || value.length <= cap || identifiers.has(path.split(".").at(-1)!) || quotedId.test(value)) return value;
      mark(changes, path, 0, 1);
      return excerpt(value, cap);
    }
    if (Array.isArray(value)) {
      const key = path.split(".").at(-1)!;
      let chosen = value;
      if (!protect && historyCollections.has(key) && value.length > 4) {
        chosen = value.filter((row, index) => index === 0 || index >= value.length - 3 || focused(recordId(row) ?? "\0"));
        mark(changes, path, value.length - chosen.length);
      }
      return chosen.map((row, index) => shorten(row, cap, `${path}.${index}`, protect));
    }
    if (!object(value)) return value;
    const quote = path.split(".").at(-1)!;
    const protectedQuote = current.has(quote);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      const at = path ? `${path}.${key}` : key;
      const preserve = protect || protectedQuote || !path && keepKeys.has(key);
      if (!preserve && key === "text" && typeof item === "string" && item.length > cap) {
        mark(changes, at, 0, 1);
        return ["anchoredExcerpt", excerpt(item, cap)];
      }
      return [key, shorten(item, cap, at, preserve)];
    }));
  }
  // Records and references remain structured; quoted fragments are explicitly marked as excerpts.
  const relatedChanges = { ...changes, paths: new Set(changes.paths) };
  for (const cap of [1024, 256]) {
    changes = { ...relatedChanges, paths: new Set(relatedChanges.paths) };
    const candidate = withReferences(shorten(related, cap) as Row);
    done = finish(candidate, "excerpts");
    if (done) return done;
  }

  // Last resort: the current exchange, condition, task, selected plan and offered reference IDs.
  // Keep complete durable history outside this projection. Never manufacture a resolved/no-gap answer here.
  changes = { omittedEntries: 0, excerptedValues: 0, paths: new Set() };
  const essential = Object.fromEntries(Object.entries(original).filter(([key]) => keepKeys.has(key)));
  if (!Object.hasOwn(essential, "currentHuman") && object(original.evidence)) essential.currentHuman = original.evidence.currentHuman;
  if (!Object.hasOwn(essential, "latestAi") && object(original.evidence)) essential.latestAi = original.evidence.latestAi;
  if (!essential.currentHuman && Array.isArray(original.publicTurns)) essential.publicTurns = original.publicTurns.slice(-2);
  if (!Object.keys(essential).length && typeof original.contextText === "string") essential.contextText = original.contextText;
  const records: Row[] = [];
  function gather(value: unknown) {
    if (Array.isArray(value)) { value.forEach(gather); return; }
    if (!object(value)) return;
    const id = recordId(value);
    if (id && focused(id) && !quotedId.test(id)) records.push({ id, contextOmitted: true });
    for (const [key, child] of Object.entries(value)) if (key !== "quotes") gather(child);
  }
  gather(related);
  if (records.length) essential.referencedRecords = [...new Map(records.map(row => [row.id, row])).values()];
  mark(changes, "$", Math.max(1, Object.keys(original).filter(key => !Object.hasOwn(essential, key)).length));
  const minimum = withReferences(essential);
  // Reduce only text values, never serialized JSON or ID strings; progressively bound an oversized latest utterance.
  const reduce = (value: unknown, cap: number, path = ""): unknown => {
    if (typeof value === "string") {
      if (identifiers.has(path.split(".").at(-1)!) || quotedId.test(value) || value.length <= cap) return value;
      mark(changes, path, 0, 1); return excerpt(value, cap);
    }
    if (Array.isArray(value)) return value.map((row, i) => reduce(row, cap, `${path}.${i}`));
    if (!object(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      const at = path ? `${path}.${key}` : key;
      if (key === "text" && typeof item === "string" && item.length > cap) {
        mark(changes, at, 0, 1); return ["anchoredExcerpt", excerpt(item, cap)];
      }
      return [key, reduce(item, cap, at)];
    }));
  };
  const minimalChanges = { ...changes, paths: new Set(changes.paths) };
  for (let cap = Math.max(128, Math.floor(options.maxChars / 4)); cap >= 32; cap = Math.floor(cap / 2)) {
    changes = { ...minimalChanges, paths: new Set(minimalChanges.paths) };
    done = finish(reduce(minimum, cap) as Row, "minimal");
    if (done) return done;
  }
  // Pathological numbers of references can themselves exceed the budget. Keep an explicit unavailable-context view.
  // This contains no stale or dangling IDs and cannot be mistaken for evidence of successful grounding.
  const last: Row = { contextUnavailable: true };
  for (const key of ["condition", "experimentalCondition", "strategy", "strategyPolicy", "strategyInstruction", "task"])
    if (typeof original[key] === "string") last[key] = excerpt(original[key] as string, 32);
  const currentText = [...current].map(id => object(allQuotes[id]) ? allQuotes[id].text : "").filter(value => typeof value === "string").join("\n");
  if (currentText) last.currentUtteranceExcerpt = excerpt(currentText, 64);
  mark(changes, "$references", required.size + current.size);
  // A small fixed metadata object makes this path bounded even if path counters grew with a very large history.
  const bounded: Row = { contextUnavailable: true, inputBudget: { version: "dialogue_input_budget_v1", mode: "minimal", judgmentIncomplete: true, guide: INPUT_BUDGET_GUIDE } };
  for (const [key, value] of Object.entries(last)) {
    if (JSON.stringify({ ...bounded, [key]: value }).length <= options.maxChars) bounded[key] = value;
  }
  const fallback = JSON.stringify(bounded);
  return { state: fallback, report: { version: "dialogue_input_budget_v1", mode: "minimal", originalChars: state.length,
    sentChars: fallback.length, omittedEntries: changes.omittedEntries, excerptedValues: changes.excerptedValues,
    changedPaths: [...changes.paths].slice(0, 16), changedPathCount: changes.paths.size, judgmentIncomplete: true } };
}
