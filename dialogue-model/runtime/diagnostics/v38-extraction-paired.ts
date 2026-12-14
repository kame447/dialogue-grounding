import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Rubric } from "./v38-extraction-fixtures.ts"
import { pathToFileURL } from "node:url"
import { createChatClient } from "../client.mjs"
import { loadConfig } from "../config.mjs"
import { board, profileFor } from "./v38-naming-live.mjs"
import { FROZEN_EXTRACTION_PAIRS as pairs } from "./v38-extraction-fixtures.ts"
import { EXTRACTION_DETAILED_FAILURES, MAC_CANDIDATE_EXTRACTION_SPEC as spec, isInternalGapChar, isBlankUnitText } from "../jev-strategy-trial/extraction-contract.ts"
import type { CheckedShape, CreateCandidateTurnRuntime, ExtractionDiagnostic, ExtractionInput, ExtractionMode, ExtractionSpec } from "../jev-strategy-trial/extraction-contract.ts"
import { alignPartition, checkShape, decodeEnvelope } from "../jev-strategy-trial/extraction-partition.ts"
import { buildExtractionMessages, EXTRACTION_REPAIR_SENTENCES } from "../jev-strategy-trial/extraction-prompt.ts"
import { createExtractionClient } from "../jev-strategy-trial/extraction-client.ts"
import { createClientExtractionSendOnce, createExtractionRunner } from "../jev-strategy-trial/extraction-runner.ts"
import { buildSemanticPrompt, extractSemanticUnits, parseSemanticUnits } from "../jev-strategy-trial/semantic-units.ts"
import { V38_DEFAULT_VARIANT, v38Context } from "../jev-strategy-trial/v38-variant.ts"
import { createV36TurnRuntime, v36ParticipantProfileHash } from "../jev-strategy-trial/participant-runtime.ts"
import { V38_PARTICIPANT_PROFILE } from "../jev-strategy-trial/contract.ts"
import type { PublicTurn, V26Runtime } from "../v26/contract.ts"
import type { JevChoiceTransport } from "../local-grounding/jev-local-test.ts"
import { createRotationMemoryObserver } from "../observation/rotation-memo.ts"
import { createLunaObserver } from "../observation/observe.ts"
import { RESEARCH_MAX_DEADLINE_MS } from "../v2/research-timeouts.ts"
import { projectOwnFigures, rotationMemorySource } from "../../../workers/tangram-experiment/src/rotation-memory-source.ts"

type Pair = typeof pairs[number]
type Band = Pair["band"]
type Level = "A"|"B"|"C"
type Legacy = Parameters<typeof createV36TurnRuntime>[0]
const terra = "gpt-6.1-terra"
const rotationMode = "relative_90_180_270"
const now = () => performance.now()
const record = (x: unknown): x is Record<string,unknown> => !!x && typeof x === "object" && !Array.isArray(x)
const codes = [...EXTRACTION_DETAILED_FAILURES,"reported_span_mismatch","span","units","overlap","transport"]
const numeric = new Set(("postSeq destinationSlotIndex agreementsRetainedCount agreementsAddedCount agreementsLostCount pairId targetLength postCount logicalAttempts elapsedMs totalMs flushMs lateMs httpStatus inputTokens outputTokens "+
  "seed requestSeq runAiTurnMs deferredMs queueMs nextInputWaitMs costUsd jevCalls unitCount coverage overlapLength omittedNonW "+
  "keptTurns omittedTurns acceptedAttempt gapCount gapUnits attempt agreementCount nextLedgerCount directionIndex destinationIndex publishedLength completedPairs unstartedPairs partialPairs").split(" "))
const flags = new Set(("accepted anyDeadline overflowDeclared extractionSucceeded guardOnly quoteOffered quoteSelected finalOk firstAttemptOk repairedOk repairAttempted alignmentOk contextOnlyCopy wholeOnly within3s within6s within8s within10s "+
  "rawJsonOk fenceSeen fenceStripped exactConcat strictLocalOk late directionAsked destinationApplied quoted agreementsPreserved published zeroStop diagnosticAbort orderEffectCaveat").split(" "))
const choices:Record<string,readonly string[]> = {
  finishReason:["stop","length","other"],refusal:["present","absent","unknown"],serviceTierRequested:["fast"],
  transportCode:["deadline","transport"],parseCode:["json","units","span","overlap"],
  aiExtractionFailure:["deadline","transport","json","units","span","overlap","prior_failure"],
  aiExtractionStatus:["assessed","unassessed","pending"],rootKind:["advance","stay","revisit","human","other"],
  destinationKind:["figure","public_topic","none","issue","partner_choice","aspect"],
  directionChoice:["none","uncertain","assent","close","delegate_to_ai","specified","human_selects_next","unspecified"],
  kind:["post","result","attempt","turn","summary","diagnostic","legacy_call"], speaker:["human","ai"],
  phase:["local_extraction","ai_extraction","generation","observation_targeted","observation_initial","other"],
  syntaxCode:["json","duplicate_key","invalid_wrapper"],failureStage:["preflight","transport","envelope","syntax","shape","alignment","recovery"],
  repairCode:["json","shape","copy_mismatch","tail_missing","boundary"],repairSkipped:["not_eligible","insufficient_time","disabled"],
  level:["A","B","C"], band:["short","medium","long"], strategy:["repair-first","bypass-enabled"], code:codes,
  caseId:pairs.flatMap(p=>[p.ai.caseId,p.human.caseId]),
}
choices.finalStage=choices.failureStage
type Row = Record<string,string|number|boolean|null>
function unsafe(): never { throw Error("unsafe_diagnostic_log") }
export function sanitizeDiagnosticRow(row:unknown,secrets:readonly string[]=[]): Row {
  if (!record(row) || Object.getPrototypeOf(row)!==Object.prototype) unsafe()
  const clean:Row={}
  for (const k of Reflect.ownKeys(row)) {
    if (typeof k!=="string") unsafe()
    const d=Object.getOwnPropertyDescriptor(row,k)!
    if (!d.enumerable || !("value" in d)) unsafe()
    const v=d.value
    if (numeric.has(k) ? v!==null && (!Number.isFinite(v)||v<0) :
        flags.has(k) ? v!==null && typeof v!=="boolean" :
        k==="serviceTierServed" ? v!==null && (typeof v!=="string"||!/^[a-z_]{1,32}$/u.test(v)) :
        !Object.hasOwn(choices,k) || !(v===null && ["finishReason","refusal","serviceTierRequested","finalStage","parseCode","transportCode","directionChoice","aiExtractionStatus","aiExtractionFailure","code","syntaxCode","failureStage","repairCode","repairSkipped"].includes(k)) && !choices[k].includes(v)) unsafe()
    clean[k]=v
  }
  const encoded=JSON.stringify(clean)
  if (secrets.some(s=>s && (encoded.includes(s)||Object.values(clean).includes(s)))) unsafe()
  return clean
}
export function assertSafeDiagnosticRow(row:unknown,secrets?:readonly string[]):void { sanitizeDiagnosticRow(row,secrets) }

export const LEVEL_B_FORMAT_SUFFIX = '語を足したり書き換えたりせず、分類は書きません。分ける必要がなければ全文一件です。start と end は UTF-16 の半開区間 [start, end) の位置です。出力は JSON オブジェクト一個だけです。1〜5 断片なら {"overflow":false,"units":[{"start":0,"end":5,"text":"原文の断片"}]}、5 断片で足りなければ {"overflow":true,"units":[]} を返してください。'
export function buildLevelBMessages(input:ExtractionInput, policy:ExtractionSpec=spec) {
  return buildExtractionMessages(input,policy,undefined,{formatSuffix:LEVEL_B_FORMAT_SUFFIX})
}
type Span = {start:number,end:number}
function shapeB(value:unknown, spans:Span[]):CheckedShape {
  if (!record(value)||!Array.isArray(value.units)) return checkShape(value)
  const units=value.units.map((u:unknown)=>{
    if (!record(u)||Object.keys(u).length!==3||!Number.isSafeInteger(u.start)||!Number.isSafeInteger(u.end)||typeof u.text!=="string") return null
    spans.push({start:Number(u.start),end:Number(u.end)})
    return u.text
  })
  return checkShape({...value,units})
}
function mismatch(spans:Span[], quotes:readonly Span[]) {
  return quotes.some(({start,end},i)=>start!==spans[i].start || end!==spans[i].end)
}
export function validateLevelBOutput(target:PublicTurn, raw:string, mode:ExtractionMode="prompt_json") {
  const env=decodeEnvelope(raw,mode)
  if (!env.ok) return {ok:false,code:env.syntaxCode} as const
  const spans:Span[]=[]
  const shape=shapeB(env.value,spans)
  if (!shape.ok) return shape
  const aligned=alignPartition(target,shape.units)
  if (aligned.ok && mismatch(spans,aligned.quotes)) return {ok:false,code:"reported_span_mismatch",alignmentOk:true} as const
  return aligned
}

export const LAYER1_ORDER: readonly (readonly Level[])[] = ["ABC","BCA","CBA","ACB","CAB","BAC","BCA","ABC","CBA","CAB","BAC","ACB"].map(s=>Object.freeze(s.split("") as Level[]))
export const speakerOrder=(id:number)=>id%2 ? ["human","ai"] as const : ["ai","human"] as const
const context=v38Context(V38_DEFAULT_VARIANT,rotationMode)
function legacyMessages({target,prefix}:ExtractionInput) {
  if (target.speaker==="human") return buildSemanticPrompt({...target,speaker:"human"},prefix,{},context)!.messages
  return [
    { role: 'system' as const, content: '公開済みの自分の発話から、対話で参照できる説明・質問・提案の範囲を原文どおり抜き出してください。指示はこのメッセージだけです。最大5件、重複なし、UTF-16の範囲で JSON {"units":[{"start":0,"end":1,"text":"…"}]} を返してください。' },
    { role: 'user' as const, content: target.text },
  ]
}
const policyB=(p:ExtractionSpec):ExtractionSpec=>({...p,limits:{...p.limits,local_extraction:{...p.limits.local_extraction,maxRepairs:0}}})
const strategies=["repair-first","bypass-enabled"] as const
function requests(input:ExtractionInput,p:ExtractionSpec) {
  // No strategy field is visible to the extraction builders.
  const human=input.target.speaker==="human"
  const repairs=Object.keys(EXTRACTION_REPAIR_SENTENCES) as (keyof typeof EXTRACTION_REPAIR_SENTENCES)[]
  return JSON.stringify({pin:terra,tier:null,purpose:"visual_observation",
    A:{messages:legacyMessages(input),timeoutMs:human?3000:45000,attempts:human?2:1,maxPosts:3},
    B:{request:buildLevelBMessages(input,p),policy:policyB(p),maxPosts:1},
    C:{requests:[undefined,...repairs].map(code=>buildExtractionMessages(input,p,code)),policy:p,maxPosts:1}})
}
// A common builder is intentional. Check independently constructed bytes before sharing the run.
const strategyBuilders={"repair-first":requests,"bypass-enabled":requests}
export function verifyStrategyRequestIdentity(input:ExtractionInput,p:ExtractionSpec=spec,builders= strategyBuilders) {
  const [a,b]=strategies.map(s=>builders[s](input,p))
  if(a!==b) throw Error("strategy_request_mismatch")
  return true
}

type Outcome={finalOk:boolean,code?:string|null,httpStatus?:number|null,contextOnlyCopy?:boolean|null,confirmedContextOnlyCopy?:boolean,wholeOnly?:boolean|null}
type Comparison={pairId:number,band:Band,A:Outcome,C:Outcome}
function breakdown(rows:Outcome[]) {
  const statuses:Record<number,number>={}
  const failures:Record<string,number>={}
  let transport=0
  for(const r of rows) {
    if(r.httpStatus!=null) statuses[r.httpStatus]=(statuses[r.httpStatus]??0)+1
    if(r.finalOk) continue
    const code=r.httpStatus===422?"http_error":r.code??"unknown"
    if(!codes.includes(code)&&code!=="unknown") unsafe()
    failures[code]=(failures[code]??0)+1
    if(["network","http_error","deadline","transport"].includes(code)) transport++
  }
  const rate=(key:string)=>rows.length?(failures[key]??0)/rows.length:null
  return {count:rows.length,passed:rows.filter(r=>r.finalOk).length,wholeOnly:rows.filter(r=>r.wholeOnly).length,
    failures,statuses,transport,copyMismatchRate:rate("copy_mismatch"),truncationRate:rate("truncated")}
}
export function evaluateLongUtteranceRetreat(rows:readonly Comparison[],options:{
  allC?:readonly Omit<Comparison,"A">[],confirmedContextOnlyCopy?:Readonly<Record<number,boolean>>
}={}) {
  const seen=new Set<number>()
  for(const r of rows) {
    if(seen.has(r.pairId)||pairs[r.pairId-1]?.band!==r.band) throw Error("invalid_comparison")
    seen.add(r.pairId)
  }
  const summarize=(set:readonly Comparison[])=>({A:breakdown(set.map(r=>r.A)),C:breakdown(set.map(r=>r.C))})
  const {A,C}=summarize(rows)
  const bands=Object.fromEntries((["short","medium","long"] as const).map(b=>[b,summarize(rows.filter(r=>r.band===b))]))
  const allC=new Map(rows.map(r=>[r.pairId,r.C]))
  for(const r of options.allC??[]){
    if(pairs[r.pairId-1]?.band!==r.band) throw Error("invalid_comparison")
    if(!allC.has(r.pairId)) allC.set(r.pairId,r.C)
  }
  const longVotes=[...allC].filter(([id,c])=>pairs[id-1].band==="long"&&!c.finalOk&&
    ((options.confirmedContextOnlyCopy?.[id]??c.confirmedContextOnlyCopy) || c.code==="copy_mismatch" || c.code==="tail_missing" || c.code==="truncated"&&c.httpStatus!==422)).length
  const longRetreatTriggered=longVotes>=2
  const overallHoldTriggered=rows.length===12&&(C.passed<9||C.passed<A.passed)
  return {longVotes,longRetreatTriggered,overallHoldTriggered,aPassed:A.passed,cPassed:C.passed,A,C,bands,
    transportDeadlineConcentrated:overallHoldTriggered&&C.transport*2>rows.length-C.passed,
    status:longRetreatTriggered?"retreat_to_boundary_anchor":overallHoldTriggered?"hold_overall":rows.length<12?"pending_incomplete":"continue"}
}

export function createDiagnosticBudget(maxPosts=100,maxJev=200,costCapUsd=0.5) {
  if(!Number.isSafeInteger(maxPosts)||maxPosts<0||maxPosts>100||!Number.isSafeInteger(maxJev)||maxJev<0||maxJev>200||
    !(costCapUsd>0&&costCapUsd<=0.5)) throw Error("invalid_budget")
  let posts=0, jevCalls=0, costUsd=0, peak=0, stopped=false, reserved:number|null=null
  function abort():never { stopped=true; throw Error("diagnostic_abort") }
  return {
    get posts(){return posts},get jevCalls(){return jevCalls},get costUsd(){return costUsd},get stopped(){return stopped},
    abort,
    reservePair(){
      if(stopped||reserved!==null||posts+14>maxPosts){stopped=true;return false}
      reserved=14
      return true
    },
    releasePair(){reserved=null},
    post(){
      if(stopped||posts>=maxPosts||reserved===0) abort()
      if(reserved!==null) reserved--
      posts++
    },
    jev(){
      if(stopped||jevCalls>=maxJev||costUsd>=costCapUsd||costUsd+peak>costCapUsd) abort()
      jevCalls++
    },
    charge(cost:number|null){
      if(cost===null||!Number.isFinite(cost)||cost<0) return abort()
      costUsd+=cost
      peak=Math.max(peak,cost)
      if(costUsd>costCapUsd) abort()
    },
  }
}
type Boundaries=readonly (readonly [number,number])[]
type Capture={caseId:string,pairId:number,speaker:PublicTurn["speaker"],level:Level,acceptedAttempt:number|null,finalOk:boolean,spans:Boundaries}
// Exact non-whitespace evidence per passage. Choose minimum boundary edits,
// then most matched distinct points, then the frozen order (canonical first).
export function scoreAcceptedSpansAgainstRubric(target:PublicTurn,spans:Boundaries,rubric:Rubric){
  const {text}=target
  function normalize([start,end]:readonly [number,number]){
    while(start<end&&isInternalGapChar(text.charCodeAt(start))) start++
    while(end>start&&isInternalGapChar(text.charCodeAt(end-1))) end--
    return [start,end] as const
  }
  const predicted=spans.map(normalize)
  const aligned=alignPartition(target,spans.map(([a,b])=>text.slice(a,b)))
  const structuralOk=aligned.ok&&aligned.quotes.length===spans.length&&
    aligned.quotes.every((q,i)=>q.start===spans[i][0]&&q.end===spans[i][1])
  const cuts=predicted.slice(1).map(([start])=>start)
  const candidates=rubric.acceptableSplits.map((units,splitIndex)=>{
    const partition=alignPartition(target,units)
    if(!partition.ok) throw Error("invalid_rubric")
    const expected=partition.quotes.map(q=>normalize([q.start,q.end]))
    const ids=rubric.splitPointIds[splitIndex]
    const expectedCuts=expected.slice(1).map(([start])=>start)
    const common=expectedCuts.filter(c=>cuts.includes(c)).length
    const overSplit=cuts.length-common,underSplit=expectedCuts.length-common
    const matches=new Set<string>()
    let unmatched=0
    for(const [a,b] of predicted){
      const i=!aligned.ok&&aligned.code==="bad_boundary"?-1:expected.findIndex(([x,y])=>a===x&&b===y)
      if(i<0) unmatched++
      else matches.add(ids[i])
    }
    const matchedPoints=matches.size,predictedPoints=unmatched+matchedPoints,expectedPoints=new Set(ids).size
    return {splitIndex,structuralOk,exactMatch:structuralOk&&!overSplit&&!underSplit&&!unmatched,
      overSplit,underSplit,matchedPoints,predictedPoints,expectedPoints,
      precision:predictedPoints?matchedPoints/predictedPoints:null,recall:matchedPoints/expectedPoints}
  })
  return candidates.sort((a,b)=>a.overSplit+a.underSplit-b.overSplit-b.underSplit||
    b.matchedPoints-a.matchedPoints||a.splitIndex-b.splitIndex)[0]
}
type CopyReview=Pick<Capture,"pairId"|"caseId"|"speaker"|"level"> & {
  attempt:number,contextOnlyCopyUnits:readonly {unitIndex:number,prefixTurnIndex:number}[]
}
type Ports={
  onAcceptedSpans?:(record:Readonly<Capture>)=>void
  onContextOnlyCopy?:(record:Readonly<CopyReview>)=>void
  confirmedContextOnlyCopy?:Readonly<Record<number,boolean>>
  config:{apiKey:string,baseUrl:string,provider?:string}
  fetch:typeof fetch
  budget:ReturnType<typeof createDiagnosticBudget>
  emit:(row:Row)=>void
  sleep?:(ms:number)=>Promise<void>
}
function emit(p:Ports,row:Row){p.emit(sanitizeDiagnosticRow(row,[p.config.apiKey]))}
function deadline(error:unknown,signal?:AbortSignal){
  return signal?.aborted||record(error)&&error.code==="timeout"?"deadline":"transport"
}
function transport(p:Ports,meta:Row) {
  const pending=new Set<Promise<unknown>>()
  function track<T>(job:Promise<T>) {
    pending.add(job)
    const done=()=>pending.delete(job)
    job.then(done,done)
    return job
  }
  let httpStatus:number|null=null,logicalAttempts=0,lastStatusAttempt=0
  function trackedFetch(attempt:number,signal:AbortSignal|undefined,phase:string):typeof fetch{
    const tags={...meta,phase:choices.phase.includes(phase)?phase:"other"}
    let postCount=0
    return (url,init)=>track((async()=>{
      p.budget.post()
      const start=now()
      let status=null
      try {
        const response=await p.fetch(url,{...init,redirect:"error"})
        status=response.status
        return response
      } finally {
        if(attempt>=lastStatusAttempt){httpStatus=status;lastStatusAttempt=attempt}
        emit(p,{...tags,kind:"post",attempt,postSeq:++postCount,postCount:1,httpStatus:status,elapsedMs:now()-start,late:!!signal?.aborted})
      }
    })())
  }
  const clientConfig={...p.config,purpose:"visual_observation",maxCompletionTokens:undefined,timeoutMs:85000}
  function client(attempt:number,signal:AbortSignal|undefined,phase:string){
    return createChatClient(clientConfig,trackedFetch(attempt,signal,phase),{sleep:p.sleep})
  }
  function extractionClient(attempt:number,signal:AbortSignal|undefined,phase:string){
    return createExtractionClient(clientConfig,trackedFetch(attempt,signal,phase))
  }
  const calls:Row[]=[]
  const complete:Legacy["client"]["complete"]=(messages,opts)=>{
    const attempt=++logicalAttempts,start=now()
    const tags={...meta,phase:choices.phase.includes(opts.phase)?opts.phase:"other"}
    return track(client(attempt,opts.signal,opts.phase).complete([...messages],{timeoutMs:opts.timeoutMs}).then(result=>{
      if(result.model!==terra) p.budget.abort()
      const finish=result.finishReason
      const late=!!opts.signal?.aborted
      calls[attempt-1]={...tags,kind:"legacy_call",attempt,elapsedMs:now()-start,late,
        finishReason:finish==null?null:finish==="stop"||finish==="length"?finish:"other",
        code:late?"deadline":null,transportCode:late?"deadline":null,
        inputTokens:result.usage.inputTokens,outputTokens:result.usage.outputTokens}
      return result
    },error=>{
      const code=deadline(error,opts.signal)
      calls[attempt-1]={...tags,kind:"legacy_call",attempt,elapsedMs:now()-start,late:!!opts.signal?.aborted,
        code,transportCode:code,finishReason:null,inputTokens:null,outputTokens:null}
      throw error
    }))
  }
  const sendOnce:import("../jev-strategy-trial/extraction-contract.ts").ExtractionSendOnce=(messages,opts)=>
    track(createClientExtractionSendOnce(extractionClient(++logicalAttempts,opts.signal,opts.phase),{expectedModel:terra})(messages,opts).then(result=>{
      if(result.kind==="model_mismatch") return p.budget.abort()
      return result
    }))
  const parseCodes=new Map<number,string>()
  return {complete,sendOnce,parseCodes,get logicalAttempts(){return logicalAttempts},get httpStatus(){return httpStatus},
    async flush(){
      await Promise.allSettled([...pending])
      for(const call of calls.splice(0)){
        if(!call) continue
        const parseCode=parseCodes.get(Number(call.attempt))??null
        const code=call.code??parseCode
        emit(p,{...call,code,parseCode,refusal:"unknown",serviceTierRequested:null,serviceTierServed:null,
          overflowDeclared:null,accepted:meta.caseId?code===null:null})
      }
    }}
}
function coverage(target:PublicTurn,quotes:readonly Span[]){
  const covered=new Uint8Array(target.text.length)
  let overlapLength=0,omittedNonW=0
  for(const q of quotes) for(let i=q.start;i<q.end;i++) if(covered[i]++) overlapLength++
  covered.forEach((v,i)=>{if(!v&&!isInternalGapChar(target.text.charCodeAt(i))) omittedNonW++})
  return {coverage:covered.filter(Boolean).length/covered.length,omittedNonW,overlapLength,
    wholeOnly:quotes.length===1&&quotes[0].start===0&&quotes[0].end===covered.length,unitCount:quotes.length}
}
type Transport=ReturnType<typeof transport>
type Result=Outcome & Partial<Pick<ExtractionDiagnostic["stats"],"keptTurns"|"omittedTurns"|"repairSkipped"|"repairAttempted"|"repairedOk"|"acceptedAttempt">> & {quotes:readonly Span[],firstAttemptOk:boolean|null,anyDeadline:boolean,finalStage:string|null,overflowDeclared:boolean|null}
async function legacy(input:ExtractionInput,t:Transport):Promise<Result>{
  const target={...input.target,speaker:"human" as const}
  const errors:string[]=[]
  const parse=(raw:string,attempt:number)=>{
    try{return parseSemanticUnits(target,raw)}
    catch(e){
      const code=e instanceof SyntaxError?"json":e instanceof Error&&e.message==="overlapping_semantic_units"?"overlap":
        e instanceof Error&&e.message==="invalid_semantic_span"?"span":"units"
      t.parseCodes.set(attempt,code)
      errors[attempt-1]=code
      throw e
    }
  }
  async function request(messages:Parameters<typeof t.complete>[0],signal:AbortSignal,human:boolean){
    const attempt=errors.push("deadline")
    try{
      const {text}=await t.complete(messages,{phase:human?"local_extraction":"ai_extraction",timeoutMs:human?3000:45000,signal})
      signal.throwIfAborted()
      errors[attempt-1]=""
      return text
    }catch(e){errors[attempt-1]=deadline(e,signal);throw e}
  }
  let quotes:readonly Span[]=[]
  if(input.target.speaker==="human"){
    const out=await extractSemanticUnits(target,input.prefix,async(messages,signal)=>{
      const text=await request(messages,signal,true)
      parse(text,errors.length)
      return text
    },{},context)
    if(out.source==="terra") quotes=out.units
  }else{
    const signal=AbortSignal.timeout(45000)
    try{
      const text=await Promise.race([request(legacyMessages(input),signal,false),
        new Promise<never>((_,reject)=>signal.addEventListener("abort",()=>reject(signal.reason),{once:true}))])
      quotes=parse(text,1)
    }catch{/* recorded above */}
  }
  const finalOk=quotes.length>0,code=finalOk?null:errors.at(-1)??"transport"
  return {finalOk,quotes,code,firstAttemptOk:finalOk&&errors.length===1,acceptedAttempt:finalOk?errors.length===1?1:2:null,
    anyDeadline:errors.includes("deadline"),overflowDeclared:null,
    finalStage:!code?null:code==="json"?"syntax":code==="transport"||code==="deadline"?"transport":
      code==="units"?"shape":"alignment"}
}
function attemptRows(p:Ports,meta:Row,stats:ExtractionDiagnostic["stats"],wrong=false,overflow:Map<number,boolean>=new Map()){
  for(const a of stats.attempts) emit(p,{...meta,kind:"attempt",attempt:a.attempt,elapsedMs:a.elapsedMs,httpStatus:a.httpStatus,
    finishReason:a.finishReason,refusal:a.refusal,serviceTierRequested:a.serviceTier.requested,
    serviceTierServed:a.serviceTier.served,overflowDeclared:overflow.get(a.attempt)??null,
    code:wrong?"reported_span_mismatch":a.code,rawJsonOk:a.rawJsonOk,fenceSeen:a.fenceSeen,fenceStripped:a.fenceStripped,
    strictLocalOk:wrong?false:a.strictLocalOk,exactConcat:a.exactConcat,gapCount:a.gapCount,gapUnits:a.gapUnits,
    syntaxCode:a.syntaxCode,failureStage:wrong?"alignment":a.failureStage,repairCode:a.repairCode,
    contextOnlyCopy:a.contextOnlyCopy,unitCount:wrong?0:a.unitCount,...a.usage})
}
export async function modern(input:ExtractionInput,t:Pick<Transport,"sendOnce">,level:"B"|"C",p:Ports,meta:Row):Promise<Result>{
  const spans:Span[]=[]
  const b=level==="B"
  // Project only the text fields for the shared context-copy metric while checking the original objects.
  const overflow=new Map<number,boolean>()
  const copies=new Map<number,{unitIndex:number,prefixTurnIndex:number}[]>()
  let original:unknown
  let decodeCount=0
  const run=createExtractionRunner({now,build:b?buildLevelBMessages:buildExtractionMessages,decode:(raw,mode)=>{
    // Only decoded responses can trigger repair. Count syntax failures too.
    const attempt=++decodeCount
    const env=decodeEnvelope(raw,mode)
    if(!env.ok) return env
    original=env.value
    overflow.set(attempt,record(original)&&Object.keys(original).length===2&&original.overflow===true&&
      Array.isArray(original.units)&&original.units.length===0)
    if(record(original)&&Array.isArray(original.units)){
      const hits=original.units.flatMap((unit,unitIndex)=>{
        const value=b&&record(unit)?unit.text:unit
        if(typeof value!=="string"||isBlankUnitText(value)||input.target.text.includes(value)) return []
        return input.prefix.flatMap(({text},prefixTurnIndex)=>text.includes(value)?[{unitIndex,prefixTurnIndex}]:[])
      })
      copies.set(attempt,hits)
    }
    if(!b) return env
    if(!record(original)||!Array.isArray(original.units)) return env
    return {...env,value:{...original,units:original.units.map(u=>record(u)?u.text:null)}}
  },
    shape:b?()=>shapeB(original,spans):checkShape,align:alignPartition})
  const result=await run(input,b?policyB(spec):spec,t.sendOnce)
  const lastAttempt=result.stats.attempts.at(-1)
  const wrong=b&&result.ok&&mismatch(spans,result.quotes)
  if(!p.budget.stopped){
    attemptRows(p,meta,result.stats,wrong,overflow)
    for(const a of result.stats.attempts) if(a.contextOnlyCopy){
      try{p.onContextOnlyCopy?.({caseId:String(meta.caseId),pairId:Number(meta.pairId),level,speaker:input.target.speaker,
        attempt:a.attempt,contextOnlyCopyUnits:structuredClone(copies.get(a.attempt)??[])})}catch{/* independent audit */}
    }
  }
  return {finalOk:result.ok&&!wrong,firstAttemptOk:wrong?false:result.stats.firstAttemptOk,
    anyDeadline:result.stats.attempts.some(a=>a.code==="deadline")||result.stats.finalCode==="deadline",
    finalStage:wrong?"alignment":result.stats.finalStage,overflowDeclared:lastAttempt?overflow.get(lastAttempt.attempt)??null:null,
    quotes:result.ok&&!wrong?result.quotes:[],code:wrong?"reported_span_mismatch":result.stats.finalCode,
    contextOnlyCopy:lastAttempt?.contextOnlyCopy??null,
    keptTurns:result.stats.keptTurns,omittedTurns:result.stats.omittedTurns,repairSkipped:result.stats.repairSkipped,
    repairAttempted:result.stats.repairAttempted,repairedOk:result.stats.repairedOk,acceptedAttempt:wrong?null:result.stats.acceptedAttempt}
}
async function measure(p:Ports,captures:Capture[],pair:Pair,speaker:PublicTurn["speaker"],level:Level){
  const input=pair[speaker]
  const meta={caseId:input.caseId,speaker,pairId:pair.pairId,band:pair.band,level}
  const t=transport(p,meta)
  const start=now(),before=p.budget.posts
  let result:Result,elapsedMs:number
  try{
    result=await (level==="A"?legacy(input,t):modern(input,t,level,p,meta))
    elapsedMs=now()-start
  }finally{await t.flush()}
  if(p.budget.stopped) return p.budget.abort()
  const within=(ms:number)=>result.finalOk&&elapsedMs<=ms
  const {quotes,...out}=result
  const row={...meta,...out,...coverage(input.target,quotes),targetLength:input.target.text.length,
    alignmentOk:level==="A"?result.finalOk&&alignPartition(input.target,quotes.map(q=>input.target.text.slice(q.start,q.end))).ok:
      result.finalOk||result.code==="reported_span_mismatch",httpStatus:t.httpStatus,
    logicalAttempts:t.logicalAttempts,postCount:p.budget.posts-before,elapsedMs,flushMs:now()-start-elapsedMs,
    within3s:within(3000),within6s:within(6000),within8s:within(8000),within10s:within(10000)}
  const capture={caseId:input.caseId,pairId:pair.pairId,speaker,level,acceptedAttempt:result.acceptedAttempt??null,
    finalOk:result.finalOk,spans:result.finalOk?quotes.map(q=>[q.start,q.end] as const):[]}
  captures.push(capture)
  try{p.onAcceptedSpans?.(structuredClone(capture))}catch{/* scoring never affects acceptance */}
  emit(p,{kind:"result",...row})
  return row
}
function distribution(data:number[]){
  if(!data.length) return null
  const sorted=data.sort((a,b)=>a-b)
  const median=(sorted[Math.floor((data.length-1)/2)]+sorted[Math.floor(data.length/2)])/2
  return {median,max:sorted.at(-1),p95:sorted[Math.ceil(data.length*.95)-1]}
}
function aggregate(rows:Awaited<ReturnType<typeof measure>>[],speaker:PublicTurn["speaker"],group:readonly number[]){
  const selected=rows.filter(r=>r.speaker===speaker)
  const byLevel=Object.fromEntries((["A","B","C"] as const).map(level=>{
    const set=selected.filter(r=>r.level===level)
    return [level,{...breakdown(set),posts:set.reduce((n,r)=>n+r.postCount,0),
      attempts:set.reduce((n,r)=>n+r.logicalAttempts,0),firstPassed:set.filter(r=>r.firstAttemptOk).length,
      elapsed:distribution(set.map(r=>r.elapsedMs)),accepted:distribution(set.filter(r=>r.finalOk).map(r=>r.elapsedMs)),
      overflowDeclaredRate:set.length&&level!=="A"?set.filter(r=>r.overflowDeclared).length/set.length:null,
      anyDeadlineRate:set.length?set.filter(r=>r.anyDeadline).length/set.length:null,
      finalDeadlineRate:set.length?set.filter(r=>r.code==="deadline").length/set.length:null}]
  }))
  function paired(first:Level,second:Level,initial:boolean){
    const counts={both:0,firstOnly:0,secondOnly:0,neither:0,missing:0}
    for(const pairId of group){
      const value=(level:Level)=>{
        const row=selected.find(r=>r.pairId===pairId&&r.level===level)
        return initial?row?.firstAttemptOk:row?.finalOk
      }
      const a=value(first),b=value(second)
      counts[a==null||b==null?"missing":a?b?"both":"firstOnly":b?"secondOnly":"neither"]++
    }
    return counts
  }
  return {byLevel,AC:paired("A","C",false),BCFirst:paired("B","C",true)}
}

export async function runLayer1PairedExtraction(p:Ports){
  const results:Awaited<ReturnType<typeof measure>>[]=[]
  const comparisons:Comparison[]=[],aiCOutcomes:Omit<Comparison,"A">[]=[],acceptedSpans:Capture[]=[]
  let completedPairs=0,partialPairs=0
  for(const pair of pairs) for(const s of speakerOrder(pair.pairId)) verifyStrategyRequestIdentity(pair[s])
  for(const pair of pairs){
    if(!p.budget.reservePair()) break
    try{
      for(const s of speakerOrder(pair.pairId)){
        const outcomes:Partial<Record<Level,Outcome>>={}
        for(const level of LAYER1_ORDER[pair.pairId-1]){
          const row=await measure(p,acceptedSpans,pair,s,level)
          if(s==="ai"&&level==="C") aiCOutcomes.push({pairId:pair.pairId,band:pair.band,C:row})
          results.push(row)
          outcomes[level]=row
          if(s==="ai"&&outcomes.A&&outcomes.C&&!comparisons.some(c=>c.pairId===pair.pairId))
            comparisons.push({pairId:pair.pairId,band:pair.band,A:outcomes.A,C:outcomes.C})
        }
      }
      completedPairs++
    }catch(e){
      if(!p.budget.stopped) throw e
      partialPairs++
      break
    }finally{p.budget.releasePair()}
  }
  const summary={completedPairs,partialPairs,unstartedPairs:pairs.length-completedPairs-partialPairs,
    postCount:p.budget.posts,diagnosticAbort:p.budget.stopped}
  emit(p,{kind:"summary",...summary})
  const ids=pairs.slice(0,completedPairs).map(p=>p.pairId)
  const completeGroup=completedPairs===12?ids:completedPairs>=6?ids.slice(0,6):[]
  const supplementalGroup=completedPairs===12?[]:ids.slice(6)
  function grouped(group:number[]){
    const rows=results.filter(r=>group.includes(r.pairId))
    return {human:aggregate(rows,"human",group),ai:aggregate(rows,"ai",group)}
  }
  return {...summary,results,acceptedSpans,comparisons,aiCOutcomes,
    bySpeaker:{balanced:grouped(completeGroup),supplemental:grouped(supplementalGroup),all:grouped(pairs.map(p=>p.pairId))},
    retreat:evaluateLongUtteranceRetreat(comparisons,{allC:aiCOutcomes,confirmedContextOnlyCopy:p.confirmedContextOnlyCopy}),
    classification:completedPairs<6?"descriptive_only":completedPairs===12?"balanced_full":"balanced_first_block",
    completeGroup,supplementalGroup}
}

const order=[
  {version:"A",strategy:"repair-first"},{version:"C",strategy:"bypass-enabled"},
  {version:"C",strategy:"repair-first"},{version:"A",strategy:"bypass-enabled"},
] as const
export const LAYER2_CELL_ORDER={3801:order,3802:[...order].reverse()}
type Seed=keyof typeof LAYER2_CELL_ORDER
type Gap="G1"|"G2"|"G3"|"G4"
type Opportunity=Gap|{gap:Gap,outcome:"passed"|"failed"|"unassessed"}
type DialoguePorts=Ports & {
  jev:Pick<JevChoiceTransport,"request"|"lastEvidence">
  observer?:Legacy["observer"]
  opportunities?:(turn:{seed:Seed,level:"A"|"C",strategy:typeof strategies[number],requestSeq:number,trace:object,state:unknown})=>readonly Opportunity[]
}
type Options={
  seeds:readonly Seed[]
  createCandidateRuntime:CreateCandidateTurnRuntime
  createLegacyRuntime?:(options:Legacy)=>V26Runtime
  ports:DialoguePorts
}
function agreements(state:unknown){
  if(!record(state)||!record(state.ledger)) return null
  return Object.entries(state.ledger).flatMap(([figure,entry])=>
    record(entry)&&entry.status==="agreed"?[JSON.stringify([figure,entry.name])]:[])
}
function observeTrace(trace:Record<string,unknown>,state:unknown,slots:readonly string[],turn:number){
  const research=record(trace.research)?trace.research:{}
  const pre=record(research.prestage)?research.prestage:{}
  const units=Array.isArray(research.units)?research.units.filter(record):[]
  const quotes=new Set(units.map(u=>u.id).filter(id=>typeof id==="string"&&id.startsWith("q_"+turn+"_")))
  function cites(value:unknown):boolean{
    if(typeof value==="string") return quotes.has(value)
    if(Array.isArray(value)) return value.some(cites)
    return record(value)&&Object.values(value).some(cites)
  }
  const judgment=record(state)&&Array.isArray(state.judgments)?state.judgments.at(-1):null
  const destination=record(trace.destination)?trace.destination:{}
  const index=slots.findIndex(slot=>slot===destination.figureId)
  const direction=record(pre.requests)&&record(pre.requests.direction)?pre.requests.direction:{}
  const choice=direction.kind==="advance"&&record(direction.requestedWork)?direction.requestedWork.kind:direction.kind
  function allowed(key:string,value:unknown){
    return typeof value==="string"&&choices[key].includes(value)?value:null
  }
  return {
    extractionSucceeded:units.some(u=>u.source==="terra"),
    guardOnly:units.length===1&&units[0].kind==="whole_utterance_guard",
    aiExtractionStatus:allowed("aiExtractionStatus",judgment?.extractionStatus),
    aiExtractionFailure:allowed("aiExtractionFailure",judgment?.extractionFailure),
    quoteOffered:quotes.size>0,
    quoteSelected:cites([pre.requests,pre.newIssues,pre.replies,pre.reobserve,pre.resolutions,pre.parentCoverage,
      pre.attention,research.plan,research.execution,trace.naming,trace.appliedNameLinks]),
    rootKind:allowed("rootKind",trace.root)??"other",directionChoice:allowed("directionChoice",choice),
    destinationKind:allowed("destinationKind",destination.kind)??"none",destinationSlotIndex:index<0?null:index,
  }
}
async function cell(options:Options,seed:Seed,{version:level,strategy}:typeof order[number]){
  const {ports:p}=options
  const meta={seed,level,strategy}
  const before=p.budget.posts,jevBefore=p.budget.jevCalls,costBefore=p.budget.costUsd
  const turns:Row[]=[],diagnostics:Row[]=[]
  const gaps:Record<Gap,number>={G1:0,G2:0,G3:0,G4:0}
  const outcomes={G1:{passed:0,failed:0},G2:{passed:0,failed:0},G3:{passed:0,failed:0},G4:{passed:0,failed:0}}
  const summary=()=>({...meta,turns,diagnostics,gaps,outcomes,completed:turns.length,missing:5-turns.length,
    postCount:p.budget.posts-before,jevCalls:p.budget.jevCalls-jevBefore,costUsd:p.budget.costUsd-costBefore,zeroStop:turns.length===5})
  if(p.budget.stopped) return summary()
  const {own,trial}=board(seed)
  const profile=profileFor(own)
  const baseProfileSha256=v36ParticipantProfileHash(profile,V38_PARTICIPANT_PROFILE)
  const turnMeta:Row={...meta}
  const t=transport(p,turnMeta)
  const observer=p.observer??createRotationMemoryObserver({own,
    project:()=>{
      const source=rotationMemorySource()
      if(!source) throw Error("missing_rotation_memory")
      return projectOwnFigures(trial,own.ownAnchors,source)
    },
    base:createLunaObserver(t,{timeoutMs:profile.timeouts.observationMs,researchLimits:{maxDeadlineMs:RESEARCH_MAX_DEADLINE_MS}})})
  const seen=new Set<string>()
  function diagnostic(speaker:PublicTurn["speaker"]){
    return ({eventId,requestSeq,stats}:ExtractionDiagnostic)=>{
      const key=JSON.stringify([eventId,requestSeq])
      if(seen.has(key)||p.budget.stopped) return
      seen.add(key)
      const row={...meta,kind:"diagnostic",speaker,requestSeq,totalMs:stats.totalMs,firstAttemptOk:stats.firstAttemptOk,
        finalOk:stats.finalOk,code:stats.finalCode,repairAttempted:stats.repairAttempted,repairedOk:stats.repairedOk}
      diagnostics.push(sanitizeDiagnosticRow(row,[p.config.apiKey]))
      emit(p,row)
      attemptRows(p,{...meta,speaker,requestSeq},stats)
    }
  }
  let trace:Record<string,unknown>={}
  let directionIndex:number|null=null,destinationIndex:number|null=null,directionAsked=false
  const destinationIndices=new Map<string,number>()
  let destinationField="human_destination"
  const shared:Legacy={own,strategy,rotationMode,profileSha256:baseProfileSha256,timeouts:profile.timeouts,
    observer,client:t,onJevTurnTrace(value){if(record(value)) trace=value},
    async jev(request,_stage,opts){
      p.budget.jev()
      const previous=p.jev.lastEvidence
      let answer:unknown
      try{answer=await p.jev.request(request,opts)}
      finally{
        const receipt=p.jev.lastEvidence
        if(!receipt||previous===receipt||receipt.model!=="typesafe/jev-1.14-20261014") p.budget.abort()
        p.budget.charge(receipt?.costUsd??null)
      }
      for(const [field,q] of Object.entries(request.questions)){
        if(field==="request_direction") directionAsked=true
        const value=record(answer)?answer[field]:null
        if(!record(value)||typeof value.choice!=="string") continue
        const index=Object.keys(q.criteria).indexOf(value.choice)
        if(index<0) continue
        if(field==="request_direction"){
          directionIndex=index
          const specified=/^advance_(\d+)_specified$/u.exec(value.choice)
          destinationField=specified?"request_destination_"+specified[1]:"human_destination"
        }
        if(field==="human_destination"||field.startsWith("request_destination_")) destinationIndices.set(field,index)
      }
      return answer
    }}
  const {profileSha256,participantDialogueProfile,onPersistInFlight,...common}=shared
  const runtime:V26Runtime=level==="A"?(options.createLegacyRuntime??createV36TurnRuntime)({...shared,participantDialogueProfile:V38_PARTICIPANT_PROFILE}):
    options.createCandidateRuntime({...common,baseProfileSha256,spec,sendOnce:t.sendOnce,onPersistInFlight:async()=>{},
      onHumanExtractionDiagnostic:diagnostic("human"),onAiExtractionDiagnostic:diagnostic("ai")})
  const events:{id:string,seq:number,speaker:PublicTurn["speaker"],text:string,nonReferential?:boolean}[]=[]
  function add(speaker:PublicTurn["speaker"],text:string){
    const seq=events.length+1,id="event-"+seq
    events.push({id,seq,speaker,text,...(seq===1&&{nonReferential:true})})
    return id
  }
  add("ai","よろしくね。まずどの形から話そうか？")
  const [cue,name]=seed===3801?["手鏡","ミラー"]:["ペンギン","ペンちゃん"]
  const script=[`まず${cue}みたいなのはそっちにもある？`,`じゃあそれは「${name}」で。`,`${name}で決まりでいい？`,"次は？","次のはそっちから一つ選んで教えて。"]
  try{
    let state=await runtime.initializePrivateState()
    for(const [i,text] of script.entries()){
      if(p.budget.stopped) break
      const prior=agreements(state)
      trace={}
      destinationField="human_destination"
      destinationIndices.clear()
      directionAsked=false
      directionIndex=destinationIndex=null
      const lastEventId=add("human",text),requestSeq=i+1
      turnMeta.requestSeq=requestSeq
      const start=now()
      const res=await runtime.runAiTurn({events,lastEventId,requestSeq,privateState:state})
      const runAiTurnMs=now()-start
      if(p.budget.stopped||!res.text.trim()||!runtime.completeDeferredAiExtraction) break
      add("ai",res.text)
      const published=now()
      state=await runtime.completeDeferredAiExtraction(res.privateState,events,undefined)
      const flushed=now()
      await t.flush()
      if(p.budget.stopped) break
      const current=agreements(state)
      destinationIndex=destinationIndices.get(destinationField)??null
      const retained=prior&&current?prior.filter(a=>current.includes(a)).length:null
      const row:Row={...meta,kind:"turn",requestSeq,runAiTurnMs,deferredMs:flushed-published,flushMs:now()-flushed,
        queueMs:null,nextInputWaitMs:null,agreementCount:current?.length??null,
        agreementsRetainedCount:retained,agreementsLostCount:prior&&retained!==null?prior.length-retained:null,
        agreementsAddedCount:current&&retained!==null?current.length-retained:null,
        agreementsPreserved:prior?.length&&current?retained===prior.length:null,
        ...observeTrace(trace,state,runtime.slots,events.length-1),directionAsked,directionIndex,destinationIndex,
        destinationApplied:trace.destination!=null,published:true,publishedLength:res.text.length,nextLedgerCount:null}
      if(i) turns[i-1].nextLedgerCount=current?.length??null
      turns.push(row)
      // Opportunities require an independent assessment of the actual divergent dialogue.
      const counted=new Set<Gap>()
      let assessments:readonly Opportunity[]=[]
      try{assessments=p.opportunities?.({...meta,requestSeq,trace:structuredClone(trace),state:structuredClone(state)})??[]}
      catch{/* unavailable external assessment must not stop dialogue */}
      for(const item of assessments){
        const g=typeof item==="string"?item:item.gap
        if(counted.has(g)||!Object.hasOwn(gaps,g)) continue
        counted.add(g)
        gaps[g]++
        if(typeof item!=="string"&&(item.outcome==="passed"||item.outcome==="failed")) outcomes[g][item.outcome]++
      }
    }
  }catch(e){
    if(e instanceof Error&&["unsafe_diagnostic_log","model_mismatch"].includes(e.message)) throw e
    // A stopped cell stays incomplete. Never retry or expose runtime errors.
  }finally{await t.flush()}
  for(const row of turns) emit(p,row)
  return summary()
}
export async function runLayer2PairedDialogue(options:Options){
  if(options.seeds[0]!==3801||options.seeds.length>2||options.seeds.length===2&&options.seeds[1]!==3802) throw Error("invalid_seed_order")
  const cells:Awaited<ReturnType<typeof cell>>[]=[]
  for(const seed of options.seeds) for(const entry of LAYER2_CELL_ORDER[seed]) cells.push(await cell(options,seed,entry))
  const opportunities=Object.fromEntries((["G1","G2","G3","G4"] as const).map(g=>{
    const count=cells.reduce((n,c)=>n+c.gaps[g],0)
    const passed=cells.reduce((n,c)=>n+c.outcomes[g].passed,0)
    const failed=cells.reduce((n,c)=>n+c.outcomes[g].failed,0)
    return [g,{count,assessed:passed+failed>0,passed,failed,unassessed:count-passed-failed}]
  }))
  const {budget}=options.ports
  const summary={zeroStop:cells.every(c=>c.zeroStop),orderEffectCaveat:options.seeds.length===1,
    diagnosticAbort:budget.stopped,postCount:budget.posts,jevCalls:budget.jevCalls,costUsd:budget.costUsd}
  emit(options.ports,{kind:"summary",...summary})
  return {...summary,cells,opportunities,paired:cells.filter(c=>c.level==="A"&&c.zeroStop&&cells.some(d=>
    d.level==="C"&&d.strategy===c.strategy&&d.seed===c.seed&&d.zeroStop)).length}
}

if(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href){
  if(process.argv[2]!=="--live") throw Error("explicit_live_mode_required")
  const dir=process.argv[4]
  if(process.argv[3]!=="--out"||!dir||dir.startsWith("-")) throw Error("output_directory_required")
  process.loadEnvFile()
  const config=loadConfig(process.env)
  if(config.provider!=="cloudflare"||config.baseUrl!=="https://dialogue-grounding-ai-proxy.kame-website.workers.dev/v1") throw Error("unexpected_endpoint")
  mkdirSync(dir,{mode:0o700})
  const reviews:CopyReview[]=[]
  const {acceptedSpans,...summary}=await runLayer1PairedExtraction({config,fetch,budget:createDiagnosticBudget(),
    emit:row=>console.log(JSON.stringify(row)),onContextOnlyCopy:r=>reviews.push(r)})
  if(acceptedSpans.length!==summary.results.length) throw Error("capture_count")
  const save=(name:string,data:string)=>writeFileSync(join(dir,name),data,{flag:"wx",mode:0o600})
  save("spans.jsonl",acceptedSpans.map(r=>JSON.stringify(r)+"\n").join(""))
  save("summary.json",JSON.stringify({...summary,reviews},null,2))
}
