import assert from "node:assert/strict"
import test from "node:test"
import { advanceDiscovery, compileBusinessContext, compileLandscapeContext } from "../src/application/brand-discovery/advance"
import { compileBrandKnowledge, strategyBrand } from "../src/blueprints/social/brand-discovery/knowledge"
import { emptyDiscovery, observedUnderstanding, planningDiscoveryPayload, publicDiscoveryPayload,
  type DecisionGuide, type DiscoverySession } from "../src/blueprints/social/brand-discovery/model"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { fixtureReasoner, note, understanding } from "./brand-discovery-fixture"

const date = "2026-12-31T12:00:00.000Z"
const website = "https://workshop.example/"
const quote = "Photographs allow a preliminary assessment. The artisan confirms feasibility after inspecting the leather."
const guide: DecisionGuide = {
  category: "ტყავის ჩანთების შეკეთება",
  decision: "მფლობელი წყვეტს, ღირს თუ არა დაზიანებული ჩანთის სახელოსნოში წაღება.",
  criteria: "ფოტოზე დაზიანების სიდიდე ჩანს. ხელოსანი ნივთის დათვალიერებისას თვითონ შეაფასებს მასალის მდგომარეობას.",
  verify: "ჰკითხეთ მფლობელს, სად არის დაზიანება და სახელოსნოსთან დააზუსტეთ, რა უნდა ჩანდეს ფოტოზე.",
  limits: "ფოტოს საფუძველზე შეკეთების შესაძლებლობას საბოლოოდ ვერ დავადგენთ.",
  sourceKey: "s1", exactExcerpt: quote,
}

async function analyze() {
  const initial: DiscoverySession = {
    id: "session", status: "queued", ownerId: "owner", brandId: null, revision: 1, step: "sources",
    payload: emptyDiscovery({ website, notes: note, language: "ka" }), error: null, leaseUntil: null, updatedAt: date,
  }
  const capture = async () => [
    { url: website, text: quote },
    { url: "https://other.example/terms", text: quote },
  ]
  const sourced = await advanceDiscovery(initial, { now: () => date, capture, reason: fixtureReasoner() })
  const calls: BrandModelCall[] = []
  const { payload } = await advanceDiscovery({ ...initial, ...sourced }, {
    capture, reason: async <T,>(call: BrandModelCall) => {
      calls.push(call)
      const result = { ...structuredClone(understanding), decisionGuides: [{ ...guide, exactExcerpt: quote.toLowerCase() }] }
      assert.deepEqual(validateSchema(result, call.schema), [])
      assert.deepEqual(call.validate!(result), [])
      return result as T
    },
  })
  return { payload, calls }
}

test("the analyst can describe a service decision without converting its reasoning into a public assertion", async () => {
  const {payload, calls} = await analyze()
  assert.deepEqual(calls.map(call => call.version), ["business-understanding-v9"])
  const call = calls[0]!
  const schema = (rows: unknown[]) => validateSchema({ ...understanding, decisionGuides: rows }, call.schema)
  assert.deepEqual(schema([]), [])
  assert.match(schema(Array(4).fill(guide)).join(" "), /decisionGuides: invalid item count/)
  assert.match(schema([{ ...guide, limits: "" }]).join(" "), /limits/)
  assert.match(schema([{ ...guide, use: "verified_claim" }]).join(" "), /unexpected authority/)
  const issues = (...rows: DecisionGuide[]) => call.validate!({ ...understanding, decisionGuides: rows }).join(" ")
  assert.match(issues({ ...guide, sourceKey: "s2" }), /public brand page/)
  assert.match(issues({ ...guide, sourceKey: "founder", exactExcerpt: note }), /public brand page/)
  assert.match(issues({ ...guide, exactExcerpt: "All repairs are guaranteed." }), /Unverifiable source excerpt/)
  assert.match(issues(guide, guide), /duplicate choice/)
  assert.deepEqual(payload.understanding!.decisionGuides, [{ ...guide, use: "decision_support_only" }])
  assert.ok(!("decisionGuides" in strategyBrand(payload)!))
  assert.ok(!("decisionGuides" in observedUnderstanding(payload.understanding)!))
  assert.ok(!JSON.stringify([payload.evidence, compileBusinessContext(payload)]).includes(guide.decision))
  const planning = compileLandscapeContext(payload)
  assert.deepEqual(planning.eligibleProof, [])
  const {category, decision, criteria, verify, limits} = guide
  assert.deepEqual(planning.brandKnowledge?.decisionGuides, [{use:"decision_support_only", category, decision, criteria,
    verify, limits, sourceOrdinal:1, observedOn:"2026-12-31"}])
  const snapshot = planningDiscoveryPayload(payload)
  assert.deepEqual(snapshot.sources[0]!.decisionReferences, [quote])
  assert.deepEqual(compileBrandKnowledge(snapshot), planning.brandKnowledge)
  assert.deepEqual(compileBrandKnowledge(planningDiscoveryPayload(snapshot)), planning.brandKnowledge)
  assert.doesNotMatch(JSON.stringify(publicDiscoveryPayload(snapshot)), /"decisionReferences"/)
  assert.doesNotMatch(JSON.stringify(planning.brandKnowledge?.decisionGuides), /sourceKey|exactExcerpt|https?:|Photographs/)
  snapshot.sources[0]!.styleReferences = [quote]
  snapshot.sources[0]!.experienceReferences = [quote]
  delete snapshot.sources[0]!.decisionReferences
  assert.deepEqual(compileBrandKnowledge(snapshot)!.decisionGuides, [])
})

test("a stale, private, product-specific or ungrounded guide cannot travel with its limits silently removed", async () => {
  const {payload} = await analyze()
  const privateCondition = "Drop this once the warranty changes"
  payload.ownerResponses = [{question:"internal",answer:"Private. " + privateCondition + "."}]
  payload.assortment = {scope:"observed",pagesWithListings:1,rows:[
    {name:"Specific service", kind:"product",sku:"CODE-X",sources:[website]},
  ]}
  for (const change of [
    {sourceKey:"s2"}, {exactExcerpt:"The firm guarantees a successful repair."},
    {limits:privateCondition.toLowerCase()}, {verify:"Use CODE-X as the default."}, {criteria:"The offer costs 20 GEL"}, {criteria:"The battery is 12V."},
    {verify:"token=internal"}, {decision:"See https://somewhere.example"}, {category:quote}, {limits:"The capacity is 16 ლ."},
  ]) {
    payload.understanding!.decisionGuides = [{ ...guide, ...change }]
    assert.deepEqual(compileBrandKnowledge(payload)!.decisionGuides, [])
    assert.deepEqual(compileBrandKnowledge(planningDiscoveryPayload(payload))!.decisionGuides, [])
  }
  payload.understanding!.decisionGuides = [guide]
  payload.sources[0]!.text = "The original passage is no longer here."
  assert.deepEqual(compileBrandKnowledge(payload)!.decisionGuides, [])
  assert.deepEqual(planningDiscoveryPayload(payload).understanding!.decisionGuides, [])
})
