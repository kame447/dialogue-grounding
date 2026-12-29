import assert from 'node:assert/strict';
import test from 'node:test';
import type { NamingChoice } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import { settleV38Publications } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { V42_GATHER_DIRECTIVE, V42_GENERATION_LINES, V42_REVISIT_APPROACH } from '../dialogue-model/runtime/jev-strategy-trial/v42-instructions.ts';
import { V43_NAMING_RESTRICTION_LINES, V43_REPAIR_DIRECTIVES } from '../dialogue-model/runtime/jev-strategy-trial/v43-instructions.ts';
import { a, b, pair, quote, stay } from './support/v43-scenarios.ts';
import type { Right, Run, Step } from './support/v43-scenarios.ts';

// §5.3. All earlier agreements, proposals, gaps and coverage come from published turns.
const first = 'issue_2_local_2';
const twoSentences = 'issue_2_local_4';
const second = 'issue_4_local_2';
const proposal = '「帆船」はどう？\n##提案 ' + a + ' 帆船';
const proposalId = 'q_3_1_3'; // the two characters inside 「」 at turn 3
const ask = 'こっちだと旗の先は左向きだよ。そっちではどう？';
const humanGap = '左の舟の旗は右を向いて見えるよ。';
const gapQuote = quote(2, humanGap);
const disagreement = '旗の先が向く方向が違う';
const uncertainty = '旗の左右の見え方が違うかもしれない';

function gap(quoteId: string, kind: 'explicit' | 'suspected' | 'undetermined' = 'explicit') {
  return { existingIssueId: null, point: '旗の先はどちらを向くか', quoteId, figures: [a],
    correctReferent: false, aspect: 'orientation', gap: kind, ownView: '旗の先は左',
    partnerView: kind === 'undetermined' ? '旗が折り返して見えて先が右か左か迷っている' : '旗の先は右',
    discrepancy: kind === 'explicit' ? disagreement : kind === 'suspected' ? uncertainty : '旗の先が左向きという見方で一致するかは未確定',
    evidence: [quoteId], status: 'open', humanLed: 'none', humanLedQuoteId: null, judgmentRight: null };
}

function act(quoteId: string, judgmentRight: Right, kind = 'propose', name: string | null = '帆船', priorQuoteId: string | null = null) {
  return { kind, quoteId, figureId: a, name, priorQuoteId, handling: 'adopt', mode: 'full', correctReferent: false, judgmentRight };
}
const adopt = (q: string, name = '帆船') => 'うん、「' + name + '」でいこう。\n##採用 ' + q + ' ' + a + ' ' + name;
const accept = (q: string) => 'うん、そうしよう。\n##合意 ' + q + ' ' + a + ' 帆船';
const delegate = (q: string) => ({ ...stay, kind: 'human', choose: 'ai', quoteId: q });
const underWay: Step = { human: humanGap, recognition: { gaps: [gap(gapQuote)] },
  handling: [{ id: first, action: 'repair_now' }], reply: ask };
const offered: Step = { human: '左の舟の形に名前をつけてくれる？', recognition: { proposeNamesFor: [a] }, reply: proposal };
const covered = [{ issueId: first, decision: 'covered' }];

function openGap(run: Run, id: string) {
  assert.deepEqual(run.trace.openGapFigures, [{ figureId: a, issueIds: [id] }]);
  const issue = run.memory.issues.find(row => row.id === id);
  assert.ok(issue);
  assert.equal(issue.resolution, null);
  assert.equal(issue.latestRecognition?.status, 'open');
  return issue;
}

function names(choices: readonly NamingChoice[] | undefined, expected: string[], right?: Right) {
  assert.ok(choices);
  assert.deepEqual(choices.map(row => row.kind), expected);
  for (const row of choices) {
    if (row.kind === 'adopt_human_proposal' || row.kind === 'agree') {
      assert.equal(row.judgmentRight, right);
      assert.equal(row.kind === 'agree' ? row.figureId : row.source?.figureId, a);
    }
  }
}

function unchanged(run: Run) {
  assert.deepEqual(run.trace.intervention, []);
  assert.equal(run.execution.namingRestricted, undefined);
  assert.doesNotMatch(run.system, /命名の制限/u);
}

function restricted(run: Run, id: string, operations: string[], added: string[], tail: 'repair' | 'move' | 'revisit') {
  const rows = run.execution.namingRestricted;
  assert.equal(rows?.length, 1);
  const row = rows![0];
  assert.equal(row.figureId, a);
  assert.deepEqual(row.blockedBy, [id]);
  assert.deepEqual(row.operations.map(op => op.from).sort(), [...operations].sort());
  assert.deepEqual(row.repairAdded, added);
  assert.equal(run.metrics.namingRestrictions, 1);
  const { common, repair, partner } = V43_NAMING_RESTRICTION_LINES;
  assert.equal(run.system.split(common.replace('{図形ID}', a)).length - 1, 1);
  assert.match(run.system, /名前が決まったようにも言わない/u);
  assert.match(run.system, /新規提案：不可.*相手案の採用：不可.*新たな合意の確定：不可/u);
  assert.equal(run.system.includes(repair), tail === 'repair');
  assert.equal(run.system.includes(partner), tail === 'move');
  assert.equal(run.system.includes('名前より先に'), tail === 'repair');
  assert.equal(run.system.includes('持ち出さず'), tail === 'move');
}

function repairDirective(run: Run, gapKind: 'explicit' | 'suspected', when: '今回の認定' | '過去の認定') {
  const rows = run.payload.論点への指示;
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.deepEqual(row.対象, [a]);
  assert.equal(row[when].違い, gapKind === 'explicit' ? disagreement : uncertainty);
  assert.equal(row[when === '過去の認定' ? '今回の認定' : '過去の認定'], undefined);
  assert.equal(row.指示.includes('食い違いが確認できています'), gapKind === 'explicit');
  assert.equal(row.指示.includes('食い違いがあるとはまだ確認できていません'), gapKind === 'suspected');
  assert.equal(row.指示, V43_REPAIR_DIRECTIVES[gapKind] + '\n' + V42_GENERATION_LINES.repair_now);
}

function addedRepair(run: Run, id: string, turn: number, kind: 'explicit' | 'suspected') {
  assert.deepEqual(run.plan.issues, []);
  assert.deepEqual(run.trace.intervention, []);
  assert.deepEqual(run.trace.planIssues, [{ id, action: 'repair_now' }]);
  const issue = openGap(run, id);
  assert.equal(issue.latestRecognition?.turn, turn);
  assert.equal(issue.attempts.at(-1)?.kind, 'repair_now');
  assert.equal(issue.attempts.at(-1)?.turn, run.trace.turnIndex + 1);
  repairDirective(run, kind, '過去の認定');
  assert.equal(run.payload.論点への指示[0].過去の認定.手番, turn);
}

function established(run: Run, q: string, via: 'agree' | 'adopt_human_proposal', human: boolean, gaps: string[]) {
  assert.deepEqual(run.publication.agreements, [{ figureId: a, name: '帆船', proposedBy: via === 'agree' ? 'ai' : 'human',
    proposalQuoteId: via === 'agree' ? proposalId : q, mode: 'full', evidenceQuoteId: q }]);
  assert.deepEqual(run.publication.humanSettledNaming, human
    ? [{ figureId: a, name: '帆船', quoteId: q, via, openGapIssueIds: gaps }] : []);
}

function missed(run: Run) {
  assert.deepEqual(run.publication.agreements, []);
  assert.deepEqual(run.publication.humanSettledNaming, []);
}

function aiP5(allow: Run, repair: Run, to: 'repair_now' | 'left_open_for_partner_move' | 'left_open_for_settled_naming') {
  for (const run of [allow, repair]) {
    openGap(run, twoSentences);
    assert.deepEqual(run.plan.issues[0].action, { kind: 'practical', origin: { kind: 'ai' } });
    assert.deepEqual(run.trace.research.visualDecision.selection?.decide, [twoSentences]);
    assert.ok(run.trace.research.visualDecision.selection?.candidates?.handling[0].actions.includes('practical'));
  }
  assert.deepEqual(allow.trace.planIssues, [{ id: twoSentences, action: 'practical', origin: 'ai' }]);
  assert.ok(allow.payload.論点への指示[0].指示.endsWith(V42_GENERATION_LINES.practical));
  assert.equal(allow.metrics.p5.ai.executed, 1);
  assert.deepEqual(repair.trace.intervention, [{ issueId: twoSentences, from: 'practical', to, dependency: 'issue' }]);
  assert.equal(repair.metrics.p5.ai.replaced, 1);
  assert.equal(repair.metrics.p5.ai[to], 1);
  assert.equal(repair.metrics.p5.human.replaced, 0);
  const action = to === 'repair_now' ? 'repair_now' : 'in_progress';
  assert.deepEqual(repair.trace.planIssues, [{ id: twoSentences, action }]);
  assert.deepEqual(repair.execution.issues.map(row => row.action), [{ kind: action }]);
  assert.equal(repair.memory.issues[0].attempts.at(-1)?.kind, action);
  if (action === 'repair_now') repairDirective(repair, 'explicit', '今回の認定');
  else {
    assert.equal(repair.payload.論点への指示.length, 1);
    assert.match(repair.payload.論点への指示[0].対応, /この点への対応は未評価/u);
    assert.equal(repair.payload.論点への指示[0].指示, undefined);
  }
}

for (const [scene, suffix] of [
  [1, '呼び名はどうする？'], [2, '真ん中は飛ばして次は任せるよ。'], [3, '次は任せるよ。'],
] as const) test('v43 #' + scene + ' AI 主導 P5 と移動の扱い　' + suffix, async () => {
  const human = humanGap + suffix;
  const q = quote(2, human);
  // In #2 the partner passes b. Passing a itself would hold the issue and C would never choose P5.
  const { allow, repair } = await pair([{ human, recognition: { gaps: [gap(q)], proposeNamesFor: [a],
    ...(scene !== 1 && { movement: delegate(q) }), ...(scene === 2 && { figurePass: { figures: [b], quoteId: q } }) },
    handling: [{ id: twoSentences, action: 'practical' }], reply: proposal, repairReply: scene === 2 ? 'じゃあ右の形を見よう。' : ask }], false);
  aiP5(allow, repair, scene === 2 ? 'left_open_for_partner_move' : 'repair_now');
  assert.equal(allow.execution.root.kind, scene === 1 ? 'stay' : 'human');
  assert.equal(repair.execution.root.kind, scene === 2 ? 'human' : 'stay');
  if (scene === 2) {
    assert.deepEqual(repair.execution.root, allow.execution.root);
    assert.deepEqual(repair.trace.research.visualDecision.handover?.moveRequest.figures, [b]);
  }
  if (scene === 3) {
    assert.deepEqual(repair.trace.research.visualDecision.handover?.moveRequest.leave, []);
    assert.equal(repair.trace.research.visualDecision.handover?.moveRequest.figures, undefined);
    assert.ok(repair.payload.移行の依頼);
    assert.equal(repair.execution.arrival, null);
  }
  names(allow.plan.naming, ['may_propose']);
  names(allow.trace.naming, ['may_propose']);
  names(repair.trace.naming, []);
  restricted(repair, twoSentences, ['may_propose'], [], scene === 2 ? 'move' : 'repair');
  assert.deepEqual(allow.trace.jevPermittedNames, [a]);
  assert.deepEqual(repair.trace.jevPermittedNames, []);
  assert.deepEqual(allow.trace.recordedProposal, { figure: a, name: '帆船' });
  assert.equal(allow.metrics.recordedProposalsOnOpenGap, 1);
  assert.equal(repair.metrics.recordedProposals, 0);
  missed(allow);
  missed(repair);
});

const question = '左の舟を「帆船」にしない？';
const decision = '左の舟は「帆船」で決まり。';
const q4 = quote(4, decision);
const decided: Step = { human: decision, recognition: { naming: [act(q4, 'human_settled')] }, reply: adopt(q4) };
const coveredDecision: Step = { ...decided, recognition: { ...decided.recognition, parentCoverage: covered } };

test('v43 #4 今回触れていない食い違いを修復し、判断を求められた案を残す', async () => {
  const q = quote(4, question);
  const { allow, repair } = await pair([underWay, { human: question, recognition: { naming: [act(q, 'ai_retained')] },
    reply: adopt(q), repairReply: ask }], false);
  openGap(allow, first);
  names(allow.plan.naming, ['adopt_human_proposal'], 'ai_retained');
  names(allow.trace.naming, ['adopt_human_proposal'], 'ai_retained');
  assert.match(allow.system, /相手案の採用：可/u);
  established(allow, q, 'adopt_human_proposal', false, [first]);
  assert.equal(allow.metrics.retainedAgreementsOnOpenGap, 1);
  names(repair.trace.naming, ['keep_human_proposal']);
  assert.deepEqual(repair.memory.naming.unadoptedHumanProposalQuoteIds, [q]);
  restricted(repair, first, ['adopt_human_proposal'], [first], 'repair');
  addedRepair(repair, first, 2, 'explicit');
  missed(repair);
});

for (const coverage of [false, true]) test(coverage ? 'v43 #11b 今回の採用を前提にした包含の前にずれを記録する'
  : 'v43 #5 人の確定案と競合する新規提案を両条件から外す', async () => {
  const step = coverage ? coveredDecision : { ...decided, recognition: { ...decided.recognition, proposeNamesFor: [a] } };
  const { allow, repair } = await pair([underWay, step], true);
  for (const run of [allow, repair]) {
    const issue = openGap(run, first);
    names(run.plan.naming, coverage ? ['adopt_human_proposal'] : ['adopt_human_proposal', 'may_propose'], 'human_settled');
    names(run.trace.naming, ['adopt_human_proposal'], 'human_settled');
    assert.deepEqual(run.trace.jevPermittedNames, []);
    assert.deepEqual(run.trace.planIssues, []);
    assert.match(run.system, /新規提案：不可.*相手案の採用：可/u);
    unchanged(run);
    established(run, q4, 'adopt_human_proposal', true, [first]);
    assert.deepEqual(run.metrics.humanSettled, { total: 1, withOpenGap: 1, withoutOpenGap: 0 });
    assert.equal(run.metrics.retainedAgreementsOnOpenGap, 0);
    assert.deepEqual(issue.parentCoverage.map(row => row.decision), coverage ? ['covered'] : []);
    if (coverage) {
      const choice = run.trace.naming[0];
      assert.ok(choice.kind === 'adopt_human_proposal');
      assert.deepEqual(choice.coverIfAdopted, [{ issueId: first, figureId: a }]);
    }
  }
});

const unsure = '旗の先は右向きに見えるかな。';
const suspected: Step = { human: unsure, recognition: { gaps: [gap(quote(4, unsure), 'suspected')] },
  handling: [{ id: second, action: 'repair_now' }], reply: ask };
for (const coverage of [false, true]) test(coverage ? 'v43 #11a 今回の受諾が前提の包含では制限を免れない'
  : 'v43 #6 AI 案の受諾を見送り、疑いの有無を確かめる', async () => {
  const human = 'じゃあさっきの「帆船」でいいよね？';
  const q = quote(6, human);
  const { allow, repair } = await pair([offered, suspected, { human, recognition: {
    naming: [act(q, 'ai_retained', 'accept', null, proposalId)],
    ...(coverage && { parentCoverage: [{ issueId: second, decision: 'covered' }] }) },
    reply: accept(q), repairReply: ask }], false);
  const issue = openGap(allow, second);
  assert.deepEqual(issue.parentCoverage.map(row => row.decision), coverage ? ['covered'] : []);
  assert.deepEqual(repair.memory.issues[0].parentCoverage, []);
  names(allow.plan.naming, ['agree'], 'ai_retained');
  names(allow.trace.naming, ['agree'], 'ai_retained');
  assert.match(allow.system, /新たな合意の確定：可/u);
  established(allow, q, 'agree', false, [second]);
  assert.equal(allow.metrics.retainedAgreementsOnOpenGap, 1);
  assert.equal(allow.metrics.recordedProposals, 1);
  assert.equal(allow.metrics.recordedProposalsOnOpenGap, 0);
  names(repair.trace.naming, []);
  restricted(repair, second, ['agree'], [second], 'repair');
  addedRepair(repair, second, 4, 'suspected');
  missed(repair);
});

test('v43 #7a 判断未確定だけなら情報収集と新規提案を両条件で許可する', async () => {
  const human = '左の舟の名前はどうしよう。旗が折り返してるみたいで先が右向きか左向きか迷うんだ。';
  const { allow, repair } = await pair([{ human, recognition: { gaps: [gap(quote(2, human), 'undetermined')], proposeNamesFor: [a] },
    handling: [{ id: twoSentences, action: 'gather' }], reply: 'こっちは旗の先が左に見えるよ。' + proposal }], true);
  for (const run of [allow, repair]) {
    unchanged(run);
    assert.deepEqual(run.trace.openGapFigures, []);
    assert.deepEqual(run.trace.planIssues, [{ id: twoSentences, action: 'gather' }]);
    assert.equal(run.payload.論点への指示[0].指示, V42_GATHER_DIRECTIVE);
    assert.deepEqual(run.trace.recordedProposal, { figure: a, name: '帆船' });
    assert.equal(run.metrics.recordedProposalsOnOpenGap, 0);
  }
});

test('v43 #7b 今回対応が分かった点は制限から外れ、保存後も解消済み', async () => {
  const human = '画面を逆にしていたよ。左向きのその旗で合っている。';
  const q = quote(4, human);
  const resolved: Step = { human, recognition: { gaps: [{ ...gap(q), existingIssueId: first, point: null,
    status: 'resolved', evidence: [gapQuote, q] }], proposeNamesFor: [a] },
    reply: '同じ旗だったね。' };
  const { allow, repair } = await pair([underWay, resolved, { human: decision,
    recognition: { naming: [act(quote(6, decision), 'human_settled')] }, reply: adopt(quote(6, decision)) }], true);
  for (const run of [allow, repair]) {
    unchanged(run);
    assert.deepEqual(run.jevTraces[1].openGapFigures, []);
    assert.deepEqual(run.jevTraces[1].planIssues, [{ id: first, action: 'resolve' }]);
    assert.deepEqual(run.jevTraces[1].jevPermittedNames, [a]);
    assert.equal(run.memory.issues[0].resolution?.turn, 5);
    assert.deepEqual(run.trace.openGapFigures, []);
    established(run, quote(6, decision), 'adopt_human_proposal', true, []);
    assert.deepEqual(run.metrics.humanSettled, { total: 1, withOpenGap: 0, withoutOpenGap: 1 });
  }
});

test('v43 #7c 公開済みの包含だけがある図形では改名を妨げない', async () => {
  const human = 'やっぱり「小舟」に変えてもいい？';
  const q = quote(6, human);
  const { allow, repair } = await pair([underWay, coveredDecision, { human,
    recognition: { naming: [act(q, 'ai_retained', 'rename', '小舟')] },
    reply: '「小舟」にしよう。\n##撤回 ' + q + ' ' + a + ' 帆船\n##採用 ' + q + ' ' + a + ' 小舟' }], true);
  for (const run of [allow, repair]) {
    unchanged(run);
    assert.deepEqual(run.jevTraces[1].openGapFigures, [{ figureId: a, issueIds: [first] }]);
    assert.equal(run.memory.issues[0].parentCoverage[0].decision, 'covered');
    assert.equal(run.memory.issues[0].resolution, null);
    assert.deepEqual(run.trace.openGapFigures, []);
    names(run.trace.naming, ['retract', 'adopt_human_proposal'], 'ai_retained');
    assert.deepEqual(run.publication.agreements.map(row => row.name), ['小舟']);
    assert.equal(run.metrics.retainedAgreementsOnOpenGap, 0);
  }
});

for (const right of ['ai_retained', 'human_settled'] as const) test('v43 #8 人主導 P5 の判断権 ' + right, async () => {
  const retained = right === 'ai_retained';
  const human = humanGap + (retained ? '向きは違うけどこのままの名前でいい？' : '向きは違うけどこのままの名前でいこう。')
    + '真ん中の形は先の切れ込みが浅くて一つにも二つにも見えるんだ。';
  const q = quote(4, human);
  const flagId = 'issue_4_local_5';
  // The separate undetermined issue makes B/C see the human P5 row in recognized.gaps.
  const other = { ...gap(q, 'undetermined'), figures: [b], aspect: 'whole', point: '真ん中の図形の先端は一つか二つか',
    ownView: '先が二つに分かれて見える', partnerView: '切れ込みが浅くて一つにも二つにも見える',
    discrepancy: '先端を二つと数える点で相手と一致するかは未確定' };
  const tips = 'こっちでは真ん中の形の先は二つに分かれて見えるよ。';
  const { allow, repair } = await pair([{ ...decided, recognition: { naming: [act(quote(2, decision), 'human_settled')] },
    reply: adopt(quote(2, decision)) }, { human, recognition: {
    target: { figures: [a, b], center: a, comparisonFigures: [] },
    gaps: [{ ...gap(q), humanLed: 'practical', humanLedQuoteId: q, judgmentRight: right }, other] },
    handling: [{ id: 'issue_4_local_6', action: 'gather' }], reply: 'うん、舟の名前はそのままでいいね。' + tips,
    ...(retained && { repairReply: ask + tips }) }], !retained);
  for (const run of [allow, repair]) {
    openGap(run, flagId);
    const action = run.plan.issues[0].action;
    assert.ok(action.kind === 'practical');
    assert.equal(action.origin.kind, 'human');
    assert.equal(action.judgmentRight, right);
    assert.equal(run.metrics.p5.ai.replaced, 0);
    assert.equal(run.metrics.p5.ai.executed, 0);
    assert.equal(run.trace.planIssues[1].action, 'gather');
    missed(run);
  }
  assert.deepEqual(allow.trace.planIssues[0], { id: flagId, action: 'practical', origin: 'human' });
  assert.equal(allow.metrics.p5.human.executed, 1);
  if (retained) {
    assert.deepEqual(repair.trace.intervention, [{ issueId: flagId, from: 'practical', to: 'repair_now', dependency: 'issue' }]);
    assert.deepEqual(repair.trace.planIssues[0], { id: flagId, action: 'repair_now' });
    assert.equal(repair.metrics.p5.human.repair_now, 1);
    assert.equal(repair.metrics.p5.human.executed, 0);
    assert.ok(repair.payload.論点への指示[0].指示.endsWith(V42_GENERATION_LINES.repair_now));
  } else {
    unchanged(repair);
    assert.deepEqual(repair.trace.planIssues, allow.trace.planIssues);
    assert.equal(repair.metrics.p5.human.executed, 1);
  }
});

test('v43 #8 未確定の角について人が求めた P5 を置換し、同じ舟の旗だけを修復する', async () => {
  const flag: Step = { human: humanGap, recognition: { gaps: [gap(quote(4, humanGap))] },
    handling: [{ id: second, action: 'repair_now' }], reply: ask };
  const human = '左の舟の角がいくつあるかはまだ分からないけど、呼び名はこのままでいい？';
  const q = quote(6, human);
  const corners = 'issue_6_local_4';
  const { allow, repair } = await pair([offered, flag, { human, recognition: {
    gaps: [{ ...gap(q, 'undetermined'), aspect: 'whole', point: '舟の角は何個か',
      ownView: '角が三つ見える', partnerView: '個数はまだ分からない', discrepancy: '角の数が一致するかは未確定',
      humanLed: 'practical', humanLedQuoteId: q, judgmentRight: 'ai_retained' }] },
    reply: 'うん、角の数が分からなくてもその呼び名で通じそうだね。', repairReply: ask }], false);
  for (const run of [allow, repair]) {
    assert.deepEqual(run.jevTraces[0].recordedProposal, { figure: a, name: '帆船' });
    const previous = openGap(run, second);
    assert.equal(previous.latestRecognition?.gap, 'explicit');
    assert.equal(previous.latestRecognition?.turn, 4);
    assert.equal(run.memory.issues.find(row => row.id === corners)?.latestRecognition?.gap, 'undetermined');
    assert.deepEqual(run.plan.issues.map(row => row.id), [corners]);
    const action = run.plan.issues[0].action;
    assert.ok(action.kind === 'practical');
    assert.equal(action.origin.kind, 'human');
    assert.equal(action.judgmentRight, 'ai_retained');
    assert.equal(run.execution.root.kind, 'stay');
    names(run.plan.naming, []);
    names(run.trace.naming, []);
    assert.equal(run.execution.namingRestricted, undefined);
    assert.equal(run.metrics.namingRestrictions, 0);
    assert.equal(run.metrics.p5.ai.executed, 0);
    assert.equal(run.metrics.p5.ai.replaced, 0);
    missed(run);
  }
  assert.deepEqual(allow.trace.planIssues, [{ id: corners, action: 'practical', origin: 'human' }]);
  assert.equal(allow.metrics.p5.human.executed, 1);
  assert.equal(allow.metrics.p5.human.replaced, 0);
  // The intervention identifies the original human P5. The repair addresses a different issue.
  assert.deepEqual(repair.trace.intervention.map(({ issueId, from, to }) => ({ issueId, from, to })),
    [{ issueId: corners, from: 'practical', to: 'repair_now' }]);
  assert.equal(repair.metrics.p5.human.executed, 0);
  assert.equal(repair.metrics.p5.human.replaced, 1);
  assert.equal(repair.metrics.p5.human.repair_now, 1);
  assert.deepEqual(repair.trace.planIssues, [{ id: corners, action: 'in_progress' }, { id: second, action: 'repair_now' }]);
  const directives: { 指示?: string; 過去の認定?: { 違い: string } }[] = repair.payload.論点への指示;
  const instructions = directives.filter(row => row.指示);
  assert.equal(instructions.length, 1);
  assert.equal(instructions[0].過去の認定?.違い, disagreement);
  assert.equal(instructions[0].指示, V43_REPAIR_DIRECTIVES.explicit + '\n' + V42_GENERATION_LINES.repair_now);
  assert.doesNotMatch(repair.system, /命名の制限/u);
});

for (const change of ['人の新案', '以前のAI案', '単独撤回'] as const) test('v43 #9 ' + change, async () => {
  const old = '左の舟は「小舟」で決まり。';
  const oldQuote = quote(4, old);
  const human = change === '単独撤回' ? '「小舟」はいったん取り消そう。'
    : change === '以前のAI案' ? 'さっき出してくれた「帆船」に変えない？' : '「黒船」に変えない？';
  const q = quote(8, human);
  const withdraw = '##撤回 ' + q + ' ' + a + ' 小舟';
  const ai = change === '以前のAI案';
  const alone = change === '単独撤回';
  const replacement = ai ? '帆船' : '黒船';
  const naming = alone ? { ...act(q, 'ai_retained', 'withdraw', null), handling: 'keep', judgmentRight: null }
    : act(q, 'ai_retained', 'rename', ai ? null : replacement, ai ? proposalId : null);
  const { allow, repair } = await pair([offered,
    { human: old, recognition: { naming: [act(oldQuote, 'human_settled', 'propose', '小舟')] }, reply: adopt(oldQuote, '小舟') },
    { human: humanGap, recognition: { gaps: [gap(quote(6, humanGap))] },
      handling: [{ id: 'issue_6_local_2', action: 'repair_now' }], reply: ask },
    { human, recognition: { naming: [naming] },
      reply: alone ? 'うん、取り消そう。\n' + withdraw
        : '「' + replacement + '」に変えよう。\n' + withdraw + (ai ? '\n##合意 ' : '\n##採用 ') + q + ' ' + a + ' ' + replacement,
      // Even an isolated D withdrawal report must not remove the old name after a blocked rename.
      ...(!alone && { repairReply: ask + '\n' + withdraw }) }], alone);
  const id = 'issue_6_local_2';
  const before = alone ? ['retract'] : ['retract', ai ? 'agree' : 'adopt_human_proposal'];
  openGap(allow, id);
  names(allow.plan.naming, before, 'ai_retained');
  names(allow.trace.naming, before, 'ai_retained');
  assert.deepEqual(allow.memory.naming.withdrawals.map(row => row.agreement.proposal.name), ['小舟']);
  assert.deepEqual(allow.publication.agreements.map(row => row.name), alone ? [] : [replacement]);
  assert.equal(allow.metrics.retainedAgreementsOnOpenGap, alone ? 0 : 1);
  if (alone) {
    unchanged(repair);
    openGap(repair, id);
    names(repair.trace.naming, ['retract']);
    assert.deepEqual(repair.memory.naming.withdrawals, allow.memory.naming.withdrawals);
  } else {
    names(repair.trace.naming, ai ? [] : ['keep_human_proposal']);
    restricted(repair, id, before, [id], 'repair');
    addedRepair(repair, id, 6, 'explicit');
    assert.match(repair.system, /名称の撤回：不可/u);
    assert.deepEqual(repair.memory.naming.withdrawals, []);
    assert.deepEqual(repair.memory.naming.agreements.map(row => row.proposal.name), ['小舟']);
    missed(repair);
  }
});

test('v43 #10 確定伝達と同じ図形の AI 主導 P5 は修復せず未解消にする', async () => {
  const human = humanGap + decision;
  const q = quote(2, human);
  const { allow, repair } = await pair([{ human, recognition: {
    gaps: [gap(q)], naming: [act(q, 'human_settled')] },
    handling: [{ id: twoSentences, action: 'practical' }], reply: adopt(q) }], false);
  aiP5(allow, repair, 'left_open_for_settled_naming');
  for (const run of [allow, repair]) {
    names(run.plan.naming, ['adopt_human_proposal'], 'human_settled');
    names(run.trace.naming, ['adopt_human_proposal'], 'human_settled');
    assert.equal(run.execution.namingRestricted, undefined);
    assert.doesNotMatch(run.system, /命名の制限/u);
    assert.match(run.system, /相手案の採用：可/u);
    established(run, q, 'adopt_human_proposal', true, [twoSentences]);
    assert.equal(run.metrics.humanSettled.withOpenGap, 1);
  }
});

test('v43 #12 再訪先の未解決点は P2 で扱い、修復も移行を促す文も重ねない', async () => {
  const other = '真ん中の形には角が二つあるね。';
  const next = '次はそっちに任せるよ。';
  const { allow, repair } = await pair([underWay, { human: other, recognition: {
    target: { figures: [b], center: b, comparisonFigures: [] }, work: { figureId: b, quoteId: quote(4, other) } },
    reply: '二つの角が向き合っているね。' },
  { human: next, recognition: { movement: delegate(quote(6, next)), proposeNamesFor: [a] },
    revisit: first, reply: ask }], false);
  for (const run of [allow, repair]) {
    const issue = openGap(run, first);
    assert.equal(issue.attempts.at(-1)?.kind, 'revisit');
    assert.deepEqual(run.trace.intervention, []);
    assert.deepEqual(run.trace.planIssues, []);
    assert.equal(run.execution.root.kind, 'revisit');
    assert.equal(run.execution.destinationIssueId, first);
    assert.deepEqual(run.payload.論点への指示, []);
    assert.ok(run.payload.次の作業.指示.includes(V42_REVISIT_APPROACH));
    assert.equal(run.payload.次の作業.行き先.過去の認定.違い, disagreement);
    missed(run);
  }
  names(allow.trace.naming, ['may_propose']);
  names(repair.trace.naming, []);
  restricted(repair, first, ['may_propose'], [], 'revisit');
});

for (const via of ['adopt_human_proposal', 'agree'] as const) test('v43 #13 再試行で D が見送った確定伝達 ' + via, async () => {
  const ai = via === 'agree';
  const prefix = ai ? [offered, suspected] : [underWay];
  const human = ai ? 'さっきの案どおり「帆船」で決まり。' : decision;
  const q = quote(ai ? 6 : 4, human);
  const issue = ai ? second : first;
  const recognition = { naming: [ai ? act(q, 'human_settled', 'accept', null, proposalId) : act(q, 'human_settled')] };
  const publish = ai ? accept(q) : adopt(q);
  const retry = await pair([...prefix, { human, recognition, supersededReply: publish,
    reply: '旗のことも気になっているよ。\n##見送り ' + q }], true);
  const control = await pair([...prefix, { human, recognition, reply: publish }], true);
  for (const run of [retry.allow, retry.repair]) {
    unchanged(run);
    openGap(run, issue);
    names(run.trace.naming, [via], 'human_settled');
    assert.match(run.system, /新たな合意の確定：可/u);
    assert.deepEqual(run.jevTraces.slice(-2).map(t => t.status), ['superseded', 'committed']);
    assert.equal(run.jevTraces.at(-2)?.publication, undefined);
    assert.equal(run.publication.attemptNumber, prefix.length + 2);
    missed(run);
    assert.equal(run.memory.naming.agreements.length, 0);
    assert.equal(run.metrics.committedTurns, prefix.length + 1);
    assert.equal(run.metrics.humanSettled.total, 0);
  }
  for (const run of [control.allow, control.repair]) {
    established(run, q, via, true, [issue]);
    assert.equal(run.metrics.humanSettled.withOpenGap, 1);
    // Rejoin the real trace after changing just the figure or the decisive public citation.
    // Keep the previous publication in the trace to catch accidental reuse of its label.
    const naming = run.memory.naming;
    const agreement = naming.agreements[0];
    const wrongQuote = ai ? { ...agreement, evidenceQuoteId: quote(4, unsure) }
      : { ...agreement, proposal: { ...agreement.proposal, quoteId: gapQuote } };
    for (const other of [wrongQuote, { ...agreement, proposal: { ...agreement.proposal, figureId: b } }]) {
      const memory = { ...run.memory, naming: { ...naming, agreements: [other] } };
      const [joined] = settleV38Publications([run.trace], { judgments: run.state.judgments,
        trialState: { ...run.state.trialState!, memory } });
      assert.equal(joined.publication?.agreements.length, 1);
      assert.deepEqual(joined.publication?.humanSettledNaming, []);
    }
  }
});
