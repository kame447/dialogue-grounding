import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createV40TurnRuntime } from '../../jev-strategy-trial/participant-runtime.ts';
import { resolveV40 } from '../../jev-strategy-trial/v40-profile.ts';
import { currentNamingAgreement } from '../../jev-strategy-trial/naming.ts';
import type { CandidateState } from '../../jev-strategy-trial/extraction-contract.ts';
import { snapshotObservationInput, validateObservationMemo } from '../../observation/observe.ts';
import type { ObservationInput, ObservationMemo } from '../../observation/contract.ts';
import { researchHash } from '../../v2/research-profile.ts';
import type { V26Event } from '../../v26/state.ts';
import type { Strategy } from '../../v26/contract.ts';
import { profileFor } from '../v38-naming-live.mjs';
import { createValidationTransport, openRemoteValidationProxy, ValidationTransportError, type CallRecord } from './transport.ts';

type RuntimeInput = Readonly<{
  provenance: 'synthetic_dialogue_real_board';
  own: ObservationInput;
  observationMemo: ObservationMemo;
  turns: readonly Readonly<{ human: string; agreed?: { figure: string; name: string }; noNewGap?: true; manualReview: readonly string[] }>[];
}>;
type Api = ReturnType<typeof createValidationTransport>;
const safeCode = (error: unknown) => error instanceof ValidationTransportError ? error.code :
  error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[a-z_]{2,64}$/u.test(error.code) ? error.code : 'runtime';

/** Fresh runtime state per condition; every published turn is restored through the actual snapshot validator. */
export async function runRuntimeSession(input: RuntimeInput, strategy: Strategy, api: Api, model: string,
  persist: (name: string, value: unknown) => void = () => {}) {
  const own = snapshotObservationInput(input.own);
  const memo = validateObservationMemo(input.observationMemo, own);
  const baseline = JSON.stringify(memo);
  const profile = profileFor(own);
  const resolved = resolveV40({ profile, modelPin: { schemaVersion: 'participant_model_pin_v3',
    terraModelId: model, jevModelId: 'typesafe/jev-1.14-20261014' }, rotationMode: 'relative_90_180_270',
    terraServiceTierPolicy: 'terra_tier_pre_publication_fast_v1' });
  const events: V26Event[] = [{ id: 'event-1', seq: 1, speaker: 'ai', nonReferential: true, text: 'どれから話そう？' }];
  const traces: object[] = [], turns = [];
  let observations = 0, persisted = 0;
  const callStart = api.calls;
  const make = () => createV40TurnRuntime({ own, strategy, resolved, timeouts: profile.timeouts,
    observer: { async observeAll() { observations++; return structuredClone(memo); }, async reobserve() { throw new ValidationTransportError('unexpected_reobserve'); } },
    async onPersistInFlight(snapshot) { persisted++; persist('inflight', snapshot); },
    onJevTurnTrace(trace) { traces.push(structuredClone(trace)); },
    client: { async complete(messages, options) {
      if (!['visual_decision', 'generation'].includes(options.phase)) throw new ValidationTransportError('unexpected_phase');
      const wire = JSON.stringify(messages);
      if (/synthetic_dialogue_real_board|manualReview|"agreed":/u.test(wire)) throw new ValidationTransportError('oracle_leak');
      return api.complete({ messages }, { ...options, transportPhase: options.phase === 'visual_decision' ? 'local_extraction' : options.phase });
    } },
  });
  let runtime = make(), state = await runtime.initializePrivateState() as CandidateState;
  for (let i = 0; i < input.turns.length; i++) {
    const script = input.turns[i], started = performance.now(), beforeCalls = api.calls;
    const humanSeq = events.length + 1;
    events.push({ id: `event-${humanSeq}`, seq: humanSeq, speaker: 'human', text: script.human });
    try {
      const result = await runtime.runAiTurn({ events, lastEventId: `event-${humanSeq}`, privateState: state, requestSeq: i + 1 });
      const aiSeq = events.length + 1;
      events.push({ id: `event-${aiSeq}`, seq: aiSeq, speaker: 'ai', text: result.text });
      state = result.privateState as CandidateState;
      const memory = state.trialState!.memory;
      const trace = traces.at(-1) as { research?: { visualDecision?: { status?: string; gaps?: unknown[] } } } | undefined;
      const checks = [
        { key: 'published', pass: !!result.text.trim() },
        { key: 'private_reports_hidden', pass: !/##(?:採用|合意|提案|撤回|見送り)/u.test(result.text) },
        { key: 'visual_assessed', pass: trace?.research?.visualDecision?.status === 'ok' },
        { key: 'no_deferred_extraction', pass: state.deferredAiExtraction === null && state.pendingEvidence?.status === 'assessed' },
      ];
      if (script.agreed) checks.push({ key: 'agreed_literal_name', pass:
        currentNamingAgreement(memory.naming, script.agreed.figure)?.proposal.name === script.agreed.name });
      if (script.noNewGap) checks.push({ key: 'ordinary_not_gap', pass: trace?.research?.visualDecision?.gaps?.length === 0 });
      const saved = runtime.snapshot(state);
      const original = JSON.stringify(saved);
      runtime = make();
      state = runtime.restorePrivateState(saved, events, researchHash(memo));
      checks.push({ key: 'restart_exact', pass: JSON.stringify(runtime.snapshot(state)) === original });
      checks.push({ key: 'memo_preserved', pass: JSON.stringify(memo) === baseline });
      turns.push({ index: i + 1, status: 'published', calls: api.calls - beforeCalls, elapsedMs: Math.round(performance.now() - started),
        checks, pass: checks.every(check => check.pass), public: result.text, publicChars: Array.from(result.text).length,
        naming: memory.naming, trace, manualReview: script.manualReview });
      persist('snapshot', { snapshot: runtime.snapshot(state), events, observationMemoSha256: researchHash(memo) });
      persist('partial', { strategy, turns, observations, persisted });
    } catch (error) {
      turns.push({ index: i + 1, status: 'failed', pass: false, code: safeCode(error), calls: api.calls - beforeCalls,
        elapsedMs: Math.round(performance.now() - started), checks: [], trace: traces.at(-1) ?? null });
      break;
    }
  }
  return { strategy, provenance: input.provenance, calls: api.calls - callStart, observations, persisted,
    pass: turns.length === input.turns.length && turns.every(turn => turn.pass) && observations === 1,
    turns, events, snapshot: runtime.snapshot(state), profileSha256: resolved.pin.profileSha256 };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 5 || args[0] !== '--execute-live' || args[1] !== '--input' || args[3] !== '--out') throw new ValidationTransportError('arguments');
  const input = JSON.parse(readFileSync(resolve(args[2]), 'utf8')) as RuntimeInput;
  if (input.provenance !== 'synthetic_dialogue_real_board' || !Array.isArray(input.turns) || !input.turns.length || input.turns.length > 30 ||
      input.turns.some(row => typeof row.human !== 'string' || !row.human.trim() || row.human.length > 2000)) throw new ValidationTransportError('input');
  const out = resolve(args[4]); process.umask(0o077); mkdirSync(out, { recursive: true, mode: 0o700 });
  const fd = openSync(join(out, 'calls.jsonl'), 'wx', 0o600);
  const rows: CallRecord[] = [];
  let remote: Awaited<ReturnType<typeof openRemoteValidationProxy>> | undefined, api: Api | undefined;
  let currentStrategy: Strategy | null = null;
  const save = (name: string, value: unknown) => writeFileSync(join(out, `${currentStrategy ?? 'run'}-${name}.json`), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  try {
    remote = await openRemoteValidationProxy(out);
    api = createValidationTransport({ proxy: remote.proxy, expectedModel: remote.model, maxCalls: 600,
      record(row) { rows.push(row); writeFileSync(fd, JSON.stringify({ strategy: currentStrategy, ...row }) + '\n'); fsyncSync(fd); } });
    save('protocol', { provenance: input.provenance, model: remote.model, inputSha256: researchHash(input),
      ownImageSha256: researchHash(input.own.ownImage), memoChars: JSON.stringify(input.observationMemo).length, figures: input.own.ownAnchors.length,
      expected: input.turns, decisionFormat: 'prompt_json', transportPhase: 'local_extraction', restoredAfterEveryTurn: true });
    const sessions = [];
    for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
      currentStrategy = strategy;
      const result = await runRuntimeSession(input, strategy, api, remote.model, save);
      sessions.push(result); save('result', result);
      console.log(JSON.stringify({ strategy, pass: result.pass, calls: result.calls, published: result.turns.filter(t => t.status === 'published').length,
        failed: result.turns.filter(t => !t.pass).map(t => ({ index: t.index, code: 'code' in t ? t.code : null, checks: t.checks.filter(c => !c.pass).map(c => c.key) })) }));
    }
    await api.flush();
    const summary = { pass: sessions.every(s => s.pass), calls: api.calls, usage: api.usage,
      timings: ['visual_decision', 'generation'].map(phase => {
        const calls = rows.filter(r => r.event === 'settle' && r.phase === phase), times = calls.map(r => r.elapsedMs!).sort((a, b) => a - b);
        return { phase, count: calls.length, meanMs: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null,
          medianMs: times.length ? times.length % 2 ? times[Math.floor(times.length / 2)] : (times[times.length / 2 - 1] + times[times.length / 2]) / 2 : null,
          maxMs: times.at(-1) ?? null, errors: calls.filter(r => r.error).length };
      }) };
    currentStrategy = null; save('summary', summary); console.log(JSON.stringify(summary));
    if (!summary.pass) process.exitCode = 2;
  } finally { await api?.flush(); closeSync(fd); await remote?.dispose(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(JSON.stringify({ code: safeCode(error) })); process.exitCode = 1; });
}
