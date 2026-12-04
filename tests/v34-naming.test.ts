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

function findChoice<T extends 'agree' | 'retract'>(menu: NamingMenu, kind: T, evidenceQuoteId: QuoteId) {
  const match = Object.entries(menu[0].byLabel).find(([, choice]) =>
    choice.kind === kind && 'evidenceQuoteId' in choice && choice.evidenceQuoteId === evidenceQuoteId);
  assert.ok(match);
  return decodeNamingChoice(menu, menu[0].figureId, match[0]) as Extract<NamingChoice, { kind: T }>;
}

test('select named actions from the same menu and readopt with fresh evidence from before the last AI turn', () => {
  const oldGround = { figureId: 's1', name: '舟', source: q(0) } as const;
  const newGround = { ...oldGround, source: q(4) };
  const firstEvidence = buildEvidenceTable({ throughTurn: 1, publicTurns: events, namingGrounds: [oldGround] });
  const first = buildNamingMenu({ evidence: firstEvidence, ledger: unregistered, figures: ['s1'] });
  assert.equal(decodeNamingChoice(first, 's1', 'may_propose')?.kind, 'may_propose');
  const firstAgreement = findChoice(first, 'agree', q(0));
  const agreed = applyNamingChoices(unregistered, [firstAgreement], 2);
  assert.equal(currentNamingAgreement(agreed, 's1')?.proposal.proposedBy, 'human');
  assert.equal(currentNamingAgreement(agreed, 's1')?.evidenceQuoteId, q(0));

  const retractEvidence = buildEvidenceTable({ throughTurn: 3, publicTurns: events, quotes: namingSourceIds(agreed) });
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
  const readopt = findChoice(nextMenu, 'agree', q(4));
  const next = applyNamingChoices(withdrawn, [readopt], 8);
  assert.equal(currentNamingAgreement(next, 's1')?.evidenceQuoteId, q(4));
  assert.deepEqual(next.agreements.map(row => [row.turn, row.proposal.quoteId]), [[2, q(0)], [8, q(4)]]);
  assert.deepEqual(next.withdrawals, withdrawn.withdrawals);
});

test('proposal speaker and public lexical grounding determine menu provenance before a choice', () => {
  const human = { figureId: 's1', name: '舟', quoteId: q(0) } as const;
  const ai = { ...human, quoteId: q(1) };
  const evidence = buildEvidenceTable({ throughTurn: 3, publicTurns: events, quotes: [q(0), q(1)] });
  const ledger = recordNamingGrounds(unregistered, evidence, [human, ai, { ...ai, name: '橋' }]);
  assert.deepEqual(ledger.proposals.map(({ proposedBy, quoteId }) => [proposedBy, quoteId]), [
    ['human', q(0)], ['ai', q(1)],
  ]);
  const menu = buildNamingMenu({ evidence, ledger, figures: ['s1'], eliminationIdentified: 's2' });
  const choices = Object.values(menu[0].byLabel).filter(choice => choice.kind === 'agree');
  assert.ok(!choices.some(choice => choice.mode === 'elimination'));
  assert.ok(choices.some(choice => choice.proposal.proposedBy === 'ai' && choice.evidenceQuoteId === q(2)));
  assert.ok(!choices.some(choice => choice.proposal.proposedBy === 'ai' && choice.evidenceQuoteId === q(0)));

  const mayPropose = decodeNamingChoice(menu, 's1', 'may_propose');
  assert.ok(mayPropose);
  assert.deepEqual(applyNamingChoices(ledger, [mayPropose], 4), ledger);
});
