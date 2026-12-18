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

// v41 D stage 3: one source for this turn's naming permission. A repaired figure gets one conditional state, never a
// permission plus a separate prohibition, and nothing spreads to other figures, adoptions or agreements.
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
  aspect: 'whole', gap: kind, ownView: '角が二つ', partnerView: '鳥に見える', discrepancy: '見立てが違う', evidence: [quote],
  action, origin: 'ai', originQuoteId: null });
const base = { target: { figures: [a], center: a, comparisonFigures: [] }, references: [], observations: [],
  replies: [], naming: [], proposeNamesFor: [], parentCoverage: [], gaps: [], movement: stay, close: 'continue' };

async function run(fixture: Row, publicTurns: readonly { turn: number; speaker: 'human' | 'ai'; text: string }[] = [{ turn: 1, speaker: 'human', text }], reply = '鳥かあ、どうだろう。') {
  const runtime = createTrialTurns(trial, {
    participantV41: true,
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) { return JSON.stringify(stagedDecision(request, { ...base, ...fixture })); },
    async generate() { return reply; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const result = await runtime.runTurn({ task: '共同命名', publicTurns, prior: createTrialMemory() }, 'bypass-enabled');
  assert.equal(result.status, 'published');
  const request = result.generationRequest;
  const contents = request.messages.flatMap(m => typeof m.content === 'string' ? [m.content] : []);
  return { request, system: contents.at(-1)!, all: contents.join('\n'), result };
}

test('a permitted figure under repair gets one conditional state and no separate prohibition', async () => {
  const { request, system, all } = await run({ gaps: [gap(a, 'explicit', 'repair_now')], proposeNamesFor: [a] });
  assert.deepEqual(request.permittedNameFigures, [a]);
  assert.match(system, new RegExp(`新規提案：不可（${a} に限り、相手から名前を求められた場合だけ可）`));
  // The permission row and the sentence for the permitted figures state the same condition for the same figures.
  assert.equal([...system.matchAll(/相手から名前を求められた場合だけ/gu)].length, 2);
  assert.match(system, new RegExp(`このうち ${a} は今回の食い違いを扱っているため、相手から名前を求められた場合だけ提案できます`));
  assert.doesNotMatch(system, /一つ提案するか、見送って構いません/);
  // The general prohibition line no longer travels beside the permission.
  assert.doesNotMatch(all, /命名は見送ってください/);
  assert.ok(!prompts.V41_PARTICIPANT_INSTRUCTIONS.includes('命名は見送ってください'));
});

test('only the repaired figure is conditional; another permitted figure stays open', async () => {
  const { system } = await run({ gaps: [gap(a, 'explicit', 'repair_now'), gap(b, 'undetermined', 'hold')], proposeNamesFor: [a, b] });
  assert.match(system, new RegExp(`新規提案：可（${b}）。${a} は相手から名前を求められた場合だけ可`));
  assert.match(system, new RegExp(`このうち ${a} は今回の食い違いを扱っているため、相手から名前を求められた場合だけ提案できます`));
  assert.doesNotMatch(system, new RegExp(`このうち[^。]*${b}`));
  assert.match(system, /会話の流れに沿って一つ提案するか、見送って構いません/);
});

test('without a repair the request is unchanged: gather, hold and a repair on another figure add no lock', async () => {
  for (const gaps of [[gap(a, 'undetermined', 'gather')], [gap(a, 'undetermined', 'hold')], [gap(b, 'explicit', 'repair_now')]]) {
    const { system } = await run({ gaps, proposeNamesFor: [a] });
    assert.match(system, /新規提案：可（指定された対象のみ）/);
    assert.doesNotMatch(system, /相手から名前を求められた場合/);
  }
});

// F1 (audit B1-1). A request over the budget sends a reduced copy of the plan. It must not carry a raw naming action that
// the single source of this turn's permission has already settled otherwise.
test('F1: an over-budget request does not carry the raw naming plan beside the settled permission', async () => {
  const long = (figure: string, action: string) => ({ ...gap(figure, 'explicit', action), discrepancy: '判断材料'.repeat(1600) + figure });
  const { request, system, all } = await run({ gaps: [long(a, 'repair_now'), long(b, 'repair_now'), long(slots[2], 'repair_now')], proposeNamesFor: [a] });
  assert.ok(request.inputBudget && request.inputBudget.changedPathCount > 0, 'the request is over budget');
  assert.match(system, new RegExp(`新規提案：不可（${a} に限り、相手から名前を求められた場合だけ可）`));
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
const heldOn = (quoteId: string, aspect: string, figure = a) => ({ ...gap(figure, 'undetermined', 'hold'), quoteId, evidence: [quoteId], aspect });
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

test('F2 controls: another aspect, another quote or no hold keep the adoption', async () => {
  const none = await run({ naming: [adopt] }, turns);
  assert.deepEqual(adoption(none.system, none.all), { allowed: true, section: true });
  // Same quote but the held judgment is not about naming.
  const whole = await run({ naming: [adopt], gaps: [heldOn(q3, 'whole')] }, turns);
  assert.deepEqual(adoption(whole.system, whole.all), { allowed: true, section: true });
  // A naming hold on the other current quote.
  const other = await run({ naming: [adopt], gaps: [heldOn(q4, 'naming')] }, turns);
  assert.deepEqual(adoption(other.system, other.all), { allowed: true, section: true });
});

// F4 (audit B2-2): over budget, the adoption of the partner's proposal keeps its target, proposal and declaration format.
test('F4: over budget, the adoption section keeps the candidate figures, the proposal and the declaration format', async () => {
  const wide = (figure: string, action: string) => ({ ...gap(figure, 'explicit', action), quoteId: q3, evidence: [q3], discrepancy: '判断材料'.repeat(1600) + figure });
  const withAdoption = await run({ naming: [adopt], gaps: [wide(a, 'repair_now'), wide(b, 'repair_now'), wide(slots[2], 'repair_now')] }, turns);
  assert.ok(withAdoption.request.inputBudget && withAdoption.request.inputBudget.changedPathCount > 0, 'over budget');
  assert.deepEqual(withAdoption.request.inputBudget.unrestoredKeys, []);
  assert.ok(withAdoption.request.inputBudget.restoredKeys?.includes('相手の案の採用'));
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
