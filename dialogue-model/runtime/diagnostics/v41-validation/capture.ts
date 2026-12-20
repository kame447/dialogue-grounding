import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validationScenes } from '../v40-vision-validation/cases.ts';
import { audit, auditTable, readAgreed, type Action, type Capture } from './audit.ts';
import { capturePair } from './mock-worker.ts';

export const privateRoot = join(homedir(), 'Research/dialogue-grounding/private-runs/v41-20261216');

export async function negativeControl() {
  const samples = new Map<string, Capture>();
  const cases: [string, Action?][] = [
    ['ordinary-question'], ['explicit-disagreement', 'repair_now'], ['p2-opportunity', 'revisit'],
    ['p3-opportunity', 'hold'], ['p4-opportunity', 'carry'], ['p5-detail', 'practical'],
  ];
  for (const [id, action] of cases) {
    const { captures, result } = await capturePair(validationScenes().find(s => s.id === id)!, action);
    if (!result.pass) throw Error('control');
    for (const request of captures) {
      const key = [request.stage, ...request.actions].join('-');
      if (!samples.has(key)) samples.set(key, request);
    }
  }
  return samples;
}

async function main([mode, source, directory]: string[]) {
  const lines = readAgreed(source);
  const path = resolve(directory);
  if (realpathSync(dirname(path)) !== privateRoot) throw Error('private_directory');
  if (mode === '--mock-v40') {
    const samples = await negativeControl();
    mkdirSync(path, { mode: 0o700 });
    for (const [name, sample] of samples) writeFileSync(join(path, 'request-' + name + '.json'),
      JSON.stringify(sample), { mode: 0o600, flag: 'wx' });
  } else if (mode !== '--audit' || realpathSync(path) !== path) throw Error('arguments');
  const reports = readdirSync(path).filter(n => /^request-[\w-]+\.json$/u.test(n)).sort().map(name => {
    const file = join(path, name);
    if (realpathSync(file) !== file) throw Error('request_path');
    return audit(lines, JSON.parse(readFileSync(file, 'utf8')));
  });
  const table = auditTable(reports);
  if (mode === '--mock-v40') {
    writeFileSync(join(path, 'audit.md'), table, { mode: 0o600, flag: 'wx' });
    if (reports.length !== 7 || reports.some(r => !r.rows[0].missing || r.pass)) throw Error('negative_control');
    console.log(JSON.stringify({ requests: reports.length, missingShared: reports.filter(r => r.rows[0].missing).length }));
  } else {
    process.stdout.write(table);
    if (reports.some(r => !r.pass)) process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => { console.error('prompt_audit_failed'); process.exitCode = 1; });
}
