import test from "node:test"
import assert from "node:assert/strict"
import { FROZEN_EXTRACTION_PAIRS as pairs, EXTRACTION_RUBRICS as rubrics, OVERFLOW_EXTRACTION_FIXTURES as overflow } from "../dialogue-model/runtime/diagnostics/v38-extraction-fixtures.ts"
import { alignPartition } from "../dialogue-model/runtime/jev-strategy-trial/extraction-partition.ts"
import { isWellFormedUtf16 } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts"
import type { ExtractionDiagnostic, CandidateTurnRuntimeOptions } from "../dialogue-model/runtime/jev-strategy-trial/extraction-contract.ts"
import { EXTRACTION_SEMANTIC_CORE_INSTRUCTIONS } from "../dialogue-model/runtime/jev-strategy-trial/extraction-prompt.ts"
import { LAYER1_ORDER, LAYER2_CELL_ORDER, LEVEL_B_FORMAT_SUFFIX, assertSafeDiagnosticRow, buildLevelBMessages,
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
  assert.equal(run.postCount,72)
  assert.equal(rows.filter(r=>r.kind==="post").length,72)
  assert.equal(run.completedPairs,12)
  assert.equal(run.results.length,72)
  assert.ok(run.results.every(r=>r.finalOk&&r.coverage===1&&r.omittedNonW===0&&r.overlapLength===0&&r.wholeOnly))
  assert.equal(run.retreat.status,"continue")
  assert.equal(run.bySpeaker.human.AC.both,12)
  assert.equal(run.bySpeaker.ai.BCFirst.both,12)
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
  assert.deepEqual(run.opportunities.G1,{count:0,assessed:false})
  assert.deepEqual(run.opportunities.G2,{count:4,assessed:true})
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
