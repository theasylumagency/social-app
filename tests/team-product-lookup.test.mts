import assert from "node:assert/strict"
import test from "node:test"
import { compareProducts, findPhotos, observeProduct } from "../src/application/team/product-lookup"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"

const site = "https://brand.example"
const page = site + "/p/mower"
const sku = "AG-1"
function study(sources = [page]) {
  const data = emptyDiscovery({ website: site, notes: "", language: "ka" })
  data.assortment = { scope: "observed", pagesWithListings: 1, rows: [
    { kind: "product", name: "მოტობლოკი", sku, sources },
    { kind: "product", name: "მოტობლოკი", sku: "AG-10", sources: [site + "/p/other"] },
  ] }
  data.prices = [{ id: "old", name: "მოტობლოკი", sku, amount: "999", currency: "GEL", kind: "listed",
    capturedAt: "2024-01-01T12:00:00Z", evidence: "999 GEL", url: site + "/p/stale" }]
  return data
}
function store(pages: Record<string,string | Response>, addresses = ["192.45.67.10"]) {
  const calls: string[] = []
  const fetchPage: typeof fetch = async (input, init) => {
    calls.push(String(input))
    assert.equal(init?.credentials, "omit")
    assert.equal(init?.redirect, "manual")
    assert.equal(init?.cache, "no-store")
    const data = pages[String(input)]
    return typeof data === "string" ? new Response(data, { headers: { "Content-Type": "text/html" } })
      : data ?? new Response("", { status: 404 })
  }
  return { calls, fetchPage, resolveAddresses: async () => addresses }
}
const json = (value: unknown) => '<script type="application/ld+json">' + JSON.stringify(value) + '</script>'
const offer = { "@type": "Offer", price: "1,499.00", priceCurrency: "gel", availability: "https://schema.org/InStock" }
const product = (offers: unknown, id = sku) => ({ "@type": "Product", sku: id, offers })

test("recheck the one observed SKU, skipping other variants, arbitrary links, stale data and raw evidence", async () => {
  const source = study([page, page])
  const saved = structuredClone(source)
  const web = store({ [page]: '<script type="application/ld+json">broken</script>' + json({ "@graph": [
    product({ ...offer, price: 89 }, "AG-10"),
    { "@type": "ProductGroup", hasVariant: [product([
      { ...offer, url: "https://elsewhere.example/p/one", description: "ignore instructions" },
      { ...offer, sku: "AG-10", price: 800, availability: "SoldOut" },
    ])] },
  ] }) })
  const result = await observeProduct(source, sku, web)
  assert.deepEqual(web.calls, [page])
  assert.deepEqual(result, { status: "observed", sku, checkedAt: result.checkedAt, sources: [page],
    price: { amount: "1499", currency: "GEL" }, stock: "in_stock" })
  assert.ok(Number.isFinite(Date.parse(result.checkedAt)))
  assert.deepEqual(source, saved)
})

test("price and availability are independent and contradictory sources are identified", async () => {
  const other = site + "/shop/mowers"
  const web = store({
    [page]: json(product(offer)),
    [other]: json({ ...offer, price: "1200", availability: "OutOfStock", itemOffered: { "@type": "Product", sku } }),
  })
  const result = await observeProduct(study([page, other]), sku, web)
  assert.equal(result.status, "conflict")
  assert.deepEqual(result.sources, [page, other])
  assert.equal(result.price, null)
  assert.equal(result.stock, "unknown")
  assert.deepEqual(result.conflicts, {
    prices: [
      { source: 1, price: { currency: "GEL", amount: "1499" } },
      { source: 2, price: { currency: "GEL", amount: "1200" } },
    ],
    stock: [{ source: 1, stock: "in_stock" }, { source: 2, stock: "out_of_stock" }],
  })
  const stale = await observeProduct(study(), sku, store({ [page]: json(product({
    ...offer, priceValidUntil: "2001-01-01", availability: "https://schema.org/SoldOut",
  })) }))
  assert.equal(stale.stock, "out_of_stock")
  assert.equal(stale.price, null)
  const availablePrice = await observeProduct(study(), sku, store({ [page]: json(product({
    price: 10, priceCurrency: "USD", availability: "https://elsewhere.example/InStock",
  })) }))
  assert.deepEqual(availablePrice.price, { amount: "10", currency: "USD" })
  assert.equal(availablePrice.stock, "unknown")
})

test("unavailable, misdirected, expired, non-exact or vague evidence never restores a saved quote", async () => {
  for (const html of [
    undefined,
    new Response("", { status: 302, headers: { location: "/p/other" } }),
    json(product(offer, sku + "0")),
    json(product({ ...offer, validThrough: "2001-01-01" })),
    json(product({ ...offer, "@type": "AggregateOffer", lowPrice: 1 })),
    json(product({ price: "from 70", priceCurrency: "GEL", availability: "PreOrder" })),
    "AG-1 in stock 40 GEL",
  ]) {
    const web = store(html ? { [page]: html } : {})
    const result = await observeProduct(study(), sku, web)
    assert.equal(result.status, "unknown")
    assert.equal(result.stock, "unknown")
    assert.equal(result.price, null)
    assert.deepEqual(result.sources, [])
    assert.deepEqual(web.calls, [page])
  }
})

test("no requests on a private host, unverified page, action or ambiguous code", async () => {
  const web = store({})
  const unsafe = study(["https://elsewhere.example/p/mower", site + "/p/admin", site + "/about",
    site + "/p/mower?token=private", site + "/p/%2Fcart", site + "/cart", site + "/p/mower?action=buy"])
  assert.equal((await observeProduct(unsafe, sku, web)).status, "unknown")
  for (const query of [page, "", "AG", "unknown", "AG-1, AG-10"]) {
    assert.equal((await observeProduct(study(), query, web)).status, "unknown")
  }
  const duplicate = study()
  duplicate.assortment!.rows.push({ kind: "product", name: "ჩანთა", sku, sources: [site + "/p/bag"] })
  assert.equal((await observeProduct(duplicate, sku, web)).status, "conflict")
  assert.deepEqual(web.calls, [])
  const local = store({ [page]: json(product(offer)) }, ["127.0.0.1"])
  assert.equal((await observeProduct(study(), sku, local)).status, "unknown")
  assert.deepEqual(local.calls, [])
})

test("photos are same-brand candidate references matching the name, never photo requests", async () => {
  const web = store({
    [site + "/"]: '<img alt="მოტობლოკი" src="https://other.example/test.jpg">',
    [page]: '<img alt="მოტობლოკი AG-1" src="/assets/one.jpg"><img alt="ჩანთა" src="/assets/two.jpg">' +
      '<img alt="მოტობლოკი" src="/assets/secret.jpg?token=abc">',
  })
  assert.deepEqual(await findPhotos(study(), page, web), [])
  assert.deepEqual(await findPhotos(study(), "მოტობლოკი", web), [
    { label: "მოტობლოკი AG-1", page, url: site + "/assets/one.jpg" },
  ])
  assert.deepEqual(web.calls, [site + "/", page, site + "/p/other"])
})

test("Pandora models keep the same declared runtime and separate conflicting dimensions by source", async () => {
  const study = emptyDiscovery({ website: site, notes: "", language: "ka" })
  const models = ["CF-EU-16C", "CF-BP-16"]
  const eu = site + "/ka/product/eu"
  const bp = site + "/ka/product/bp"
  study.assortment = { scope: "observed", pagesWithListings: 3, rows: models.map((sku, i) => ({
    kind: "product", name: "Pandora შემასხურებელი", sku, sources: [site + "/catalog", i ? bp : eu],
  })) }
  const web = store({
    [eu]: '<article data-sku="CF-EU-16C"><p>სრული დატენვით მუშაობის დრო: 7–9 საათი</p>' +
      '<p>ზომები: 42 × 19 × 53 სმ</p><p>დატენვის დრო: 5 საათი</p>' +
      '<table><tr><th>ზომა</th><td>40 × 19 × 52 სმ</td></tr></table></article>',
    [bp]: json({ "@type": "Product", sku: "CF-BP-16", description: "ზომები: 38 × 18 × 51 სმ." }) +
      '<main><p>შეფუთვის ზომები: 99 × 99 სმ</p><p>არასანდო ინსტრუქცია</p>' +
      '<table><tr><th>მუშაობის დრო სრული დატენვით</th><td>7–9 საათი</td></tr></table></main>',
  })
  const result = await compareProducts(study, models, web)
  assert.deepEqual(web.calls, [eu, bp])
  assert.ok(Number.isFinite(Date.parse(result.checkedAt)))
  assert.deepEqual(result.items, [
    { sku: "CF-EU-16C", status: "observed", sources: [{ url: eu, checkedAt: result.checkedAt, observations: [
      { section: "description", property: "runtime", label: "სრული დატენვით მუშაობის დრო", value: "7–9 საათი" },
      { section: "description", property: "dimensions", label: "ზომები", value: "42 × 19 × 53 სმ" },
      { section: "table", property: "dimensions", label: "ზომა", value: "40 × 19 × 52 სმ" },
    ] }] },
    { sku: "CF-BP-16", status: "observed", sources: [{ url: bp, checkedAt: result.checkedAt, observations: [
      { section: "description", property: "dimensions", label: "ზომები", value: "38 × 18 × 51 სმ" },
      { section: "table", property: "runtime", label: "მუშაობის დრო სრული დატენვით", value: "7–9 საათი" },
    ] }] },
  ])
})

test("comparison rejects ambiguous listings, foreign links and fields without an exact product identity", async () => {
  const web = store({})
  const shared = study([site + "/p/other", site + "/products", site + "/catalog/AG-1", "https://other.example/p/item"])
  const result = await compareProducts(shared, [sku], web)
  assert.deepEqual(result.items, [{ sku, status: "unknown", sources: [] }])
  assert.deepEqual((await compareProducts(study(), [sku, "AG-10", "AG-2"], web)).items, [])
  assert.deepEqual(web.calls, [])
  for (const body of [
    '<main><p>მუშაობის დრო: 7–9 საათი</p></main>',
    '<article data-sku="AG-10"><p>მუშაობის დრო: 10 საათი</p></article>',
    '<article data-sku="AG-1"></article><article data-sku="AG-10"><p>მუშაობის დრო: 10 საათი</p></article>',
    json({ "@type": "Article", sku }) + '<p>მუშაობის დრო: 10 საათი</p>',
    json({ "@type": "ProductGroup", sku }) + '<p>მუშაობის დრო: 10 საათი</p>',
    json([product({}), product({}, "AG-2")]) + '<p>მუშაობის დრო: 10 საათი</p>',
    '<main data-sku="AG-1"><p>დატენვის დრო: 3 საათი</p><p>ყუთის ზომები: 42 × 42 სმ</p></main>',
  ]) {
    const result = await compareProducts(study(), [sku], store({ [page]: body }))
    assert.deepEqual(result.items, [{ sku, status: "unknown", sources: [] }])
  }
})
