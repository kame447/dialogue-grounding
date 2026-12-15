import type { ChoiceQuestion, JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import { JEV_LOCAL_TEST_MODEL } from "../local-grounding/jev-local-test.ts";
import { jevChoiceAnswersValid } from "../decision/jev-choice-response.ts";
import { researchHash } from "../v2/research-profile.ts";
import { fitStructuredInput, INPUT_BUDGET_GUIDE } from "./input-budget.ts";
import type { InputBudgetReport } from "./input-budget.ts";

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

export type JevInputDegradation = InputBudgetReport & Readonly<{ questionFields?: readonly string[] }>;

/** Metadata only: no omitted dialogue text is copied to research traces. */
export function jevInputDegradation(request: JevChoiceInput): JevInputDegradation | null {
  try {
    const meta = JSON.parse(request.state).inputBudget;
    return meta?.version === "dialogue_input_budget_v1" && meta.judgmentIncomplete === true
      ? { ...meta, guide: undefined, sentChars: request.state.length } : null;
  } catch { return null; }
}

export type JevInputBudgetTrace = Readonly<{
  stage: 'prestage' | 'triage' | 'plan' | 'plan_details';
  requestHash: string;
  version: InputBudgetReport['version'];
  mode: InputBudgetReport['mode'];
  originalChars: number;
  sentChars: number;
  omittedEntries: number;
  excerptedValues: number;
  changedPathCount: number;
  questionFieldCount: number;
  judgmentIncomplete: true;
}>;

/** Closed, content-free telemetry for the actual bounded request, including replayed cached calls. */
export function jevInputBudgetTrace(request: JevChoiceInput,
  stage: 'prestage' | 'plan' | 'plan_details'): JevInputBudgetTrace | null {
  const report = jevInputDegradation(request);
  if (!report || !['related', 'excerpts', 'minimal'].includes(report.mode) ||
      ![report.originalChars, report.sentChars, report.omittedEntries, report.excerptedValues, report.changedPathCount]
        .every(value => Number.isSafeInteger(value) && value >= 0)) return null;
  return {
    stage: stage === 'prestage' && Object.keys(request.questions).every(key => key.startsWith('triage_')) ? 'triage' : stage,
    requestHash: jevRequestHash(request), version: report.version, mode: report.mode,
    originalChars: report.originalChars, sentChars: request.state.length,
    omittedEntries: report.omittedEntries, excerptedValues: report.excerptedValues, changedPathCount: report.changedPathCount,
    questionFieldCount: Array.isArray(report.questionFields) ? report.questionFields.length : 0,
    judgmentIncomplete: true,
  };
}

/** Final send fallback. Called after scope selection and pagination, never to mutate stored memory. */
export function fitJevRequest(request: JevChoiceInput, allowQuestionExcerpts = true): {
  request: JevChoiceInput; degradation: JevInputDegradation | null;
} {
  if (!jevLimitEvent(request)) return { request, degradation: jevInputDegradation(request) };
  let questions = request.questions;
  const questionFields: string[] = [];
  const envelope = () => jevRequestSize({ state: "", questions }).bodyBytes;
  // A single description/instruction can itself exceed 1 MiB. Labels and their complete coverage remain unchanged.
  if (allowQuestionExcerpts && envelope() > JEV_WIRE.bodyBytes - 64_000) {
    questions = Object.fromEntries(Object.entries(questions).map(([field, question]) => {
      questionFields.push(field);
      return [field, { ...question, instructions: anchorSummary(question.instructions),
        criteria: Object.fromEntries(Object.entries(question.criteria).map(([label, text]) => [label, anchorSummary(text)])) }];
    }));
  }
  // Six bytes per UTF-16 unit covers JSON escaping as well as non-ASCII text.
  const maxChars = Math.max(1024, Math.min(JEV_WIRE.stateChars - (questionFields.length ? 2_000 : 0),
    Math.floor((JEV_WIRE.bodyBytes - envelope()) / 6)));
  const fitted = fitStructuredInput(request.state, { maxChars, focusText: JSON.stringify(questions) });
  let state = fitted.state;
  let degradation: JevInputDegradation | null = fitted.report ?? jevInputDegradation({ state, questions });
  if (questionFields.length) {
    let value: Record<string, unknown>;
    try { const parsed = JSON.parse(state); value = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { context: parsed }; }
    catch { value = { contextText: state }; }
    degradation = { version: "dialogue_input_budget_v1", mode: "excerpts", originalChars: request.state.length,
      sentChars: 0, omittedEntries: 0, excerptedValues: questionFields.length, changedPaths: [], changedPathCount: 0,
      ...degradation, judgmentIncomplete: true, questionFields };
    state = JSON.stringify({ ...value, inputBudget: { ...degradation, guide: INPUT_BUDGET_GUIDE } });
    degradation = { ...degradation, sentChars: state.length };
  }
  return { request: { state, questions }, degradation };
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
  const answers = jevLimitEvent(request)
    ? (await boundedJevAnswers(request, call)).answers
    : checkedJevAnswers(request, await call(structuredClone(request)));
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
  const inputDegradations: JevInputDegradation[] = [];
  const build = (entries: readonly [string, string][]) => {
    const questions = { [field]: { ...question, criteria: Object.fromEntries(entries) } };
    return { state: options.scope?.(questions, summaries) ?? state, questions };
  };
  const send = async (request: JevChoiceInput) => {
    const fitted = fitJevRequest(request);
    assertJevLimits(fitted.request);
    if (fitted.degradation) inputDegradations.push(fitted.degradation);
    return checkedJevAnswers(fitted.request, await call(structuredClone(fitted.request)))[field];
  };
  const withNeutral = (entries: readonly [string, string][]) => neutral ?
    original.filter(entry => entry === neutral || entries.includes(entry)) : entries;
  const result = (answer: JevAnswer) => ({ ...answer, confidence: answer.confidence ?? null, rounds, summaryFinalistComparison, eliminatedLabels: [...eliminatedLabels],
    ...(inputDegradations.length && { inputDegradations }),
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
    // Only a scoped state that still exceeds the limit is degraded. Normal full comparisons stay intact.
    return (request.state.length > JEV_WIRE.stateChars && entries.length <= 1 + Number(Boolean(neutral))) || summaries
      ? fitJevRequest(request, summaries).request : request;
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
        // An oversized singleton cannot be paged further. Keep its labels and send a marked, bounded view.
        const fitted = fitJevRequest(request);
        request = fitted.request;
        assertJevLimits(request);
        summaryFinalistComparison ||= Boolean(fitted.degradation?.questionFields?.length);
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
      if (summaries) return result(await send(final));
      // Two full singleton criteria can each fit while their shared envelope cannot fit.
      // A round of compact finalist descriptions must replace that non-shrinking round.
      summaries = true;
      summaryFinalistComparison = true;
    }
    candidates = winners;
  }
}

/** Batch independent fields without losing any. A field whose scoped singleton still exceeds the wire uses a tournament. */
export async function boundedJevAnswers(request: JevChoiceInput, call: JevSelectionPort, scope?: ChoiceScope): Promise<{
  answers: JevAnswers; pageCount: number; eliminatedLabels: Record<string, string[]>; summaryFinalistComparison: boolean;
  inputDegradations?: readonly JevInputDegradation[];
}> {
  const answers: JevAnswers = {};
  const eliminatedLabels: Record<string, string[]> = {};
  let pageCount = 0;
  let summaryFinalistComparison = false;
  const inputDegradations: JevInputDegradation[] = [];
  const send = async (part: JevChoiceInput) => {
    const fitted = fitJevRequest(part);
    assertJevLimits(fitted.request);
    const answer = checkedJevAnswers(fitted.request, await call(structuredClone(fitted.request)));
    if (fitted.degradation) inputDegradations.push(fitted.degradation);
    pageCount++;
    return answer;
  };
  const questions = Object.entries(request.questions);
  if (!questions.length) return { answers, pageCount, eliminatedLabels, summaryFinalistComparison };
  if (!jevLimitEvent(request)) return { answers: await send(request), pageCount, eliminatedLabels, summaryFinalistComparison };

  const build = (entries: typeof questions) => {
    const questions = Object.fromEntries(entries);
    const page = { questions, state: scope?.(questions) ?? request.state };
    return !scope && page.state.length > JEV_WIRE.stateChars ? fitJevRequest(page, false).request : page;
  };
  for (let first = 0; first < questions.length;) {
    const [field, question] = questions[first];
    let next = first + 1;
    let page = build(questions.slice(first, next));
    if (jevLimitEvent(page)) {
      const { eliminatedLabels: eliminated, summaryFinalistComparison: summarized, rounds: _rounds, inputDegradations: _degradations, ...answer } =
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
  return { answers: checkedJevAnswers(request, answers), pageCount, eliminatedLabels, summaryFinalistComparison,
    ...(inputDegradations.length && { inputDegradations }) };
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
