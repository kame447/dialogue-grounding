import type { ChoiceQuestion, JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import { JEV_LOCAL_TEST_MODEL } from "../local-grounding/jev-local-test.ts";
import { jevChoiceAnswersValid } from "../decision/jev-choice-response.ts";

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

export async function selectJevChoices(request: JevChoiceInput, call: JevSelectionPort): Promise<Record<string, string>> {
  assertJevLimits(request);
  const labels = Object.fromEntries(Object.entries(request.questions).map(([field, question]) => [field, Object.keys(question.criteria)]));
  const answers = await call(structuredClone(request));
  if (!jevChoiceAnswersValid(answers, labels)) throw new TypeError("invalid_or_incomplete_jev_answers");
  return Object.fromEntries(Object.entries(answers as Record<string, { choice: string }>).map(([field, answer]) => [field, answer.choice]));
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
  const choose = async (prompt: string, candidates: readonly [string, string][]): Promise<string> => {
    const request = (subset: readonly [string, string][]): JevChoiceInput => ({
      state, questions: { selection: choice(prompt, Object.fromEntries(subset)) },
    });
    if (!jevLimitEvent(request(candidates))) return (await selectJevChoices(request(candidates), call)).selection;
    if (candidates.length <= 1) assertJevLimits(request(candidates));
    // Keep the meaning of every candidate visible. Each subgroup winner competes in the next round.
    const stride = Math.min(JEV_WIRE.choices, Math.ceil(candidates.length / 2));
    const winners: [string, string][] = [];
    for (let index = 0; index < candidates.length; index += stride) {
      const subset = candidates.slice(index, index + stride);
      const winner = await choose(prompt, subset);
      winners.push(subset.find(([id]) => id === winner)!);
    }
    return choose(prompt, winners);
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
  const selected = await choose(`${instructions}\n起点: ${group.description}\nこの起点に対応する選択肢を選んでください。`,
    groupChoices.map(({ label, description }) => [label, description]));
  return { groupId: group.id, choiceId: groupChoices.find(candidate => candidate.label === selected)!.id };
}
