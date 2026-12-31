import assert from "node:assert/strict"
import test from "node:test"
import { refreshSources, sourceNeedsReview } from "../src/application/weekly-planning/source-refresh"
import { emptyDiscovery, type BrandDossier } from "../src/blueprints/social/brand-discovery/model"
import { buildAssortment } from "../src/blueprints/social/brand-discovery/assortment"
import { capturePrices } from "../src/blueprints/social/brand-discovery/commercial"
import { captureBrandWebsite } from "../src/infrastructure/web/website-discovery"

const site = "https://brand.example"
const capturedAt = "2026-08-31T10:00:00Z"
const now = "2026-09-07T09:00:00Z"
function dossier(...paths: string[]): BrandDossier {
  const payload = emptyDiscovery({ website: "brand.example", notes: "Private founder notes", language: "ka" })
  payload.sources = paths.map((path, i) => ({ key: "s" + (i + 1), url: path.startsWith("/") ? site + path : path,
    title: "Old title", text: "Our hours are 9 to 6.", capturedAt }))
  return { payload, revision: 1, sessionId: "approved", confirmedAt: capturedAt }
}

function server(pages: Record<string, Response | string>) {
  const calls: string[] = []
  const fetchPage: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    calls.push(url.href)
    assert.equal(init?.method, "GET")
    assert.equal(init?.redirect, "manual")
    assert.ok(init?.signal)
    const reply = pages[url.pathname]
    return typeof reply === "string" ? new Response(reply, { headers: { "content-type": "text/html" } })
      : reply ?? new Response(null, { status: 404 })
  }
  return { calls, fetchPage, resolveAddresses: async () => ["192.45.67.10"] }
}

test("weekly comparison keeps the approved revision immutable, with one scoped report in source order", async () => {
  const basis = dossier("/?utm_campaign=private#private", "/terms", "/store", "/unreachable")
  const before = structuredClone(basis)
  const fake = server({
    "/": "<p>Our   hours are 9 to 6.</p>",
    "/terms": "<p>We open at 10 on weekends.</p><p>Private material outside excerpt</p>",
    "/store": "<p>Write to store@brand.example or call +995 555 444 333</p>",
  })
  const result = await refreshSources(basis, now, fake)
  assert.deepEqual(basis, before)
  assert.deepEqual(result, {
    checkedAt: now,
    changed: [
      { url: site + "/terms", fields: ["text"], before: "Our hours are 9 to 6.", after: "We open at 10 on weekends." },
      { url: site + "/store", fields: ["text"], before: "Our hours are 9 to 6." },
    ],
    unchanged: [site + "/"], unavailable: [site + "/unreachable"], skipped: 0,
  })
  assert.deepEqual(fake.calls, [site + "/", site + "/terms", site + "/store", site + "/unreachable"])
  assert.equal(sourceNeedsReview(result, basis.payload.sources[0]!.url!), false)
  assert.equal(sourceNeedsReview(result, site + "/store"), true)
  assert.equal(sourceNeedsReview(result, site + "/unreachable"), true)
  assert.equal(sourceNeedsReview(result, site + "/not-checked"), true)
  assert.equal(sourceNeedsReview(undefined, site + "/store"), false)
})

test("compares structured listings and prices against the real discovery capture without visiting new links", async () => {
  const product = (amount: number, sku: string) => '<script type="application/ld+json">' + JSON.stringify({
    "@type": "Product", name: "Canvas shoes", sku, offers: { "@type": "Offer", price: amount, priceCurrency: "GEL" },
  }) + '</script><p>Our hours are 9 to 6.</p>'
  const pages = await captureBrandWebsite(site, server({ "/": product(40, "A-1") }))
  const basis = dossier("/")
  basis.payload.prices = capturePrices(pages, capturedAt)
  basis.payload.assortment = buildAssortment(pages)
  assert.equal(basis.payload.prices.length, 1)
  assert.equal(basis.payload.assortment.rows.length, 1)
  const unchanged = await refreshSources(basis, now, server({ "/": product(40, "A-1") }))
  assert.deepEqual(unchanged.unchanged, [site + "/"])
  const fake = server({ "/": product(42, "A-1") })
  const report = await refreshSources(basis, now, fake)
  assert.deepEqual(report.changed, [{ url: site + "/", fields: ["prices"] }])
  assert.deepEqual(fake.calls, [site + "/"])
  const updated = server({ "/": product(42, "B-2") + '<a href="/catalog/other"></a>' })
  const changed = await refreshSources(basis, now, updated)
  assert.deepEqual(changed.changed, [{ url: site + "/", fields: ["listings", "prices"] }])
  assert.deepEqual(updated.calls, [site + "/"])
  assert.doesNotMatch(JSON.stringify(changed), /Canvas|A-1|B-2/u)
})

test("no website, owner-only, unconfirmed or private sources cannot trigger a read", async () => {
  const fake = server({})
  const noSite = dossier("/")
  noSite.payload.input.website = ""
  const privateOnly = dossier("/owner", "/notes", "/comment")
  privateOnly.payload.sources.forEach((source, i) => { source.key = ["owner", "founder", "correction"][i]! })
  const future = dossier("/")
  future.confirmedAt = "2027-09-07T09:00:00Z"
  const unsafe = dossier("http://brand.example/", "https://evil.example/", "https://owner@brand.example/",
    "/login", "/%70rivate", "/add-to-cart", "/api/orders", "/?action=pay", "/?secret=token", "/store.js", "/checkout", "/%252f")
  for (const basis of [noSite, privateOnly, future, unsafe]) {
    const result = await refreshSources(basis, now, fake)
    assert.doesNotMatch(JSON.stringify(result), /example|owner|notes|token/i)
  }
  assert.deepEqual(fake.calls, [])
})

test("redirects cannot select a different page or origin, and private DNS, oversized and empty responses stay unknown", async () => {
  const basis = dossier("/a", "/b", "/c", "/d", "/e")
  const fake = server({
    "/a": Response.redirect(site + "/other"),
    "/b": Response.redirect("https://foreign.example/b"),
    "/c": new Response("x", { headers: { "content-length": "1000001", "content-type": "text/html" } }),
    "/d": "<html></html>",
    "/e": Response.redirect(site + "/checkout"),
  })
  const result = await refreshSources(basis, now, fake)
  assert.deepEqual(fake.calls, basis.payload.sources.map(s => s.url))
  assert.deepEqual(result.unavailable, fake.calls)
  assert.deepEqual(result.changed, [])
  const blocked = server({})
  const dns = await refreshSources(basis, now, { ...blocked, resolveAddresses: async () => ["127.0.0.1"] })
  assert.deepEqual(blocked.calls, [])
  assert.deepEqual(dns.unavailable, fake.calls)
})

test("prioritizes eight known prose pages and counts excess distinct catalog references once", async () => {
  const basis = dossier(...Array.from({ length: 9 }, (_, index) => "/work/" + index))
  basis.payload.assortment = buildAssortment([{ url: site + "/more", assortment: [{ name: "One" }, { name: "Two" }] }])
  const fake = server({})
  const result = await refreshSources(basis, now, fake)
  assert.deepEqual(fake.calls, basis.payload.sources.slice(0, 8).map(s => s.url))
  assert.equal(result.skipped, 2)
  assert.equal(result.unavailable.length, 8)
})

test("one aggregate deadline also bounds unresponsive DNS or transports and blocks late network calls", { timeout: 2000 }, async () => {
  const fake = server({})
  let finish!: (value: string[]) => void
  const pending = new Promise<string[]>(resolve => { finish = resolve })
  const result = await refreshSources(dossier("/", "/next"), now, { ...fake, timeoutMs: 20, resolveAddresses: async () => pending })
  assert.deepEqual(result.unavailable, [site + "/", site + "/next"])
  finish(["192.45.67.10"])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(fake.calls, [])
  const stalled = await refreshSources(dossier("/", "/next"), now, {
    ...fake, timeoutMs: 50, fetchPage: (input, init) => String(input) === site + "/" ? new Promise(() => {}) :
      server({ "/next": "<p>Our hours are 9 to 6.</p>" }).fetchPage(input, init),
  })
  assert.deepEqual(stalled.unavailable, [site + "/"])
  assert.deepEqual(stalled.unchanged, [site + "/next"])
})

test("the comparison respects discovery's condition-page text window", async () => {
  const warranty = Array.from({ length: 15 }, (_, i) => "<p>Warranty " + i + " " + "details ".repeat(55) + "</p>").join("")
  const html = { "/": '<a href="/warranty">Warranty</a>', "/warranty": warranty }
  const pages = await captureBrandWebsite(site, server(html))
  const basis = dossier("/", "/warranty")
  assert.equal(pages[1]?.text.length, 5000)
  basis.payload.sources.forEach((s, i) => { s.text = pages[i]!.text })
  const report = await refreshSources(basis, now, server(html))
  assert.deepEqual(report.unchanged, [site + "/", site + "/warranty"])
})

test("hidden switch prices require follow-up and never prompt a script read or a fabricated removal", async () => {
  const basis = dossier("/pricing")
  const price = { id: "p1", name: "Basic · annual", amount: "99", currency: "GEL", kind: "listed" as const,
    evidence: "ტარიფის გადამრთველი: Basic 99", url: site + "/pricing", capturedAt }
  basis.payload.prices = [price, { ...price, id: "p2", url: site + "/bundle.js" }]
  const fake = server({ "/pricing": '<p>Our hours are 9 to 6.</p><script src="/bundle.js"></script>' })
  const report = await refreshSources(basis, now, fake)
  assert.deepEqual(report.unavailable, [site + "/pricing"])
  assert.equal(report.skipped, 1)
  assert.deepEqual(report.changed, [])
  assert.deepEqual(fake.calls, [site + "/pricing"])
})
