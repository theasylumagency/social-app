import test from "node:test"
import assert from "node:assert/strict"
import { captureBrandWebsite } from "../src/infrastructure/web/website-discovery"
import { buildAssortment, projectAssortment } from "../src/blueprints/social/brand-discovery/assortment"

const capture = (html: string, extra: Record<string, string> = {}) => captureBrandWebsite("https://store.example/", {
  resolveAddresses: async () => ["93.184.216.34"],
  fetchPage: async url => {
    const { origin, pathname } = new URL(String(url))
    assert.equal(origin, "https://store.example")
    const text = pathname === "/" ? html : extra[pathname]
    assert.ok(text)
    return new Response(text, { headers: { "Content-Type": "text/html; charset=utf-8" } })
  },
})
const script = (value: unknown) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`
const product = (price: number) => ({
  "@type": "Product", name: "Motor 175", sku: "green",
  offers: { "@type": "Offer", price, priceCurrency: "GEL" },
})

test("the same name and SKU retain a new price even when the prose is identical", async () => {
  const make = (amount: number) => capture(`<h1>Shop</h1>${script(product(amount))}
    <div class="product-card" data-sku="green"><h2>Motor 175</h2><span class="price">${amount} ₾</span></div>`)
  const [a] = await make(1243)
  const [b] = await make(2458)
  assert.equal(a?.text, b?.text)
  assert.deepEqual(a?.prices?.map(p => [p.name,p.sku,p.amount,p.currency,p.kind]), [["Motor 175","green","1243","GEL","listed"]])
  assert.deepEqual(b?.prices?.map(p => p.amount), ["2458"])
  assert.equal(projectAssortment(buildAssortment([a!])).observedItems, 1)
  assert.match(a!.prices![0]!.evidence, /1243/)
})

test("catalog-only pages, graph variants, ranges and irregular grouping", async () => {
  const pages = await capture('<a href="/shop/">Shop</a>', { "/shop/": script({ "@graph": [
    product(50), { ...product(51), sku: "blue" }, { ...product(99), offers: { price: 99 } },
    { "@type": "ProductGroup", name: "Frames", offers: { "@type": "AggregateOffer", lowPrice: "1 200,25", highPrice: "1.740,50", priceCurrency: "EUR" } },
    { "@type": "Product", name: "Invalid", offers: { price: "129,73,12", priceCurrency: "GEL" } },
  ] }) })
  assert.equal(pages[1]?.catalogOnly, true)
  assert.deepEqual(pages[1]?.prices?.map(p => [p.sku,p.amount,p.kind]), [
    ["green","50","listed"], ["blue","51","listed"], [undefined,"1200.25","range_low"], [undefined,"1740.5","range_high"],
  ])
})

test("prices remain separate from stock, previous prices, installment amounts and missing currencies", async () => {
  const [page] = await capture(`
    <article class="product-card"><h3>Tool A</h3>
      <div class="price"><del><span class="amount">1 700 ₾</span></del><ins><span class="amount">1 350,90 ₾</span></ins></div>
      <div class="installment"><span class="price">110 ₾</span></div>
    </article>
    <li class="product"><h3>Tool B</h3><span class="price">From €950</span></li>
    <div class="product-item"><h3>Tool C</h3><meta itemprop="priceCurrency" content="GBP"><meta itemprop="price" content="199.00"></div>
    <div class="product-card"><h3>Variant ambiguity</h3><span class="price">₾950</span><span class="price">₾900</span></div>
    <div class="product-card"><h3>Unit cost</h3><span class="price">900</span></div>
    <div class="product-card"><h3>Ambiguous currency</h3><span class="price">$990</span></div>
    <div class="product-card"><h3>Old price</h3><s class="price">12 GEL</s></div>
    <div class="product-card" hidden><h3>Hidden</h3><span class="price">1 ₾</span></div>`)
  assert.deepEqual(page?.prices?.map(p => [p.name,p.amount,p.currency,p.kind]), [
    ["Tool A","1700","GEL","regular"], ["Tool A","1350.9","GEL","sale"], ["Tool B","950","EUR","from"], ["Tool C","199","GBP","listed"], ["Old price","12","GEL","regular"],
  ])
})

test("bounded collection discovery keeps equal-price editions distinct from original pieces", async () => {
  const pages = await capture(`<a href="/first">New collection</a><a href="/textile-archive">Wearable works</a>
    <a href="/about">About</a><a href="/studio">Studio</a><a href="/basket?add-to-cart=2">Collection</a>
    <a href="https://other.example/archive">External collection</a>`, {
    "/first": `<article><div><h3><a href="/a">Copper</a><span>, 2026</span></h3><p>$2,200</p></div></article>
      <article><div><h3>Stone</h3><p>$6,000</p></div></article><p>Prices in US dollars.</p>`,
    "/textile-archive": ["Rose","Gold","Silver"].map(name => `<div>
      <div><span>Title</span><span>${name}</span></div><div><span>Price</span><span>€450</span></div>
    </div>`).join(""),
    "/about": "<h1>About</h1>", "/studio": "<h1>Studio</h1>",
  })
  assert.equal(pages.length, 5)
  assert.deepEqual(pages.flatMap(p => p.prices ?? []).map(v => [v.name,v.amount,v.currency]), [
    ["Copper","2200","USD"], ["Stone","6000","USD"], ["Rose","450","EUR"], ["Gold","450","EUR"], ["Silver","450","EUR"],
  ])
  assert.equal(projectAssortment(buildAssortment(pages)).observedItems, 5)
})

test("a crossed-out JSON-LD amount is not duplicated as a current listing", async () => {
  const [page] = await capture(`${script(product(900))}
    <article class="product-card" data-sku="green">
      <h2>Motor 175</h2>
      <del class="price">₾900</del>
      <ins class="price">₾780</ins>
    </article>
    <div class="product-card"><h2>Bad currency</h2><span data-currency="GEL" class="price">$890</span></div>
    <div class="product-card"><h2>Small</h2><b>99 ₾</b></div>
    <div class="product-card"><h2>No price</h2><span class="shipping">10 ₾</span></div>`)
  assert.deepEqual(page?.prices?.map(p => [p.name,p.amount,p.kind]), [
    ["Motor 175","900","regular"], ["Motor 175","780","sale"], ["Small","99","listed"],
  ])
})

test("nested amounts keep lower bounds and reject periodic or per-unit qualifiers", async () => {
  const prices = [
    'From <span class="amount">₾100</span>',
    '<span class="amount">₾110</span> / month',
    '<span class="amount">₾120</span><small>თვეში</small>',
    '<span class="amount">₾130</span> per unit',
    'ფასი იწყება <span class="amount">140 ლარიდან</span>',
    '<span class="amount">150 ₾</span>-დან',
    'საწყისი ფასი <span class="amount">160 ₾</span>',
    '<span class="amount">170 ლარი</span> / კგ',
    '<span class="amount">180 ლარი</span> განვადებით',
    '<span class="amount">190 ლარიდან</span>',
    '<span class="amount">200 ლარი</span>',
  ]
  const [page] = await capture(prices.map((p,i) =>
    `<div class="product-card"><h3>Sample ${i}</h3><div class="price">${p}</div></div>`).join(""))
  assert.deepEqual(page?.prices?.map(p => [p.amount,p.kind]), [
    ["100","from"], ["140","from"], ["150","from"], ["160","from"], ["190","from"], ["200","listed"],
  ])
})

test("OfferCatalog service prices and nested named options keep parent associations without phantom products", async () => {
  const pages = await capture(script({ "@graph": [
    { "@type": "OfferCatalog", name: "Repairs", itemListElement: [
      { "@type": "Offer", priceCurrency: "GEL", price: 49, itemOffered: { "@type": "Service", name: "Tuneup" } },
    ] },
    { "@type": "Product", name: "Frame", offers: [
      { "@type": "Offer", name: "Small", priceCurrency: "EUR", price: 65 },
      { "@type": "Offer", name: "Large", priceCurrency: "EUR", price: 85 },
    ] },
  ] }))
  assert.deepEqual(pages[0]?.prices?.map(p => [p.name,p.amount,p.currency]), [
    ["Tuneup","49","GEL"], ["Frame · Small","65","EUR"], ["Frame · Large","85","EUR"],
  ])
  assert.deepEqual(pages[0]?.assortment?.map(p => [p.name,p.kind]), [
    ["Repairs","category"], ["Tuneup","service"], ["Frame","product"],
  ])
})
