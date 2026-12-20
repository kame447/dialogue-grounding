// A synthetic two-turn dialogue. Every resumed suffix is rebuilt with a new runtime and the same offline replies.
// Neither the snapshots nor this dispatch function may be used to replay paid calls.
import assert from 'node:assert/strict';
import { resolveWorkerV42 } from '../../../../workers/tangram-experiment/src/participant-runtime.ts';
import { createV42TurnRuntime } from '../../jev-strategy-trial/participant-runtime.ts';
import type { CandidateSnapshot, CandidateState } from '../../jev-strategy-trial/extraction-contract.ts';
import { V42_RECOGNITION_INSTRUCTIONS, V42_EVALUATION_INSTRUCTIONS, V42_SELECTION_INSTRUCTIONS,
  V42_PARTICIPANT_INSTRUCTIONS } from '../../jev-strategy-trial/v42-instructions.ts';
import { researchHash } from '../../v2/research-profile.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 } from '../../web/terra-service-tier.ts';
import { mechanismBoard, VALIDATION_SLOTS } from '../v40-vision-validation/cases.ts';
import { profileFor } from '../v38-naming-live.mjs';
import { evaluate, recognize, select, mockModel } from './mock-worker.ts';
import { visible } from './pair.ts';
import type { Capture } from './audit.ts';

const stages = new Map<string, Capture['stage']>([
  [V42_RECOGNITION_INSTRUCTIONS, 'recognition'], [V42_EVALUATION_INSTRUCTIONS, 'evaluation'],
  [V42_SELECTION_INSTRUCTIONS, 'selection'], [V42_PARTICIPANT_INSTRUCTIONS, 'generation'],
]);
const [first, next] = VALIDATION_SLOTS;
const name = '小さな火山';
const opening = [
  { seq: 1, id: 'event-1', speaker: 'ai', text: 'どれから始めようか？', nonReferential: true },
  { seq: 2, id: 'event-2', speaker: 'human', text: '台形の上に小さい四角があるやつ、「' + name + '」にしない？' },
] as const;
const second = { seq: 4, id: 'event-4', speaker: 'human', text: '次は、細いところがハープの柱みたいに見えてね、えっと。' } as const;
type Entry = { stage: Capture['stage'] | 'final_submission'; messages: Capture['messages']; reply: string };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export async function restoredDialogue(strategy: 'bypass-enabled' | 'repair-first') {
  const { own, observationMemo } = mechanismBoard();
  const memo = researchHash(observationMemo);
  const modelPin = { schemaVersion: 'participant_model_pin_v3', terraModelId: mockModel, jevModelId: 'typesafe/jev-1.14-20261014' } as const;
  const resolved = resolveWorkerV42({ modelPin, rotationMode: 'relative_90_180_270',
    terraServiceTierPolicy: TERRA_TIER_PRE_PUBLICATION_FAST_V1 });
  const checkpoints = new Map<number, CandidateSnapshot>();
  const calls: Entry[] = [];
  let turn = 2;
  function make() {
    return createV42TurnRuntime({
      strategy, own, resolved, timeouts: profileFor(own).timeouts,
      observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { throw Error('reobserve'); } },
      async onPersistInFlight(snapshot) {
        const completed = Object.keys(snapshot.state.inFlightTurn?.visualCalls ?? {}).length;
        if (turn === 4 && completed && !checkpoints.has(completed)) checkpoints.set(completed, clone(snapshot));
      },
      client: { async complete(messages, { phase }) {
        const stage = phase === 'final_submission' ? phase : stages.get(String(messages[0].content));
        if (!stage) throw Error('unknown_phase');
        let reply: string;
        if (stage === 'final_submission') {
          const data = JSON.parse(String(messages[1].content));
          assert.deepEqual(Object.keys(data), ['ownLedger']);
          assert.equal(data.ownLedger[first].name, name);
          assert.ok(!JSON.stringify(messages).includes('data:image/'));
          reply = JSON.stringify({ [first]: name, [next]: null, [VALIDATION_SLOTS[2]]: null });
        } else {
          visible(stage, messages, 'v41-int-restore', 'data:image/png;base64,' + own.ownImage!.base64);
          if (turn === 2) assert.ok(!JSON.stringify(messages).includes(second.text));
          if (stage === 'recognition') {
            const figureId = turn === 2 ? first : next;
            const text = turn === 2 ? opening[1].text : second.text;
            const recognized = recognize(figureId, { turn, text }, turn === 4);
            const { quoteId } = recognized.references[0];
            if (turn === 2) recognized.naming = [{ kind: 'propose', quoteId, name, figureId, priorQuoteId: null,
              handling: 'adopt', mode: 'full', correctReferent: false }];
            else Object.assign(recognized.gaps[0], { gap: 'undetermined', point: '柱に見える部分はどこか',
              ownView: '細いところがある', partnerView: 'ハープの柱', discrepancy: '同じ箇所かまだ分からない' });
            reply = JSON.stringify({ ...recognized, work: { figureId, quoteId }, figurePass: { figures: [], quoteId: null } });
          } else if (stage === 'evaluation') reply = JSON.stringify(evaluate(messages));
          else if (stage === 'selection') reply = JSON.stringify(select(messages, 'hold', undefined, 'v41'));
          else reply = turn === 2 ? 'うん、「' + name + '」でいこう。\n##採用 q_2_0_' + opening[1].text.length + ' ' + first + ' ' + name
            : strategy === 'bypass-enabled' ? 'ハープか、どの部分かなあ。' : '柱みたいに見えるところはどんな形？';
        }
        calls.push({ stage, messages, reply });
        return { text: reply };
      } },
    });
  }

  const initial = make();
  const start = await initial.runAiTurn({ events: opening, lastEventId: 'event-2', requestSeq: 1,
    privateState: await initial.initializePrivateState() });
  const events = [...opening, { seq: 3, id: 'event-3', speaker: 'ai', text: start.text } as const, second];
  assert.deepEqual(calls.map(c => c.stage), ['recognition', 'generation']);
  const saved = clone(initial.snapshot(start.privateState as CandidateState));
  turn = 4;
  const nextRuntime = make();
  const input = { events, lastEventId: second.id, requestSeq: 2 };
  const end = await nextRuntime.runAiTurn({ ...input, privateState: nextRuntime.restorePrivateState(saved, events.slice(0, 3), memo) });
  const suffix = calls.splice(2);
  assert.deepEqual(suffix.map(r => r.stage), ['recognition', 'evaluation', 'selection', 'generation']);
  assert.deepEqual([...checkpoints.keys()], [1, 2, 3]);
  const result = end.privateState as CandidateState;
  assert.equal(result.trialState!.memory.issues[0].attempts.at(-1)!.kind, strategy === 'bypass-enabled' ? 'hold' : 'gather');
  for (const [count, checkpoint] of checkpoints) {
    const resumed = make();
    const restored = resumed.restorePrivateState(checkpoint, events, memo);
    const replay = await resumed.runAiTurn({ ...input, requestSeq: 3, privateState: restored });
    assert.equal(replay.text, end.text);
    assert.equal(researchHash((replay.privateState as CandidateState).trialState), researchHash(result.trialState));
    assert.equal(JSON.stringify(calls.splice(2)), JSON.stringify(suffix.slice(count)), 'restore reissued or changed a request');
  }
  calls.push(...suffix);
  const published = [...events, { seq: 5, id: 'event-5', speaker: 'ai', text: end.text } as const];
  const submit = make();
  await submit.finalRequest({ events: published, privateState: submit.restorePrivateState(clone(nextRuntime.snapshot(result)), published, memo) });
  return calls;
}
