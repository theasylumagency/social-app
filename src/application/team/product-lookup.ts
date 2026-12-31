import { readDeclaredSpec, type DeclaredSpec } from "../../blueprints/social/brand-discovery/declared-spec"
import { sourceNeedsReview, type SourceRefresh } from "../weekly-planning/source-refresh"
import { loadBuffer, type CheerioAPI } from "cheerio"
import type { DiscoveryPayload } from "../../blueprints/social/brand-discovery/model"
import { isIsoDate, isIsoDateTime } from "../../core/domain/primitives"
import { createPriceCollector } from "../../infrastructure/web/price-capture"
import { inspectCatalogHtml, type WebsiteDiscoveryDependencies } from "../../infrastructure/web/website-discovery"
import { catalogPage, matchingImages, productDetail } from "../weekly-planning/editor-images"

type Dependencies = Pick<WebsiteDiscoveryDependencies, "fetchPage" | "resolveAddresses">
type Price = { amount: string; currency: string }
type Stock = "in_stock" | "out_of_stock"
type ProductObservation = {
  status: "observed" | "unknown" | "conflict"
  sku: string
  price: Price | null
  stock: Stock | "unknown"
  checkedAt: string
  sources: string[]
  /** One-based positions in sources. Keep conflicting values separate. */
  conflicts?: {
    prices?: { source: number; price: Price }[]
    stock?: { source: number; stock: Stock }[]
  }
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const schemaName = (v: unknown) => typeof v === "string" ? v.trim().replace(/^https?:\/\/schema\.org\//iu, "") : ""
const code = (v: unknown) => typeof v === "string" || Number.isSafeInteger(v) ? String(v).trim().normalize("NFC") : ""

function inWindow(value: unknown, now: string, start = false) {
  if (value === undefined) return true
  if (typeof value !== "string") return false
  if (isIsoDate(value)) return start ? value <= now.slice(0,10) : value >= now.slice(0,10)
  if (!isIsoDateTime(value) || !/(?:Z|[+-]\d\d:\d\d)$/u.test(value)) return false
  return start ? Date.parse(value) <= Date.parse(now) : Date.parse(value) >= Date.parse(now)
}

type SchemaNode = Record<string, unknown>
function visitSchema($: CheerioAPI, read: (node: SchemaNode, types: string[], product?: SchemaNode) => void) {
  function visit(node: unknown, depth = 0, product?: Record<string, unknown>): void {
    if (depth > 12) return
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1, product)
      return
    }
    if (!record(node)) return
    const types = [node["@type"]].flat().map(schemaName)
    if (types.includes("Product") || types.includes("ProductGroup")) visit(node.offers, depth + 1, node)
    read(node, types, product)
    for (const key of ["@graph", "mainEntity", "hasOfferCatalog", "itemListElement", "item", "itemOffered", "hasVariant"]) {
      if (node[key]) visit(node[key], depth + 1)
    }
  }
  $('script[type="application/ld+json"]').each((_i, element) => {
    try { visit(JSON.parse($(element).text())) } catch { /* Ignore malformed data blocks. */ }
  })
}

/** Read structured offers only. A variant cannot inherit a sibling's price,
 * and an amount never implies availability. Ignore arbitrary links and prose. */
function readOffers(html: Buffer, sku: string, now: string) {
  const $ = loadBuffer(html, { encoding: { defaultEncoding: "utf-8" } })
  const prices = createPriceCollector($)
  const stock = new Set<Stock>()
  visitSchema($, (node, types, product) => {
    if (types.includes("Offer") || (product && node["@type"] === undefined)) {
      const item = record(node.itemOffered) ? node.itemOffered : undefined
      const codes = [product?.sku, node.sku, item?.sku].filter(v => v !== undefined).map(code)
      if (codes.length && codes.every(v => v === sku) && !types.includes("AggregateOffer") &&
          inWindow(node.validFrom, now, true) && inWindow(node.validThrough, now)) {
        if (inWindow(node.priceValidUntil, now)) prices.structured({ name: sku, sku }, node)
        const state = schemaName(node.availability)
        if (state === "InStock") stock.add("in_stock")
        if (["OutOfStock", "SoldOut", "Discontinued"].includes(state)) stock.add("out_of_stock")
      }
    }
  })
  return { stock, prices: prices.results().filter(p => p.kind === "listed") }
}

const validCode = /^[\p{L}\d][\p{L}\d ._+/-]{0,99}$/u
function productPages(payload: DiscoveryPayload, sku: string) {
  const rows = payload.assortment?.rows.filter(r => r.kind === "product" && code(r.sku) === sku) ?? []
  if (new Set(rows.map(r => r.name.normalize("NFC").toLocaleLowerCase("ka"))).size > 1) return
  const website = payload.input.website
  const pages = new Set<string>()
  for (const row of rows) for (const source of row.sources) {
    const page = catalogPage(website, source)
    if (page) pages.add(page)
  }
  return [...pages]
}

async function inspectPages(website: string, pages: string[], deps: Dependencies) {
  if (!pages.length || pages.length > 4) return []
  const controller = new AbortController()
  const timeout = new Promise<[]>(resolve => controller.signal.addEventListener("abort", () => resolve([]), { once: true }))
  const timer = setTimeout(() => controller.abort(), 4800)
  try {
    const requests = pages.map(page => inspectCatalogHtml(website, page, controller.signal, deps))
    const replies = await Promise.race([Promise.allSettled(requests), timeout])
    return replies.flatMap(reply => reply.status === "fulfilled" ? [reply.value] : [])
  } finally { clearTimeout(timer) }
}

/** A point-in-time observation. Only the exact product's stored catalog
 * references can select pages. No saved price or stock is used as a fallback. */
export async function observeProduct(payload: DiscoveryPayload, query: string, deps: Dependencies = {}): Promise<ProductObservation> {
  const sku = code(query)
  const checkedAt = new Date().toISOString()
  const result: ProductObservation = { status: "unknown", sku: "", price: null, stock: "unknown", checkedAt, sources: [] }
  if (!validCode.test(sku)) return result
  result.sku = sku
  const pages = productPages(payload, sku)
  if (!pages) return { ...result, status: "conflict" }
  const prices = new Map<string, { source: number; price: Price }>()
  const stock = new Map<Stock, { source: number; stock: Stock }>()
  for (const { url, html } of await inspectPages(payload.input.website, pages, deps)) {
    const data = readOffers(html, sku, checkedAt)
    if (!data.prices.length && !data.stock.size) continue
    const source = result.sources.push(url)
    for (const { amount, currency } of data.prices) prices.set(currency + amount, { source, price: { amount, currency } })
    for (const state of data.stock) stock.set(state, { source, stock: state })
  }
  if (prices.size === 1) result.price = prices.values().next().value!.price
  if (stock.size === 1) result.stock = stock.values().next().value!.stock
  if (prices.size > 1 || stock.size > 1) {
    result.status = "conflict"
    result.conflicts = {
      ...(prices.size > 1 && { prices: [...prices.values()].slice(0, 4) }),
      ...(stock.size > 1 && { stock: [...stock.values()] }),
    }
  } else if (result.sources.length) result.status = "observed"
  return result
}

type Specification = DeclaredSpec & { section: "description" | "table" }

/** Declared specifications only. Reject a second product on the page and
 * preserve contradictory table and description entries independently. */
function specifications(html: Buffer, sku: string) {
  const $ = loadBuffer(html, { encoding: { defaultEncoding: "utf-8" } })
  const observations = new Map<string, Specification>()
  const codes = new Set<string>()
  function add(section: Specification["section"], text: string) {
    for (const line of text.split(/[\n;]|[.]\s+/u, 24)) {
      const clean = line.replace(/\s+/gu, " ").trim().replace(/\.$/u, "")
      if (clean.length > 160) continue
      const id = /^(?:(?:product )?(?:id|sku|code)|(?:პროდუქტის )?(?:კოდი|id|sku))(?: *[:#] *| +)(.+)$/iu
        .exec(clean.replace(/^[*•-] +/u, ""))
      if (id) codes.add(code(id[1]))
      const spec = readDeclaredSpec(clean)
      if (spec) observations.set(JSON.stringify([section, spec]), { section, ...spec })
    }
  }
  let products = 0, group = false
  visitSchema($, (node, types, parent) => {
    if (types.includes("ProductGroup")) group = true
    if ((parent || types.includes("Product")) && node.sku !== undefined) codes.add(code(node.sku))
    if (types.includes("Product")) {
      products++
      if (code(node.sku) === sku && typeof node.description === "string") add("description", node.description)
    }
  })
  $("script,style,noscript,template,svg,[hidden],[aria-hidden=true],aside,footer,nav,header").remove()
  const cards = $('[itemtype$="/Product"], .product-card, .product-item, [data-product-name], [data-sku], article')
  if (group || products > 1 || cards.length > 1 || $("main").length > 1 || $("h1").length > 1) return []
  const root = cards.length ? cards : $("main").length ? $("main") : $("body")
  const ids = '[data-sku],[itemprop="sku"],.sku'
  root.find(ids).addBack(ids).each((_i, node) => {
    const entry = $(node)
    if (entry.attr("data-sku") !== undefined) codes.add(code(entry.attr("data-sku")))
    if (entry.is('[itemprop="sku"],.sku')) {
      if (entry.attr("content") !== undefined) codes.add(code(entry.attr("content")))
      if (entry.text().trim()) codes.add(code(entry.text()))
    }
  })
  root.find("br").replaceWith("\n")
  root.find('p, li, .description, .product-description, [itemprop="description"]').slice(0, 80).each((_i, node) => {
    if (!$(node).closest("table").length && !$(node).find("table, p, li").length) add("description", $(node).text())
  })
  root.find("tr").slice(0, 80).each((_i, row) => {
    const cells = $(row).children("th,td")
    if (cells.length === 2) add("table", cells.first().text() + " " + cells.last().text())
  })
  return codes.size === 1 && codes.has(sku) && observations.size <= 16 ? [...observations.values()] : []
}

// An archived declaration is neither a live observation nor an approved
// public fact. Keep the original date. Never fall back to stale page text.
function archivedSources(p: DiscoveryPayload, sku: string, refresh?: SourceRefresh) {
  const map = p.assortment
  if (!map?.capturedAt || !isIsoDateTime(map.capturedAt)) return []
  const rows = map.rows.filter(r => r.kind === "product" && code(r.sku) === sku)
  if (rows.length !== 1 || !rows[0]?.declarations?.length) return []
  const row = rows[0]
  if (row.sources.length > 3 || row.declarations!.length > 48) return []
  const capturedAt = map.capturedAt
  const result = []
  for (const [index, url] of row.sources.entries()) {
    const declared = row.declarations!.filter(d => d.sourceIndex === index)
    if (!declared.length) continue
    if (declared.length > 16 || catalogPage(p.input.website, url) !== url || sourceNeedsReview(refresh, url)) return []
    const observations: DeclaredSpec[] = []
    for (const entry of declared) {
      // Re-parse persisted fields and project a closed vocabulary only.
      const spec = readDeclaredSpec([entry.label, entry.value, entry.condition].filter(Boolean).join(" "))
      if (!spec || spec.property !== entry.property || spec.value !== entry.value || spec.label !== entry.label ||
        spec.condition !== entry.condition) return []
      observations.push(spec)
    }
    result.push({url, capturedAt, observations})
  }
  return result
}

export async function compareProducts(payload: DiscoveryPayload, skuList: string[], deps: Dependencies = {}, refresh?: SourceRefresh) {
  const checkedAt = new Date().toISOString()
  const codes = [...new Set(skuList.map(code))]
  if (!codes.length || codes.length > 2 || codes.some(sku => !validCode.test(sku))) return { checkedAt, items: [] }
  const targets = codes.map(sku => {
    const pages = (productPages(payload, sku) ?? []).filter(page => {
      const url = new URL(page)
      return productDetail(url) && !url.search && !payload.assortment?.rows.some(row =>
        row.kind === "product" && code(row.sku) !== sku && row.sources.includes(page))
    })
    return { sku, pages }
  })
  const pages = await inspectPages(payload.input.website, targets.flatMap(target => target.pages), deps)
  const canonical = (url: string) => url.replace(/\/$/u, "")
  const items = targets.map(({ sku, pages: known }) => {
    const sources = pages.flatMap(({ url, html }) => {
      if (!known.some(page => canonical(page) === canonical(url))) return []
      const observations = specifications(html, sku)
      return observations.length ? [{ url, checkedAt, observations }] : []
    })
    const archive = archivedSources(payload, sku, refresh)
    return { sku, status: sources.length ? "observed" : archive.length ? "captured_only" : "unknown", sources,
      ...(archive.length ? { archive } : {}) }

  })
  return { checkedAt, items }
}

/** Only candidate references. No media is downloaded, attached or approved. */
export async function findPhotos(payload: DiscoveryPayload, query: string, deps: Dependencies = {}) {
  if (!query.trim() || query.length > 180 || /[<>@\p{Cc}\p{Cf}]|https?:|www\./iu.test(query)) return []
  return matchingImages(payload, payload.input.website, [{ title: query }], deps)
}
