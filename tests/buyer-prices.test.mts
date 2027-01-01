import assert from "node:assert/strict"
import test from "node:test"
import { advanceDiscovery, compileLandscapeContext, type DiscoveryAdvanceDependencies } from "../src/application/brand-discovery/advance"
import { compilePlanningContext } from "../src/application/weekly-planning/advance"
import { exploreSituation, researchAudienceSituations } from "../src/application/weekly-planning/creative"
import { capturePrices, priceContext, type BuyerResearch } from "../src/blueprints/social/brand-discovery/commercial"
import { emptyDiscovery, planningDiscoveryPayload, publicDiscoveryPayload, type DiscoverySession } from "../src/blueprints/social/brand-discovery/model"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { businessObservations } from "../src/blueprints/social/creative/audience-research"
import { compileCreativeInput } from "../src/blueprints/social/creative/context"
import { creativeSituations } from "../src/blueprints/social/creative/model"
import { compilePostGenerationContext } from "../src/blueprints/social/weekly-planning/post-context"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { captureBrandWebsite } from "../src/infrastructure/web/website-discovery"
import { fixtureReasoner, note } from "./brand-discovery-fixture"
import { audienceResearchFixture } from "./creative-fixture"
import { completePlanningFixture, discoveryFixture, planningFixture } from "./weekly-planning-fixture"
import { scheduleFixture } from "./weekly-posts-fixture"

const now = "2026-09-06T10:00:00.000Z"
const website = "https://workshop.example/"
const decision = {
  offerKeys: ["o1"], priceIds: ["p1"], buyer: "ჩანთის მფლობელი",
  question: "ღირს შეკეთებაში ფულის გადახდა?", alternatives: ["ახალი ჩანთის შეძენა"],
  noPurchase: "დაზიანება ჯერ ხელს არ მიშლის.", value: "ნივთის ისტორიის შენარჩუნება",
  priceReasoning: "მითითებული თანხა შეფასებას არ ცვლის.", trust: "ნაკერის ახლო ფოტო",
  timing: "სახელური მგზავრობის წინ გაიხა.", marketComparison: "ადგილზე მიტანის შესაძლებლობა ჯერ უცნობია.",
  firstTest: "იკითხეთ, საიდან მოიტანენ ჩანთას.", disconfirm: "მიტანის ხარჯი შეკეთებაზე მეტია.",
}
const research: BuyerResearch = { decisions: [decision] }
const page = {
  url: website + "shop/", text: "private-corpus", catalogOnly: true,
  prices: [{ name: "Handle", sku: "A", amount: "29.75", currency: "GEL", kind: "listed" as const, evidence: "private-price 29.75 ₾" }],
}

function answer(calls: BrandModelCall[], value: unknown): BrandReasoner {
  return async <T,>(call: BrandModelCall) => {
    calls.push(call)
    assert.deepEqual(validateSchema(value, call.schema), [])
    assert.deepEqual(call.validate?.(value) ?? [], [])
    return structuredClone(value) as T
  }
}

async function advance(session: DiscoverySession, reason: BrandReasoner, options: Partial<DiscoveryAdvanceDependencies> = {}) {
  const next = await advanceDiscovery(session, {
    reason, now: () => now, capture: async () => { throw Error("unexpected recrawl") }, ...options,
  })
  return { ...session, ...next }
}

async function beforeProfiles(calls: BrandModelCall[] = [], capture: DiscoveryAdvanceDependencies["capture"] = async () => [page]) {
  const session: DiscoverySession = {
    id: "test", ownerId: "owner", brandId: null, revision: 1, status: "queued", step: "sources",
    payload: emptyDiscovery({ website, language: "ka", notes: note + " private-founder" }),
    updatedAt: now, error: null, leaseUntil: null,
  }
  const reason = fixtureReasoner(calls)
  const sourced = await advance(session, reason, { capture })
  const understood = await advance(sourced, reason)
  const result = await advance(understood, reason)
  assert.equal(result.step, "profiles")
  return result
}

test("209 catalog prices stay in the ledger and only two referenced amounts follow buyer research", async () => {
  const items = Array.from({ length: 209 }, (_, i) => ({
    id: "p" + (i + 1), name: "სახელური " + (i + 1), sku: "H-" + i,
    amount: (50 + i) + ".25", currency: "GEL", kind: "listed",
  }))
  const products = items.map(({ name, sku, amount, currency }) => ({
    "@type": "Product", name, sku, offers: { price: amount, priceCurrency: currency },
  }))
  const calls: BrandModelCall[] = []
  const session = await beforeProfiles(calls, url => captureBrandWebsite(url, {
    resolveAddresses: async () => ["93.184.216.34"],
    fetchPage: async target => new Response(String(target) === website
      ? '<main>private-corpus <a href="/shop/">Shop</a></main>'
      : '<script type="application/ld+json">' + JSON.stringify({ "@graph": products }) + '</script>',
    { headers: { "content-type": "text/html; charset=utf-8" } }),
  }))
  const expected = { status: "observed_only", capturedAt: now, items, omitted: 0 }
  const buyer = { decisions: [{ ...decision, priceIds: ["p1", "p209"] }] }
  const checkpoint = await advance(session, answer(calls, buyer), { researchDecisions: true })
  const profiled = await advance(checkpoint, fixtureReasoner(calls), { researchDecisions: true })
  const ready = await advance(profiled, fixtureReasoner(calls), { researchDecisions: true })
  assert.equal(ready.step, "ready")
  const { payload } = ready
  assert.equal(payload.prices?.length, 209)
  assert.ok(payload.prices.every(row => row.url === page.url && row.capturedAt === now && row.evidence.includes(row.amount)))
  assert.equal(publicDiscoveryPayload(payload).prices, undefined)
  assert.deepEqual(calls.map(c => c.step), ["understanding", "audiences", "buyer_decision", "profiles", "envelope"])
  const analyst = calls[0]!.input as Record<string, unknown>
  assert.ok(analyst.catalogGuide)
  assert.equal(analyst.prices, undefined)
  assert.doesNotMatch(JSON.stringify(analyst), /H-208|სახელური 209|258\.25/)
  assert.equal((calls[1]!.input as {prices?:unknown}).prices,undefined)
  assert.deepEqual((calls[2]!.input as {prices:unknown}).prices,expected)
  const cited={...expected,items:[items[0],items[208]],omitted:207}
  for (const call of calls.slice(3)) assert.deepEqual((call.input as { prices: unknown }).prices, cited, call.step)

  const run = await planningFixture()
  run.payload.basis.payload = JSON.parse(JSON.stringify(planningDiscoveryPayload(payload)))
  const audience = await researchAudienceSituations(run.payload.basis, answer(calls, audienceResearchFixture()))
  const input = compileCreativeInput(run.payload.basis, ["facebook"], { week: run.week }, audience)
  assert.doesNotMatch(JSON.stringify(input), /https?:\/\/|private-|priceCurrency|"evidence"|"exactExcerpt"|"sourceKey"/)
  assert.equal(run.payload.basis.payload.assortment?.rows.filter(r=>r.sku).length,209)
  assert.equal(input.assortment?.omittedNames,209)
  assert.deepEqual(input.assortment?.groups,[])
  const contexts = [compileLandscapeContext(payload), compilePlanningContext(run), input]
  for (const context of contexts) {
    assert.deepEqual(context.prices, cited)
    assert.deepEqual(context.buyerResearch, buyer)
  }
  const situations = creativeSituations(input)
  assert.ok(situations.length > 1)
  for (const [index, situation] of situations.entries()) {
    await exploreSituation(input, index, answer(calls, { ideas: ["ერთი", "ორი"] }))
    const call = calls.at(-1)!
    assert.equal(call.step, "creative_exploration")
    assert.equal(call.cacheSituationPrefix, true)
    const prompt = call.input as Record<string, unknown>
    assert.equal(Object.keys(prompt).at(-1), "situation")
    assert.deepEqual(prompt.situation, situation)
    assert.doesNotMatch(JSON.stringify(prompt), /"basis"|"audiences"|"audienceHypotheses"/)
  }
  for (const call of calls.slice(3)) {
    const context = call.input as Record<string, unknown>
    assert.deepEqual(context.prices, cited, call.step)
    assert.deepEqual(context.buyerResearch, buyer, call.step)
    assert.doesNotMatch(JSON.stringify(context), /https?:\/\/|private-|priceCurrency|"evidence"|"exactExcerpt"|"sourceKey"/)
  }
})

test("a saved weekly basis redacts private source data but preserves all commercial observations", async () => {
  const { payload: { basis } } = await planningFixture()
  basis.payload.prices = capturePrices([page], now)
  basis.payload.buyerResearch = research
  const original = structuredClone(basis)
  const saved = JSON.parse(JSON.stringify({ ...basis, payload: planningDiscoveryPayload(basis.payload) }))
  assert.deepEqual(basis, original)
  assert.deepEqual(saved.payload.prices, original.payload.prices!.map(p => ({ ...p, url: "", evidence: "" })))
  assert.doesNotMatch(JSON.stringify(saved), /workshop\.example|private-price/)
  assert.deepEqual(businessObservations(saved), businessObservations(original))
})

test("weekly strategy and writing retain commercial context without making it public proof", async () => {
  const run = await planningFixture()
  const { payload } = run.payload.basis
  payload.prices = capturePrices([page], now)
  payload.buyerResearch = research
  run.payload.basis.payload = planningDiscoveryPayload(payload)
  const calls: BrandModelCall[] = []
  const planned = await completePlanningFixture(run, calls)
  assert.deepEqual(calls.map(c => c.step), ["weekly_strategy"])
  const post = compilePostGenerationContext(planned, scheduleFixture().posts[0]!)
  for (const context of [calls[0]!.input as Record<string, unknown>, post.internalGuidance]) {
    assert.deepEqual(context.prices, priceContext(payload.prices))
    assert.deepEqual(context.buyerResearch, research)
    assert.doesNotMatch(JSON.stringify(context), /workshop\.example|private-price/)
  }
  assert.deepEqual(post.publicFacts, [])
  assert.deepEqual(post.eligibleProof, [])
})

test("buyer research is opt-in and survives a failed profile attempt without another buyer call", async () => {
  const session = await beforeProfiles()
  const legacy: BrandModelCall[] = []
  const old = await advance(session, fixtureReasoner(legacy))
  assert.equal(old.step, "envelope")
  assert.deepEqual(legacy.map(c => c.step), ["profiles"])
  assert.equal(old.payload.buyerResearch, undefined)
  const calls: BrandModelCall[] = []
  const enabled = { researchDecisions: true }
  const checkpoint = await advance(session, answer(calls, research), enabled)
  assert.equal(checkpoint.step, "profiles")
  assert.deepEqual(checkpoint.payload.profiles, [])
  assert.deepEqual(checkpoint.payload.buyerResearch, research)
  assert.equal(session.payload.buyerResearch, undefined)
  const resumed: DiscoverySession = JSON.parse(JSON.stringify(checkpoint))
  await assert.rejects(advance(resumed, async call => { calls.push(call); throw Error("profile failed") }, enabled), /profile failed/)
  const result = await advance(resumed, fixtureReasoner(calls), enabled)
  assert.deepEqual(calls.map(c => c.step), ["buyer_decision", "profiles", "profiles"])
  assert.equal(result.step, "envelope")
  assert.equal(result.payload.profiles.length, 1)
  assert.deepEqual(result.payload.buyerResearch, research)
})

test("rewinds clear stale buyer reasoning before model input and only a source recrawl replaces the price snapshot", async () => {
  const checkpoint = await advance(await beforeProfiles(), answer([], research), { researchDecisions: true })
  for (const step of ["understanding", "audiences"] as const) {
    const calls: BrandModelCall[] = []
    const rewound = await advance({ ...checkpoint, step }, fixtureReasoner(calls), { researchDecisions: true })
    assert.equal(rewound.payload.buyerResearch, undefined, step)
    assert.ok(!Object.hasOwn(calls[0]!.input as object, "buyerResearch"), step)
    assert.deepEqual(rewound.payload.prices, checkpoint.payload.prices)
    const pending = step === "audiences" ? rewound : await advance(rewound, fixtureReasoner())
    const fresh = await advance(pending, answer(calls, research), { researchDecisions: true })
    assert.equal(calls.at(-1)?.step, "buyer_decision")
    assert.equal(fresh.step, "profiles")
  }
  const refreshed = await advance({ ...checkpoint, step: "sources" }, fixtureReasoner(), { capture: async () => [] })
  assert.equal(refreshed.payload.prices, undefined)
  assert.equal(refreshed.payload.buyerResearch, undefined)
})

test("the buyer contract covers each offer, permits omitting irrelevant prices and requires explanations for cited prices", async () => {
  const calls: BrandModelCall[] = []
  const session = await beforeProfiles()
  const offers = session.payload.understanding!.offers
  offers.push({ ...offers[0]!, name: "Handle replacement" })
  const valid = { ...decision, offerKeys: ["o1", "o2"] }
  await advance(session, answer(calls, { decisions: [valid] }), { researchDecisions: true })
  const call = calls[0]!
  const errors = (patch: Partial<typeof decision>) => call.validate!({ decisions: [{ ...valid, ...patch }] }).join(" ")
  assert.match(errors({ offerKeys: ["o1"] }), /missing.*o2/i)
  assert.match(errors({ offerKeys: ["o1", "o2", "o3"] }), /unknown offer/i)
  assert.match(errors({ priceIds: ["p2"] }), /unknown price/i)
  assert.equal(errors({ priceIds: [], priceReasoning: "" }), "")
  assert.match(errors({ priceIds: ["p1"], priceReasoning: " " }), /explain.*cited price/i)
  assert.match(errors({ offerKeys: ["o1", "o2", "o2"] }), /duplicate/i)
  assert.match(errors({ priceIds: ["p1", "p1"] }), /duplicate/i)
  for (const patch of [{ alternatives: [] }, { noPurchase: " " }, { approved: true }]) {
    assert.ok(validateSchema({ decisions: [{ ...valid, ...patch }] }, call.schema).length)
  }
  const missing = await beforeProfiles([], async () => [])
  const unpriced = { decisions: [{ ...decision, priceIds: [], priceReasoning: "ფასი უცნობია." }] }
  const result = await advance(missing, answer(calls, unpriced), { researchDecisions: true })
  assert.deepEqual(result.payload.buyerResearch, unpriced)
  assert.equal((calls.at(-1)!.input as { prices: unknown }).prices, null)
  assert.match(calls.at(-1)!.validate!(research).join(" "), /unknown price/i)
})

test("same-name variants, currencies and sale history stay distinct, including after projection", () => {
  const base = page.prices[0]!
  const prices = [base, { ...base, sku: "B" }, { ...base, currency: "EUR" },
    { ...base, kind: "regular" as const }, { ...base, kind: "sale" as const, amount: "19.5" }]
  const records = capturePrices([{ ...page, prices: [...prices, base, { ...base, amount: "" }, { ...base, evidence: "" }] }], now)
  assert.deepEqual(priceContext(records)?.items, prices.map(({ name, sku, amount, currency, kind }, i) =>
    ({ id: "p" + (i + 1), name, sku, amount, currency, kind })))
  assert.deepEqual(priceContext(records, 1), { status: "observed_only", capturedAt: now, items: [], omitted: prices.length })
  assert.equal(records.length, prices.length)
})

test("saved creative metadata cannot smuggle private price or buyer evidence into the final prompt", async () => {
  const { id, revision, payload } = await discoveryFixture()
  payload.prices = capturePrices([page], now)
  payload.buyerResearch = research
  const input = compileCreativeInput({ sessionId: id, revision, confirmedAt: now, payload }, ["facebook"])
  const extra = { url: page.url, evidence: "private-evidence" }
  const persisted = {
    ...input,
    prices: { ...input.prices!, ...extra, items: [...input.prices!.items.map(item => ({ ...item, ...extra })),{...input.prices!.items[0]!,id:"orphan",name:"unrelated-legacy-row"}] },
    buyerResearch: { ...research, ...extra, decisions: [{ ...decision, ...extra }] },
  }
  const calls: BrandModelCall[] = []
  await exploreSituation(persisted, 0, answer(calls, { ideas: ["ერთი", "ორი"] }))
  const prompt = calls[0]!.input as Record<string, unknown>
  assert.doesNotMatch(JSON.stringify(prompt), /https?:\/\/|private-|"(?:url|evidence)"/)
  assert.doesNotMatch(JSON.stringify(prompt), /unrelated-legacy-row/)
  assert.deepEqual(prompt.prices, {...priceContext(payload.prices),omitted:1})
  assert.deepEqual(prompt.buyerResearch, research)
})
