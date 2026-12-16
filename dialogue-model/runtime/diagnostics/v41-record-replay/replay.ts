import { resolveWorkerV40 } from '../../../../workers/tangram-experiment/src/participant-runtime.ts';
import { createTrialTurns, type TrialTurnState } from '../../jev-strategy-trial/turn.ts';
import { V38_DEFAULT_VARIANT, v38Context } from '../../jev-strategy-trial/v38-variant.ts';
import { buildRotationMemoryComparisonIndex } from '../../jev-strategy-trial/rotation-memory-comparison.ts';
import { TERRA_TIER_PRE_PUBLICATION_FAST_V1 } from '../../web/terra-service-tier.ts';
import { researchHash } from '../../v2/research-profile.ts';
import type { RequestMessage } from '../../v26/contract.ts';
import type { ReplayInput, AuditOnly } from './record.ts';
import type { Check, Stage } from './inspect.ts';

const task = '二者でタングラム図形の呼び名を決める。相手の画面と正しい対応は見えない。相手の画面では、図形の向きが自分の画面と異なる。ある一枚で分かった向きの違いを、別の図形に当てはめない。';
const recovery = 'この手番の公開発話は次のとおり確定しているので、書き換えずに、この発話で実際に行った命名操作だけを私用行に記録してください。';
export type Complete = (stage: Stage, messages: readonly RequestMessage[], timeoutMs: number) =>
  Promise<{ text: string; inputTokens: number; outputTokens: number }>;

export function attachReports(published: string, response: string) {
  const reports = response.split(/[\r\n\u2028\u2029]/u).filter(line => /^\s*[#＃﹟]{2}\s*(提案|採用|合意|撤回|見送り)/u.test(line));
  return [published, ...reports].join('\n');
}

export async function replay(input: ReplayInput, check: Check, model: string, complete: Complete) {
  const { own, observationMemo: memo, events } = input;
  const rotationMode = 'relative_90_180_270';
  const { binding, pin } = resolveWorkerV40({ rotationMode, terraServiceTierPolicy: TERRA_TIER_PRE_PUBLICATION_FAST_V1,
    modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: model, jevModelId: 'typesafe/jev-1.14-20261014' } });
  const mode = { namingAuthority: 'jev_permit', planStateMode: 'compact_with_evidence', progressMode: 'facts_and_judgment',
    strictPrestage: true, disableAutoMerge: true, agreedFixes: true } as const;
  const trial = { own, observationMemo: memo, comparisonIndex: buildRotationMemoryComparisonIndex(memo),
    approval: { ...mode, sha256: researchHash({ profileSha256: pin.profileSha256, memo }),
      timeouts: { localMs: 45_000, decisionMs: 15_000, observationMs: 85_000, generationMs: 40_000 } } };
  const reject = async (): Promise<never> => { throw Error('unexpected_port'); };
  const rows = [];
  let priorState: TrialTurnState | undefined;
  for (const historical of events.slice(2).filter(event => event.speaker === 'ai')) {
    const { turn } = historical;
    const publicTurns = events.slice(0, turn - 1);
    if (publicTurns.at(-1)?.speaker !== 'human' || turn !== (priorState?.turn ?? 1) + 2) throw Error('timeline');
    const recognition: { hash: string; raw: string }[] = [];
    const calls: { stage: Stage; elapsedMs: number; inputTokens: number; outputTokens: number }[] = [];
    let failure: unknown;
    async function send(stage: Stage, messages: readonly RequestMessage[], timeoutMs: number) {
      if (failure) throw failure;
      try {
        check(stage, messages, turn, priorState);
        const start = performance.now();
        const { text, inputTokens, outputTokens } = await complete(stage, messages, timeoutMs);
        calls.push({ stage, inputTokens, outputTokens, elapsedMs: performance.now() - start });
        return text;
      } catch (error) {
        failure = error ?? Error('dispatch');
        throw failure;
      }
    }
    async function pass(state: boolean) {
      let replayed = 0;
      const turns = createTrialTurns(trial, {
        jev: reject, extractSemanticUnits: reject,
        async decideVisual(request, { timeoutMs }) {
          const { stage, messages } = request;
          if (state && stage !== 'recognition') throw Error('neutral_selection');
          const hash = researchHash(request);
          if (state) {
            const entry = recognition[replayed++];
            if (!entry || hash !== entry.hash) throw (failure = Error('recognition_replay'));
            return entry.raw;
          }
          const raw = await send(stage, messages, timeoutMs);
          if (stage === 'recognition') recognition.push({ hash, raw });
          return raw;
        },
        async generate({ messages }, { timeoutMs }) {
          if (!state) return send('generation', messages, timeoutMs);
          check('generation', messages, turn, priorState);
          const response = await send('recovery', [...messages,
            { role: 'user', content: recovery + '\n' + historical.text }], timeoutMs);
          return attachReports(historical.text, response);
        },
      }, { ...mode, v38: { ...v38Context(V38_DEFAULT_VARIANT, rotationMode), participantV39: true, combo: binding.text },
        historyLimits: { maxMessages: 120, maxChars: 24_000, maxMessageChars: 16_000, recentTurns: 12 } });
      const prepared = await turns.prepareTurn({ task, publicTurns, priorState });
      // The runtime recovers from decision transport errors. The harness must still stop before D.
      if (failure) throw failure;
      const visual = prepared.visualDecision;
      if (!visual || state && replayed !== recognition.length) throw Error('decision');
      const generated = await turns.stages.generateStagedTurn(prepared, visual.selected, 'bypass-enabled');
      return { visual, generated };
    }
    const evaluation = await pass(false);
    const restored = await pass(true);
    const { published, state } = restored.generated;
    if (published.text !== historical.text || published.turn !== turn || state.turn !== turn ||
        restored.visual.trace.selection.status === 'ok') throw Error('neutral_state');
    priorState = state;
    rows.push({ turn, calls, elapsedMs: calls.reduce((sum, c) => sum + (c.stage === 'recovery' ? 0 : c.elapsedMs), 0),
      trace: evaluation.visual.trace, execution: evaluation.generated.projection.execution,
      public: evaluation.generated.published.text, naming: state.memory.naming,
      attempts: state.memory.issues.flatMap(i => i.attempts.filter(a => a.turn === turn).map(a => a.kind)) });
  }
  return rows;
}

// Post-hoc only. No historical classification enters either pass.
export function flags(rows: Awaited<ReturnType<typeof replay>>, audit: AuditOnly) {
  const missed = new Set<string>();
  return rows.map(({ turn, naming, trace }) => {
    const lost = audit.naming.filter(n => n.turn === turn && !(n.kind === 'proposal'
      ? naming.proposals.some(p => p.turn === turn && p.figureId === n.figureId && p.name === n.name && p.proposedBy === 'ai')
      : naming.agreements.some(a => a.turn === turn && a.proposal.figureId === n.figureId && a.proposal.name === n.name)));
    for (const n of lost) missed.add(n.figureId);
    return { turn, afterBypass: audit.afterBypass.has(turn),
      affectedNaming: !!lost.length || !!audit.topics.get(turn)?.some(id => missed.has(id)),
      rejectedNaming: trace.rejectedNaming.length > 0 };
  });
}
