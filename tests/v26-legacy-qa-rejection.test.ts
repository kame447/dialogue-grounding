import assert from "node:assert/strict";
import test from "node:test";
import type { LocalFunctionVerdict, LocalVerificationResult, PublicTurn } from "../dialogue-model/runtime/local-grounding/contract.ts";
import { CLAIM_PRUNE_V3, applyReferenceUpdate, createReferenceGraph } from "../dialogue-model/runtime/memory/reference-graph.mjs";
import { SLOTS } from "../dialogue-model/runtime/stimuli/board.mjs";
import { prepareLocalGroundingTurn } from "../dialogue-model/runtime/v2/local-grounding-turn.ts";

const [first, second] = SLOTS;
const question: PublicTurn = { turn: 1, speaker: "ai", text: "端に浅いくぼみはありますか？" };

function prepare(answer: string, act: LocalFunctionVerdict["act"], questionTargets: string[], answerTargets: string[]) {
  const turns: PublicTurn[] = [question, { turn: 2, speaker: "human", text: answer }];
  const initial = createReferenceGraph({ slots: SLOTS.slice(0, 3), memoryPruneVersion: CLAIM_PRUNE_V3 });
  const operations: LocalVerificationResult["operations"] = [{
    kind: "claim", id: "1:q1", issueId: "1:q1", sourceTurn: 1, speaker: "ai", act: "ask", aspect: "question",
    source: "ai_hypothesis", quote: question.text, proposition: "端に浅いくぼみがあるか", name: null,
    targets: questionTargets, respondsTo: null,
  }];
  const graph = applyReferenceUpdate(initial, { expectedRevision: initial.revision, turn: 1, operations },
    { generationSucceeded: true, publicTurns: [question] });
  return prepareLocalGroundingTurn({
    extractor: { async extract() {
      return [{ segmentId: "s1", quote: answer, targets: answerTargets, aspect: "part",
        proposition: "端に浅いくぼみがある", name: null, linkedIssueId: "1:q1", respondsToTurn: 1 }];
    } },
    classifier: { async classify() {
      return [{ segmentId: "s1", act, respondsToClaimId: "1:q1", rawScore: null, answersChecked: "yes" }];
    } },
  }, {
    graph, update: { expectedRevision: graph.revision, turn: 2, operations: [] }, publicTurns: turns,
    ownImage: { mimeType: "image/png", base64: "" }, ownAnchors: [], captureResearch: true,
    directReferenceReplies: true, refinedReplyRules: true, answerFieldRules: true,
    bindDirectQuestionReplies: true, retainLocalQuestionAnswers: true,
  });
}

test("legacy verification rejects a labelled short answer when claim targets disagree or both are empty", async () => {
  for (const [questionTargets, answerTargets] of [[[first], [first, second]], [[], []]]) {
    const result = await prepare("はい、あります。", "agree", questionTargets, answerTargets);
    assert.equal(result.trace.status, "ok");
    assert.deepEqual(result.research?.classifier.verdicts, [
      { segmentId: "s1", act: "agree", respondsToClaimId: "1:q1", answersChecked: "yes" },
    ]);
    assert.deepEqual(result.research?.verification.rejected, [{ segmentId: "s1", reason: "inconsistent_claim_response" }]);
    assert.deepEqual(result.research?.verification.accepted, []);
  }
});

test("legacy verification keeps an informative answer as a new claim but drops its question links", async () => {
  const result = await prepare("端に浅いくぼみが一つあります。", "assert", [first], [first]);
  assert.deepEqual(result.research?.classifier.verdicts, [
    { segmentId: "s1", act: "assert", respondsToClaimId: "1:q1", answersChecked: "yes" },
  ]);
  assert.deepEqual(result.research?.verification, {
    accepted: ["2:local1"], rejected: [],
    diagnostics: [
      { segmentId: "s1", reason: "issue_link_overridden", linkedIssueId: "1:q1", resolvedIssueId: "2:local1" },
      { segmentId: "s1", reason: "antecedent_dropped", respondsToClaimId: "1:q1", resolvedIssueId: "2:local1" },
    ],
  });
  const claim = result.research?.claims[0];
  assert.equal(claim?.respondsTo, null);
  assert.equal(claim?.issueId, "2:local1");
});
