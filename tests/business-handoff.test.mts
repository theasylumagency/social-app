import assert from "node:assert/strict"
import test from "node:test"
import { advanceDiscovery } from "../src/application/brand-discovery/advance"
import { analyzeBuyerDecisions } from "../src/application/brand-discovery/buyer-coverage"
import { makeBuyerInput } from "../src/blueprints/social/brand-discovery/commercial"
import { compareMarkets } from "../src/blueprints/social/brand-discovery/markets"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { brandStrategistCall } from "../src/blueprints/social/strategy/council"
import { strategyPrompt } from "../src/blueprints/social/strategy/prompt"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { understanding } from "./brand-discovery-fixture"

test("market and buyer research keep an included service with the purchase it supports", async () => {
  const study = emptyDiscovery({website:"https://workshop.example/", notes:"", language:"ka"})
  const estimate = {name:"Free estimate", description:"Estimate before repair", sourceKey:"site", exactExcerpt:"We offer a free estimate before repair."}
  study.understanding = {...understanding, offers:[...understanding.offers, estimate]}
  const calls: BrandModelCall[] = []
  const decision = {
    priceIds:[], buyer:"Owner", question:"Who should repair this?", alternatives:["Other shop"], noPurchase:"Delay",
    value:"Keep the bag", priceReasoning:"Unknown", trust:"Estimate", timing:"Before use",
    marketComparison:"Check access", firstTest:"Ask whom they chose", disconfirm:"Bought a replacement",
  }
  const reason = async <T,>(call: BrandModelCall) => {
    calls.push(call)
    if (call.step === "market_review") return {local:[], international:[]} as T
    return ("channelAssessments" in (call.input as object)
      ? {coverage:{o1:["d1"],o2:["d1"]},decisions:[{decisionKey:"d1",...decision}]}
      : {decisions:[{offerKeys:["o1","o2"],...decision}]}) as T
  }
  await compareMarkets(study, reason, [], "2026-12-31T12:00:00Z")
  assert.match(calls[0]!.prompt, /same buying situation/)
  assert.match(calls[0]!.prompt, /included services.*separate buying decision/)
  assert.match(calls[0]!.prompt, /detail alone cannot establish demand/)
  const input = makeBuyerInput(study, [])
  for (const data of [input, {...input, channelAssessments:[]}]) {
    const result = await analyzeBuyerDecisions(reason, data)
    assert.deepEqual(result.decisions.map(row => row.offerKeys), [["o1","o2"]])
    assert.match(calls.at(-1)!.prompt, /switching products with the same seller, switching sellers/)
    const prompt = calls.at(-1)!.prompt
    assert.match(prompt, /compare outcomes among buyers facing the same choice/)
    assert.match(prompt, /firstTest.*tests that very explanation/)
    assert.match(prompt, /disconfirm.*same test/)
    assert.match(prompt, /emotional motives.*without prescribing/)
    assert.match(prompt, /marketComparison.*only if.*otherwise return ""/)
    assert.doesNotMatch(prompt, /Independently compare plausible markets|cite at least one/)
  }
  assert.deepEqual(calls.map(call => call.step), ["market_review", "buyer_decision", "buyer_decision"])
})

test("the existing strategy roles weigh commercial relevance independently of source detail", () => {
  const proposal = brandStrategistCall({brand:understanding})
  assert.match(proposal.prompt, /compare different purchase situations/)
  assert.match(proposal.prompt, /best documented.*commercially important/)
  const director = strategyPrompt(["facebook"], true)
  assert.match(director, /owner's stated goal.*ability to deliver/)
  assert.match(director, /reversible test.*missing evidence/)
  assert.doesNotMatch(strategyPrompt(["facebook"]), /owner's stated goal.*ability to deliver/)
})

test("buyer gets verified situations and decision support without raw excerpts or private notes", async()=>{
  const website="https://workshop.example/"
  const notes="Private notebook sentence"
  const at="2027-01-01T00:00:00Z"
  const p=emptyDiscovery({website,language:"ka",notes})
  const anchor={sourceKey:"site",exactExcerpt:"See the repair process at the workshop."}
  p.sources=[{key:"site",title:"Workshop",url:website,capturedAt:at,text:anchor.exactExcerpt}]
  const lead={...anchor,person:"Owner",situation:"Waiting for repair",before:"Uncertain about the result",during:null,after:null,alternative:notes}
  p.understanding={...understanding,experience:[lead,{...lead,person:"Unverified",sourceKey:"other"}],
    decisionGuides:[{...anchor,category:"Bags",decision:"Repair or replace",criteria:"Material",verify:"Inspect damage",limits:"Estimate only"}]}
  const calls: BrandModelCall[]=[]
  const session={id:"pilot",ownerId:"owner",brandId:"brand",revision:1,status:"running",step:"profiles",payload:p,
    leaseUntil:null,error:null,updatedAt:at} as const
  const result=await advanceDiscovery(session,{capture:async()=>[],researchDecisions:true,now:()=>at,
    reason:async <T,>(call:BrandModelCall)=>{
      calls.push(call)
      return {decisions:[{offerKeys:["o1"],priceIds:[],buyer:"Owner",question:"Repair or replace?",alternatives:["Replace"],
        noPurchase:"Wait",value:"Keep the bag",priceReasoning:"",trust:"Estimate",timing:"Before use",marketComparison:"",
        firstTest:"Ask why they kept it",disconfirm:"Chose replacement"}]} as T
    }})
  assert.equal(calls.length,1)
  assert.equal(calls[0]!.version,"buyer-decision-v3")
  const sent=JSON.stringify(calls[0]!.input)
  assert.match(sent,/hypothesis_only/)
  assert.match(sent,/decision_support_only/)
  assert.doesNotMatch(sent,/Unverified|Private notebook|See the repair process|sourceKey|exactExcerpt/)
  assert.equal(result.payload.buyerResearch?.decisions.length,1)
})
