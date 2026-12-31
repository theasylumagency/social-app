import test from "node:test"
import assert from "node:assert/strict"
import { captureBrandWebsite } from "../src/infrastructure/web/website-discovery"
import { advanceDiscovery, compileBusinessContext } from "../src/application/brand-discovery/advance"
import { buildAssortment, projectAssortment } from "../src/blueprints/social/brand-discovery/assortment"
import { emptyDiscovery, publicDiscoveryPayload, planningDiscoveryPayload, type DiscoverySession } from "../src/blueprints/social/brand-discovery/model"
import { BUSINESS_UNDERSTANDING_SCHEMA } from "../src/blueprints/social/brand-discovery/schemas"
import { validateSchema, validateUnderstanding } from "../src/blueprints/social/brand-discovery/validation"
import { compileCreativeInput } from "../src/blueprints/social/creative/context"
import { exploreCreativeDirections } from "../src/application/weekly-planning/creative"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { understanding, fixtureReasoner, note } from "./brand-discovery-fixture"

const website = "https://store.example/"
const now = "2026-12-21T00:00:00.000Z"
const initial = (): DiscoverySession => ({
  id: "d", ownerId: "owner", brandId: null, revision: 1, status: "queued", step: "sources",
  payload: emptyDiscovery({ website, language: "ka", notes: note + " private-notes-sentinel" }),
  error: null, updatedAt: now, leaseUntil: null,
})
const capture = (page: (url: URL) => string) => captureBrandWebsite(website, {
  resolveAddresses: async () => ["93.184.216.34"],
  fetchPage: async url => new Response(page(new URL(String(url))), { headers: { "Content-Type": "text/html" } }),
})

test("the corpus stores a separate public assortment, including late JSON-LD products, services and navigation categories", async () => {
  const products = Array.from({ length: 203 }, (_, i) => ({
    "@type": "ListItem", item: { "@type": "Product", name: "სახელი " + i, sku: "code-" + i, category: i === 202 ? "იშვიათი" : "საერთო", offers: { price: 75 } },
  }))
  const pages = await capture(url => url.pathname === "/" ? `
    <main><h1>Shop</h1><a href="/shop/">Shop</a>
    <a href="https://unrelated.example/shop/">Off site</a><a href="/shop/?add-to-cart=1">Cart</a></main>
  ` : `
    <script type="application/ld+json">invalid-json</script>
    <script type="application/ld+json">${JSON.stringify({ "@graph": [
      { "@type": "ItemList", itemListElement: products }, { "@type": "Article", name: "editorial-sentinel" },
      { "@type": "OfferCatalog", name: "დამატებითი", itemListElement: [{ "@type": "Offer", itemOffered: { "@type": "Service", name: "მორგება" } }] },
    ] })}</script>
    <article class="product-card" data-category-name="მცირე"><h3>მცირე ნივთი</h3><b>99 ₾</b></article>
    <div class="product-card" hidden><h2>hidden-sentinel</h2></div>
    <h3>ordinary-heading-sentinel</h3>
  `)
  assert.equal(pages.length, 2)
  assert.equal(pages[1]?.catalogOnly, true)
  const map = buildAssortment(pages)
  const view = projectAssortment(map)
  assert.equal(view.observedItems, 205)
  assert.equal(view.omittedNames, 0)
  assert.equal(view.omittedCategories, 0)
  assert.deepEqual(view.categories, ["საერთო", "იშვიათი", "დამატებითი", "მცირე"])
  assert.deepEqual(map.rows.find(x => x.sku === "code-202")?.sources, [website + "shop/"])
  assert.ok(map.rows.some(x => x.kind === "service" && x.name === "მორგება"))
  assert.doesNotMatch(JSON.stringify(view), /sentinel|₾|offers|price|store\.example|code-202/)

  const session = initial()
  const first = await advanceDiscovery(session, { capture: async () => pages, reason: fixtureReasoner(), now: () => now })
  assert.equal(first.payload.assortment?.capturedAt, now)
  assert.equal(first.payload.assortment?.rows.length, map.rows.length)
  const calls: BrandModelCall[] = []
  const second = await advanceDiscovery({ ...session, ...first }, {
    capture: async () => { throw Error("must use snapshot") }, reason: fixtureReasoner(calls),
  })
  assert.deepEqual((calls[0]!.input as { observedCatalogCategories: string[] }).observedCatalogCategories, view.categories)
  assert.doesNotMatch(JSON.stringify(calls[0]!.input), /code-202|სახელი 201/)
  assert.equal(publicDiscoveryPayload(second.payload).assortment,undefined)
  const p = planningDiscoveryPayload(second.payload)
  assert.ok(p.sources.every(s => !s.text))
  assert.deepEqual(compileBusinessContext(p).observedCatalogCategories, view.categories)
  const input = compileCreativeInput({ sessionId: "d", revision: 1, confirmedAt: now, payload: p }, ["facebook"])
  const withExtras = { ...input, assortment: { ...input.assortment!, privateNote: "metadata-sentinel" } }
  await exploreCreativeDirections(withExtras, async <T,>(call: BrandModelCall) => {
    const request = JSON.stringify(call.input)
    assert.doesNotMatch(request, /სახელი 202/)
    assert.deepEqual((call.input as typeof input).assortment?.categories, view.categories)
    assert.doesNotMatch(request, /sentinel|code-202|store\.example|facebook|sourceKey|exactExcerpt/)
    return { ideas: [] } as T
  })
})

test("coverage is transparent, category-balanced and deterministic even when the catalog is too large for one request", () => {
  const labels = Array.from({ length: 3000 }, (_, i) => ({ name: "Listing " + i, category: "Common" }))
  labels.push({ name: "Single", category: "Small" })
  const map = buildAssortment([
    { url: website, assortment: labels },
    { url: website + "shop/", assortment: [{ name: "single", category: "Small" }, { name: "Only a category", kind: "category" }] },
    { url: "javascript:void(0)", assortment: [{ name: "invalid" }] },
    { url: "https://user:secret@store.example", assortment: [{ name: "invalid" }] },
  ])
  const view = projectAssortment(map, 200)
  assert.equal(map.rows.length, 3002)
  assert.equal(map.pagesWithListings, 2)
  assert.equal(map.rows[3000]?.sources.length, 2)
  assert.equal(view.observedItems, 3001)
  assert.ok(view.omittedNames > 0)
  assert.deepEqual(view.groups.find(g => g.category === "Small")?.names, ["Single"])
  assert.deepEqual(view.categories, ["Common", "Small", "Only a category"])
  assert.deepEqual(projectAssortment(map, 200), view)
  assert.equal(projectAssortment(map, 1).omittedCategories, 3)
  assert.equal(map.rows[2999]?.name, "Listing 2999")
})

test("bounded public capture reports gaps without losing unvisited category labels or following unrelated links", async () => {
  let fetched = 0
  const pages = await capture(url => {
    fetched++
    assert.equal(url.origin, new URL(website).origin)
    if (url.pathname !== "/") return "<html></html>"
    return '<a href="https://other.example/shop/">External</a>' + Array.from({ length: 80 }, (_, i) =>
      '<a href="/product-category/line-' + i + '/">Line ' + i + ' <small class="count">(2)</small></a>').join("")
  })
  assert.ok(fetched <= 17)
  assert.equal(pages[0]!.partialCatalog, true)
  assert.equal(projectAssortment(buildAssortment(pages)).categories.length, 80)
  const session = initial()
  const discovered = await advanceDiscovery(session, { capture: async () => pages, reason: fixtureReasoner() })
  assert.ok(discovered.payload.sourceWarnings.some(w => w.includes("კატალოგის")))
  const retry = await advanceDiscovery({ ...session, payload: discovered.payload }, { capture: async () => { throw Error() }, reason: fixtureReasoner() })
  assert.equal(retry.payload.assortment, undefined)
})

test("source-grounded lines and observations can exceed old limits without weakening unrelated validators", () => {
  const output = structuredClone(understanding)
  output.offers = Array.from({ length: 45 }, (_, i) => ({ ...understanding.offers[0]!, name: "Line " + i }))
  output.distinctiveSignals = Array.from({ length: 12 }, (_, i) => ({ ...understanding.distinctiveSignals[0]!, statement: "Detail " + i }))
  output.audienceSignals = [...output.distinctiveSignals]
  assert.deepEqual(validateSchema(output, BUSINESS_UNDERSTANDING_SCHEMA), [])
  assert.deepEqual(validateUnderstanding(output, [{ key: "founder", url: null, title: "", text: note, capturedAt: now }]), [])
  output.audienceSignals[11] = { ...output.audienceSignals[11]!, exactExcerpt: "Unsupported claim." }
  assert.ok(validateUnderstanding(output, [{ key: "founder", url: null, title: "", text: note, capturedAt: now }]).length)
  assert.ok(validateSchema({ ...output, offers: [] }, BUSINESS_UNDERSTANDING_SCHEMA).length)
  assert.ok(validateSchema(Array(31).fill("x"), { type: "array", items: { type: "string" } }).length)
  assert.ok(validateSchema(Array(7).fill("x"), { type: "array", minItems: 1, maxItems: 6 }).length)
})

test("public catalog capture ignores transactional links and refuses offsite supplemental redirects", async () => {
  const requested: string[] = []
  const pages = await captureBrandWebsite(website, {
    resolveAddresses: async () => ["93.184.216.34"],
    fetchPage: async url => {
      requested.push(String(url))
      if (String(url) === website) return new Response('<a href="/product/other?add-to-cart=2">Product</a><a href="/shop/">Shop</a>', { headers: { "Content-Type": "text/html" } })
      return new Response(null, { status: 302, headers: { location: "https://another.example/items" } })
    },
  })
  assert.deepEqual(requested, [website, website + "shop/"])
  assert.equal(pages[0]!.partialCatalog, true)
  assert.equal(buildAssortment(pages).rows.length, 0)
})
