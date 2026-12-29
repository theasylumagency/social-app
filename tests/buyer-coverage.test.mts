import test from "node:test"
import assert from "node:assert/strict"
import { analyzeBuyerDecisions } from "../src/application/brand-discovery/buyer-coverage"
import { createBrandReasoner, type BrandModelRun } from "../src/infrastructure/models/brand-reasoning"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { BUYER_SCHEMA, validateBuyerResearch } from "../src/blueprints/social/brand-discovery/commercial"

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
function simulate(...proposals:unknown[]){
 const runs:BrandModelRun[]=[]
 const calls:{text:{format:{schema:Record<string,unknown>}}}[]=[]
 const reason=createBrandReasoner(async r=>{runs.push(r)},{apiKey:"local-fixture",extendedStudy:true,fetch:async(_,options)=>{
    calls.push(JSON.parse(String(options?.body)))
    return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(proposals.shift())}]}]})
 }})
 return {runs,calls,execute:()=>analyzeBuyerDecisions(reason,input)}
}
test("nine lines require nine explicit assignments and survive reordering and shared decisions",async()=>{
 const {execute,calls,runs}=simulate({coverage,decisions})
 const result=await execute()
 assert.equal(runs.length,1)
 assert.equal(runs[0]!.promptVersion,"buyer-coverage-v2")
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
