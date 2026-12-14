import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildEvidenceTable } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import type { QuoteId } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { readTrialGeneration } from '../dialogue-model/runtime/jev-strategy-trial/generation.ts';
import { noRequests } from '../dialogue-model/runtime/jev-strategy-trial/human-requests.ts';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import {
  applyNamingChoices, buildHumanProposalMenu, buildNamingMenu, currentNamingAgreement, emptyNamingLedger,
  namingSourceIds, recordHumanProposalChoices, repeatsHumanProposal,
} from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import type { NamingLedger } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import { createTrialTurns } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import type { PublicTurn } from '../dialogue-model/runtime/v26/contract.ts';

const event = (turn: number, speaker: PublicTurn['speaker'], text: string): PublicTurn => ({ turn, speaker, text });
const quote = (turn: PublicTurn): QuoteId => `q_${turn.turn}_0_${turn.text.length}`;

test('one selected human source is recorded, with alternatives and exact source text preserved', () => {
  const original = event(1, 'human', '呼び名は「風車」にしよう。');
  const question = event(2, 'ai', '風車は、羽が四枚の形かな？');
  const newer = event(3, 'human', '「風車」でいいよ。となりは「舟」にしよう。');
  const firstEvidence = buildEvidenceTable({ publicTurns: [original] });
  const empty = emptyNamingLedger();
  const first = buildHumanProposalMenu(firstEvidence, empty);
  const pending = recordHumanProposalChoices({ ledger: empty, prior: empty, choices: first.decode(() => `keep_${quote(original)}`),
    evidence: firstEvidence, publishedTurn: 2, figures: ['a', 'b'] });
  deepStrictEqual(namingSourceIds(pending), [quote(original)]);
  const evidence = buildEvidenceTable({ publicTurns: [original, question, newer], quotes: namingSourceIds(pending) });
  const menu = buildHumanProposalMenu(evidence, pending);
  const choices = menu.decode(field => field === 'partner_name_proposal' ? `adopt_practical_${quote(newer)}` : 'adopt_elimination');
  const input = { prior: pending, ledger: pending, choices, evidence, publishedTurn: 4, figures: ['a', 'b'] };

  const ledger = recordHumanProposalChoices({ ...input, adoption: { figure: 'a', name: '風車', quoteId: quote(original) } });
  const agreement = currentNamingAgreement(ledger, 'a');
  deepStrictEqual(agreement?.proposal, { figureId: 'a', name: '風車', quoteId: quote(original), proposedBy: 'human', turn: 1 });
  equal(agreement.evidenceQuoteId, quote(original));
  equal(agreement.mode, 'elimination');
  equal(agreement.turn, 4);
  deepStrictEqual(ledger.unadoptedHumanProposalQuoteIds, [quote(newer)]);
  for (const adoption of [null, { figure: 'wrong', name: '風車' }, { figure: 'a', name: '別の名前' },
    { figure: 'a', name: '舟', quoteId: quote(original) }, { figure: 'a', name: '舟', quoteId: quote(question) }]) {
    const unbound = recordHumanProposalChoices({ ...input, adoption });
    deepStrictEqual(unbound.agreements, []);
    deepStrictEqual(unbound.unadoptedHumanProposalQuoteIds, [quote(original), quote(newer)]);
  }
  const single = choices.filter(choice => choice.quoteId === quote(original));
  for (const quoteId of [undefined, quote(original)]) {
    const adopted = recordHumanProposalChoices({ ...input, choices: single, adoption: { figure: 'a', name: '風車', quoteId } });
    deepStrictEqual(adopted.agreements, ledger.agreements);
  }
});

for (const { label, currentText, name, figure, source } of [
  { label: 'new quote ID', currentText: 'Bは「鳥」にしよう。', name: '鳥', figure: 'b', source: 'current' },
  { label: 'saved quote ID', currentText: 'Bは「鳥」にしよう。', name: '白鳥', figure: 'a', source: 'older' },
  { label: 'unquoted name with the new quote ID', currentText: 'Bは鳥にしよう。', name: '鳥', figure: 'b', source: 'current' },
  { label: 'no quote ID and two matches', currentText: 'Bは「鳥」にしよう。', name: '鳥', figure: 'b', source: null },
]) test(`human adoption provenance with ${label}`, () => {
  const older = event(1, 'human', 'Aは『白鳥』にしよう。');
  const question = event(2, 'ai', 'Bの呼び名はどうしよう？');
  const current = event(3, 'human', currentText);
  const ledger: NamingLedger = { ...emptyNamingLedger(), unadoptedHumanProposalQuoteIds: [quote(older)] };
  const evidence = buildEvidenceTable({ publicTurns: [older, question, current], quotes: namingSourceIds(ledger) });
  const menu = buildHumanProposalMenu(evidence, ledger);
  const choices = menu.decode(field => field === 'partner_name_proposal' ? `adopt_full_${quote(current)}` : 'adopt_practical');
  const sourceId = source ? quote(source === 'older' ? older : current) : null;
  const publicText = `「${name}」にしよう。`;
  const report = readTrialGeneration(`${publicText}\n##採用 ${sourceId ? `${sourceId} ` : ''}${figure} ${name}`, [], [], true);
  equal(report.text, publicText);
  deepStrictEqual(report.recordedAdoption, { figure, name, ...(sourceId && { quoteId: sourceId }) });
  const result = recordHumanProposalChoices({ prior: ledger, ledger, choices, evidence, publishedTurn: 4,
    figures: ['a', 'b'], adoption: report.recordedAdoption });
  const agreement = currentNamingAgreement(result, figure);
  if (source) {
    equal(agreement?.proposal.quoteId, sourceId);
    equal(agreement.evidenceQuoteId, sourceId);
    equal(agreement.mode, source === 'older' ? 'practical' : 'full');
    deepStrictEqual(result.unadoptedHumanProposalQuoteIds, [quote(source === 'older' ? current : older)]);
  } else {
    deepStrictEqual(result.agreements, []);
    deepStrictEqual(result.unadoptedHumanProposalQuoteIds, [quote(older), quote(current)]);
  }
});

test('a matching spelling is suppressed only for the names in identified human proposals', () => {
  const looksLike = event(1, 'human', '風車みたいに見える。');
  const proposal = event(3, 'human', '鳥みたいな形の案は『白鳥』にしよう。');
  const evidence = buildEvidenceTable({ publicTurns: [looksLike, proposal] });
  const ledger: NamingLedger = { ...emptyNamingLedger(), unadoptedHumanProposalQuoteIds: [quote(proposal)] };
  equal(repeatsHumanProposal(ledger, evidence, '白鳥'), true);
  equal(repeatsHumanProposal(ledger, evidence, '鳥'), false);
  equal(repeatsHumanProposal(ledger, evidence, '風車'), false);
});

test('v37 accepts replies adjoining the proposal, explicit later replies, and fresh readoption', () => {
  const original = event(1, 'ai', '呼び名は「帆」でどう？');
  const move = event(2, 'human', '次へ進もう。');
  const other = event(3, 'ai', '切り欠きのある形かな？');
  const vague = event(4, 'human', 'そうだよ。');
  const check = event(5, 'ai', 'なるほど。それは別の形だね。');
  const explicit = event(6, 'human', 'さっきの「帆」でいいよ。');
  const menu = (publicTurns: PublicTurn[], prior?: NamingLedger) => {
    const evidence = buildEvidenceTable({ publicTurns, quotes: [quote(move), quote(vague), quote(explicit)],
      ...(prior ? { quotes: [...namingSourceIds(prior), ...publicTurns.filter(turn => turn.speaker === 'human').map(quote)] }
        : { namingGrounds: [{ source: quote(original), name: '帆', figureId: 'a' }] }) });
    return Object.values(buildNamingMenu({ evidence, figures: ['a'], ledger: prior ?? emptyNamingLedger(), agreedFixes: true, publicTurns })[0].byLabel);
  };
  const adjacent = menu([original, move]).find(choice => choice.kind === 'agree');
  ok(adjacent?.kind === 'agree');
  equal(adjacent.evidenceQuoteId, quote(move));
  const candidates = menu([original, move, other, vague, check, explicit]);
  equal(candidates.some(choice => choice.kind === 'agree' && choice.evidenceQuoteId === quote(vague)), false);
  ok(candidates.some(choice => choice.kind === 'agree' && choice.evidenceQuoteId === quote(explicit)));

  const agreed = applyNamingChoices(emptyNamingLedger(), [adjacent], 3);
  const withdrawal = event(4, 'human', 'さっきの名前を取り消す。');
  const retract = menu([original, move, other, withdrawal], agreed).find(choice => choice.kind === 'retract');
  ok(retract?.kind === 'retract');
  const withdrawn = applyNamingChoices(agreed, [retract], 5);
  const interim = event(6, 'human', 'ちょっと考える。');
  const next = event(7, 'ai', 'わかった。');
  const renew = event(8, 'human', 'やっぱり取り消した名前にしよう。');
  ok(menu([original, move, other, withdrawal, check, interim, next, renew], withdrawn)
    .some(choice => choice.kind === 'agree' && choice.evidenceQuoteId === quote(renew)));
});

test('the v37 parser strips adoption reports regardless of validity and preserves the v36 format', () => {
  const text = 'その呼び名で決めよう。';
  const raw = `${text}\r\n##採用 a 風車`;
  deepStrictEqual(readTrialGeneration(raw, [], [], true), {
    text, proposal: 'not_requested', recordedProposal: null, recordedAdoption: { figure: 'a', name: '風車' },
  });
  for (const suffix of ['##採用', '＃＃採用 a', '##採用 a 風車\n##採用 b 舟']) {
    deepStrictEqual(readTrialGeneration(`${text}\n${suffix}`, [], [], true), {
      text, proposal: 'not_requested', recordedProposal: null, recordedAdoption: null,
    });
  }
  deepStrictEqual(readTrialGeneration(raw, []), { text: raw, proposal: 'not_requested', recordedProposal: null });
});

for (const { figure, agreedFixes } of [
  { figure: 'a', agreedFixes: true }, { figure: 'b', agreedFixes: true },
  { figure: null, agreedFixes: true }, { figure: null, agreedFixes: false },
]) test(figure ? `a human adoption on ${figure} preserves the practical naming instruction for b`
  : `${agreedFixes ? 'v37' : 'v36'} preserves the required naming prompt without an adoption`, async () => {
  const human = event(1, 'human', '呼び名は「白鳥」にしよう。もう一つは細かい違いを残したまま、名前を決めよう。');
  const source = quote(human);
  const practicalIssue = { id: 'b-point', point: '二つ目の形に残る違い', figures: ['b'], evidence: [source] };
  const proposesPracticalName = figure !== 'b';
  const speech = figure === 'a' ? '「白鳥」にしよう。もう一方は「凧」でどう？'
    : figure === 'b' ? '違いはあるけれど、「白鳥」にしよう。' : '違いはあるけれど、「凧」でどう？';
  const runtime = createTrialTurns({
    approval: { sha256: 'test', progressMode: 'facts_and_judgment',
      timeouts: { localMs: 1000, observationMs: 1000, decisionMs: 1000, generationMs: 1000 } },
    own: { ownImage: { mimeType: 'image/png', base64: 'YWJj' },
      ownAnchors: ['a', 'b'].map(id => ({ id, bbox: { x: 0, y: 0, w: 1, h: 1 }, centroid: { x: 0.5, y: 0.5 } })) },
    observationMemo: { observedAt: '2026-12-04T00:00:00Z', figures: [] },
    comparisonIndex: { recognition: { guide: '', figures: {}, pairDifferences: [], differenceTexts: [] },
      groups: [], relations: {}, featureSources: {} },
  }, {
    async jev({ questions }) {
      return Object.fromEntries(Object.entries(questions).map(([field, question]) => {
        const labels = Object.keys(question.criteria);
        return [field, { type: 'choice', choice: labels[0], probabilities: Object.fromEntries(labels.map((label, i) => [label, Number(i === 0)])) }];
      }));
    },
    async generate(request) {
      deepStrictEqual(request.requiredNameFigures, ['b']);
      deepStrictEqual(request.practicalNameFigures, ['b']);
      const requiredInstruction = '対象図形 b の呼び名をこの手番で提案してください。発話で呼び名を「」に入れて示し、発話の後に私用行「##提案 図形ID 名前」を付けてください。';
      const adoptionException = '相手の案をその図形に採る場合は、「##採用」で足り、その図形には「##提案」を付けないでください。ほかの図形は従来どおり「##提案」を付けてください。';
      deepStrictEqual(request.messages.at(-1), { role: 'system', content: requiredInstruction + (figure ? adoptionException : '') });
      if (figure) {
        const material = JSON.parse(String(request.messages[2].content));
        equal(material.相手の案の採用.採用できる案[0].公開引用.id, source);
        ok(material.相手の案の採用.申告.includes('##採用 引用ID 図形ID 名前'));
        ok(material.論点への指示[0].指示.includes('この手番で提案してください。この図形に相手の案を採る場合は、その採用で代えてください。'));
      }
      return speech + (figure ? `\n##採用 ${source} ${figure} 白鳥` : '') + (proposesPracticalName ? '\n##提案 b 凧' : '');
    },
  }, { agreedFixes });
  const prepared = await runtime.prepareTurn({ task: '図形に呼び名を付ける', publicTurns: [human],
    prior: createTrialMemory({ newIssues: [practicalIssue] }) });
  const result = await runtime.stages.generateStagedTurn(prepared, {
    frame: 'recognized', branch: 'stay', inactive: [],
    plan: {
      root: { kind: 'stay' }, waitingIssueCount: 0, revisitOpportunity: false, requests: noRequests,
      issues: [{ subject: { ...practicalIssue, ref: { kind: 'existing', id: practicalIssue.id } },
        action: { kind: 'practical', origin: { kind: 'human', requestId: 'practical', evidence: [source] } } }],
      arrival: null, replies: [], naming: figure ? [{ kind: 'adopt_human_proposal', quoteId: source, mode: 'practical' }] : [],
      parentCoverage: [], close: 'continue', confirmDirection: false,
    },
  }, 'repair-first');
  equal(result.published.text, speech);
  const naming = result.state.memory.naming;
  if (figure) {
    deepStrictEqual(currentNamingAgreement(naming, figure)?.proposal, { figureId: figure, name: '白鳥', proposedBy: 'human', quoteId: source, turn: 1 });
  } else {
    deepStrictEqual(naming.agreements, []);
  }
  equal(result.generation.proposal, proposesPracticalName ? 'named' : 'not_requested');
  deepStrictEqual(naming.proposals.filter(proposal => proposal.proposedBy === 'ai').map(({ figureId, name }) => ({ figureId, name })),
    proposesPracticalName ? [{ figureId: 'b', name: '凧' }] : []);
});
