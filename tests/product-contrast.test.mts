import test from "node:test"
import assert from "node:assert/strict"
import { buildAssortment, projectAssortment } from "../src/blueprints/social/brand-discovery/assortment"
import { capturePrices, priceContext } from "../src/blueprints/social/brand-discovery/commercial"
import { readMeasurement, signature } from "../src/blueprints/social/brand-discovery/measurements"
import { emptyDiscovery, planningDiscoveryPayload } from "../src/blueprints/social/brand-discovery/model"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { productMeasurements, validateProductContrasts } from "../src/blueprints/social/weekly-planning/product-contrast"
import { createPostSchedule } from "../src/application/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { captureBrandWebsite } from "../src/infrastructure/web/website-discovery"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { scheduleFixture } from "./weekly-posts-fixture"

const art = (id: string, size: string) =>
  '<article><h3><a href="/work">' + id + '</a><span>, 2026</span></h3><p>$6,000</p><p>Ink on paper · ' + size + '</p></article>'
async function snapshot() {
  const url = "https://archive.example/"
  const pages = await captureBrandWebsite(url, {
    resolveAddresses: async () => ["93.184.216.34"],
    fetchPage: async () => new Response("<main>Prices in US dollars." +
      art("Sample N1", "62 × 86 cm (24.4 × 33.9 in)") + art("Sample N2", "62 × 86 cm (24.4 × 33.9 in)") +
      art("Seaside", "25 × 42 cm") + '<article><h3>Unpriced</h3><p>40 × 60 cm</p></article></main>',
    { headers: { "Content-Type": "text/html; charset=utf-8" } }),
  })
  const p = emptyDiscovery({ website: url, notes: "", language: "ka" })
  p.prices = capturePrices(pages, "2026-12-21T12:00:00.000Z")
  p.assortment = buildAssortment(pages)
  return planningDiscoveryPayload(p)
}

test("physical measurements remain attached to each article, without relying on price or repeating prose", async () => {
  const p = await snapshot()
  const facts = productMeasurements(p)
  assert.deepEqual(facts.map(m => [m.name, m.value]), [
    ["Sample N1", "62 × 86 cm"], ["Sample N2", "62 × 86 cm"],
    ["Seaside", "25 × 42 cm"], ["Unpriced", "40 × 60 cm"],
  ])
  assert.equal(priceContext(p.prices)?.items.length, 3)
  assert.doesNotMatch(JSON.stringify(priceContext(p.prices)), /cm|measurement/)
  assert.doesNotMatch(JSON.stringify(projectAssortment(p.assortment!)), /cm|measurement/)
  assert.doesNotMatch(JSON.stringify(facts), /https|\.example|6000/)
  assert.equal(p.sources.length, 0)
  assert.deepEqual(productMeasurements(p, 0), [])
  assert.equal(p.assortment!.rows[0]!.sources[p.assortment!.rows[0]!.measurements![0]!.sourceIndex], "https://archive.example/")
})

test("only supported, compatible observations are comparable, including unit normalization and repeated conflicting cards", () => {
  const value = (line: string) => signature(readMeasurement(line)!)
  assert.equal(value("0,62 × 0,86 მ"), value("620 x 860 mm"))
  assert.equal(value("62 × 86 cm"), value("86 × 62 cm"))
  assert.equal(value("წონა: 1.2 კგ"), value("Weight 1200 g"))
  assert.equal(value("ტევადობა: 15 ლ"), value("Capacity: 15000 ml"))
  assert.equal(value("Power 1 kW"), value("სიმძლავრე 1000 ვტ"))
  for (const line of ["$6,000", "shipping box · 15 × 18 cm", "size 100 × 150 px", "62 × 86", "30 × 50 × 50 cm",
    "Frame · 40 × 54 cm", "ფასი 62 × 86 სმ", "Weight: 250 ml", "Power 0 W", "50 cm"]) assert.equal(readMeasurement(line), undefined)
  const p = emptyDiscovery({ website: "", notes: "", language: "ka" })
  p.assortment = buildAssortment(["1 kg","2 kg"].map((v, i) =>
    ({url: "https://example.com/" + i, assortment:[{ name:"Press", measurements:[readMeasurement("Weight " + v)!] }]})))
  assert.deepEqual(productMeasurements(p), [])
})

test("planner rejects the same footprint, unknown items and price-only support, then accepts a single real work", async () => {
  const basis = await snapshot()
  const run = await completePlanningFixture(await planningFixture())
  run.payload.basis.payload.assortment = basis.assortment!
  run.payload.basis.payload.prices = basis.prices!
  run.payload.cadence = {facebook:1,instagram:0}
  const outline = scheduleFixture(), post = outline.posts[0]!
  outline.posts = [post]
  post.channels = [post.channels[0]!]
  post.visual.source = "client_original"
  post.visual.description = "კედელზე Sample N1 და Sample N2-ის ზომის თარგები"
  const [a,b,c] = productMeasurements(basis)
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    assert.deepEqual((call.input as {productMeasurements:unknown}).productMeasurements, productMeasurements(basis))
    assert.match(call.prompt, /exact property/)
    assert.deepEqual(validateSchema(outline, call.schema), [])
    assert.match(call.validate!(outline).join(), /needs source-backed/)
    post.contrast = { leftKey: a!.key, rightKey: b!.key, property: "dimensions", buyerRelevance: "რომელი დაიკავებს მეტ ადგილს?" }
    assert.deepEqual(validateSchema(outline, call.schema), [])
    assert.match(call.validate!(outline).join(), /No verified difference/)
    post.contrast.rightKey = c!.key
    assert.match(call.validate!(outline).join(), /own distinct/)
    post.visual.description = "კედელზე შევადაროთ Sample N1 და Seaside ზომის მიხედვით"
    assert.deepEqual(call.validate!(outline), [])
    post.contrast.property = "weight"
    assert.match(call.validate!(outline).join(), /displayed property/)
    post.contrast.property = "dimensions"
    post.contrast.leftKey = "p1"
    assert.match(call.validate!(outline).join(), /own distinct/)
    post.contrast = null
    const priceOnly = { ...basis }
    delete priceOnly.assortment
    assert.match(validateProductContrasts([post], priceOnly).join(), /needs source-backed/)
    post.visual.description = "Sample N1-ის ნამდვილი ზომა ერთ კედელზე, სამი მანძილიდან"
    assert.deepEqual(call.validate!(outline), [])
    return outline as T
  }
  const schedule = await createPostSchedule(run, reason)
  assert.equal(schedule.posts[0]!.contrast, null)
  delete post.contrast
  assert.deepEqual(validateProductContrasts([post], basis), [])
})

test("one work in a room retains its physical size in either unlabelled axis order", async () => {
  const basis = await snapshot()
  const p = scheduleFixture().posts[0]!
  p.visual.source = "client_original"
  const errors = (description: string) => {
    p.visual.description = description
    return validateProductContrasts([p], basis)
  }
  for (const value of ["86 × 62 cm", "62 × 86 სმ", "620 x 860 mm"]) {
    assert.deepEqual(errors("Sample N1 — " + value + ". კედელი 3 × 4 მ."), [])
  }
  for (const description of ["Sample N1 (25 × 42 სმ)", "Sample N1-ის ზომა: 62 × 87 cm", "Sample N1 — 62 × 86 px"]) {
    assert.match(errors(description).join(), /physical measurement/)
  }
  assert.deepEqual(errors("Sample N1, კედლის ზომა 3 × 4 მ"), [])
})

test("Georgian preference question does not spuriously require a weight comparison", async () => {
  const basis = await snapshot()
  const [a,,b] = productMeasurements(basis)
  const post = scheduleFixture().posts[0]!
  post.title = "რომელი მოგწონთ?"
  post.visual.description = "Sample N1 და Seaside ზომის მიხედვით"
  post.contrast = {leftKey: a!.key, rightKey: b!.key, property: "dimensions", buyerRelevance: "ჩემს ოთახში რომელი დაეტევა?"}
  assert.deepEqual(validateProductContrasts([post],basis), [])
  post.title = "რა განსხვავებაა წონაში?"
  assert.match(validateProductContrasts([post],basis).join(), /displayed property/)
})
