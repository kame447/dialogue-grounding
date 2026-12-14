import { slots } from '../v26-scenarios/fixtures.ts';
import type { ComboBits } from '../../../dialogue-model/runtime/jev-strategy-trial/v38-combo-contract.ts';
import type { Strategy } from '../../../dialogue-model/runtime/v26/contract.ts';

export const rows = [
  ['000', 'bypass-enabled'], ['000', 'repair-first'], ['001', 'bypass-enabled'], ['001', 'repair-first'],
  ['010', 'bypass-enabled'], ['010', 'repair-first'], ['011', 'bypass-enabled'], ['011', 'repair-first'],
  ['100', 'bypass-enabled'], ['100', 'repair-first'], ['101', 'bypass-enabled'], ['101', 'repair-first'],
  ['110', 'bypass-enabled'], ['110', 'repair-first'], ['111', 'bypass-enabled'], ['111', 'repair-first'],
] as const satisfies readonly (readonly [ComboBits, Strategy])[];

export type Step = {
  human: string[]; ai: string[]; choices: Record<string, string>; adoption?: string; advancePages?: readonly string[];
};
export function step(human: string, ai: string, choices: Step['choices'] = {}): Step {
  return { human: [human], ai: [ai], choices };
}
function agree(i: number, intro = false): Step {
  const name = ['丸', '角', '波'][i];
  const q = 'q_' + (2 + i * 2) + '_0_6';
  return { ...step(name + 'にしよう。', name + 'に決まり。' + (intro ? '次はどの形にしようか？' : ''), {
    ['referent_m_' + q.slice(2)]: 'figures_' + (1 << i), attention: 'single_' + (i + 1),
    partner_name_start: 'n_0', partner_name_end: 'n_1', partner_name_proposal: 'adopt_full_' + q,
  }), adoption: '##採用 ' + q + ' ' + slots[i] + ' ' + name };
}
const move = (index: number, destination?: number) => ({
  request_direction: 'advance_0_' + index, turn_plan: 'human',
  ...(destination !== undefined && { human_destination: 'human_' + destination }),
});
const vague = (pick: boolean) => step('それで、続きは？', pick ? '鳥みたいな形はある？' : 'どの二つを比べたい？', move(6, Number(pick)));
// Same ambiguous cue on both branches for the historical byte comparison.
export const legacyBranches: Record<string, Step[]> = {
  R2: [agree(0, true), vague(true)], R4: [agree(0, true), vague(false)],
};
const retract = '今の名前は取り消そう。';
export const scenarios: Record<string, Step[]> = {
  R1: [agree(0), step('次を頼める？', '角のあるものはある？', move(4))],
  R2: [agree(0, true), vague(true)],
  R3: [agree(0, true), step('次はそちらが選んで。', '翼のある形はある？', move(4))],
  R4: [agree(0, true), step('次に私が選んだのはどれか分かる？', 'どんな形を選んだ？', move(6, 0))],
  R5: [agree(0), step('次は私が選ぶよ。', 'お願い。', move(5))],
  R6: [vague(true)],
  R7: [agree(0), step(retract, '取り消そう。', { naming_0: 'retract_q_4_0_' + retract.length }), vague(false)],
  R8: [step('先が長いのはどれ？', '上向きのものかな？', { new_gap_local_1: 'doubtful', new_target_local_1: 'figures_1' }),
    step('さっきの疑問に戻ろう。', '長い方を見直そう。', { ...move(3), reobserve: 'q_4_0_11_s-0001' })],
  R9: [agree(0), agree(1), agree(2), step('じゃあ次を選んで。', '何を見直そうか？', move(4))],
  R10: [step('鳥の形を見よう。', 'その鳥、首は長い？脚も長い？', { new_gap_local_1: 'doubtful', new_target_local_1: 'figures_1' }),
    { human: ['首は長い。', '脚は違うよ。'], ai: ['首は長いね。', '脚は短いのかな？'],
      choices: { reply_0: 'answer', reply_1: 'clarify', link_0_q_4_0_5: 'possible_resolution', link_0_q_4_5_11: 'raises_issue' } }],
};
export const follow = step('もう少し見よう。', '上の角も見よう。');
export const sensitivity = [
  { prompt: 'その鳥、首は長い？脚も長い？', parts: ['首は長い。', '脚は短い。'] },
  { prompt: '猫は耳が立っていて、尻尾も上向きなの？', parts: ['うん、耳は立ってる。', '尻尾は違うよ。', '次は舟にしよう。', 'その後で山を見ない？'] },
];
