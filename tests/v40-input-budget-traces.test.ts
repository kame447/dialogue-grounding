import assert from 'node:assert/strict';
import test from 'node:test';
import { createV36TurnRuntime, createV39TurnRuntime } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { resolveV39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import { V39_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import { assertJevLimits, jevRequestHash, jevInputBudgetTrace } from '../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import type { JevChoiceInput } from '../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';
import { validateObservationMemo } from '../dialogue-model/runtime/observation/observe.ts';
import { anchors, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';

const own = { ownAnchors: anchors, ownImage };
const profile = profileFor(own);
const resolved = resolveV39({ profile, modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra',
  jevModelId: 'typesafe/jev-1.14-20261014' }, rotationMode: 'relative_0' });
const memo = structuredClone(observationMemo);
for (const [f, figure] of memo.figures.entries()) {
  figure.holistic = Array.from({ length: 8 }, (_, h) => ({ construal: `候補${f}-${h}`, status: 'hypothesis' as const,
    basis: Array.from({ length: 8 }, (_, b) => `独立した観察${f}-${h}-${b}:` + 'ここに角のつながりが見える。'.repeat(16)) }));
}
const memoBytes = JSON.stringify(memo);
assert.ok(memoBytes.length > 40_000 && memoBytes.length < 128_000);

test('budget telemetry is limited to numeric counts, fixed words, stage and request hash', () => {
  const request = { state: JSON.stringify({ inputBudget: { version: 'dialogue_input_budget_v1', mode: 'minimal',
    originalChars: 90_000, sentChars: 1, omittedEntries: 4, excerptedValues: 3, changedPathCount: 6,
    changedPaths: ['DO_NOT_LOG_THIS_TEXT'], questionFields: ['DO_NOT_LOG_THIS_FIELD'], guide: 'DO_NOT_LOG_GUIDE',
    unexpected: 'DO_NOT_LOG_EXTRA', judgmentIncomplete: true } }),
    questions: { triage_o1: { type: 'choice' as const, instructions: '判断', criteria: { unknown: '未確定' } } } };
  const trace = jevInputBudgetTrace(request, 'prestage');
  assert.ok(trace);
  assert.equal(trace.stage, 'triage');
  assert.equal(trace.sentChars, request.state.length);
  assert.equal(trace.requestHash, jevRequestHash(request));
  assert.equal(trace.questionFieldCount, 1);
  assert.doesNotMatch(JSON.stringify(trace), /DO_NOT_LOG|instructions|criteria|guide|changedPaths|unexpected/);
  assert.equal(jevInputBudgetTrace({ ...request, state: '{}' }, 'plan'), null);
});

for (const candidate of [false, true]) test((candidate ? 'v39' : 'v36') + ' records actual bounded inputs through warm retry and cold cached replay',
  { timeout: 15000 }, async () => {
    const events: V26Event[] = [{ seq: 1, id: 'event-1', speaker: 'ai', text: 'どれから話そう？', nonReferential: true },
      { seq: 2, id: 'event-2', speaker: 'human', text: 'この図形には角が二つ見えるけど、そちらではどう？' }];
    const traces: any[] = [], requests: { hash: string; stage: string; stateChars: number; originalChars: number }[] = [];
    let failGeneration = true, checkpoint: any;
    const jev = async (request: JevChoiceInput, stage: string) => {
      assertJevLimits(request);
      const state = JSON.parse(request.state);
      if (state.inputBudget) requests.push({ hash: jevRequestHash(request), stage, stateChars: request.state.length,
        originalChars: state.inputBudget.originalChars });
      return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
        const labels = Object.keys(question.criteria), selected = labels[0];
        return [field, { type: 'choice', choice: selected, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === selected)])) }];
      }));
    };
    const common = {
      strategy: 'repair-first' as const, own, timeouts: { localMs: 1000, decisionMs: 1000, generationMs: 1000, observationMs: 1000 },
      observer: { async observeAll() { return structuredClone(memo); }, async reobserve() { assert.fail('unexpected reobservation'); } },
      async onPersistInFlight(saved: unknown) { checkpoint = structuredClone(saved); },
      onJevTurnTrace(trace: object) { traces.push(structuredClone(trace)); },
      client: { async complete(messages: readonly any[], options: { phase?: string }) {
        if (options.phase === 'generation') {
          if (failGeneration) throw Error('request_failed');
          return { text: 'こちらでは角が二つに見える。' };
        }
        const text = String(messages.at(-1).content);
        return { text: JSON.stringify({ units: [{ start: 0, end: text.length, text }] }) };
      } },
    };
    const make = () => candidate ? createV39TurnRuntime({ ...common, onV39Turn() {}, v39: {
      participantDialogueProfile: V39_PARTICIPANT_PROFILE, resolved, jev,
      runLogicalExtraction: (_phase, run) => run(),
      async sendOnce(messages) {
        const text = JSON.parse(messages[1].content).targetText;
        return { kind: 'ok', model: resolved.manifest.transport.terraModel, finishReason: 'stop', refusal: 'absent', postCount: 1,
          httpStatus: 200, text: JSON.stringify({ overflow: false, units: [text] }),
          usage: { inputTokens: 1, outputTokens: 1 }, serviceTier: { requested: null, served: null } };
      },
    } }) : createV36TurnRuntime({ ...common, profileSha256: 'a'.repeat(64), jev });
    let runtime = make(), state = await runtime.initializePrivateState();
    const run = (requestSeq: number) => runtime.runAiTurn({ events, lastEventId: 'event-2', requestSeq, privateState: state });
    await assert.rejects(run(1), /request_failed/);
    assert.ok(requests.length > 0, 'the fixture reaches the final input-size fallback');
    const originalRequests = structuredClone(requests);
    const firstAudit = traces.at(-1).research.inputDegradations;
    assert.ok(firstAudit.length > 0);
    for (const row of originalRequests) {
      const audit = firstAudit.find((a: any) => a.requestHash === row.hash);
      assert.ok(audit);
      assert.equal(audit.stage, row.stage);
      assert.equal(audit.sentChars, row.stateChars);
      assert.equal(audit.originalChars, row.originalChars);
    }
    assert.doesNotMatch(JSON.stringify(firstAudit), /独立した観察|角のつながり|図形には角/);
    state = candidate ? checkpoint.state : checkpoint;
    await assert.rejects(run(2), /request_failed/);
    assert.deepEqual(requests, originalRequests, 'warm retry reuses completed decisions');
    assert.deepEqual(traces.at(-1).research.inputDegradations, firstAudit);
    runtime = make();
    state = runtime.restorePrivateState(checkpoint, events, researchHash(memo));
    failGeneration = false;
    const output = await run(3);
    assert.equal(output.text, 'こちらでは角が二つに見える。');
    assert.deepEqual(requests, originalRequests, 'cold recovery reuses persisted answers');
    assert.deepEqual(traces.at(-1).research.inputDegradations, firstAudit);
    assert.ok(output.privateState && typeof output.privateState === 'object' && 'observationMemo' in output.privateState);
    const persistedMemo = validateObservationMemo(output.privateState.observationMemo, own);
    assert.equal(JSON.stringify(persistedMemo), memoBytes);
  });
