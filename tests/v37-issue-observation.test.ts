import assert from 'node:assert/strict';
import test from 'node:test';
import type { JevChoiceInput } from '../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import type { ReobservationInput } from '../dialogue-model/runtime/observation/contract.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import type { Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';
import { V36_PARTICIPANT_PROFILE, V37_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import { createV36TurnRuntime } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import type { V36PrivateState } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { anchors, observationMemo, ownImage, slots } from './support/v26-scenarios/fixtures.ts';

const reply = 'こちらでも形を見比べています。';
const unit = (text: string, start = 0) => ({ text, start, end: start + text.length });
type Choose = (field: string, question: JevChoiceInput['questions'][string]) => string | undefined;
type Script = {
  choose?: Choose;
  extractHuman?: (text: string) => readonly ReturnType<typeof unit>[];
  extractAi?: (text: string) => Promise<string>;
};

async function session(strategy: Strategy = 'bypass-enabled', profile: typeof V36_PARTICIPANT_PROFILE | typeof V37_PARTICIPANT_PROFILE = V37_PARTICIPANT_PROFILE) {
  const jev: { stage: string; bytes: string; request: JevChoiceInput }[] = [];
  const observations: ReobservationInput[] = [];
  const instructions: { 対象: string[]; 要点: string; 指示: string }[][] = [];
  const script: Script = {};
  const runtime = createV36TurnRuntime({ strategy, participantDialogueProfile: profile, profileSha256: 'a'.repeat(64),
    own: { ownAnchors: anchors, ownImage },
    timeouts: { localMs: 30, decisionMs: 1000, generationMs: 1000, observationMs: 1000 },
    async jev(request, stage) {
      jev.push({ stage, bytes: JSON.stringify(request), request });
      return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
        const labels = Object.keys(question.criteria);
        const choice = script.choose?.(field, question) ?? labels[0];
        assert.ok(labels.includes(choice), `${field}: ${choice}`);
        return [field, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
      }));
    },
    observer: {
      async observeAll() { return structuredClone(observationMemo); },
      async reobserve(input) {
        observations.push(input);
        return { observedAt: observationMemo.observedAt, issue: input.issue,
          figures: [{ figureId: input.figureIds[0], supports: ['下に短い突起があります。'], contradicts: [], unknown: [] }] };
      },
    },
    client: { async complete(messages, { phase }) {
      if (phase === 'generation') {
        const payload = messages.map(message => message.content).find(content => typeof content === 'string' && content.startsWith('{"課題"'));
        assert.equal(typeof payload, 'string');
        instructions.push(JSON.parse(payload as string).論点への指示);
        return { text: reply };
      }
      const text = String(messages.at(-1)!.content);
      if (phase === 'ai_extraction' && script.extractAi) return { text: await script.extractAi(text) };
      return { text: JSON.stringify({ units: phase === 'local_extraction' && script.extractHuman ? script.extractHuman(text) : [unit(text)] }) };
    } },
  });
  let events: V26Event[] = [{ seq: 1, id: 'event-1', speaker: 'ai', nonReferential: true, text: 'どの図形から見ましょうか。' }];
  let state: V36PrivateState = await runtime.initializePrivateState();
  let requestSeq = 0;
  function append(speaker: 'ai' | 'human', text: string) {
    const seq = events.length + 1;
    const id = `event-${seq}`;
    events.push({ seq, id, speaker, text });
    return id;
  }
  return {
    jev, observations, instructions, runtime,
    events: () => structuredClone(events), state: () => structuredClone(state),
    restore(saved: V36PrivateState, history: V26Event[]) {
      state = runtime.restorePrivateState({ ...saved, strategy }, history, researchHash(observationMemo));
      events = history;
      requestSeq = saved.judgments.length;
    },
    async publish(text: string, next: Script = {}) {
      Object.assign(script, { choose: undefined, extractHuman: undefined, extractAi: undefined }, next);
      const lastEventId = append('human', text);
      const result = await runtime.runAiTurn({ events, lastEventId, requestSeq: ++requestSeq, privateState: state });
      state = result.privateState;
      append('ai', result.text);
      return result.text;
    },
    async settle(priorFailure = false) {
      if (priorFailure) state = { ...state, deferredAiExtraction: { ...state.deferredAiExtraction!, state: 'failed', error: 'delivery_unknown' } };
      state = await runtime.completeDeferredAiExtraction(state, events, undefined, undefined);
    },
  };
}

const initialIssue = '羽根みたいな形がどれか、まだ見分けられません。';
const supplement = '補足すると、片側に細い枝が一本だけあります。';
const samePoint = `${supplement}そういう輪郭です。`;
const distinctPoint = `${supplement}枝はこちらでは下向きですが、そちらも下向きですか。`;
const supplementId = `q_4_0_${supplement.length}`;
const openIssue: Choose = field => field.startsWith('new_gap_') ? 'unnarrowed' :
  field.startsWith('new_target_') ? 'unknown' : field.startsWith('row_stay_') ? 'hold' : undefined;

test('v37 keeps an unresolved figure in the same issue and retains an independent point missed by semantic extraction', async () => {
  const initial = await session();
  await initial.publish(initialIssue, { choose: openIssue });
  await initial.settle();
  const saved = initial.state();
  const previous = saved.trialState!.memory.issues[0];
  assert.deepEqual(previous.figures, []);
  assert.equal(previous.attempts[0].kind, 'hold');

  for (const independent of [false, true]) {
    const wireByStrategy = [];
    for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
      const run = await session(strategy);
      run.restore(saved, initial.events());
      await run.publish(independent ? distinctPoint : samePoint, { extractHuman: () => [unit(supplement)], choose(field, question) {
        if (field.startsWith('new_gap_')) {
          if (question.instructions.startsWith(`候補 ${field.slice(8)}（${supplementId}）`)) return 'continues_0';
          assert.ok(Object.hasOwn(question.criteria, 'same_as_units'));
          return independent ? 'explicit' : 'same_as_units';
        }
        if (field.startsWith('new_aspect_') && independent) return 'orientation';
        if (field.startsWith('new_target_') && independent) return 'figures_1';
        if (field.startsWith('row_stay_')) return question.instructions.includes(previous.id) ? 'repair_now' : 'hold';
        return undefined;
      } });
      const prestage = run.jev.find(call => call.stage === 'prestage')!.request;
      assert.equal(Object.hasOwn(prestage.questions[`link_0_${supplementId}`].criteria, 'continues'), false);
      const plan = JSON.parse(run.jev.find(call => call.stage === 'plan')!.request.state);
      assert.ok(plan.onIssues.some(({ id, aiHoldUsed }: { id: string; aiHoldUsed: boolean }) => id === previous.id && aiHoldUsed));
      const memory = run.state().trialState!.memory;
      assert.equal(memory.issues.length, independent ? 2 : 1);
      assert.equal(memory.issues[0].id, previous.id);
      assert.deepEqual(memory.issues[0].evidence, [...previous.evidence, supplementId]);
      assert.deepEqual(memory.issues[0].attempts.map(row => row.kind), ['hold', 'repair_now']);
      assert.deepEqual(memory.naming, saved.trialState!.memory.naming);
      const directives = run.instructions[0];
      assert.equal(directives.length, independent ? 2 : 1);
      assert.match(directives[0].指示, /^この点のズレ/u);
      if (independent) {
        assert.equal(memory.issues[1].gap?.aspect, 'orientation');
        assert.deepEqual(memory.issues[1].figures, [slots[0]]);
        assert.deepEqual(memory.issues[1].attempts.map(row => row.kind), [strategy === 'repair-first' ? 'repair_now' : 'hold']);
        assert.match(directives[1].指示, strategy === 'repair-first' ? /^この点のズレ/u : /^言いさしで保留/u);
      }
      wireByStrategy.push(run.jev.map(({ stage, bytes }) => [stage, bytes]));
    }
    assert.deepEqual(wireByStrategy[0], wireByStrategy[1]);
  }
});

test('v37 uses Jev none for acknowledgments and gives the observer only the selected description', async () => {
  const run = await session();
  await run.publish('うん、分かりました。');
  assert.ok(Object.keys(run.jev[0].request.questions.reobserve.criteria).length > 1, 'utterance meaning is left to Jev');
  assert.equal(run.observations.length, 0);
  await run.settle();
  await run.publish('「つばめ」と呼ぶのはどうですか。');
  assert.equal(run.observations.length, 0);
  await run.settle();

  const acknowledgment = 'なるほど。';
  const description = 'こちらでは台の下に短い突起があります。';
  const suffix = '𠮷'.repeat(241);
  const descriptionId = `q_6_${acknowledgment.length}_${acknowledgment.length + description.length}`;
  const overlongId = `q_6_${acknowledgment.length + description.length}_${acknowledgment.length + description.length + suffix.length}`;
  await run.publish(acknowledgment + description + suffix, {
    extractHuman: () => [unit(acknowledgment), unit(description, acknowledgment.length), unit(suffix, acknowledgment.length + description.length)],
    choose(field, question) {
      if (field === 'reobserve') {
        assert.ok(!Object.hasOwn(question.criteria, `${overlongId}_${slots[0]}`));
        return `${descriptionId}_${slots[0]}`;
      }
      if (field.startsWith('new_gap_') && question.instructions.startsWith(`候補 ${field.slice(8)}（${descriptionId}）`)) return 'mismatch';
      return undefined;
    },
  });
  assert.equal(run.observations.length, 1);
  assert.deepEqual(run.observations[0].figureIds, [slots[0]]);
  assert.equal(run.observations[0].issue.question, description);
  const plan = JSON.parse(run.jev.find(call => call.stage === 'plan')!.request.state);
  assert.deepEqual(plan.progress.ownObservation.updates[0].triggerQuoteIds, [descriptionId]);
});

test('v37 records only the private extraction failure category and restores it', async t => {
  const cases: Readonly<Record<string, Script['extractAi']>> = {
    deadline: () => new Promise(() => {}),
    transport: async () => { throw new Error('synthetic response detail'); },
    json: async () => 'synthetic non-JSON',
    units: async () => '{"units":[]}',
    span: async () => JSON.stringify({ units: [unit('synthetic mismatch')] }),
    overlap: async text => JSON.stringify({ units: [unit(text), unit(text.slice(1), 1)] }),
    prior_failure: async () => { assert.fail('a previously failed job must not be called'); },
  };
  for (const [code, extractAi] of Object.entries(cases)) await t.test(code, async () => {
    const run = await session();
    assert.equal(await run.publish('何から説明しましょう。', { extractAi }), reply);
    await run.settle(code === 'prior_failure');
    const state = run.state();
    const record = state.judgments.at(-1)!;
    assert.equal(record.extractionStatus, 'unassessed');
    assert.equal(record.extractionFailure, code);
    assert.doesNotMatch(JSON.stringify(state), /synthetic response detail|synthetic non-JSON|synthetic mismatch/u);
    run.restore(state, run.events());
    assert.equal(run.state().deferredAiExtraction, null);
    const invalid = structuredClone(state);
    Object.assign(invalid.judgments.at(-1)!, { extractionFailure: 'invalid' });
    assert.throws(() => run.restore(invalid, run.events()), { code: 'invalid_state' });
  });

  const legacy = await session('bypass-enabled', V36_PARTICIPANT_PROFILE);
  await legacy.publish('どこから話しましょう。', { extractAi: cases.json });
  await legacy.settle();
  const state = legacy.state();
  assert.equal(state.judgments.at(-1)!.extractionStatus, 'unassessed');
  assert.equal(Object.hasOwn(state.judgments.at(-1)!, 'extractionFailure'), false);
  Object.assign(state.judgments.at(-1)!, { extractionFailure: 'json' });
  assert.throws(() => legacy.restore(state, legacy.events()), { code: 'invalid_state' });
});
