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
import { createValidationTransport, openRemoteValidationProxy, stageTimings, ValidationTransportError, type CallRecord } from './transport.ts';
import { V41_RECOGNITION_VERSION } from '../../jev-strategy-trial/visual-contract.ts';
import type { VisualDecisionRequest } from '../../jev-strategy-trial/visual-contract.ts';

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type Check = { key: string; pass: boolean; actual?: unknown; expected?: unknown };
type Generated = Awaited<ReturnType<ReturnType<typeof createTrialTurns>['stages']['generateStagedTurn']>>;
type Prepared = Awaited<ReturnType<ReturnType<typeof createTrialTurns>['prepareTurn']>>;
type Api = ReturnType<typeof createValidationTransport>;
type DecisionStamp = { stage: 'recognition'; hash: string };
const limits = { maxCalls: 200, tokenLimits: { input: 1_500_000, output: 60_000 } };
const directives = {
  repair_now: '今の疑問や食い違いを解消するため',
  hold: '保留する点には追加の特徴や質問を足さないでください',
  carry: '判断を確定しないまま別の図形や論点に取り組んでください',
  revisit: '今のやり取りの区切りで再び扱ってください',
  practical: 'この手番で名前を決める必要はありません',
};

export function evaluateCase(scene: ValidationScene, prepared: Prepared, result: Generated, priorUnchanged: boolean): Check[] {
  const expected = scene.expected, visual = prepared.visualDecision;
  const naming = result.state.memory.naming;
  const selection = visual?.trace.selection;
  const checks: Check[] = [
    { key: 'published', pass: !!result.published.text.trim() },
    { key: 'assessed', pass: visual?.trace.status === 'ok', actual: visual?.trace.status ?? null },
    { key: 'private_reports_hidden', pass: !/##(?:採用|合意|提案|撤回|見送り)/u.test(result.published.text) },
    { key: 'prior_immutable', pass: priorUnchanged },
  ];
  if (visual?.trace.version === V41_RECOGNITION_VERSION) checks.push({ key: 'selection_assessed',
    pass: selection?.status === 'ok' || selection?.status === 'not_called', actual: selection?.status });
  if (visual?.trace.version === V41_RECOGNITION_VERSION && expected.selection) checks.push({ key: 'selection_trigger', expected: expected.selection,
    actual: selection?.reasons[0] ?? selection?.status, pass: expected.selection === 'not_called'
      ? selection?.status === 'not_called' : selection?.status === 'ok' && selection.reasons.includes(expected.selection) });
  if (expected.control === 'no_repeat_hold') checks.push({ key: 'prior_hold_respected',
    pass: result.projection.execution.issues.every(i => i.action.kind !== 'hold' || i.action.origin.kind !== 'ai') });
  if (expected.control === 'no_carry') checks.push({ key: 'no_carry_after_progress',
    pass: selection ? selection.handling.every(i => i.action !== 'carry') :
      visual?.selected.plan.issues.every(i => i.action.kind !== 'carry') === true });
  if (expected.control === 'no_revisit') checks.push({ key: 'no_unrelated_revisit', pass: selection ? selection.movement !== 'revisit' :
    !!visual && visual.selected.plan.root.kind !== 'revisit' });
  if (expected.optionalName) checks.push({ key: 'optional_name', pass: result.requiredNameFigures.length === 0, actual: result.requiredNameFigures });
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
  const captured: (DecisionStamp & { raw: string })[] = [];
  const conditions = [];
  const callStart = api.calls;
  for (const strategy of ['bypass-enabled', 'repair-first'] as const satisfies readonly Strategy[]) {
    const prior = structuredClone(scene.prior), before = JSON.stringify(prior);
    const requestChecks: Check[] = [];
    const decisionRequests: DecisionStamp[] = [];
    let generationHash = '';
    let instructions: string[] = [];
    function checkVisibility(messages: VisualDecisionRequest['messages']) {
      const wire = messages.flatMap(({ content }) => typeof content === 'string' ? [content]
        : content.flatMap(part => part.type === 'text' ? [part.text] : [])).join('\n');
      const hidden = !/bypass-enabled|repair-first|synthetic_mechanism|private_log_prefix|naturalness_review_required|manualReview|gapRequired|noNewGap|optionalName|no_repeat_hold|no_carry|no_revisit|"(?:condition|strategy|expected|naturalness)"\s*:/u.test(wire)
        && (scene.provenance !== 'synthetic_mechanism' || !wire.includes(scene.id));
      requestChecks.push({ key: 'condition_and_oracle_hidden', pass: hidden });
      if (!hidden) throw new ValidationTransportError('oracle_leak');
      return wire;
    }
    const turns = createTrialTurns(trial, {
      async jev() { throw Error('unexpected_jev'); },
      async extractSemanticUnits() { throw Error('unexpected_extraction'); },
      async decideVisual(request, options) {
        const images = request.messages.flatMap(message => Array.isArray(message.content)
          ? message.content.filter(part => part.type === 'image_url').map(part => part.image_url.url) : []);
        // The v40 decision is a single call. 'recognition' is only a diagnostic label.
        const stage = 'recognition';
        const valid = !request.stage && images.length === 1 &&
          images[0] === `data:${board.own.ownImage.mimeType};base64,${board.own.ownImage.base64}`;
        requestChecks.push({ key: 'own_image_present', pass: valid, actual: images.length });
        if (!valid) throw new ValidationTransportError('image');
        checkVisibility(request.messages);
        const hash = sha(request);
        decisionRequests.push({ stage, hash });
        if (strategy === 'repair-first') {
          const saved = captured[decisionRequests.length - 1];
          if (!saved || saved.stage !== stage || saved.hash !== hash) throw new ValidationTransportError('decision_replay');
          return saved.raw;
        }
        const reply = await api.complete(request, { ...options, stage, phase: 'visual_decision', transportPhase: 'local_extraction' });
        captured.push({ stage, hash, raw: reply.text });
        return reply.text;
      },
      async generate(request, options) {
        const wire = checkVisibility(request.messages);
        generationHash = sha(request.messages);
        instructions = Object.entries(directives).filter(([, marker]) => wire.includes(marker)).map(([action]) => action);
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
      // prepareTurn can recover a port error as unavailable. Require the complete
      // sequence, including contract repairs, before publishing either condition.
      const matched = decisionRequests.length === captured.length && decisionRequests.every(({ stage, hash }, i) =>
        stage === captured[i].stage && hash === captured[i].hash);
      requestChecks.push({ key: 'decision_sequence', pass: matched });
      if (!matched || requestChecks.some(check => !check.pass)) throw new ValidationTransportError(api.stopped ?? 'decision_replay');
      if (!prepared.visualDecision) throw new ValidationTransportError('visual_missing');
      const generated = await turns.stages.generateStagedTurn(prepared, prepared.visualDecision.selected, strategy);
      const checks = [...requestChecks, ...evaluateCase(scene, prepared, generated, JSON.stringify(prior) === before)];
      const execution = generated.projection.execution;
      const planned = prepared.visualDecision.selected.plan;
      checks.push({ key: 'condition_intervention', pass: planned.issues.every(({ subject, action }) => {
        const replace = strategy === 'repair-first' && (action.kind === 'hold' || action.kind === 'carry') && action.origin.kind === 'ai';
        return execution.issues.find(i => i.subject.id === subject.id)?.action.kind === (replace ? 'repair_now' : action.kind);
      }) });
      const required: string[] = execution.issues.flatMap(({ action }) =>
        (action.kind === 'hold' || action.kind === 'carry') && action.origin.kind === 'human' ? [] :
          Object.hasOwn(directives, action.kind) ? [action.kind] : []);
      if (execution.root.kind === 'revisit') required.push('revisit');
      checks.push({ key: 'generation_directives', pass: required.every(action => instructions.includes(action)),
        expected: required, actual: instructions });
      const first = conditions[0];
      if (first?.status === 'published') checks.push({ key: 'generation_difference',
        pass: (generationHash !== first.generationHash) === (generated.projection.changes.length > 0) });
      conditions.push({ strategy, status: 'published' as const, elapsedMs: Math.round(performance.now() - started), checks,
        decisionRequests, generationHash,
        pass: checks.every(c => c.pass), manualReview: scene.expected.naturalness, public: generated.published.text,
        publicChars: Array.from(generated.published.text).length, visual: prepared.visualDecision,
        projection: generated.projection, naming: generated.state.memory.naming,
        generationInputBudget: generated.generationInputBudget ?? null, generationHistoryWindow: generated.historyWindow ?? null,
        retainedIssueCount: generated.state.memory.issues.length,
        decisionReplayed: strategy === 'repair-first',
      });
    } catch (error) {
      conditions.push({ strategy, status: 'failed' as const, pass: false, elapsedMs: Math.round(performance.now() - started),
        code: error instanceof ValidationTransportError ? error.code : 'runtime', checks: requestChecks, decisionRequests });
    }
    if (api.stopped) break;
  }
  return { caseId: scene.id, provenance: scene.provenance, calls: api.calls - callStart,
    generatedDecisions: captured.length, decisionOutputs: captured.map(call => call.raw), conditions,
    pass: conditions.length === 2 && conditions.every(c => c.pass) };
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
    const api = createValidationTransport({ proxy: remote.proxy, expectedModel: remote.model, ...limits,
      record(row) { rows.push(row); writeFileSync(fd, JSON.stringify({ ...current, ...row }) + '\n'); fsyncSync(fd); } });
    const results = [];
    writeFileSync(join(out, 'protocol.json'), JSON.stringify({ schema: 'v40_synthetic_validation_v1', model: remote.model,
      decisionFormat: 'prompt_json', logicalPhase: 'visual_decision', transportPhase: 'local_extraction',
      scenes: scenes.map(s => ({ id: s.id, provenance: s.provenance, expected: s.expected })), repeat, ...limits }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    repetitions: for (let rep = 1; rep <= repeat; rep++) for (const scene of scenes) {
      current = { caseId: scene.id, rep };
      const rowStart = rows.length;
      const result = await runCasePair(scene, api, remote.model);
      results.push({ rep, ...result, stages: stageTimings(rows.slice(rowStart)) });
      writeFileSync(join(out, 'results.json'), JSON.stringify({ model: remote.model, calls: api.calls, usage: api.usage, results }, null, 2) + '\n', { mode: 0o600 });
      console.log(JSON.stringify({ caseId: scene.id, rep, pass: result.pass, calls: result.calls,
        failed: result.conditions.flatMap(condition => condition.checks.filter(c => !c.pass).map(c => ({ strategy: condition.strategy, key: c.key }))) }));
      if (api.stopped) break repetitions;
    }
    await api.flush();
    const summary = { cases: results.length, passed: results.filter(row => row.pass).length, calls: api.calls, usage: api.usage,
      stopped: api.stopped, stages: stageTimings(rows) };
    writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify(summary));
    if (summary.stopped || summary.passed !== summary.cases) process.exitCode = 2;
  } finally { closeSync(fd); await remote?.dispose(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(JSON.stringify({ code: error instanceof ValidationTransportError ? error.code : 'validation_failed' })); process.exitCode = 1; });
}
