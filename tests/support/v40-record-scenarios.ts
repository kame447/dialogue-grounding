import { profileFor } from '../../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { createV40TurnRuntime } from '../../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { resolveV40 } from '../../dialogue-model/runtime/jev-strategy-trial/v40-profile.ts';
import type { CandidateState } from '../../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import { anchors, observationMemo, ownImage, slots } from './v26-scenarios/fixtures.ts';

/**
 * Research records of the v40 runtime for naming declarations that are or are not accepted. The recorded bytes of these
 * sessions were taken at 569192b9 (before the v41 D revision) and are fixed in tests/fixtures/v40-research-record-golden.json.
 */
const own = { ownAnchors: anchors, ownImage };
const [a, b] = slots;
const strip = (value: unknown): unknown => Array.isArray(value) ? value.map(strip)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([key]) => !/^(timings?|elapsed\w*|durations?)$/iu.test(key)).map(([key, row]) => [key, strip(row)]))
  : value;

export async function v40RecordScenes() {
  const profile = profileFor(own);
  const resolved = resolveV40({ profile, rotationMode: 'relative_90_180_270', terraServiceTierPolicy: 'terra_tier_pre_publication_fast_v1',
    modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } });
  const rows: Record<string, unknown> = {};
  for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
    for (const state of ['fresh', 'kept'] as const) {
      for (const [label, reply] of [
        ['correct', `「鳥」でどうかな？\n##提案 ${a} 鳥`],
        ['other_figure', `「鳥」でどうかな？\n##提案 ${b} 鳥`],
        ['name_missing', `どうかな？\n##提案 ${a} 馬`],
      ] as const) {
        const humans = state === 'kept' ? ['この形はこれかな？「鳥」にしてもいいよ。', 'やっぱり「鳥」はどう？'] : ['鳥に見えるけどどうかな？', 'どう思う？'];
        const traces: { research?: unknown }[] = [];
        let turn = 0;
        const runtime = createV40TurnRuntime({ strategy, own, resolved, timeouts: profile.timeouts,
          observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { throw new Error('unexpected_reobserve'); } },
          async onPersistInFlight() {}, onJevTurnTrace(trace) { traces.push(structuredClone(trace) as typeof traces[number]); },
          client: { async complete(_messages, { phase }) {
            if (phase === 'generation') return { text: turn === 1 ? reply : '鳥かあ、どうだろう。' };
            const quote = `q_${turn * 2 + 2}_0_${humans[turn].length}`;
            return { text: JSON.stringify({ target: { figures: [a], center: a, comparisonFigures: [] },
              references: [{ quoteId: quote, role: 'target', figures: [a] }], observations: [], replies: [],
              naming: turn === 0 && state === 'kept' ? [{ kind: 'propose', quoteId: quote, name: '鳥', figureId: a, priorQuoteId: null,
                handling: 'keep', mode: 'full', correctReferent: false }] : [],
              proposeNamesFor: turn === 1 ? [a] : [], gaps: [],
              movement: { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null }, close: 'continue' }) };
          } } });
        const events: { id: string; seq: number; speaker: 'ai' | 'human'; text: string; nonReferential?: true }[] =
          [{ id: 'event-1', seq: 1, speaker: 'ai', nonReferential: true, text: 'どれから話そう？' }];
        let privateState = await runtime.initializePrivateState() as CandidateState;
        let text = '';
        for (turn = 0; turn < 2; turn++) {
          const seq = events.length + 1;
          events.push({ id: `event-${seq}`, seq, speaker: 'human', text: humans[turn] });
          const result = await runtime.runAiTurn({ events, lastEventId: `event-${seq}`, privateState, requestSeq: turn + 1 });
          events.push({ id: `event-${events.length + 1}`, seq: events.length + 1, speaker: 'ai', text: result.text });
          privateState = result.privateState as CandidateState;
          text = result.text;
        }
        rows[`${strategy}/${state}/${label}`] = strip({ text, research: traces.at(-1)?.research, naming: privateState.trialState?.memory.naming });
      }
    }
  }
  return JSON.stringify(rows, null, 1) + '\n';
}
