import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** This CLI reads only an actor connection and explicit human input. It never opens researcher artifacts. */
export async function actorCommand(args: string[]) {
  if (args[0] !== '--config' || !args[1] || !['view', 'step', 'submit'].includes(args[2])) throw Error('arguments');
  const config = JSON.parse(readFileSync(args[1], 'utf8'));
  if (!config || Object.keys(config).sort().join(',') !== 'endpoint,imagePath' || typeof config.imagePath !== 'string' ||
      typeof config.endpoint !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{4,5}\/session\/[a-z0-9-]{16,64}$/u.test(config.endpoint)) throw Error('configuration');
  const action = args[2];
  let body: object | undefined;
  if (action === 'view') { if (args.length !== 3) throw Error('arguments'); }
  else if (action === 'step') {
    if (args[3] !== '--text-file' || !args[4] || ![5, 7].includes(args.length) || args.length === 7 && args[5] !== '--client-id') throw Error('arguments');
    body = { text: readFileSync(args[4], 'utf8').trim(), clientId: args[6] ?? randomUUID() };
  } else {
    if (args.length !== 5 || args[3] !== '--input') throw Error('arguments');
    body = JSON.parse(readFileSync(args[4], 'utf8'));
  }
  const response = await fetch(config.endpoint + '/' + action, { method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json', 'X-V40-Actor': '1' } : {},
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(660_000), redirect: 'error' });
  const data = await response.json();
  // HTTP errors are fixed codes from the actor projection, never a proxy's raw body.
  return { status: response.status, data };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  actorCommand(process.argv.slice(2)).then(result => {
    console.log(JSON.stringify(result.data, null, 2)); if (result.status !== 200) process.exitCode = 2;
  }).catch(() => { console.error(JSON.stringify({ error: 'actor_command_failed' })); process.exitCode = 1; });
}
