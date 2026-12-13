import { createExtractionClient } from "../jev-strategy-trial/extraction-client.ts";
import { MAC_CANDIDATE_EXTRACTION_SPEC } from "../jev-strategy-trial/extraction-contract.ts";
import type { ExtractionSpec, ExtractionResult, ExtractionSendResult } from "../jev-strategy-trial/extraction-contract.ts";
import { decodeEnvelope, alignPartition, checkShape } from "../jev-strategy-trial/extraction-partition.ts";
import { createClientExtractionSendOnce, createExtractionRunner } from "../jev-strategy-trial/extraction-runner.ts";
import { buildExtractionMessages } from "../jev-strategy-trial/extraction-prompt.ts";
import { asHumanUnits, asPublishedEvidence } from "../jev-strategy-trial/extraction-adapters.ts";
import { createDiagnosticBudget } from "./v38-extraction-paired.ts";
import { buildC3Messages } from "./v38-speaker-c3.ts";
import { SPEAKER_CASES, SPEAKER_PLAN, scoreSpeakerCase } from "./v38-speaker-c3-fixtures.ts";
import type { Arm, Span } from "./v38-speaker-c3-fixtures.ts";

export const BASE_URL = "https://dialogue-grounding-ai-proxy.kame-website.workers.dev/v1";
export const MODEL = "gpt-6.1-terra";
export const ALLOCATION = Object.freeze({ total: 100, extraction: 20, spentBefore: 0, dialogueReserved: 80 });
const defaults = MAC_CANDIDATE_EXTRACTION_SPEC;
export const FIRST_ONLY: ExtractionSpec = Object.freeze({
  ...defaults,
  limits: Object.freeze({
    local_extraction: Object.freeze({ ...defaults.limits.local_extraction, maxRepairs: 0 as const }),
    ai_extraction: Object.freeze({ ...defaults.limits.ai_extraction }),
  }),
});

type Slot = typeof SPEAKER_PLAN[number];
type AbortCode = "budget" | "model" | "endpoint" | "evidence" | "record" | "unexpected";
type Issued = Slot & { postSeq: number, attempt: 1 };
export type ComparisonPorts = {
  apiKey: string;
  fetch: typeof fetch;
  // Both callbacks are synchronous. Only sent attempts may have a postSeq.
  issue: (value: Issued) => void;
  record: (value: ComparisonRow) => void;
  budget: ReturnType<typeof createDiagnosticBudget>;
};
type Stats = ExtractionResult["stats"];
type RowCore = Slot & {
  speaker: "human" | "ai", control: boolean, targetLength: number,
  started: boolean, completed: boolean, postSeq: number | null, stop: AbortCode | null,
  httpStatus: number | null, modelVerified: boolean | null,
};
export type ComparisonRow = RowCore & {
  result: null | {
    ok: boolean, code: Stats["finalCode"], stage: Stats["finalStage"], elapsedMs: number,
    tokensIn: number | null, tokensOut: number | null, finish: string | null, refusal: string | null,
    gapCount: number | null, gapUnits: number | null, totalMs: number,
    rawJsonOk: boolean | null, syntaxCode: string | null, fenceStripped: boolean | null,
    strictLocalOk: boolean | null, overflowDeclared: boolean | null, contextOnlyCopy: boolean | null,
    spans: Span[], fallback: "fallback_whole" | "unassessed" | null, score: ReturnType<typeof scoreSpeakerCase>,
  },
};

function aggregate(arm: Arm, rows: ComparisonRow[]) {
  const scheduled = rows.filter(r => r.arm === arm);
  const done = scheduled.flatMap(r => r.result ? [{ ...r.result, control: r.control }] : []);
  const total = (get: (entry: typeof done[number]) => number) => done.reduce((n, r) => n + get(r), 0);
  return {
    arm, scheduled: scheduled.length, completed: done.length, missing: scheduled.length - done.length,
    posts: scheduled.filter(r => r.postSeq !== null).length,
    accepted: total(r => +r.ok), exactCopy: total(r => +(r.score.exactCopy === true)),
    overflow: total(r => +(r.overflowDeclared === true)), exactMatch: total(r => +r.score.exactMatch),
    fixed: total(r => r.score.fixed), expectedObserved: total(r => r.score.expected), planned: 20,
    canonical: total(r => r.score.canonical), unmatched: total(r => r.score.unmatched),
    controls: total(r => r.control ? r.score.canonical : 0), evidence: total(r => r.score.fullPoints),
    separated: total(r => r.score.separated), cutsObserved: total(r => r.score.actionCuts),
    over: total(r => r.score.over ?? 0), under: total(r => r.score.under ?? 0),
    covered: total(r => r.score.covered), lost: total(r => r.score.missing),
    tokensIn: total(r => r.tokensIn ?? 0), tokensOut: total(r => r.tokensOut ?? 0),
    unknownUsage: total(r => +(r.tokensIn === null || r.tokensOut === null)),
  };
}

// No default sender, file system, environment, Jev or dialogue entry point here.
export async function runSpeakerComparison(ports: ComparisonPorts) {
  const { budget } = ports;
  const rows: ComparisonRow[] = [];
  let stop: AbortCode | null = null;
  let posted = 0;
  function abort(code: AbortCode): never {
    stop ??= code;
    throw Error("diagnostic_abort");
  }
  if (budget.posts !== ALLOCATION.spentBefore || budget.stopped || SPEAKER_PLAN.length !== ALLOCATION.extraction) {
    abort("budget");
  }
  for (const slot of SPEAKER_PLAN) {
    const item = SPEAKER_CASES.find(row => row.id === slot.id)!;
    const row: ComparisonRow = {
      ...slot, speaker: item.target.speaker, control: item.control, targetLength: item.target.text.length,
      started: !stop, completed: false, stop, postSeq: null, httpStatus: null, modelVerified: null, result: null,
    };
    rows.push(row);
    if (stop) continue;
    const pending: Promise<unknown>[] = [];
    try {
      const input = { target: item.target, prefix: item.prefix };
      const build = slot.arm === "C" ? buildExtractionMessages : buildC3Messages;
      const expected = build(input, FIRST_ONLY);
      if (!expected.ok) abort("evidence");
      const body = JSON.stringify({ purpose: "visual_observation", messages: expected.messages });
      const client = createExtractionClient({
        baseUrl: BASE_URL, apiKey: ports.apiKey, purpose: "visual_observation", timeoutMs: 85_000,
      }, (url, init) => {
        if (String(url) !== BASE_URL + "/chat/completions" || init?.method !== "POST" ||
            init.redirect !== "error" || init.body !== body) abort("endpoint");
        if (stop || row.postSeq !== null || budget.stopped || posted >= ALLOCATION.extraction) abort("budget");
        try { budget.post(); } catch { abort("budget"); }
        const postSeq = posted + 1;
        try { ports.issue({ ...slot, postSeq, attempt: 1 }); } catch { abort("record"); }
        row.postSeq = ++posted;
        const issued = ports.fetch(url, init).then(response => {
          row.httpStatus = response.status;
          return response;
        });
        pending.push(issued);
        return issued;
      });
      const send = createClientExtractionSendOnce(client, { expectedModel: MODEL });
      let overflowDeclared: boolean | null = null;
      const run = createExtractionRunner({ build, now: () => performance.now(), align: alignPartition, shape: checkShape,
        decode(raw, mode) {
          const value = decodeEnvelope(raw, mode);
          if (value.ok) {
            const o = value.value;
            overflowDeclared = !!o && typeof o === "object" && !Array.isArray(o) &&
              Object.keys(o).length === 2 && "overflow" in o && o.overflow === true &&
              "units" in o && Array.isArray(o.units) && o.units.length === 0;
          }
          return value;
        },
      });
      const extraction = await run(input, FIRST_ONLY, async (messages, options) => {
        const result: ExtractionSendResult = await send(messages, options);
        if (result.kind === "model_mismatch") { row.modelVerified = false; abort("model"); }
        if (result.kind === "ok") row.modelVerified = true;
        if (result.httpStatus === 401 || result.httpStatus === 403 || result.httpStatus === 404) abort("endpoint");
        return result;
      });
      // A budget exception may have become network/postCount=1 inside completeOnce.
      // Never publish a fallback or an attempt based on that receipt alone.
      if (stop || budget.stopped) abort("budget");
      const { stats } = extraction;
      const a = stats.attempts[0];
      if (row.postSeq === null || row.postSeq !== budget.posts || stats.attempts.length !== 1 ||
          a?.attempt !== 1 || stats.repairAttempted || a.postCount !== 1) abort("evidence");
      const spans = extraction.ok ? extraction.quotes.map(q => [q.start, q.end] as const) : [];
      const fallback = item.target.speaker === "human"
        ? asHumanUnits(item.target, extraction)[0]?.source === "fallback_whole" ? "fallback_whole" : null
        : asPublishedEvidence("event-" + item.target.turn, extraction).status === "unassessed" ? "unassessed" : null;
      if (extraction.ok === !!fallback) abort("evidence");
      row.result = {
        ok: extraction.ok, code: stats.finalCode, stage: stats.finalStage, elapsedMs: Math.round(stats.totalMs),
        tokensIn: a.usage.inputTokens, tokensOut: a.usage.outputTokens, finish: a.finishReason, refusal: a.refusal,
        gapCount: a.gapCount, gapUnits: a.gapUnits, totalMs: Math.round(stats.totalMs),
        rawJsonOk: a.rawJsonOk, syntaxCode: a.syntaxCode, fenceStripped: a.fenceStripped,
        strictLocalOk: a.strictLocalOk, overflowDeclared, contextOnlyCopy: a.contextOnlyCopy,
        spans, fallback, score: scoreSpeakerCase(item, spans),
      };
      row.completed = true;
    } catch {
      stop ??= "unexpected";
      row.stop = stop;
    } finally {
      await Promise.allSettled(pending);
    }
    try { ports.record(row); } catch { stop ??= "record"; }
  }
  const pairs = SPEAKER_CASES.map(item => {
    const [a, b] = rows.filter(row => row.id === item.id);
    return { id: item.id, complete: a.completed && b.completed };
  });
  return { ...ALLOCATION, posts: posted, stop, paired: pairs.filter(p => p.complete).length,
    arms: [aggregate("C", rows), aggregate("C3", rows)], rows };
}
