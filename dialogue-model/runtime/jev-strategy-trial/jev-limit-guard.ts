import type { ChoiceQuestion, JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import { JEV_LOCAL_TEST_MODEL } from "../local-grounding/jev-local-test.ts";
import { jevChoiceAnswersValid } from "../decision/jev-choice-response.ts";
import { researchHash } from "../v2/research-profile.ts";

export const JEV_WIRE = Object.freeze({ questions: 128, choices: 256, stateChars: 40_000, bodyBytes: 1_048_576 });

export function jevRequestSize({ state, questions }: JevChoiceInput) {
  const choices = Object.values(questions).map(question => Object.keys(question.criteria).length);
  return {
    stateChars: state.length,
    questions: choices.length,
    maxChoices: Math.max(0, ...choices),
    bodyBytes: Buffer.byteLength(JSON.stringify({ model: JEV_LOCAL_TEST_MODEL, state, questions })),
  };
}

export type JevLimitEvent = Readonly<{
  kind: "limit_exceeded";
  size: ReturnType<typeof jevRequestSize>;
  exceeded: readonly (keyof ReturnType<typeof jevRequestSize>)[];
  choiceFields: readonly string[];
}>;

export function jevLimitEvent(request: JevChoiceInput): JevLimitEvent | null {
  const size = jevRequestSize(request);
  const limits = { stateChars: JEV_WIRE.stateChars, questions: JEV_WIRE.questions, maxChoices: JEV_WIRE.choices, bodyBytes: JEV_WIRE.bodyBytes };
  const exceeded = (Object.keys(limits) as (keyof typeof limits)[]).filter(key => size[key] > limits[key]);
  return exceeded.length ? {
    kind: "limit_exceeded", size, exceeded,
    choiceFields: Object.entries(request.questions).filter(([, question]) => Object.keys(question.criteria).length > JEV_WIRE.choices)
      .map(([field]) => field),
  } : null;
}

export class JevLimitError extends TypeError {
  readonly event: JevLimitEvent;
  constructor(event: JevLimitEvent) {
    super("v34_jev_request_too_large");
    this.event = event;
  }
}

export function assertJevLimits(request: JevChoiceInput) {
  const event = jevLimitEvent(request);
  if (event) throw new JevLimitError(event);
}

export type JevSelectionPort = (request: JevChoiceInput) => Promise<unknown>;

export type JevCallCache = Readonly<{
  get(hash: string): unknown | undefined;
  set(hash: string, answer: unknown): void | Promise<void>;
}>;

export function jevRequestHash(request: JevChoiceInput): string {
  let state: unknown = request.state;
  try { state = JSON.parse(request.state); } catch { /* The choice port also accepts textual state in diagnostic fixtures. */ }
  return researchHash({ model: JEV_LOCAL_TEST_MODEL, state, questions: request.questions });
}

export function classifyTurnError(error: unknown): "deterministic" | "transient" {
  if (error instanceof JevLimitError) return "deterministic";
  const detail = error as { code?: unknown; message?: unknown; error?: unknown; status?: unknown; statusCode?: unknown } | null;
  const status = detail?.status ?? detail?.statusCode;
  if (typeof status === "number" && status >= 500) return "transient";
  const deterministic = /^(?:v34_jev_request_too_large|invalid_options|invalid_state|invalid_v34_trial_(?:state|prior)|invalid_v36_\w*_checkpoint|missing_runtime_waiting_evidence|unassessed_runtime_waiting_issue|invalid_jev_choice_groups|invalid_request|invalid_message|missing_jev_scope_evidence|incomplete_jev_scope)$/u;
  return [detail?.code, detail?.message, detail?.error, error].some(code => typeof code === "string" && deterministic.test(code))
    ? "deterministic" : "transient";
}

export const isDeterministicJevError = (error: unknown) => classifyTurnError(error) === "deterministic";

export type JevAnswer = { type: "choice"; choice: string; probabilities: Record<string, number>; confidence?: number | null };
export type JevAnswers = Record<string, JevAnswer>;

export function checkedJevAnswers(request: JevChoiceInput, answers: unknown): JevAnswers {
  const labels = Object.fromEntries(Object.entries(request.questions).map(([field, question]) => [field, Object.keys(question.criteria)]));
  if (!jevChoiceAnswersValid(answers, labels)) throw new TypeError("invalid_or_incomplete_jev_answers");
  return answers as JevAnswers;
}

export async function selectJevChoices(request: JevChoiceInput, call: JevSelectionPort): Promise<Record<string, string>> {
  assertJevLimits(request);
  const answers = checkedJevAnswers(request, await call(structuredClone(request)));
  return Object.fromEntries(Object.entries(answers).map(([field, answer]) => [field, answer.choice]));
}

type ChoiceScope = (questions: JevChoiceInput["questions"], finalistSummary?: boolean) => string;
type BoundedChoiceOptions = Readonly<{
  scope?: ChoiceScope;
  noneLabel?: string;
  summary?: (label: string, description: string) => string;
}>;

function anchorSummary(description: string) {
  const citations = [...new Set(description.match(/q_\d+_\d+_\d+/gu) ?? [])].join("、");
  const characters = Array.from(description);
  return characters.length <= 768 ? description :
    `${characters.slice(0, 512).join("")} … ${characters.slice(-256).join("")}${citations ? `\n公開根拠ID: ${citations}` : ""}`;
}

/** Stable flat tournaments. Only the final comparison may use anchored descriptions after all finalists saw a full round. */
export async function selectBoundedJevChoice(state: string, field: string, question: ChoiceQuestion,
  call: JevSelectionPort, options: BoundedChoiceOptions = {},
) {
  const original = Object.entries(question.criteria);
  if (!original.length) throw new TypeError("invalid_jev_choice_groups");
  const direct = { state, questions: { [field]: question } };
  const neutral = original.find(([label]) => label === (options.noneLabel ?? "none"));
  const candidateEntries = original.filter(entry => entry !== neutral);
  let rounds = 0;
  let summaryFinalistComparison = false;
  let summaries = false;
  const eliminatedLabels = new Set<string>();
  const build = (entries: readonly [string, string][]) => {
    const questions = { [field]: { ...question, criteria: Object.fromEntries(entries) } };
    return { state: options.scope?.(questions, summaries) ?? state, questions };
  };
  const send = async (request: JevChoiceInput) => {
    assertJevLimits(request);
    return checkedJevAnswers(request, await call(structuredClone(request)))[field];
  };
  const withNeutral = (entries: readonly [string, string][]) => neutral ?
    original.filter(entry => entry === neutral || entries.includes(entry)) : entries;
  const result = (answer: JevAnswer) => ({ ...answer, confidence: answer.confidence ?? null, rounds, summaryFinalistComparison, eliminatedLabels: [...eliminatedLabels],
    probabilities: Object.fromEntries(original.map(([label]) => [label, answer.probabilities[label] ?? 0])) });
  if (!jevLimitEvent(direct)) {
    rounds = 1;
    return result(await send(direct));
  }

  let candidates = candidateEntries;
  // A supplied scope sees the original criteria so it can always materialize their referenced evidence.
  const requestFor = (entries: readonly [string, string][]) => {
    const request = build(entries);
    if (summaries) request.questions[field] = { ...question, criteria: Object.fromEntries(entries.map(([label, description]) =>
      [label, (options.summary ?? ((_label, text) => anchorSummary(text)))(label, description)])) };
    return request;
  };
  for (;;) {
    rounds++;
    const final = requestFor(withNeutral(candidates));
    if (!jevLimitEvent(final)) return result(await send(final));
    if (!candidates.length) return result(await send(final));

    const groups: { candidates: [string, string][]; request: JevChoiceInput }[] = [];
    for (let offset = 0; offset < candidates.length;) {
      const first = candidates[offset];
      let entries = [first];
      let request = requestFor(withNeutral(entries));
      if (jevLimitEvent(request)) {
        // The neutral label may be the difference between a legal singleton and an oversized pair.
        assertJevLimits(build([first]));
        if (summaries) assertJevLimits(request);
        const originalRequest = request;
        summaries = true;
        request = requestFor(withNeutral(entries));
        summaries = false;
        if (jevLimitEvent(request)) assertJevLimits(originalRequest);
        summaryFinalistComparison = true;
      }
      offset++;
      while (offset < candidates.length && entries.length < JEV_WIRE.choices - Number(Boolean(neutral))) {
        const next = [...entries, candidates[offset]];
        const expanded = requestFor(withNeutral(next));
        if (jevLimitEvent(expanded)) break;
        entries = next;
        request = expanded;
        offset++;
      }
      groups.push({ candidates: entries, request });
    }
    const winners: [string, string][] = [];
    let lastNeutral: JevAnswer | undefined;
    for (const group of groups) {
      const answer = await send(group.request);
      for (const entry of group.candidates) {
        if (entry[0] === answer.choice) winners.push(entry);
        else eliminatedLabels.add(entry[0]);
      }
      if (answer.choice === neutral?.[0]) lastNeutral = answer;
    }
    if (!winners.length && lastNeutral) return result(lastNeutral);
    if (winners.length >= candidates.length) {
      if (summaries) throw new JevLimitError(jevLimitEvent(final)!);
      // Two full singleton criteria can each fit while their shared envelope cannot fit.
      // A round of compact finalist descriptions must replace that non-shrinking round.
      summaries = true;
      summaryFinalistComparison = true;
    }
    candidates = winners;
  }
}

/** Batch independent fields without losing any. A field whose scoped singleton still exceeds the wire uses a tournament. */
export async function boundedJevAnswers(request: JevChoiceInput, call: JevSelectionPort, scope?: ChoiceScope) {
  const answers: JevAnswers = {};
  const eliminatedLabels: Record<string, string[]> = {};
  let pageCount = 0;
  let summaryFinalistComparison = false;
  const send = async (part: JevChoiceInput) => {
    assertJevLimits(part);
    const answer = checkedJevAnswers(part, await call(structuredClone(part)));
    pageCount++;
    return answer;
  };
  const questions = Object.entries(request.questions);
  if (!questions.length) return { answers, pageCount, eliminatedLabels, summaryFinalistComparison };
  if (!jevLimitEvent(request)) return { answers: await send(request), pageCount, eliminatedLabels, summaryFinalistComparison };

  const build = (entries: typeof questions) => {
    const questions = Object.fromEntries(entries);
    return { questions, state: scope?.(questions) ?? request.state };
  };
  for (let first = 0; first < questions.length;) {
    const [field, question] = questions[first];
    let next = first + 1;
    let page = build(questions.slice(first, next));
    if (jevLimitEvent(page)) {
      const { eliminatedLabels: eliminated, summaryFinalistComparison: summarized, rounds: _rounds, ...answer } =
        await selectBoundedJevChoice(page.state, field, question, send, { scope });
      answers[field] = answer;
      if (eliminated.length) eliminatedLabels[field] = eliminated;
      summaryFinalistComparison ||= summarized;
    } else {
      while (next < questions.length && next - first < JEV_WIRE.questions) {
        const enlarged = build(questions.slice(first, next + 1));
        if (jevLimitEvent(enlarged)) break;
        page = enlarged;
        next++;
      }
      Object.assign(answers, await send(page));
    }
    first = next;
  }
  return { answers: checkedJevAnswers(request, answers), pageCount, eliminatedLabels, summaryFinalistComparison };
}

type SelectionGroup = Readonly<{ id: string; description: string; choices: ChoiceQuestion["criteria"] }>;
const choice = (instructions: string, criteria: ChoiceQuestion["criteria"]): ChoiceQuestion => ({ type: "choice", instructions, criteria });

/**
 * Products are grouped by their first operand (e.g. proposal or positive quote).
 * Stage one selects that operand, stage two its acceptance quote/mode or negative quote.
 * For an oversized operand, evaluate every bounded subgroup then compare their winners.
 */
export async function selectGroupedJevChoice(
  state: string, instructions: string, groups: readonly SelectionGroup[], call: JevSelectionPort,
) {
  if (!groups.length || new Set(groups.map(group => group.id)).size !== groups.length || groups.some(group => !Object.keys(group.choices).length))
    throw new TypeError("invalid_jev_choice_groups");
  let summaryFinalistComparison = false;
  const choose = async (prompt: string, candidates: readonly [string, string][]): Promise<string> => {
    const answer = await selectBoundedJevChoice(state, "selection", choice(prompt, Object.fromEntries(candidates)), call);
    summaryFinalistComparison ||= answer.summaryFinalistComparison;
    return answer.choice;
  };
  const mapped = groups.flatMap((group, index) => Object.entries(group.choices).map(([id, description], offset) => ({
    label: `g${index}_c${offset}`, groupId: group.id, id, description: `${group.description}\n${description}`,
  })));
  const all = mapped.map(({ label, description }): [string, string] => [label, description]);
  const direct = { state, questions: { selection: choice(instructions, Object.fromEntries(all)) } };
  if (!jevLimitEvent(direct)) {
    const selected = (await selectJevChoices(direct, call)).selection;
    const { groupId, id } = mapped.find(({ label }) => label === selected)!;
    return { groupId, choiceId: id };
  }
  const groupLabel = await choose(`${instructions}\n最初に該当する起点を選んでください。`,
    groups.map((group, index) => [`g${index}`, group.description]));
  const group = groups[Number(groupLabel.slice(1))];
  const groupChoices = mapped.filter(candidate => candidate.groupId === group.id);
  const groupTooLong = group.description.length > 10_000;
  const groupAnchor = groupTooLong ? anchorSummary(group.description) : group.description;
  const selected = await choose(`${instructions}\n起点: ${groupAnchor}\nこの起点に対応する選択肢を選んでください。`,
    groupChoices.map(({ label, id, description }) => [label, groupTooLong ? group.choices[id] : description]));
  return { groupId: group.id, choiceId: groupChoices.find(candidate => candidate.label === selected)!.id,
    ...(Boolean(summaryFinalistComparison) ? { summaryFinalistComparison: true as const } : {}) };
}
