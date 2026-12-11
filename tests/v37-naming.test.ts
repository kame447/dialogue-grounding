import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { buildEvidenceTable } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import type { QuoteId } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import { captureGeneration, readTrialGeneration } from '../dialogue-model/runtime/jev-strategy-trial/generation.ts';
import { noRequests } from '../dialogue-model/runtime/jev-strategy-trial/human-requests.ts';
import { projectExecution } from '../dialogue-model/runtime/jev-strategy-trial/intervention.ts';
import {
  applyNamingChoices, buildHumanProposalMenu, buildNamingMenu, currentNamingAgreement, emptyNamingLedger,
  namingSourceIds, recordHumanProposalChoices, repeatsHumanProposal,
} from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import type { NamingLedger } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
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

  const ledger = recordHumanProposalChoices({ ...input, adoption: { figure: 'a', name: '風車' } });
  const agreement = currentNamingAgreement(ledger, 'a');
  deepStrictEqual(agreement?.proposal, { figureId: 'a', name: '風車', quoteId: quote(original), proposedBy: 'human', turn: 1 });
  equal(agreement.evidenceQuoteId, quote(original));
  equal(agreement.mode, 'elimination');
  equal(agreement.turn, 4);
  deepStrictEqual(ledger.unadoptedHumanProposalQuoteIds, [quote(newer)]);
  for (const adoption of [null, { figure: 'wrong', name: '風車' }, { figure: 'a', name: '別の名前' }]) {
    const unbound = recordHumanProposalChoices({ ...input, adoption });
    deepStrictEqual(unbound.agreements, []);
    deepStrictEqual(unbound.unadoptedHumanProposalQuoteIds, [quote(original), quote(newer)]);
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

test('a practical compromise uses the human naming instruction on the figure eligible for adoption', () => {
  const human = event(1, 'human', '少し違うけど、呼び名は「帆」にしよう。');
  const source = quote(human);
  const evidence = buildEvidenceTable({ publicTurns: [human] });
  const { execution } = projectExecution({
    root: { kind: 'stay' }, waitingIssueCount: 0, revisitOpportunity: false, requests: noRequests,
    issues: [{ subject: { id: 'a-point', point: human.text, figures: ['a'], evidence: [source], ref: { kind: 'existing', id: 'a-point' } },
      action: { kind: 'practical', origin: { kind: 'human', requestId: 'practical', evidence: [source] } } }],
    arrival: null, replies: [], naming: [{ kind: 'adopt_human_proposal', quoteId: source, mode: 'practical' }],
    parentCoverage: [], close: 'continue', confirmDirection: false,
  }, 'repair-first');
  const request = captureGeneration({
    task: '図形に呼び名を付ける', publicTurns: [human],
    own: { ownImage: { mimeType: 'image/png', base64: 'YWJj' },
      ownAnchors: [{ id: 'a', bbox: { x: 0, y: 0, w: 1, h: 1 }, centroid: { x: 0.5, y: 0.5 } }] },
    observationMemo: { observedAt: '2026-12-04T00:00:00Z', figures: [] },
    comparisonIndex: { recognition: { guide: '', figures: {}, pairDifferences: [], differenceTexts: [] },
      groups: [], relations: {}, featureSources: {} },
    recognition: { status: 'unavailable', evidence }, naming: emptyNamingLedger(), agreedFixes: true,
  }, execution);
  deepStrictEqual(request.requiredNameFigures, []);
  deepStrictEqual(request.practicalNameFigures, []);
  const material = JSON.parse(String(request.messages[2].content));
  deepStrictEqual(material.相手の案の採用.対象の候補, ['a']);
  ok(material.相手の案の採用.申告.includes('##採用'));
  ok(material.論点への指示[0].指示.includes('今回の命名指示'));
});
