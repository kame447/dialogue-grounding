import assert from "node:assert/strict";
import test from "node:test";
import type { ObservationMemo } from "../dialogue-model/runtime/observation/contract.ts";
import type { ApplyTurnOutcome, PartnerClaimInput, PublicTurn, QuestionAnswer, TroubleCandidate, UptakeResult } from "../dialogue-model/runtime/v26/contract.ts";
import {
  applyPartnerClaims, applyQuestionAnswers, applyReobservation, applyTurnOutcome, applyUptake, createV26Memory, validateV26Memory,
} from "../dialogue-model/runtime/v26/memory.ts";

const slots = ["figure-a"];
const observationMemo: ObservationMemo = {
  observedAt: "2026-01-01T00:00:00.000Z",
  figures: [{
    id: "figure-a", region: { x: 0, y: 0, w: 10, h: 10 },
    holistic: [{ construal: "横に広がったかたまり", basis: ["片側に尖りがある"], status: "hypothesis" }],
    analytic: { shapes: [], composition: "ひと続きの輪郭", relations: [] }, unknowns: [], reobservations: [],
    rotation: {
      regions: [{ id: "P1", shapeName: "五角形", areaPercent: 100, at: "中央付近", adjacent: [] }],
      current: { whole: [{ noun: "ハト", posture: "翼を広げている", direction: "横向き", roles: { P1: "胴と翼" } }], parts: {} },
      turned: [90, 180, 270].map(rel => ({ rel: rel as 90 | 180 | 270, whole: [], parts: {} })), wholeAnywhere: true,
    },
  }],
};
const initial = () => createV26Memory({ slots, observationMemo });
const human = (turn: number, text: string): PublicTurn => ({ turn, speaker: "human", text });
const ai = (turn: number, text: string): PublicTurn => ({ turn, speaker: "ai", text });
const claim = (turn: number, quote: string, act: string, aspect: string, name: string | null = null): PartnerClaimInput =>
  ({ turn, speaker: "human", quote, act, aspect, name, targets: slots, answersTurn: null });

function outcome(publicTurns: readonly PublicTurn[], fields: Partial<Parameters<ApplyTurnOutcome>[1]> = {}): Parameters<ApplyTurnOutcome>[1] {
  const last = publicTurns.at(-1)!;
  return { aiTurn: last.turn, publishedText: last.text, publicTurns, executed: [], naming: [], troubles: [], resolvedIssueIds: [],
    proposal: null, proposalRecorded: false, currentFigure: null, statedConstrualIds: [], ...fields };
}

const partnerView = human(1, "私にはペンギンに見えます。ペンギンという名前にしますか？");
const namingClaims = [claim(1, "ペンギンに見えます", "construe", "construal"),
  claim(1, "ペンギンという名前にしますか", "name_propose", "name", "ペンギン")];
const agreedResponse = ai(2, "私はハトに見えていましたが、呼び名はペンギンにしましょう。");
const agreement = { figureId: slots[0], move: "agree", name: "ペンギン", evidenceTurn: 1, mode: "full" } as const;

test("an own construal, the partner's construal and a different joint name coexist", () => {
  const start = initial();
  const heard = applyPartnerClaims(start, namingClaims);
  const result = applyTurnOutcome(heard, outcome([partnerView, agreedResponse], {
    naming: [agreement], statedConstrualIds: [start.own[0].id],
  }));
  assert.equal(result.own[0].noun, "ハト");
  assert.equal(result.own[0].source, "initial_memo");
  assert.equal(result.own[0].publiclyStated, 2);
  assert.equal(result.partner[0].quote, "ペンギンに見えます");
  assert.equal(result.common.names[0].name, "ペンギン");
  assert.equal(result.common.names[0].status, "agreed");
  assert.equal(start.own[0].publiclyStated, null);
  assert.deepEqual(validateV26Memory(JSON.parse(JSON.stringify(result)), slots), result);
});

test("uptake records grounded lenses and replaces the current interpretation only when supported", () => {
  const start = initial();
  const update: UptakeResult["updates"][number] = {
    figureId: slots[0], noun: "ペンギン", description: "短く横に張る", fits: ["横の突起が合う"],
    misfits: ["上の尖りは長い"], relation: "also_fits", triggerTurn: 1,
  };
  const uptake = (updates: UptakeResult["updates"]): UptakeResult => ({ status: "ok", updates, undecidable: [], latencyMs: 1 });
  assert.equal(applyUptake(start, uptake([{ ...update, relation: "does_not_fit", fits: [] }]), 2), start);
  assert.equal(applyUptake(start, uptake([{ ...update, fits: [] }]), 2), start);
  assert.equal(applyUptake(start, uptake([{ ...update, misfits: [] }]), 2), start);
  assert.equal(applyUptake(start, { ...uptake([update]), status: "failed" }, 2), start);
  const reinterpreted = applyUptake(start, uptake([update]), 2);
  assert.deepEqual(reinterpreted.own.map(entry => entry.status), ["current", "partner_lens"]);
  const replaced = applyUptake(start, uptake([{ ...update, relation: "replaces" }]), 2);
  assert.deepEqual(replaced.own.map(entry => [entry.noun, entry.status, entry.updatedTurn]), [["ハト", "previous", 2], ["ペンギン", "current", 2]]);
  assert.deepEqual(validateV26Memory(replaced, slots), replaced);
});

test("reobservation keeps the current noun and adds findings only for the inspected figure", () => {
  const start = initial();
  const result = { issue: { partnerConstrual: null }, figures: [{ figureId: slots[0], supports: ["下辺がつながる"], contradicts: ["中央に切れ目は無い"] }] };
  assert.equal(applyReobservation(start, result, "elsewhere", 2), start);
  assert.equal(applyReobservation(start, { status: "failed" }, slots[0], 2), start);
  const updated = applyReobservation(start, result, slots[0], 2);
  assert.equal(updated.own[0].noun, "ハト");
  assert.equal(updated.own[0].source, "reobservation");
  assert.ok(updated.own[0].fits.includes("下辺がつながる"));
  assert.ok(updated.own[0].misfits.includes("中央に切れ目は無い"));
});

test("an agreed name is withdrawn only after a grounded retraction judgment", () => {
  const agreed = applyTurnOutcome(applyPartnerClaims(initial(), namingClaims), outcome([partnerView, agreedResponse], { naming: [agreement] }));
  const evidence = human(3, "ペンギンという名前は取り消したいです。");
  const newResponse = ai(4, "呼び名をいったん取り下げましょう。");
  const remove = { ...agreement, move: "retract", mode: null } as const;
  const history = [partnerView, agreedResponse, evidence, newResponse];
  const unverified = applyPartnerClaims(agreed, [{ ...claim(3, evidence.text, "name_reject", "name"), verified: false }]);
  assert.deepEqual(unverified.partner, agreed.partner);
  for (const naming of [[remove], [{ ...remove, evidenceTurn: 3 }], [{ ...agreement, move: "may_propose" } as const]]) {
    assert.deepEqual(applyTurnOutcome(unverified, outcome(history, { naming })).common.names, agreed.common.names);
  }
  const grounds = applyPartnerClaims(agreed, [claim(3, evidence.text, "name_reject", "name")]);
  assert.equal(applyTurnOutcome(grounds, outcome(history)).common.names[0].status, "agreed");
  const withdrawn = applyTurnOutcome(grounds, outcome(history, { naming: [{ ...remove, evidenceTurn: 3 }] }));
  assert.equal(withdrawn.common.names[0].status, "withdrawn");
  assert.deepEqual(validateV26Memory(withdrawn, slots), withdrawn);
});

for (const [quote, polarity] of [["はい", "yes"], ["いいえ", "no"]] as const) {
  test(`retains the short answer ${quote} and updates the judged issue with the public quote`, () => {
    const initialTurn = human(1, "つながり方がよく分かりません。");
    const question = ai(2, "端が一点だけで接していますか？");
    const evidence = [{ turn: 1, speaker: "human", quote: initialTurn.text }] as const;
    const trouble: TroubleCandidate = { id: "issue-a", kind: "understanding_difficulty", figures: slots,
      point: "接し方", evidence, issueId: null, judgmentRelevant: true };
    const open = applyTurnOutcome(initial(), outcome([initialTurn, question], { troubles: [trouble],
      executed: [{ source: trouble.id, handling: "repair_now", figures: slots, point: trouble.point, evidence,
        destination: null, name: null, humanLed: false }] }));
    const pair: QuestionAnswer = { id: "question-a", askedBy: "ai", questionTurn: 2, questionQuote: question.text, figures: slots,
      issueId: "issue-a", answer: { turn: 3, quote, polarity }, status: "answered" };
    const answered = applyQuestionAnswers(open, [pair]);
    assert.deepEqual(answered.qa[0].answer, { turn: 3, quote, polarity });
    assert.equal(answered.common.issues[0].state, "open");
    const history = [initialTurn, question, human(3, quote), ai(4, "接し方について理解しました。")];
    const continuation = { ...trouble, id: "continuation", issueId: trouble.id };
    const resolved = applyTurnOutcome(answered, outcome(history, { troubles: [continuation], resolvedIssueIds: [trouble.id] }));
    assert.equal(resolved.common.issues[0].state, "resolved");
    assert.equal(resolved.common.issues[0].tried[0].answered, true);
    assert.deepEqual(resolved.common.issues[0].evidence.at(-1), { turn: 3, speaker: "human", quote });
    assert.deepEqual(validateV26Memory(resolved, slots), resolved);
  });
}

test("a proposed name needs permission and public wording, and an adjacent yes can support agreement", () => {
  const intro = human(1, "呼び名を考えましょう。");
  const proposal = { figure: slots[0], name: "折り羽" };
  const allowed = { figureId: slots[0], move: "may_propose", name: null, evidenceTurn: null, mode: null } as const;
  const question = ai(2, "「折り羽」と呼びますか？");
  const fields = { proposal, proposalRecorded: true, naming: [allowed] };
  assert.equal(applyTurnOutcome(initial(), outcome([intro, ai(2, "考えています。")], fields)).common.names.length, 0);
  assert.equal(applyTurnOutcome(initial(), outcome([intro, question], { ...fields, naming: [] })).common.names.length, 0);
  const proposed = applyTurnOutcome(initial(), outcome([intro, question], fields));
  assert.equal(proposed.common.names[0].status, "proposed_by_ai");
  const accepted = applyQuestionAnswers(proposed, [{ id: "name-question", askedBy: "ai", questionTurn: 2, questionQuote: question.text,
    figures: slots, issueId: null, answer: { turn: 3, quote: "はい", polarity: "yes" }, status: "answered" }]);
  const named = applyTurnOutcome(accepted, outcome([intro, question, human(3, "はい"), ai(4, "折り羽に決まりですね。")], {
    naming: [{ ...agreement, evidenceTurn: 3, name: proposal.name }],
  }));
  assert.equal(named.common.names[0].status, "agreed");
  assert.equal(named.common.names[0].proposalTurn, 2);
});

test("a planned revisit can reopen a held issue using its original public grounds", () => {
  const humanTurn = human(1, "どの端のことか分かりません。");
  const aiTurn = ai(2, "少し考えます。");
  const evidence = [{ turn: 1, speaker: "human", quote: humanTurn.text }] as const;
  const held: TroubleCandidate = { id: "issue-a", kind: "understanding_difficulty", figures: slots,
    point: "どちらの端か", evidence, issueId: null, judgmentRelevant: true };
  const handling = { source: held.id, handling: "hold", figures: slots, point: held.point, evidence,
    destination: null, name: null, humanLed: false } as const;
  const before = applyTurnOutcome(initial(), outcome([humanTurn, aiTurn], { troubles: [held], executed: [handling] }));
  const revisit = { ...held, id: "revisit-a", issueId: held.id, evidence: [], judgmentRelevant: false };
  const history = [humanTurn, aiTurn, human(3, "続けましょう。"), ai(4, "先ほどの端の話に戻りますね。")];
  const after = applyTurnOutcome(before, outcome(history, { troubles: [revisit],
    executed: [{ ...handling, source: revisit.id, evidence: [], handling: "revisit" }] }));
  assert.equal(after.common.issues.length, 1);
  assert.equal(after.common.issues[0].state, "open");
  assert.equal(after.common.issues[0].kind, "understanding_difficulty");
  assert.deepEqual(after.common.issues[0].evidence, evidence);
  assert.deepEqual(after.common.issues[0].tried.map(({ turn, what }) => [turn, what]), [[2, "hold"], [4, "revisit"]]);
});

test("issue history distinguishes human-led holds and carries at the same issue states", () => {
  for (const [handling, state, request, reply] of [
    ["hold", "held", "端の話は少し置いておきませんか？", "では、端の話は少し置きましょう。"],
    ["carry", "carried", "端の話は途中ですが、次の形に進みませんか？", "では、次の形の話に移りましょう。"],
  ] as const) {
    const publicTurns = [human(1, request), ai(2, reply)];
    const evidence = [{ turn: 1, speaker: "human", quote: request }] as const;
    const trouble: TroubleCandidate = { id: "unresolved-end", kind: "unidentified_referent", figures: slots,
      point: "端の位置", evidence, issueId: null, judgmentRelevant: true };
    const destination = handling === "carry" ? { kind: "partner_choice", figureId: null, issueId: null, issuePoint: null } as const : null;
    for (const humanLed of [true, false]) {
      const result = applyTurnOutcome(initial(), outcome(publicTurns, { troubles: [trouble],
        executed: [{ source: trouble.id, handling, figures: slots, point: trouble.point, evidence, destination, name: null, humanLed }] }));
      assert.equal(result.common.issues[0].state, state);
      assert.equal(result.common.issues[0].tried[0].what, humanLed ? `human_led_${handling}` : handling);
      assert.deepEqual(validateV26Memory(JSON.parse(JSON.stringify(result)), slots), result);
    }
  }
});

test("invalid private memory is rejected instead of normalized", () => {
  const valid = initial();
  const own = valid.own[0];
  for (const invalid of [null, { ...valid, version: "jev_private_state_v2" }, { ...valid, geometry: {} },
    { ...valid, own: [{ ...own, figureId: "not-own" }] }, { ...valid, own: [own, { ...own, id: "extra-current" }] },
    { ...valid, qa: [{ id: "incomplete", status: "answered" }] }, { ...valid, partner: Array(1) },
    { ...valid, common: { ...valid.common, names: [{ figureId: slots[0], name: "偽名", status: "agreed", mode: null,
      agreementTurn: null, proposalTurn: 2, residualMismatch: null }] } }]) {
    assert.throws(() => validateV26Memory(invalid, slots), /invalid_v26_memory/);
  }
});

test("an open question may keep an incomplete answer (partial / unknown), but a complete answer closes it (audit F1)", () => {
  const base = initial();
  const question = (polarity: QuestionAnswer["answer"] extends infer A ? A extends { polarity: infer P } ? P : never : never,
    status: QuestionAnswer["status"]): QuestionAnswer => ({ id: "q:2:1", askedBy: "ai", questionTurn: 2, questionQuote: "縁に切れ込みはありますか？",
    figures: [slots[0]], issueId: null, answer: { turn: 3, quote: "よく分かりません。", polarity }, status });
  for (const polarity of ["unknown", "partial"] as const) {
    const memory = { ...base, qa: [question(polarity, "open")] };
    assert.deepEqual(validateV26Memory(JSON.parse(JSON.stringify(memory)), slots), memory);
  }
  for (const polarity of ["yes", "no", "content"] as const) {
    assert.throws(() => validateV26Memory(JSON.parse(JSON.stringify({ ...base, qa: [question(polarity, "open")] })), slots));
  }
});
