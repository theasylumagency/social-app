import assert from "node:assert/strict"
import test from "node:test"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import type { MarketPriority, StrategyCouncil } from "../src/blueprints/social/strategy/council"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { proposeDirectorRecommendation } from "../src/worker/social-strategy"
import { strategyProposal } from "./social-strategy-fixture"

const markets = [
  {key:"m1", name:"ტექნიკის შეძენა", depth:"deep", coverage:"supported", affects:[]},
  {key:"m2", name:"ნაწილების მოძიება", depth:"overview", coverage:"unverified", affects:["m1"]},
]
const focus: MarketPriority = {
  marketKey:"m2",
  reason:"ნაწილების ხელმისაწვდომობამ შეიძლება ტექნიკის არჩევაზეც იმოქმედოს. მოთხოვნა დაუდასტურებელია.",
  test:"დავაკვირდეთ, კითხულობენ თუ არა ტექნიკის მსურველები ნაწილების მოძიების ვადაზე.",
  reconsiderIf:"თუ არჩევანს ძირითადად დანადგარის სიმძლავრე ცვლის, უპირატესობა მოდელების შედარებას მივანიჭოთ.",
  ownerQuestion:"რომელი მიმართულების მომსახურება შეგიძლიათ ამ სეზონზე უფრო საიმედოდ?",
}
const note = "ახლა გვაქვს საცდელი პარტია. მხოლოდ შიდა განხილვისთვის."

/** Precomputed advice isolates the production director call without database or model access. */
async function replay(review: unknown, priority?: MarketPriority, clarification?: StrategyCouncil["clarification"]) {
  const opinion = {decision:"შეფასება", basis:"გამოცდილება", tradeoff:"ვადა", reversibleTest:"დაკვირვება"}
  const audience = "ფერმერები"
  const council: StrategyCouncil = {
    brand:opinion, independent:opinion, challenges:{weakPoint:"ვადა", lowerCost:"გასაუბრება"},
    growth:{audience, byChannel:[{channel:"facebook", audience}], pathway:"გაცნობა", milestones:"შეფასება",
      trialSpend:"ტესტი", goalSpend:"შეფასება", measurement:"კითხვები"},
    ...(clarification ? {clarification} : {}),
  }
  const output = {...strategyProposal(), brandMemory:null, weeklyGoal:"ფერმერმა შეაფასოს არჩევანის პირობები.",
    spend:"ხარჯი დაზუსტდება.", reviewWhen:"კვირის ბოლოს.",
    ...(priority ? {marketPriority:priority, inquiry:null} : {}),
    ...(clarification && !clarification.freshAssessment ? {revisionSummary:"არჩევანი გადაიხედა."} : {})}
  const calls: BrandModelCall[] = []
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    calls.push(call)
    assert.deepEqual(validateSchema(output, call.schema), [])
    assert.deepEqual(call.validate?.(output), [])
    return output as T
  }
  const proposal = await proposeDirectorRecommendation(reason, {context:{marketReview:review}, council,
    sources:[], week:"2026-12-28", checkpoint:async () => assert.fail(), ownerStatements:[note]})
  assert.equal(calls.length, 1)
  return {call:calls[0]!, proposal, output, decision:council.decision}
}

test("a less researched dependency can be the director's priority, never a new weekly brief field", async () => {
  const {call, proposal, output, decision} = await replay({markets}, focus)
  assert.equal(call.version, "strategic-director-v6")
  assert.match(call.prompt, /Never rank by depth/)
  assert.match(call.prompt, /missing evidence, never as weak demand/)
  assert.match(call.prompt, /seasonality.*capacity to deliver.*dependencies/)
  assert.deepEqual(decision?.marketPriority, focus)
  assert.equal("marketPriority" in proposal, false)
  assert.deepEqual(proposal.weeklyBrief, {week:"2026-12-28", goal:output.weeklyGoal, audience:"ფერმერები",
    byChannel:[{channel:"facebook", audience:"ფერმერები"}]})
  assert.ok(call.validate?.({...output, rationale:"დამკვეთი ამბობს, რომ ახლა გვაქვს საცდელი პარტია."}).length)
  assert.ok(call.validate?.({...output, weeklyGoal:"ფერმერმა გაიგოს, როგორ შეარჩიოს m2."}).length)
  for (const invalid of [undefined, {...focus, marketKey:"m3"}, {...focus, reason:" "},
    {...focus, reason:"ახლა გვაქვს საცდელი პარტია."}, {...focus, reason:"m1 და m2"},
    {...focus, test:focus.reconsiderIf}, {...focus, granted:true}]) {
    assert.ok(call.validate?.({...output, marketPriority:invalid}).length)
  }
})

test("a comparison may remain open through a revision or a fresh assessment without an owner question", async () => {
  const priority = {...focus, marketKey:null, ownerQuestion:null}
  const clarification = {parentRevision:1, notes:[]}
  const revised = await replay({markets}, priority, clarification)
  assert.equal(revised.call.version, "strategic-director-revision-v6")
  assert.deepEqual(revised.decision?.marketPriority, priority)
  assert.equal(revised.decision?.revisionSummary, revised.output.revisionSummary)
  const fresh = await replay({markets}, priority, {...clarification, freshAssessment:true})
  assert.equal(fresh.call.version, "strategic-director-fresh-v5")
  assert.deepEqual(fresh.decision?.marketPriority, priority)
})

test("legacy and ambiguous maps leave the original director contract intact", async () => {
  for (const review of [undefined, {}, {markets:[]}, {markets:[markets[0],markets[0]]}, {markets:[null]}]) {
    const {call, output, decision} = await replay(review)
    assert.equal(call.version, "strategic-director-v4")
    assert.doesNotMatch(call.prompt, /marketPriority/)
    assert.ok(validateSchema({...output, marketPriority:focus}, call.schema).length)
    assert.equal(decision?.marketPriority, undefined)
  }
})
