import test from "node:test"
import assert from "node:assert/strict"
import { analyzeBuyerDecisions } from "../src/application/brand-discovery/buyer-coverage"
import { createBrandReasoner, type BrandModelRun } from "../src/infrastructure/models/brand-reasoning"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { BUYER_SCHEMA, buyerPriceOwners, makeBuyerInput, validateBuyerResearch } from "../src/blueprints/social/brand-discovery/commercial"
import { buildAssortment } from "../src/blueprints/social/brand-discovery/assortment"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { understanding } from "./brand-discovery-fixture"

const input={
  business:"workshop", positioning:"service", audiences:[], observations:[], constraints:[], channelAssessments:[],
  offers:Array.from({length:9},(_,i)=>({offerKey:"o"+(i+1),name:"item"+(i+1),description:"offer"})),
  prices:{status:"observed_only" as const,capturedAt:"2026-12-29T10:00:00Z",omitted:0,items:[
    {name:"item9",kind:"listed" as const,amount:"85",currency:"GEL",id:"p1"},
  ]},
}
const row=(decisionKey:string,priceIds:string[])=>({
  decisionKey,priceIds,buyer:"owner",question:"Worth it?",alternatives:["repair"],noPurchase:"wait",value:"use",
  priceReasoning:"Compare total costs.",trust:"inspect",timing:"later",marketComparison:"Check both.",firstTest:"test",disconfirm:"none",
})
const coverage:Record<string,string[]>=Object.fromEntries(input.offers.map(o=>[o.offerKey,["d1"]]))
coverage.o9=["d2"]
coverage.o5=["d1","d2"]
const decisions=[row("d2",["p1"]),row("d1",[])]
function direct({decisionKey,...analysis}:ReturnType<typeof row>,offerKeys:string[]) {
 assert.ok(decisionKey)
 return {...analysis,offerKeys}
}
function simulate(...proposals:unknown[]){
 const runs:BrandModelRun[]=[]
 const calls:{input:string,text:{format:{schema:Record<string,unknown>}}}[]=[]
 const reason=createBrandReasoner(async r=>{runs.push(r)},{apiKey:"local-fixture",extendedStudy:true,fetch:async(_,options)=>{
    calls.push(JSON.parse(String(options?.body)))
    return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(proposals.shift())}]}]})
 }})
 return {runs,calls,execute:(source:Parameters<typeof analyzeBuyerDecisions>[1]=input)=>analyzeBuyerDecisions(reason,source)}
}
test("nine lines require nine explicit assignments and survive reordering and shared decisions",async()=>{
 const {execute,calls,runs}=simulate({coverage,decisions})
 const result=await execute()
 assert.equal(runs.length,1)
 assert.equal(runs[0]!.promptVersion,"buyer-coverage-v5")
 assert.deepEqual(validateSchema(result,BUYER_SCHEMA),[])
 assert.deepEqual(validateBuyerResearch(result,input),[])
 assert.deepEqual(result.decisions[0]!.offerKeys,["o5","o9"])
 assert.deepEqual(result.decisions[1]!.offerKeys,input.offers.slice(0,8).map(o=>o.offerKey))
 assert.ok(!JSON.stringify(result).includes("decisionKey"))
 for (const {offerKey} of input.offers) {
   const broken={...coverage}
   delete broken[offerKey]
   assert.match(validateSchema({coverage:broken,decisions},calls[0]!.text.format.schema).join(" "),/required/)
 }
})
test("the first request includes exact price ownership and rejects invented IDs before semantic review",async()=>{
 const item=input.prices.items[0]!
 const source={...input,prices:{...input.prices,items:[
  item,{...item,id:"p2",name:" ITEM9 ",currency:"USD"},{...item,id:"p3",name:"item1"},{...item,id:"p4",name:"item"},
 ]}}
 const proposal={coverage,decisions:[row("d1",["p3"]),row("d2",["p2"])]}
 const {execute,calls,runs}=simulate(proposal)
 const result=await execute(source)
 assert.equal(runs.length,1)
 const request=JSON.parse(calls[0]!.input)
 assert.deepEqual(request.priceIdsByOffer,{o1:["p3"],o9:["p1","p2"]})
 assert.deepEqual(request.prices,source.prices)
 assert.deepEqual(result.decisions.map(d=>d.priceIds),[["p3"],["p2"]])
 const invented={coverage,decisions:[row("d1",["p5"]),row("d2",["p2"])]}
 assert.match(validateSchema(invented,calls[0]!.text.format.schema).join(" "),/priceIds.*invalid enum/)
 const missing={coverage,decisions:[row("d1",[]),row("d2",["p2"])]}
 const omitted=simulate(missing)
 await omitted.execute(source)
 assert.equal(omitted.runs.length,1)
})
test("ambiguous names stay unassigned and absent prices cannot generate references",async()=>{
 const duplicate={...input,offers:input.offers.map(o=>o.offerKey==="o1"?{...o,name:"item9"}:o)}
 const trial=simulate({coverage,decisions})
 await trial.execute(duplicate)
 assert.ok(!Object.hasOwn(JSON.parse(trial.calls[0]!.input),"priceIdsByOffer"))
 const noPrices=simulate({coverage,decisions:[row("d2",[]),row("d1",[])]})
 await noPrices.execute({...input,prices:null})
 assert.match(validateSchema({coverage,decisions},noPrices.calls[0]!.text.format.schema).join(" "),/priceIds.*invalid item count/)
})
test("a large catalogue stays in the source data only and every reference is checked",async()=>{
 const items=Array.from({length:209},(_,i)=>({...input.prices.items[0]!,id:"p"+(i+1),name:i===208?"item9":"variant"+i}))
 const source={...input,prices:{...input.prices,items}}
 const trial=simulate({coverage,decisions:[row("d2",["p209"]),row("d1",[])]})
 await trial.execute(source)
 assert.ok(!JSON.stringify(trial.calls[0]!.text.format.schema).includes("p209"))
 assert.deepEqual(JSON.parse(trial.calls[0]!.input).priceIdsByOffer,{o9:["p209"]})
 const invalid={coverage,decisions:[row("d2",["p209","p210"]),row("d1",[])]}
 await assert.rejects(simulate(invalid,invalid).execute(source),/Unknown priceId/)
})
test("only a model repair can supply a missing line",async()=>{
 const {execute,runs}=simulate({coverage:{...coverage,o4:undefined},decisions},{coverage,decisions})
 const result=await execute()
 assert.match(runs[0]!.validationErrors.join(" "),/coverage.o4: required/)
 assert.equal(runs.length,2)
 assert.ok(result.decisions[1]!.offerKeys.includes("o4"))
})
test("reject fabricated, duplicated and orphaned assignments, cross-offer prices and clipped answers",async()=>{
 for(const bad of [
  {coverage:{...coverage,o4:["d7"]},decisions},{coverage:{...coverage,o2:["d1","d1"]},decisions},
  {coverage,decisions:[...decisions,row("d3",[])]},{coverage,decisions:[...decisions,row("d2",[])]},
  {coverage,decisions:[row("d2",[]),row("d1",["p1"])]},
  {coverage,decisions:[{...decisions[0],buyer:"x".repeat(480)},decisions[1]]},
  {coverage:{...coverage,o9:[]},decisions},
 ])await assert.rejects(simulate(bad,bad).execute(),/MODEL_CONTRACT/)
})

test("a price is optional even when one is available, with no geography or price boilerplate", async()=>{
 const unrelated={...input,prices:{...input.prices,items:[{...input.prices.items[0]!,name:"საწველი აპარატი"}]}}
 const bare={...row("d1",[]),priceReasoning:"",marketComparison:""}
 const paid=simulate({coverage,decisions:[bare,{...bare,decisionKey:"d2"}]})
 await paid.execute(unrelated)
 assert.equal(paid.runs.length,1)
 const plain={...unrelated,channelAssessments:undefined}
 const single=simulate({decisions:[direct(bare,input.offers.map(o=>o.offerKey))]})
 await single.execute(plain)
 assert.equal(single.runs[0]!.promptVersion,"buyer-decision-v3")
 assert.equal(single.runs.length,1)
 const cited={coverage,decisions:[{...bare,priceIds:["p1"]},{...bare,decisionKey:"d2"}]}
 await assert.rejects(simulate(cited,cited).execute(unrelated),/Explain how the cited price/)
})

function catalogue() {
 const site="https://store.example/catalog"
 const p=emptyDiscovery({website:site,language:"ka",notes:""})
 p.understanding={...understanding,offers:["მოტობლოკები","საწველი აპარატები"].map(name=>({...understanding.offers[0]!,name}))}
 const item={name:"AP 200",sku:"A1",category:"საწველი აპარატები"}
 p.prices=[{...input.prices.items[0]!,name:item.name,sku:item.sku,kind:"listed",capturedAt:input.prices.capturedAt,url:site+"#card",evidence:"AP 200"}]
 p.assortment=buildAssortment([{url:site,assortment:[item]}])
 return {site,p,item}
}

test("same listing and category bind the price to its offer on both paths without leaking source data",async()=>{
 const {p,site}=catalogue()
 const source=makeBuyerInput(p,[])
 const paidCoverage={o1:["d1"],o2:["d2"]}
 const assigned={coverage:paidCoverage,decisions:[row("d1",[]),row("d2",["p1"])]}
 const plain={decisions:assigned.decisions.map((d,i)=>direct(d,["o"+(i+1)]))}
 for(const paid of [true,false]){
   const request=paid?{...source,channelAssessments:[]}:source
   const trial=simulate(paid?assigned:plain)
   await trial.execute(request)
   const sent=JSON.parse(trial.calls[0]!.input)
   assert.deepEqual(sent.priceIdsByOffer,{o2:["p1"]})
   assert.ok(!("categoryOwners" in sent))
   assert.ok(!trial.calls[0]!.input.includes(site))
   const bad=structuredClone(paid?assigned:plain)
   bad.decisions[0]!.priceIds=["p1"]
   await assert.rejects(simulate(bad,bad).execute(request),/different offer/)
 }
})

test("mixed categories, different sources and conflicting variants cannot establish ownership",()=>{
 const {site,p,item}=catalogue()
 for (const page of [
   {url:site,assortment:[item,{...item,category:"მოტობლოკები"}]},
   {url:site,assortment:[{...item,sku:"a1"}]},
   {url:site,assortment:[{...item,name:"AP 201"}]},
   {url:site+"/elsewhere",assortment:[item]},
 ]) {
   p.assortment=buildAssortment([page])
   assert.equal(buyerPriceOwners(makeBuyerInput(p,[])).size,0)
 }
})

test("a repeated placeholder does not constitute research, individual unknowns stay valid",async()=>{
 const placeholder={...row("d1",[]),question:"უცნობია?",value:"უცნობია.",firstTest:"უცნობია",disconfirm:"უცნობია."}
 const blank={coverage:Object.fromEntries(input.offers.map(o=>[o.offerKey,["d1"]])),decisions:[placeholder]}
 const good={...blank,decisions:[{...row("d1",[]),trust:"უცნობია.",timing:"უცნობია."}]}
 const {execute,runs}=simulate(blank,good)
 await execute()
 assert.equal(runs.length,2)
 assert.match(runs[0]!.validationErrors.join(" "),/placeholder/)
 assert.deepEqual(runs[1]!.validationErrors,[])
})

test("a single price code swapped for a different listed amount is caught without inferring a product by price",async()=>{
 const item=input.prices.items[0]!
 const observed={...input,prices:{...input.prices,items:[
   {...item,name:"AGRI 177C-M",amount:"1600.00"},
   {...item,name:"საწველი აპარატი",id:"p2",amount:"1450.00"},
 ]}}
 for (const quote of ["1 600 ლარი","1600.00 GEL","1\u00a0600 ₾"]) {
   const priceReasoning="AGRI 177C-M-ის მითითებული ფასი იყო "+quote+"."
   const proposal=(id:string)=>({coverage,decisions:[{...row("d1",[id]),priceReasoning},row("d2",[])]})
   const trial=simulate(proposal("p2"),proposal("p1"))
   await trial.execute(observed)
   assert.match(trial.runs[0]!.validationErrors.join(" "),/different observed price/)
   assert.deepEqual(trial.runs[1]!.validationErrors,[])
 }
})
