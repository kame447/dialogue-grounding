import { claim, generation, slots } from "./fixtures.ts";
import type { Scenario, ScriptedIssueLead } from "./fixtures.ts";

// All utterances in these fixtures were written for offline replay.
const [a, b] = slots;
const partProblem = "枝の先のへこみがどうなっているか分かりません。";
const partQuestion = "枝の先には小さなへこみがありますか？";
const partRepair = {
  kind: "understanding_difficulty", figures: [a], quote: partProblem,
  handling: "repair_now", ifRefused: "repair_now", humanRequest: null,
} satisfies ScriptedIssueLead;

const orientation = "こちらでは細い枝が右向きに見えます。";
const denial = "細い枝が右を向いているという点は違います。";

export const descriptionDenial = {
  problem: partProblem,
  question: partQuestion,
  denial,
  scenario: {
    id: "f1-denial-of-description-beside-a-repair-question",
    turns: [
      {
        human: [partProblem],
        claims: [claim(partProblem, "part", [a], "assert")],
        humanSignals: ["difficulty"],
        plan: { issueLeads: [partRepair] },
        generated: generation(orientation + partQuestion),
        aiClaims: [claim(orientation, "orientation", [a], "assert"), claim(partQuestion, "part", [a], "ask")],
      },
      {
        human: [denial],
        claims: [claim(denial, "orientation", [a], "deny",
          { answersPreviousAi: true, antecedentProposition: orientation, answersChecked: "no" })],
        generated: generation("枝の向きの見え方を見直します。"),
      },
    ],
  } satisfies Scenario,
};

const contourProblem = "もう一方の輪郭の角がいくつあるか分かりません。";
const contourQuestion = "台形に似た方の輪郭には角が四つありますか？";
const partAnswer = "枝の先には小さなへこみがあります。";

export const twoRepairQuestions = {
  questions: [partQuestion, contourQuestion],
  problems: [partProblem, contourProblem],
  answer: partAnswer,
  scenario: {
    id: "f3-one-answer-to-two-repair-questions",
    turns: [
      {
        human: [partProblem, contourProblem],
        claims: [claim(partProblem, "part", [a], "assert"), claim(contourProblem, "contour", [b], "assert")],
        humanSignals: ["difficulty", "difficulty"],
        plan: { issueLeads: [partRepair, { ...partRepair, figures: [b], quote: contourProblem }] },
        generated: generation(partQuestion + contourQuestion),
        aiClaims: [claim(partQuestion, "part", [a], "ask"), claim(contourQuestion, "contour", [b], "ask")],
      },
      {
        human: [partAnswer],
        claims: [claim(partAnswer, "part", [a], "assert",
          { answersPreviousAi: true, antecedentProposition: partQuestion, answersChecked: "yes" })],
        generated: generation("枝の先のへこみについて分かりました。"),
      },
    ],
  } satisfies Scenario,
};
