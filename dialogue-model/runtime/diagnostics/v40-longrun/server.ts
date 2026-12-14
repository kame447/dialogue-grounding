import { AsyncLocalStorage } from 'node:async_hooks';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { outsideRepositoryDirectory } from '../../naming-task.mjs';
import { createValidationTransport, openRemoteValidationProxy } from '../v40-vision-validation/transport.ts';
import { createInteractiveSession, LongrunError, safeCode, writeJson, type LongrunSpec } from './session.ts';

export function validatePlan(value: unknown): LongrunSpec[] {
  if (!Array.isArray(value) || !value.length || value.length > 20) throw new LongrunError('plan');
  const seen = new Set<string>();
  return value.map(row => {
    if (!row || typeof row !== 'object' || Object.keys(row).sort().join(',') !== 'caseLabel,seed,strategy' ||
        typeof row.caseLabel !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/u.test(row.caseLabel) || !Number.isSafeInteger(row.seed) ||
        !['repair-first', 'bypass-enabled'].includes(row.strategy) || seen.has(row.caseLabel + '/' + row.strategy))
      throw new LongrunError('plan');
    seen.add(row.caseLabel + '/' + row.strategy);
    return { caseLabel: row.caseLabel, seed: row.seed, strategy: row.strategy };
  });
}
export const defaultPlan = () => [40121501, 40121502, 40121503, 40121504, 40121505].flatMap((seed, i) =>
  (i % 2 ? ['repair-first', 'bypass-enabled'] : ['bypass-enabled', 'repair-first']).map(strategy =>
    ({ caseLabel: 'pair-' + (i + 1), seed, strategy }))) as LongrunSpec[];

async function bodyOf(req: IncomingMessage): Promise<Record<string, any>> {
  if (req.headers['x-v40-actor'] !== '1' || req.headers.origin !== undefined) throw new LongrunError('request');
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of req) {
    const b = Buffer.from(chunk); bytes += b.length;
    if (bytes > 32_768) throw new LongrunError('request');
    chunks.push(b);
  }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new LongrunError('request'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new LongrunError('request');
  return body as Record<string, any>;
}
const keysAre = (body: object, keys: string[]) => Object.keys(body).sort().join(',') === [...keys].sort().join(',');
const respond = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value) + '\n');
};
type Session = Awaited<ReturnType<typeof createInteractiveSession>>;

/** Actor operations contain no init condition or researcher routes. Session tokens are random and scoped. */
export function createActorServer(sessions: ReadonlyMap<string, Session>, scope = new AsyncLocalStorage<string>()) {
  return createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const match = path.match(/^\/session\/([a-z0-9-]{16,64})\/(view|step|submit)$/u);
    const session = match ? sessions.get(match[1]) : undefined;
    if (!match || !session) { respond(res, 404, { error: 'not_found' }); return; }
    try {
      await scope.run(session.session, async () => {
        if (match[2] === 'view' && req.method === 'GET') { respond(res, 200, session.view()); return; }
        if (req.method !== 'POST') throw new LongrunError('request');
        const body = await bodyOf(req);
        if (match[2] === 'step' && keysAre(body, ['text', 'clientId'])) {
          respond(res, 200, await session.step(body.text, body.clientId)); return;
        }
        if (match[2] === 'submit' && keysAre(body, ['names', 'done', 'reason'])) {
          respond(res, 200, await session.submit(body.names, body.done, body.reason)); return;
        }
        throw new LongrunError('request');
      });
    } catch (cause) {
      // Errors reveal no condition, private interpretation, provider response, answer or score.
      const code = safeCode(cause);
      respond(res, code === 'busy' ? 409 : 400, { error: ['busy', 'closed', 'input', 'unavailable'].includes(code) ? code : 'request_failed' });
    }
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] !== '--execute-live' || args.length % 2 !== 1) throw new LongrunError('arguments');
  const values = new Map<string, string>();
  for (let i = 1; i < args.length; i += 2) {
    if (!['--out', '--port', '--plan', '--max-calls', '--max-human-turns'].includes(args[i]) || values.has(args[i]) || !args[i + 1])
      throw new LongrunError('arguments');
    values.set(args[i], args[i + 1]);
  }
  if (!values.has('--out')) throw new LongrunError('arguments');
  const directory = await outsideRepositoryDirectory(resolve(values.get('--out')!));
  const port = Number(values.get('--port') ?? 48741), maxCalls = Number(values.get('--max-calls') ?? 8999);
  const maxHumanTurns = Number(values.get('--max-human-turns') ?? 120);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls >= 9000 ||
      !Number.isInteger(maxHumanTurns) || maxHumanTurns < 1 || maxHumanTurns > 300) throw new LongrunError('arguments');
  const plan = validatePlan(values.has('--plan') ? JSON.parse(readFileSync(values.get('--plan')!, 'utf8')) : defaultPlan());
  process.umask(0o077); mkdirSync(directory, { recursive: true, mode: 0o700 });
  const fd = openSync(join(directory, 'calls.jsonl'), 'wx', 0o600);
  const scope = new AsyncLocalStorage<string>(), sessions = new Map<string, Session>();
  let remote: Awaited<ReturnType<typeof openRemoteValidationProxy>> | undefined;
  let api: ReturnType<typeof createValidationTransport> | undefined;
  let server: ReturnType<typeof createActorServer> | undefined;
  try {
    remote = await openRemoteValidationProxy(join(directory, 'proxy'));
    api = createValidationTransport({ proxy: remote.proxy, expectedModel: remote.model, maxCalls,
      record(row) {
        writeFileSync(fd, JSON.stringify({ session: scope.getStore() ?? null, ...row }) + '\n'); fsyncSync(fd);
      } });
    const portApi = api, model = remote.model, observationReadAt = new Date().toISOString();
    const manifest = [];
    for (const spec of plan) {
      const session = await createInteractiveSession(spec, { model, complete: (request, options) => portApi.complete(request, options) },
        directory, { maxHumanTurns, observationReadAt });
      sessions.set(session.session, session);
      const actorConfig = join(session.humanDir, 'connection.json');
      writeJson(actorConfig, { endpoint: `http://127.0.0.1:${port}/session/${session.session}`, imagePath: session.view().imagePath });
      manifest.push({ ...spec, session: session.session, actorConfig, imagePath: session.view().imagePath });
    }
    writeJson(join(directory, 'manifest.json'), { version: 'v40_interactive_longrun_v1', model, maxCalls, maxHumanTurns, observationReadAt,
      layer: 'production_task_queue_runtime_submission_scoring_without_browser',
      defaultProfileChanged: false, deployment: false, apiFormat: 'prompt_json', plan: manifest });
    server = createActorServer(sessions, scope);
    await new Promise<void>((resolveReady, reject) => { server!.once('error', reject); server!.listen(port, '127.0.0.1', resolveReady); });
    // Only the operator sees this output. The actor receives its own connection file and view.
    console.log(JSON.stringify({ ready: true, port, sessions: sessions.size, manifest: join(directory, 'manifest.json'), calls: api.calls }));
    await new Promise<void>(resolveStop => {
      const stop = () => resolveStop(); process.once('SIGINT', stop); process.once('SIGTERM', stop);
    });
  } finally {
    for (const session of sessions.values()) session.stop();
    server?.close();
    await api?.flush();
    writeJson(join(directory, 'usage-total.json'), { calls: api?.calls ?? 0, usage: api?.usage ?? null });
    closeSync(fd); await remote?.dispose();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(cause => { console.error(JSON.stringify({ code: safeCode(cause) })); process.exitCode = 1; });
}
