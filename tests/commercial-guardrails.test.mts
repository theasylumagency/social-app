import assert from "node:assert/strict"
import test from "node:test"
import { capturePrices, priceContext, validateBuyerResearch, type BuyerDecision } from "../src/blueprints/social/brand-discovery/commercial"
import { emptyDiscovery, planningDiscoveryPayload } from "../src/blueprints/social/brand-discovery/model"

const source = "https://store.example/catalog"
const observed = (name:string, amount:string, currency:string) => ({ name, amount, currency, kind:"listed" as const, evidence: currency + amount })
const snapshot = (prices: ReturnType<typeof observed>[]) => capturePrices([{url:source,text:"",prices}],"2026-12-21T00:00:00Z")

test("large lists keep both endpoints and minority currency even after the weekly snapshot", () => {
  const prices=snapshot([...Array.from({length:600},(_,i)=>observed("Number " + i,String(i+1),"USD")),observed("Edition","450","EUR")])
  const ctx=priceContext(prices)!
  assert(ctx.omitted>0)
  assert.equal(ctx.omitted+ctx.items.length,601)
  assert(ctx.items.some(x=>x.amount==="600"))
  assert(ctx.items.some(x=>x.amount==="1"))
  assert(ctx.items.some(x=>x.name==="Edition" && x.currency==="EUR" && x.amount==="450"))
  const p={ ...emptyDiscovery({website:source,notes:"",language:"ka"}), prices }
  assert.deepEqual(ctx,priceContext(planningDiscoveryPayload(p).prices))
  assert.equal(p.prices.length,601)
})

const row = (offerKey: string, priceId: string): BuyerDecision => ({
  offerKeys:[offerKey],priceIds:[priceId],buyer:"buyer",question:"Worth it?",alternatives:["wait"],noPurchase:"wait",value:"use",
  priceReasoning:"Compare the cost.",trust:"inspect",timing:"later",marketComparison:"Check both.",firstTest:"inquire",disconfirm:"no inquiries",
})
const input = {
  business:"brand",positioning:"archive",
  offers:[{offerKey:"o1",name:"Silk",description:"edition"},{offerKey:"o2",name:"Canvas",description:"painting"}],
  observations:[],constraints:[],audiences:[],
  prices:priceContext(snapshot([observed("Silk","299","EUR"),observed("Canvas","299","USD")]))!,
}
test("a known price ID is not interchangeable with another offer at the same amount", () => {
  assert.deepEqual(validateBuyerResearch({decisions:[row("o1","p1"),row("o2","p2")]},input),[])
  assert.match(validateBuyerResearch({decisions:[row("o1","p2"),row("o2","p1")]},input).join(" "),/different offer/)
})
test("clipped text requires a technical correction even when the field is valid JSON", () => {
  const decisions=[row("o1","p1"),row("o2","p2")]
  decisions[0]!.marketComparison="a".repeat(480)
  assert.match(validateBuyerResearch({decisions},input).join(" "),/clipped sentence/)
  decisions[0]!.marketComparison+="."
  assert.deepEqual(validateBuyerResearch({decisions},input),[])
})

import { validateStrategyProposal, type SocialStrategyProposal } from "../src/blueprints/social/strategy/model"
test("a valid JSON response with a clipped strategy rationale does not silently pass", () => {
  const p = { rationale: "ა".repeat(1199)+"\u00ad", channels: [], reconnaissance: [], measurement: [] } as unknown as SocialStrategyProposal
  assert.match(validateStrategyProposal(p, []).join(" "), /clipped rationale/)
})
