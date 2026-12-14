import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { COMBO_NEXT_TEXT } from '../dialogue-model/runtime/diagnostics/v38-combo-next-text.ts';
import { COMBO_GENERATION_TEXT } from '../dialogue-model/runtime/diagnostics/v38-combo-generation-text.ts';
import { buildEvidenceTable, type QuoteId } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { buildHumanRequestQuestions } from '../dialogue-model/runtime/jev-strategy-trial/human-requests.ts';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import type { NamingAgreement } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import { preparePlan } from '../dialogue-model/runtime/jev-strategy-trial/plan.ts';
import { prepareJevRecognition } from '../dialogue-model/runtime/jev-strategy-trial/prestage.ts';
import { buildProgressFacts } from '../dialogue-model/runtime/jev-strategy-trial/progress.ts';
import { V38_DEFAULT_VARIANT, v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import type { JevChoiceInput } from '../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import type { PublicTurn } from '../dialogue-model/runtime/v26/contract.ts';

const legacy = v38Context(V38_DEFAULT_VARIANT, 'relative_0');
const { next_532a5550: base, next_6302ca9b: measured, next_r1: proposed } = COMBO_NEXT_TEXT;
function context(next: typeof base | typeof measured | typeof proposed) {
  return { ...legacy, combo: { next, generation: COMBO_GENERATION_TEXT.intro_532a5550 } };
}
const reference = context(measured);
const candidates = [reference, context(proposed)];
const contexts = [legacy, context(base), ...candidates];
const figures = ['s1', 's2', 's3'];
const comparison = { guide: '自側', figures: { s1: {}, s2: {}, s3: {} }, differenceTexts: [], pairDifferences: [], relations: [] };

function answers(request: JevChoiceInput, choices: Record<string, string>) {
  for (const key of Object.keys(choices)) assert.ok(request.questions[key], key);
  return Object.fromEntries(Object.entries(request.questions).map(([key, { criteria }]) => {
    const labels = Object.keys(criteria);
    const choice = choices[key] ?? labels[0];
    assert.ok(labels.includes(choice), key + ' missing ' + choice);
    return [key, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(k => [k, Number(k === choice)])) }];
  }));
}

type Scene = { count: number; retractLast?: boolean; revisit?: boolean; text?: string; focus?: string };
function prepare(v38: typeof legacy, { count, retractLast, revisit, text = '続きは？', focus }: Scene,
  direction = 'advance_0_6', extra: Record<string, string> = {}) {
  const publicTurns: PublicTurn[] = [];
  function say(speaker: PublicTurn['speaker'], text: string): QuoteId {
    const turn = publicTurns.length + 1;
    publicTurns.push({ speaker, text, turn });
    return `q_${turn}_0_${text.length}`;
  }
  const issues = revisit ? [{ id: 'pending', point: '羽の向き', figures: ['s3'], evidence: [say('human', '羽の向きは？')] }] : [];
  if (revisit) say('ai', '向きは後で見よう。');
  const agreements: NamingAgreement[] = figures.slice(0, count).map((figureId, i) => {
    const name = ['丸', '角', '波'][i];
    const quoteId = say('human', name + 'にしよう。');
    const proposal = { figureId, name, quoteId, turn: publicTurns.length, proposedBy: 'human' } as const;
    say('ai', name + 'で決まり。');
    return { proposal, evidenceQuoteId: quoteId, turn: publicTurns.length, mode: 'full' };
  });
  const withdrawals = retractLast ? [{ agreement: agreements.at(-1)!, evidenceQuoteId: say('human', '今の名前は取り消そう。'), turn: publicTurns.length }] : [];
  if (retractLast) say('ai', '取り消そう。');
  say('human', text);
  const evidence = buildEvidenceTable({ publicTurns, existingIssues: issues,
    quotes: [...agreements.map(row => row.proposal.quoteId), ...withdrawals.map(row => row.evidenceQuoteId)] });
  const memory = { ...createTrialMemory({ newIssues: evidence.existingIssues }),
    naming: { proposals: agreements.map(row => row.proposal), agreements, withdrawals } };
  const common = { task: '呼び名を決める', v38, figures, publicTurns, comparison, memory,
    progress: buildProgressFacts({ evidence, memory }), agreedFixes: true };
  const front = prepareJevRecognition({ ...common, evidence, previousAttention: null, progressMode: 'facts' });
  const recognition = front.decode(answers(front.request, { request_direction: direction, ...extra }));
  assert.equal(recognition.status, 'ok');
  const plan = preparePlan({ ...common, recognition, previousFocus: focus });
  function destination(choice: string) {
    const { root } = plan.decode(answers(plan.request, { turn_plan: 'human', human_destination: choice })).plan;
    assert.equal(root.kind, 'human');
    return root.destination;
  }
  return { front: front.request, plan: plan.request, request: recognition.requests.direction, destination, ordinary: plan.ordinary?.plan };
}

test('N registers the frozen proposed wording with the five approved changes', () => {
  const json = JSON.stringify(proposed);
  assert.equal(json.length, 1314);
  assert.equal(Buffer.byteLength(json), 3428);
  assert.equal(createHash('sha256').update(json).digest('hex'), 'e7919150355cacbb2ac92fb2b98e37efc525afaae499d868d4aff51740703cb8');
  for (const table of [base, measured, proposed]) {
    assert.ok([table, table.before, table.after, table.plan].every(Object.isFrozen));
    assert.equal(COMBO_NEXT_TEXT[table.version], table);
  }
  assert.deepEqual(proposed.before, measured.before);
  assert.equal(proposed.after.humanSelects, measured.after.humanSelects);
  assert.equal(proposed.plan.withoutCandidates, measured.plan.withoutCandidates);
  assert.equal(proposed.after.delegate.length - measured.after.delegate.length, 21);
  assert.equal(proposed.after.unspecified.length - measured.after.unspecified.length, -11);
  assert.equal(proposed.after.criteria.length - measured.after.criteria.length, -27);
  assert.equal(proposed.plan.noDestination.length - measured.plan.noDestination.length, 5);
  assert.equal(proposed.plan.withCandidates.length - measured.plan.withCandidates.length, 38);
});

test('N versions preserve the ordinary request, switching only while an agreement is current', () => {
  const scenes = [{ count: 0 }, { count: 1 }, { count: 1, retractLast: true }, { count: 2, retractLast: true }, { count: 3 }];
  // These digests come from the two original Git revisions running prepare() without combo.
  const digest = (v38: typeof legacy) => createHash('sha256').update(JSON.stringify(scenes.map(scene => {
    const { front, plan } = prepare(v38, scene);
    return [front.questions.request_direction, plan.questions.human_destination];
  }))).digest('hex');
  assert.equal(digest(legacy), 'a7e6598b8034cffccb063300d1e25e41b42fe05e5fa67134808a40f19d6d2ba3');
  assert.equal(digest(reference), '1d25d17ef7ab15c6e04f82177f53076ec8f686d08144943c7b0de138ab3a1ea1');
  for (const scene of scenes) {
    const old = prepare(legacy, scene), explicit = prepare(context(base), scene);
    assert.equal(JSON.stringify([old.front, old.plan]), JSON.stringify([explicit.front, explicit.plan]));
    const current = scene.count > Number(!!scene.retractLast);
    assert.ok(old.plan.questions.human_destination.instructions.endsWith(base.plan.withCandidates));
    for (const v38 of candidates) {
      const table = v38.combo.next;
      const candidate = prepare(v38, scene, 'advance_0_6');
      const q = candidate.front.questions.request_direction;
      assert.equal(JSON.stringify(old.front) === JSON.stringify(candidate.front), !current);
      assert.ok(q.instructions.endsWith(current ? table.after.criteria : table.before.criteria));
      assert.deepEqual(old.request, candidate.request);
      for (const stage of ['front', 'plan'] as const) {
        // The same null-destination label is also rendered in the plan's rootDestinations.
        const expected = JSON.parse(old[stage].state);
        if (stage === 'plan' && scene.count < 3) {
          const destinations = expected.rootDestinations.turn_plan.human;
          assert.equal(destinations.human_0, base.plan.noDestination);
          destinations.human_0 = table.plan.noDestination;
        }
        assert.equal(JSON.stringify(expected), candidate[stage].state);
        const ids = (req: JevChoiceInput) => Object.entries(req.questions).map(([key, q]) => [key, Object.keys(q.criteria)]);
        assert.deepEqual(ids(old[stage]), ids(candidate[stage]));
      }
      const menu = candidate.plan.questions.human_destination;
      if (scene.count < figures.length) {
        assert.ok(menu.instructions.endsWith(table.plan.withCandidates));
        assert.equal(menu.criteria.human_0, table.plan.noDestination);
      } else {
        assert.equal(candidate.request.kind, 'advance');
        assert.equal(candidate.request.requestedWork.kind, 'unspecified');
        assert.ok(menu.instructions.endsWith(table.plan.withoutCandidates));
        assert.equal(JSON.stringify(candidate.plan).split(table.plan.withoutCandidates).length - 1, 1);
        assert.ok(!menu.instructions.includes(table.plan.withCandidates));
        assert.deepEqual(Object.keys(menu.criteria), ['human_0']);
        assert.equal(candidate.destination('human_0'), null);
      }
    }
  }
});

test('N allows an answer on another figure without advancing after an earlier agreement', () => {
  const text = '羽の先は上を向いている？';
  const quoteId = 'q_3_0_' + text.length;
  for (const v38 of candidates) {
    const row = prepare(v38, { count: 1, focus: 's2', text }, 'none', {
      ['referent_m_3_0_' + text.length]: 'figures_2', attention: 'single_2', reply_0: 'answer',
    });
    assert.ok(row.front.questions.request_direction.instructions.endsWith(v38.combo.next.after.criteria));
    assert.equal(JSON.parse(row.plan.state).attention.center, 's2');
    assert.equal(row.request.kind, 'none');
    assert.equal(row.ordinary?.root.kind, 'stay');
    assert.deepEqual(row.ordinary?.replies, [{ quoteId, kind: 'answer' }]);
  }
});

test('N retains Jev choices for delegation, missing information, self-selection, exhaustion and explicit returns', () => {
  for (const v38 of contexts) {
    const cue = prepare(v38, { count: 1, focus: 's2' });
    assert.deepEqual(Object.keys(cue.plan.questions.human_destination.criteria), ['human_0', 'human_1']);
    assert.equal(cue.destination('human_0'), null);
    assert.deepEqual(cue.destination('human_1'), { kind: 'figure', figureId: 's3' });
    for (const text of ['それで？', '次を選んで。']) {
      const delegated = prepare(v38, { count: 1, text }, 'advance_0_4');
      assert.deepEqual(delegated.destination('human_0'), { kind: 'figure', figureId: 's2' });
    }
    const waiting = prepare(v38, { count: 1, text: '私が選ぶよ。' }, 'advance_0_5');
    assert.match(waiting.plan.questions.human_destination.criteria.human_0, /待つ/u);
    assert.equal(waiting.destination('human_0'), null);
    const empty = prepare(v38, { count: 3, text: 'そっちで選んで。' }, 'advance_0_4');
    assert.deepEqual(Object.keys(empty.plan.questions.human_destination.criteria), ['human_0']);
    assert.equal(empty.destination('human_0'), null);
    const back = prepare(v38, { count: 1, revisit: true, text: 'さっきの羽の向きに戻ろう。' }, 'advance_0_3');
    assert.deepEqual(back.destination('human_0'), { kind: 'issue', issueId: 'pending' });
    const settled = prepare(v38, { count: 3, text: '最初の丸に戻ろう。' }, 'advance_0_0');
    assert.deepEqual(settled.destination('human_0'), { kind: 'figure', figureId: 's1' });
  }
});

test('N excludes a pending adoption and the previous focus before publication', () => {
  const text = '丸にしよう。続きは？';
  const quoteId = 'q_1_0_6';
  for (const v38 of contexts) {
    // Whole turn, proposed name, then the separate request (three local topics).
    const cue = prepare(v38, { count: 0, text, focus: 's2' }, 'advance_2_8', {
      referent_m_1_0_6: 'figures_1', attention: 'single_1',
      partner_name_start: 'n_0', partner_name_end: 'n_1', partner_name_proposal: 'adopt_full_' + quoteId,
    });
    assert.deepEqual(cue.request, { kind: 'advance', initiator: 'human', quoteId: 'q_1_6_' + text.length,
      requestedWork: { kind: 'unspecified' } });
    assert.deepEqual(JSON.parse(cue.plan.state).pendingAdoptions, [{ figureId: 's1', quoteId, mode: 'full' }]);
    assert.deepEqual(Object.keys(cue.plan.questions.human_destination.criteria), ['human_0', 'human_1']);
    assert.deepEqual(cue.destination('human_1'), { kind: 'figure', figureId: 's3' });
  }
});

test('N preserves IDs and decoding in single and split destination menus', () => {
  for (const split of [false, true]) {
    const publicTurns = Array.from({ length: split ? 16 : 1 }, (_, i) => ({ turn: i + 1, speaker: 'human' as const, text: '続きは？' }));
    const evidence = buildEvidenceTable({ publicTurns });
    const old = buildHumanRequestQuestions(evidence, figures, legacy);
    for (const v38 of candidates) {
      const { after } = v38.combo.next;
      const current = buildHumanRequestQuestions(evidence, figures, v38, true);
      assert.equal(!!current.questions.request_destination_0, split);
      assert.deepEqual(Object.keys(current.questions), Object.keys(old.questions));
      const first = split ? 0 : 4;
      const q = current.questions.request_direction;
      assert.ok(q.instructions.endsWith(after.criteria));
      assert.deepEqual(Object.keys(q.criteria), Object.keys(old.questions.request_direction.criteria));
      if (split) assert.deepEqual(current.questions.request_destination_0, old.questions.request_destination_0);
      for (const [i, kind] of ['delegate_to_ai', 'human_selects_next', 'unspecified', 'specified'].entries()) {
        const id = i < 3 ? 'advance_0_' + (first + i) : split ? 'advance_0_specified' : 'advance_0_1';
        assert.ok(q.criteria[id]);
        if (i < 3) assert.ok(q.criteria[id].endsWith([after.delegate, after.humanSelects, after.unspecified][i] + '。'));
        const selected = { request_direction: id, request_destination_0: 'destination_1' };
        const { direction } = current.decode(selected);
        assert.deepEqual(direction, old.decode(selected).direction);
        assert.equal(direction.kind, 'advance');
        assert.equal(direction.requestedWork.kind, kind);
        if (direction.requestedWork.kind === 'specified') assert.deepEqual(direction.requestedWork.destination, { kind: 'figure', figureId: 's2' });
      }
    }
  }
});
