import assert from "node:assert/strict"
import test from "node:test"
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
    assert.match(calls.at(-1)!.prompt, /compare outcomes among buyers facing the same choice/)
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
