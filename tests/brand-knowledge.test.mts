import assert from "node:assert/strict"
import test from "node:test"
import { advanceDiscovery, compileBusinessContext, compileLandscapeContext } from "../src/application/brand-discovery/advance"
import { buildAssortment } from "../src/blueprints/social/brand-discovery/assortment"
import { capturePrices } from "../src/blueprints/social/brand-discovery/commercial"
import { catalogGuide, compactCommercial, compileBrandKnowledge } from "../src/blueprints/social/brand-discovery/knowledge"
import { emptyDiscovery, planningDiscoveryPayload, type DiscoverySession } from "../src/blueprints/social/brand-discovery/model"
import { validateSchema, validateUnderstanding } from "../src/blueprints/social/brand-discovery/validation"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { completeFixture, fixtureReasoner, note, understanding } from "./brand-discovery-fixture"

const now = "2026-12-31T12:00:00.000Z"
const website = "https://workshop.example/"
const text = "Match the variant code on the label before selecting a replacement."
const catalogOperation = { sourceKey: "s1", exactExcerpt: text, statement: "შესაცვლელი დეტალი ეტიკეტზე დატანილი კოდით შეარჩიეთ." }
const session = (): DiscoverySession => ({
  id: "test", ownerId: "owner", brandId: null, revision: 1, status: "queued", step: "sources",
  payload: emptyDiscovery({ website, language: "ka", notes: note + " private-founder" }),
  updatedAt: now, error: null, leaseUntil: null,
})

test("the materials analyst receives bounded coverage in a single reading and returns cited catalogue rules", async () => {
  const initial = session()
  const assortment = Array.from({ length: 1000 }, (_, i) => ({
    name: "sku-name-" + i, category: "category " + i % 40, sku: "H-" + i,
  }))
  const sourced = await advanceDiscovery(initial, {
    reason: fixtureReasoner(), now: () => now, capture: async () => [
      { url: website, text, partialCatalog: true },
      { url: website + "catalog", text: "private-ledger", catalogOnly: true, assortment,
        prices: [{ name: "sku-name-999", amount: "78.50", currency: "GEL", kind: "listed", evidence: "78.50 ₾" }] },
    ],
  })
  assert.equal(sourced.payload.assortment?.rows.length, 1000)
  const calls: BrandModelCall[] = []
  const next = await advanceDiscovery({ ...initial, ...sourced }, {
    capture: async () => { throw new Error("unexpected recrawl") },
    reason: async <T,>(call: BrandModelCall) => {
      calls.push(call)
      const result = { ...structuredClone(understanding), catalogOperations: [catalogOperation] }
      assert.deepEqual(validateSchema(result, call.schema), [])
      assert.deepEqual(call.validate?.(result), [])
      const forged = { ...result, catalogOperations: [{ ...catalogOperation, exactExcerpt: "no such reference on this page" }] }
      assert.match(call.validate!(forged).join(" "), /catalogOperations/)
      return result as T
    },
  })
  assert.deepEqual(calls.map(c => c.version), ["business-understanding-v7"])
  const input = calls[0]!.input as { catalogGuide: {coverage: string}; observedCatalogCategories: string[] }
  assert.equal(input.catalogGuide.coverage, "partial")
  assert.equal(input.observedCatalogCategories.length, 12)
  assert.doesNotMatch(JSON.stringify(input), /private-ledger|sku-name-|H-999|78\.50/)
  assert.equal(next.payload.prices?.length, 1)
  const knowledge = compileBrandKnowledge(next.payload)!
  assert.equal(knowledge.catalog.operations[0]!.statement, catalogOperation.statement)
  assert.equal(knowledge.catalog.operations[0]!.origin, "website")
  assert.equal(knowledge.catalog.operations[0]!.sourceOrdinal, 1)
  assert.equal(knowledge.catalog.operations[0]!.observedOn, "2026-12-31")
  assert.equal(knowledge.catalog.coverage, "partial")
  assert.deepEqual(knowledge, compileBrandKnowledge(planningDiscoveryPayload(next.payload)))
  assert.doesNotMatch(JSON.stringify(knowledge), /variant code|private-|sku-name-|H-999|78\.50|https?:|sourceKey|exactExcerpt/)
  const fresh = await advanceDiscovery({ ...initial, payload: next.payload }, {
    reason: fixtureReasoner(), capture: async () => [{ url: website, text }],
  })
  assert.equal(catalogGuide(fresh.payload).coverage, "not_observed")
})

test("legacy notes-only dossiers keep scoped observations separate from hypotheses and owner feedback", async () => {
  const initial = session()
  initial.payload.input.website = ""
  assert.equal(compileBrandKnowledge(initial.payload), undefined)
  const calls: BrandModelCall[] = []
  const { payload } = await completeFixture(initial, calls)
  assert.equal((calls[0]!.input as {websiteCoverage: string}).websiteCoverage, "not_supplied")
  const u = payload.understanding!
  delete u.catalogOperations
  assert.deepEqual(validateUnderstanding(u, payload.sources), [])
  const original = structuredClone(payload)
  const knowledge = compileBrandKnowledge(payload)!
  assert.deepEqual(payload, original)
  assert.equal(knowledge.use, "internal_guidance_only")
  assert.equal(knowledge.catalog.coverage, "not_observed")
  assert.deepEqual(knowledge.catalog.operations, [])
  assert.equal(knowledge.observations[0]!.origin, "owner_statement")
  assert.equal(knowledge.buyerHypotheses.length, 1)
  assert.equal(knowledge.openQuestions.length, 1)
  const h = payload.hypotheses[0]!
  payload.feedback.stances = [{ audienceHypothesisId: h.id, stance: "disagree", note: "private-feedback", createdAt: h.createdAt, updatedAt: h.updatedAt }]
  payload.ownerResponses = [{ question: u.openQuestions[0]!.question, answer: "private-answer" }]
  const correction = "private-change to delivery time"
  payload.sources.push({ key: "correction", url: null, title: "private-title", text: correction, capturedAt: now })
  u.distinctiveSignals.push({ sourceKey: "correction", exactExcerpt: correction, statement: "მიტანის პირობები მხოლოდ ადგილობრივ შეკვეთებს ეხება." })
  u.constraints.push("https://workshop.example/secret", "owner@company.org", "private-answer", "599 12 34 56", "ფასი 30 ლარი", "48 ₾", "private-feedback")
  u.voice.behaviors = [{ dimension: "rhythm", instruction: "private-style", sourceKey: "correction", exactExcerpt: correction }]
  const revised = compileLandscapeContext(payload).brandKnowledge!
  assert.equal(revised.observations.at(-1)!.origin, "owner_amendment")
  assert.deepEqual(revised.buyerHypotheses, [])
  assert.deepEqual(revised.openQuestions, [])
  assert.deepEqual(revised.ownerSignals, { suppliedNotes: true, hasScopedAmendment: true, answeredQuestions: 1 })
  assert.deepEqual(revised.constraints, [])
  assert.deepEqual(revised.voice.behaviors, [])
  assert.doesNotMatch(JSON.stringify(revised), /private-|Workshop repairs|https?:|sourceKey|exactExcerpt/)
})

test("only verified same-brand instructions survive a private planning snapshot", async () => {
  const { payload } = await completeFixture(session())
  payload.sources.push({ key: "s1", url: website + "care", title: "Repairs", text, capturedAt: now })
  const instruction = "მკითხველს ჯერ დეტალის ამოცნობაში დაეხმარეთ."
  payload.understanding!.voice.behaviors = [{ dimension: "explanation", instruction, sourceKey: "s1", exactExcerpt: text }]
  const original = compileBrandKnowledge(payload)!
  assert.deepEqual(original.voice.behaviors, [{ dimension: "explanation", instruction }])
  assert.deepEqual(compileBrandKnowledge(planningDiscoveryPayload(payload))!.voice, original.voice)
  assert.doesNotMatch(JSON.stringify(original.voice), /sourceKey|exactExcerpt|variant code/)
  payload.sources.at(-1)!.url = "https://another.example/care"
  assert.deepEqual(compileBrandKnowledge(payload)!.voice.behaviors, [])
  assert.deepEqual(compileBrandKnowledge(planningDiscoveryPayload(payload))!.voice.behaviors, [])
})

test("price projection keeps only the buyer's cited rows, preserving identifiers, privacy and omitted count", () => {
  const { payload } = session()
  payload.understanding = structuredClone(understanding)
  payload.prices = capturePrices([{ url: website, text: "", prices: ["11","12","13"].map(amount => ({
    name: "Handle", amount, currency: "GEL", kind: "listed", evidence: "private-price",
  })) }], now)
  assert.equal(compileBusinessContext(payload).prices, undefined)
  payload.buyerResearch = { decisions: [{
    offerKeys: ["o1"], priceIds: ["p2"], buyer: "owner", question: "repair?", alternatives: ["replace"],
    noPurchase: "wait", value: "retain", priceReasoning: "compare", trust: "photo", timing: "later",
    marketComparison: "local", firstTest: "ask", disconfirm: "irreparable",
  }] }
  const original = structuredClone(payload)
  const compact = compactCommercial(payload)
  assert.deepEqual(payload, original)
  assert.deepEqual(compact.buyerResearch, payload.buyerResearch)
  assert.equal(compact.decisionOffers?.[0]?.offerKey, "o1")
  assert.deepEqual(compact.prices?.items.map(p => p.id), ["p2"])
  assert.equal(compact.prices?.omitted, 2)
  assert.doesNotMatch(JSON.stringify(compact), /https?:|private-price/)
  payload.buyerResearch.decisions[0]!.priceIds = []
  assert.equal(compactCommercial(payload).prices, undefined)
})

test("price, SKU and stock-only changes leave stable knowledge unchanged", () => {
  const { payload } = session()
  payload.understanding = structuredClone(understanding)
  payload.assortment = buildAssortment([{ url: website, assortment: [{ name: "Handle", sku: "X12", category: "Parts" }] }])
  const stable = compileBrandKnowledge(payload)
  payload.assortment = buildAssortment([{ url: website, assortment: [{ name: "Fastener", sku: "T08", category: "Parts" }] }])
  payload.prices = capturePrices([{ url: website, text: "", prices: [{ name: "Fastener", sku: "T08", amount: "20", currency: "GEL", kind: "listed", evidence: "20 GEL" }] }], now)
  assert.deepEqual(compileBrandKnowledge(payload), stable)
})

test("a sixth service and late qualifications survive projection and any offer overflow is visible",()=>{
  const p=emptyDiscovery({website,language:"ka",notes:""})
  p.sources=[{key:"s1",text,url:website,title:"Company",capturedAt:now}]
  const rows=Array.from({length:13},(_,i)=>({name:"Service "+(i+1),description:text,sourceKey:"s1",exactExcerpt:text}))
  const constraints=Array.from({length:8},(_,i)=>"Conditions for delivery "+(i+1))
  p.understanding={...structuredClone(understanding),offers:rows.slice(0,6),constraints}
  const k=compileBrandKnowledge(p)!
  assert.equal(k.observations.filter(o=>o.kind==="offer").length,6)
  assert.equal(k.observations[5]!.statement,"Service 6")
  assert.equal(k.additionalOfferCount,undefined)
  assert.deepEqual(k.constraints,constraints)
  p.understanding.offers=rows
  assert.equal(compileBrandKnowledge(p)!.additionalOfferCount,1)
})
