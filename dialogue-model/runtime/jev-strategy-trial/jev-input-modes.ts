import type { ChoiceQuestion, JevChoiceInput } from "../local-grounding/jev-local-test.ts";
import type { PublicTurn } from "../v26/contract.ts";
import type { QuoteRef } from "./evidence.ts";
import { assertJevLimits, JevLimitError, jevLimitEvent, jevRequestSize, selectJevChoices } from "./jev-limit-guard.ts";
import type { JevLimitEvent } from "./jev-limit-guard.ts";
import { resolvePublicQuote } from "./evidence.ts";
import { aiHoldUsed } from "./memory.ts";
import type { TrialIssue } from "./memory.ts";

export const JEV_INPUT_MODES = ["full", "compact", "paged_full", "summary_plus_detail"] as const;
export const JEV_COMPARISON_MODEL = "typesafe/jev-1.14-20261014";
export type JevInputMode = typeof JEV_INPUT_MODES[number];

export type JevLedgerRow = Readonly<{
  issue: TrialIssue;
  status: "involved" | "waiting" | "resolved" | "covered";
  publicEvidence: readonly QuoteRef[];
  assessed: readonly QuoteRef["id"][];
}>;
export type JevInputCase = Readonly<{
  publicTurns: readonly PublicTurn[];
  task: string;
  ledger: readonly JevLedgerRow[];
}>;
type Stage = "assessment" | "summary" | "final";
type Cursor = Readonly<{ after: string | null; through: string; hasMore: boolean }>;
export type JevModeRequest = Readonly<{ stage: Stage; request: JevChoiceInput; issueIds: readonly string[]; cursor?: Cursor }>;
export type JevModePort = (input: JevModeRequest, model: typeof JEV_COMPARISON_MODEL) =>
  Promise<Readonly<{ answers: unknown; costUsd: number | null }>>;

const rowId = ({ issue }: JevLedgerRow) => issue.id;
const isOpen = ({ status }: JevLedgerRow) => status === "involved" || status === "waiting";
const actions = {
  repair_now: "今の食い違いを修復する。",
  advance: "一つ以上の未決の論点を持ち越し、別の図形や、同じ図形の別の論点へ進む。",
  hold: "今の論点について結論を保留する。",
  consult: "進め方を相手と相談する。",
  practical: "課題を進められる実用上の合意を提案する。",
  unrelated: "今の発話とは関係しない。未決の状態は維持する。",
} as const;
type Assessment = keyof typeof actions;
const routeOptions = {
  ...actions,
  revisit: "以前に扱い、いったん離れた未決の論点に戻って作業する。",
  stay: "対話の現在の作業を継続する。",
};
const { unrelated: _unrelated, ...routes } = routeOptions;
type Route = keyof typeof routes;
function question(instructions: string, criteria: ChoiceQuestion["criteria"]): ChoiceQuestion {
  return { type: "choice", instructions, criteria };
}

function compactRow({ issue, status, publicEvidence }: JevLedgerRow) {
  const departure = [...issue.attempts].reverse().find(attempt => attempt.kind === "carry");
  return {
    id: issue.id, status, point: issue.point, figures: issue.figures,
    lastDeparture: departure ? {
      action: departure.kind, origin: departure.origin.kind, source: issue.id,
      turn: departure.turn, destination: departure.destination,
    } : null,
    publicQuote: publicEvidence.reduce<QuoteRef | null>((latest, quote) => !latest || quote.turn > latest.turn ||
      quote.turn === latest.turn && quote.start > latest.start ? quote : latest, null),
    attemptCount: issue.attempts.length, aiHoldUsed: aiHoldUsed(issue),
  };
}

function assessedGroups(rows: readonly JevLedgerRow[]) {
  const grouped = new Map<string, { quoteIds: QuoteRef["id"][]; issueIds: string[] }>();
  for (const row of rows) {
    const quoteIds = [...new Set(row.assessed)].sort();
    const key = JSON.stringify(quoteIds);
    const group = grouped.get(key) ?? { quoteIds, issueIds: [] };
    group.issueIds.push(rowId(row));
    grouped.set(key, group);
  }
  return [...grouped.values()];
}

function routeQuestions(open: readonly JevLedgerRow[]): JevChoiceInput["questions"] {
  const waiting = open.filter(row => row.status === "waiting");
  const choices = (rows: readonly JevLedgerRow[]) => Object.fromEntries(rows.map(row => [`i_${rowId(row)}`, row.issue.point]));
  const { revisit: _revisit, ...withoutRevisit } = routes;
  return {
    strategy: question("公開対話と論点を見て、この手番の方略を選ぶ。再訪は以前に扱い、離れた論点に戻る場合。", waiting.length ? routes : withoutRevisit),
    ...(open.length && {
      target: question("この手番で処理すべき中心の論点を選ぶ。", { none: "中心の論点なし", ...choices(open) }),
      advance_destination: question("別の作業へ進む場合、候補となる論点を選ぶ。", { none: "台帳内に候補なし", ...choices(open) }),
    }),
    ...(waiting.length && { arrival: question("再訪を選ぶ場合の到着先を選ぶ。", choices(waiting)) }),
  };
}

function buildRequest(input: JevInputCase, rows: readonly JevLedgerRow[], options: {
  stage: Stage;
  view: "full" | "compact" | "summary";
  assess?: boolean;
  routeCandidates?: readonly JevLedgerRow[];
  cursor?: Cursor;
  prior?: unknown;
}): JevModeRequest {
  const { stage, view, assess, routeCandidates, cursor, prior } = options;
  const issues = rows.map(row => {
    if (view === "full") return row;
    if (view === "compact" && row.status === "involved") {
      const { assessed: _assessed, ...details } = row;
      return details;
    }
    return compactRow(row);
  });
  const questions = Object.fromEntries(assess
    ? rows.filter(isOpen).map(row => [`issue_${rowId(row)}`, question(`論点 ${rowId(row)} の今の発話に対する扱いを選ぶ。`, actions)])
    : []);
  if (routeCandidates) Object.assign(questions, routeQuestions(routeCandidates));
  if (cursor && !Object.keys(questions).length) {
    questions.page_receipt = question("このページの論点の記録を受け取りましたか。", { received: "受領した。" });
  }
  return {
    stage, issueIds: rows.map(rowId), ...(cursor && { cursor }),
    request: {
      state: JSON.stringify({
        task: input.task,
        publicTurnFields: ["turn", "speaker", "text"],
        publicTurns: input.publicTurns.map(({ turn, speaker, text }) => [turn, speaker, text]),
        issues,
        ...(view !== "full" && { assessedGroups: assessedGroups(rows) }),
        ...(cursor && { cursor }), ...(prior !== undefined && { prior }),
      }),
      questions,
    },
  };
}

/** Split between rows: every row and all of its evidence stay intact and retain their ledger ID. */
export function buildJevInputPages(input: JevInputCase): JevModeRequest[] {
  const pages: JevModeRequest[] = [];
  const makePage = (rows: readonly JevLedgerRow[], end: number): JevModeRequest => buildRequest(input, rows, {
    stage: "assessment", view: "full", assess: true,
    cursor: { after: pages.at(-1)?.cursor?.through ?? null, through: rowId(rows.at(-1)!), hasMore: end < input.ledger.length },
  });
  for (let start = 0; start < input.ledger.length;) {
    let end = start + 1;
    let page = makePage(input.ledger.slice(start, end), end);
    assertJevLimits(page.request);
    while (end < input.ledger.length) {
      const expanded = makePage(input.ledger.slice(start, end + 1), end + 1);
      if (jevLimitEvent(expanded.request)) break;
      page = expanded;
      end++;
    }
    pages.push(page);
    start = end;
  }
  return pages;
}

const issueFromLabel = (label: string | undefined) => label?.startsWith("i_") ? label.slice(2) : null;

function route(answers: Readonly<Record<string, string>>) {
  const strategy = answers.strategy as Route;
  return {
    strategy,
    target: issueFromLabel(answers.target),
    destination: strategy === "advance" ? issueFromLabel(answers.advance_destination) : null,
    arrival: strategy === "revisit" ? issueFromLabel(answers.arrival) : null,
  };
}

const requestMetrics = (stage: Stage, request: JevChoiceInput) => ({ stage, ...jevRequestSize(request) });

export async function runJevInputMode(input: JevInputCase, mode: JevInputMode, port: JevModePort) {
  const { ledger } = input;
  const open = ledger.filter(isOpen);
  if (new Set(ledger.map(rowId)).size !== ledger.length || ledger.some(row => !/^[A-Za-z0-9_-]{1,122}$/u.test(rowId(row))))
    throw new TypeError("invalid_jev_ledger_ids");
  const turns = new Map(input.publicTurns.map(turn => [turn.turn, turn]));
  if (turns.size !== input.publicTurns.length || ledger.some(row => row.publicEvidence.some(quote => {
    const source = resolvePublicQuote(turns, quote.id);
    return !source || source.speaker !== quote.speaker || source.turn !== quote.turn ||
      source.start !== quote.start || source.end !== quote.end || source.text !== quote.text;
  }))) throw new TypeError("invalid_jev_public_evidence");

  const assessments: Record<string, Assessment> = Object.create(null);
  const seenIssueIds = new Set<string>();
  const presentedQuoteIds = new Set<QuoteRef["id"]>();
  const requests: ReturnType<typeof requestMetrics>[] = [];
  let limitEvent: JevLimitEvent | null = null;
  let error: "invalid_or_failed_response" | null = null;
  let selection: ReturnType<typeof route> | null = null;
  let costUsd: number | null = 0;
  let requestCount = 0;
  const started = performance.now();
  async function send(envelope: JevModeRequest, refine = false) {
    requests.push(requestMetrics(envelope.stage, envelope.request));
    // These diagnostic modes compare exact input projections; participant fallback must not silently change a mode.
    assertJevLimits(envelope.request);
    const state = JSON.parse(envelope.request.state) as { issues: (JevLedgerRow | ReturnType<typeof compactRow>)[] };
    const answers = await selectJevChoices(envelope.request, async request => {
      requestCount++;
      // A failed transport may still have incurred charges.
      let reply: Awaited<ReturnType<JevModePort>>;
      try {
        reply = await port({ ...envelope, request }, JEV_COMPARISON_MODEL);
      } catch (failure) {
        costUsd = null;
        throw failure;
      }
      if (reply.costUsd === null || !Number.isFinite(reply.costUsd) || reply.costUsd < 0) costUsd = null;
      else if (costUsd !== null) costUsd += reply.costUsd;
      return reply.answers;
    });
    for (const row of state.issues) {
      if ("issue" in row) row.publicEvidence.forEach(quote => presentedQuoteIds.add(quote.id));
      else if (row.publicQuote) presentedQuoteIds.add(row.publicQuote.id);
    }
    for (const id of envelope.issueIds) {
      seenIssueIds.add(id);
      if (Object.hasOwn(answers, `issue_${id}`)) {
        if (!refine && Object.hasOwn(assessments, id)) throw new TypeError("duplicate_jev_assessment");
        assessments[id] = answers[`issue_${id}`] as Assessment;
      }
    }
    return answers;
  }

  try {
    if (mode === "full" || mode === "compact") {
      selection = route(await send(buildRequest(input, mode === "full" ? ledger : open, {
        stage: "final", view: mode, assess: true, routeCandidates: open,
      })));
    } else if (mode === "paged_full") {
      for (const page of buildJevInputPages(input)) await send(page);
      if (open.some(row => !Object.hasOwn(assessments, rowId(row)))) throw new TypeError("incomplete_jev_pages");
      selection = route(await send(buildRequest(input, [], {
        stage: "final", view: "full", routeCandidates: open,
        prior: { assessments, candidates: open.map(compactRow) },
      })));
    } else {
      const initialAnswers = await send(buildRequest(input, open, {
        stage: "summary", view: "summary", assess: true, routeCandidates: open,
      }));
      const initial = route(initialAnswers);
      const shortlisted = new Set([initial.target, issueFromLabel(initialAnswers.arrival), issueFromLabel(initialAnswers.advance_destination)]);
      const details = open.filter(row => shortlisted.has(rowId(row)) ||
        assessments[rowId(row)] !== "unrelated");
      selection = route(await send(buildRequest(input, details, {
        stage: "final", view: "full", assess: true, routeCandidates: details, prior: { assessments, initial },
      }), true));
    }
  } catch (failure) {
    if (failure instanceof Error && failure.name === "Stop" && failure.message.startsWith("live_run_stopped:")) throw failure;
    if (failure instanceof JevLimitError) limitEvent = failure.event;
    else error = "invalid_or_failed_response";
  }
  const unassessedIssueIds = open.filter(row => !Object.hasOwn(assessments, rowId(row))).map(rowId);
  return {
    mode, model: JEV_COMPARISON_MODEL, selection, assessments, seenIssueIds: [...seenIssueIds], unassessedIssueIds,
    presentedQuoteIds: [...presentedQuoteIds], requests, requestCount, limitEvent, error,
    limitGuardPassed: !limitEvent,
    stateChars: Math.max(0, limitEvent?.size.stateChars ?? 0, ...requests.map(size => size.stateChars)),
    questions: Math.max(0, limitEvent?.size.questions ?? 0, ...requests.map(size => size.questions)),
    maxChoices: Math.max(0, limitEvent?.size.maxChoices ?? 0, ...requests.map(size => size.maxChoices)),
    latencyMs: performance.now() - started, costUsd,
  };
}
