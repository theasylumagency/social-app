import test from "node:test"
import assert from "node:assert/strict"
import { groundResearch, researchIssues, type ResearchDraft } from "../src/blueprints/social/brand-discovery/market-depth"
import { createBrandReasoner, type BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { compareMarkets, verifiedPeers } from "../src/blueprints/social/brand-discovery/markets"
import { directPresentation, sourcePresentation, validatePresentation } from "../src/blueprints/social/brand-discovery/presentation"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { materialDocument } from "../src/lib/brand/materials"
import { understanding } from "./brand-discovery-fixture"

const base = {
  key:"m1", name:"Repair", need:"Restore a damaged bag", offers:["o1"], supports:["o3"], affects:[],
  factors:{commercial:null, strategic:"Trust", potential:null, timing:null, errorRisk:"Delay"},
  why:"Consider restoration first", nextCheck:"Ask for a repair quote", plannedDepth:"comparison" as const,
  evidence:["local1"],
}
const second = {...base,key:"m2",name:"Parts",offers:["o2"],affects:["m1"],plannedDepth:"overview" as const,evidence:[]}
const input: ResearchDraft = {markets:[base,second],investigations:[]}
const refs = new Map([["local1","local1"],["international1","international1"]])
const check = (draft: ResearchDraft) => researchIssues(groundResearch(draft,refs,[]),3)
const detail = {marketKey:"m1",trend:"Survey last year",trendUrl:"https://source.example/study",
  unmetNeed:"Affordable maintenance",hypothesis:"Buyers avoid delays",counterEvidence:"Buyers consistently accept delays"}
const deep: ResearchDraft = {markets:[{...base,plannedDepth:"deep",evidence:["local1","international1"]}],investigations:[detail]}

test("a condition can support multiple purchases, but no purchase or reference may disappear silently", () => {
  assert.deepEqual(check(input),[])
  assert.deepEqual(check({...input,markets:[base]}),["Assign missing offers to their markets: o2"])
  assert.ok(researchIssues(undefined,3).length)
  for (const change of [{key:"m1"},{key:"other"},{affects:["m2"]},{affects:["m5"]},
    {offers:[]},{offers:["o2","o4"]},{supports:["o2"]}]) {
    assert.ok(check({...input,markets:[base,{...second,...change}]}).length)
  }
})

test("a plan and multiple listings alone cannot substitute for a traced investigation", () => {
  const full = groundResearch(deep,refs,[detail.trendUrl+"?utm_campaign=test"])[0]!
  assert.equal(full.coverage,"supported")
  assert.equal(full.depth,"deep")
  assert.deepEqual(full.investigation,detail)
  for (const url of [null,"https://source.example/other",detail.trendUrl+"?token=invalid"]) {
    const row = groundResearch(deep,refs,url ? [url] : [])[0]!
    assert.equal(row.depth,"comparison")
    assert.equal(row.coverage,"partial")
    assert.equal(row.investigation,undefined)
    assert.equal(row.factors.commercial,null)
  }
  assert.equal(groundResearch({...deep,investigations:[]},refs,[detail.trendUrl])[0]!.depth,"comparison")
  const other = {...detail,marketKey:"m2"}
  assert.equal(groundResearch({...deep,investigations:[other]},refs,[detail.trendUrl])[0]!.depth,"comparison")
})

test("technical evidence stands on its own and cannot manufacture a local comparison", () => {
  const spec = {...detail,trend:"Manual covers only the 32 mm version",trendUrl:"https://maker.example/manual",
    unmetNeed:"Matching a replacement",hypothesis:"Shaft size may limit options",counterEvidence:"A verified adapter fits"}
  const local = new Map([["local1","local1"]])
  const investigation:ResearchDraft = {markets:[{...base,plannedDepth:"deep"}],investigations:[spec]}
  const row=groundResearch(investigation,local,[spec.trendUrl])[0]!
  assert.equal(row.depth,"deep")
  assert.equal(row.coverage,"supported")
  assert.deepEqual(row.investigation,spec)
  const unverified=groundResearch(investigation,new Map(),[spec.trendUrl])[0]!
  assert.equal(unverified.depth,"deep")
  assert.equal(unverified.coverage,"unverified")
  assert.deepEqual(unverified.evidence,[])
  const partial=groundResearch({...deep,investigations:[spec]},local,[spec.trendUrl])[0]!
  assert.equal(partial.coverage,"partial")
  assert.deepEqual(partial.evidence,["local1"])
})

test("filtering a listing cannot move evidence from one buyer task to another", () => {
  const peer={name:"Shop",url:"https://shop.example/parts",offer:"Parts",price:null,contrast:"Order separately"}
  const review=verifiedPeers({...input,markets:[base,{...second,evidence:["local2"]}],
    local:[{...peer,url:peer.url+"/missing"},peer],international:[]},[peer.url],"https://own.example")
  const [first,other]=review.markets!
  assert.deepEqual(first?.evidence,[])
  assert.equal(first?.coverage,"unverified")
  assert.deepEqual(other?.evidence,["local1"])
  assert.equal(other?.depth,"overview")
  assert.equal(other?.coverage,"supported")
})

test("source presentation, director and material show the same scope even with a gap",async () => {
  const at="2027-01-01", website="https://own.example"
  const peer={name:"Shop",url:"https://shop.example/parts",offer:"Parts",price:null,contrast:"Order separately"}
  const review=verifiedPeers({...input,local:[peer],international:[]},[peer.url],website)
  const p=emptyDiscovery({website,notes:"",language:"ka"})
  const offer=understanding.offers[0]!
  p.understanding={...understanding,offers:[offer,{...offer,name:"Spare parts"},{...offer,name:"Advice"}]}
  p.marketReview={...review,checkedAt:at}
  p.sources=[{key:"website",title:"Source",text:offer.exactExcerpt,url:website,capturedAt:at}] as typeof p.sources
  p.evidence=[{key:"e1",sourceKey:"website",exactExcerpt:offer.exactExcerpt,statement:"Service"}] as typeof p.evidence
  const doc=sourcePresentation(p,1,at)
  const {title,lead,basis,refs,blocks}=doc
  const draft={title,lead,basis,refs,blocks}
  assert.deepEqual(validatePresentation(draft,doc.sources),[])
  const rows=blocks.find(b=>b.kind==="detail")!.rows
  assert.deepEqual(rows.map(r=>r.refs),[["local1"],[]])
  assert.match(rows[1]!.text,/ვერ გადამოწმდა/)
  await directPresentation(p,1,at,async <T,>(call: BrandModelCall) => {
    assert.equal(call.version,"director-presentation-v4")
    const data=call.input as {offerKeys:unknown[],marketReview:unknown}
    assert.equal(data.offerKeys.length,3)
    assert.deepEqual(data.marketReview,p.marketReview)
    return {...draft,questionKeys:[]} as T
  })
  const md=materialDocument({name:"Workshop",notes:"",website,created:at,observed:null,site:null,originals:[],
    correction:null,study:{revision:1,at,status:"ready",payload:p}})
  for(const part of ["თანმხლები პირობები — Advice","კომერციული მნიშვნელობა — უცნობია","გავლენა სხვა არჩევანზე — Repair",
    "ჩატარებული კვლევა — შედარებითი","ვერ გადამოწმდა","Ask for a repair quote"]) assert.ok(md.includes(part),part)
})

test("a trend can be cited separately without becoming another competitor", () => {
  const at="2027-01-01",website="https://own.example"
  const p=emptyDiscovery({website,notes:"",language:"ka"})
  p.understanding=understanding
  p.sources=[{key:"site",title:"About",text:"Repairs",url:website,capturedAt:at}] as typeof p.sources
  p.evidence=[{key:"e1",sourceKey:"site",exactExcerpt:"Repairs",statement:"Repairs"}] as typeof p.evidence
  const peer={name:"Shop",url:"https://shop.example/product",offer:"Parts",price:null,contrast:"Separate"}
  const foreign={...peer,url:"https://other.example/product"}
  const entries={...deep,local:[peer],international:[foreign]}
  for(const traced of [true,false]) {
    const urls=[peer.url,foreign.url,...(traced?[detail.trendUrl]:[])]
    p.marketReview={...verifiedPeers(entries,urls,website),checkedAt:at}
    const doc=sourcePresentation(p,1,at)
    assert.equal(doc.sources.some(s=>s.kind==="trend" && s.url===detail.trendUrl),traced)
    assert.equal(doc.blocks.find(b=>b.kind==="comparison")?.rows.length,2)
  }
})

test("a missing offer gets one correction using only the first search trace",async () => {
  const p=emptyDiscovery({website:"https://own.example",notes:"",language:"ka"})
  const offer=understanding.offers[0]!
  p.understanding={...understanding,offers:[offer,{...offer,name:"Parts"},{...offer,name:"Advice"}]}
  const peer={name:"Shop",url:"https://shop.example/product",offer:"Parts",price:null,contrast:"Separate",
    identity:{company:null,companyUrl:null,companyRole:"unknown",brand:"Shop",channel:"Shop"},
    position:{audience:null,appeal:null,acquisition:null}}
  let attempts=0
  const reason=createBrandReasoner(async()=>{}, {apiKey:"fixture",fetch:async(_url,init)=>{
    const req=JSON.parse(String(init!.body))
    const initial=++attempts===1
    if(initial) assert.equal(req.max_tool_calls,10)
    else {
      assert.equal(req.tools,undefined)
      assert.equal(req.max_tool_calls,undefined)
      assert.match(req.input,/missing offers.*o2/)
    }
    const result={...input,markets:initial?[base]:input.markets,local:[peer],international:[],comparisons:[],initiative:null}
    return Response.json({status:"completed",output:[
      ...(initial?[{type:"web_search_call",action:{sources:[{url:peer.url}]}}]:[]),
      {type:"message",content:[{type:"output_text",text:JSON.stringify(result)}]},
    ]})
  }})
  const review=await compareMarkets(p,reason,[],"2027-01-01")
  assert.equal(attempts,2)
  assert.equal(review.local.length,1)
  assert.equal(review.markets?.length,2)
  assert.equal(review.markets?.[0]?.depth,"comparison")
  assert.equal(review.markets?.[1]?.coverage,"unverified")
})
