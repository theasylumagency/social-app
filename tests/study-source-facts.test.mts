import assert from "node:assert/strict"
import { test } from "node:test"
import { sourceFacts } from "../src/blueprints/social/study/source-facts"

const page = { title: "ჰირომიკი MQ177-4", url: "https://example.ge/product/mq177-4" }

test("short Georgian specifications survive truncation and retain provenance", () => {
  const text = [
    "მოდელი: MQ177-4",
    "SKU: MQ177-4",
    "ID: 00680",
    "გარანტია: 3 წელი",
    "სიმძლავრე: 9 ცხენისძალა / 3600 ბრ/წთ",
    "დამზადების თარიღი: 2025",
    "ა".repeat(9100),
    "მოდელი: MQ177-4",
    "გარანტია: 12 თვე",
    "სიმძლავრე (ცხ/ძ – ბრუნი): 7 ცხ/ძ – 3600",
    "დამზადების თარიღი: 2021",
  ].join("\n")
  const facts = sourceFacts([{ ...page, text }])
  assert.equal(facts.length, 3)
  for (const fact of facts) {
    assert.equal(fact.url, page.url)
    assert.equal(fact.title, page.title)
    assert.equal(fact.possibleConflict, true)
    assert.equal(fact.excerpts.length, 2)
  }
  assert.deepEqual(facts.find(f => f.field === "warranty")?.excerpts, ["გარანტია: 3 წელი", "გარანტია: 12 თვე"])
})

test("equivalent terms, service and related items do not produce a conflict", () => {
  const text = "3-წლიანი გარანტია\nგარანტია: 36 თვე\nსერვისი: 12 თვე\n## მსგავსი პროდუქტები\nგარანტია: 1 წელი"
  assert.deepEqual(sourceFacts([{ ...page, text }]), [
    { ...page, field: "warranty", excerpts: ["3-წლიანი გარანტია"], possibleConflict: false },
  ])
})

test("a catalogue, different models or separate sources do not imply a contradiction", () => {
  const text = "9 ცხ.ძ.\n7 ცხ/ძ"
  const facts = sourceFacts([
    { ...page, text, url: "https://example.ge/product-category/machines" },
    { ...page, text: "მოდელი: X-12\n9 ცხ.ძ.\nმოდელი: Y-34\n7 ცხ/ძ" },
    { ...page, text: "SKU: X-12\n9 ცხ.ძ.\nSKU: Y-34\n7 ცხ/ძ" },
    { ...page, text: "გარანტია: 12 თვე" },
    { ...page, url: "https://example.ge/product/other", text: "გარანტია: 3 წელი" },
  ])
  assert.equal(facts.length, 5)
  assert.ok(facts.every(fact => !fact.possibleConflict))
})

test("include the page title and limit prompt size even for flattened pages", () => {
  const pages = Array.from({ length: 12 }, (_, id) => ({
    title: "ჰირომიკი MQ177-4 (9 ცხ.ძ.)",
    url: page.url + id,
    text: "ტექსტი ".repeat(1500) + "სიმძლავრე: 7 ცხ/ძ – 3600",
  }))
  const facts = sourceFacts(pages)
  assert.equal(facts.length, 9)
  assert.ok(facts.every(fact => fact.possibleConflict && fact.excerpts.every(line => line.length <= 160)))
})

test("a component model is not a different product and the second specification survives HTML capture", async () => {
  const { captureBrandWebsite } = await import("../src/infrastructure/web/website-discovery")
  const html = '<main><h1>MQ177-4</h1><ul><li>მოდელი: MQ177-4</li><li>ძრავის მოდელი: 177F</li></ul>' +
    '<table><tr><th>გარანტია</th><td>3 წელი</td></tr></table>' +
    '<p>' + 'აღწერა '.repeat(95) + '<br>მოდელი: MQ177-4<br>ძრავის მოდელი: 177F<br>გარანტია: 12 თვე</p></main>'
  const pages = await captureBrandWebsite("https://example.com/product/mq177-4/", {
    resolveAddresses: async () => ["93.184.216.34"],
    fetchPage: async () => new Response(html, { headers: { "content-type": "text/html" } }),
  })
  const [fact] = sourceFacts(pages.map(p => ({ ...p, title: p.title ?? "MQ177-4" })))
  assert.ok(fact?.possibleConflict)
  assert.match(fact.excerpts.join(" "), /3 წელი.*12 თვე/)
})
