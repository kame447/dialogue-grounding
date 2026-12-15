import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEvidenceTable, type EvidenceTable, type QuoteId } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { decodeSemanticNaming, validHumanSources, type HumanNameSource, type SemanticNamingAct } from '../dialogue-model/runtime/jev-strategy-trial/naming-v38.ts';
import { applyNamingChoices, availableHumanAdoptionFigures, currentNamingAgreement, emptyNamingLedger, namingSourceIds,
  publishedNamingChoices, recordHumanProposalChoices, type NamingChoice, type NamingLedger } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import { acceptedV40NamingChoices, captureGeneration, readTrialGeneration, validateV40NamingPublication,
  V40_PARTICIPANT_INSTRUCTIONS, type GenerationContext } from '../dialogue-model/runtime/jev-strategy-trial/generation.ts';
import { V40_GAP_INSTRUCTIONS } from '../dialogue-model/runtime/jev-strategy-trial/options.ts';
import { V38_DEFAULT_VARIANT } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { noRequests } from '../dialogue-model/runtime/jev-strategy-trial/human-requests.ts';
import { projectExecution } from '../dialogue-model/runtime/jev-strategy-trial/intervention.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import type { TrialPlan } from '../dialogue-model/runtime/jev-strategy-trial/plan.ts';
import type { PublicTurn } from '../dialogue-model/runtime/v26/contract.ts';
import { anchors, observationMemo, ownImage, slots } from './support/v26-scenarios/fixtures.ts';

const [a, b] = slots;
const name = '首下げた馬';
const human = (turn: number, text: string): PublicTurn => ({ turn, text, speaker: 'human' });
const ai = (turn: number, text: string): PublicTurn => ({ turn, text, speaker: 'ai' });
const quoteId = (turn: PublicTurn): QuoteId => `q_${turn.turn}_0_${turn.text.length}`;
const offer = human(1, `この図形は「${name}」でどう？`);
const source: HumanNameSource = { quoteId: quoteId(offer), proposedBy: 'human', figureId: b,
  span: { start: offer.text.indexOf(name), end: offer.text.indexOf(name) + name.length, name } };
const pending: NamingLedger = { ...emptyNamingLedger(), humanSources: [source], unadoptedHumanProposalQuoteIds: [source.quoteId] };
const act = (turn: PublicTurn, changes: Partial<SemanticNamingAct> = {}): SemanticNamingAct => ({
  kind: 'propose', quoteId: quoteId(turn), name, figureId: b, handling: 'adopt', ...changes,
});
const evidenceOf = (...turns: PublicTurn[]) => buildEvidenceTable({ publicTurns: turns, quotes: turns.map(quoteId) });
const decode = (evidence: EvidenceTable, ledger: NamingLedger, ...acts: SemanticNamingAct[]) =>
  decodeSemanticNaming(evidence, ledger, slots, acts);
const parse = (raw: string) => readTrialGeneration(raw, [], [], true, true, true, true);

function publish(ledger: NamingLedger, evidence: EvidenceTable, choices: readonly NamingChoice[], raw: string) {
  const generation = parse(raw);
  const selected = publishedNamingChoices(acceptedV40NamingChoices(choices, generation), generation.recordedNaming);
  return recordHumanProposalChoices({ prior: ledger, ledger: applyNamingChoices(ledger, selected, evidence.throughTurn + 1),
    choices: selected, evidence, publishedTurn: evidence.throughTurn + 1, figures: slots, adoption: generation.recordedAdoption, v38: true });
}

test('v40: exact semantic name keeps its modifiers and derives one literal span', () => {
  const result = decode(evidenceOf(offer), emptyNamingLedger(), act(offer));
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.choices, [{ kind: 'adopt_human_proposal', quoteId: source.quoteId, source, mode: 'full' }]);
  const emoji = human(1, `🗻のとなりを「${name}」と呼ぼう`);
  const decoded = decode(evidenceOf(emoji), emptyNamingLedger(), act(emoji)).choices[0];
  assert.ok(decoded.kind === 'adopt_human_proposal');
  assert.equal(decoded.source?.span?.start, emoji.text.indexOf(name));
  assert.equal(decoded.source?.span?.end, emoji.text.indexOf(name) + name.length);
});

test('v40: a construal or lookup does not become a naming offer', () => {
  for (const kind of ['construal', 'lookup'] as const) {
    assert.deepEqual(decode(evidenceOf(offer), emptyNamingLedger(), act(offer, { kind, handling: 'keep' })).choices, []);
  }
  const ambiguous = human(1, `${name}か、${name}に似た別のものか迷っている`);
  const result = decode(evidenceOf(ambiguous), emptyNamingLedger(), act(ambiguous));
  assert.deepEqual(result.choices, []);
  assert.equal(result.rejected[0]?.reason, 'name_not_uniquely_cited');
});

test('v40: a short approval question reuses the original pending proposal, not a new name', () => {
  const question = human(3, 'その呼び名でいい？');
  const evidence = evidenceOf(offer, ai(2, '同じ形を見ていると思う。'), question);
  const result = decode(evidence, pending, act(question, { kind: 'reconfirm', name: null, priorQuoteId: source.quoteId }));
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.choices, [{ kind: 'adopt_human_proposal', quoteId: source.quoteId, source, mode: 'full' }]);
  const recorded = publish(pending, evidence, result.choices, `うん、「${name}」にしよう。\n##採用 ${source.quoteId} ${b} ${name}`);
  assert.equal(currentNamingAgreement(recorded, b)?.proposal.name, name);
  assert.equal(recorded.humanSources?.length, 1);
  assert.deepEqual(recorded.unadoptedHumanProposalQuoteIds, []);
});

test('v40: correcting a clipped name and a wrong referent preserves the original identity and history', () => {
  const clipped: HumanNameSource = { ...source, figureId: a,
    span: { start: source.span!.end - 1, end: source.span!.end, name: '馬' } };
  const ledger = { ...pending, humanSources: [clipped] };
  const correction = human(3, `別の図形のほうね。呼び名は「${name}」でいい？`);
  const evidence = evidenceOf(offer, ai(2, '馬のように見えるね。'), correction);
  const result = decode(evidence, ledger, act(correction, { kind: 'correct', priorQuoteId: source.quoteId, correctReferent: true }));
  assert.deepEqual(result.rejected, []);
  const selected = result.choices[0];
  assert.ok(selected.kind === 'adopt_human_proposal');
  assert.equal(selected.quoteId, source.quoteId);
  assert.deepEqual(selected.source?.span, source.span);
  assert.equal(selected.source?.figureId, b);
  assert.deepEqual(selected.source?.corrections, [{ quoteId: quoteId(correction), figureId: a, span: clipped.span }]);
  const recorded = publish(ledger, evidence, result.choices, `「${name}」で決まりだね。\n##採用 ${source.quoteId} ${b} ${name}`);
  assert.equal(recorded.humanSources?.length, 1);
  assert.equal(currentNamingAgreement(recorded, a), undefined);
  assert.equal(currentNamingAgreement(recorded, b)?.proposal.name, name);
  assert.ok(validHumanSources(recorded, slots, 4, id => evidence.quotes[id]));
  assert.ok(namingSourceIds(recorded).includes(quoteId(correction)));
  const unsafe = decode(evidence, ledger, act(correction, { kind: 'correct', priorQuoteId: source.quoteId }));
  assert.equal(unsafe.rejected[0]?.reason, 'referent_correction_required');
  assert.deepEqual(unsafe.choices, []);
});

test('v40: a correction cannot replace the old proposal with an uncited different name', () => {
  const change = human(3, 'やっぱり「猫」にしよう');
  const result = decode(evidenceOf(offer, ai(2, '考えているところ。'), change), pending,
    act(change, { kind: 'correct', name: '猫', priorQuoteId: source.quoteId }));
  assert.equal(result.rejected[0]?.reason, 'name_not_cited_in_original_and_current');
  assert.deepEqual(result.choices, []);
});

const oldAi = ai(2, 'この図形は「ナイト」にする？');
const oldHuman = human(3, 'うん、ナイトでいいよ。');
const oldAgreement: NamingChoice = { kind: 'agree', figureId: b, mode: 'full', evidenceQuoteId: quoteId(oldHuman),
  proposal: { figureId: b, name: 'ナイト', quoteId: quoteId(oldAi), turn: 2, proposedBy: 'ai' } };
const named = applyNamingChoices(emptyNamingLedger(), [oldAgreement], 4);
const renameTurn = human(5, `この同じ図形の呼び名を「${name}」に変えよう`);
const renameEvidence = evidenceOf(human(1, '馬のような形がある。'), oldAi, oldHuman, ai(4, '決まりだね。'), renameTurn);

test('v40: an already named different target cannot silently acquire another name', () => {
  const result = decode(renameEvidence, named, act(renameTurn));
  assert.equal(result.rejected[0]?.reason, 'rename_required');
  assert.equal(result.choices[0]?.kind, 'keep_human_proposal');
  const recorded = publish(named, renameEvidence, result.choices, `「${name}」だね。\n##採用 ${quoteId(renameTurn)} ${b} ${name}`);
  assert.equal(currentNamingAgreement(recorded, b)?.proposal.name, 'ナイト');
});

test('v40: explicit same-target renaming publishes withdrawal and adoption together', () => {
  const result = decode(renameEvidence, named, act(renameTurn, { kind: 'rename' }));
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.choices.map(choice => choice.kind), ['retract', 'adopt_human_proposal']);
  const next = applyNamingChoices(named, result.choices, 6);
  assert.ok(availableHumanAdoptionFigures(slots, named, next).includes(b));
  assert.ok(!availableHumanAdoptionFigures(slots, named, { ...named, agreements: [] }).includes(b));
  const raw = `うん、「${name}」に変えよう。\n##撤回 ${quoteId(renameTurn)} ${b} ナイト\n##採用 ${quoteId(renameTurn)} ${b} ${name}`;
  assert.deepEqual(validateV40NamingPublication(result.choices, parse(raw)), []);
  const recorded = publish(named, renameEvidence, result.choices, raw);
  assert.equal(currentNamingAgreement(recorded, b)?.proposal.name, name);
  assert.deepEqual(recorded.agreements.map(row => row.proposal.name), ['ナイト', name]);
  assert.equal(recorded.withdrawals[0]?.agreement.proposal.name, 'ナイト');
  const withoutWithdrawal = `うん、「${name}」にしよう。\n##採用 ${quoteId(renameTurn)} ${b} ${name}`;
  assert.ok(validateV40NamingPublication(result.choices, parse(withoutWithdrawal)).some(reason => reason.startsWith('missing_retract:')));
  assert.equal(currentNamingAgreement(publish(named, renameEvidence, result.choices, withoutWithdrawal), b)?.proposal.name, 'ナイト');
});

test('v40: an explicit declined rename keeps the prior agreement and the offered name pending', () => {
  const result = decode(renameEvidence, named, act(renameTurn, { kind: 'rename' }));
  const raw = `今の呼び名の方が区別しやすいと思う。\n##見送り ${quoteId(renameTurn)}`;
  const generation = parse(raw);
  assert.doesNotMatch(generation.text, /見送り|q_5_/);
  assert.deepEqual(validateV40NamingPublication(result.choices, generation), []);
  const recorded = publish(named, renameEvidence, result.choices, raw);
  assert.equal(currentNamingAgreement(recorded, b)?.proposal.name, 'ナイト');
  assert.equal(recorded.withdrawals.length, 0);
  assert.deepEqual(recorded.unadoptedHumanProposalQuoteIds, [quoteId(renameTurn)]);
});

test('v40: a pending rename can be accepted later without repeating its name', () => {
  const proposal = decode(renameEvidence, named, act(renameTurn, { kind: 'rename', handling: 'keep' }));
  const saved = publish(named, renameEvidence, proposal.choices, 'その見方もできるね。');
  const question = human(7, 'じゃあ、その呼び名に変えていい？');
  const evidence = evidenceOf(oldAi, oldHuman, ai(4, '決まり。'), renameTurn, ai(6, 'その見方もできるね。'), question);
  const result = decode(evidence, saved, act(question, { kind: 'rename', name: null, priorQuoteId: quoteId(renameTurn) }));
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.choices.map(choice => choice.kind), ['retract', 'adopt_human_proposal']);
  const raw = `うん、その名前に変えよう。\n##撤回 ${quoteId(question)} ${b} ナイト\n##採用 ${quoteId(renameTurn)} ${b} ${name}`;
  assert.deepEqual(validateV40NamingPublication(result.choices, parse(raw)), []);
  assert.equal(currentNamingAgreement(publish(saved, evidence, result.choices, raw), b)?.proposal.name, name);
  for (const declined of [quoteId(renameTurn), quoteId(question)]) {
    const rejected = `元の呼び名の方が分かりやすいと思う。\n##見送り ${declined}`;
    assert.deepEqual(validateV40NamingPublication(result.choices, parse(rejected)), []);
    const unchanged = publish(saved, evidence, result.choices, rejected);
    assert.equal(currentNamingAgreement(unchanged, b)?.proposal.name, 'ナイト');
    assert.equal(unchanged.withdrawals.length, 0);
    assert.deepEqual(unchanged.unadoptedHumanProposalQuoteIds, [quoteId(renameTurn)]);
  }
});

test('v40: an adopted name can move only with explicit target correction and an unnamed destination', () => {
  const first = decode(evidenceOf(offer), emptyNamingLedger(), act(offer));
  const accepted = ai(2, `うん、「${name}」にしよう。`);
  const saved = publish(emptyNamingLedger(), evidenceOf(offer), first.choices,
    `${accepted.text}\n##採用 ${source.quoteId} ${b} ${name}`);
  const correction = human(3, '前の説明ではもう一方の図形を指していたよ。');
  const evidence = evidenceOf(offer, accepted, correction);
  const result = decode(evidence, saved, act(correction,
    { kind: 'correct', name: null, figureId: a, priorQuoteId: source.quoteId, correctReferent: true }));
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.choices.map(choice => choice.kind), ['retract', 'adopt_human_proposal']);
  const raw = `じゃあ、こちらの形を「${name}」と呼ぶんだね。\n##撤回 ${quoteId(correction)} ${b} ${name}\n##採用 ${source.quoteId} ${a} ${name}`;
  assert.deepEqual(validateV40NamingPublication(result.choices, parse(raw)), []);
  const updated = publish(saved, evidence, result.choices, raw);
  assert.equal(currentNamingAgreement(updated, b), undefined);
  assert.equal(currentNamingAgreement(updated, a)?.proposal.name, name);
  assert.equal(updated.agreements.length, 2);
  assert.equal(updated.withdrawals[0]?.agreement.proposal.figureId, b);
  assert.equal(updated.humanSources?.[0].figureId, a);
  assert.ok(validHumanSources(updated, slots, 4, id => evidence.quotes[id]));
  for (const declined of [source.quoteId, quoteId(correction)]) {
    const raw = `まだ別の形との対応は分からないな。\n##見送り ${declined}`;
    assert.deepEqual(validateV40NamingPublication(result.choices, parse(raw)), []);
    const unchanged = publish(saved, evidence, result.choices, raw);
    assert.equal(currentNamingAgreement(unchanged, b)?.proposal.name, name);
    assert.equal(currentNamingAgreement(unchanged, a), undefined);
    assert.deepEqual(unchanged.humanSources, saved.humanSources);
    assert.equal(unchanged.withdrawals.length, 0);
  }
  const occupied = applyNamingChoices(saved, [{ ...oldAgreement, figureId: a, proposal: { ...oldAgreement.proposal, figureId: a } }], 2);
  const refused = decode(evidence, occupied, act(correction,
    { kind: 'correct', name: null, figureId: a, priorQuoteId: source.quoteId, correctReferent: true }));
  assert.deepEqual(refused.choices, []);
  assert.equal(refused.rejected[0]?.reason, 'ambiguous_adopted_target_correction');
});

test('v40: accepting an AI offer needs a current public acceptance, not a repeated literal name', () => {
  const question = ai(1, '「帆かけ舟」はどう？'), answer = human(2, 'それでいいよ。');
  const proposal = { figureId: a, name: '帆かけ舟', quoteId: quoteId(question), turn: 1, proposedBy: 'ai' as const };
  const ledger = { ...emptyNamingLedger(), proposals: [proposal] };
  const evidence = evidenceOf(question, answer);
  const result = decode(evidence, ledger, act(answer, { kind: 'accept', name: null, figureId: a, priorQuoteId: proposal.quoteId }));
  assert.deepEqual(result.choices, [{ kind: 'agree', figureId: a, proposal, evidenceQuoteId: quoteId(answer), mode: 'full' }]);
  assert.deepEqual(validateV40NamingPublication(result.choices, parse(`うん、決まりだね。\n##合意 ${quoteId(answer)} ${a} 帆かけ舟`)), []);
  const context = generationContext(evidence, [question, answer], ledger);
  const request = captureGeneration(context, projectExecution({ root: { kind: 'stay' }, requests: noRequests,
    arrival: null, replies: [], confirmDirection: false, waitingIssueCount: 0, revisitOpportunity: false,
    naming: result.choices, parentCoverage: [], close: 'continue', issues: [] }, 'repair-first').execution);
  assert.match(JSON.stringify(request.messages), /名前や決定を言い直さず自然に次の話題/);
  const next = publish(ledger, evidence, result.choices, `次は鳥みたいな形があるよ。\n##合意 ${quoteId(answer)} ${a} 帆かけ舟`);
  assert.equal(currentNamingAgreement(next, a)?.proposal.name, '帆かけ舟');
  assert.deepEqual(validateV40NamingPublication(result.choices, parse('うん、決まりだね。')), ['missing_agree:' + quoteId(answer)]);
});

test('v40: replacing an old name with an AI offer requires both matching publication reports', () => {
  const proposed = ai(5, `「${name}」という呼び名に変えるのはどう？`), accepted = human(6, 'その呼び名に変えよう。');
  const proposal = { figureId: b, name, quoteId: quoteId(proposed), turn: 5, proposedBy: 'ai' as const };
  const ledger = { ...named, proposals: [...named.proposals, proposal] };
  const evidence = evidenceOf(oldAi, oldHuman, ai(4, '決まり。'), proposed, accepted);
  const result = decode(evidence, ledger, act(accepted, { kind: 'rename', name: null, priorQuoteId: proposal.quoteId }));
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.choices.map(choice => choice.kind), ['retract', 'agree']);
  const good = parse(`その名前にしよう。\n##撤回 ${quoteId(accepted)} ${b} ナイト\n##合意 ${quoteId(accepted)} ${b} ${name}`);
  assert.deepEqual(validateV40NamingPublication(result.choices, good), []);
  const selected = publishedNamingChoices(result.choices, good.recordedNaming);
  assert.equal(selected.length, 2);
  assert.equal(currentNamingAgreement(applyNamingChoices(ledger, selected, 7), b)?.proposal.name, name);
  for (const report of good.recordedNaming!) {
    assert.deepEqual(publishedNamingChoices(result.choices, [report]), []);
  }
});

test('v40: an omitted or contradictory naming report is detected before publication', () => {
  const choices = decode(evidenceOf(offer), emptyNamingLedger(), act(offer)).choices;
  assert.deepEqual(validateV40NamingPublication(choices, parse('いい名前だと思う。')), ['missing_adoption:' + source.quoteId]);
  assert.deepEqual(validateV40NamingPublication(choices, parse(`「馬」にしよう。\n##採用 ${source.quoteId} ${b} 馬`)), ['mismatched_adoption:' + source.quoteId]);
  assert.deepEqual(validateV40NamingPublication(choices, parse(`決まり。\n##採用 ${source.quoteId} ${b} ${name}\n##見送り ${source.quoteId}`)), ['adoption_and_decline:' + source.quoteId]);
});

test('v40: two ambiguous adoptions remain pending instead of selecting by array order', () => {
  const second = human(2, 'もう一つは「月」でどう？');
  const evidence = buildEvidenceTable({ publicTurns: [offer, second] });
  // Both are current public human turns when the input is buffered before a reply.
  const result = decode(evidence, emptyNamingLedger(), act(offer), act(second, { name: '月', figureId: a }));
  assert.ok(result.rejected.some(row => row.reason === 'multiple_adoptions'));
  assert.deepEqual(result.choices.map(choice => choice.kind), ['keep_human_proposal', 'keep_human_proposal']);
});

function generationContext(evidence: EvidenceTable, turns: readonly PublicTurn[], ledger: NamingLedger): GenerationContext {
  return { task: '図形の共同命名', publicTurns: turns, agreedFixes: true, participantV40: true,
    own: { ownImage, ownAnchors: anchors }, observationMemo,
    comparisonIndex: buildRotationMemoryComparisonIndex(observationMemo), naming: ledger,
    recognition: { status: 'unavailable', evidence },
    v38: { variant: V38_DEFAULT_VARIANT, orientation: 'same', participantV39: true },
    visualSummary: { target: { figures: [b], center: b, comparisonFigures: [a] },
      observations: [{ figureId: b, shapeFacts: ['尖りが二つ'], uncertain: [] }], assessmentStatus: 'ok', omittedEvidence: false } };
}

test('v40: both conditions preserve the shared effort instructions and send only the selected visual summary', () => {
  const { choices } = decode(renameEvidence, named, act(renameTurn, { kind: 'rename' }));
  const context = generationContext(renameEvidence, [oldAi, oldHuman, ai(4, '決まり。'), renameTurn], named);
  const plan: TrialPlan = { root: { kind: 'stay' }, requests: noRequests, arrival: null, replies: [], confirmDirection: false,
    waitingIssueCount: 0, revisitOpportunity: false, naming: choices, parentCoverage: [], close: 'continue', issues: [] };
  const requests = ['repair-first', 'bypass-enabled'].map(strategy => captureGeneration(context, projectExecution(plan, strategy as 'repair-first' | 'bypass-enabled').execution));
  assert.deepEqual(requests[0].messages, requests[1].messages);
  assert.equal(requests[0].messages[0].content, V40_PARTICIPANT_INSTRUCTIONS);
  assert.ok(V40_PARTICIPANT_INSTRUCTIONS.includes('そのために、できるだけ少ないやり取りで互いの見え方を伝え合い、説明する側と理解する側の双方の負担を抑えてください。'));
  assert.ok(V40_PARTICIPANT_INSTRUCTIONS.includes('詳しく説明すれば伝わりやすくなるとは限りません。一度に多くの情報を伝えると、かえって相手の理解の負担になります。'));
  assert.match(V40_GAP_INSTRUCTIONS, /普通の情報質問.*だけでは修復の対象にしません/);
  const payload = JSON.parse(String(requests[0].messages.filter(message => message.role === 'user').at(-1)!.content));
  assert.deepEqual(payload.自側の観察, context.visualSummary);
  assert.equal(payload.自側の比較, undefined);
  assert.equal(payload.相手の案の採用.採用できる案[0].名称範囲.name, name);
  assert.equal(payload.相手の案の採用.採用できる案[0].名称変更.旧名称, 'ナイト');
  assert.match(payload.相手の案の採用.申告, /採用する場合だけ.*同じ応答に採用の私用行/);
  const legacy = captureGeneration({ ...context, participantV40: undefined }, projectExecution(plan, 'repair-first').execution);
  assert.notEqual(legacy.messages[0].content, V40_PARTICIPANT_INSTRUCTIONS);
  const legacyPayload = JSON.parse(String(legacy.messages.filter(message => message.role === 'user').at(-1)!.content));
  assert.ok(legacyPayload.自側の比較);
});


test('v40: automatic next-figure guidance remains for a new name, not renaming or adopted-target correction', () => {
  const payload = (ledger: NamingLedger, evidence: EvidenceTable, turns: readonly PublicTurn[], choices: readonly NamingChoice[], visual = true) => {
    const context = generationContext(evidence, turns, ledger);
    const plan: TrialPlan = { root: { kind: 'stay' }, requests: noRequests, arrival: null, replies: [], confirmDirection: false,
      waitingIssueCount: 0, revisitOpportunity: false, naming: choices, parentCoverage: [], close: 'continue', issues: [] };
    const request = captureGeneration({ ...context, participantV40: visual ? true : undefined }, projectExecution(plan, 'repair-first').execution);
    return JSON.parse(String(request.messages.filter(message => message.role === 'user').at(-1)!.content));
  };
  const firstEvidence = evidenceOf(offer);
  const first = decode(firstEvidence, emptyNamingLedger(), act(offer));
  assert.match(payload(emptyNamingLedger(), firstEvidence, [offer], first.choices).命名合意後, /次の図形へ自然に進んでください/);
  const rename = decode(renameEvidence, named, act(renameTurn, { kind: 'rename' }));
  const renameTurns = [oldAi, oldHuman, ai(4, '決まりだね。'), renameTurn];
  assert.deepEqual(rename.choices.map(choice => choice.kind), ['retract', 'adopt_human_proposal']);
  assert.equal(payload(named, renameEvidence, renameTurns, rename.choices).命名合意後, undefined);
  assert.match(payload(named, renameEvidence, renameTurns, rename.choices, false).命名合意後, /次の図形へ自然に進んでください/);
  const accepted = ai(2, `うん、「${name}」にしよう。`);
  const saved = publish(emptyNamingLedger(), firstEvidence, first.choices,
    `${accepted.text}\n##採用 ${source.quoteId} ${b} ${name}`);
  const correction = human(3, '前の説明ではもう一方の図形を指していたよ。');
  const turns = [offer, accepted, correction], evidence = evidenceOf(...turns);
  const corrected = decode(evidence, saved, act(correction,
    { kind: 'correct', name: null, figureId: a, priorQuoteId: source.quoteId, correctReferent: true }));
  assert.deepEqual(corrected.choices.map(choice => choice.kind), ['retract', 'adopt_human_proposal']);
  assert.equal(payload(saved, evidence, turns, corrected.choices).命名合意後, undefined);
  assert.match(payload(saved, evidence, turns, corrected.choices, false).命名合意後, /次の図形へ自然に進んでください/);
});

test('v40: a large old naming quotation cannot bypass the generation input budget', () => {
  const longOffer = human(1, '形の説明' + '◇'.repeat(65_000) + `呼び名は「${name}」でどう？`);
  const latest = human(3, 'その呼び名でいい？');
  const turns = [longOffer, ai(2, '同じ図形を見ているね。'), latest];
  const evidence = evidenceOf(...turns);
  const longSource: HumanNameSource = { quoteId: quoteId(longOffer), proposedBy: 'human', figureId: b,
    span: { start: longOffer.text.indexOf(name), end: longOffer.text.indexOf(name) + name.length, name } };
  const ledger: NamingLedger = { ...emptyNamingLedger(), humanSources: [longSource],
    unadoptedHumanProposalQuoteIds: [longSource.quoteId] };
  const { choices, rejected } = decode(evidence, ledger,
    act(latest, { kind: 'reconfirm', name: null, priorQuoteId: longSource.quoteId }));
  assert.deepEqual(rejected, []);
  const context = generationContext(evidence, turns, ledger);
  const original = structuredClone(context);
  const plan: TrialPlan = { root: { kind: 'stay' }, requests: noRequests, arrival: null, replies: [], confirmDirection: false,
    waitingIssueCount: 0, revisitOpportunity: false, naming: choices, parentCoverage: [], close: 'continue', issues: [] };
  const request = captureGeneration(context, projectExecution(plan, 'repair-first').execution);
  assert.ok(request.inputBudget && request.inputBudget.originalChars > 65_000);
  assert.ok(request.inputBudget.sentChars <= 16_000);
  assert.equal(request.inputBudget.judgmentIncomplete, true);
  const payload = request.messages.flatMap(message => {
    if (typeof message.content !== 'string') return [];
    try { const value = JSON.parse(message.content); return value.inputBudget ? [value] : []; } catch { return []; }
  })[0];
  assert.ok(payload);
  assert.equal(payload.currentHuman.text, latest.text);
  assert.equal(payload.selectedPlan.naming[0].source.span.name, name);
  assert.equal(payload.selectedPlan.naming[0].quoteId, longSource.quoteId);
  assert.match(JSON.stringify(payload), /anchoredExcerpt/);
  assert.deepEqual(context, original);
  const textChars = request.messages.reduce((sum, message) => sum + (typeof message.content === 'string' ? message.content.length : 0), 0);
  assert.ok(textChars < 40_000);
  const result = publish(ledger, evidence, choices, `うん、「${name}」にしよう。\n##採用 ${longSource.quoteId} ${b} ${name}`);
  assert.equal(currentNamingAgreement(result, b)?.proposal.name, name);
});

test('v40: an absent naming operation does not assert a failure to share the target, including unassessed turns', () => {
  const context = generationContext(renameEvidence, [oldAi, oldHuman, ai(4, '決まりだね。'), renameTurn], named);
  const plan: TrialPlan = { root: { kind: 'stay' }, requests: noRequests, arrival: null, replies: [], confirmDirection: false,
    waitingIssueCount: 0, revisitOpportunity: false, naming: [], parentCoverage: [], close: 'continue', issues: [] };
  const execution = projectExecution(plan, 'repair-first').execution;
  for (const assessmentStatus of ['ok', 'unavailable'] as const) {
    const request = captureGeneration({ ...context, visualSummary: { ...context.visualSummary!, assessmentStatus } }, execution);
    const instructions = request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n');
    assert.match(instructions, /新規提案：不可（今回は新規提案の指定なし）/);
    assert.doesNotMatch(instructions, /対象共有の成立が確認されていないため不可/);
    assert.match(instructions, /判断が未評価.*命名操作が未指定・見送り.*根拠にしない/);
    assert.match(instructions, /確認や見送りの理由を説明する必要はありません/);
    assert.match(instructions, /相手案の採用：不可.*新たな合意の確定：不可.*名称の撤回：不可/);
  }
  const legacy = captureGeneration({ ...context, participantV40: undefined }, execution);
  assert.match(legacy.messages.filter(message => message.role === 'system').map(message => message.content).join('\n'),
    /対象共有の成立が確認されていないため不可/);
});
