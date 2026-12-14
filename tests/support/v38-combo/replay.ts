import assert from 'node:assert/strict';
import { anchors, ownImage, observationMemo } from '../v26-scenarios/fixtures.ts';
import type { Step } from './scenarios.ts';
import type { Strategy } from '../../../dialogue-model/runtime/v26/contract.ts';
import type { V26Event } from '../../../dialogue-model/runtime/v26/state.ts';
import { buildReobservationMessages, parseReobservation } from '../../../dialogue-model/runtime/observation/observe.ts';
import { researchHash } from '../../../dialogue-model/runtime/v2/research-profile.ts';
import type { CandidateSnapshot, CandidateState, CandidateTurnRuntime, ExtractionSendResult } from '../../../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts';
import type { ComboBits, ComboCell, ComboManifest, ComboQuote, ComboTurn } from '../../../dialogue-model/runtime/jev-strategy-trial/v38-combo-contract.ts';
import { createComboReplayRuntime, type ComboReplayOptions } from '../../../dialogue-model/runtime/diagnostics/v38-combo-runtime.ts';
import { ReplayExchange, jevBytes, terraBytes } from '../../../dialogue-model/runtime/diagnostics/v38-combo-replay.ts';

export const own = { ownAnchors: anchors, ownImage };
export const memoSha = researchHash(observationMemo);
export type Trace = {
  destination: { kind: string; figureId?: string; issueId?: string } | null;
  jevPermittedNames: string[]; intervention: unknown[]; planInputMode: string;
  research: { detailChoices: Record<string, string>; prestage: { observation: { status: string }; replies: { quoteId: string; kind: string }[]; links: { quoteId: string; relation: string }[] } };
};
export type Fault = 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6' | 'F7' | 'F8' | 'F9' | 'F10' | 'model_mismatch' | 'aborted';
// These are fixed choice IDs. A new field or a missing ID must fail the script.
export function neutral(key: string) {
  const fixed: Record<string, string> = {
    attention: 'global', request_direction: 'none', reobserve: 'none', partner_name_proposal: 'none',
    partner_name_start: 'none', partner_name_end: 'none', human_destination: 'human_0', close: 'continue',
    turn_plan: 'stay', advance_destination: 'advance_1',
  };
  if (Object.hasOwn(fixed, key)) return fixed[key];
  const fields: [RegExp, string][] = [
    [/^(naming|hold_binding|practical_binding|reply|relink_saved|resolve|resolve_saved_quote|resolve_saved_exclude|new_gap_local|new_target_local)_\d+$/, 'none'],
    [/^referent_m_\d+_\d+_\d+$/, 'none'], [/^affected_scope_\d+$/, 'unspecified'], [/^new_aspect_local_\d+$/, 'whole'],
    [/^triage_issue_\d+_local_\d+$/, 'active'], [/^at_human_\d+$/, 'no_extra_adjustment'], [/^row_stay_\d+$/, 'repair_now'],
    [/^link_\d+_q_\d+_\d+_\d+$/, 'unrelated'], [/^parent_coverage_\d+$/, 'keep_open'],
    [/^progress_\d+$/, 'shared'], [/^transition_\d+$/, 'narrowed'], [/^outlook_\d+$/, 'partner_detail__benefit'],
  ];
  const pair = fields.find(([pattern]) => pattern.test(key));
  assert.ok(pair, 'unscripted field ' + key);
  return pair[1];
}
export type Factory = (ports: ComboReplayOptions) => CandidateTurnRuntime;
export function session(bits: ComboBits, strategy: Strategy, legacy?: Factory, rotationMode = 'relative_90_180_270') {
  const events: V26Event[] = [{ id: 'event-1', seq: 1, speaker: 'ai', nonReferential: true, text: '一緒に呼び方を決めよう。' }];
  let runtime: CandidateTurnRuntime, manifest: ComboManifest | undefined;
  let state: CandidateState, initialStrategy: Strategy;
  let page = 0;
  let script: Step, fault: Fault | undefined, clock = 0, trace: Trace;
  let exchange = new ReplayExchange();
  let saves: CandidateSnapshot[] = [], answers: Record<string, string> = {};
  const ports: ComboReplayOptions = {
    own, rotationMode, strategy, now: () => clock,
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve(input) {
      exchange.send('reobservation', terraBytes(buildReobservationMessages(input)));
      const figures = input.figureIds.map(figureId => ({ figureId, supports: ['上に角がある'], contradicts: [], unknown: [] }));
      return parseReobservation(JSON.stringify({ figures }), input, { observedAt: observationMemo.observedAt });
    } },
    onJevTurnTrace(value) { trace = value as Trace; },
    onHumanExtractionDiagnostic(d) { exchange.diagnostics.push(d); },
    onAiExtractionDiagnostic(d) { exchange.diagnostics.push(d); },
    async onPersistInFlight(snapshot) {
      exchange.check();
      saves.push(snapshot);
      if (fault === 'F8' && snapshot.state.deferredAiExtraction?.state === 'running') throw new Error('mock_restart');
    },
    async sendOnce(messages, { phase }) {
      const local = phase === 'local_extraction';
      const deny = fault === 'F10' && !local || fault === 'F9' && local && exchange.sent.length === 1;
      return exchange.extract(phase, messages, deny, (attempt): ExtractionSendResult => {
        const receipt = { postCount: 1, usage: { inputTokens: null, outputTokens: null },
          serviceTier: { requested: null, served: null } } as const;
        if (local && fault === 'F6') return { ...receipt, kind: 'network', httpStatus: null };
        if (local && fault === 'model_mismatch') return { ...receipt, kind: fault, httpStatus: 200 };
        if (local && fault === 'aborted') return { ...receipt, kind: fault, httpStatus: null };
        if (local && fault === 'F5') clock += 7501;
        const overflow = local && fault === 'F3';
        const wrong = local && (fault === 'F2' || attempt === 1 && ['F1', 'F5', 'F9'].includes(fault ?? ''));
        const units = wrong ? ['別'] : overflow ? [] : local && fault === 'F4' ? [...'一二三四五六'] : local ? script.human : script.ai;
        return { ...receipt, kind: 'ok', httpStatus: 200, model: 'gpt-6.1-terra', finishReason: 'stop', refusal: 'absent',
          text: !local && fault === 'F7' ? '{' : JSON.stringify({ overflow, units }) };
      });
    },
    async jev(request, stage) {
      exchange.send(stage === 'plan_details' ? 'detail' : stage, jevBytes(request));
      return Object.fromEntries(Object.entries(request.questions).map(([key, question]) => {
        const labels = Object.keys(question.criteria);
        const choice = key === 'advance_destination' && script.advancePages
          ? script.advancePages[page++] : script.choices[key] ?? neutral(key);
        assert.ok(labels.includes(choice), key + ' missing ' + choice + ' in ' + labels.slice(0, 12).join(','));
        answers[key] = choice;
        return [key, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(k => [k, Number(k === choice)])) }];
      }));
    },
    client: { async complete(messages, { phase }) {
      assert.ok(phase === 'generation' || phase === 'local_extraction' || phase === 'ai_extraction');
      exchange.send(phase, terraBytes(messages));
      if (phase === 'generation') return { text: script.ai.join('') + (script.adoption ? '\n' + script.adoption : '') };
      const text = (phase === 'local_extraction' ? script.human : script.ai).join('');
      return { text: JSON.stringify({ units: [{ start: 0, end: text.length, text }] }) };
    } },
  };
  if (legacy) runtime = legacy(ports);
  else ({ runtime, manifest } = createComboReplayRuntime({ table: 'reference', bits }, ports, value => exchange.observe(value)));

  function restore(saved: CandidateSnapshot, history: V26Event[]) {
    state = runtime.restorePrivateState(saved, history, memoSha);
    events.splice(0, events.length, ...structuredClone(history));
    initialStrategy = state.strategy;
  }
  function add(speaker: 'human' | 'ai', text: string) {
    const seq = events.length + 1;
    const event = { id: 'event-' + seq, seq, speaker, text };
    events.push(event);
    return event;
  }
  async function play(input: Step, failure?: Fault) {
    if (!state) {
      state = await runtime.initializePrivateState() as CandidateState;
      initialStrategy = state.strategy;
    }
    const before = state;
    const offset = exchange.offset + exchange.sent.length;
    exchange = new ReplayExchange();
    exchange.offset = offset;
    saves = [];
    answers = {};
    script = input;
    page = 0;
    fault = failure;
    const { id, seq } = add('human', input.human.join(''));
    const result = await exchange.settle(() => runtime.runAiTurn({ events, lastEventId: id, requestSeq: seq / 2, privateState: state }));
    assert.ok(result.text === input.ai.join(''), 'unexpected_publication');
    add('ai', result.text);
    try {
      state = await exchange.settle(() => runtime.completeDeferredAiExtraction(result.privateState, events, null));
    } catch (error) {
      if (fault !== 'F8' || !(error instanceof Error) || error.message !== 'mock_restart') throw error;
      const restarted = createComboReplayRuntime({ table: 'reference', bits }, ports, value => exchange.observe(value));
      runtime = restarted.runtime;
      const resumed = runtime.restorePrivateState(saves.at(-1)!, events, memoSha);
      assert.equal(resumed.deferredAiExtraction?.error, 'delivery_unknown');
      state = await exchange.settle(() => runtime.completeDeferredAiExtraction(resumed, events, null));
    }
    assert.equal(page, input.advancePages?.length ?? 0);
    for (const [key, choice] of Object.entries(input.choices)) assert.equal(answers[key], choice, key);
    return { before, state, exchange, saves, answers, trace, seq, initialStrategy };
  }
  return { play, restore, get runtime() { return runtime; }, manifest, events, get exchange() { return exchange; }, get saves() { return saves; },
    get trace() { return trace; }, get answers() { return answers; } };
}
export type Session = ReturnType<typeof session>;
export type Played = Awaited<ReturnType<Session['play']>>;

export function cell(h: Session, caseId: string, plannedCell: string, strategy: Strategy): ComboCell {
  const { table, e, n, g } = h.manifest!;
  return { runId: 'synthetic', table, caseId, repetition: 1, plannedCell, e, n, g,
    profileSha256: h.runtime.profileSha256, strategy, boardId: researchHash({ own, memoSha }), inputId: caseId };
}

export function humanQuotes(out: Pick<Played, 'saves' | 'exchange' | 'trace' | 'answers'>): ComboQuote[] {
  const units = [...out.saves].reverse().find(s => s.state.inFlightTurn)?.state.inFlightTurn?.semanticUnits ?? [];
  const prestage = out.exchange.sent.filter(r => r.post.stage === 'prestage');
  const shown = prestage.flatMap(({ body }) => JSON.parse(JSON.parse(body.toString()).state).currentHuman);
  const rows: ComboQuote[] = units.map(({ turn, speaker, id, start, end, kind, source }) => ({
    turn, speaker, quoteId: id, start, end, kind, source,
    accepted: source === 'terra' && (units.length === 1 || kind === 'semantic_unit'), presented: shown.includes(id),
    selected: out.trace.research.prestage.replies.some(r => r.quoteId === id) ||
      out.trace.research.prestage.links.some(link => link.quoteId === id && link.relation !== 'unrelated') ||
      Object.values(out.answers).some(label => label.endsWith(id)) ||
      Object.entries(out.answers).some(([key, label]) => key === 'referent_m_' + id.slice(2) && label !== 'none'),
  }));
  return rows;
}
export function quotes(out: Played): ComboQuote[] {
  const rows = humanQuotes(out);
  for (const quoteId of out.state.pendingEvidence!.quotes) {
    const [, turn, start, end] = quoteId.split('_').map(Number);
    rows.push({ turn, speaker: 'ai', quoteId, start, end, kind: 'semantic_unit', source: 'terra',
      accepted: true, presented: null, selected: null });
  }
  return rows;
}
export function names(state: CandidateState) {
  return Object.keys(state.ledger).filter(id => state.ledger[id].status === 'agreed');
}
export function record(cell: ComboCell, out: Played, peer?: Played) {
  const { trace, state, exchange, seq, answers } = out;
  const citations = quotes(out);
  const turn: ComboTurn = {
    cell, turn: seq, requests: exchange.requests(peer?.exchange), quoteIds: citations.map(q => q.quoteId),
    choiceIds: Object.values(answers), planId: answers.turn_plan ?? null, intervention: !!trace.intervention.length,
    destinationId: trace.destination?.figureId ?? trace.destination?.issueId ?? null,
    publishedEventId: state.pendingEvidence!.eventId, namingBefore: names(out.before), namingAfter: names(state),
    completed: true, diagnosticAbort: null, missingStage: null,
  };
  return exchange.serialize(turn, citations);
}
