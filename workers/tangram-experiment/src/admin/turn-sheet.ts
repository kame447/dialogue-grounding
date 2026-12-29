import { V39_PARTICIPANT_PROFILE } from "../../../../dialogue-model/runtime/jev-strategy-trial/v39-contract.ts";
import { V40_PARTICIPANT_PROFILE, V42_PARTICIPANT_PROFILE, V43_PARTICIPANT_PROFILE,
  V40_RUNTIME_VERSION, V42_RUNTIME_VERSION, V43_RUNTIME_VERSION } from "../../../../dialogue-model/runtime/jev-strategy-trial/visual-contract.ts";
import type { LatencySummary } from "./latency.ts";
import { isV36FamilyRuntimeVersion, V36_RUNTIME_VERSION, V36_STATE_VERSION } from "../../../../dialogue-model/runtime/jev-strategy-trial/contract.ts";
import { V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION, V27_RUNTIME_VERSION, V27_STATE_VERSION, V26_RUNTIME_VERSION,
  V26_STATE_VERSION, V28_RUNTIME_VERSION, V28_STATE_VERSION, V29_RUNTIME_VERSION, V30_RUNTIME_VERSION } from "../../../../dialogue-model/runtime/v26/contract.ts";

type Data = Record<string, any>;
type Entry = { label: string; value: Data };
type EventRow = { event: Data; entries: Entry[]; responseTo: number | null; responseMs: number | null };
const obj = (value: unknown): value is Data => !!value && typeof value === "object" && !Array.isArray(value);
const records = (value: unknown): Data[] => Array.isArray(value) ? value.filter(obj) : [];
const number = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const isV26Trace = (value: Data | undefined): boolean => value?.version === V26_RUNTIME_VERSION ||
  value?.version === V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION || value?.version === V27_RUNTIME_VERSION ||
  value?.version === V28_RUNTIME_VERSION || value?.version === V29_RUNTIME_VERSION || value?.version === V30_RUNTIME_VERSION;
const isV36Trace = (value: Data): boolean => isV36FamilyRuntimeVersion(value.version) ||
  value.version === V40_RUNTIME_VERSION || value.version === V42_RUNTIME_VERSION || value.version === V43_RUNTIME_VERSION;
const stagedProfile = (profile: unknown) => profile === V42_PARTICIPANT_PROFILE || profile === V43_PARTICIPANT_PROFILE;
function v26PrivateState(record: Data): Data | undefined {
  const state = record.queueState?.privateState;
  return obj(state) && (state.schemaVersion === V26_STATE_VERSION || state.schemaVersion === V27_STATE_VERSION ||
    state.schemaVersion === V28_STATE_VERSION) ? state : undefined;
}

/** Turn index is the triggering HUMAN seq, not the AI reply seq or requestSeq.
 * Requests and provider receipts are associated through the recorded attempt identity.
 * Missing/contradictory identities remain unlinked; never join by array position. */
export function buildTurnSheet(r: Data, latency: LatencySummary) {
  const rows: EventRow[] = records(r.events).map(event => ({ event, entries: [], responseTo: null, responseMs: null }));
  const unmatched: Entry[] = [];
  // Ambiguous identifiers remain unlinked, just as in the old unique scan.
  const seqRows = new Map<number, EventRow | undefined>(), idRows = new Map<string, EventRow | undefined>();
  for (const row of rows) {
    const { seq, id } = row.event;
    if (number(seq)) seqRows.set(seq, seqRows.has(seq) ? undefined : row);
    if (typeof id === "string" && id) idRows.set(id, idRows.has(id) ? undefined : row);
  }
  const bySeq = (seq: unknown) => number(seq) ? seqRows.get(seq) : undefined;
  const byId = (id: unknown) => typeof id === "string" && id ? idRows.get(id) : undefined;
  const humanFor = (value: Data) => {
    const byTurn = bySeq(value.turnIndex);
    const row = value.lastEventId == null ? byTurn : byId(value.lastEventId);
    if (row?.event.speaker !== "human" || (value.turnIndex != null && byTurn !== row)) return undefined;
    return row;
  };
  const requestRows = new Map<number, Set<EventRow | undefined>>();
  const register = (id: unknown, row: EventRow | undefined) => {
    if (!number(id)) return;
    const set = requestRows.get(id) ?? new Set<EventRow | undefined>();
    set.add(row); requestRows.set(id, set);
  };
  const requestRow = (id: unknown) => {
    const set = number(id) ? requestRows.get(id) : undefined;
    return set?.size === 1 ? [...set][0] : undefined;
  };
  const add = (row: EventRow | undefined, label: string, value: Data) => {
    (row?.entries ?? unmatched).push({ label, value });
  };
  const timings = records(r.turnTimings);
  const traceLabel = r.options?.participantDialogueProfile === V40_PARTICIPANT_PROFILE || stagedProfile(r.options?.participantDialogueProfile) ? "画像を使う判断" : "Jev処理";
  const sourceEntries = [["judgments", "確定判断"], ["attempts", "実行試行"], ["jevTraces", traceLabel], ["groundingShadow", "影判定"]] as const;
  const privateState = r.queueState?.privateState;
  const inFlight = privateState?.schemaVersion === V36_STATE_VERSION ? privateState.inFlightTurn : null;
  const judgmentSource = r.judgments ?? (privateState?.schemaVersion === V36_STATE_VERSION ? privateState.judgments : v26PrivateState(r)?.judgments);
  const valuesFor = (key: typeof sourceEntries[number][0]) => records(key === "judgments" ? judgmentSource : r[key]);
  const attemptId = (value: Data) => value.attemptNumber ?? value.jevTurn?.attemptNumber;
  const groupAttempts = (values: unknown) => {
    const grouped = new Map<number, Data[]>();
    for (const value of records(values)) {
      const id = attemptId(value);
      if (!number(id)) continue;
      const bucket = grouped.get(id) ?? [];
      bucket.push(value); grouped.set(id, bucket);
    }
    return grouped;
  };
  const tracesByAttempt = groupAttempts(r.jevTraces), judgmentsByAttempt = groupAttempts(judgmentSource);
  for (const value of timings) register(value.requestSeq, humanFor(value));
  for (const [key] of sourceEntries) for (const value of valuesFor(key)) register(attemptId(value), humanFor(value));

  // A published reply must be associated with a unique, returned request.
  // Do not move a failed/superseded attempt or a contradictory publication to another utterance.
  const replies = new Map<number, Set<EventRow>>();
  for (const turn of latency.turns) {
    const ai = bySeq(turn.aiSeq), human = requestRow(turn.requestSeq);
    if (ai?.event.speaker !== "ai") continue;
    ai.responseMs = turn.fromTriggerMs;
    if (!human || !number(human.event.seq) || human.event.seq >= ai.event.seq || !number(turn.requestSeq)) continue;
    const traces = tracesByAttempt.get(turn.requestSeq) ?? [];
    const judgments = judgmentsByAttempt.get(turn.requestSeq) ?? [];
    if (traces.some(t => t.status !== "committed" || typeof t.publicSpeech === "string" && t.publicSpeech !== ai.event.text ||
        isV26Trace(t) && t.aiTurn !== ai.event.seq ||
        number(t.aiPublic?.pending?.aiSeq) && t.aiPublic.pending.aiSeq !== ai.event.seq) ||
        judgments.some(j => j.status !== "committed" || number(j.aiPublic?.aiSeq) && j.aiPublic.aiSeq !== ai.event.seq)) continue;
    const set = replies.get(turn.requestSeq) ?? new Set<EventRow>();
    set.add(ai); replies.set(turn.requestSeq, set);
  }
  const replyFor = (id: unknown) => {
    const set = number(id) ? replies.get(id) : undefined;
    return set?.size === 1 ? [...set][0] : undefined;
  };
  for (const [id] of replies) {
    const ai = replyFor(id), human = requestRow(id);
    if (ai && human) ai.responseTo = human.event.seq;
  }
  for (const value of timings) add(replyFor(value.requestSeq) ?? humanFor(value), "実行時刻", value);
  for (const [key, label] of sourceEntries) {
    for (const value of valuesFor(key)) {
      const human = humanFor(value), reply = replyFor(attemptId(value));
      if (key === "jevTraces") {
        if (isV36Trace(value)) {
          add(reply ?? human, reply ? traceLabel : "AI応答試行（未公開・対応未確定）", value);
          continue;
        }
        const { local, humanReferent, aiPublic, ...action } = value;
        const identity = { turnIndex: value.turnIndex, lastEventId: value.lastEventId, attemptNumber: value.attemptNumber, status: value.status };
        add(human, "人間発話の解釈", isV26Trace(value) ? {
          ...identity, version: value.version, local, humanReferent: value.prestage?.referent,
          signals: value.prestage?.signals, uptake: value.uptake, reobservationNeed: value.reobservationNeed,
          reobservation: value.reobservation, reobserved: value.reobserved,
        } : { ...identity, local, humanReferent });
        // The application recorded during this turn concerns the previous AI utterance.
        const application = aiPublic?.application;
        const previousAi = bySeq(application?.aiSeq);
        if (obj(application) && number(application.aiSeq)) {
          if (value.status !== "committed") add(human, "前のAI発話のメモリ反映試行（未確定）", { ...identity, application });
          else add(previousAi?.event.speaker === "ai" && human && previousAi.event.seq < human.event.seq ? previousAi : undefined,
            "AI発話のメモリ反映", { ...application, appliedAtTurn: human?.event.seq });
        }
        const { application: _previousApplication, ...aiAnalysis } = obj(aiPublic) ? aiPublic : {};
        add(reply ?? human, reply ? traceLabel : "AI応答試行（未公開・対応未確定）", { ...action, ...(aiPublic ? { aiPublic: aiAnalysis } : {}) });
      } else if (key === "judgments" || key === "attempts") {
        add(reply ?? human, label, value);
      } else add(human, label, value);
    }
  }
  if (inFlight?.fault && !records(r.jevTraces).some(trace => isV36Trace(trace) &&
      trace.lastEventId === inFlight.humanEventId && trace.attemptNumber === r.queueState?.requestSeq && trace.recoveryKind === inFlight.fault.kind)) {
    const fault = inFlight.fault;
    const version = r.options?.runtimeVersion;
    add(byId(inFlight.humanEventId), "AI応答試行（未公開・対応未確定）", { version: isV36FamilyRuntimeVersion(version) ? version : V36_RUNTIME_VERSION,
      attemptNumber: r.queueState?.requestSeq, status: "error", recoveryKind: fault.kind, recoveryStage: fault.stage,
      errorCode: fault.code, requestHash: fault.requestHash, limitEvent: { exceeded: fault.exceeded, choiceFields: fault.choiceFields },
      recoveryAttempts: fault.attempts });
  }
  // The production usage ledger aggregates POSTs by phase and is not a per-turn
  // call list. Only real recorded per-turn evidence is shown here.
  const humanPhases = new Set(["local_extraction", "local_classification", "local", "human_referent"]);
  const callRow = (id: unknown, phase: unknown) => humanPhases.has(String(phase)) ? requestRow(id) : replyFor(id) ?? requestRow(id);
  for (const value of records(r.requests)) add(callRow(value.requestSeq, value.kind), "外部要求", value);
  for (const value of records(r.jevLedger?.sends)) add(callRow(value.turn, value.phase), "API送信記録", value);
  for (const value of records(r.deferredAiExtractionTimings)) {
    const ai = byId(value.eventId);
    add(ai?.event.speaker === "ai" && replyFor(value.requestSeq) === ai ? ai : undefined, "AI発話後の分類時間", value);
  }
  // New records have {status, records}; the old array representation is still readable.
  for (const value of records(Array.isArray(r.aiPublicSettlement) ? r.aiPublicSettlement : r.aiPublicSettlement?.records)) {
    const ai = bySeq(value.aiSeq);
    add(ai?.event.speaker === "ai" && value.status !== "unpublished" &&
      replyFor(value.attemptNumber) === ai && requestRow(value.attemptNumber) === humanFor(value) ? ai : undefined, "AI発話の検証", value);
  }
  if (obj(r.aiPublicSettlement) && r.aiPublicSettlement.status === "error") add(undefined, "AI発話の検証", r.aiPublicSettlement);
  return { rows, unmatched };
}

type Format = { escape: (value: unknown) => string; time: (value: unknown) => string };
const scalar = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value) : "";
const values = (items: unknown[]) => items.map(scalar).filter(Boolean).join(" / ");
const scoreText = (scores: unknown) => obj(scores) ? Object.entries(scores)
  .filter(([,v]) => typeof v === "number" && Number.isFinite(v))
  .sort((a,b) => b[1] - a[1]).slice(0, 3).map(([k,v]) => k + ": " + Number(v.toFixed(3))).join(" / ") : "";
const targetText = (v: unknown) => obj(v) ? v.kind === "single" ? scalar(v.figureId) : v.kind === "multiple" && Array.isArray(v.figureIds) ? v.figureIds.map(scalar).join(", ") : scalar(v.kind) : scalar(v);

type Line = (label: string, value: unknown) => string;
const list = (value: unknown) => Array.isArray(value) ? value.map(scalar).filter(Boolean).join(", ") : "";
const evidenceTurns = (evidence: unknown) => list([...new Set(records(evidence).map(quote => quote.turn).filter(number))]);
const destinationText = (destination: Data | null | undefined) => values([destination?.kind, destination?.figureId, destination?.issueId, destination?.issuePoint]);

function renderV26Prestage(t: Data, line: Line) {
  const { uptake, signals, reobservationNeed: need, reobservation, reobserved } = t;
  return line("再解釈", uptake?.status) + records(uptake?.updates).map(update => line("見立ての更新",
    values([update.figureId, update.relation, update.noun, update.description, update.triggerTurn]))).join("") +
    records(uptake?.undecidable).map(item => line("再解釈で未確定", values([item.figureId, item.point]))).join("") +
    records(signals).map(signal => line("人間発話の信号", values([signal.turn, signal.signal ?? signal.status]))).join("") +
    line("再観察の要否", values([need?.status, need?.needed === true ? "必要" : need?.status === "ok" ? "不要" : "", need?.figureId, need?.point])) +
    line("再観察", reobservation?.status) + records(reobserved?.figures).map(figure => line("再観察の結果",
      values([figure.figureId, list(figure.supports), list(figure.contradicts), list(figure.unknown)]))).join("");
}

function humanRequestText(request: unknown): string {
  if (request === null) return "なし";
  if (!obj(request) || !number(request.turn)) return "";
  const kind = request.kind === "hold" ? "保留" : request.kind === "move_on" ? "移行" : "";
  return kind ? `${kind}（手番 ${request.turn}）` : "";
}

/** Role history: the private naming declaration when it is not a recorded proposal. */
function privateProposalText(record: Data | undefined): string {
  const proposal = record?.proposal;
  return proposal === "none" ? "なし" : proposal === "missing" ? "欠落（記録しない）" : proposal === "malformed" ? "形式の崩れ（記録しない）" : "";
}

function renderV28Diagnostics(t: Data, line: Line) {
  return records(t.namingGate).filter(move => move.result === "dropped").map(move => line("命名判断の除外",
    values([move.figureId, move.move, number(move.evidenceTurn) ? `根拠の手番 ${move.evidenceTurn}` : "", move.reason]))).join("") +
    (Array.isArray(t.unresolvedClaims) ? line("未確定の分類", `${records(t.unresolvedClaims).length}件`) : "") +
    records(t.plan?.parentCoverage).map(({ issueId, decision }) => line("上位課題の判断",
      values([issueId, decision === "covered" ? "追及不要" : decision === "keep" ? "維持" : ""]))).join("");
}

function renderV26Decision(t: Data, line: Line, unpublished: boolean) {
  const { plan, planEvidence, intervention, generation } = t;
  const unifiedJudgment = t.version === V28_RUNTIME_VERSION || t.version === V29_RUNTIME_VERSION || t.version === V30_RUNTIME_VERSION;
  const issueScoped = t.version === V26_ISSUE_INDEPENDENCE_RUNTIME_VERSION || t.version === V27_RUNTIME_VERSION || unifiedJudgment;
  const leader = plan?.humanLead === "close" ? "人間" : plan?.close === true ? "AI" : "";
  return '<div class="turn-block">' + (unpublished ? line("AI応答試行", t.status) : "") + line("試行", t.attemptNumber) +
    records(t.troubles).map(candidate => line("トラブル源の候補", values([candidate.id, candidate.kind, candidate.point,
      list(candidate.figures), evidenceTurns(candidate.evidence)]))).join("") +
    line("Jevの計画", planEvidence?.status) + records(plan?.troubles).map(item => line("計画した扱い",
      values([item.source, item.handling, item.ifRefused])) +
      (issueScoped ? line("人の求め", humanRequestText(item.humanRequest)) : "")).join("") +
    line("計画の行き先", destinationText(plan?.destination)) + line("計画した再訪", plan?.revisitIssueId) +
    line(issueScoped ? "人間の主導（手番の判断・保留と移行は記録のみ）" : "人間の主導", plan?.humanLead) +
    line("計画の調整", list(planEvidence?.resolutions)) +
    records(intervention?.replaced).map(item => line("方略介入・置き換え", values([item.source, item.from, item.to]))).join("") +
    line("方略介入・人の主導で維持", list(intervention?.humanLedKept)) +
    line("方略介入・行き先", intervention?.destinationDropped === true ? "取り消し" : "") +
    records(t.executed).map(item => line("実行した扱い", values([item.source, item.handling, list(item.figures),
      item.humanLed === true ? "人間が主導" : "", item.name, destinationText(item.destination)]))).join("") +
    records(plan?.naming).map(move => line("命名の判断", values([move.figureId, move.move, move.name, move.mode, move.evidenceTurn]))).join("") +
    (unifiedJudgment ? renderV28Diagnostics(t, line) : "") +
    (obj(generation?.proposedName) ? line("生成の名前の提案", values([generation.proposedName.figure, generation.proposedName.name,
      generation.proposalRecorded ? "記録済み" : "記録なし"])) : "") +
    line("命名の申告", privateProposalText(generation?.privateRecord)) +
    line("伝えた見立ての申告", list(generation?.privateRecord?.construalLabels)) +
    line("履歴の退避（公開発話の数）", number(generation?.foldedTurns) && generation.foldedTurns > 0 ? generation.foldedTurns : "") +
    line(unpublished ? "終了の相談（計画）" : "終了の相談", leader) + '</div>';
}

const V26_STAGE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  local: "局所処理", uptake: "再解釈", prestage: "前段のJev判断", reobservation: "再観察", plan: "計画", generation: "生成", total: "合計",
});
const V36_STAGE_LABELS: Readonly<Record<string, string>> = {
  semanticUnits: "意味単位抽出", prestage: "前段のJev判断", plan: "計画", planDetails: "計画詳細", generation: "生成", total: "合計",
};
// A–C share one timer. B and C are measured within it when called. The Jev plan stages return immediately.
const V42_STAGE_LABELS = {
  visualDecision: "段階型の判断", visualEvaluation: "うち進展評価", visualSelection: "うち方略選択",
  generation: "条件介入・発話生成", total: "合計",
};

function renderV36Decision(trace: Data, line: Line, staged: boolean) {
  const destination = trace.destination;
  const visual = trace.research?.visualDecision;
  const recovery = trace.recoveryKind === "transient_fault" ? "一過性障害" : trace.recoveryKind === "limit_paused" ? "上限待機" :
    trace.recoveryKind === "deterministic_fault" ? "決定的失敗" :
      trace.recoveryKind === "transient_exhausted" ? "一過性障害・自動再試行上限到達" : "";
  const stages: Record<string, string> = staged
    ? { prestage: V42_STAGE_LABELS.visualDecision, generation: V42_STAGE_LABELS.generation }
    : { extract_units: "意味単位抽出", triage: "論点の振り分け", prestage: "前段のJev判断", plan: "計画",
    plan_details: "計画詳細", generation: "生成" };
  const eliminated = obj(trace.pagedEliminatedLabels) ? Object.values(trace.pagedEliminatedLabels).reduce<number>((count, labels) =>
    count + (Array.isArray(labels) ? labels.length : 0), 0) : null;
  return '<div class="turn-block">' + line("試行", trace.attemptNumber) + line("状態", trace.status) +
    line("障害種別", recovery) + line("障害の段階", stages[trace.recoveryStage]) + line("エラーコード", trace.errorCode) +
    line("自動再試行上限までの試行回数", trace.recoveryAttempts) +
    line("上限超過軸", list(trace.limitEvent?.exceeded)) + line("上限超過の設問", list(trace.limitEvent?.choiceFields)) +
    line("保護中・移行先外の待機論点", list(records(trace.excludedWaitingIssues).map(issue => issue.id))) +
    line("勝ち抜き落選件数", eliminated) + line("要約での最終比較", trace.summaryFinalistComparison === true ? "実施" : "") +
    line("進行判断", trace.root) + line("移る先", values([destination?.kind, destination?.issueId ?? destination?.topicId ?? destination?.figureId])) +
    records(trace.planIssues).map(issue => line("論点の扱い", values([issue.id, issue.action, issue.origin]))).join("") +
    records(trace.naming).map(name => line("命名判断", values([name.figureId, name.kind, name.mode]))).join("") +
    line("発話上の命名提案", values([trace.proposalStatus, trace.nameProposal?.name])) +
    line("計画入力方式", trace.planInputMode) + line("計画ページ数", trace.planPageCount) +
    line("待機論点数", trace.waitingIssueCount) +
    line("再訪機会", typeof trace.revisitOpportunity === "boolean" ? trace.revisitOpportunity ? "あり" : "なし" : "") +
    (visual ? line("画像を使う判断", visual.status) + line("入力削減", visual.inputBudget?.mode) +
      line("入力文字数", typeof visual.inputBudget?.sentChars === "number" ? `${visual.inputBudget.sentChars} / ${visual.inputBudget.originalChars}` : "") +
      line("判断の不足", visual.fallbackReason) + records(visual.gaps).map(gap => staged
        ? line(gap.gap === "undetermined" ? "判断が未確定" : "認識のずれ", gap.discrepancy)
        : line("認識のずれ", values([gap.kind, gap.point]))).join("") :
      line("公開後の抽出", trace.extractionStatus)) + '</div>';
}

export function renderTurnSheet(record: Data, latency: LatencySummary, {escape, time}: Format): string {
  const { rows, unmatched } = buildTurnSheet(record, latency);
  const v26State = v26PrivateState(record);
  // The shared engine writes v38 to trace.version. Failed attempts may lack visualRuntimeVersion.
  const profile = record.options?.participantDialogueProfile;
  const staged = stagedProfile(profile);
  const version = profile === V43_PARTICIPANT_PROFILE ? "v43" : profile === V42_PARTICIPANT_PROFILE ? "v42" :
    profile === V40_PARTICIPANT_PROFILE ? "v40" : profile === V39_PARTICIPANT_PROFILE ? "v39" : "";
  const stageLabels = staged ? V42_STAGE_LABELS : V36_STAGE_LABELS;
  const line = (label: string, value: unknown) => scalar(value) ? '<div><span class="muted">' + escape(label) + '：</span>' + escape(value) + '</div>' : "";
  const empty = '<span class="muted">—</span>';
  const details = (entries: Entry[]) => entries.map(({label,value}) => '<details class="turn-entry"><summary>' +
    escape([label, number(value.attemptNumber ?? value.requestSeq ?? value.jevTurn?.attemptNumber) ? '#' + (value.attemptNumber ?? value.requestSeq ?? value.jevTurn?.attemptNumber) : "", scalar(value.status ?? value.outcome ?? value.kind ?? value.phase)].filter(Boolean).join(" · ")) +
    '</summary><pre>' + escape(JSON.stringify(value, null, 2)) + '</pre></details>').join("");
  const render = (row: EventRow, index: number) => {
    const e = row.event;
    const traces = row.entries.filter(x => x.label === "Jev処理" || x.label === "画像を使う判断" || x.label === "AI応答試行（未公開・対応未確定）").map(x => x.value);
    const interpretations = row.entries.filter(x => x.label === "人間発話の解釈").map(x => x.value);
    const aiAnalysis = traces.flatMap(t => obj(t.aiPublic) ? [t.aiPublic] : []);
    const applications = row.entries.filter(x => x.label === "AI発話のメモリ反映" || x.label === "AI発話の検証").map(x => x.value);
    const postTimings = row.entries.filter(x => x.label === "AI発話後の分類時間").map(x => x.value);
    const judgments = row.entries.filter(x => x.label === "確定判断").map(x => x.value);
    const attempts = row.entries.filter(x => x.label === "実行試行").map(x => x.value)
      .filter(a => !traces.some(t => number(t.attemptNumber) && t.attemptNumber === a.attemptNumber));
    const shadows = row.entries.filter(x => x.label === "影判定").map(x => x.value);
    const humanCandidate = interpretations.map(t => line("試行", t.attemptNumber) +
      line("人間の参照先（上位3・未校正）", scoreText(t.humanReferent?.scores) || t.humanReferent?.status) +
      (isV26Trace(t) ? renderV26Prestage(t, line) : "")).join("");
    const candidate = humanCandidate || traces.map(t => {
      if (isV26Trace(t) || v26State) return "";
      const d = records(t.decisions).at(-1);
      return line("試行", t.attemptNumber) +
        line("選択対象", targetText(d?.target)) + line("実行対象", targetText(t.executed?.target ?? t.finalAction?.targetSlot)) +
        line("再観察", Array.isArray(t.reobservations) ? t.reobservations.length + "回" : "");
    }).join("") || judgments.map(j => v26State || isV26Trace(j.jevTurn) ? "" :
      line("対象", targetText(j.jevTurn?.executed?.target ?? j.jevTurn?.decision?.target ?? j.judgment?.targetSlot))).join("") ||
      (v26State ? "" : attempts.map(a => line("試行対象", a.judgment?.targetSlot)).join(""));
    const humanClassification = interpretations.flatMap(t => isV26Trace(t) ? records(t.local?.research) : [t.local]).map(local => {
      const segments = records(local?.extractor?.segments);
      return line("発話分類", local?.classifier?.status ?? local?.localStatus) + records(local?.classifier?.verdicts).map(v => {
        const segment = segments.find(s => s.segmentId === v.segmentId);
        return line("機能", values([segment?.quote, v.act, segment?.aspect]));
      }).join("");
    }).join("");
    const aiClassification = aiAnalysis.map(a => {
      const pending = a.pending;
      const stage = a.stages?.ai_function;
      return line("公開発話の分類", pending?.status ?? (stage?.status === "not_called" ? "未実行" : stage?.status)) +
        records(stage?.choices).map(v => line("機能", values([v.segmentId, v.act]))).join("") +
        records(pending?.candidates).map(v => line("公開発話の論点", values([v.quote, v.act, v.aspect]))).join("");
    }).join("");
    const decision = (traces.map(t => {
      if (isV36Trace(t)) return renderV36Decision(t, line, staged);
      if (isV26Trace(t)) return renderV26Decision(t, line, e.speaker === "human");
      if (v26State) return "";
      const publication = t.generatedPublication;
      const finalIntervention = publication?.recovery?.intervention ?? t.intervention;
      const handling = finalIntervention?.schemaVersion === "jev_intervention_v2" ? finalIntervention.handling : null;
      const executed = handling && publication?.continuation ? null : publication?.recovery?.executed ?? t.executed;
      const purpose = executed?.visualPurpose;
      const features = records(publication?.visualFeatures?.sources);
      const issue = executed?.issue;
      const destination = executed?.destination;
      const close = publication?.close;
      const extraRows = handling ? records(finalIntervention.extras) : [];
      return '<div class="turn-block">' + (e.speaker === "human" ? line("AI応答試行", t.status) : "") + line("試行", t.attemptNumber) + line("選択", values(records(t.decisions).map(d => d.action))) +
        line("方略介入", values([t.intervention?.disposition, t.intervention?.reasonCode])) +
        (handling ? line("論点の扱い", values([handling.class, handling.via, handling.initiator])) +
          line("採否の根拠", values([finalIntervention.disposition, finalIntervention.reasonCode, handling.anchor?.kind,
            handling.anchor?.turn ?? handling.anchor?.sourceTurn])) +
          line("判断の表明の状況", handling.commitmentState) +
          line("仮定の代替", handling.alternative) +
          line("実行した論点", values([issue?.kind, issue?.sourceTurn])) +
          line("移る先", values([destination?.kind, destination?.figureId, destination?.issue?.kind, destination?.issue?.sourceTurn])) : "") +
        (close ? line("終了の相談", values([close.initiator, close.unresolved ? "未解決あり" : "未解決なし"])) : "") +
        extraRows.map(extra => line("追加の扱い", values([extra.original?.action, targetText(extra.original?.target), extra.reasonCode,
          extra.executed?.action, extra.original?.issue?.sourceTurn ?? extra.original?.visualPurpose?.sourceTurn]))).join("") +
        (t.status === "committed" ? records(publication?.parts).map(part => line("公開文の範囲", values([part.item, part.start, part.end]))).join("") : "") +
        line("実行", handling ? t.finalAction?.action : t.executed?.action ?? t.finalAction?.action) + line("実行名", t.executed ? t.executed.name : t.finalAction ? t.finalAction.candidateName : null) +
        line("実行特徴", t.executed ? t.executed.feature : t.finalAction ? t.finalAction.discriminatingFeature : null) +
        line("判断の目的", values([purpose?.kind, purpose?.sourceTurn ? "発話 " + purpose.sourceTurn : null])) +
        (t.status === "committed" ? features.map(feature => line("公開した特徴・観察の出所",
          values([feature.quote, feature.source?.figureId, Array.isArray(feature.source?.path) ? feature.source.path.join(" / ") : null]))).join("") : "") +
        line("修復見込み", values([t.repairProspect?.prospect, t.repairProspect?.basis])) + '</div>';
    }).join("") || judgments.map(j => v26State || isV26Trace(j.jevTurn) ? renderV26Decision({ ...j.jevTurn, status: j.status }, line, e.speaker === "human") :
      line("確定行動", j.judgment?.action) + line("名前", j.judgment?.candidateName) + line("特徴", j.judgment?.discriminatingFeature) + line("判断メモ", j.judgment?.note)).join("") ||
      (v26State ? "" : attempts.map(a => line("試行判断", a.judgment?.action)).join(""))) + aiClassification;
    const humanExecution = interpretations.map(t => line("局所処理", values([t.local?.localStatus,t.local?.classifier?.status])) +
      line("採用・棄却", t.local?.verification ? values([Array.isArray(t.local.verification.accepted) ? "採用 " + t.local.verification.accepted.length : "", Array.isArray(t.local.verification.rejected) ? "棄却 " + t.local.verification.rejected.length : ""]) : "")).join("");
    const execution = [...traces, ...attempts].map(t => {
      const errors = [t.errorCode,t.errorPhase,t.observationErrorCode,t.decisionRejectionCode,t.generationErrorCode,
        ...(Array.isArray(t.generationGuard?.violations) ? t.generationGuard.violations : []),
        ...(Array.isArray(t.validation?.failures) ? t.validation.failures : [])].map(scalar).filter(Boolean);
      return '<div class="turn-block">' + line("結果", values([t.attemptNumber, t.status])) + line("判断差分", values([t.activeJudge?.lunaAction,t.activeJudge?.finalAction])) +
        line("局所処理", values([t.local?.localStatus, t.local?.classifier?.status])) +
        line("採用・棄却", t.local?.verification ? values([Array.isArray(t.local.verification.accepted) ? "採用 " + t.local.verification.accepted.length : "", Array.isArray(t.local.verification.rejected) ? "棄却 " + t.local.verification.rejected.length : ""]) : "") +
        line("メモリ", t.memory ? values([typeof t.memory.opsApplied === "number" ? "更新 " + t.memory.opsApplied : "", Array.isArray(t.memory.rejected) ? t.memory.rejected.join(", ") : t.memory.rejected]) : "") +
        (errors.length ? '<div class="bad">' + escape([...new Set(errors)].join(", ")) + '</div>' : "") +
        line("再生成・代替", values([t.generationRetried || t.generationGuard?.regenerated ? "再生成" : "", t.generationGuard?.fallback ? "代替" : ""])) + '</div>';
    }).join("") + shadows.map(g => line("影判定（未校正）", values([g.status,g.identification?.level,g.nameAgreement?.level,g.error]))).join("");
    const callLine = (phase: string, v: Data) => '<div>' + escape(values([phase, v.status, v.model, typeof v.latencyMs === "number" ? Math.round(v.latencyMs) + " ms" : "", v.error ?? v.errorCode])) + '</div>';
    const recordedJevCalls = interpretations.map(t => {
      const h = t.humanReferent, c = t.local?.classifier;
      return (obj(h) ? callLine("Jev・参照先推定", h) : "") + (obj(c) && c.kind === "jev_local_test" && c.status !== "not_called" ? callLine("Jev・人間発話分類", c) : "");
    }).join("") + traces.map(t => records(t.decisions).map(d => {
      const evidence = d.evidence;
      if (!obj(evidence)) return "";
      const stages = records(evidence.stages);
      return stages.length ? stages.map(v => callLine("Jev・" + scalar(v.stage), v)).join("") : callLine("Jev・判断", evidence);
    }).join("") + records(t.decisionFailure?.evidence?.stages).map(v => callLine("Jev・" + scalar(v.stage), v)).join("") +
      records(t.draftActs).map(v => callLine("Jev・発話案分類", v)).join("") +
      records(t.draftSharedClaims).map(v => callLine("Jev・発話案検証", v)).join("")).join("") +
      aiAnalysis.map(a => ["ai_function", "ai_support"].map(phase => {
        const stage = a.stages?.[phase];
        return obj(stage) && (stage.calls > 0 || stage.status === "error") ? callLine("Jev・" + phase, stage) : "";
      }).join("")).join("");
    const postStatus = postTimings.map(v => line("発話後の分類", v.status) +
      line("分類時間", typeof v.startedAtMs === "number" && typeof v.finishedAtMs === "number" ? Math.round(v.finishedAtMs-v.startedAtMs) + " ms" : "")).join("");
    const applicationStatus = applications.map(v => line("AI発話の検証・反映", values([v.status, v.sourceStatus, v.appliedAtTurn]))).join("");
    const calls = row.entries.filter(x => x.label === "外部要求" || x.label === "API送信記録").map(({value:v}) =>
      '<div>' + escape(values([v.kind ?? v.phase, v.status, v.model, typeof v.latencyMs === "number" ? Math.round(v.latencyMs) + " ms" : "", v.errorCode])) + '</div>').join("");
    const timing = row.entries.filter(x => x.label === "実行時刻").map(({value:v}) => line("要求", values([v.requestSeq, v.outcome,
      typeof v.startedAtMs === "number" && typeof v.endedAtMs === "number" ? Math.round(v.endedAtMs-v.startedAtMs) + " ms" : "", v.errorCode])) + line("入力発話", Array.isArray(v.pendingEventIds) ? v.pendingEventIds.map((id:unknown) => rows.find(r => r.event.id === id && r.event.speaker === "human")?.event.seq).filter(number).join(", ") : "")).join("");
    const decisionTiming = traces.filter(t => isV26Trace(t) || isV36Trace(t)).map(t => Object.entries(isV36Trace(t) ? stageLabels : V26_STAGE_LABELS).map(([stage, label]) => {
      // An interrupted prepareTurn can leave only prestage, before its duration is copied to visualDecision.
      const ms = t.timings?.[stage] ?? (stage === "visualDecision" ? t.timings?.prestage : undefined);
      return typeof ms === "number" && Number.isFinite(ms) ? line(label + "の時間", Math.round(ms) + " ms") : "";
    }).join("")).join("");
    const link = row.responseTo === null ? "" : '<a href="#utterance-' + row.responseTo + '">入力：発話 ' + row.responseTo + '</a>';
    const id = number(e.seq) && rows.filter(r => r.event.seq === e.seq).length === 1 ? ' id="utterance-' + e.seq + '"' : "";
    const detailId = "turn-detail-" + index;
    const detailPanel = row.entries.length ? '<button type="button" class="turn-open" popovertarget="' + detailId + '">詳細 (' + row.entries.length + ')</button>' +
      '<div popover="auto" id="' + detailId + '" class="turn-popover"><div class="turn-popover-head"><h3>発話 ' + escape(e.seq) +
      ' の処理記録</h3><button type="button" popovertarget="' + detailId + '" popovertargetaction="hide">閉じる</button></div>' +
      '<p class="utterance">' + escape(e.text) + '</p>' + details(row.entries) + '</div>' : empty;
    return '<tr' + id + '><td class="seq">' + escape(e.seq) + '</td><td class="speaker">' +
      escape(e.speaker === "human" ? "人間" : e.speaker === "ai" ? "AI" : e.speaker) +
      line("版", version) + '</td><td class="when">' + time(e.at) + '</td><td class="utterance">' +
      escape(e.text) + (e.origin ? line("由来", e.origin) : "") + '</td><td>' + (candidate || empty) + '</td><td>' + (humanClassification + decision || empty) +
      '</td><td>' + (humanExecution + execution + postStatus + applicationStatus + link || empty) + (row.responseMs === null ? "" : line("応答", Math.round(row.responseMs) + " ms")) +
      '</td><td>' + (timing + decisionTiming + calls + recordedJevCalls || empty) + '</td><td>' + detailPanel + '</td></tr>';
  };
  if (!rows.length && !unmatched.length) return '<p class="muted">なし</p>';
  return (rows.length ? '<div class="turn-sheet"><table><thead><tr>' + ["No.", "話者", "時刻（JST）", "公開発話", "参照先・再観察", "発話分類・判断・方略", "処理結果・検証", "モデル呼び出し・時間", "保存された詳細"].map(h => '<th scope="col">' + escape(h) + '</th>').join("") +
    '</tr></thead><tbody>' + rows.map(render).join("") + '</tbody></table></div>' : "") +
    (unmatched.length ? '<details class="turn-detail unlinked"><summary>発話に対応づけられない処理・セッション共通処理（' + unmatched.length + '件）</summary>' + details(unmatched) + '</details>' : "");
}
