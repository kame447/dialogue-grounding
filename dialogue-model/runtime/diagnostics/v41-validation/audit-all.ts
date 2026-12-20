import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { actions, audit, auditTable, readAgreed, type Action, type Capture } from './audit.ts';
import { privateRoot } from './capture.ts';
import { capturePair } from './mock-worker.ts';
import { privateSamples, probes } from './scenes.ts';

type Report = ReturnType<typeof audit>;
// Gather can be the original plan, independently of a hold replaced by gather in repair-first.
const executable: readonly Action[] = [...actions, 'gather'];
const columns = ['A', 'B', 'C', ...executable.map(a => 'D/' + a), 'D/none'];
const stages = { recognition: 'A', evaluation: 'B', selection: 'C' };

export async function auditBoth(lines: readonly string[], samples: Parameters<typeof probes>[0]) {
  const requests: (Capture & { scene: string; condition: string })[] = [];
  const groups = ['許可', '修復優先'].map(name => ({ name, reports: new Map<string, Report[]>() }));
  for (const { scene, mockAction } of probes(samples, 'v41')) {
    const { result, captures } = await capturePair(scene, mockAction, 'v41');
    if (!result.pass || result.conditions.length !== 2) throw Error('mock_pair');
    const [first, second] = result.conditions;
    if (JSON.stringify(first.decisionRequests) !== JSON.stringify(second.decisionRequests)) throw Error('decision_replay');
    const generations = captures.filter(c => c.stage === 'generation');
    if (generations.length !== 2) throw Error('generation_count');
    const planned = generations[0].actions[0] ?? 'none';
    for (const c of captures) {
      const generation = c.stage === 'generation';
      const index = generations.indexOf(c);
      const key = c.stage === 'generation' ? 'D/' + planned : stages[c.stage];
      requests.push({ ...c, scene: scene.id, condition: generation ? result.conditions[index].strategy : 'shared' });
      for (const group of generation ? [groups[index]] : groups) {
        const reports = group.reports.get(key) ?? [];
        reports.push(audit(lines, c));
        group.reports.set(key, reports);
      }
    }
  }
  const sections = groups.map(({ name, reports }) => {
    const labels: string[] = [];
    const representatives = columns.map(key => {
      const all = reports.get(key);
      if (!all?.length) throw Error('missing_plan');
      // A single cell represents all requests only if their row-by-row results agree.
      const [first] = all;
      if (all.some(r => !r.pass || JSON.stringify(r.rows) !== JSON.stringify(first.rows))) throw Error('audit_difference');
      const actual = first.actions.join('+') || 'none';
      labels.push(key + (key.startsWith('D/') && key !== 'D/' + actual ? ' → ' + actual : '') + ' (' + all.length + ')');
      return first;
    });
    return '## ' + name + '\n\n' + auditTable(representatives, labels);
  });
  const table = ['# v41 模擬要求の逐語照合',
    '括弧内は件数。セルの行番号は末尾の改行まで一致した範囲で、同じ節の残りの行は検出されなかった。absent はその範囲の禁止行を検出しなかったことを示す。',
    'A・B・C は両条件の要求ハッシュの一致を確認し、許可条件の応答を修復優先条件で再生した。D の列は介入前の対応別に分け、置換後の対応を矢印の右に示した。',
    ...sections].join('\n\n');
  return { table, requests };
}

async function main(source: string, directory: string) {
  const path = resolve(directory);
  if (realpathSync(dirname(path)) !== privateRoot) throw Error('private_directory');
  const { table, requests } = await auditBoth(readAgreed(source), privateSamples());
  mkdirSync(path, { mode: 0o700 });
  for (const [i, request] of requests.entries()) writeFileSync(join(path, 'request-' + (i + 1) + '.json'),
    JSON.stringify(request), { mode: 0o600, flag: 'wx' });
  writeFileSync(join(path, 'audit.md'), table, { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ audited: requests.length, replayed: requests.filter(r => r.condition === 'shared').length }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2], process.argv[3]).catch(() => { console.error('paired_audit_failed'); process.exitCode = 1; });
}
