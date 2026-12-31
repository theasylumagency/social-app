import assert from "node:assert/strict"
import test from "node:test"
import { publicBrandDossier, publicChannelStudy, publicStrategyView } from "../src/application/social-strategy/client-view"
import { planningClientRun } from "../src/infrastructure/postgres/weekly-planning-store"
import { planningDiscoveryPayload, type BrandDossier } from "../src/blueprints/social/brand-discovery/model"
import { planningFixture } from "./weekly-planning-fixture"
import { approvedStrategy } from "./social-strategy-fixture"

const url = "https://shop.example/products"
const date = "2026-09-06T10:00:00Z"

function withSources(basis: BrandDossier) {
  const p = basis.payload
  p.understanding!.proposedVoice = {manner:"private trial", sample:"experimental copy", transfer:"other experimental copy"}
  p.sources.push({ key: "s1", url, text: "raw website content", title: "Products", capturedAt: date, styleReferences: ["private reference"] })
  p.assortment = { scope: "observed", pagesWithListings: 1, rows: [{ kind: "product", name: "Full catalog row", sources: [url] }] }
  p.prices = [{ id: "p1", name: "Canvas", amount: "80", currency: "GEL", kind: "listed", evidence: "raw price evidence", url, capturedAt: date }]
  p.paidResearch = { key: "private fingerprint", active: ["facebook"], status: "ready", reports: [] }
  p.researchMemo = { marketKey: "private market key" }
  return basis
}

function assertPrivateDataAbsent(value: unknown) {
  assert.doesNotMatch(JSON.stringify(value), /private trial|experimental copy|raw website|private reference|Full catalog row|raw price|private fingerprint|private market|raw social|site difference|"(?:sourceRefresh|prices|assortment|paidResearch|researchMemo|council|conversation|styleReferences|experienceReferences|proposedVoice)":/u)
}

test("workspace, API and weekly reports retain approved fields while excluding raw captures on every branch", async () => {
  const run = await planningFixture()
  const dossier = withSources(run.payload.basis)
  const strategy = approvedStrategy(dossier)
  strategy.payload.channelStudy = dossier.payload.paidResearch!
  strategy.payload.sources = [{ channel: "facebook", text: "raw social post", url, capturedAt: date, availability: "accessible" }]
  strategy.payload.comment = "Focus on repairs"
  strategy.payload.reason = "businessPriority"
  strategy.payload.proposal!.reconnaissance[0]!.excerpt = "Approved quotation"
  strategy.payload.council = {}
  strategy.payload.conversation = []
  run.payload.socialStrategy = strategy
  run.payload.basis = { ...dossier, payload: planningDiscoveryPayload(dossier.payload) }
  run.payload.sourceRefresh = { checkedAt: date, changed: [{ url, fields: ["text"], after: "site difference" }],
    unchanged: [], skipped: 0, unavailable: [] }
  const before = structuredClone(run)
  const view = publicStrategyView({ active: strategy, latest: { ...strategy, revision: 2, status: "proposed" }, legacy: false })
  const plan = planningClientRun(run)!
  const channel = publicChannelStudy(strategy.payload.channelStudy)
  assertPrivateDataAbsent([publicBrandDossier(dossier), channel, view, plan])
  assert.deepEqual(view.latest?.payload.proposal, strategy.payload.proposal)
  assert.equal(view.latest?.revision, 2)
  assert.equal(view.active?.status, "approved")
  assert.deepEqual(plan.payload.socialStrategy, view.active)
  assert.equal(view.latest?.payload.comment, "Focus on repairs")
  assert.equal(view.latest?.payload.reason, "businessPriority")
  assert.deepEqual(view.latest?.payload.channelStudy, { key: "", active: ["facebook"], status: "ready", reports: [] })
  assert.deepEqual(view.latest?.payload.basis.payload.sources.at(-1), { key: "s1", url, title: "Products", capturedAt: date, text: "" })
  assert.equal(view.active?.payload.sources?.[0]?.url, url)
  assert.equal(view.active?.payload.sources?.[0]?.text, "")
  const observed = { ...dossier.payload.understanding! }
  delete observed.proposedVoice
  assert.deepEqual(plan.payload.basis.payload.understanding, observed)
  assert.equal(dossier.payload.understanding!.proposedVoice?.manner,"private trial")
  assert.deepEqual(run, before)
})

test("empty and unstarted views remain empty", () => {
  const blank = { active: null, latest: null, legacy: true }
  assert.deepEqual(publicStrategyView(blank), blank)
  assert.equal(planningClientRun(null), null)
})
