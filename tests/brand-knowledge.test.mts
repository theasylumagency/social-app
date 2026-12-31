import assert from "node:assert/strict"
import test from "node:test"
import { advanceDiscovery, compileBusinessContext, compileLandscapeContext } from "../src/application/brand-discovery/advance"
import { buildAssortment } from "../src/blueprints/social/brand-discovery/assortment"
import { capturePrices } from "../src/blueprints/social/brand-discovery/commercial"
import { catalogDependentText, catalogGuide, compactCommercial, compileBrandKnowledge } from "../src/blueprints/social/brand-discovery/knowledge"
import { emptyDiscovery, observedUnderstanding, planningDiscoveryPayload, publicDiscoveryPayload, type DiscoverySession } from "../src/blueprints/social/brand-discovery/model"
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
      const result = { ...structuredClone(understanding), catalogOperations: [catalogOperation,
        { ...catalogOperation, statement:"Look up the exact variant H-999." }] }
      assert.deepEqual(validateSchema(result, call.schema), [])
      assert.deepEqual(call.validate?.(result), [])
      const forged = { ...result, catalogOperations: [{ ...catalogOperation, exactExcerpt: "no such reference on this page" }] }
      assert.match(call.validate!(forged).join(" "), /catalogOperations/)
      return result as T
    },
  })
  assert.deepEqual(calls.map(c => c.version), ["business-understanding-v9"])
  const input = calls[0]!.input as { catalogGuide: {coverage: string}; observedCatalogCategories: string[] }
  assert.equal(input.catalogGuide.coverage, "partial")
  assert.equal(input.observedCatalogCategories.length, 12)
  assert.doesNotMatch(JSON.stringify(input), /private-ledger|sku-name-|H-999|78\.50/)
  assert.equal(next.payload.prices?.length, 1)
  assert.deepEqual(next.payload.understanding!.catalogOperations, [catalogOperation])
  assert.doesNotMatch(JSON.stringify(next.payload.evidence), /H-999/)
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

const reaction = {
  sourceKey: "s1", exactExcerpt: text,
  person: "ნივთის მფლობელი",
  situation: "დეტალის შერჩევამდე მფლობელს ეტიკეტზე კოდის შემოწმებას სთავაზობენ.",
  before: "შეიძლება სწუხდეს, რომ მსგავს დეტალებს ერთმანეთში აურევს.",
  during: "კოდის დამთხვევამ შეიძლება არჩევანი გაუადვილოს.",
  after: null,
  alternative: "თუ წარწერა გაცვეთილია, შემოწმების რჩევამ შეიძლება დააბნიოს.",
}
const proposedVoice = {
  manner: "აჩვენეთ, სად ჩანს განსხვავება.",
  sample: "ერთი შეხედვით ჰგვანან ერთმანეთს? კოდი ეტიკეტზე მოძებნეთ.",
  transfer: "სურათში ნაკერი ახლოდან გვაჩვენეთ.",
}

test("v8 anchors the situation and separates unverified reactions and trial language from facts and observed voice", async () => {
  const initial = session()
  const capture = async () => [{ url: website, text }]
  const sourced = await advanceDiscovery(initial, { capture, now: () => now, reason: fixtureReasoner() })
  const { payload } = await advanceDiscovery({ ...initial, ...sourced }, {
    capture, reason: async <T,>(call: BrandModelCall) => {
      const result = { ...structuredClone(understanding), experience: [{ ...reaction, exactExcerpt: text.toLowerCase() }], proposedVoice }
      const rows = (...experience: unknown[]) => validateSchema({ ...result, experience }, call.schema)
      assert.deepEqual(validateSchema(result, call.schema), [])
      assert.deepEqual(call.validate!(result), [])
      assert.match(rows(reaction, reaction, reaction).join(" "), /experience: invalid item count/)
      assert.match(rows({ ...reaction, use: "fact" }).join(" "), /unexpected authority/)
      assert.match(rows({ ...reaction, after: "x".repeat(221) }).join(" "), /invalid text length/)
      for (const invalid of [{ sourceKey: "founder" }, { sourceKey: "missing" },
        { exactExcerpt: "The customer adores this service." }, { before: null, during: null }]) {
        assert.match(call.validate!({ ...result, experience: [{ ...reaction, ...invalid }] }).join(" "), /experience\[0\]/)
      }
      return result as T
    },
  })
  const stored = structuredClone(payload)
  assert.deepEqual(payload.understanding!.experience, [{ ...reaction, use: "hypothesis_only" }])
  assert.deepEqual(payload.understanding!.proposedVoice, proposedVoice)
  const visible = publicDiscoveryPayload(payload)
  assert.deepEqual(visible.understanding!.experience, payload.understanding!.experience)
  assert.equal(visible.understanding!.proposedVoice, undefined)
  const observed = observedUnderstanding(payload.understanding)!
  assert.ok(!("experience" in observed) && !("proposedVoice" in observed))
  const factual = JSON.stringify([payload.evidence, compileBusinessContext(payload), observed])
  for (const value of [text, reaction.before, reaction.during, reaction.alternative, proposedVoice.sample]) {
    assert.ok(!factual.includes(value))
  }
  const snapshot = planningDiscoveryPayload(payload)
  assert.equal(snapshot.understanding!.proposedVoice, undefined)
  assert.deepEqual(snapshot.sources[0]!.experienceReferences, [text])
  assert.equal(snapshot.sources[0]!.text, "")
  assert.equal(snapshot.sources[0]!.styleReferences, undefined)
  assert.deepEqual(planningDiscoveryPayload(snapshot), snapshot)
  const knowledge = compileBrandKnowledge(payload)!
  assert.deepEqual(knowledge, compileBrandKnowledge(snapshot))
  assert.deepEqual(knowledge.experience, [{
    use: "hypothesis_only", sourceOrdinal: 1, observedOn: "2026-12-31",
    person: reaction.person, situation: reaction.situation, before: reaction.before,
    during: reaction.during, after: null, alternative: reaction.alternative,
  }])
  assert.doesNotMatch(JSON.stringify(knowledge), /proposedVoice|ეტიკეტზე მოძებნეთ|variant code|sourceKey|exactExcerpt|https?:/)
  assert.deepEqual(payload, stored)
  snapshot.understanding!.experience![0]!.exactExcerpt = "This sentence was never on the site."
  assert.deepEqual(compileBrandKnowledge(snapshot)!.experience, [])
})

test("shared reactions require verifiable same-brand situations and exclude private or transient details", () => {
  const { payload } = session()
  payload.sources = [
    { key: "s1", url: website, title: "Choosing parts", text, capturedAt: now },
    { key: "founder", url: null, title: "Private", text: note, capturedAt: now },
  ]
  const correction = "Keep this correction private."
  payload.sources.push({ key: "correction", url: null, title: "Private", text: correction, capturedAt: now })
  const privateAnchor = { ...reaction, sourceKey: "founder", exactExcerpt: note }
  payload.understanding = { ...structuredClone(understanding), experience: [privateAnchor, {
    ...reaction, before: "private-founder", after: "30 GEL", alternative: website,
  }] }
  const knowledge = compileBrandKnowledge(payload)!
  assert.equal(knowledge.experience.length, 1)
  assert.equal(knowledge.experience[0]!.during, reaction.during)
  assert.doesNotMatch(JSON.stringify(knowledge.experience), /private-founder|30 GEL|https?:|Workshop/)
  const snapshot = planningDiscoveryPayload(payload)
  assert.equal(snapshot.understanding!.experience!.length, 1)
  assert.deepEqual(publicDiscoveryPayload(payload).understanding!.experience, snapshot.understanding!.experience)
  assert.deepEqual(compileBrandKnowledge(snapshot)!.experience, knowledge.experience)
  payload.understanding.experience = [{ ...reaction, alternative: correction.toLowerCase() }]
  assert.equal(planningDiscoveryPayload(payload).understanding!.experience![0]!.alternative, null)
  assert.equal(compileBrandKnowledge(payload)!.experience[0]!.alternative, null)
  for (const invalid of [{ situation: text }, { person: "private-founder" }, { before: "30 GEL", during: null }]) {
    payload.understanding.experience = [{ ...reaction, ...invalid }]
    assert.deepEqual(compileBrandKnowledge(payload)!.experience, [])
  }
  payload.understanding.experience = [reaction]
  payload.sources[0]!.url = "https://another.example/"
  assert.deepEqual(compileBrandKnowledge(payload)!.experience, [])
  payload.sources[0]!.url = website
  payload.sources[0]!.text = "No such passage."
  assert.deepEqual(compileBrandKnowledge(planningDiscoveryPayload(payload))!.experience, [])
})

test("specific catalogue codes stay in source excerpts even when the analyst copies them into prose", () => {
  const { payload } = session()
  const exactExcerpt = "Look for the code CF-EU-16C or CF-BP-16 at the end of the listing."
  const citation = { sourceKey: "s1", exactExcerpt }
  payload.sources = [{ key: "s1", url: website, title: "Variants", text: exactExcerpt, capturedAt: now }]
  payload.assortment = buildAssortment([{ url: website, assortment: [
    { name: "Sprayer", sku: "CF-EU-16C" }, { name: "Sprayer", sku: "CF-BP-16" }, { name: "Other", sku: "Y" },
  ] }])
  const keep = "A buyer checks the code at the end of a listing."
  payload.evidence.push({ ...citation, id: "ref1", key: "e1", statement: keep })
  const copied = "ამ ვარიანტს აქვს კოდი CF-BP-16."
  const feeling = "cf‑eu‑16c-ის არჩევისას შეიძლება გაუჩნდეს კითხვა."
  payload.understanding = {
    ...structuredClone(understanding),
    catalogOperations: [{ ...citation, statement: keep }, { ...citation, statement: copied }],
    experience: [{ ...reaction, ...citation, during: feeling }, { ...reaction, ...citation, situation: copied }],
  }
  const frozen = planningDiscoveryPayload(payload)
  assert.deepEqual(catalogDependentText(payload), [copied, feeling.normalize("NFKC")].sort())
  assert.deepEqual(catalogDependentText(payload), catalogDependentText(frozen))
  assert.equal(frozen.understanding!.experience![0]!.exactExcerpt, exactExcerpt)
  const knowledge = compileBrandKnowledge(payload)!
  assert.deepEqual(knowledge, compileBrandKnowledge(frozen))
  assert.deepEqual(knowledge.catalog.operations.map(o => o.statement), [keep])
  assert.equal(knowledge.experience.length, 1)
  assert.equal(knowledge.experience[0]!.during, null)
  assert.doesNotMatch(JSON.stringify(knowledge), /cf[-‐‑](?:eu|bp)/iu)
  payload.assortment.rows.push({ name: "Unrelated", kind: "product", sku: "H-987", sources: [] })
  assert.deepEqual(catalogDependentText(payload), catalogDependentText(frozen))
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
  delete u.decisionGuides
  delete u.experience
  delete u.proposedVoice
  assert.deepEqual(validateUnderstanding(u, payload.sources), [])
  const original = structuredClone(payload)
  const knowledge = compileBrandKnowledge(payload)!
  assert.deepEqual(payload, original)
  assert.equal(knowledge.use, "internal_guidance_only")
  assert.equal(knowledge.catalog.coverage, "not_observed")
  assert.deepEqual(knowledge.catalog.operations, [])
  assert.deepEqual(knowledge.decisionGuides, [])
  assert.deepEqual(knowledge.experience, [])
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
