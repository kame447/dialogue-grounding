import { harness, task, type Version } from '../v41-validation/runtime.ts';
import type { TrialTurnState } from '../../jev-strategy-trial/turn.ts';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { heldOnlySkip, material } from '../v41-validation/pair.ts';
import type { RequestMessage, Strategy } from '../../v26/contract.ts';
import type { ReplayInput, AuditOnly } from './record.ts';
import type { Check, Stage } from './inspect.ts';

const recovery = 'この手番の公開発話は次のとおり確定しているので、書き換えずに、この発話で実際に行った命名操作だけを私用行に記録してください。';
export type Complete = (stage: Stage, messages: readonly RequestMessage[], timeoutMs: number) =>
  Promise<{ text: string; inputTokens: number; outputTokens: number; elapsedMs?: number }>;

export function attachReports(published: string, response: string) {
  const reports = response.split(/[\r\n\u2028\u2029]/u).filter(line => /^\s*[#＃﹟]{2}\s*(提案|採用|合意|撤回|見送り)/u.test(line));
  return [published, ...reports].join('\n');
}

// A valid combined v40 response includes the AI strategy. Historical recovery keeps human requests and
// resolved issues, but must not attribute a counterfactual AI hold or destination to the public dialogue.
function neutralV40State(raw: string) {
  const response = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/u, '').replace(/\s*```$/u, ''));
  for (const gap of response.gaps) {
    if (gap.origin === 'ai' && gap.action !== 'resolve') gap.action = 'in_progress';
  }
  if (response.movement.kind === 'advance' || response.movement.kind === 'revisit') {
    response.movement = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
  }
  return JSON.stringify(response);
}

type SelectJev = (turn: number, messages: readonly RequestMessage[], check: (messages: readonly RequestMessage[]) => void) =>
  Promise<{ text: string } | { unusable: string }>;

const digest = (wire: string) => createHash('sha256').update(wire).digest('hex');

export async function replay(input: ReplayInput, check: Check, model: string, complete: Complete, version: Version = 'v40') {
  const rows = [];
  for await (const row of replayTurns(input, check, model, complete, version)) rows.push(row);
  return rows;
}

export function pairedReplay(input: ReplayInput, check: Check, model: string, complete: Complete, select: SelectJev) {
  return replayTurns(input, check, model, complete, 'v41', select);
}

async function* replayTurns(input: ReplayInput, check: Check, model: string, complete: Complete, version: Version, select?: SelectJev) {
  const { events } = input;
  const bind = harness(version, model, input);
  let priorState: TrialTurnState | undefined;
  for (const historical of events.slice(2).filter(event => event.speaker === 'ai')) {
    const { turn } = historical;
    const publicTurns = events.slice(0, turn - 1);
    if (publicTurns.at(-1)?.speaker !== 'human' || turn !== (priorState?.turn ?? 1) + 2) throw Error('timeline');
    // Keep each corrected A/B response as well. Only A is replayed for the neutral state.
    const saved: { stage: Stage; wire: string; raw: string }[] = [];
    const calls: { stage: Stage; elapsedMs: number; inputTokens: number; outputTokens: number; messagesSha256: string }[] = [];
    const generations = new Map<string, { raw: string; call: number }>();
    let selection: readonly RequestMessage[] | undefined;
    let unusable: string | undefined;
    let failure: unknown;
    async function send(stage: Stage, messages: readonly RequestMessage[], timeoutMs: number) {
      check(stage, messages, turn, priorState);
      const messagesSha256 = digest(JSON.stringify(messages));
      const start = performance.now();
      const { text, inputTokens, outputTokens, elapsedMs } = await complete(stage, messages, timeoutMs);
      calls.push({ stage, inputTokens, outputTokens, elapsedMs: elapsedMs ?? performance.now() - start, messagesSha256 });
      return text;
    }

    async function prepare(side: 'terra' | 'jev' | 'state', neutralV40 = false) {
      let replayed = 0;
      let attempted = false;
      let generationCall = 0;
      let shared = false;
      const turns = bind({
        async decideVisual({ stage = 'recognition', messages }, { timeoutMs }) {
          if (failure) throw failure;
          if (side === 'state' && stage !== 'recognition') throw Error('neutral_selection');
          // A rejected Jev answer reaches the runtime's format repair. Never dispatch it.
          if (side === 'jev' && stage === 'selection' && attempted) {
            unusable = 'invalid_response';
            throw Error('neutral_selection');
          }
          try {
            const wire = JSON.stringify(messages);
            if (stage !== 'selection') {
              if (side === 'terra') {
                const raw = await send(stage, messages, timeoutMs);
                saved.push({ stage, wire, raw });
                return raw;
              }
              const entry = saved[replayed++];
              if (!entry || stage !== entry.stage || wire !== entry.wire) throw Error('decision_replay');
              // Replay any earlier rejection verbatim, including one that led to a format repair.
              return neutralV40 && replayed === saved.length ? neutralV40State(entry.raw) : entry.raw;
            }
            if (side === 'terra') {
              // Never give Jev the repair instruction for a rejected Terra response.
              selection ??= messages;
              return await send(stage, messages, timeoutMs);
            }
            if (!select || !selection || wire !== JSON.stringify(selection)) throw Error('selection_replay');
            attempted = true;
            const result = await select(turn, selection, converted => check('selection', converted, turn, priorState));
            if ('text' in result) return result.text;
            unusable = result.unusable;
          } catch (error) {
            // The production runtime recovers from transport errors. Audit failures must still stop this run.
            failure = error ?? Error('dispatch');
            throw failure;
          }
          throw Error('neutral_selection');
        },
        async generate({ messages }, { timeoutMs }) {
          if (side === 'state') {
            check('generation', messages, turn, priorState);
            const response = await send('recovery', [...messages,
              { role: 'user', content: recovery + '\n' + historical.text }], timeoutMs);
            return attachReports(historical.text, response);
          }
          // Exact bytes within one turn only. Share raw text, never the projection or publication.
          const wire = JSON.stringify(messages);
          const cached = generations.get(wire);
          shared = cached !== undefined;
          if (cached) {
            generationCall = cached.call;
            return cached.raw;
          }
          const raw = await send('generation', messages, timeoutMs);
          generationCall = calls.length;
          generations.set(wire, { raw, call: generationCall });
          return raw;
        },
      });
      const prepared = await turns.prepareTurn({ task, publicTurns, priorState });
      if (failure) throw failure;
      const visual = prepared.visualDecision;
      if (!visual || side === 'state' && replayed !== saved.filter(r => r.stage === 'recognition').length ||
          side === 'jev' && (replayed !== saved.length || attempted !== !!selection)) throw Error('decision_replay');
      if (side !== 'state' && version === 'v41') {
        const evaluation = visual.trace.evaluation;
        const skipped = heldOnlySkip(visual.trace.selection, !!selection);
        if (evaluation?.status === 'ok' ? !skipped && (!selection || !isDeepStrictEqual(material(selection, 'evaluations'), evaluation.evaluations))
          : selection !== undefined) throw Error('evaluation_transfer');
      }
      const { selected } = visual;
      async function generate(strategy: Strategy) {
        const generated = await turns.stages.generateStagedTurn(prepared, selected, strategy);
        const { projection, published, generation, permittedNameFigures } = generated;
        return { generated, condition: { strategy, projection, public: published.text, generation, permittedNameFigures,
          generationCall, generationHash: calls[generationCall - 1]?.messagesSha256, shared } };
      }
      return { visual, generate };
    }
    const terra = await prepare('terra');
    const jev = select ? await prepare('jev') : undefined;
    const first = await terra.generate('bypass-enabled');
    const comparison = jev && {
      selectionHash: selection ? digest(JSON.stringify(selection)) : null,
      terra: { trace: terra.visual.trace, corrections: Math.max(0, calls.filter(c => c.stage === 'selection').length - 1),
        conditions: [first.condition, (await terra.generate('repair-first')).condition] },
      jev: { trace: jev.visual.trace, unusable: unusable ?? null,
        conditions: [(await jev.generate('bypass-enabled')).condition, (await jev.generate('repair-first')).condition] },
    };
    const restored = await prepare('state', version === 'v40' && terra.visual.trace.status === 'ok');
    const { published, state } = (await restored.generate('bypass-enabled')).generated;
    if (published.text !== historical.text || published.turn !== turn || state.turn !== turn ||
        restored.visual.trace.selection?.status === 'ok' || restored.visual.trace.evaluation?.status === 'ok') throw Error('neutral_state');
    priorState = state;
    yield { turn, calls, elapsedMs: calls.slice(0, first.condition.generationCall).reduce((sum, c) => sum + c.elapsedMs, 0),
      trace: terra.visual.trace, execution: first.generated.projection.execution, comparison,
      public: first.generated.published.text, naming: state.memory.naming,
      attempts: state.memory.issues.flatMap(i => i.attempts.filter(a => a.turn === turn).map(a => a.kind)) };
  }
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
