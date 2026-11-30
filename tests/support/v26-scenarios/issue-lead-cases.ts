import assert from "node:assert/strict";
import type { ExecutedHandling, HumanRequest, RefusalReplacement, V26Plan } from "../../../dialogue-model/runtime/v26/contract.ts";
import { claim, generation, slots } from "./fixtures.ts";
import type { Scenario, ScriptedClaim, ScriptedIssueLead, ScriptedTurn } from "./fixtures.ts";

type Action = ExecutedHandling["handling"];
type ExpectedIssue = Readonly<{
  decision: ScriptedIssueLead;
  signal: "difficulty" | "mismatch";
  repair: Action;
  humanLed: boolean;
}>;
export type IssueLeadCase = Readonly<{
  scenario: Scenario;
  issues: readonly ExpectedIssue[];
  destinationFigure: string | null;
  repairDropsDestination: boolean;
}>;

const [a, b, c] = slots;

function issue(quote: string, figure: string, options: {
  handling: Action; ifRefused: RefusalReplacement; repair: Action; request?: HumanRequest; humanLed?: true; mismatch?: true;
}): ExpectedIssue {
  const { handling, ifRefused, repair, request = null, humanLed = false, mismatch = false } = options;
  return {
    decision: { quote, figures: [figure], kind: mismatch ? "explicit_mismatch" : "understanding_difficulty", handling, ifRefused, humanRequest: request },
    signal: mismatch ? "mismatch" : "difficulty", repair, humanLed,
  };
}

function scene(id: string, issues: readonly ExpectedIssue[], options: {
  partnerMove?: string; humanLead?: V26Plan["humanLead"]; destinationFigure?: string;
  repairDropsDestination?: true; claims?: readonly ScriptedClaim[];
  naming?: NonNullable<ScriptedTurn["plan"]>["naming"]; check?: ScriptedTurn["check"];
  reply: string;
}): IssueLeadCase {
  const { partnerMove, humanLead, destinationFigure, naming, check } = options;
  const points = issues.map(issue => issue.decision);
  const script: ScriptedTurn = {
    human: [...points.map(item => item.quote), ...(partnerMove ? [partnerMove] : [])],
    claims: [...(options.claims ?? points.map(item => claim(item.quote, "part", [...item.figures], "assert"))),
      ...(partnerMove ? [claim(partnerMove, "progress", destinationFigure ? [destinationFigure] : [], "assert")] : [])],
    humanSignals: [...issues.map(issue => issue.signal), ...(partnerMove ? ["none" as const] : [])],
    plan: { issueLeads: points, humanLead, destinationFigure, naming },
    generated: generation(options.reply), check,
  };
  return { scenario: { id, turns: [script] }, issues, destinationFigure: destinationFigure ?? null,
    repairDropsDestination: options.repairDropsDestination ?? false };
}

const holdAt = (turn: number): HumanRequest => ({ kind: "hold", turn });
const moveAt = (turn: number): HumanRequest => ({ kind: "move_on", turn });
const practicalName = "重ね台";
const practicalProposal = `継ぎ目の見え方は違いますが、「${practicalName}」と呼びましょう。`;

export const issueLeadCases: readonly IssueLeadCase[] = [
  scene("two-points-on-one-figure", [
    issue("折れ目の位置がまだ分かりません。", a, {
      handling: "hold", ifRefused: "consult", repair: "hold", request: holdAt(3), humanLed: true,
    }),
    issue("先がどの部品に接しているのかも分かりません。", a, {
      handling: "hold", ifRefused: "repair_now", repair: "repair_now",
    }),
  ], { partnerMove: "折れ目の位置だけ、いったん置いてください。", humanLead: "hold", reply: "折れ目の話はいったん置きましょう。" }),
  scene("points-on-different-figures", [
    issue("細い帯の先がどの位置か分かりません。", a, {
      handling: "hold", ifRefused: "repair_now", repair: "hold", request: holdAt(3), humanLed: true,
    }),
    issue("角が向き合う形の、隙間の広さが分かりません。", b, {
      handling: "hold", ifRefused: "consult", repair: "consult",
    }),
  ], { partnerMove: "帯の先の位置だけはあとにしてください。", humanLead: "hold", reply: "帯の先の話はあとにしますね。" }),
  scene("human-carry-keeps-destination-after-ai-carry-is-refused", [
    issue("帯が斜めに出る位置が分かりません。", a, {
      handling: "carry", ifRefused: "consult", repair: "carry", request: moveAt(4), humanLed: true,
    }),
    issue("向き合う二つの角の大きさが分かりません。", b, {
      handling: "hold", ifRefused: "repair_now", repair: "repair_now",
    }),
    issue("帯の反対側の幅が分かりません。", a, {
      handling: "carry", ifRefused: "consult", repair: "consult",
    }),
  ], { partnerMove: "帯の出る位置の話はここまでにして、三角が台につく形へ移りましょう。", humanLead: "move_on", destinationFigure: c,
    reply: "では、三角が台につく形に移りましょう。" }),
  scene("wide-partner-move-covers-two-of-three-points", [
    issue("帯の形の細い辺が分かりません。", a, {
      handling: "carry", ifRefused: "repair_now", repair: "carry", request: moveAt(4), humanLed: true,
    }),
    issue("角が向き合う形のつながりが分かりません。", b, {
      handling: "carry", ifRefused: "consult", repair: "carry", request: moveAt(4), humanLed: true,
    }),
    issue("台の形の厚さが分かりません。", c, {
      handling: "hold", ifRefused: "repair_now", repair: "repair_now",
    }),
  ], { partnerMove: "帯の形と角が向き合う形の論点は、まとめてあとにして、台の形に移りましょう。", humanLead: "move_on", destinationFigure: c,
    reply: "台の形の話に移りましょう。" }),
  scene("without-a-request-repair-drops-the-only-carry-destination", [
    issue("帯の端の折れ方が分かりません。", a, { handling: "carry", ifRefused: "repair_now", repair: "repair_now" }),
  ], { destinationFigure: b, repairDropsDestination: true, reply: "まだ折れ方が気になっています。" }),
  scene("ordinary-progress-with-no-trouble", [], {
    partnerMove: "もう一つ、角が向き合う形も比べましょう。", humanLead: "move_on", reply: "角が向き合う形も比べましょう。",
  }),
  scene("practical-agreement-is-common", [
    issue(practicalProposal, c, { handling: "practical", ifRefused: "consult", repair: "practical", request: holdAt(2), mismatch: true }),
  ], { partnerMove: "見え方の違いは置いて、先に呼び名を決めましょう。", humanLead: "hold",
    claims: [claim(practicalProposal, "name", [c], "name_propose", { name: practicalName })],
    naming: { figureId: c, move: "agree", name: practicalName, mode: "practical" },
    reply: `見え方に違いはありますが、「${practicalName}」で進めましょう。`,
    check(turn) {
      assert.ok(turn.status === "published");
      const entry = turn.memory.common.names.find(name => name.figureId === c);
      assert.equal(entry?.mode, "practical");
      assert.equal(entry.residualMismatch, practicalProposal);
      assert.deepEqual(turn.ledger?.[c], { status: "agreed", name: practicalName });
    },
  }),
  scene("ambiguous-partner-speech-with-none-for-the-point", [
    issue("帯と三角のつながりはまだ分かりません。", a, { handling: "hold", ifRefused: "consult", repair: "consult" }),
  ], { partnerMove: "あとにする感じですかね。", humanLead: "hold", reply: "つながりについて、もう少し見比べましょう。" }),
];
