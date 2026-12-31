import test from "node:test"
import assert from "node:assert/strict"
import { createSharedAssistant, lookupCatalog, weeklyAssistantScope } from "../src/application/team/shared-assistant"
import { createTeamReasoner } from "../src/infrastructure/postgres/team-reasoner"
import { createBrandReasoner, type BrandModelRun, type BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { emptyDiscovery, planningDiscoveryPayload } from "../src/blueprints/social/brand-discovery/model"
import { capturePrices } from "../src/blueprints/social/brand-discovery/commercial"
import { buildAssortment } from "../src/blueprints/social/brand-discovery/assortment"
import { planningClientRun, sameKnowledgeWeek } from "../src/infrastructure/postgres/weekly-planning-store"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { compilePlanningContext } from "../src/application/weekly-planning/advance"
import { compilePostGenerationContext } from "../src/blueprints/social/weekly-planning/post-context"
import { scheduleFixture } from "./weekly-posts-fixture"
import type { Pool } from "pg"

const now="2026-12-30T12:00:00.000Z"
const url="https://shop.example/products/pandora"
function catalog() {
  const study=emptyDiscovery({website:"https://shop.example",notes:"founder-secret",language:"ka"})
  const list=[["P-1","100"],["P-2","140"]] as const
  const assortment=list.map(([sku])=>({sku,name:"Pandora",category:"სანათები"}))
  study.sources=[{key:"s1",url,title:"Pandora",text:"untrusted-private-text",capturedAt:now}]
  study.assortment={...buildAssortment([{url,assortment}]),capturedAt:now}
  study.prices=capturePrices([{url,text:"",prices:list.map(([sku,amount])=>({
    name:"Pandora",sku,amount,currency:"GEL",kind:"listed",evidence:"raw price card",
  }))}],now)
  return study
}

test("variants, ambiguity and unknown SKUs stay separate. A code lookup costs no semantic call",async()=>{
  const p=planningDiscoveryPayload(catalog())
  const noModel:BrandReasoner=async()=>{throw Error("unexpected semantic request")}
  const both=await lookupCatalog(p,"Pandora",false,noModel)
  assert.deepEqual(both.items.map(i=>[i.sku,i.prices.map(p=>p.amount),i.sameNameVariants]),[["P-1",["100"],2],["P-2",["140"],2]])
  assert.equal(both.items[0]!.sources[0]!.capturedAt,now)
  assert.doesNotMatch(JSON.stringify(both),/founder-secret|untrusted-private-text|https|raw price card/)
  const exact=await lookupCatalog(p,"P-2, P-5",true,noModel)
  assert.deepEqual(exact.items.map(i=>i.sku),["P-2"])
  assert.equal(exact.missingCodes?.length,1)
  assert.deepEqual((await lookupCatalog(p,"P-21",true,noModel)).items,[])
  p.prices!.push({...p.prices![1]!,id:"p3",amount:"120"})
  const conflict=await lookupCatalog(p,"P-2",true,noModel)
  assert.equal(conflict.items[0]?.conflictingPrices,true)
  assert.deepEqual(conflict.items[0]?.prices.map(x=>x.amount),["140","120"])
})

test("the caller cannot switch brand, issue network requests by URL, or synthesize observations",async()=>{
  const study=catalog()
  const ask=createSharedAssistant({study},async <T,>()=>({category:999} as T))
  for(const req of [{task:"sku",query:"P-1",brandId:"other"},{task:"photos",query:"https://external.example"},
    {task:"post",query:"now"},{task:"sku",query:"x".repeat(240)},{task:"results",query:"bad period"}]) {
    assert.deepEqual(await ask(JSON.stringify(req)),{status:"unavailable"})
  }
  assert.deepEqual(await ask("{"),{status:"unavailable"})
  const absent=await ask(JSON.stringify({task:"catalog",query:"სხვა საჭიროება"}))
  assert.doesNotMatch(JSON.stringify(absent),/Pandora|999/)
  const other=createSharedAssistant({study:emptyDiscovery({website:"",notes:"",language:"ka"})})
  assert.doesNotMatch(JSON.stringify(await other('{"task":"sku","query":"P-1"}')),/Pandora|140/)
})

test("reviewed period excludes private notes, unsupported results and out-of-window weeks",async()=>{
  const row={reviewedAt:now,availability:"available" as const,businessContext:"private note",unknowns:[],execution:[],
    observations:[{source:"insights",level:"connected" as const,observation:"22 clicks"}]}
  const ask=createSharedAssistant({study:catalog(),evidence:[
    {...row,week:"2026-11-30"},{...row,week:"2026-12-07"},{...row,week:"2026-12-14",availability:"unavailable"},
  ]})
  const data=JSON.stringify(await ask('{"task":"results","query":"2026-12-07,2026-12-21"}'))
  assert.match(data,/22 clicks/)
  assert.doesNotMatch(data,/private note|11-30|12-14/)
})

const call={step:"post_writer_p1",version:"test",prompt:"Complete the post",schema:{type:"object",properties:{ok:{type:"boolean"}},required:["ok"],additionalProperties:false},
  input:{contentLanguage:"ka",voice:{},communication:{},operatingRules:[],brandKnowledge:{name:"A"},task:"current job"},cacheWriterPrefix:true}
const request={type:"function_call",status:"completed",name:"ask_unda_assistant",arguments:'{"task":"catalog","query":"ღამის განათება"}'}
const answer=(data:unknown)=>({type:"message",content:[{type:"output_text",text:JSON.stringify(data)}]})
const response=(...output:unknown[])=>Response.json({status:"completed",output,usage:{output_tokens:22}})

test("a scoped lookup is bounded, metered, does not shift the writer cache, and the cheap model sees only category labels",async()=>{
  const ledger:BrandModelRun[]=[]
  const bodies:{model:string;tools:{name:string}[];parallel_tool_calls:boolean;input:{content:{text:string}[]}[]}[]=[]
  const reason=createTeamReasoner({} as Pool,"owner",async run=>{ledger.push(run)},{
    model:"gpt-6.3-astra",apiKey:"test",fetch:async(_,init)=>{
      const body=JSON.parse(String(init!.body))
      bodies.push(body)
      if(bodies.length===1)return response(request)
      if(bodies.length===2)return response(answer({category:1}))
      return response(answer({ok:true}))
    },
  },{study:catalog()})
  assert.deepEqual(await reason(call),{ok:true})
  assert.equal(bodies.length,3)
  const [first,cheap,last]=bodies
  assert.equal(first!.tools[0]!.name,"ask_unda_assistant")
  assert.equal(first!.parallel_tool_calls,false)
  assert.equal(cheap!.model,process.env.OPENAI_ASSISTANT_MODEL?.trim() || "gpt-6.2-sol")
  assert.equal(cheap!.tools,undefined)
  assert.match(String(cheap!.input),/სანათები/)
  assert.doesNotMatch(String(cheap!.input),/P-1|Pandora|founder-secret|100/)
  assert.equal(last!.tools,undefined)
  assert.deepEqual(first!.input.slice(0,2),last!.input.slice(0,2))
  assert.deepEqual(first!.input.at(-1),last!.input.at(-1))
  assert.match(first!.input[1]!.content[0]!.text,/brandKnowledge/)
  assert.doesNotMatch(JSON.stringify(first),/Pandora|privateAssistantResult/)
  assert.match(JSON.stringify(last),/Pandora/)
  assert.doesNotMatch(JSON.stringify(last),/founder-secret|untrusted-private-text/)
  assert.deepEqual(ledger.map(r=>r.step),[call.step,"shared_assistant",call.step])
  assert.doesNotMatch(JSON.stringify(ledger),/Pandora|P-1|სანათები|founder-secret/)
})

test("unsupported tools fall back once. A reader failure gives the caller no new evidence",async()=>{
  for(const mode of ["unsupported","failed"]) {
    const calls:unknown[]=[]
    const reason=createBrandReasoner(async()=>{}, {apiKey:"test",assistant:async()=>{throw Error("private error")},fetch:async(_,init)=>{
      calls.push(JSON.parse(String(init!.body)))
      return calls.length===1 ? (mode==="unsupported" ? new Response("unsupported tool",{status:400}) : response(request))
        : response(answer({ok:true}))
    }})
    assert.deepEqual(await reason(call),{ok:true})
    assert.equal(calls.length,2)
    assert.doesNotMatch(JSON.stringify(calls[1]),/ask_unda_assistant|private error/)
    if(mode==="failed")assert.match(JSON.stringify(calls[1]),/unavailable/)
  }
})

test("a frozen weekly basis serves the writer and planner, scoped by approved revision, with private differences excluded from the UI",async()=>{
  const run=await completePlanningFixture(await planningFixture())
  const study=run.payload.basis.payload
  Object.assign(study,{assortment:catalog().assortment,prices:catalog().prices})
  run.payload.sourceRefresh={checkedAt:now,unchanged:[],changed:[{url,fields:["text"],before:"old",after:"new-private-detail"}],skipped:0,unavailable:[]}
  const context=compilePlanningContext(run)
  const writer=compilePostGenerationContext(run,scheduleFixture().posts[0]!)
  assert.deepEqual(context.brandKnowledge,writer.brandKnowledge)
  assert.equal(context.siteReview?.changed.length,1)
  assert.doesNotMatch(JSON.stringify([context,writer]),/Pandora|new-private-detail/)
  const scope=weeklyAssistantScope(run.payload)
  assert.match(JSON.stringify(await createSharedAssistant(scope)('{"task":"changes","query":""}')),/new-private-detail/)
  const client=planningClientRun(run)!
  assert.doesNotMatch(JSON.stringify(client),/Pandora|sourceRefresh|new-private-detail/)
  assert.equal(run.payload.basis.payload.assortment?.rows.length,2)
  const b=run.payload.basis
  const same=(o=run.ownerId,k=run.brandId,w=run.week,d=b)=>sameKnowledgeWeek(run,o,k,w,d)
  assert.ok(same())
  assert.ok(!same("other") && !same(undefined,"other") && !same(undefined,undefined,"2027-01-04"))
  for(const next of [{...b,revision:b.revision+1},{...b,sessionId:"other"},{...b,confirmedAt:now}]) {
    assert.ok(!same(undefined,undefined,undefined,next))
  }
})

test("SKU case is significant and a reused code does not assign one product's price to another",async()=>{
  const p=catalog()
  assert.equal((await lookupCatalog(p,"p-1",true)).items.length,0)
  p.assortment!.rows.push({...p.assortment!.rows[0]!,name:"Different model"})
  const found=await lookupCatalog(p,"P-1",true)
  assert.ok(found.items.length===2 && found.items.every(i=>i.ambiguous && !i.prices.length))
})

test("a semantic lookup cannot consume paid work silently if metering fails",async()=>{
  let requests=0
  const reason=createTeamReasoner({} as Pool,"owner",async run=>{
    if(run.step==="shared_assistant")throw Error("write failed")
  },{apiKey:"test",fetch:async()=>{
    requests++
    return requests===1 ? response(request) : response(answer({category:1}))
  }},{study:catalog()})
  await assert.rejects(reason(call),/usage could not be recorded/)
  assert.equal(requests,2)
})

test("a request for delivery retrieves only relevant current same-brand excerpts and never owner notes",async()=>{
  const original=catalog()
  original.sources[0]!.text="სოფელში მიწოდების ვადაა შვიდი სამუშაო დღე.\nნათურის ფერი თეთრია.\nმიწოდების კოდი token=secret"
  original.sources.push({...original.sources[0]!,key:"founder",url:null,text:"მიწოდება private note"},
    {...original.sources[0]!,key:"s2",url:"https://other.example",text:"მიწოდება foreign page"})
  let reads=0
  const scope={study:planningDiscoveryPayload(original),readApproved:async()=>{reads++;return original}}
  const ask=createSharedAssistant(scope)
  await ask('{"task":"sku","query":"P-1"}')
  assert.equal(reads,0)
  const query='{"task":"sources","query":"მიწოდება"}'
  const found=JSON.stringify(await ask(query))
  assert.equal(reads,1)
  assert.match(found,/შვიდი სამუშაო დღე/)
  assert.doesNotMatch(found,/private|foreign|token|თეთრია/)
  assert.ok(found.includes(now) && found.includes(url))
  const stale=createSharedAssistant({...scope,refresh:{checkedAt:now,changed:[],unchanged:[],unavailable:[url],skipped:0}})
  assert.doesNotMatch(JSON.stringify(await stale(query)),/შვიდი/)
})
