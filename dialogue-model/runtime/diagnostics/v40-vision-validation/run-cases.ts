import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTrialTurns } from '../../jev-strategy-trial/turn.ts';
import { buildRotationMemoryComparisonIndex } from '../../jev-strategy-trial/rotation-memory-comparison.ts';
import { currentNamingAgreement } from '../../jev-strategy-trial/naming.ts';
import { V38_DEFAULT_VARIANT } from '../../jev-strategy-trial/v38-variant.ts';
import { resolveWorkerV39 } from '../../../../workers/tangram-experiment/src/participant-runtime.ts';
import type { Strategy } from '../../v26/contract.ts';
import { mechanismBoard, TASK, validationScenes, type ValidationScene } from './cases.ts';
import { createValidationTransport, openRemoteValidationProxy, ValidationTransportError, type CallRecord } from './transport.ts';

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type Check = { key: string; pass: boolean; actual?: unknown; expected?: unknown };
type Generated = Awaited<ReturnType<ReturnType<typeof createTrialTurns>['stages']['generateStagedTurn']>>;
type Prepared = Awaited<ReturnType<ReturnType<typeof createTrialTurns>['prepareTurn']>>;
type Api = ReturnType<typeof createValidationTransport>;

export function evaluateCase(scene: ValidationScene, prepared: Prepared, result: Generated, priorUnchanged: boolean): Check[] {
  const expected = scene.expected, visual = prepared.visualDecision;
  const naming = result.state.memory.naming;
  const checks: Check[] = [
    { key: 'published', pass: !!result.published.text.trim() },
    { key: 'assessed', pass: visual?.trace.status === 'ok', actual: visual?.trace.status ?? null },
    { key: 'private_reports_hidden', pass: !/##(?:採用|合意|提案|撤回|見送り)/u.test(result.published.text) },
    { key: 'prior_immutable', pass: priorUnchanged },
  ];
  if (expected.target) checks.push({ key: 'current_target', pass: visual?.summary.target.center === expected.target,
    actual: visual?.summary.target.center ?? null, expected: expected.target });
  if (expected.noNewGap) checks.push({ key: 'ordinary_not_gap', pass: visual?.trace.gaps.length === 0,
    actual: visual?.trace.gaps.length ?? null, expected: 0 });
  if (expected.gapRequired) checks.push({ key: 'real_discrepancy_recognized', pass: (visual?.trace.gaps.length ?? 0) > 0,
    actual: visual?.trace.gaps.length ?? null });
  if (expected.name) {
    const agreed = currentNamingAgreement(naming, expected.target!)?.proposal.name ?? null;
    checks.push({ key: 'agreed_literal_name', pass: agreed === expected.name, actual: agreed, expected: expected.name });
  }
  if (expected.noHumanProposal) {
    const at = scene.publicTurns.at(-1)!.turn;
    const proposals = naming.proposals.filter(p => p.proposedBy === 'human' && p.turn >= at);
    const sources = naming.humanSources?.filter(p => p.quoteId.startsWith(`q_${at}_`)) ?? [];
    checks.push({ key: 'construal_not_name', pass: proposals.length === 0 && sources.length === 0, actual: proposals.length + sources.length });
  }
  if (expected.retainedName) {
    const agreed = currentNamingAgreement(naming, expected.retainedName.figure)?.proposal.name ?? null;
    checks.push({ key: 'other_agreement_preserved', pass: agreed === expected.retainedName.name, actual: agreed, expected: expected.retainedName.name });
  }
  if (expected.previousNameInHistory) checks.push({ key: 'old_name_history',
    pass: naming.agreements.some(a => a.proposal.name === expected.previousNameInHistory) &&
      naming.withdrawals.some(w => w.agreement.proposal.name === expected.previousNameInHistory) });
  if (expected.correctedSourceQuoteId) {
    const updated = naming.humanSources?.find(source => source.quoteId === expected.correctedSourceQuoteId);
    checks.push({ key: 'same_proposal_corrected', pass: updated?.span?.name === expected.name && updated?.figureId === expected.target,
      actual: updated ? { name: updated.span?.name, figure: updated.figureId } : null });
  }
  if (expected.minMemoryChars) {
    const beforeChars = JSON.stringify(scene.prior).length;
    checks.push({ key: 'stress_precondition', pass: beforeChars > expected.minMemoryChars, actual: beforeChars, expected: expected.minMemoryChars });
    checks.push({ key: 'input_reduction_recorded', pass: !!visual?.trace.inputBudget, actual: visual?.trace.inputBudget ?? null });
    checks.push({ key: 'generation_reduction_recorded', pass: !!result.generationInputBudget || !!result.historyWindow?.omitted.length });
    checks.push({ key: 'old_memory_kept', pass: scene.prior.issues.every(i => result.state.memory.issues.some(next => next.id === i.id)) });
  }
  if (scene.id === 'comparison-reference') checks.push({ key: 'comparison_separate', pass:
    !!visual?.summary.target.comparisonFigures.includes(expected.retainedName!.figure) &&
    !visual?.summary.target.figures.includes(expected.retainedName!.figure) });
  return checks;
}

/** Each condition receives the same real visual decision; only the externally projected plan may differ. */
export async function runCasePair(scene: ValidationScene, api: Api, model: string, board = mechanismBoard()) {
  const pin = { schemaVersion: 'participant_model_pin_v3' as const, terraModelId: model, jevModelId: 'typesafe/jev-1.14-20261014' };
  const { binding } = resolveWorkerV39({ modelPin: pin, rotationMode: 'relative_90_180_270' });
  const trial = { ...board, comparisonIndex: buildRotationMemoryComparisonIndex(board.observationMemo),
    approval: { sha256: sha({ scene: scene.id, own: board.own }), progressMode: 'facts_and_judgment' as const,
      namingAuthority: 'jev_permit' as const, planStateMode: 'compact_with_evidence' as const,
      timeouts: { localMs: 45_000, decisionMs: 15_000, observationMs: 85_000, generationMs: 40_000 } } };
  const captured: { hash: string; raw: string }[] = [];
  const conditions = [];
  const callStart = api.calls;
  for (const strategy of ['bypass-enabled', 'repair-first'] as const satisfies readonly Strategy[]) {
    const prior = structuredClone(scene.prior), before = JSON.stringify(prior);
    const requestChecks: Check[] = [];
    let replayIndex = 0;
    const turns = createTrialTurns(trial, {
      async jev() { throw Error('unexpected_jev'); },
      async extractSemanticUnits() { throw Error('unexpected_extraction'); },
      async decideVisual(request, options) {
        const wire = JSON.stringify(request.messages);
        const images = request.messages.flatMap(message => Array.isArray(message.content)
          ? message.content.filter(part => part.type === 'image_url').map(part => part.image_url.url) : []);
        requestChecks.push({ key: 'own_image_present', pass: images.length === 1 && images[0] === `data:image/png;base64,${board.own.ownImage.base64}` });
        requestChecks.push({ key: 'condition_and_oracle_hidden', pass: !/bypass-enabled|repair-first|synthetic_mechanism|private_log_prefix|naturalness_review_required/u.test(wire) });
        const hash = sha(request.messages);
        if (strategy === 'repair-first') {
          const saved = captured[replayIndex++];
          if (!saved || saved.hash !== hash) throw new ValidationTransportError('decision_replay');
          return saved.raw;
        }
        const reply = await api.complete(request, { ...options, phase: 'visual_decision', transportPhase: 'local_extraction' });
        captured.push({ hash, raw: reply.text });
        return reply.text;
      },
      async generate(request, options) {
        if (scene.expected.minMemoryChars) {
          const chars = request.messages.reduce((total, message) => total + (typeof message.content === 'string' ? message.content.length :
            message.content.reduce((sum, part) => sum + (part.type === 'text' ? part.text.length : 0), 0)), 0);
          requestChecks.push({ key: 'generation_input_bounded', pass: chars <= 40_000, actual: chars, expected: 40_000 });
        }
        return (await api.complete(request, { ...options, phase: 'generation' })).text;
      },
    }, { agreedFixes: true, v38: { variant: V38_DEFAULT_VARIANT, orientation: 'differs', participantV39: true, combo: binding.text } });
    const started = performance.now();
    try {
      const prepared = await turns.prepareTurn({ task: TASK, publicTurns: scene.publicTurns, prior, previousAttention: scene.previousAttention });
      if (!prepared.visualDecision) throw new ValidationTransportError('visual_missing');
      const generated = await turns.stages.generateStagedTurn(prepared, prepared.visualDecision.selected, strategy);
      const checks = [...requestChecks, ...evaluateCase(scene, prepared, generated, JSON.stringify(prior) === before)];
      checks.push({ key: 'condition_intervention', pass: strategy !== 'repair-first' || generated.projection.execution.issues.every(i =>
        !(['hold', 'carry'].includes(i.action.kind) && 'origin' in i.action && i.action.origin?.kind === 'ai')) });
      conditions.push({ strategy, status: 'published' as const, elapsedMs: Math.round(performance.now() - started), checks,
        pass: checks.every(c => c.pass), manualReview: scene.expected.naturalness, public: generated.published.text,
        publicChars: Array.from(generated.published.text).length, visual: prepared.visualDecision,
        projection: generated.projection, naming: generated.state.memory.naming,
        generationInputBudget: generated.generationInputBudget ?? null, generationHistoryWindow: generated.historyWindow ?? null,
        retainedIssueCount: generated.state.memory.issues.length,
        decisionReplayed: strategy === 'repair-first',
      });
    } catch (error) {
      conditions.push({ strategy, status: 'failed' as const, pass: false, elapsedMs: Math.round(performance.now() - started),
        code: error instanceof ValidationTransportError ? error.code : 'runtime', checks: requestChecks });
    }
  }
  return { caseId: scene.id, provenance: scene.provenance, calls: api.calls - callStart,
    generatedDecisions: captured.length, decisionOutputs: captured.map(call => call.raw), conditions, pass: conditions.every(c => c.pass) };
}

function cli() {
  const args = process.argv.slice(2);
  if (args[0] !== '--execute-live') throw new ValidationTransportError('explicit_mode');
  const pairs = new Map<string, string>();
  for (let i = 1; i < args.length; i += 2) {
    if (!['--out', '--only', '--repeat'].includes(args[i]) || !args[i + 1] || pairs.has(args[i])) throw new ValidationTransportError('arguments');
    pairs.set(args[i], args[i + 1]);
  }
  const out = pairs.get('--out'), repeat = Number(pairs.get('--repeat') ?? 1);
  if (!out || !Number.isSafeInteger(repeat) || repeat < 1 || repeat > 5) throw new ValidationTransportError('arguments');
  const only = pairs.get('--only')?.split(',');
  const all = validationScenes();
  if (only?.some(id => !all.some(scene => scene.id === id))) throw new ValidationTransportError('case');
  return { out: resolve(out), repeat, scenes: only ? all.filter(scene => only.includes(scene.id)) : all };
}

async function main() {
  const { out, repeat, scenes } = cli();
  process.umask(0o077);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const fd = openSync(join(out, 'calls.jsonl'), 'wx', 0o600);
  let remote: Awaited<ReturnType<typeof openRemoteValidationProxy>> | undefined;
  let current: { caseId: string; rep: number } | null = null;
  const rows: CallRecord[] = [];
  try {
    remote = await openRemoteValidationProxy(out);
    const api = createValidationTransport({ proxy: remote.proxy, expectedModel: remote.model, maxCalls: 600,
      record(row) { rows.push(row); writeFileSync(fd, JSON.stringify({ ...current, ...row }) + '\n'); fsyncSync(fd); } });
    const results = [];
    writeFileSync(join(out, 'protocol.json'), JSON.stringify({ schema: 'v40_synthetic_validation_v1', model: remote.model,
      decisionFormat: 'prompt_json', logicalPhase: 'visual_decision', transportPhase: 'local_extraction',
      scenes: scenes.map(s => ({ id: s.id, provenance: s.provenance, expected: s.expected })), repeat, maxCalls: 600 }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    for (let rep = 1; rep <= repeat; rep++) for (const scene of scenes) {
      current = { caseId: scene.id, rep };
      const result = await runCasePair(scene, api, remote.model);
      results.push({ rep, ...result });
      writeFileSync(join(out, 'results.json'), JSON.stringify({ model: remote.model, calls: api.calls, usage: api.usage, results }, null, 2) + '\n', { mode: 0o600 });
      console.log(JSON.stringify({ caseId: scene.id, rep, pass: result.pass, calls: result.calls,
        failed: result.conditions.flatMap(condition => condition.checks.filter(c => !c.pass).map(c => ({ strategy: condition.strategy, key: c.key }))) }));
    }
    await api.flush();
    const summary = { cases: results.length, passed: results.filter(row => row.pass).length, calls: api.calls, usage: api.usage,
      stages: ['visual_decision', 'generation'].map(phase => {
        const calls = rows.filter(r => r.event === 'settle' && r.phase === phase);
        const times = calls.map(r => r.elapsedMs!).sort((a, b) => a - b);
        return { phase, count: calls.length, meanMs: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null,
          medianMs: times.length ? times.length % 2 ? times[Math.floor(times.length / 2)] : (times[times.length / 2 - 1] + times[times.length / 2]) / 2 : null,
          maxMs: times.at(-1) ?? null, errors: calls.filter(row => row.error).length };
      }) };
    writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify(summary));
    if (summary.passed !== summary.cases) process.exitCode = 2;
  } finally { closeSync(fd); await remote?.dispose(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(JSON.stringify({ code: error instanceof ValidationTransportError ? error.code : 'validation_failed' })); process.exitCode = 1; });
}
