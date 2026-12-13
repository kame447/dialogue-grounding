import { AIConnectionError } from "../dialogue-model/runtime/client.mjs"
import { EXTRACTION_CONTRACT_VERSION } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts"
import type { CandidateHumanUnit } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts"
import test from "node:test"
import assert from "node:assert/strict"
import { FROZEN_EXTRACTION_PAIRS as pairs, EXTRACTION_RUBRICS as rubrics, OVERFLOW_EXTRACTION_FIXTURES as overflow } from "../dialogue-model/runtime/diagnostics/v38-extraction-fixtures.ts"
import { alignPartition } from "../dialogue-model/runtime/jev-strategy-trial/extraction-partition.ts"
import { isWellFormedUtf16 } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts"
import type { ExtractionDiagnostic, CandidateTurnRuntimeOptions } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts"
import { EXTRACTION_SEMANTIC_CORE_INSTRUCTIONS } from "../dialogue-model/runtime/jev-strategy-trial/extraction-prompt.ts"
import { anchors, observationMemo, ownImage, slots } from './support/v26-scenarios/fixtures.ts';
import type { JevChoiceInput } from '../dialogue-model/runtime/local-grounding/jev-local-test.ts';
import { assertJevLimits } from '../dialogue-model/runtime/jev-strategy-trial/jev-limit-guard.ts';
import { createCandidateTurnRuntime } from '../dialogue-model/runtime/jev-strategy-trial/participant-runtime.ts';
import { createTrialTurns } from '../dialogue-model/runtime/jev-strategy-trial/turn.ts';
import { createTrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import type { TrialMemory } from '../dialogue-model/runtime/jev-strategy-trial/memory.ts';
import { buildRotationMemoryComparisonIndex } from '../dialogue-model/runtime/jev-strategy-trial/rotation-memory-comparison.ts';
import { V38_DEFAULT_VARIANT, v38Context } from '../dialogue-model/runtime/jev-strategy-trial/v38-variant.ts';
import { modern, scoreAcceptedSpansAgainstRubric as score, LAYER1_ORDER, LAYER2_CELL_ORDER, LEVEL_B_FORMAT_SUFFIX, assertSafeDiagnosticRow, buildLevelBMessages,
  createDiagnosticBudget, evaluateLongUtteranceRetreat as evaluate, runLayer1PairedExtraction as layer1,
  runLayer2PairedDialogue as layer2, speakerOrder, validateLevelBOutput, verifyStrategyRequestIdentity } from "../dialogue-model/runtime/diagnostics/v38-extraction-paired.ts"

test("24 synthetic targets, bands, Unicode and independent rubric anchors",()=>{
  assert.equal(pairs.length,12)
  assert.equal(Object.keys(rubrics).length,24)
  for(const [i,p] of pairs.entries()){
    assert.equal(p.pairId,i+1)
    assert.equal(p.band,["short","long","medium"][i%3])
    const text=p.ai.target.text
    if(p.band==="long"){
      assert.equal(text.length,[300,450,600,800][Math.floor(i/3)])
      assert.ok(text.split("\n").length>=3&&text.includes("「")&&text.includes("」"))
    }else assert.ok(p.band==="short"?text.length>0&&text.length<80:text.length>=80&&text.length<300)
    for(const c of [p.human,p.ai]){
      assert.ok(Object.isFrozen(c.target))
      assert.equal(c.caseId,(c===p.ai?"A":"H")+String(i+1).padStart(2,"0"))
      assert.ok(c.prefix.every(t=>t.turn<c.target.turn))
      for(const t of [...c.prefix,c.target]) assert.ok(isWellFormedUtf16(t.text)&&t.text.length<=(t.speaker==="ai"?12000:2000))
      const r=rubrics[c.caseId]
      assert.ok(r.acceptableSplits.length&&r.independentPoints.length)
      for(const units of [r.canonicalUnits,...r.acceptableSplits]){
        assert.ok(units.length>=1&&units.length<=5)
        assert.ok(alignPartition(c.target,units).ok,c.caseId)
      }
      for(const point of r.independentPoints) for(const part of point.mustMatchSubstrings) assert.ok(c.target.text.includes(part),c.caseId)
      assert.ok(verifyStrategyRequestIdentity(c))
    }
  }
  assert.deepEqual([pairs[1],pairs[4]].map(p=>p.human.target.text.length),[480,481])
  assert.deepEqual(overflow.map(o=>o.target.speaker),["human","ai"])
  for(const o of overflow){
    assert.ok(!(o.caseId in rubrics))
    assert.deepEqual(o.expected,{overflow:true,units:[]})
    assert.ok(o.target.text.split(/[。？]/u).length>=7)
  }
})
test("strategy drift fails closed before transport",()=>{
  assert.throws(()=>verifyStrategyRequestIdentity(pairs[0].ai,undefined,{
    "repair-first":()=>"request","bypass-enabled":()=>"request "
  }),/strategy_request_mismatch/)
})
test("B checks raw shape and ordered text before coordinates",()=>{
  const example=LEVEL_B_FORMAT_SUFFIX.match(/\{"overflow":false,.*?\]\}/u)![0]
  assert.ok(validateLevelBOutput({turn:1,speaker:"human",text:"原文の断片"},example).ok)
  const c=pairs[0].human
  const built=buildLevelBMessages(c)
  assert.ok(built.ok)
  assert.equal(built.messages[0].content,EXTRACTION_SEMANTIC_CORE_INSTRUCTIONS+LEVEL_B_FORMAT_SUFFIX)
  const valid={start:0,end:3,text:c.target.text}
  const check=(units:unknown[],over=false)=>validateLevelBOutput(c.target,JSON.stringify({overflow:over,units}))
  const failure=(out:ReturnType<typeof check>,code:string)=>{assert.ok(!out.ok);assert.equal(out.code,code)}
  assert.ok(check([valid]).ok)
  for(const change of [{start:1},{end:2}]) assert.deepEqual(check([{...valid,...change}]),{ok:false,code:"reported_span_mismatch",alignmentOk:true})
  for(const u of [{...valid,start:.5},{...valid,x:1},{...valid,text:" "},null,"次は？"]) failure(check([u]),"shape")
  failure(check([{...valid,start:2,text:"別"}]),"copy_mismatch")
  failure(check([{...valid,text:"次"}]),"tail_missing")
  failure(check([{start:1,end:3,text:"は？"},{start:0,end:1,text:"次"}]),"copy_mismatch")
  failure(check([],true),"unit_limit")
  failure(check(Array(6).fill(valid)),"unit_limit")
  failure(check([valid],true),"overflow_conflict")
  failure(check([]),"empty_units")
  failure(validateLevelBOutput(c.target,'{"units":[],"units":[]}'),"duplicate_key")
  const fence="\x60\x60\x60json\n"+JSON.stringify({overflow:false,units:[valid]})+"\n\x60\x60\x60"
  assert.ok(validateLevelBOutput(c.target,fence).ok)
  assert.ok(!validateLevelBOutput(c.target,fence,"proxy_strict").ok)
})
test("fixed permutations within blocks and coverage by band",()=>{
  assert.equal(LAYER1_ORDER.map(r=>r.join("")).join(" "),"ABC BCA CBA ACB CAB BAC BCA ABC CBA CAB BAC ACB")
  for(const start of [0,6]) assert.equal(new Set(LAYER1_ORDER.slice(start,start+6).map(String)).size,6)
  for(const id of pairs.map(p=>p.pairId)) assert.deepEqual(speakerOrder(id),id%2?["human","ai"]:["ai","human"])
  for(const band of ["short","medium","long"]) for(const pos of [0,1,2])
    assert.equal(new Set(pairs.filter(p=>p.band===band).map(p=>LAYER1_ORDER[p.pairId-1][pos])).size,3)
})

const config={apiKey:"offline-key",baseUrl:"https://offline.invalid"}
function mock(maxPosts=100){
  const rows:Record<string,unknown>[]=[]
  const ports={config,emit:(row:Record<string,unknown>)=>rows.push(row),budget:createDiagnosticBudget(maxPosts),
    sleep:async()=>{},fetch:async(_url:unknown,init?:RequestInit)=>{
      const {messages}=JSON.parse(String(init?.body))
      const system=messages[0].content,last=messages.at(-1).content
      const modern=system.startsWith(EXTRACTION_SEMANTIC_CORE_INSTRUCTIONS)
      const text=modern?JSON.parse(last).targetText:last
      const units=modern&&!system.endsWith(LEVEL_B_FORMAT_SUFFIX)?[text]:[{start:0,end:text.length,text}]
      return Response.json({model:"gpt-6.1-terra",choices:[{finish_reason:"stop",message:{content:JSON.stringify({overflow:false,units})}}]})
    }}
  return {ports,rows}
}
test("one shared run across strategies, full coverage and unused reservation release",async()=>{
  const {ports,rows}=mock()
  const run=await layer1(ports)
  assert.equal(run.classification,"balanced_full")
  assert.deepEqual(run.completeGroup,pairs.map(p=>p.pairId))
  assert.deepEqual(run.supplementalGroup,[])
  assert.equal(run.acceptedSpans.length,72)
  assert.equal(run.postCount,72)
  assert.equal(rows.filter(r=>r.kind==="post").length,72)
  assert.equal(run.completedPairs,12)
  assert.equal(run.results.length,72)
  assert.ok(run.results.every(r=>r.finalOk&&r.coverage===1&&r.omittedNonW===0&&r.overlapLength===0&&r.wholeOnly))
  assert.equal(run.retreat.status,"continue")
  assert.equal(run.bySpeaker.balanced.human.AC.both,12)
  assert.equal(run.bySpeaker.balanced.ai.BCFirst.both,12)
  assert.ok(!JSON.stringify(rows).includes("次は"))
})
test("physical retries consume 14 posts per pair and reserve before starting",async()=>{
  const {ports,rows}=mock()
  ports.fetch=async(_url,init)=>{
    const system=JSON.parse(String(init?.body)).messages[0].content
    if(!system.startsWith(EXTRACTION_SEMANTIC_CORE_INSTRUCTIONS)) return new Response(null,{status:503})
    return Response.json({model:"gpt-6.1-terra",choices:[{finish_reason:"stop",message:{content:'{"overflow":false,"units":["違う"]}'}}]})
  }
  const run=await layer1(ports)
  assert.equal(rows.filter(r=>r.kind==="post").reduce((n,r)=>n+Number(r.postCount),0),98)
  assert.equal(run.classification,"balanced_first_block")
  assert.equal(run.bySpeaker.balanced.ai.AC.neither,6)
  assert.equal(run.bySpeaker.supplemental.ai.AC.neither,1)
  assert.equal(run.bySpeaker.all.ai.AC.neither,7)
  assert.equal(run.postCount,98)
  assert.equal(rows.filter(r=>r.kind==="post").length,98)
  assert.equal(run.completedPairs,7)
  assert.deepEqual(run.completeGroup,[1,2,3,4,5,6])
  assert.deepEqual(run.supplementalGroup,[7])
  assert.ok(run.diagnosticAbort)
  assert.equal(run.results.length,42)
  assert.equal(run.unstartedPairs,5)
  assert.equal(run.partialPairs,0)
  const small=await layer1(mock(14).ports)
  assert.equal(small.classification,"descriptive_only")
  assert.equal(small.results.length,6)
  assert.ok(small.results.every(r=>r.finalOk))
})
type Comparison=Parameters<typeof evaluate>[0][number]
function results(c:number,a:number):Comparison[]{
  return pairs.map(({pairId,band})=>({pairId,band,A:{finalOk:pairId<=a},C:{finalOk:pairId<=c,code:pairId<=c?null:"shape"}}))
}
test("F-06 incomplete, absolute and relative holds, one vote per long target",()=>{
  assert.equal(evaluate(results(8,8)).status,"hold_overall")
  assert.equal(evaluate(results(9,9)).status,"continue")
  assert.equal(evaluate(results(9,10)).status,"hold_overall")
  const rows=results(12,9)
  rows[1].C={finalOk:false,code:"copy_mismatch",contextOnlyCopy:true,confirmedContextOnlyCopy:true}
  assert.equal(evaluate(rows).status,"continue")
  assert.equal(evaluate(rows).longVotes,1)
  rows[4].C={finalOk:false,code:"truncated",httpStatus:422}
  assert.equal(evaluate(rows).C.truncationRate,0)
  assert.equal(evaluate(rows).C.statuses[422],1)
  assert.equal(evaluate(rows.slice(0,6)).status,"pending_incomplete")
  for(const code of ["tail_missing","truncated","copy_mismatch","shape"]){
    rows[4].C={finalOk:false,code,confirmedContextOnlyCopy:code==="shape"}
    assert.equal(evaluate(rows.slice(0,5)).status,"retreat_to_boundary_anchor")
  }
  assert.throws(()=>evaluate([rows[1],rows[1]]))
})
test("closed scalar log schema",()=>{
  for(const row of [{text:"秘密"},{prompt:"x"},{image_url:"x"},{base64:"x"},{unknown:true},{caseId:"raw"},{code:"秘密"},
    {elapsedMs:{text:"x"}},{hash:"abc"},{level:"A",toJSON(){return "raw"}}]) assert.throws(()=>assertSafeDiagnosticRow(row),/unsafe_diagnostic_log/)
  assert.throws(()=>assertSafeDiagnosticRow({caseId:"A01"},["A01"]),/unsafe_diagnostic_log/)
  assertSafeDiagnosticRow({caseId:"A01",elapsedMs:0,finalOk:false,code:"json"})
})

type Options=Parameters<typeof layer2>[0]
function dialogue(maxPosts=100){
  const {ports,rows}=mock(maxPosts)
  let calls=0
  const jev:Options["ports"]["jev"]={
    get lastEvidence(){return evidence},
    async request(){
      evidence={callIndex:++calls,status:"ok",model:"typesafe/jev-1.14-20261014",responseId:null,latencyMs:1,costUsd:0.001,error:null}
      return null
    }
  }
  let evidence:typeof jev.lastEvidence=null
  function runtime(o:Pick<CandidateTurnRuntimeOptions,"client"|"jev"|"onHumanExtractionDiagnostic"|"onAiExtractionDiagnostic">){
    const state={ledger:{one:{status:"agreed",name:"仮名"}}}
    let seq=0
    function notify(human:boolean){
      const diagnostic={eventId:(human?"h":"a")+seq,requestSeq:seq,stats:{
        attempts:[],totalMs:1,firstAttemptOk:true,finalOk:true,finalCode:null,repairAttempted:false,repairedOk:null,
      }} as unknown as ExtractionDiagnostic
      const callback=human?o.onHumanExtractionDiagnostic:o.onAiExtractionDiagnostic
      callback?.(diagnostic)
      callback?.(diagnostic)
    }
    const unused=():never=>{throw Error("unexpected_method")}
    return {
      slots:[],initialPrivateState:unused,finalRequest:unused,getAttempts:unused,snapshotGraph:unused,
      profileSha256:"",snapshot:unused,clearInFlight:unused,restorePrivateState:unused,
      async initializePrivateState(){return state},
      async runAiTurn(){
        seq++
        notify(true)
        await o.client.complete([{role:"user",content:"模擬"}],{phase:"generation",timeoutMs:1000})
        await o.jev({state:"{}",questions:{}},"plan",{timeoutMs:1000})
        return {text:"了解",privateState:state}
      },
      async completeDeferredAiExtraction(){notify(false);return state as unknown as import("../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts").CandidateState}
    }
  }
  const options:Options={seeds:[3801],ports:{...ports,jev,opportunities:({requestSeq})=>requestSeq===2?["G2","G2"]:[]},
    createLegacyRuntime:runtime as Options["createLegacyRuntime"],createCandidateRuntime:runtime as Options["createCandidateRuntime"]}
  return {options,rows}
}
test("Layer 2 paired cells, both callbacks, null queue and per-cell counts",async()=>{
  assert.deepEqual(LAYER2_CELL_ORDER[3801].map(c=>c.version+c.strategy),["Arepair-first","Cbypass-enabled","Crepair-first","Abypass-enabled"])
  assert.deepEqual(LAYER2_CELL_ORDER[3802],[...LAYER2_CELL_ORDER[3801]].reverse())
  const {options}=dialogue()
  const run=await layer2(options)
  assert.equal(run.orderEffectCaveat,true)
  assert.equal(run.paired,2)
  assert.ok(run.zeroStop)
  assert.equal(run.postCount,20)
  assert.equal(run.jevCalls,20)
  assert.ok(Math.abs(run.costUsd-.02)<1e-8)
  assert.deepEqual(run.opportunities.G1,{count:0,assessed:false,passed:0,failed:0,unassessed:0})
  assert.deepEqual(run.opportunities.G2,{count:4,assessed:false,passed:0,failed:0,unassessed:4})
  for(const c of run.cells){
    assert.equal(c.completed,5)
    assert.equal(c.diagnostics.length,c.level==="C"?10:0)
    assert.equal(c.turns[3].nextLedgerCount,1)
    assert.ok(c.turns.every(t=>t.queueMs===null&&t.nextInputWaitMs===null&&t.agreementsPreserved===true))
  }
  const both=await layer2({...dialogue().options,seeds:[3801,3802]})
  assert.equal(both.paired,4)
  assert.equal(both.orderEffectCaveat,false)
  assert.equal(both.cells.length,8)
})
test("Layer 2 abort preserves missing cells and unknown cost stops further calls",async()=>{
  const run=await layer2(dialogue(6).options)
  assert.ok(run.diagnosticAbort)
  assert.equal(run.zeroStop,false)
  assert.equal(run.postCount,6)
  assert.deepEqual(run.cells.map(c=>c.completed),[5,1,0,0])
  assert.equal(run.paired,0)
  const budget=createDiagnosticBudget()
  assert.throws(()=>budget.charge(null))
  assert.throws(()=>budget.post())
  assert.throws(()=>budget.jev())
  const cost=createDiagnosticBudget(100,200,.1)
  cost.charge(.06)
  assert.throws(()=>cost.jev())
  assert.throws(()=>createDiagnosticBudget(100,0).jev())
})

test("late valid legacy response settles before release but cannot replace the failed retry",async()=>{
  const {ports,rows}=mock(14)
  const respond=ports.fetch
  let calls=0
  ports.fetch=async(url,init)=>{
    calls++
    if(calls===1) await new Promise(resolve=>setTimeout(resolve,3150))
    else if(calls===2) return new Response(null,{status:422})
    return respond(url,init)
  }
  const run=await layer1(ports)
  const first=run.results[0]
  assert.equal(first.finalOk,false)
  assert.equal(first.within6s,false)
  assert.equal(first.logicalAttempts,2)
  assert.equal(first.postCount,2)
  assert.equal(first.httpStatus,422)
  assert.ok(rows.some(r=>r.kind==="legacy_call"&&r.late===true&&r.code==="deadline"))
  assert.ok(rows.some(r=>r.kind==="post"&&r.late===true&&r.httpStatus===200))
  assert.equal(run.postCount,7)
})
test("A can accept partial coverage while B rejects incorrect coordinates alone",async()=>{
  const {ports}=mock(14)
  const respond=ports.fetch
  let calls=0
  ports.fetch=async(url,init)=>{
    calls++
    if(calls>2) return respond(url,init)
    const content=JSON.stringify({overflow:false,units:[{start:0,end:1,text:calls===1?"次":"次は？"}]})
    return Response.json({model:"gpt-6.1-terra",choices:[{finish_reason:"stop",message:{content}}]})
  }
  const [a,b,c]=(await layer1(ports)).results
  assert.ok(a.finalOk&&!a.alignmentOk)
  assert.equal(a.omittedNonW,2)
  assert.equal(a.coverage,1/3)
  assert.equal(b.code,"reported_span_mismatch")
  assert.equal(b.firstAttemptOk,false)
  assert.ok(b.alignmentOk&&c.finalOk)
})

test("distinct descriptions and frozen alternative boundaries",()=>{
  for(const group of [pairs.filter(p=>p.band==="long").map(p=>p.ai),[pairs[1].human,pairs[4].human]]){
    const seen=new Set<string>()
    for(const c of group) for(const sentence of c.target.text.split(/(?<=[。？！])/u).map(s=>s.trim()).filter(Boolean)){
      assert.ok(!seen.has(sentence),c.caseId)
      seen.add(sentence)
    }
  }
  assert.deepEqual(["A02","A05","A08","A11"].map(k=>rubrics[k].canonicalUnits.length),[1,2,3,2])
  assert.equal(pairs[5].ai.target.turn,3)
  for(const p of pairs) for(const c of [p.ai,p.human]){
    const r=rubrics[c.caseId]
    for(const units of r.acceptableSplits){
      const aligned=alignPartition(c.target,units)
      assert.ok(aligned.ok)
      const result=score(c.target,aligned.quotes.map(q=>[q.start,q.end]),r)
      assert.ok(result.exactMatch&&result.precision===1&&result.recall===1,c.caseId)
      if(c.caseId==="A03") assert.equal(result.matchedPoints,2)
    }
  }
  const h=pairs[2].human.target
  assert.equal(score(h,[[0,2],[2,18]],rubrics.H03).exactMatch,false)
  assert.equal(score(h,[[0,18]],rubrics.H03).underSplit,1)
  assert.equal(score(h,[],rubrics.H03).precision,null)
  assert.equal(score(h,[],rubrics.H03).recall,0)
  assert.equal(score(pairs[5].human.target,[[0,10],[10,22]],rubrics.H06).exactMatch,false)
})
function reply(content:string,finish_reason="stop",model="gpt-6.1-terra"){
  return Response.json({model,choices:[{finish_reason,message:{content}}]})
}
test("unpaired C votes survive abort, with independent numeric context review",async()=>{
  const {ports,rows}=mock()
  const respond=ports.fetch
  const copies:unknown[]=[]
  ports.fetch=async(url,init)=>{
    const {messages}=JSON.parse(String(init?.body))
    const last=messages.at(-1).content
    if(last===pairs[4].ai.target.text) return reply("{}","stop","mismatch")
    if(messages[0].content.startsWith(EXTRACTION_SEMANTIC_CORE_INSTRUCTIONS)&&!messages[0].content.endsWith(LEVEL_B_FORMAT_SUFFIX)){
      const {targetText}=JSON.parse(last)
      if(targetText===pairs[1].ai.target.text) return reply('{"units":["帆柱"]}')
      if(targetText===pairs[4].ai.target.text) return reply('{"overflow":false,"units":["別"]}')
    }
    return respond(url,init)
  }
  const run=await layer1({...ports,onContextOnlyCopy:r=>copies.push(r),onAcceptedSpans:r=>{
    if(r.spans.length) (r.spans as unknown as number[][])[0][0]=42
    throw Error("offline")
  }})
  assert.equal(run.completedPairs,4)
  assert.equal(run.retreat.longVotes,1)
  assert.equal(run.results.length,run.acceptedSpans.length)
  assert.deepEqual(run.acceptedSpans[0].spans,[[0,3]])
  assert.deepEqual(run.acceptedSpans.at(-1)?.spans,[])
  assert.equal(run.acceptedSpans.at(-1)?.level,"C")
  assert.deepEqual(copies,[{caseId:"A02",pairId:2,level:"C",speaker:"ai",attempt:1,contextOnlyCopyUnits:[{unitIndex:0,prefixTurnIndex:0}]}])
  assert.ok(!JSON.stringify(rows).includes("帆柱"))
  const checked=evaluate(run.comparisons,{allC:run.aiCOutcomes,confirmedContextOnlyCopy:{2:true}})
  assert.equal(checked.longVotes,2)
  assert.ok(checked.longRetreatTriggered&&!checked.overallHoldTriggered)
})
test("legacy parse and finish metadata survive recovery, declarations differ from excess",async()=>{
  const {ports,rows}=mock(14)
  const respond=ports.fetch
  let call=0
  ports.fetch=async(url,init)=>{
    switch(++call){
      case 1:return reply("{")
      case 2:return reply('{"units":[{"start":0,"end":3,"text":"次は？"}]}',"length")
      case 3:return reply('{"overflow":true,"units":[]}')
      case 4:return reply(JSON.stringify({overflow:false,units:Array(6).fill("a")}))
    }
    return respond(url,init)
  }
  const run=await layer1(ports)
  const calls=rows.filter(r=>r.kind==="legacy_call")
  assert.equal(calls[0].parseCode,"json")
  assert.equal(calls[1].finishReason,"length")
  assert.equal(calls[1].accepted,true)
  assert.deepEqual(run.results.slice(1,3).map(r=>[r.code,r.overflowDeclared]),[["unit_limit",true],["unit_limit",false]])
  for(const invalid of [{serviceTierServed:"X!"},{finishReason:"secret"},{spans:[[0,1]]}]) assert.throws(()=>assertSafeDiagnosticRow(invalid))
})
type Choose = (field: string, labels: string[]) => string | undefined;
function answers(request: JevChoiceInput, choose?: Choose) {
  assertJevLimits(request);
  return Object.fromEntries(Object.entries(request.questions).map(([field, { criteria }]) => {
    const labels = Object.keys(criteria);
    const choice = choose?.(field, labels) ?? labels[0];
    assert.ok(labels.includes(choice), field + ' missing ' + choice);
    return [field, { type: 'choice', choice, probabilities: Object.fromEntries(labels.map(label => [label, Number(label === choice)])) }];
  }));
}

test("real runtimes distinguish fallback, selected direction and actual destination",async()=>{
  const {options}=dialogue()
  const {ports}=options
  const receipt=ports.jev.request.bind(ports.jev)
  ports.jev.request=async<T>(input:JevChoiceInput|(()=>JevChoiceInput),opts?:Parameters<typeof receipt>[1])=>{
    const request=typeof input==='function'?input():input
    await receipt(request,opts)
    return answers(request,(field,labels)=>field==="request_direction"&&JSON.stringify(request.state).includes("次は？")
      ?labels.find(label=>request.questions[field].criteria[label].includes("次の別図形をこちらに選んでほしい")):undefined) as T
  }
  ports.fetch=async(_url,init)=>{
    const system=JSON.parse(String(init?.body)).messages[0].content
    return system.startsWith(EXTRACTION_SEMANTIC_CORE_INSTRUCTIONS)||system.startsWith("最新の相手")||system.startsWith("公開済み")
      ?new Response(null,{status:422}):reply("こちらでは角が二つだよ。")
  }
  ports.opportunities=({level,requestSeq})=>requestSeq===1?[{gap:"G1",outcome:level==="C"?"passed":"failed"}]:[]
  const run=await layer2({ports,seeds:[3801],createCandidateRuntime:createCandidateTurnRuntime})
  assert.ok(run.zeroStop)
  assert.equal(run.opportunities.G1.passed,2)
  assert.equal(run.opportunities.G1.failed,2)
  for(const c of run.cells){
    for(const turn of c.turns){
      assert.equal(turn.extractionSucceeded,false)
      assert.equal(turn.aiExtractionStatus,"unassessed")
      assert.equal(turn.quoteOffered,true)
      assert.equal(turn.guardOnly,c.level==="C")
    }
    const [a,b]=c.turns.slice(3)
    assert.equal(a.quoteSelected,true)
    assert.equal(a.directionChoice,"delegate_to_ai")
    assert.equal(a.directionIndex,b.directionIndex)
    assert.equal(a.destinationIndex,b.destinationIndex)
    assert.ok(a.destinationSlotIndex!=null&&b.destinationSlotIndex!=null)
    assert.notEqual(a.destinationSlotIndex,b.destinationSlotIndex)
  }
})

test("inner timeout counts even after a recovered first attempt",async()=>{
  const {ports,rows}=mock(14)
  const respond=ports.fetch
  let first=true
  ports.fetch=async(url,init)=>{
    if(first){first=false;throw new AIConnectionError("timeout")}
    return respond(url,init)
  }
  const run=await layer1(ports)
  const stats=run.bySpeaker.all.human.byLevel.A
  assert.equal(stats.anyDeadlineRate,1)
  assert.equal(stats.finalDeadlineRate,0)
  assert.equal(rows.find(r=>r.kind==="legacy_call")?.transportCode,"deadline")
  assert.equal(run.acceptedSpans[0].acceptedAttempt,2)
})

type Capture=Awaited<ReturnType<typeof layer1>>["acceptedSpans"][number]
async function replayFrozenDownstreamCase(capture:Capture){
  const {pairId,caseId,spans}=capture
  const {prefix,target}=pairs[pairId-1].human
  assert.equal(caseId,pairs[pairId-1].human.caseId)
  assert.ok(capture.finalOk&&capture.speaker==="human"&&capture.level==="C")
  const {turn,text}=target
  const aligned=alignPartition(target,spans.map(([a,b])=>text.slice(a,b)))
  assert.ok(aligned.ok)
  assert.deepEqual(aligned.quotes.map(q=>[q.start,q.end]),spans)
  const unit=(start:number,end:number,kind:CandidateHumanUnit["kind"]):CandidateHumanUnit=>({
    start,end,turn,text:text.slice(start,end),speaker:"human",id:`q_${turn}_${start}_${end}`,kind,source:"terra"
  })
  const semanticUnits=[...(spans.length===1?[]:spans.map(([a,b])=>unit(a,b,"semantic_unit"))),
    unit(0,text.length,"whole_utterance_guard")]
  const questionId=`q_1_0_${prefix[0].text.length}` as const
  const points=caseId==="H03"?["鳥の首","舟底"]:caseId==="H06"?["犬の耳"]:[]
  const prior:TrialMemory=createTrialMemory({
    newIssues:points.map((point,i)=>({id:"prior"+i,point,figures:[slots[i]],evidence:[questionId]})),
    qa:caseId==="H11"?[{id:"ask",questionQuoteId:questionId,issueId:null,figures:[],status:"open",answer:null}]:[],
  })
  let observations=0,extractions=0
  const choose:Choose=(field,labels)=>{
    if(field==="reobserve"&&["H02","H05","H08"].includes(caseId)) return labels[1]
    if(points.length){
      if(field==="new_gap_local_1") return "continues_0"
      if(field==="new_gap_local_2") return points.length===2?"continues_1":"explicit"
      if(field==="new_gap_local_3") return "same_as_units"
    }
    if(caseId==="H09"){
      const id=semanticUnits[0].id
      if(field==="partner_name_proposal") return "keep_"+id
      if(field==="referent_m_"+id.slice(2)) return spans.length===1?"figures_3":"figures_1"
      if(field==="partner_name_start") return "n_4"
      if(field==="partner_name_end") return "n_5"
    }
    if(field==="qa_0") return labels.find(k=>k.startsWith("mixed_"))
  }
  const turns=createTrialTurns({own:{ownAnchors:anchors,ownImage},observationMemo,
    comparisonIndex:buildRotationMemoryComparisonIndex(observationMemo),
    approval:{sha256:"synthetic",progressMode:"facts_and_judgment",planStateMode:"compact_with_evidence",
      timeouts:{localMs:1000,decisionMs:1000,generationMs:1000,observationMs:1000}}},
    {async jev(request){return answers(request,choose)},
      async generate(){return "こちらでは角が二つだよ。"},
      async extractSemanticUnits(){extractions++;throw Error("unexpected extraction")},
      async reobserve(){observations++;throw Error("unavailable")}},
    {agreedFixes:true,disableAutoMerge:true,strictPrestage:true,v38:v38Context(V38_DEFAULT_VARIANT,"relative_0")})
  const result=await turns.runTurn({task:"名前を決めよう。",publicTurns:[...prefix,target],prior,
    semanticUnits,extractionVersion:EXTRACTION_CONTRACT_VERSION},"repair-first")
  assert.equal(result.status,"published")
  assert.equal(extractions,0)
  return {observations,memory:result.state.memory,ids:semanticUnits.map(u=>u.id)}
}

test("G1–G4 replay uses captured C boundaries and only frozen prior evidence",async()=>{
  const {ports}=mock()
  const respond=ports.fetch
  ports.fetch=async(url,init)=>{
    const {messages}=JSON.parse(String(init?.body))
    const system=messages[0].content
    if(system.startsWith(EXTRACTION_SEMANTIC_CORE_INSTRUCTIONS)&&!system.endsWith(LEVEL_B_FORMAT_SUFFIX)){
      const {targetText}=JSON.parse(messages.at(-1).content)
      const c=pairs.find(p=>p.human.target.text===targetText)?.human
      if(c){
        const rubric=rubrics[c.caseId]
        const units=c.caseId==="H08"?rubric.acceptableSplits[1]:rubric.canonicalUnits
        return reply(JSON.stringify({overflow:false,units}))
      }
    }
    return respond(url,init)
  }
  const run=await layer1(ports)
  const replay=(id:string)=>replayFrozenDownstreamCase(run.acceptedSpans.find(r=>r.caseId===id&&r.level==="C")!)
  assert.equal((await replay("H02")).observations,1)
  assert.equal((await replay("H05")).observations,0)
  assert.equal((await replay("H08")).observations,1)
  for(const id of ["H03","H06"]){
    const {memory,ids}=await replay(id)
    assert.equal(memory.issues.length,2)
    assert.ok(memory.issues[0].evidence.includes(ids[0]))
    assert.ok(memory.issues[1].evidence.includes(ids[1]))
    assert.equal(memory.issues[1].id==="prior1",id==="H03")
  }
  const moon=await replay("H09")
  assert.deepEqual(moon.memory.naming.humanSources,[{quoteId:moon.ids[0],proposedBy:"human",figureId:slots[0],span:{start:4,end:5,name:"月"}}])
  const wholeRun=await layer1(mock().ports)
  const whole=await replayFrozenDownstreamCase(wholeRun.acceptedSpans.find(r=>r.caseId==="H09"&&r.level==="C")!)
  assert.deepEqual(whole.memory.naming.humanSources,[{quoteId:whole.ids[0],proposedBy:"human",figureId:null,span:{start:4,end:5,name:"月"}}])
  assert.deepEqual(whole.memory.naming.agreements,[])
  const mixed=await replay("H11")
  assert.deepEqual(mixed.memory.qa[0].answer,{polarity:"mixed",yesQuoteId:mixed.ids[0],noQuoteId:mixed.ids[1]})
})

test("a partial seventh pair never enters the balanced or supplemental groups",async()=>{
  const {ports}=mock()
  const respond=ports.fetch
  let calls=0
  ports.fetch=async(url,init)=>++calls===39?reply("{}","stop","mismatch"):respond(url,init)
  const run=await layer1(ports)
  assert.equal(run.completedPairs,6)
  assert.equal(run.partialPairs,1)
  assert.equal(run.bySpeaker.all.human.byLevel.C.count,7)
  assert.equal(run.bySpeaker.balanced.human.byLevel.C.count,6)
  assert.equal(run.bySpeaker.supplemental.human.byLevel.C.count,0)
  assert.equal(run.acceptedSpans.length,38)
})

test("unsent repair timeout retains the last posted attempt's overflow and copy evidence",async()=>{
  const {ports,rows}=mock()
  const copies:unknown[]=[]
  const input=pairs[0].human
  const meta={caseId:input.caseId,pairId:1,speaker:"human",level:"C"}
  const receipt={usage:{inputTokens:null,outputTokens:null},serviceTier:{requested:null,served:null}}
  let calls=0
  const transport={
    get logicalAttempts(){return calls},
    async sendOnce(){
      if(++calls===1) return {...receipt,kind:"ok",postCount:1,httpStatus:200,model:"gpt-6.1-terra",
        finishReason:"stop",refusal:"absent",text:'{"overflow":false,"units":["鳥"]}'} as const
      return {...receipt,kind:"timeout",postCount:0,httpStatus:null} as const
    },
  }
  const result=await modern(input,transport,"C",{...ports,onContextOnlyCopy:r=>copies.push(r)},meta)
  assert.equal(calls,2)
  assert.equal(result.code,"deadline")
  assert.equal(result.repairSkipped,"insufficient_time")
  assert.deepEqual(rows.map(r=>[r.kind,r.attempt,r.code,r.overflowDeclared]),[["attempt",1,"copy_mismatch",false]])
  assert.deepEqual(copies,[{...meta,attempt:1,contextOnlyCopyUnits:[{unitIndex:0,prefixTurnIndex:0}]}])
  assert.equal(result.overflowDeclared,false)
})
