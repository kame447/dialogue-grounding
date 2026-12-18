import assert from 'node:assert/strict';
import test from 'node:test';
import { profileFor } from '../dialogue-model/runtime/diagnostics/v38-naming-live.mjs';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { createTrialTurns } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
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

async function run(fixture: Row) {
  const runtime = createTrialTurns(trial, {
    participantV41: true,
    async jev() { assert.fail('unexpected JEV'); },
    async decideVisual(request) { return JSON.stringify(stagedDecision(request, { ...base, ...fixture })); },
    async generate() { return '鳥かあ、どうだろう。'; },
  }, { agreedFixes: true, disableAutoMerge: true,
    v38: { ...v38Context(manifest.variant, manifest.rotationMode), combo: binding.text, participantV39: true } });
  const result = await runtime.runTurn({ task: '共同命名', publicTurns: [{ turn: 1, speaker: 'human', text }], prior: createTrialMemory() }, 'bypass-enabled');
  assert.equal(result.status, 'published');
  const request = result.generationRequest;
  const contents = request.messages.flatMap(m => typeof m.content === 'string' ? [m.content] : []);
  return { request, system: contents.at(-1)!, all: contents.join('\n') };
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
