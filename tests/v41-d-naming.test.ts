import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns, v38DecisionTrace } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { resolveV39 } from '../dialogue-model/runtime/jev-strategy-trial/v39-profile.ts';
import * as prompts from '../dialogue-model/runtime/jev-strategy-trial/v41-instructions.ts';
import { anchors, slots, observationMemo, ownImage } from './support/v26-scenarios/fixtures.ts';
import { stagedDecision } from './support/v41-staged-decision.ts';

// v41 D: one source for this turn's naming permission (A's permittedNameFigures). D adds no condition of its own (D-2).
const [a, b] = slots;
const own = { ownAnchors: anchors, ownImage };
const { pin, manifest, binding } = resolveV39({ profile: profileFor(own), rotationMode: 'relative_0',
  modelPin: { schemaVersion: 'participant_model_pin_v3', terraModelId: 'gpt-6.1-terra', jevModelId: 'typesafe/jev-1.14-20261014' } });
const trial = {
  approval: { sha256: pin.profileSha256, progressMode: 'facts_and_judgment',
    planStateMode: 'compact_with_evidence', timeouts: manifest.transport },
  own, observationMemo, comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo),
} as const;
const stay = { kind: 'stay', figureId: null, issueId: null, aspect: null, choose: 'none', quoteId: null };
const text = '鳥に見えるけど、どう？';
const quote = `q_1_0_${text.length}` as const;
type Row = Record<string, unknown>;
const gap = (figure: string, kind: string, action: string) => ({ existingIssueId: null, quoteId: quote, figures: [figure], correctReferent: false,
  aspect: 'whole', gap: kind, point: 'この図形をどう見立てるか', ownView: '角が二つ', partnerView: '鳥に見える', discrepancy: '見立てが違う', evidence: [quote],
  action, origin: 'ai', originQuoteId: null });
const base = { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [],
  replies: [], naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [], movement: stay, close: 'continue' };

async function run(fixture: Row, publicTurns: readonly { turn: number; speaker: 'human' | 'ai'; text: string }[] = [{ turn: 1, speaker: 'human', text }], reply = '鳥かあ、どうだろう。',
  prior = createTrialMemory(), strategy: 'bypass-enabled' | 'repair-first' = 'bypass-enabled') {
  const runtime = createTrialTurns(trial, {
    participantV41: true,
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) { return JSON.stringify(stagedDecision(request, { ...base, ...fixture })); },
    async generate() { return reply; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const result = await runtime.runTurn({ task: '共同命名', publicTurns, prior }, strategy);
  assert.equal(result.status, 'published');
  if (fixture.gaps) assert.equal(result.prepared.visualDecision!.trace.status, 'ok', 'a rejected gap must not look like a naming restriction');
  const request = result.generationRequest;
  const contents = request.messages.flatMap(m => typeof m.content === 'string' ? [m.content] : []);
  return { request, system: contents.at(-1)!, all: contents.join('\n'), result };
}

// D-2 (researcher policy #31614): a figure whose repair is being handled is not locked out of a new naming proposal for that
// reason alone. Whether a name may be proposed is A's shared-target permission (permittedNameFigures) only; D does not
// re-decide it, and there is no condition about the partner asking for a name.
test('D-2: a permitted figure under repair gets the same open permission as any other permitted figure', async () => {
  const { request, system, all } = await run({ gaps: [gap(a, 'explicit', 'repair_now')], proposeNamesFor: [a] });
  assert.deepEqual(request.permittedNameFigures, [a]);
  assert.match(system, /新規提案：可（指定された対象のみ）/);
  assert.match(system, /会話の流れに沿って一つ提案するか、見送って構いません/);
  assert.doesNotMatch(all, /相手から名前を求められた場合|今回の食い違いを扱っている|命名は見送ってください/);
  // The permission is the same one a figure without a repair gets.
  const control = await run({ gaps: [gap(a, 'undetermined', 'hold')], proposeNamesFor: [a] });
  assert.equal(control.system, system);
});

test('D-2: the permission still comes only from A: a repaired figure A did not permit gets no proposal permission', async () => {
  const { request, system } = await run({ gaps: [gap(a, 'explicit', 'repair_now'), gap(b, 'explicit', 'repair_now')], proposeNamesFor: [b] });
  assert.deepEqual(request.permittedNameFigures, [b]);
  assert.match(system, new RegExp(`共同命名に十分な対象共有が成立した図形は ${b} です`));
  assert.doesNotMatch(system, new RegExp(`図形は[^。]*${a}`));
  const none = await run({ gaps: [gap(a, 'explicit', 'repair_now')], proposeNamesFor: [] });
  assert.deepEqual(none.request.permittedNameFigures, []);
  assert.match(none.system, /新規提案：不可（今回は新規提案の指定なし）/);
});

test('without a repair the request is unchanged: gather, hold and a repair on another figure add no lock', async () => {
  for (const gaps of [[gap(a, 'undetermined', 'gather')], [gap(a, 'undetermined', 'hold')], [gap(b, 'explicit', 'repair_now')]]) {
    const { system } = await run({ gaps, proposeNamesFor: [a] });
    assert.match(system, /新規提案：可（指定された対象のみ）/);
    assert.doesNotMatch(system, /相手から名前を求められた場合/);
  }
});

// F1 (audit B1-1). A long request must not carry a raw naming action beside the single source of this turn's permission.
// (Since #31614 v41 reduces nothing, so there is no reduced copy of the plan either.)
test('F1: a long request does not carry the raw naming plan beside the settled permission', async () => {
  const long = (figure: string, action: string) => ({ ...gap(figure, 'explicit', action), discrepancy: '判断材料'.repeat(1600) + figure });
  const { request, system, all } = await run({ gaps: [long(a, 'repair_now'), long(b, 'repair_now'), long(slots[2], 'repair_now')], proposeNamesFor: [a] });
  assert.equal(request.inputBudget, undefined, 'v41 reduces nothing');
  assert.match(system, /新規提案：可（指定された対象のみ）/);
  assert.ok(!/may_propose|propose_now/.test(all), 'raw naming plan travels beside the permission');
  // Control: the same input at ordinary length never carried it.
  const short = await run({ gaps: [gap(a, 'explicit', 'repair_now')], proposeNamesFor: [a] });
  assert.ok(!/may_propose|propose_now/.test(short.all));
  assert.equal(short.system, system);
});

// F2 (audit B1-3). The same naming judgment is held and its proposal adopted in one turn: only a mechanical match of the
// public quote and the naming aspect removes the adoption; other proposals, figures and aspects are untouched.
const offer = '「折れ耳」は、この図形の形に合いそうかな。片耳が折れてるみたいで。';
const earlier = '耳のところが気になるね。';
const extra = 'あと、耳の下のほうも見てほしい。';
const turns = [{ turn: 1, speaker: 'human' as const, text: earlier }, { turn: 2, speaker: 'ai' as const, text: 'うん、そこは見てるよ。' },
  { turn: 3, speaker: 'human' as const, text: offer }, { turn: 4, speaker: 'human' as const, text: extra }];
const q4 = `q_4_0_${extra.length}`, q3 = `q_3_0_${offer.length}`;
const adopt = { kind: 'propose', quoteId: q3, figureId: a, name: '折れ耳', priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false };
const namingGap = (figure: string) => ({ ...gap(figure, 'undetermined', 'hold'), aspect: 'naming', point: 'この図形の名前をどうするか' });
const heldOn = (quoteId: string, aspect: 'whole' | 'naming', figure: string = a) => ({
  ...aspect === 'naming' ? namingGap(figure) : gap(figure, 'undetermined', 'hold'), quoteId, evidence: [quoteId] });
const adoption = (system: string, all: string) => ({ allowed: /相手案の採用：可/.test(system), section: /相手の案の採用/.test(all) });

test('F2: an AI hold on the same naming judgment removes the adoption of that proposal for the turn', async () => {
  const held = await run({ naming: [adopt], gaps: [heldOn(q3, 'naming')] }, turns);
  assert.deepEqual(adoption(held.system, held.all), { allowed: false, section: false });
  assert.match(held.system, /新たな合意の確定：不可/);
  // Even when D declares the adoption anyway, the ledger does not agree a name the AI is holding in the same turn.
  const reply = `うーん、まだ決めかねる。\n##採用 ${q3} ${a} 折れ耳`;
  const declared = await run({ naming: [adopt], gaps: [heldOn(q3, 'naming')] }, turns, reply);
  assert.equal(declared.result.state.memory.naming.agreements.length, 0);
  // Control: the same declaration without the hold is agreed (the audit's counterexample needs the hold).
  const agreed = await run({ naming: [adopt] }, turns, reply);
  assert.equal(agreed.result.state.memory.naming.agreements.length, 1);
});

test('F2 controls: another aspect or figure keeps the adoption, another quote on the same naming judgment does not', async () => {
  const none = await run({ naming: [adopt] }, turns);
  assert.deepEqual(adoption(none.system, none.all), { allowed: true, section: true });
  // Same quote but the held judgment is not about naming.
  const whole = await run({ naming: [adopt], gaps: [heldOn(q3, 'whole')] }, turns);
  assert.deepEqual(adoption(whole.system, whole.all), { allowed: true, section: true });
  // A naming hold on the same figure under another quote still holds that figure's naming judgment: the unit is the figure.
  const sameFigure = await run({ naming: [adopt], gaps: [heldOn(q4, 'naming')] }, turns);
  assert.deepEqual(adoption(sameFigure.system, sameFigure.all), { allowed: false, section: false });
  // A naming hold on another figure leaves the adoption alone, whatever quote it cites.
  const other = await run({ naming: [adopt], gaps: [heldOn(q4, 'naming', b)] }, turns);
  assert.deepEqual(adoption(other.system, other.all), { allowed: true, section: true });
});

// F4 (audit B2-2): with long material, the adoption of the partner's proposal keeps its target, proposal and declaration format.
test('F4: with long material, the adoption section keeps the candidate figures, the proposal and the declaration format', async () => {
  const wide = (figure: string, action: string) => ({ ...gap(figure, 'explicit', action), quoteId: q3, evidence: [q3], discrepancy: '判断材料'.repeat(1600) + figure });
  const withAdoption = await run({ naming: [adopt], gaps: [wide(a, 'repair_now'), wide(b, 'repair_now'), wide(slots[2], 'repair_now')] }, turns);
  assert.equal(withAdoption.request.inputBudget, undefined, 'v41 reduces nothing');
  const text = withAdoption.request.messages.flatMap(m => typeof m.content === 'string' ? [m.content] : []).join('\n');
  assert.match(text, /対象の候補/);
  assert.match(text, /採用できる案/);
  assert.match(text, /##採用 引用ID 図形ID 名前/);
  assert.match(withAdoption.system, /相手案の採用：可/);
});

// F2, record side (parent request): the replacement is recorded on the execution; C's plan is not rewritten.
test('F2 record: the replaced adoption is recorded on the execution, and the plan keeps the adoption C chose', async () => {
  const held = await run({ naming: [adopt], gaps: [heldOn(q3, 'naming')] }, turns);
  const record = v38DecisionTrace(held.result.selected, held.result.projection, held.result.prepared.generationContext);
  assert.deepEqual(record.execution.namingSettled, [{ quoteId: q3, from: 'adopt_human_proposal', reason: 'held_same_judgment' }]);
  assert.equal(held.result.selected.plan.naming.some(choice => choice.kind === 'adopt_human_proposal' && choice.quoteId === q3), true);
  assert.equal(held.result.projection.execution.naming.some(choice => choice.kind === 'adopt_human_proposal'), false);
  // Controls: no hold, nothing is recorded.
  const none = await run({ naming: [adopt] }, turns);
  const plain = v38DecisionTrace(none.result.selected, none.result.projection, none.result.prepared.generationContext);
  assert.equal(plain.execution.namingSettled, undefined);
});

test('both conditions publish the public utterance alone and record the adoption according to the executed naming permission', async () => {
  const fixture = { naming: [adopt], gaps: [heldOn(q3, 'naming')] };
  const reply = 'うん、「折れ耳」にしよう。\n##採用 ' + q3 + ' ' + a + ' 折れ耳';
  for (const strategy of ['bypass-enabled', 'repair-first'] as const) {
    const { result, system } = await run(fixture, turns, reply, createTrialMemory(), strategy);
    const record = v38DecisionTrace(result.selected, result.projection, result.prepared.generationContext);
    const holds = strategy === 'bypass-enabled';
    assert.deepEqual(result.published, { turn: 5, speaker: 'ai', text: 'うん、「折れ耳」にしよう。' });
    assert.equal(record.plan.issues[0].action.kind, 'hold');
    assert.equal(record.execution.issues[0].action.kind, holds ? 'hold' : 'gather');
    assert.equal(/相手案の採用：可/.test(system), !holds);
    assert.equal(record.execution.namingSettled?.[0].reason, holds ? 'held_same_judgment' : undefined);
    assert.equal(result.state.memory.naming.agreements.length, holds ? 0 : 1);
    if (!holds) {
      const { proposal } = result.state.memory.naming.agreements[0];
      assert.equal(proposal.figureId, a);
      assert.equal(proposal.quoteId, q3);
      assert.equal(proposal.name, '折れ耳');
    }
  }
});

// ---- Fix round 2 (re-audit R2-1, R2-2) ------------------------------------------------------------------------------------------
const quoteOf = (turn: number, body: string) => `q_${turn}_0_${body.length}`;

test('G1: the held judgment must be about the adopted figure; a proposal on another figure in the same quote is not swept in', async () => {
  const both = '最初の方の名前はまだ考え中で、隣の方は「折れ耳」にしない？';
  const q = quoteOf(1, both);
  const adoptB = { kind: 'propose', quoteId: q, figureId: b, name: '折れ耳', priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false };
  const held = (figure: string) => heldOn(q, 'naming', figure);
  const turn = [{ turn: 1, speaker: 'human' as const, text: both }];
  const reply = `最初の方はまだ迷うね。隣は「折れ耳」でいいよ。\n##採用 ${q} ${b} 折れ耳`;
  // The audit's counterexample: holding a's name must not remove the adoption of b's name.
  const other = await run({ target: { figures: [a, b], center: a, comparisonFigures: [b] }, naming: [adoptB], gaps: [held(a)] }, turn, reply);
  assert.deepEqual(adoption(other.system, other.all), { allowed: true, section: true });
  assert.equal(other.result.state.memory.naming.agreements.length, 1);
  // Control: holding b's own name removes it.
  const same = await run({ target: { figures: [a, b], center: a, comparisonFigures: [b] }, naming: [adoptB], gaps: [held(b)] }, turn, reply);
  assert.deepEqual(adoption(same.system, same.all), { allowed: false, section: false });
  assert.equal(same.result.state.memory.naming.agreements.length, 0);
});

test('G1: a reconfirmation on the same figure stays held even without the earlier quote in the issue evidence', async () => {
  const first = '「折れ耳」はどう？';
  const q1 = quoteOf(1, first), later = 'さっきの「折れ耳」でいいかな？', q3r = quoteOf(3, later);
  const keep = { kind: 'propose', quoteId: q1, figureId: a, name: '折れ耳', priorQuoteId: null, handling: 'keep', mode: 'full', correctReferent: false };
  const one = await run({ naming: [keep] }, [{ turn: 1, speaker: 'human', text: first }], 'うーん。');
  const history = [{ turn: 1, speaker: 'human' as const, text: first }, { turn: 2, speaker: 'ai' as const, text: 'うーん。' },
    { turn: 3, speaker: 'human' as const, text: later }];
  const reconfirm = { kind: 'reconfirm', quoteId: q3r, figureId: a, name: null, priorQuoteId: q1, handling: 'adopt', mode: 'full', correctReferent: false };
  const held = { ...namingGap(a), quoteId: q3r, evidence: [q1, q3r] };
  const reply = `うーん、まだ決めかねる。\n##採用 ${q1} ${a} 折れ耳`;
  const holding = await run({ naming: [reconfirm], gaps: [held] }, history, reply, one.result.state.memory);
  assert.deepEqual(adoption(holding.system, holding.all), { allowed: false, section: false });
  assert.equal(holding.result.state.memory.naming.agreements.length, 0);
  // H1 (re-audit 3, blocking 2): the same hold whose evidence lacks the original quote holds it too; the figure decides.
  const thisQuoteOnly = await run({ naming: [reconfirm], gaps: [{ ...held, evidence: [q3r] }] }, history, reply, one.result.state.memory);
  assert.deepEqual(adoption(thisQuoteOnly.system, thisQuoteOnly.all), { allowed: false, section: false });
  assert.equal(thisQuoteOnly.result.state.memory.naming.agreements.length, 0);
  // Controls: without the hold it is agreed; a hold on another figure does not remove it.
  const free = await run({ naming: [reconfirm] }, history, reply, one.result.state.memory);
  assert.equal(free.result.state.memory.naming.agreements.length, 1);
  const elsewhere = await run({ naming: [reconfirm], gaps: [{ ...held, figures: [b] }] }, history, reply, one.result.state.memory);
  assert.deepEqual(adoption(elsewhere.system, elsewhere.all), { allowed: true, section: true });
});

test('G2: a rename that is held takes its retraction of the old name with it; a withdrawal on its own stays', async () => {
  const first = '「鳥」にしよう。', q1 = quoteOf(1, first);
  const rename = 'さっきの「鳥」は「折れ耳」に変えるのはどうかな？', q4 = quoteOf(4, rename);
  const agreeBird = { kind: 'propose', quoteId: q1, figureId: a, name: '鳥', priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false };
  const one = await run({ naming: [agreeBird] }, [{ turn: 1, speaker: 'human', text: first }], `いいね。\n##採用 ${q1} ${a} 鳥`);
  assert.equal(one.result.state.memory.naming.agreements.length, 1);
  const history = [{ turn: 1, speaker: 'human' as const, text: first }, { turn: 2, speaker: 'ai' as const, text: 'いいね。' },
    { turn: 3, speaker: 'human' as const, text: 'うん。' }, { turn: 4, speaker: 'human' as const, text: rename }];
  const renameAct = { kind: 'rename', quoteId: q4, figureId: a, name: '折れ耳', priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false };
  const held = heldOn(q4, 'naming');
  const retract = `まだ決めかねる。\n##撤回 ${q4} ${a} 鳥`;
  const prior = one.result.state.memory;
  const holding = await run({ naming: [renameAct], gaps: [held] }, history, retract, prior);
  // The audit's counterexample: the old name was withdrawn and nothing replaced it.
  assert.equal(holding.result.state.memory.naming.withdrawals.length, 0);
  assert.equal(holding.result.state.memory.naming.agreements.length, 1);
  assert.equal(holding.result.projection.execution.naming.some(choice => choice.kind === 'retract'), false);
  assert.doesNotMatch(holding.system, /撤回：可/);
  const record = v38DecisionTrace(holding.result.selected, holding.result.projection, holding.result.prepared.generationContext);
  assert.deepEqual(record.execution.namingSettled?.map(row => row.from).sort(), ['adopt_human_proposal', 'retract']);
  // Control: without the hold, the rename retracts the old name and agrees the new one.
  const both = `いいね。\n##撤回 ${q4} ${a} 鳥\n##採用 ${q4} ${a} 折れ耳`;
  const free = await run({ naming: [renameAct] }, history, both, prior);
  assert.equal(free.result.state.memory.naming.withdrawals.length, 1);
  assert.equal(free.result.state.memory.naming.agreements.length, 2);
  // H1: a withdrawal on its own is a naming operation on the held figure as well, so it is not carried out either.
  const withdraw = { kind: 'withdraw', quoteId: q4, figureId: a, name: null, priorQuoteId: null, handling: 'keep', mode: 'full', correctReferent: false };
  const alone = await run({ naming: [withdraw], gaps: [held] }, history, retract, prior);
  assert.equal(alone.result.projection.execution.naming.some(choice => choice.kind === 'retract'), false);
  assert.equal(alone.result.state.memory.naming.withdrawals.length, 0);
  // Control: a hold on another figure leaves the withdrawal.
  const elsewhere = await run({ naming: [withdraw], gaps: [{ ...held, figures: [b] }] }, history, retract, prior);
  assert.equal(elsewhere.result.projection.execution.naming.some(choice => choice.kind === 'retract'), true);
});

// ---- Fix round 3 (audit 3, blocking 1): a held target correction leaves the established agreement and its proposal alone ----------
test('H1/H2: holding a target correction removes both halves of it; the agreement on the old figure and its proposal stay', async () => {
  const first = '「鳥」にしよう。', q1 = quoteOf(1, first);
  const fix = 'ごめん、「鳥」は隣の形の方だよ。片側だけ羽が上がって見える方。', q3 = quoteOf(3, fix);
  const again = '突き出した小さい方が羽で、そこだけ上向きだよ。その形が「鳥」でいい？', q5 = quoteOf(5, again);
  const agree = { kind: 'propose', quoteId: q1, figureId: a, name: '鳥', priorQuoteId: null, handling: 'adopt', mode: 'full', correctReferent: false };
  const correct = { kind: 'correct', quoteId: q3, figureId: b, name: null, priorQuoteId: q1, handling: 'adopt', mode: 'full', correctReferent: true };
  const reconfirm = { kind: 'reconfirm', quoteId: q5, figureId: b, name: null, priorQuoteId: q1, handling: 'adopt', mode: 'full', correctReferent: false };
  const target = { target: { figures: [b], center: b, comparisonFigures: [a] } };
  const heldB = { ...namingGap(b), quoteId: q3, evidence: [q1, q3] };
  const one = await run({ naming: [agree] }, [{ turn: 1, speaker: 'human', text: first }], `うん、「鳥」でいいね。\n##採用 ${q1} ${a} 鳥`);
  assert.equal(one.result.state.memory.naming.agreements.length, 1);
  const history3 = [{ turn: 1, speaker: 'human' as const, text: first }, { turn: 2, speaker: 'ai' as const, text: 'うん、「鳥」でいいね。' },
    { turn: 3, speaker: 'human' as const, text: fix }];
  const history5 = [...history3, { turn: 4, speaker: 'ai' as const, text: 'ちょっと考え中。' }, { turn: 5, speaker: 'human' as const, text: again }];
  const memory = (value: { result: { state: { memory: ReturnType<typeof createTrialMemory> } } }, restore: boolean) =>
    restore ? JSON.parse(JSON.stringify(value.result.state.memory)) as ReturnType<typeof createTrialMemory> : value.result.state.memory;
  for (const restore of [false, true]) {
    const held = await run({ ...target, naming: [correct], gaps: [heldB] }, history3, 'ちょっと考え中。', memory(one, restore));
    const naming = held.result.state.memory.naming;
    // The audit's counterexample: the original proposal was moved to b and set back to unadopted.
    assert.equal(naming.withdrawals.length, 0);
    assert.equal(naming.agreements.length, 1);
    assert.equal(naming.agreements[0].proposal.figureId, a);
    assert.equal(naming.humanSources?.find(source => source.quoteId === q1)?.figureId, a, 'the proposal keeps its figure');
    assert.equal(naming.unadoptedHumanProposalQuoteIds?.includes(q1 as never) ?? false, false, 'the established proposal is not turned back into an unadopted one');
    assert.equal(held.result.projection.execution.naming.length, 0, 'both halves of the correction are out of the execution');
    const record = v38DecisionTrace(held.result.selected, held.result.projection, held.result.prepared.generationContext);
    assert.deepEqual(record.execution.namingSettled?.map(row => row.from).sort(), ['adopt_human_proposal', 'retract']);
    // Reconfirming an already adopted source on b fails A's pending-proposal contract and cannot create a second agreement.
    const next = await run({ ...target, naming: [reconfirm] }, history5, `うん、「鳥」でいいよ。\n##採用 ${q1} ${b} 鳥`, memory(held, restore));
    assert.equal(next.result.prepared.visualDecision!.trace.fallbackReason, 'invalid_response');
    assert.equal(next.result.state.memory.naming.agreements.length, 1);
    assert.equal(next.result.state.memory.naming.agreements[0].proposal.figureId, a);
  }
  // Controls: without a hold, and with the hold turned into gather by repair-first, the correction retracts a and agrees b as before.
  const declared = `いいよ、隣の「鳥」ね。\n##撤回 ${q3} ${a} 鳥\n##採用 ${q1} ${b} 鳥`;
  const free = await run({ ...target, naming: [correct] }, history3, declared, one.result.state.memory);
  const gathered = await run({ ...target, naming: [correct], gaps: [heldB] }, history3, declared, one.result.state.memory, 'repair-first');
  for (const row of [free, gathered]) {
    assert.equal(row.result.state.memory.naming.withdrawals.length, 1);
    assert.equal(row.result.state.memory.naming.agreements.at(-1)?.proposal.figureId, b);
  }
  assert.equal(gathered.result.projection.execution.issues.some(({ action }) => action.kind === 'hold'), false, 'the hold became gather');
});
