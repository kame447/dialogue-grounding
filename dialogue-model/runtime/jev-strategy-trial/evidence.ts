import type { AnswerPolarity, FigureId, PublicTurn, Quote } from '../v26/contract.ts';
import type { SemanticUnit } from './semantic-units.ts';
import { EXTRACTION_CONTRACT_VERSION, isBlankUnitText } from './extraction-contract.ts';
import type { CandidateHumanUnit, CandidateWireUnit } from './extraction-contract.ts';
import { verifyCandidateHumanUnits } from './extraction-partition.ts';
import { textBoundary } from './terra-history-window.ts';

export type QuoteId = `q_${number}_${number}_${number}`;
export type MentionId = `m_${number}_${number}_${number}`;
export type LocalIssueId = `local_${number}`;
export type QuoteRef = Readonly<{
  id: QuoteId;
  turn: number;
  speaker: PublicTurn['speaker'];
  start: number;
  end: number;
  text: string;
}>;
export type QuoteLocator = QuoteId | Quote | Pick<QuoteRef, 'turn' | 'speaker' | 'start' | 'end'>;
export type IssueRef =
  | Readonly<{ kind: 'existing'; id: string }>
  | Readonly<{ kind: 'local'; id: LocalIssueId }>;
export type UnlocatedQuote = Readonly<{ source: Quote; candidates: readonly QuoteId[] }>;
export type EvidenceIssue = Readonly<{
  id: string;
  point: string;
  figures: readonly FigureId[];
  evidence: readonly QuoteId[];
  unlocatedEvidence?: readonly UnlocatedQuote[];
}>;
export type IssueRelation = 'unrelated' | 'continues' | 'raises_issue' | 'possible_resolution' | 'uncertain';
export type IssueEvidenceLink = Readonly<{ issue: IssueRef; quoteId: QuoteId; relation: IssueRelation }>;
export type EvidenceExtraction = Readonly<{
  source: QuoteLocator;
  candidateKey: string;
  reading: string;
  reason?: string;
}>;
export type NamingGround = Readonly<{ figureId: FigureId; name: string; quoteId: QuoteId }>;

export type QaAnswer = Readonly<{ quoteId: QuoteId; polarity: AnswerPolarity }> | Readonly<{
  polarity: 'mixed';
  yesQuoteId: QuoteId;
  noQuoteId: QuoteId;
}>;
export type VerifiedQa = Readonly<{
  id: string;
  questionQuoteId: QuoteId;
  issueId: string | null;
  attemptId?: string;
  figures: readonly FigureId[];
  status: 'open' | 'answered';
  answer: QaAnswer | null;
  previousAnswers?: readonly QaAnswer[];
}>;

type EvidenceBaseInput = Readonly<{
  publicTurns: readonly PublicTurn[];
  throughTurn?: number;
  existingIssues?: readonly (Omit<EvidenceIssue, 'evidence'> & { evidence: readonly QuoteLocator[] })[];
  quotes?: readonly QuoteLocator[];
  mentions?: readonly QuoteLocator[];
  extractions?: readonly EvidenceExtraction[];
  qa?: readonly VerifiedQa[];
  namingGrounds?: readonly (Omit<NamingGround, 'quoteId'> & { source: QuoteLocator })[];
}>;
export type EvidenceInput = EvidenceBaseInput & (
  | Readonly<{ extractionVersion?: never; semanticUnits?: readonly SemanticUnit[] }>
  | Readonly<{ extractionVersion: typeof EXTRACTION_CONTRACT_VERSION; semanticUnits: readonly CandidateHumanUnit[] }>
);
export type EvidenceTable = Readonly<{
  throughTurn: number;
  quotes: Readonly<Partial<Record<QuoteId, QuoteRef>>>;
  currentHuman: readonly QuoteId[];
  semanticUnits?: readonly Pick<SemanticUnit, "id" | "kind" | "source">[] | readonly CandidateWireUnit[];
  latestAi: QuoteId | null;
  mentions: Readonly<Partial<Record<MentionId, QuoteId>>>;
  existingIssues: readonly EvidenceIssue[];
  localIssues: readonly Readonly<{ id: LocalIssueId; quoteId: QuoteId; candidateKey: string | null }>[];
  extractions: readonly Readonly<{
    quoteId: QuoteId;
    candidateKey: string;
    readings: readonly Readonly<{ reading: string; reason?: string }>[];
  }>[];
  links: readonly IssueEvidenceLink[];
  qa: readonly VerifiedQa[];
  namingGrounds: readonly NamingGround[];
}>;

const POLARITIES = ['yes', 'no', 'content', 'partial', 'unknown'] as const;

/** Public turns have unique event numbers. Offsets are UTF-16 indices in the original turn. */
function publicSpan(turn: PublicTurn, start: number, end: number): QuoteRef | null {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > turn.text.length) return null;
  const text = turn.text.slice(start, end);
  if (!text.trim()) return null;
  return Object.freeze({ id: `q_${turn.turn}_${start}_${end}`, turn: turn.turn, speaker: turn.speaker, start, end, text });
}

/** Punctuation only supplies literal candidate spans (62c34728: v26/scope-progress-answers.ts). */
function turnSpans(turn: PublicTurn): readonly QuoteRef[] {
  const spans = [publicSpan(turn, 0, turn.text.length)];
  for (const match of turn.text.matchAll(/[^、。！？!?；;\n]*[、。！？!?；;\n]|[^、。！？!?；;\n]+$/gu)) {
    const start = match.index + match[0].length - match[0].trimStart().length;
    const end = match.index + match[0].trimEnd().length;
    spans.push(publicSpan(turn, start, end));
  }
  return spans.filter(span => span !== null);
}

/** Recover an exact span by persisted ID. Literal-only legacy inputs expose every occurrence. */
function locate(turns: ReadonlyMap<number, PublicTurn>, source: QuoteLocator): readonly QuoteRef[] {
  if (typeof source === 'string') {
    const parts = /^q_(\d+)_(\d+)_(\d+)$/u.exec(source);
    const turn = parts && turns.get(Number(parts[1]));
    const span = turn && publicSpan(turn, Number(parts[2]), Number(parts[3]));
    return span?.id === source ? [span] : [];
  }
  const turn = turns.get(source.turn);
  if (!turn || turn.speaker !== source.speaker) return [];
  if ('start' in source) {
    const span = publicSpan(turn, source.start, source.end);
    return span ? [span] : [];
  }
  if (!source.quote.trim()) return [];
  const spans = [];
  for (let start = turn.text.indexOf(source.quote); start >= 0; start = turn.text.indexOf(source.quote, start + 1)) {
    const span = publicSpan(turn, start, start + source.quote.length);
    if (span) spans.push(span);
  }
  return spans;
}

export function resolvePublicQuote(turns: ReadonlyMap<number, PublicTurn>, id: QuoteId): QuoteRef | undefined {
  return locate(turns, id)[0];
}

function disjointSpans(first: QuoteRef, second: QuoteRef): boolean {
  return first.turn !== second.turn || first.end <= second.start || second.end <= first.start;
}

function sameAnswer(first: QaAnswer, second: QaAnswer): boolean {
  if (first.polarity === 'mixed') {
    return second.polarity === 'mixed' && first.yesQuoteId === second.yesQuoteId && first.noQuoteId === second.noQuoteId;
  }
  return second.polarity === first.polarity && first.quoteId === second.quoteId;
}

function verifyQa(qa: VerifiedQa, locateId: (id: QuoteId) => QuoteRef | undefined): VerifiedQa | null {
  const question = locateId(qa.questionQuoteId);
  if (!question || (!qa.answer && qa.status === 'answered')) return null;
  const reply = (id: QuoteId) => {
    const span = locateId(id);
    return span && span.speaker !== question.speaker && span.turn > question.turn ? span : undefined;
  };
  function validAnswer(answer: QaAnswer): boolean {
    if (answer.polarity !== 'mixed') return POLARITIES.includes(answer.polarity) && !!reply(answer.quoteId);
    const yes = reply(answer.yesQuoteId);
    const no = reply(answer.noQuoteId);
    return !!yes && !!no && disjointSpans(yes, no);
  }
  if ((qa.answer && !validAnswer(qa.answer)) || qa.previousAnswers?.some(answer => !validAnswer(answer))) return null;
  return Object.freeze({
    ...qa,
    figures: Object.freeze([...qa.figures]),
    answer: qa.answer && Object.freeze({ ...qa.answer }),
    ...(qa.previousAnswers && { previousAnswers: Object.freeze(qa.previousAnswers.map(answer => Object.freeze({ ...answer }))) }),
  });
}

/** Keep the current public prefix and the cited older facts available before any semantic decision. */
export function buildEvidenceTable(input: EvidenceInput): EvidenceTable {
  const throughTurn = input.throughTurn ?? input.publicTurns.reduce((latest, turn) => Math.max(latest, turn.turn), 0);
  const prefix = input.publicTurns.filter(turn => turn.turn <= throughTurn).sort((a, b) => a.turn - b.turn);
  const turns = new Map(prefix.map(turn => [turn.turn, turn]));
  if (!Number.isSafeInteger(throughTurn) || throughTurn < 0 || prefix.length !== turns.size ||
      prefix.some(turn => !Number.isSafeInteger(turn.turn) || turn.turn < 1)) {
    throw new TypeError('invalid_v34_public_turns');
  }
  const quotes: Partial<Record<QuoteId, QuoteRef>> = {};
  const intern = (span: QuoteRef) => {
    quotes[span.id] ??= span;
    return span.id;
  };
  const sourceIds = (source: QuoteLocator) => locate(turns, source).map(intern);
  const currentHuman = new Set<QuoteId>();
  const previousAi = prefix.filter(turn => turn.speaker === 'ai').at(-1);
  const isCandidate = input.extractionVersion === EXTRACTION_CONTRACT_VERSION;
  if (isCandidate && !Array.isArray(input.semanticUnits)) throw new TypeError('invalid_v36_evidence_unit');
  const semantic = input.semanticUnits;
  const wholeSpan = (turn: PublicTurn) => publicSpan(turn, 0, turn.text.length);
  const aiSpans = previousAi ? semantic === undefined ? turnSpans(previousAi) : [wholeSpan(previousAi)] : [];
  const previousAiSpans = aiSpans.flatMap(span => span ? [intern(span)] : []);
  const isCurrentHuman = (span: Pick<QuoteRef, 'speaker' | 'turn'>) => span.speaker === 'human' && span.turn > (previousAi?.turn ?? 0);
  const units: Pick<SemanticUnit, 'id' | 'kind' | 'source'>[] = [];
  const wireUnits: CandidateWireUnit[] = [];
  if (isCandidate) {
    const currentHumanTurns = prefix.filter(isCurrentHuman).filter(turn => !isBlankUnitText(turn.text));
    const current = new Set(currentHumanTurns.map(turn => turn.turn));
    for (const [i, unit] of input.semanticUnits.entries()) {
      if (!Object.hasOwn(input.semanticUnits, i) || !unit || !current.has(unit.turn)) throw new TypeError('invalid_v36_evidence_unit');
    }
    for (const turn of currentHumanTurns) {
      const known = input.semanticUnits.filter(unit => unit.turn === turn.turn);
      const verified = verifyCandidateHumanUnits(turn, known);
      if (!verified.ok) throw new TypeError('invalid_v36_evidence_unit');
      for (const unit of verified.units) {
        const span = publicSpan(turn, unit.start, unit.end);
        if (!span) throw new TypeError('invalid_v36_evidence_unit');
        wireUnits.push(Object.freeze({ id: intern(span), kind: unit.kind }));
        currentHuman.add(span.id);
      }
    }
  } else for (const turn of prefix.filter(isCurrentHuman)) {
    const semantic = input.semanticUnits;
    if (semantic === undefined) {
      for (const span of turnSpans(turn)) currentHuman.add(intern(span));
      continue;
    }
    const whole = wholeSpan(turn);
    if (!whole) continue;
    const known = semantic.filter(unit => unit.turn === turn.turn);
    for (const { id, speaker, start, end, text, kind, source } of known) {
      const span = publicSpan(turn, start, end);
      if (!span || speaker !== 'human' || id !== span.id || text !== span.text ||
          !textBoundary(turn.text, start) || !textBoundary(turn.text, end) ||
          (source !== 'terra' && source !== 'fallback_sentence_split') ||
          (kind !== 'semantic_unit' && (kind !== 'whole_utterance_guard' || id !== whole.id))) {
        throw new TypeError('invalid_v36_evidence_unit');
      }
      if (kind === 'semantic_unit' && id !== whole.id && !currentHuman.has(id)) {
        units.push({ id: intern(span), kind, source });
        currentHuman.add(id);
      }
    }
    units.push({ id: intern(whole), kind: 'whole_utterance_guard', source: known[0]?.source ?? 'fallback_sentence_split' });
    currentHuman.add(whole.id);
  }

  for (const source of input.quotes ?? []) sourceIds(source);
  const existingIssues = (input.existingIssues ?? []).map(({ evidence, unlocatedEvidence, ...issue }): EvidenceIssue => {
    const located = new Set<QuoteId>();
    const ambiguous = new Map<string, UnlocatedQuote>();
    for (const source of [...evidence, ...(unlocatedEvidence ?? []).map(group => group.source)]) {
      const ids = sourceIds(source);
      if (ids.length > 1 && typeof source !== 'string' && 'quote' in source) {
        ambiguous.set(JSON.stringify([source.turn, source.speaker, source.quote]), Object.freeze({
          source: Object.freeze({ ...source }), candidates: Object.freeze(ids),
        }));
      } else if (ids[0]) {
        located.add(ids[0]);
      }
    }
    return Object.freeze({
      ...issue, figures: Object.freeze([...issue.figures]), evidence: Object.freeze([...located]),
      ...(ambiguous.size && { unlocatedEvidence: Object.freeze([...ambiguous.values()]) }),
    });
  });
  if (new Set(existingIssues.map(issue => issue.id)).size !== existingIssues.length) throw new TypeError('duplicate_v34_issue_id');

  const extractionGroups = new Map<string, {
    quoteId: QuoteId;
    candidateKey: string;
    readings: Map<string, Readonly<{ reading: string; reason?: string }>>;
  }>();
  for (const { source, candidateKey, reading, reason } of input.extractions ?? []) {
    for (const span of locate(turns, source)) {
      const quoteId = intern(span);
      if (semantic === undefined && isCurrentHuman(span)) currentHuman.add(quoteId);
      const key = JSON.stringify([quoteId, candidateKey]);
      const group = extractionGroups.get(key) ?? { quoteId, candidateKey, readings: new Map() };
      group.readings.set(JSON.stringify([reading, reason]), Object.freeze({ reading, ...(reason === undefined ? {} : { reason }) }));
      extractionGroups.set(key, group);
    }
  }
  const extractions = Array.from(extractionGroups.values(), ({ quoteId, candidateKey, readings }) => Object.freeze({
    quoteId, candidateKey, readings: Object.freeze([...readings.values()]),
  }));
  const namingGrounds = new Map<string, NamingGround>();
  for (const { source, name, figureId } of input.namingGrounds ?? []) {
    if (!name.trim()) continue;
    for (const span of locate(turns, source)) {
      if (!span.text.includes(name)) continue;
      const quoteId = intern(span);
      if (semantic === undefined && isCurrentHuman(span)) currentHuman.add(quoteId);
      namingGrounds.set(JSON.stringify([figureId, name, quoteId]), Object.freeze({ figureId, name, quoteId }));
    }
  }
  const qa = (input.qa ?? []).flatMap(row => {
    const verified = verifyQa(row, id => {
      const [exact] = locate(turns, id);
      if (exact) intern(exact);
      return exact;
    });
    return verified ? [verified] : [];
  });
  if (new Set(qa.map(row => row.id)).size !== qa.length) throw new TypeError('duplicate_v34_qa_id');

  // A current literal span is an opportunity even if local extraction returned nothing.
  const mentionSources = [...currentHuman, ...(input.mentions ?? []).flatMap(sourceIds)];
  const mentions = Object.fromEntries(mentionSources.map(id => [`m_${id.slice(2)}` as MentionId, id]));
  const localSources = [
    ...Array.from(currentHuman, quoteId => ({ quoteId, candidateKey: null })),
    ...extractions.map(({ quoteId, candidateKey }) => ({ quoteId, candidateKey })),
  ];
  const literalIssues = new Set<string>();
  const localIssues = localSources.flatMap((source, index) => {
    // Candidate literals already come from the set of exact quote IDs.
    if (!isCandidate && source.candidateKey === null) {
      const { turn, start, text } = quotes[source.quoteId]!;
      const textLength = text.replace(/[、。！？!?；;]+$/u, '').length;
      const occurrence = `${turn}:${start}:${textLength}`;
      if (literalIssues.has(occurrence)) return [];
      literalIssues.add(occurrence);
    }
    return [Object.freeze({ ...source, id: `local_${index + 1}` as const })];
  });
  return Object.freeze({
    throughTurn, quotes: Object.freeze(quotes), currentHuman: Object.freeze([...currentHuman]), latestAi: previousAiSpans[0] ?? null,
    ...(semantic !== undefined && { semanticUnits: isCandidate ? Object.freeze(wireUnits) : Object.freeze(units) }),
    mentions: Object.freeze(mentions), existingIssues: Object.freeze(existingIssues), localIssues: Object.freeze(localIssues),
    extractions: Object.freeze(extractions), links: Object.freeze([]), qa: Object.freeze(qa), namingGrounds: Object.freeze([...namingGrounds.values()]),
  });
}

/** Explicit links share quote identities. They add no rows to the existing-issue table. */
export function withIssueEvidenceLinks(table: EvidenceTable, links: readonly IssueEvidenceLink[]): EvidenceTable {
  const rows = new Map<string, IssueEvidenceLink>();
  for (const link of [...table.links, ...links]) {
    const issues = link.issue.kind === 'existing' ? table.existingIssues : table.localIssues;
    if (!table.quotes[link.quoteId] || !issues.some(row => row.id === link.issue.id)) {
      throw new TypeError('invalid_v34_issue_evidence_link');
    }
    rows.set(JSON.stringify([link.issue.kind, link.issue.id, link.quoteId, link.relation]),
      Object.freeze({ ...link, issue: Object.freeze({ ...link.issue }) }));
  }
  return Object.freeze({ ...table, links: Object.freeze([...rows.values()]) });
}

export type QaMenu = readonly Readonly<{
  question: VerifiedQa;
  byLabel: Readonly<Record<string, QaAnswer | null>>;
}>[];

/**
 * Freeze the choices with their sources and read the same table (930c60ce, 3608523b, cb127be6: v26/progress-evidence.ts).
 * The caller may supply an explicit answer-span subset for the wire; the evidence table keeps the remaining spans.
 */
export function buildQaMenu(table: EvidenceTable, answerQuoteIds: readonly QuoteId[] = table.currentHuman): QaMenu {
  const spans = [...new Set(answerQuoteIds)].flatMap(id => {
    const span = table.quotes[id];
    return span?.speaker === 'human' ? [span] : [];
  });
  return Object.freeze(table.qa.flatMap(question => {
    const questionRef = table.quotes[question.questionQuoteId];
    if (question.status !== 'open' || questionRef?.speaker !== 'ai') return [];
    const eligible = spans.filter(span => span.turn > questionRef.turn);
    if (!eligible.length) return [];
    const byLabel: Record<string, QaAnswer | null> = { none: null };
    for (const span of eligible) {
      for (const polarity of POLARITIES) {
        byLabel[`${polarity}_${span.id}`] = Object.freeze({ polarity, quoteId: span.id });
      }
      for (const other of eligible) {
        if (disjointSpans(span, other)) {
          byLabel[`mixed_${span.id}_${other.id}`] = Object.freeze({ polarity: 'mixed', yesQuoteId: span.id, noQuoteId: other.id });
        }
      }
    }
    return [Object.freeze({ question, byLabel: Object.freeze(byLabel) })];
  }));
}

/** null is explicit none; undefined identifies a response outside the offered table. */
export function decodeQaAnswer(menu: QaMenu, questionId: string, label: string): VerifiedQa | null | undefined {
  const row = menu.find(({ question }) => question.id === questionId);
  if (!row || !Object.hasOwn(row.byLabel, label)) return undefined;
  const answer = row.byLabel[label];
  if (!answer) return null;
  const status = answer.polarity === 'partial' || answer.polarity === 'unknown' ? 'open' : 'answered';
  const previous = row.question.answer;
  return Object.freeze({
    ...row.question, answer, status,
    ...(previous && !sameAnswer(previous, answer) && {
      previousAnswers: Object.freeze([...(row.question.previousAnswers ?? []), previous]),
    }),
  });
}

export function withQaAnswers(table: EvidenceTable, answers: readonly VerifiedQa[]): EvidenceTable {
  const updates = new Map(answers.map(answer => [answer.id, answer]));
  return Object.freeze({ ...table, qa: Object.freeze(table.qa.map(row => updates.get(row.id) ?? row)) });
}
