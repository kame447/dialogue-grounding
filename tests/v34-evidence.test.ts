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
  assert.equal(table.quotes[q(6, 0, 2)], undefined);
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
  assert.deepEqual(table.localIssues, [
    { id: 'local_1', quoteId: q(1, 0, 4), candidateKey: null },
    { id: 'local_2', quoteId: q(1, 0, 2), candidateKey: null },
    { id: 'local_3', quoteId: q(1, 2, 4), candidateKey: null },
    { id: 'local_6', quoteId: q(1, 0, 1), candidateKey: key },
    { id: 'local_7', quoteId: q(1, 2, 3), candidateKey: key },
    { id: 'local_8', quoteId: q(1, 0, 1), candidateKey: 'size' },
  ]);
  assert.ok(table.currentHuman.includes(q(1, 0, 1)));
  assert.ok(table.currentHuman.includes(q(1, 2, 3)));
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
  const table = buildEvidenceTable({ publicTurns: events, qa: [valid, wrongSpeaker, wrongOrder] });
  assert.deepEqual(table.qa, [valid]);
  assert.equal(table.quotes[valid.answer.quoteId]?.text, '丸い。');
  assert.deepEqual(buildEvidenceTable({ publicTurns: events.slice(0, 4), qa: [valid] }).qa, []);
});

test('one mixed answer can cite two posts in the same human batch', () => {
  const ai = { turn: 1, speaker: 'ai', text: '頭と台はどうですか？' } as const;
  const head = { turn: 2, speaker: 'human', text: '頭はそう。' } as const;
  const base = { turn: 3, speaker: 'human', text: '台は違います。' } as const;
  const question = openQa('both', q(1, 0, ai.text.length));
  const publicTurns = [ai, head, base];
  const table = buildEvidenceTable({ publicTurns, qa: [question] });
  const yes = q(2, 0, head.text.length);
  const no = q(3, 0, base.text.length);
  const menu = buildQaMenu(table);
  assert.equal(decodeQaAnswer(menu, question.id, `mixed_${yes}_${yes}`), undefined);
  const mixed = decodeQaAnswer(menu, question.id, `mixed_${yes}_${no}`);
  assert.ok(mixed);
  const restored = buildEvidenceTable({ publicTurns, qa: withQaAnswers(table, [mixed]).qa });
  assert.deepEqual(restored.qa[0].answer, { polarity: 'mixed', yesQuoteId: yes, noQuoteId: no });
  assert.equal(restored.quotes[yes]?.text, head.text);
  assert.equal(restored.quotes[no]?.text, base.text);
});

test('two partial replies remain attached to one open question after restoring it', () => {
  const prefix = [
    { turn: 1, speaker: 'ai', text: '頭と胴と台の形は？' },
    { turn: 2, speaker: 'human', text: '頭は丸。' },
    { turn: 3, speaker: 'ai', text: '続けてください。' },
    { turn: 4, speaker: 'human', text: '胴は四角。' },
  ] as const satisfies readonly PublicTurn[];
  const question = openQa('parts', q(1, 0, prefix[0].text.length));
  const applyPartial = (table: ReturnType<typeof buildEvidenceTable>, quoteId: QuoteId) => {
    const partial = decodeQaAnswer(buildQaMenu(table), question.id, `partial_${quoteId}`);
    assert.ok(partial);
    return withQaAnswers(table, [partial]);
  };
  const one = q(2, 0, prefix[1].text.length);
  const two = q(4, 0, prefix[3].text.length);
  const first = applyPartial(buildEvidenceTable({ publicTurns: prefix.slice(0, 2), qa: [question] }), one);
  const second = applyPartial(buildEvidenceTable({ publicTurns: prefix, qa: first.qa }), two);
  const restored = buildEvidenceTable({ publicTurns: prefix, qa: second.qa });
  assert.equal(restored.qa.length, 1);
  assert.equal(restored.qa[0].id, question.id);
  assert.equal(restored.qa[0].status, 'open');
  assert.deepEqual(restored.qa[0].previousAnswers, [{ polarity: 'partial', quoteId: one }]);
  assert.deepEqual(restored.qa[0].answer, { polarity: 'partial', quoteId: two });
  assert.equal(restored.quotes[one]?.text, prefix[1].text);
  assert.equal(restored.quotes[two]?.text, prefix[3].text);
});

test('an unlocated old citation retains candidates distinct from two confirmed occurrences', () => {
  const human = { turn: 1, speaker: 'human', text: '頭は同じと言えない。胴は同じです。' } as const;
  const ai = { turn: 2, speaker: 'ai', text: '承知しました。' } as const;
  const source = { turn: 1, speaker: 'human', quote: '同じ' } as const;
  const start = human.text.indexOf(source.quote);
  const end = human.text.lastIndexOf(source.quote);
  const first = q(1, start, start + source.quote.length);
  const second = q(1, end, end + source.quote.length);
  const row = { id: 'head', point: '頭', figures: ['s1'] };
  const publicTurns = [human, ai];
  const ambiguous = buildEvidenceTable({ publicTurns, existingIssues: [{ ...row, evidence: [source] }] });
  const confirmed = buildEvidenceTable({ publicTurns, existingIssues: [{ ...row, evidence: [first, second] }] });
  assert.deepEqual(ambiguous.existingIssues[0].evidence, []);
  assert.deepEqual(ambiguous.existingIssues[0].unlocatedEvidence, [{ source, candidates: [first, second] }]);
  assert.equal(ambiguous.quotes[first]?.text, source.quote);
  assert.equal(ambiguous.quotes[second]?.text, source.quote);
  assert.deepEqual(confirmed.existingIssues[0].evidence, [first, second]);
  assert.equal(confirmed.existingIssues[0].unlocatedEvidence, undefined);
  assert.deepEqual(buildEvidenceTable({ publicTurns, existingIssues: ambiguous.existingIssues }), ambiguous);
});
