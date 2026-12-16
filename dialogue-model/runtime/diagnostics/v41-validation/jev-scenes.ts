import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createValidationTransport, openRemoteValidationProxy, ValidationTransportError } from '../v40-vision-validation/transport.ts';
import { readAgreed, type Capture } from './audit.ts';
import { privateRoot } from './capture.ts';
import { selectWithJev, type JevProxy, type JevResult } from './jev-selection.ts';
import { runV41Pair, v41CallOptions, visible, type Dispatch, type V41Scene } from './pair.ts';
import { comparisonRun, evaluationRun, loadTerraSide, sourceRun } from './replay-a.ts';
import { privateRepeatInput, privateSamples, probes, repeatProbes } from './scenes.ts';

type Messages = Capture['messages'];
type Saved = { wire: string; text: string };
function stop(code: string): never { throw new ValidationTransportError(code); }

// Replay the complete Terra side first, including both D16 conditions. For the new probes,
// collect A/B/C from the current trial instead. No model response is shared across trials.
export async function compareScene(scene: V41Scene, model: string, terra: Dispatch,
  choose: (messages: Messages) => Promise<JevResult>, generate: Dispatch, d16: boolean) {
  const original: Saved[] = [], generated: Saved[] = [];
  const decisions: Saved[] = [];
  const sources: string[] = [];
  let c: string | undefined, corrections = 0;
  const baseline = await runV41Pair(scene, model, async (stage, messages, ms) => {
    const wire = JSON.stringify({ stage, messages });
    if (stage === 'generation' && !d16 && original[0]?.wire === wire) {
      original.push(original[0]);
      return original[0].text;
    }
    const text = await terra(stage, messages, ms);
    if (stage === 'generation') original.push({ wire, text });
    else if (stage === 'selection') {
      if (c === undefined) c = wire;
      else corrections++;
    } else decisions.push({ wire, text });
    return text;
  });
  if (original.length !== 2) stop('baseline_generation');
  let attempted = false, unusable: string | undefined;
  const jev = await runV41Pair(scene, model, async (stage, messages, ms) => {
    const wire = JSON.stringify({ stage, messages });
    if (stage === 'recognition' || stage === 'evaluation') {
      const saved = decisions.shift();
      if (!saved || saved.wire !== wire) stop('pair_' + stage);
      return saved.text;
    }
    if (decisions.length) stop('pair_incomplete');
    if (stage === 'selection') {
      // The runtime can request a correction once. Jev never receives this second request.
      if (attempted) { unusable ??= 'jev_decode'; return ''; }
      if (c !== wire) stop('pair_selection');
      attempted = true;
      const result = await choose(messages);
      if ('unusable' in result) { unusable = result.unusable; return ''; }
      return result.text;
    }
    if (attempted !== (c !== undefined)) stop('pair_missing_selection');
    const index = sources.length;
    const same = original[index]?.wire === wire;
    const saved = same ? original[index] : original.find(r => r.wire === wire) ?? generated.find(r => r.wire === wire);
    if (saved) {
      sources.push(same ? 'same_condition' : 'shared');
      return saved.text;
    }
    const text = await generate(stage, messages, ms);
    generated.push({ wire, text });
    sources.push('new');
    return text;
  });
  for (const pair of [baseline, jev]) {
    if (pair.conditions.length !== 2 ||
        !isDeepStrictEqual(pair.conditions[0].decisionRequests, pair.conditions[1].decisionRequests)) stop('pair_replay');
  }
  if (sources.length !== 2 || (attempted && (jev.conditions[0].visual.trace.selection.status === 'unavailable') !== !!unusable))
    stop('pair_result');
  return { baseline, jev, sources, corrections, attempted, unusable, sharedTerraD: original[0] === original[1] };
}

const budgets = {
  '--jev-scenes': { jev: [45, 600_000, 0.05], terra: [80, 300_000, 12_000] },
  '--jev-repeat': { jev: [12, 150_000, 0.01], terra: [80, 500_000, 20_000] },
} as const;

export async function runJevScenes(mode: keyof typeof budgets, root: string, agreed: string,
  log: (file: string, row: unknown) => void) {
  const lines = readAgreed(agreed);
  const existing = mode === '--jev-scenes';
  const cases = existing ? probes(privateSamples(), 'v41') : repeatProbes(privateRepeatInput());
  if (cases.length !== (existing ? 24 : 3)) stop('scene_count');
  const replay = existing ? loadTerraSide(privateRoot) : undefined;
  const { jev: [calls, tokens, usd], terra: [maxCalls, input, output] } = budgets[mode];
  const remote = await openRemoteValidationProxy(root);
  const state = { trial: 0, id: '', repeat: 0, side: 'terra' };
  const totals = { calls: 0, input: 0, cost: 0, unusable: 0 };
  const failed = new Set<string>();
  let largestCost = 0;
  const api = createValidationTransport({ proxy: remote.proxy, expectedModel: remote.model,
    maxCalls, tokenLimits: { input, output }, record: row => log('usage.jsonl', { ...state, ...row }) });
  const status = (code: string) => console.log(JSON.stringify({ code, trial: state.trial, jev: totals,
    terra: { calls: api.calls, ...api.usage } }));
  try {
    const proxy = remote.proxy as typeof remote.proxy & JevProxy;
    const pin = await proxy.participantUsagePolicyV3() as { terraModelId: string; jevModelId: string };
    if (remote.model !== 'gpt-6.1-terra' || pin.terraModelId !== remote.model || !pin.jevModelId ||
        typeof proxy.participantUsageChoices !== 'function') stop('policy');
    const invoke: Dispatch = async (stage, messages, ms) => {
      const meta = { ...state, stage, seq: api.calls + 1 };
      log('requests.jsonl', { ...meta, messages });
      const reply = await api.complete({ messages }, { ...v41CallOptions(stage, ms),
        stage: stage === 'generation' ? undefined : stage });
      log('responses.jsonl', { ...meta, ...reply });
      if (api.stopped) stop(api.stopped);
      if (reply.serviceTier.requested !== 'fast' || reply.serviceTier.served !== 'fast') stop('tier_mismatch');
      return reply.text;
    };
    status('ready');
    for (const { scene } of cases) for (let repeat = 1; repeat <= 3; repeat++) {
      const key = { trial: ++state.trial, id: scene.id, repeat };
      Object.assign(state, key, { side: 'terra' });
      let digest = '', blocked = '';
      const metered: JevProxy = {
        async participantUsageChoices(payload, expectedModel) {
          const bytes = JSON.stringify(payload);
          digest = createHash('sha256').update(bytes).digest('hex');
          if (failed.has(digest)) blocked = 'jev_previous_failure';
          else if (totals.calls >= calls || totals.input + Buffer.byteLength(bytes) + 1024 > tokens ||
              totals.cost + largestCost >= usd) blocked = 'jev_budget';
          if (blocked) stop(blocked);
          totals.calls++;
          return proxy.participantUsageChoices(payload, expectedModel);
        },
      };
      const result = await compareScene(scene, remote.model, replay ? replay(key) : invoke,
        messages => selectWithJev(metered, pin.jevModelId, messages, {
          lines, check: wire => visible('selection', wire, scene.id, ''),
          write(row) {
            // selectWithJev catches RPC errors. A local refusal is a budget stop, never a paid failure.
            if (blocked) stop(blocked);
            log('jev-selection.jsonl', { ...key, record: row });
            const usage = row.usage;
            if (usage?.cost == null || usage.prompt_tokens == null) stop('jev_unknown_usage');
            totals.input += usage.prompt_tokens;
            totals.cost += usage.cost;
            largestCost = Math.max(largestCost, usage.cost);
            if (totals.input >= tokens || totals.cost >= usd || totals.calls >= calls) stop('jev_budget');
          },
        }), (...args) => { state.side = 'jev'; return invoke(...args); }, existing);
      if (result.unusable) { totals.unusable++; if (digest) failed.add(digest); }
      log('results.jsonl', { ...key, ...(existing && { sourceRun, evaluationRun, comparisonRun }), ...result });
      log('review.jsonl', { ...key, events: scene.publicTurns.map(t => [t.speaker, t.text]),
        terra: result.baseline.conditions.map(c => c.public), d: result.jev.conditions.map(c => c.public) });
      status('trial');
    }
    status('complete');
  } catch (error) {
    status(error instanceof ValidationTransportError ? error.code : 'runtime_or_binding');
    process.exitCode = 1;
  } finally { await remote.dispose(); }
}
