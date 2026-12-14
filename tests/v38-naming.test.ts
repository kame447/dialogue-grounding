import assert from 'node:assert/strict';
import test from 'node:test';
import type { JevChoiceInput } from '../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import { V38_PARTICIPANT_PROFILE } from '../dialogue-model/runtime/jev-strategy-trial/contract.ts';
import type { QuoteId } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { assertJevLimits } from '../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import { issueStatus } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { createV36TurnRuntime } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import type { V36PrivateState } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { researchHash } from '../dialogue-model/runtime/v2/research-profile.ts';
import type { Strategy } from '../dialogue-model/runtime/v26/contract.ts';
import type { V26Event } from '../dialogue-model/runtime/v26/state.ts';
import { anchors, observationMemo, ownImage, slots } from './support/v26-scenarios/fixtures.ts';

const [a, b] = slots;
const quote = (turn: number, text: string, start = 0): QuoteId => `q_${turn}_${start}_${start + text.length}`;
type Script = {
  human: string;
  reply: string;
  choose?: (field: string, labels: string[]) => string | undefined;
  units?: readonly string[];
  precedingHuman?: string;
};

async function session(strategy: Strategy = 'repair-first') {
  const jev: JevChoiceInput[] = [], generations: string[] = [];
  let script: Script;
  let flight: V36PrivateState;
  const events: V26Event[] = [{ seq: 1, id: 'event-1', speaker: 'ai', nonReferential: true, text: 'どの形から見ましょうか。' }];
  const create = () => createV36TurnRuntime({
    participantDialogueProfile: V38_PARTICIPANT_PROFILE, rotationMode: 'relative_0', strategy, profileSha256: 'a'.repeat(64),
    own: { ownAnchors: anchors, ownImage }, timeouts: { localMs: 1000, decisionMs: 1000, generationMs: 1000, observationMs: 1000 },
    observer: { async observeAll() { return structuredClone(observationMemo); }, async reobserve() { assert.fail('unexpected reobservation'); } },
    onPersistInFlight(state) { flight = structuredClone(state); },
    onJevTurnTrace(trace) { assert.doesNotThrow(() => researchHash(structuredClone(trace))); },
    async jev(request) {
      assertJevLimits(request);
      jev.push(request);
      return Object.fromEntries(Object.entries(request.questions).map(([field, question]) => {
        const labels = Object.keys(question.criteria);
        const choice = script.choose?.(field, labels) ?? labels[0];
        assert.ok(labels.includes(choice), `${field} has no choice ${choice}`);
        return [field, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
      }));
    },
    client: { async complete(messages, { phase }) {
      if (phase === 'generation') {
        generations.push(JSON.stringify(messages));
        return { text: script.reply };
      }
      const input = String(messages.at(-1)!.content);
      const parts = phase === 'local_extraction' && input === script.human && script.units ? script.units : [input];
      let end = 0;
      const units = parts.map(text => {
        const start = input.indexOf(text, end);
        assert.ok(start >= 0);
        end = start + text.length;
        return { start, end, text };
      });
      return { text: JSON.stringify({ units }) };
    } },
  });
  let runtime = create();
  let state: V36PrivateState = await runtime.initializePrivateState();
  function append(speaker: 'ai' | 'human', text: string) {
    const seq = events.length + 1;
    const id = 'event-' + seq;
    events.push({ seq, id, speaker, text });
    return id;
  }
  function restore(saved = structuredClone(state)) {
    runtime = create();
    state = runtime.restorePrivateState(saved, events, researchHash(observationMemo));
  }
  async function exchange(next: Script, resume = false) {
    script = next;
    if (script.precedingHuman) append('human', script.precedingHuman);
    const lastEventId = append('human', script.human);
    const requestSeq = state.judgments.length + 1;
    const run = () => runtime.runAiTurn({ events, lastEventId, requestSeq, privateState: state });
    let result = await run();
    if (resume) {
      const sends = jev.length;
      restore(flight);
      result = await run();
      assert.equal(jev.length, sends);
    }
    append('ai', result.text);
    state = await runtime.completeDeferredAiExtraction(result.privateState, events, undefined, undefined);
    assert.doesNotMatch(result.text, /##/u);
    return state.trialState!.memory;
  }
  return { jev, generations, exchange, restore, state: () => structuredClone(state), attempts: () => runtime.getAttempts() };
}

function offer(id: QuoteId, start: number, end: number, action: 'keep' | 'adopt_full' = 'keep', referent = 'figures_1'): Script['choose'] {
  return field => {
    if (field === 'partner_name_proposal') return action + '_' + id;
    if (field === 'referent_m_' + id.slice(2)) return referent;
    if (field === 'partner_name_start') return 'n_' + start % 100;
    if (field === 'partner_name_end') return 'n_' + end % 100;
    if (field === 'partner_name_start_block') return 'n_' + Math.floor(start / 100);
    if (field === 'partner_name_end_block') return 'n_' + Math.floor(end / 100);
  };
}

for (const [human, start, name, figure, repeated] of [
  ['じゃあ山で', 3, '山', a, true], ['じゃあ「山」で', 4, '山', a, true],
  ['山みたいなのは「風車」で', 8, '風車', a, false], ['じゃあ山で', 3, '山', b, false],
] as const) test(`T9a preserves the original human name in ${human} when AI proposes 山 on ${figure}`, async () => {
  const h = await session();
  const id = quote(2, human);
  const choose = offer(id, start, start + name.length)!;
  const { naming } = await h.exchange({ human, reply: `「山」はどう？\n##提案 ${figure} 山`,
    choose: (field, labels) => field === 'naming_' + slots.indexOf(figure) ? 'may_propose' : choose(field, labels) });
  assert.deepEqual(naming.humanSources, [{ quoteId: id, proposedBy: 'human', figureId: a, span: { start, end: start + name.length, name } }]);
  assert.deepEqual(naming.unadoptedHumanProposalQuoteIds, [id]);
  assert.deepEqual(naming.proposals.map(p => p.figureId), repeated ? [] : [figure]);
  h.restore();
  const bad = h.state();
  Object.assign(bad.trialState!.memory.naming.humanSources![0].span!, { name: '別名' });
  assert.throws(() => h.restore(bad), { code: 'invalid_state' });
});

function assertNumberedTurns(requests: JevChoiceInput[], turns: string[], blocks = false) {
  const expected = turns.map((text, i) => {
    const chars = Array.from(text);
    return quote(i + 2, text) + ' ' + chars.map((char, index) => `[${index}]${char}`).join('') + `[${chars.length}]`;
  });
  const fields = ['partner_name_start', 'partner_name_end'];
  if (blocks) fields.push('partner_name_start_block', 'partner_name_end_block');
  for (const field of fields) {
    const question = requests.find(request => request.questions[field])?.questions[field];
    assert.ok(question, field);
    assert.match(question.instructions, /今回の人の発話の番号で/u);
    assert.ok(question.instructions.length <= 40_000);
    assert.deepEqual(question.instructions.split('\n').slice(1), expected);
  }
}

test('T9a uses whole-turn blocks for a long quote and records absolute UTF-16 offsets', async () => {
  const h = await session();
  const prefix = '見えたよ。';
  const unit = 'あ'.repeat(299) + '🗻山' + 'でどう？';
  const id = quote(2, unit, prefix.length);
  const { naming } = await h.exchange({ human: prefix + unit, units: [prefix, unit], reply: 'もう少し見よう。',
    choose: offer(id, prefix.length + 299, prefix.length + 301, 'keep', 'unknown') });
  assert.deepEqual(naming.humanSources, [{ quoteId: id, proposedBy: 'human', figureId: null,
    span: { start: prefix.length + 299, end: prefix.length + 302, name: '🗻山' } }]);
  assert.equal(h.jev.length, 1);
  assertNumberedTurns(h.jev, [prefix + unit], true);
  h.restore();
});

const intro = '首は短いね。', suggestion = '呼び名は風車でどう？';
const twoUnits = intro + suggestion;
const suffixId = quote(2, suggestion, intro.length);
test('T9a uses blocks when only the whole turn exceeds 253 characters', async () => {
  const h = await session();
  const prefix = 'あ'.repeat(195);
  const suffix = suggestion + 'い'.repeat(49);
  const id = quote(2, suffix, prefix.length);
  const { naming } = await h.exchange({ human: prefix + suffix, units: [prefix, suffix], reply: 'なるほど。', choose: offer(id, 199, 201) });
  assertNumberedTurns(h.jev, [prefix + suffix], true);
  assert.deepEqual(naming.humanSources?.[0].span, { start: 199, end: 201, name: '風車' });
});

for (const id of [suffixId, quote(2, twoUnits)]) {
  test(`T9a/T12 one set of turn boundaries identifies 風車 in ${id} under both strategies`, async () => {
    const wire = [];
    for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
      const h = await session(strategy);
      const { naming } = await h.exchange({ human: twoUnits, units: [intro, suggestion], reply: 'なるほど。', choose: offer(id, 10, 12) });
      assertNumberedTurns(h.jev, [twoUnits]);
      assert.deepEqual(naming.humanSources?.[0].span, { start: 10, end: 12, name: '風車' });
      h.restore();
      const next = await h.exchange({ human: 'どうかな？', reply: `「風車」にしよう。\n##採用 ${id} ${a} 風車`,
        choose: (field, labels) => field === 'partner_proposal_' + id ? labels.find(label => label.startsWith('adopt_full')) : undefined });
      assert.deepEqual(next.naming.agreements.map(row => row.proposal), [
        { figureId: a, name: '風車', proposedBy: 'human', quoteId: id, turn: 2 },
      ]);
      wire.push(JSON.stringify(h.jev));
    }
    assert.equal(wire[0], wire[1]);
  });
}

for (const [id, start, end] of [[quote(2, intro), 10, 12], [suffixId, 4, 6]] as const) {
  test(`T9a keeps a proposal unresolved when ${start}–${end} falls outside ${id}`, async () => {
    const h = await session();
    const { naming } = await h.exchange({ human: twoUnits, units: [intro, suggestion], reply: 'なるほど。', choose: offer(id, start, end) });
    assert.equal(naming.humanSources?.[0].span, null);
    assert.deepEqual(naming.unadoptedHumanProposalQuoteIds, [id]);
    h.restore();
  });
}

test('T9a restores the absolute span after a surrogate pair in the preceding unit', async () => {
  const h = await session();
  const prefix = '🗻に見える。';
  const id = quote(2, suggestion, prefix.length);
  const { naming } = await h.exchange({ human: prefix + suggestion, units: [prefix, suggestion], reply: 'なるほど。', choose: offer(id, 10, 12) });
  assert.deepEqual(naming.humanSources?.[0].span, { start: 11, end: 13, name: '風車' });
  h.restore();
});

test('T9a numbers consecutive human turns independently and decodes against the selected turn', async () => {
  const precedingHuman = '🗻の名前は山で。';
  for (const [id, expected] of [
    [quote(2, precedingHuman), { start: 6, end: 7, name: '山' }],
    [quote(3, suggestion), { start: 5, end: 6, name: '車' }],
  ] as const) {
    const h = await session();
    const { naming } = await h.exchange({ precedingHuman, human: suggestion, reply: 'なるほど。', choose: offer(id, 5, 6) });
    assertNumberedTurns(h.jev, [precedingHuman, suggestion]);
    assert.deepEqual(naming.humanSources?.[0].span, expected);
    h.restore();
  }
});

test('T9a keeps an unknown span unresolved and never infers an agreement from punctuation', async () => {
  const h = await session();
  const human = '「山」はどう？', id = quote(2, human);
  const { naming } = await h.exchange({ human, reply: `「山」だね。\n##採用 ${id} ${a} 山`,
    choose: field => field === 'partner_name_proposal' ? 'adopt_full_' + id : field.startsWith('partner_name_') ? 'unknown' : undefined });
  assert.deepEqual(naming.humanSources, [{ quoteId: id, proposedBy: 'human', figureId: null, span: null }]);
  assert.deepEqual(naming.agreements, []);
  assert.deepEqual(naming.unadoptedHumanProposalQuoteIds, [id]);
  for (const [index, figure] of [a, b].entries()) {
    const next = await h.exchange({ human: '別の案はある？', reply: `「鳥」はどう？\n##提案 ${figure} 鳥`,
      choose: field => field === 'naming_' + index ? 'may_propose' : undefined });
    assert.deepEqual(next.naming.unadoptedHumanProposalQuoteIds, [id]);
    assert.ok(next.naming.proposals.some(p => p.name === '鳥' && p.figureId === figure && p.proposedBy === 'ai'));
  }
});

async function openPoint(h: Awaited<ReturnType<typeof session>>, target = 'figures_1') {
  return h.exchange({ human: '首が短く見えるけど、同じ図形？', reply: 'こちらでは長く見えるよ。',
    choose: field => field.startsWith('new_gap_') ? 'explicit' : field.startsWith('new_target_') ? target : undefined });
}

for (const [figure, name, proposalStatus] of [[a, '風車', 'not_requested'], [a, '山', 'missing_report'], [b, '風車', 'missing_report']] as const) {
  test(`T9/T12 adoption of ${name} on ${figure} with a required proposal on ${a}`, async () => {
    const wire = [];
    for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
      const h = await session(strategy);
      await openPoint(h);
      const human = '呼び名は風車でどう？', id = quote(4, human);
      const choose = offer(id, 4, 6, 'adopt_full', figure === a ? 'figures_1' : 'figures_2')!;
      const { naming } = await h.exchange({ human, reply: `「${name}」にしよう。\n##採用 ${figure} ${name}`,
        choose: (field, labels) => field === 'practical_binding_0' ? 'practical_0' : field.startsWith('new_gap_') ? 'continues_0'
          : field.startsWith('row_stay_') ? 'practical' : choose(field, labels) });
      const trace = h.attempts().at(-1) as { jevCommandedNames: string[]; proposalStatus: string; adoption: unknown };
      assert.deepEqual(trace.jevCommandedNames, [a]);
      assert.equal(trace.proposalStatus, proposalStatus);
      const proposal = name === '風車' ? { figureId: figure, name, proposedBy: 'human', quoteId: id, turn: 4 } : null;
      assert.deepEqual(trace.adoption, { permitted: [id], declaration: 'reported', report: { figure, name }, established: proposal });
      assert.deepEqual(naming.agreements, proposal ? [{ proposal, mode: 'full', evidenceQuoteId: id, turn: 5 }] : []);
      assert.deepEqual(naming.unadoptedHumanProposalQuoteIds ?? [], proposal ? [] : [id]);
      assert.equal(h.generations.length, 2);
      const payload = JSON.parse(JSON.parse(h.generations[1]).find((m: { content: unknown }) =>
        typeof m.content === 'string' && m.content.startsWith('{"課題"')).content);
      const adoption = payload.相手の案の採用;
      assert.deepEqual(adoption.対象の候補, [figure]);
      assert.deepEqual(adoption.採用できる案[0].名称範囲, { start: 4, end: 6, name: '風車' });
      wire.push(JSON.stringify([h.jev, h.generations]));
    }
    assert.ok(wire[0] === wire[1]);
  });
}

const earlier = '山はどう？', earlierId = quote(2, earlier);
const later = '切れ込み二つの形は山で', laterId = quote(4, later);
async function pendingMountain(h: Awaited<ReturnType<typeof session>>, issueFigures = 'figures_1') {
  const suggest = offer(earlierId, 0, 1, 'keep', 'unknown')!;
  await h.exchange({ human: earlier, reply: 'どの形かな？',
    choose: (field, labels) => field.startsWith('new_gap_') ? 'explicit'
      : field.startsWith('new_target_') ? issueFigures : suggest(field, labels) });
  h.restore();
}

function adoption(reply: string, relation = 'same_adoption_0', human = later): Script {
  const suggest = offer(quote(4, human), 9, 10, 'adopt_full', 'unknown')!;
  return { human, reply, choose: (field, labels) =>
    field === 'partner_proposal_' + earlierId ? relation : field === 'partner_update_basis' ? 'current'
      : field === 'parent_coverage_0' ? 'on_adoption_0' : suggest(field, labels) };
}

for (const [label, report, figure, covers] of [
  ['match', `${laterId} ${a} 山`, a, true], ['different target', `${laterId} ${b} 山`, b, false],
  ['absent', '', null, false], ['wrong name', `${laterId} ${a} 舟`, null, false],
  ['different citation', `${earlierId} ${a} 山`, null, false], ['malformed', 'q_4_0_11', null, false],
] as const) test(`T9b/d, T12 conditional adoption: ${label}`, async () => {
  const wire = [];
  for (const strategy of ['repair-first', 'bypass-enabled'] as const) {
    const h = await session(strategy);
    await pendingMountain(h);
    const { naming, issues } = await h.exchange(adoption('山にしよう。' + (report ? '\n##採用 ' + report : '')));
    assert.deepEqual(naming.agreements.map(row => row.proposal.figureId), figure ? [figure] : []);
    assert.deepEqual(naming.unadoptedHumanProposalQuoteIds, covers ? [] : figure ? [earlierId] : [earlierId, laterId]);
    assert.equal(issueStatus(issues[0], naming), covers ? 'covered' : 'open');
    assert.equal(issues[0].resolution, null);
    assert.equal(naming.humanLinks?.length ?? 0, Number(covers));
    const trace = h.attempts().at(-1) as { appliedNameLinks: unknown[]; appliedParentCoverage: unknown[] };
    assert.deepEqual(trace.appliedNameLinks, naming.humanLinks ?? []);
    assert.equal(trace.appliedParentCoverage.length, Number(covers));
    assert.doesNotMatch(h.generations[1], /coverIfAdopted|partner_update_basis|same_adoption|adoptionQuoteId|on_adoption_/u);
    assert.equal(h.jev.filter(request => request.questions.partner_name_proposal).length, 2);
    wire.push(JSON.stringify([h.jev, h.generations]));
    const sends = h.jev.length;
    await h.exchange({ human: '次の形も見よう。', reply: 'うん。' });
    const next = h.jev.slice(sends).find(request => request.questions.partner_name_proposal)!;
    assert.equal(Object.hasOwn(next.questions, 'partner_proposal_' + earlierId), !covers);
  }
  assert.ok(wire[0] === wire[1]);
});

test('T9b replacement is explicit, and neither matching spelling nor a conflicting same-name decision retires a source', async () => {
  for (const [relation, name, retired] of [['replace_adoption_0', '舟', true], ['same_adoption_0', '舟', false], ['keep', '山', false]] as const) {
    const h = await session();
    await pendingMountain(h);
    const { naming } = await h.exchange(adoption(`${name}にしよう。\n##採用 ${laterId} ${a} ${name}`, relation, later.replace('山', name)));
    assert.equal(naming.agreements[0].proposal.name, name);
    assert.deepEqual(naming.unadoptedHumanProposalQuoteIds, retired ? [] : [earlierId]);
    assert.equal(naming.humanSources?.length, 2);
    assert.equal(naming.humanLinks?.[0]?.relation, retired ? 'replace' : undefined);
  }
});

test('T9d two sources without a citation cannot be disambiguated by spelling alone', async () => {
  const h = await session();
  await pendingMountain(h);
  const { naming, issues } = await h.exchange(adoption(`山にしよう。\n##採用 ${a} 山`, 'adopt_full'));
  assert.deepEqual(naming.agreements, []);
  assert.deepEqual(naming.unadoptedHumanProposalQuoteIds, [earlierId, laterId]);
  assert.equal(issueStatus(issues[0], naming), 'open');
});

test('T9e/T10 a replayed adoption commits once, and withdrawal plus readoption does not reinstate old coverage', async () => {
  const h = await session();
  await pendingMountain(h);
  const result = await h.exchange(adoption(`山にしよう。\n##採用 ${laterId} ${a} 山`), true);
  assert.equal(result.naming.agreements.length, 1);
  assert.equal(result.naming.humanLinks?.length, 1);
  assert.equal(result.issues[0].parentCoverage.length, 1);
  assert.equal(h.state().judgments.length, 2);
  h.restore();
  const withdrawn = await h.exchange({ human: '山という名前はやめよう。', reply: '取り消そう。',
    choose: (field, labels) => field === 'naming_0' ? labels.find(l => l.startsWith('retract_')) : undefined });
  assert.equal(withdrawn.naming.withdrawals.length, 1);
  assert.equal(issueStatus(withdrawn.issues[0], withdrawn.naming), 'open');
  h.restore();
  const again = await h.exchange({ human: 'やっぱり山がいい。', reply: 'じゃあ山にしよう。',
    choose: (field, labels) => field === 'naming_0' ? labels.find(l => l.startsWith('agree_full_')) : undefined });
  assert.deepEqual(again.naming.agreements.map(row => [row.turn, row.proposal.quoteId]), [[5, laterId], [9, laterId]]);
  assert.equal(again.naming.humanLinks?.length, 1);
  assert.equal(issueStatus(again.issues[0], again.naming), 'open');
});

for (const when of ['adjacent', 'later', 'feature only']) test(`T9c agreement on an AI proposal: ${when}`, async () => {
  const h = await session();
  const human = '切れ込みの形は山かな？', id = quote(2, human);
  const suggest = offer(id, 7, 8, 'keep', 'unknown')!;
  await h.exchange({ human, reply: `じゃあ「丘」はどう？\n##提案 ${a} 丘`,
    choose: (field, labels) => field === 'naming_0' ? 'may_propose' : field.startsWith('new_gap_') ? 'explicit'
      : field.startsWith('new_target_') ? 'figures_1' : suggest(field, labels) });
  if (when === 'later') await h.exchange({ human: 'ちょっと待って。', reply: 'うん。' });
  const accepts = when !== 'feature only';
  const { naming, issues } = await h.exchange({
    human: accepts ? 'さっきの丘でいいよ。' : '切れ込みだけは合ってるよ。',
    reply: accepts ? '丘でいこう。' : '名前は考えよう。',
    choose: (field, labels) => field === 'naming_0' && accepts ? labels.find(l => l.startsWith('agree_full_'))
      : field === 'partner_proposal_' + id ? 'replace_agreement_0' : field === 'parent_coverage_0' ? 'covered' : undefined });
  assert.equal(naming.agreements.length, Number(accepts));
  assert.deepEqual(naming.unadoptedHumanProposalQuoteIds, accepts ? [] : [id]);
  assert.equal(issueStatus(issues[0], naming), accepts ? 'covered' : 'open');
  if (accepts) {
    assert.equal(naming.agreements[0].proposal.proposedBy, 'ai');
    assert.equal(naming.humanLinks?.[0].proposalQuoteId, naming.agreements[0].proposal.quoteId);
  }
});

test('T9c saved human proposal is adopted from its original citation', async () => {
  const h = await session();
  await pendingMountain(h);
  const result = await h.exchange({ human: 'さっきの案でいい？', reply: `山だね。\n##採用 ${earlierId} ${a} 山`,
    choose: field => field === 'partner_proposal_' + earlierId ? 'adopt_full' : field === 'partner_update_basis' ? earlierId
      : field === 'parent_coverage_0' ? 'on_adoption_0' : undefined });
  assert.equal(result.naming.agreements[0].proposal.quoteId, earlierId);
  assert.deepEqual(result.naming.unadoptedHumanProposalQuoteIds, []);
  assert.equal(issueStatus(result.issues[0], result.naming), 'covered');
});

test('T9d coverage requires every parent, including an independently accepted AI proposal', async () => {
  for (const acceptOther of [false, true]) {
    const h = await session();
    await h.exchange({ human: '二枚の端が違うね。', reply: `片方は「凧」はどう？\n##提案 ${b} 凧`,
      choose: field => field === 'naming_1' ? 'may_propose' : field.startsWith('new_gap_') ? 'explicit'
        : field.startsWith('new_target_') ? 'figures_3' : undefined });
    const human = acceptOther ? '凧でいいよ。もう一方は山で' : '凧は保留。もう一方は山で';
    const id = quote(4, human), start = human.indexOf('山');
    const pick = offer(id, start, start + 1, 'adopt_full', 'unknown')!;
    const { naming, issues } = await h.exchange({ human, reply: `山で決まり。\n##採用 ${id} ${a} 山`,
      choose: (field, labels) => field === 'naming_1' && acceptOther ? labels.find(l => l.startsWith('agree_full_'))
        : field === 'parent_coverage_0' ? 'on_adoption_0' : pick(field, labels) });
    assert.equal(naming.agreements.length, acceptOther ? 2 : 1);
    assert.equal(issueStatus(issues[0], naming), acceptOther ? 'covered' : 'open');
    if (acceptOther) assert.deepEqual(issues[0].parentCoverage[0].parents.map(p => p.figureId), [a, b]);
  }
});

test('T9d/e an independent resolution survives withdrawal while a dependent point reopens', async () => {
  const h = await session();
  await openPoint(h);
  await h.exchange({ human: '背中の端の向きも違うかな？', reply: 'こちらでは下向きだよ。',
    choose: field => field.startsWith('new_gap_') ? 'explicit' : field.startsWith('new_target_') ? 'figures_1' : undefined });
  const human = '首の長さは同じだった。名前は山で。', id = quote(6, human), start = human.indexOf('山');
  const pick = offer(id, start, start + 1, 'adopt_full')!;
  const result = await h.exchange({ human, reply: `山でいいね。\n##採用 ${id} ${a} 山`,
    choose: (field, labels) => field === 'resolve_0' ? 'basis_0' : field.startsWith('parent_coverage_') ? 'on_adoption_0' : pick(field, labels) });
  assert.deepEqual(result.issues.map(issue => issueStatus(issue, result.naming)), ['resolved', 'covered']);
  assert.deepEqual(result.issues[0].parentCoverage, []);
  const after = await h.exchange({ human: '山はやめよう。', reply: '取り消そう。',
    choose: (field, labels) => field === 'naming_0' ? labels.find(l => l.startsWith('retract_')) : undefined });
  assert.deepEqual(after.issues.map(issue => issueStatus(issue, after.naming)), ['resolved', 'open']);
});
