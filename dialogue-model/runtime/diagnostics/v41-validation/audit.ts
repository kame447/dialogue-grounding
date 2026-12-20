import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { splitTerraFixedMaterial } from '../../jev-strategy-trial/generation.ts';
import type { RequestMessage } from '../../v26/contract.ts';

export const agreedSha256 = '9da4f32e33bc66e74c94c3bc25faf3ec3e3df22be314cc104f2965ff0b2039d7';
/** Actions whose D directive is an agreed block. */
export const actions = ['repair_now', 'revisit', 'hold', 'carry', 'practical'] as const;
/** v41 C adds gather (information gathering on an undetermined issue); its D directive is not an agreed line. */
const executable = [...actions, 'gather'] as const;
export type Action = typeof executable[number];
export type Capture = {
  stage: 'recognition' | 'evaluation' | 'selection' | 'generation';
  actions: readonly Action[];
  messages: readonly RequestMessage[];
};

export function readAgreed(path: string) {
  const bytes = readFileSync(path);
  if (createHash('sha256').update(bytes).digest('hex') !== agreedSha256) throw Error('source_digest');
  return bytes.toString('utf8').split('\n').slice(0, 190);
}

// Inclusive, one-based ranges. A gets only shared blocks. D also gets the executed actions' directives.
type Range = readonly [number, number];
type Block = readonly [number, number, 'shared' | 'selection' | 'evaluation' | 'excluded', (readonly [Action, ...Range])?];
const blocks: readonly Block[] = [
  [1, 12, 'shared'], [14, 27, 'shared'], [29, 36, 'shared'], [38, 46, 'selection'],
  [48, 57, 'selection', ['repair_now', 53, 55]],
  [59, 70, 'selection', ['revisit', 68, 70]],
  [72, 93, 'selection', ['hold', 77, 77]],
  [95, 108, 'selection', ['carry', 108, 108]],
  [110, 115, 'selection', ['practical', 115, 115]],
  [117, 127, 'shared'], [129, 169, 'excluded'],
  // B evaluates six items. The question about changing one's own explanation is excluded at every stage.
  [170, 172, 'evaluation'], [173, 173, 'excluded'], [174, 176, 'evaluation'], [178, 190, 'excluded'],
];

// Decode escaped newlines in structured materials. Never concatenate separate fields to make a match.
export function messageTexts(messages: readonly RequestMessage[]) {
  const fields: { system: boolean; value: string; directive: 'issue' | 'destination' | null }[] = [];
  function visit(value: unknown, system: boolean, path: string[] = []) {
    if (typeof value === 'string') {
      const directive = path.at(-1) !== '指示' ? null : path[0] === '次の作業' ? 'destination'
        : path[0].endsWith('論点への指示') ? 'issue' : null;
      fields.push({ system, value, directive });
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) visit(item, system, [...path, key]);
    }
  }
  for (const { role, content } of messages) {
    const texts = typeof content === 'string' ? [content] : content.flatMap(p => p.type === 'text' ? [p.text] : []);
    for (const text of texts) {
      visit(text, role === 'system');
      if (/^\s*[[{]/u.test(text)) {
        try {
          const parsed = JSON.parse(text);
          if (Array.isArray(parsed?.path) && Object.hasOwn(parsed, 'material')) {
            visit(parsed.material, role === 'system', parsed.path.map(String));
          } else visit(parsed, role === 'system');
        } catch { /* unstructured text */ }
      }
    }
  }
  return fields;
}

// D's fixed user material follows the image. Only a lossless round trip through the product splitter
// distinguishes its system fragments from ordinary system instructions (including JSON lookalikes).
function generationMessages(messages: Capture['messages']): Capture['messages'] {
  const image = messages[1];
  if (messages[0]?.role !== 'system' || image?.role !== 'user' || typeof image.content === 'string' ||
    !image.content.some(p => p.type === 'image_url')) return messages;
  const fragment = (m?: RequestMessage) => m?.role === 'system' && typeof m.content === 'string' && m.content.startsWith('{"path"');
  let end = 2;
  while (fragment(messages[end])) end++;
  if (end === 2) return messages;
  const parts = messages.slice(2, end);
  const whole: Record<string, unknown> = Object.create(null);
  try {
    for (const part of parts) {
      const { path, material, startIndex, startOffset } = JSON.parse(part.content as string);
      if (!Array.isArray(path) || !path.length) return messages;
      let node = whole;
      for (const [i, key] of path.entries()) {
        if (Array.isArray(node) ? !Number.isSafeInteger(key) || key < 0 || key > node.length : typeof key !== 'string') return messages;
        if (i < path.length - 1) {
          if (!Object.hasOwn(node, key)) node[key] = typeof path[i + 1] === 'number' ? [] : Object.create(null);
          node = node[key] as typeof whole;
        } else if (startOffset !== undefined) node[key] = (node[key] ?? '') + material;
        else if (startIndex !== undefined) node[key] = (node[key] as unknown[] ?? []).concat(material);
        else node[key] = material;
      }
    }
    if (Object.keys(whole)[0] !== '課題' || !Array.isArray(whole.公開履歴) ||
      JSON.stringify(splitTerraFixedMaterial(whole)) !== JSON.stringify(parts)) return messages;
  } catch { return messages; }
  return [...messages.slice(0, 2), { role: 'user', content: JSON.stringify(whole) }, ...messages.slice(end)];
}

export function audit(lines: readonly string[], request: Capture) {
  if (lines.length !== 190 || !['recognition', 'evaluation', 'selection', 'generation'].includes(request.stage) ||
    !Array.isArray(request.actions) || request.actions.some(a => !executable.includes(a)) ||
    (request.stage !== 'generation' && request.actions.length)) throw Error('audit_input');
  const fields = messageTexts(request.stage === 'generation' ? generationMessages(request.messages) : request.messages);
  const rows = blocks.map(([start, end, rule, d]) => {
    const stage = request.stage;
    const required: Range | undefined = rule === 'shared' || rule === stage ? [start, end]
      : stage === 'generation' && d && request.actions.includes(d[0]) ? [d[1], d[2]] : undefined;
    const directive = stage === 'generation' && rule === 'selection';
    const block = required && lines.slice(required[0] - 1, required[1]).join('\n');
    const missing = !!block && !fields.some(f => f.system !== directive && f.value.includes(block + '\n') &&
      (!directive || f.directive === (d?.[0] === 'revisit' ? 'destination' : 'issue')));
    const forbidden: number[] = [];
    for (let n = start; n <= end; n++) {
      const line = lines[n - 1];
      if (!line) continue;
      const permitted = required && n >= required[0] && n <= required[1];
      // The two-column separator is a prefix of the three-column separator in L123.
      const found = fields.some(f => (!permitted || f.system === directive) &&
        (n === 131 || n === 169 ? f.value.split('\n').includes(line) : f.value.includes(line)));
      if (found) forbidden.push(n);
    }
    return { range: [start, end], required: required ?? null, missing, forbidden, pass: !missing && !forbidden.length };
  });
  return { stage: request.stage, actions: request.actions, rows, pass: rows.every(row => row.pass) };
}

export function auditTable(reports: ReturnType<typeof audit>[], labels?: string[]) {
  if (!reports.length) throw Error('no_requests');
  const columns = labels ?? reports.map(r => [r.stage, ...r.actions].join('/'));
  return [['lines', ...columns], ['---', ...columns.map(() => '---')], ...blocks.map(([start, end], i) =>
    [start + '-' + end, ...reports.map(({ rows }) => {
      const { required, missing, forbidden } = rows[i];
      return [(required?.join('-') ?? 'absent'), missing && 'missing', forbidden.length && 'unexpected ' + forbidden.join(',')].filter(Boolean).join(' ');
    })])].map(row => '| ' + row.join(' | ') + ' |').join('\n') + '\n';
}
