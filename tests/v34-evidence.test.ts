import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildEvidenceTable, buildQaMenu, decodeQaAnswer, withIssueEvidenceLinks, withQaAnswers,
} from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import type { QuoteId, VerifiedQa } from '../dialogue-model/runtime/jev-strategy-trial/evidence.ts';
import type { PublicTurn } from '../dialogue-model/runtime/v26/contract.ts';

const events = [
  { turn: 1, speaker: 'human', text: '胴は幅広です。' },
  { turn: 2, speaker: 'ai', text: '胴は幅広ですね。' },
  { turn: 3, speaker: 'human', text: '頭と台も見てください。' },
  { turn: 4, speaker: 'ai', text: '頭は丸い？台は長い？' },
  { turn: 5, speaker: 'human', text: '丸い。違う。幅は？' },
  { turn: 6, speaker: 'ai', text: '未来の発話です。' },
] as const satisfies readonly PublicTurn[];
const q = (turn: number, start: number, end: number): QuoteId => `q_${turn}_${start}_${end}`;

test('older public agreement grounds and the current independent question may both be cited', () => {
  const humanAgreement = q(1, 0, events[0].text.length);
  const aiAgreement = q(2, 0, events[1].text.length);
  const currentQuestion = q(5, 6, 9);
  const table = buildEvidenceTable({
    publicTurns: events,
    throughTurn: 5,
    existingIssues: [
      { id: 'i1', point: '胴の幅', figures: ['s1'], evidence: [humanAgreement, aiAgreement] },
      { id: 'i2', point: '頭の形', figures: ['s1'], evidence: [] },
    ],
  });
  assert.deepEqual(table.existingIssues[0].evidence, [humanAgreement, aiAgreement]);
  assert.equal(table.quotes[aiAgreement]?.speaker, 'ai');
  assert.equal(table.quotes[currentQuestion]?.text, '幅は？');
  assert.equal(table.latestAi, q(4, 0, events[3].text.length));
  assert.equal(table.quotes[q(6, 0, events[5].text.length)], undefined);
  assert.ok(table.currentHuman.includes(currentQuestion));
  assert.equal(table.mentions.m_5_6_9, currentQuestion);
  assert.ok(table.localIssues.some(candidate => candidate.quoteId === currentQuestion));

  const links = withIssueEvidenceLinks(table, [
    { issue: { kind: 'existing', id: 'i1' }, quoteId: currentQuestion, relation: 'continues' },
    { issue: { kind: 'existing', id: 'i2' }, quoteId: currentQuestion, relation: 'uncertain' },
    { issue: { kind: 'existing', id: 'i1' }, quoteId: humanAgreement, relation: 'possible_resolution' },
    { issue: { kind: 'existing', id: 'i1' }, quoteId: currentQuestion, relation: 'continues' },
  ]);
  assert.deepEqual(links.links.map(({ issue, quoteId }) => [issue.id, quoteId]), [
    ['i1', currentQuestion], ['i2', currentQuestion], ['i1', humanAgreement],
  ]);
  assert.deepEqual(links.existingIssues.map(issue => issue.id), ['i1', 'i2']);
  assert.strictEqual(links.localIssues, table.localIssues);
});

test('literal identity uses occurrence offsets and candidate keys', () => {
  const source = { turn: 1, speaker: 'human', quote: '丸' } as const;
  const key = 'shape';
  const table = buildEvidenceTable({
    publicTurns: [{ ...source, text: '丸、丸。' }],
    extractions: [
      { source, candidateKey: key, reading: '頭' },
      { source, candidateKey: key, reading: '頭' },
      { source, candidateKey: key, reading: '台', reason: '未確認' },
      { source: { ...source, start: 0, end: 1 }, candidateKey: 'size', reading: '大きさ' },
    ],
  });
  assert.deepEqual(table.extractions, [
    { quoteId: q(1, 0, 1), candidateKey: key, readings: [{ reading: '頭' }, { reading: '台', reason: '未確認' }] },
    { quoteId: q(1, 2, 3), candidateKey: key, readings: [{ reading: '頭' }, { reading: '台', reason: '未確認' }] },
    { quoteId: q(1, 0, 1), candidateKey: 'size', readings: [{ reading: '大きさ' }] },
  ]);
  assert.notEqual(table.mentions.m_1_0_1, table.mentions.m_1_2_3);
});

const openQa = (id: string, questionQuoteId: QuoteId): VerifiedQa => ({
  id, questionQuoteId, issueId: 'i1', figures: ['s1'], status: 'open', answer: null,
});

test('different questions on one figure can have opposite or partial replies', () => {
  const yes = q(5, 0, 3);
  const no = q(5, 3, 6);
  const table = buildEvidenceTable({
    publicTurns: events, throughTurn: 5,
    qa: [openQa('head', q(4, 0, 5)), openQa('base', q(4, 5, 10)), openQa('both', q(4, 0, 10))],
  });
  const menu = buildQaMenu(table);
  assert.ok(Object.isFrozen(menu[0].byLabel));
  const head = decodeQaAnswer(menu, 'head', `yes_${yes}`);
  const base = decodeQaAnswer(menu, 'base', `no_${no}`);
  const both = decodeQaAnswer(menu, 'both', `partial_${yes}`);
  const mixed = decodeQaAnswer(menu, 'both', `mixed_${yes}_${no}`);
  assert.ok(head && base && both && mixed);
  assert.equal(decodeQaAnswer(menu, 'head', 'none'), null);
  assert.equal(decodeQaAnswer(menu, 'head', 'toString'), undefined);
  assert.deepEqual(head.answer, { polarity: 'yes', quoteId: yes });
  assert.deepEqual(base.answer, { polarity: 'no', quoteId: no });
  assert.deepEqual(mixed.answer, { polarity: 'mixed', yesQuoteId: yes, noQuoteId: no });
  assert.deepEqual(withQaAnswers(table, [head, base, both]).qa.map(({ status }) => status), ['answered', 'answered', 'open']);
  assert.equal(table.qa[0].answer, null);
});

test('saved QA is verified for role, ordering and prefix after reconstructing source IDs', () => {
  const previous = openQa('head', q(4, 0, 5));
  const valid = { ...previous, status: 'answered', answer: { polarity: 'yes', quoteId: q(5, 0, 3) } } as const;
  const wrongSpeaker = { ...valid, id: 'wrong speaker', answer: { polarity: 'yes', quoteId: q(4, 5, 10) } } as const;
  const wrongOrder = { ...valid, id: 'wrong order', answer: { polarity: 'yes', quoteId: q(3, 0, 2) } } as const;
  const table = buildEvidenceTable({ publicTurns: events, throughTurn: 6, qa: [valid, wrongSpeaker, wrongOrder] });
  assert.deepEqual(table.qa, [valid]);
  assert.equal(table.quotes[valid.answer.quoteId]?.text, '丸い。');
  assert.deepEqual(buildEvidenceTable({ publicTurns: events, throughTurn: 4, qa: [valid] }).qa, []);
});
