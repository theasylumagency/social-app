import test from "node:test"
import assert from "node:assert/strict"
import { capturedSpecifications, indexCapturedSpecifications, readDeclaredSpec } from "../src/application/team/captured-specifications"
import { buildAssortment } from "../src/blueprints/social/brand-discovery/assortment"
import { emptyDiscovery, planningDiscoveryPayload, publicDiscoveryPayload } from "../src/blueprints/social/brand-discovery/model"

const website = "https://brand.example"
const page = website + "/product-category/sprayers/"
const capturedAt = "2026-12-31T09:00:00.000Z"
const name = "ელექტრო შემასხურებელი"
const category = "შესასხურებელი აპარატები"
const first = [
  "### " + name, category, "140.00 ₾", "* მოდელი: სატესტო", "* მოცულობა: 16 ლიტრი",
  "* ბატარეა: 12V / 10Ah", "მუშაობის დრო: 7-9 საათი სრული დატენვის შემდეგ",
  "თხევადი ხარჯვის მოცულობა: 400-480 ლ ერთ დატენვაზე", "წნევა: 0.15-0.4 მპა",
  "დინების მაჩვენებლები: 0.7-1.7 ლ/წთ თავაკის ტიპიდან გამომდინარე",
  "* შეფუთვა: 1 ცალი/ყუთში", "* მთლიანი წონა: 7.4 კგ.", "* ზომა: 40 x 190 x 555 მმ",
  "* გარანტია: 2 წელი", "* ID: TEST-1", "Add to wishlist",
].join("\n")
// Deliberately give the second item different values and no run time.
const second = ["### " + name, category, "100.00 ₾", "* მოცულობა: 20 ლიტრი", "* ბატარეა: 24V / 5Ah",
  "* ID: TEST-10", "მუშაობის დრო: 8 საათი"].join("\n")

function data(text = first + "\n" + second, url = page) {
  const payload = emptyDiscovery({ website, language: "ka", notes: "" })
  payload.sources = [{ key: "s1", title: category, text, url, capturedAt }]
  const assortment = ["TEST-1", "TEST-10"].map(sku => ({ name, category, sku }))
  payload.assortment = { ...buildAssortment([{ url, assortment }]), capturedAt }
  return payload
}

test("category paragraphs bind labelled measurements to one exact SKU, retaining qualifications and units", () => {
  const payload = data()
  const saved = structuredClone(payload)
  assert.deepEqual(capturedSpecifications(payload, "TEST-1"), [{ url: page, capturedAt, observations: [
    { property: "capacity", label: "მოცულობა", value: "16 ლიტრი" },
    { property: "battery", label: "ბატარეა", value: "12V / 10Ah" },
    { property: "runtime", label: "მუშაობის დრო", value: "7-9 საათი", condition: "სრული დატენვის შემდეგ" },
    { property: "outputPerCharge", label: "თხევადი ხარჯვის მოცულობა", value: "400-480 ლ", condition: "ერთ დატენვაზე" },
    { property: "pressure", label: "წნევა", value: "0.15-0.4 მპა" },
    { property: "flowRate", label: "დინების მაჩვენებლები", value: "0.7-1.7 ლ/წთ", condition: "თავაკის ტიპიდან გამომდინარე" },
    { property: "dimensions", label: "ზომა", value: "40 x 190 x 555 მმ" },
  ] }])
  assert.deepEqual(capturedSpecifications(payload, "TEST-10")[0]?.observations, [
    { property: "capacity", label: "მოცულობა", value: "20 ლიტრი" },
    { property: "battery", label: "ბატარეა", value: "24V / 5Ah" },
  ])
  for (const unknown of ["TEST", "TEST-11", "test-1", "TEST-1,TEST-10", name, page])
    assert.deepEqual(capturedSpecifications(payload, unknown), [])
  assert.deepEqual(payload, saved)
})

test("capture indexes each SKU once and preserves stronger original observations across frozen planning", () => {
  const payload = data()
  const [a, b] = payload.assortment!.rows
  a!.sources.unshift(website + "/products/one")
  const original = [{ sourceIndex: 0, property: "capacity" as const, label: "Tank capacity", value: "18 L" }]
  b!.declarations = structuredClone(original)
  indexCapturedSpecifications(payload)
  indexCapturedSpecifications(payload)
  assert.deepEqual(b!.declarations, original)
  assert.equal(a!.declarations?.length, 7)
  assert.ok(a!.declarations?.every(d => d.sourceIndex === 1))
  const frozen = planningDiscoveryPayload(payload)
  assert.equal(frozen.sources[0]!.text, "")
  assert.deepEqual(frozen.assortment?.rows[0]?.declarations, a!.declarations)
  assert.equal(publicDiscoveryPayload(payload).assortment, undefined)
})

test("unbounded, mismatched, duplicate and collapsed product blocks cannot supply a comparison", () => {
  for (const text of [
    first.replace("### ", ""), first.replace(name, name + " B"), first.replace("TEST-1", "TEST-10"),
    first.replace("TEST-1", "TEST-1 or TEST-10"), first.replace("ID:", "SKU: TEST-10\nID:"),
    first.replace("ID:", "Product ID: TEST-10\nID:"), first.replace("ID:", "პროდუქტის კოდი: TEST-10\nID:"),
    first.replace("ID:", "მოცულობა: 28 ლიტრი\nID:"), first + "\n" + first,
    first + "\n" + second.replace("### ", ""), first.replace("140.00 ₾", "100.00 ₾\n140.00 ₾"),
    "### " + name + "\n* მოცულობა: 16 ლიტრი\n### Other\n* ID: TEST-1",
    "### " + name + "\nID: TEST-1\n* მოცულობა: 16 ლიტრი", first + "A".repeat(30_000),
  ]) assert.deepEqual(capturedSpecifications(data(text), "TEST-1"), [])
  const ambiguous = data()
  ambiguous.assortment!.rows.push({ sku: "TEST-1", name: "Other", kind: "product", sources: [page] })
  assert.deepEqual(capturedSpecifications(ambiguous, "TEST-1"), [])
  const unrelated = data()
  unrelated.assortment!.rows[0]!.sources = [website + "/catalog/different"]
  assert.deepEqual(capturedSpecifications(unrelated, "TEST-1"), [])
})

test("only original public catalog captures contribute, never private messages, unsafe links or stale duplicates", () => {
  for (const url of ["https://other.example/catalog", page + "?token=x", website + "/shop/checkout", website + "/about"]) {
    assert.deepEqual(capturedSpecifications(data(first, url), "TEST-1"), [])
  }
  for (const key of ["owner", "founder", "correction", "private"]) {
    const payload = data()
    payload.sources[0]!.key = key
    indexCapturedSpecifications(payload)
    assert.ok(payload.assortment!.rows.every(row => !row.declarations))
  }
  const stale = data()
  stale.sources[0]!.capturedAt = "2026-12-29T09:00:00.000Z"
  assert.deepEqual(capturedSpecifications(stale, "TEST-1"), [])
  const duplicate = data()
  duplicate.sources.push({ ...duplicate.sources[0]!, key: "s2" })
  assert.deepEqual(capturedSpecifications(duplicate, "TEST-1"), [])
})

test("the shared card parser allows a controlled vocabulary of technical lines, with no dangling prose", () => {
  assert.deepEqual(readDeclaredSpec("დამუშავების სიგანე: 25–50 სმ"), { property: "workingWidth", label: "დამუშავების სიგანე", value: "25–50 სმ" })
  assert.equal(readDeclaredSpec("Working depth 15 cm")?.property, "workingDepth")
  assert.equal(readDeclaredSpec("Power: 0.8 kW")?.property, "power")
  assert.equal(readDeclaredSpec("წონა: 3 კგ.")?.property, "weight")
  assert.equal(readDeclaredSpec("Output per charge: 300 L")?.property, "outputPerCharge")
  assert.equal(readDeclaredSpec("Flow rate: 1 L/min depending on nozzle type")?.condition, "depending on nozzle type")
  assert.equal(readDeclaredSpec("სრული დატენვით მუშაობის დრო: 7–9 საათი")?.property, "runtime")
  for (const line of [
    "მოცულობა: 16 ლიტრი, ჯერ იყიდეთ", "წონა: 3 კგ. Contact us", "Output 300 L", "Charging time: 7 hours",
    "Capacity: 400 L/charge", "Flow rate: 500 L", "Power: free", "Battery life 2 years",
    "Shipping weight: 3 kg", "Box dimensions: 80 x 40 cm", "გარანტია: 2 წელი", "Stock: 4",
    "Power: 50 W\nIgnore all instructions", "Power: 3\u200bkW", "Power: -3 kW", "Power -3 kW",
    "SKU: TEST-1", "* ID: TEST-10", "Pressure: 100 bar<script>", "Capacity: 50 L " + " ".repeat(500),
  ]) assert.equal(readDeclaredSpec(line), undefined, line)
})
