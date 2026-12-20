// Limited real-API check of v41 B on cases cut from real dialogue (brief v41-real-dialogue v1.0). A, C and D are never called.
// From the repository root, on a clean reviewed tree, with the frozen private plan:
// node dialogue-model/runtime/diagnostics/v41-validation/b-real-live.ts --plan <plan.json> <sha256>
// node dialogue-model/runtime/diagnostics/v41-validation/b-real-live.ts --execute-live b-real-YYYYMMDD-HHMMSS --tree <tree> --plan <plan.json> <sha256>
// Limits (operator mail #31505, separate from earlier runs): at most 12 calls including repairs, 250,000 input and 16,000 output tokens.
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ValidationTransportError } from '../v40-vision-validation/transport.ts';
import { B_PRICE, executeBLive, prepareBCases, type BLimits } from './b-live.ts';
import { loadRealPlan } from './b-real-cases.ts';

export const B_REAL_LIMITS: BLimits = Object.freeze({ calls: 12, input: 250_000, output: 16_000, timeoutMs: 120_000, outputReserve: 4096 });
export const bRealPrivateRoot = join(homedir(), 'Research/dialogue-grounding/private-runs/v41-20261218-b-real');
function stop(code: string): never { throw new ValidationTransportError(code); }

/** SHA-256 of the exact messages of one B request. */
export const requestSha256 = (messages: readonly unknown[]) => createHash('sha256').update(JSON.stringify(messages)).digest('hex');

/**
 * Every sendable case passes the B-only gate and its mechanical check; every other case must stay off the B route.
 * A pinned image or request hash must equal the rebuilt one. A frozen plan (`frozen`, required to send) pins all of them.
 */
export function prepareRealPlan(planPath: string, planSha256: string, frozen = false) {
  const { plan, cases, routes, boards } = loadRealPlan(planPath, planSha256);
  if (routes.some(r => r.evaluation)) stop('route_mismatch');
  const prepared = prepareBCases(cases);
  if (prepared.reduce((n, p) => n + p.c.repeats, 0) > B_REAL_LIMITS.calls) stop('plan_budget');
  if (frozen && Object.values(plan.sources).some(s => s.boardSha256 === undefined)) stop('board_hash_missing');
  const requests: Record<string, string> = {};
  for (const p of prepared) {
    const pinned = plan.cases.find(c => c.id === p.c.id)!.requestSha256;
    requests[p.c.id] = requestSha256(p.request.messages);
    if (pinned === undefined ? frozen : pinned !== requests[p.c.id]) stop('request_hash:' + p.c.id);
  }
  return { plan, prepared, routes, boards, requests };
}

async function main(args: string[]) {
  if (args.length === 3 && args[0] === '--plan') {
    const { prepared, routes, boards, requests } = prepareRealPlan(args[1], args[2]);
    console.log(JSON.stringify({ limits: B_REAL_LIMITS, initialCalls: prepared.reduce((n, p) => n + p.c.repeats, 0),
      cases: prepared.map(p => ({ id: p.c.id, repeats: p.c.repeats, basis: p.c.expected.basis, chars: p.chars, bytes: p.bytes,
        publicTurns: p.c.publicTurns.length, requestSha256: requests[p.c.id] })), offRoute: routes, boards }));
    return;
  }
  const [mode, directory, treeFlag, tree, planFlag, planPath, planSha256] = args;
  if (args.length !== 7 || mode !== '--execute-live' || !/^b-real-\d{8}-\d{6}$/u.test(directory) || treeFlag !== '--tree' ||
      !/^[0-9a-f]{40}$/u.test(tree) || planFlag !== '--plan' || !/^[0-9a-f]{64}$/u.test(planSha256)) stop('explicit_mode');
  const { prepared, routes, boards, requests } = prepareRealPlan(planPath, planSha256, true);
  await executeBLive({ prepared, limits: B_REAL_LIMITS, privateRoot: bRealPrivateRoot, directory, tree, price: B_PRICE,
    plan: { path: planPath, sha256: planSha256, offRoute: routes, boards, requests } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof ValidationTransportError ? error.code : error instanceof Error ? error.message : 'runtime_or_binding');
    process.exitCode = 1;
  });
}
