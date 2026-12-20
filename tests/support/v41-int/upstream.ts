// A synthetic, local-only upstream for the real participant Worker and its service-bound proxy.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { Response as LocalResponse } from 'miniflare';
import { createTrialV2 } from '../../../dialogue-model/runtime/stimuli/scatter-v2.mjs';
import { visible } from '../../../dialogue-model/runtime/diagnostics/v41-validation/pair.ts';
import { V42_EVALUATION_INSTRUCTIONS, V42_GATHER_DIRECTIVE, V42_GENERATION_LINES, V42_HOLD_H0,
  V42_PARTICIPANT_INSTRUCTIONS, V42_RECOGNITION_INSTRUCTIONS, V42_SELECTION_INSTRUCTIONS } from '../../../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';
import type { RequestMessage } from '../../../dialogue-model/runtime/v26/contract.ts';
import type { V42Evaluation } from '../../../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts';
import type { Lab } from '../v39-workerd/run.ts';

export const name = '風を受ける帆';
export const point = '先端の突起はいくつか';
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export type Scenario = 'hold' | 'carry';
type Action = Scenario | 'gather' | 'repair_now' | 'name';
export function script(scenario: Scenario, repair: boolean) {
  const first = { human: '最初の図は「' + name + '」でどうかな？', ai: 'うん、「' + name + '」にしよう。', action: 'name' as Action };
  return scenario === 'hold' ? [first, {
    human: '次のは、カヌーをこいでる人に見えて、まだ続きがあるよ。',
    ai: repair ? '人に見えるのはどの辺？' : 'カヌーかあ、どれだろう。',
    action: repair ? 'gather' as const : 'hold' as const,
  }] : [first, {
    human: '次の図の細い方、先が二つに分かれてるけど、そっちと違うよね。',
    ai: 'こっちは一つに見えるよ。先の間に切れ込みがあるの？', action: 'repair_now' as const,
  }, {
    human: 'やっぱり先が二つに見えるな。切れ込みの話はよく分からなかった。',
    ai: repair ? 'こっちの先は細い三角一つなんだけど、そちらは三角が二つ並んでる？' : 'ほかに、片方だけ長いブーツみたいなのがあるね。',
    action: repair ? 'repair_now' as const : 'carry' as const,
  }];
}

const instructions = new Map([
  [V42_RECOGNITION_INSTRUCTIONS, 'A'], [V42_EVALUATION_INSTRUCTIONS, 'B'],
  [V42_SELECTION_INSTRUCTIONS, 'C'], [V42_PARTICIPANT_INSTRUCTIONS, 'D'],
] as const);
const stages = { A: 'recognition', B: 'evaluation', C: 'selection', D: 'generation' } as const;
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none' };
const model = 'gpt-6.1-terra-2026-11-01'; // Lab's local pin
type Receipt = { stage: string; sha256: string; common: string };
type Trial = ReturnType<typeof createTrialV2>;

// Both renderers emit the three chunks in render.mjs. Workerd and Node can compress identical pixels differently.
function pixels(png: Buffer) {
  const size = png.readUInt32BE(33);
  assert.equal(png.toString('ascii', 37, 41), 'IDAT');
  assert.equal(png.length, size + 57);
  return createHash('sha256').update(png.subarray(0, 33)).update(inflateSync(png.subarray(41, 41 + size))).digest('hex');
}

export function installUpstream(lab: Lab, board: Trial, scenario: Scenario, repair: boolean) {
  const steps = script(scenario, repair);
  const slots = board.ai.anchors.map((row: { id: string }) => row.id);
  const ownPixels = pixels(board.ai.png);
  assert.notEqual(ownPixels, pixels(board.human.png));
  const forbidden = [...Object.keys(board.key.human), ...Object.values(board.key.ai), board.trialId, '合成0', '合成1', '合成2'];
  const receipts: Receipt[] = [];
  const evaluations: V42Evaluation[] = [];
  const upstream = lab.upstream;

  // Lab binds fetch when the Worker boots. Its dispatcher looks up reply on each send.
  upstream.reply = async request => {
    let stage = 'outbound';
    try {
      assert.ok(upstream.allow && request.method === 'POST' && request.url === 'https://api.openai.com/v1/chat/completions');
      assert.ok('text' in request && typeof request.text === 'function');
      const wire: string = await request.text();
      const body = JSON.parse(wire) as { messages: RequestMessage[]; model: string; service_tier?: string; max_completion_tokens: number };
      const { messages } = body;
      const index = upstream.step;
      const label = instructions.get(messages[0].content as string);
      stage = label ?? 'final_submission';
      assert.equal(body.model, model);
      assert.equal(body.max_completion_tokens, 8192);
      assert.equal(body.service_tier ?? null, label ? 'fast' : null);
      // Keep short scoring IDs (e.g. F11) out of the PNG's base64 alphabet when checking textual fields.
      const texts = messages.flatMap(m => typeof m.content === 'string' ? [m.content] : m.content.flatMap(p => p.type === 'text' ? [p.text] : []));
      assert.ok(!forbidden.some(value => texts.some(text => text.includes(value))));
      assert.ok(!wire.includes(board.human.png.toString('base64')));
      const hidden = /"(?:key|answerKey|gold|score|result|humanSubmission|aiSubmission|trialId|seed|condition|strategy|expected|caseId|groundTruth|humanImage|privateState)"\s*:/u;
      assert.ok(!hidden.test(wire) && !texts.some(text => hidden.test(text)));
      const message = messages.find(m => typeof m.content === 'string' && m.content.startsWith('{'));
      assert.ok(message && typeof message.content === 'string');
      const data = JSON.parse(message.content);
      let content: string;
      if (!label) {
        assert.equal(index, steps.length);
        assert.deepEqual(Object.keys(data), ['ownLedger']);
        assert.ok(!wire.includes('data:image/'));
        content = JSON.stringify(Object.fromEntries(Object.entries(data.ownLedger).map(([key, item]: [string, any]) => [key, item.name ?? null])));
      } else {
        const { human, ai, action } = steps[index];
        const quoteId = 'q_' + (2 * index + 2) + '_0_' + human.length;
        const figureId = slots[Number(index > 0)];
        const images = messages.flatMap(m => typeof m.content === 'string' ? [] :
          m.content.flatMap(p => p.type === 'image_url' ? [p.image_url.url] : []));
        const image = images[0] ?? '';
        visible(stages[label], messages, board.trialId, image);
        if (image) {
          assert.ok(image.startsWith('data:image/png;base64,'));
          assert.equal(pixels(Buffer.from(image.split(',')[1], 'base64')), ownPixels);
        }
        const prior = steps.slice(0, index).flatMap(row => [row.human, row.ai]);
        assert.ok([...prior, human].every(text => wire.includes(text)));
        assert.ok([ai, ...steps.slice(index + 1).flatMap(row => [row.human, row.ai])].every(text => !wire.includes(text)));
        if (label === 'A') {
          assert.deepEqual(data.ownFigures.map((row: { id: string }) => row.id), slots);
          assert.ok(data.currentHuman.some((q: { id: string; text: string }) => q.id === quoteId && q.text === human));
          const existing = index === 2 ? data.issues[0].id : null;
          const hold = scenario === 'hold';
          content = JSON.stringify({
            target: { figures: [figureId], center: figureId, comparisonFigures: [] },
            references: [{ quoteId, role: 'target', figures: [figureId] }], observations: [], replies: [],
            naming: index ? [] : [{ kind: 'propose', quoteId, name, figureId, priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false }],
            proposeNamesFor: [], parentCoverage: [], gaps: !index ? [] : [{
              existingIssueId: existing, point: existing ? null : hold ? 'カヌーをこぐ人に見えるか' : point, quoteId,
              figures: [figureId], correctReferent: false, aspect: 'whole', gap: hold ? 'undetermined' : 'explicit',
              ownView: hold ? '細長い形' : '先が一つ', partnerView: hold ? 'カヌーをこぐ人' : '先が二つ',
              discrepancy: hold ? '見立ての一致はまだ分からない' : '先の数が違う', evidence: [quoteId],
              status: 'open', humanLed: 'none', humanLedQuoteId: null,
            }], movement: { ...stay, quoteId: null }, initiative: { lead: 'human', quoteIds: [quoteId] },
            figurePass: { figures: [], quoteId: null }, work: { figureId, quoteId }, close: 'continue',
          });
        } else if (label === 'B') {
          assert.equal(data.evaluate.length, 1);
          if (scenario === 'carry') assert.equal(data.recognized.gaps[0].point, point);
          const evaluation: V42Evaluation = { id: data.evaluate[0], progress: 'none',
            transition: index === 2 ? 'unchanged' : 'not_applicable', partnerContinuation: scenario === 'hold' ? 'high' : 'low',
            continuation: index === 2 ? 'low' : 'unknown', benefitElsewhere: index === 2 ? 'high' : 'low', namingImpact: 'hindered' };
          evaluations.push(evaluation);
          content = JSON.stringify({ evaluations: [evaluation] });
        } else if (label === 'C') {
          assert.deepEqual(data.evaluations, [evaluations[index - 1]]);
          const choice = index === steps.length - 1 ? scenario : 'repair_now';
          assert.ok(data.candidates.handling[0].actions.includes(choice));
          content = JSON.stringify({ handling: [{ id: data.decide[0], action: choice }],
            movement: choice === 'carry' ? { ...stay, kind: 'advance', choose: 'ai' } : stay });
        } else {
          assert.ok(!/"(?:evaluations|candidates)"\s*:/u.test(message.content));
          if (action !== 'name') {
            const directive = data.論点への指示[0].指示;
            assert.ok(directive.includes(action === 'gather' ? V42_GATHER_DIRECTIVE : V42_GENERATION_LINES[action]));
            assert.equal(directive.includes(V42_HOLD_H0), action === 'hold');
            if (action === 'carry') assert.deepEqual(data.次の作業.行き先, { kind: 'ai_choice', 候補: [slots[2]] });
            else assert.equal(data.次の作業, undefined);
            // Only the projected action's instruction and its destination may differ in this paired script.
            delete data.論点への指示[0].指示;
            delete data.次の作業;
            body.messages[messages.indexOf(message)] = { ...message, content: JSON.stringify(data) };
          }
          content = ai + (index ? '' : '\n##採用 ' + quoteId + ' ' + figureId + ' ' + name);
        }
      }
      const phase = label === 'D' ? 'generation' : label ? 'visual_decision' : 'final_submission';
      upstream.posts.push({ phase, model, tier: body.service_tier ?? null });
      receipts.push({ stage, sha256: digest(wire), common: digest(JSON.stringify(body)) });
      return LocalResponse.json({ model, service_tier: body.service_tier ?? 'default',
        choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 6, completion_tokens: 2 } });
    } catch (error) {
      const line = String((error as Error).stack).match(/upstream\.ts:(\d+):/u)?.[1];
      upstream.failure ||= 'v41 mock ' + stage + ' step ' + upstream.step + ' at line ' + line;
      return upstream.reject();
    }
  };
  return { receipts, slots, steps, evaluations };
}
