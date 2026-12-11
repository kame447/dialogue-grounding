import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildEvidenceTable } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import type { QuoteId } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import {
  applyNamingChoices, buildNamingMenu, currentNamingAgreement, decodeNamingChoice, emptyNamingLedger,
  namingSourceIds, recordNamingGrounds,
} from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import type { NamingChoice, NamingMenu } from '../dialogue-model/runtime/jev-strategy-trial/naming.ts';
import type { PublicTurn } from '../dialogue-model/runtime/v26/contract.ts';

const events = [
  { turn: 1, speaker: 'human', text: '舟と呼びましょう。' },
  { turn: 2, speaker: 'ai', text: '舟ですね。' },
  { turn: 3, speaker: 'human', text: '舟は取り消します。' },
  { turn: 4, speaker: 'ai', text: 'いったん置きます。' },
  { turn: 5, speaker: 'human', text: 'やはり舟にしませんか。' },
  { turn: 6, speaker: 'ai', text: 'ほかの形も見ていました。' },
  { turn: 7, speaker: 'human', text: '台の幅はどうですか。' },
] as const satisfies readonly PublicTurn[];
const q = (index: number): QuoteId => `q_${events[index].turn}_0_${events[index].text.length}`;
const unregistered = emptyNamingLedger();

function findChoice<T extends 'agree' | 'retract'>(menu: NamingMenu, kind: T, evidenceQuoteId: QuoteId, proposalQuoteId?: QuoteId) {
  const match = Object.entries(menu[0].byLabel).find(([, choice]) =>
    choice.kind === kind && 'evidenceQuoteId' in choice && choice.evidenceQuoteId === evidenceQuoteId &&
    (!proposalQuoteId || (choice.kind === 'agree' && choice.proposal.quoteId === proposalQuoteId)));
  assert.ok(match);
  return decodeNamingChoice(menu, menu[0].figureId, match[0]) as Extract<NamingChoice, { kind: T }>;
}

test('select named actions from the same menu and readopt with fresh evidence from before the last AI turn', () => {
  const oldGround = { figureId: 's1', name: '舟', source: q(0) } as const;
  const newGround = { ...oldGround, source: q(4) };
  const firstEvidence = buildEvidenceTable({ publicTurns: events.slice(0, 1), namingGrounds: [oldGround] });
  const first = buildNamingMenu({ evidence: firstEvidence, ledger: unregistered, figures: ['s1'] });
  assert.equal(decodeNamingChoice(first, 's1', 'may_propose')?.kind, 'may_propose');
  const firstAgreement = findChoice(first, 'agree', q(0));
  const agreed = applyNamingChoices(unregistered, [firstAgreement], 2);
  assert.equal(currentNamingAgreement(agreed, 's1')?.proposal.proposedBy, 'human');
  assert.equal(currentNamingAgreement(agreed, 's1')?.evidenceQuoteId, q(0));

  const retractEvidence = buildEvidenceTable({ publicTurns: events.slice(0, 3), quotes: namingSourceIds(agreed) });
  const retractMenu = buildNamingMenu({ evidence: retractEvidence, ledger: agreed, figures: ['s1'] });
  assert.equal(decodeNamingChoice(retractMenu, 's1', 'may_propose'), undefined);
  const retraction = findChoice(retractMenu, 'retract', q(2));
  const withdrawn = applyNamingChoices(agreed, [retraction], 4);
  assert.equal(currentNamingAgreement(withdrawn, 's1'), undefined);
  assert.strictEqual(withdrawn.withdrawals[0].agreement, agreed.agreements[0]);

  const nextEvidence = buildEvidenceTable({
    throughTurn: 7, publicTurns: events, quotes: namingSourceIds(withdrawn), namingGrounds: [oldGround, newGround],
  });
  const nextMenu = buildNamingMenu({ evidence: nextEvidence, ledger: withdrawn, figures: ['s1'] });
  assert.ok(Object.isFrozen(nextMenu[0].byLabel));
  assert.equal(decodeNamingChoice(nextMenu, 's1', 'toString'), undefined);
  assert.ok(!Object.values(nextMenu[0].byLabel).some(choice => choice.kind === 'agree' && choice.evidenceQuoteId === q(0)));
  const readopt = findChoice(nextMenu, 'agree', q(4), q(4));
  const next = applyNamingChoices(withdrawn, [readopt], 8);
  assert.equal(currentNamingAgreement(next, 's1')?.evidenceQuoteId, q(4));
  assert.deepEqual(next.agreements.map(row => [row.turn, row.proposal.quoteId]), [[2, q(0)], [8, q(4)]]);
  assert.deepEqual(next.withdrawals, withdrawn.withdrawals);
});

test('proposal speaker and public lexical grounding determine menu provenance before a choice', () => {
  const human = { figureId: 's1', name: '舟', quoteId: q(0) } as const;
  const ai = { ...human, quoteId: q(1) };
  const evidence = buildEvidenceTable({ publicTurns: events.slice(0, 3), quotes: [q(0), q(1)] });
  const ledger = recordNamingGrounds(unregistered, evidence, [human, ai, { ...ai, name: '橋' }]);
  assert.deepEqual(ledger.proposals.map(({ proposedBy, quoteId }) => [proposedBy, quoteId]), [
    ['human', q(0)], ['ai', q(1)],
  ]);
  const menu = buildNamingMenu({ evidence, ledger, figures: ['s1'] });
  const choices = Object.values(menu[0].byLabel).filter(choice => choice.kind === 'agree');
  const elimination = choices.find(choice => choice.mode === 'elimination' && choice.evidenceQuoteId === q(0));
  assert.ok(elimination);
  assert.equal(currentNamingAgreement(applyNamingChoices(ledger, [elimination], 4), 's1')?.mode, 'elimination');
  assert.ok(choices.some(choice => choice.proposal.proposedBy === 'ai' && choice.evidenceQuoteId === q(2)));
  assert.ok(!choices.some(choice => choice.proposal.proposedBy === 'ai' && choice.evidenceQuoteId === q(0)));

  const mayPropose = decodeNamingChoice(menu, 's1', 'may_propose');
  assert.ok(mayPropose);
  assert.deepEqual(applyNamingChoices(ledger, [mayPropose], 4), ledger);
});

test('fresh re-adoption evidence can refer to either proposer’s original name', () => {
  const span = (event: PublicTurn): QuoteId => `q_${event.turn}_0_${event.text.length}`;
  const acceptance = { turn: 2, speaker: 'human', text: 'その名前に賛成です。' } as const;
  const publication = { turn: 3, speaker: 'ai', text: 'それで決めましょう。' } as const;
  const withdrawal = { turn: 4, speaker: 'human', text: 'その名前は取り消します。' } as const;
  const withdrawn = { turn: 5, speaker: 'ai', text: '了解です。' } as const;
  const renewed = { turn: 6, speaker: 'human', text: 'さっき取り消した名前でお願いします。' } as const;
  for (const speaker of ['human', 'ai'] as const) {
    const original = { turn: 1, speaker, text: '舟にしましょう。' };
    const originalPrefix = speaker === 'ai' ? [original, acceptance] : [original];
    const originalEvidence = buildEvidenceTable({
      publicTurns: originalPrefix, namingGrounds: [{ source: span(original), name: '舟', figureId: 's1' }],
    });
    const firstMenu = buildNamingMenu({ evidence: originalEvidence, ledger: unregistered, figures: ['s1'] });
    const choice = findChoice(firstMenu, 'agree', span(originalPrefix.at(-1)!));
    const firstAgreement = applyNamingChoices(unregistered, [choice], 3);
    const withdrawalPrefix = [...originalPrefix, publication, withdrawal];
    const withdrawalEvidence = buildEvidenceTable({ publicTurns: withdrawalPrefix, quotes: namingSourceIds(firstAgreement) });
    const withdrawalMenu = buildNamingMenu({ evidence: withdrawalEvidence, ledger: firstAgreement, figures: ['s1'] });
    const retraction = findChoice(withdrawalMenu, 'retract', span(withdrawal));
    const ledger = applyNamingChoices(firstAgreement, [retraction], 5);
    const evidence = buildEvidenceTable({ publicTurns: [...withdrawalPrefix, withdrawn, renewed], quotes: namingSourceIds(ledger) });
    const menu = buildNamingMenu({ evidence, ledger, figures: ['s1'] });
    assert.ok(!Object.values(menu[0].byLabel).some(row => row.kind === 'agree' && row.evidenceQuoteId === span(withdrawal)));
    const again = findChoice(menu, 'agree', span(renewed), span(original));
    assert.equal(again.proposal.proposedBy, speaker);
    assert.equal(currentNamingAgreement(applyNamingChoices(ledger, [again], 7), 's1')?.evidenceQuoteId, span(renewed));
  }
});

test('elimination keeps the modes of earlier active agreements when another name is withdrawn or agreed in the same turn', () => {
  const agree = (figureId: string, name: string, mode: 'full' | 'practical' | 'elimination') => ({
    kind: 'agree' as const, figureId, mode, proposal: { figureId, name, turn: 1, proposedBy: 'human' as const, quoteId: q(0) },
    evidenceQuoteId: q(0),
  });
  const earlier = applyNamingChoices(unregistered, [agree('s1', '舟', 'practical'), agree('s2', '山', 'full')], 2);
  const picked = applyNamingChoices(earlier, [
    agree('s3', '台', 'full'),
    agree('s4', '鳥', 'elimination'),
    { kind: 'retract', figureId: 's2', agreement: earlier.agreements[1], evidenceQuoteId: q(2) },
  ], 4);
  assert.deepEqual(currentNamingAgreement(picked, 's4')?.eliminationDependencies, [
    { figureId: 's1', name: '舟', mode: 'practical', turn: 2 },
  ]);
});
