import { buildAssortment, type AssortmentMap } from "../../blueprints/social/brand-discovery/assortment"
import { capturePrices, type PriceRecord } from "../../blueprints/social/brand-discovery/commercial"
import type { BrandDossier } from "../../blueprints/social/brand-discovery/model"
import { publicSourceUrl } from "../../blueprints/social/brand-discovery/public-source-url"
import { isIsoDateTime } from "../../core/domain/primitives"
import { inspectCatalogSnapshot, type WebsiteDiscoveryDependencies } from "../../infrastructure/web/website-discovery"

type Change = { url: string; fields: ("text" | "prices" | "listings")[]; before?: string; after?: string }
/** A private report about the confirmed sources. Differences can flag a claim
 * for review but never become new citations or edits to the approved dossier. */
export type SourceRefresh = {
  checkedAt: string
  changed: Change[]
  unchanged: string[]
  unavailable: string[]
  skipped: number
}
type Dependencies = Pick<WebsiteDiscoveryDependencies, "fetchPage" | "resolveAddresses"> & { timeoutMs?: number }
const MAX_PAGES = 8
const DEADLINE_MS = 6000

export const sensitive = /[<>\p{Cc}\p{Cf}@]|https?:|www\.|bearer\s+\S+|(?:token|api[_-]?key|password|secret|session|signature|პაროლი)\s*[=:]|(?:\d[\s().+-]*){9}/iu

export function instant(value: string) {
  return typeof value === "string" && isIsoDateTime(value) && /(?:Z|[+-]\d\d:\d\d)$/u.test(value)
    ? Date.parse(value) : NaN
}

export function pageUrl(raw: string | null, site?: URL) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 500 || /[\\\p{Cc}]/u.test(raw)) return
  const href = publicSourceUrl(!site && !/^[a-z][a-z\d+.-]*:/iu.test(raw) ? "https://" + raw.trim() : raw)
  if (!href) return
  const url = new URL(href)
  const host = (u: URL) => u.hostname.replace(/^www\./u, "")
  if (url.port || url.search || /\.(?:internal|lan|localdomain)\.?$/iu.test(url.hostname) ||
      (site && (url.protocol !== site.protocol || host(url) !== host(site)))) return
  try {
    const path = decodeURIComponent(url.pathname)
    if (sensitive.test(path) || /[\\%?#]/u.test(path) || /%2f/iu.test(url.pathname) ||
      /\/(?:account|admin|api|auth|cart|checkout|login|orders?|password|private|reset|session|token|user)(?:[/.=-]|$)/iu.test(path)) return
    return url
  } catch { return }
}

// Old runs have no refresh. Once a check exists, only a successfully
// re-observed page can retain its original proof and original expiry.
export function sourceNeedsReview(refresh: SourceRefresh | undefined, raw: string): boolean {
  if (!refresh) return false
  const url = publicSourceUrl(raw)
  return !url || !refresh.unchanged?.includes(url) || refresh.unavailable.includes(url)
    || refresh.changed.some(change => change.url === url)
}

function readable(url: URL) {
  const path = decodeURIComponent(url.pathname)
  return !/\/(?:sign[-_]?out|logout|add[-_]?to[-_]?cart|pay(?:ment)?|delete|action|purchase|download|redirect|callback|unsubscribe)(?:[/.=_-]|$)/iu.test(path)
    && !/\.(?:css|m?js|jpe?g|png|svg|webp|gif|pdf|xml|json|zip)$/iu.test(path)
}

const compact = (value: string) => value.normalize("NFC").replace(/\s+/gu, " ").trim()
const priceKey = (p: PriceRecord) => JSON.stringify([p.name, p.sku, p.kind, p.currency, p.amount])
function listingKey(row: AssortmentMap["rows"][number], index: number) {
  const measurements = (row.measurements ?? []).filter(m => m.sourceIndex === index)
    .map(m => JSON.stringify([m.property, m.value])).sort()
  const declarations = (row.declarations ?? []).filter(d => d.sourceIndex === index)
    .map(d => JSON.stringify([d.property, d.label, d.value, d.condition])).sort()
  return JSON.stringify([row.kind, row.name, row.category, row.sku, measurements, declarations])
}
function differs(before: Set<string>, now: string[]) {
  const current = new Set(now)
  return before.size !== current.size || now.some(key => !before.has(key))
}
function firstDifference(before: string, after: string) {
  const previous = before.split("\n").map(compact)
  const current = after.split("\n").map(compact)
  function difference(lines: string[], other: string[]) {
    const seen = new Set(other)
    return lines.find(s => s && !seen.has(s) && s.length <= 240 && !sensitive.test(s))
  }
  const old = difference(previous, current), fresh = difference(current, previous)
  return { ...(old && { before: old }), ...(fresh && { after: fresh }) }
}

type Target = { url: string; text?: string; prices: Set<string>; listings: Set<string>; invalid?: boolean; hiddenPrice?: boolean }

/** Prose pages take priority over catalog-only pages. Deduplicate source
 * references before counting work and never consider an owner's text as a URL. */
function targets(basis: BrandDossier, now: string, site: URL | undefined) {
  const { sources, prices, assortment } = basis.payload
  const confirmed = instant(basis.confirmedAt)
  const valid = confirmed <= instant(now) && site && readable(site)
  const selected = new Map<string, Target>()
  const skipped = new Set<string>()
  const seen = new Map<string, Target | undefined>()
  function get(raw: string, capturedAt?: string) {
    if (!seen.has(raw)) {
      const url = valid && site ? pageUrl(raw, site) : undefined
      if (!url || url.origin !== site?.origin || !readable(url)) skipped.add(raw)
      else if (!selected.has(url.href)) {
        if (selected.size >= MAX_PAGES) skipped.add(url.href)
        else selected.set(url.href, { url: url.href, prices: new Set(), listings: new Set() })
      }
      seen.set(raw, url && selected.get(url.href))
    }
    const target = seen.get(raw)
    if (target && capturedAt !== undefined && !(instant(capturedAt) <= confirmed)) target.invalid = true
    return target
  }

  for (const source of sources) {
    if (!/^s[1-9]\d*$/u.test(source.key) || !source.url) continue
    const target = get(source.url, source.capturedAt)
    if (!target) continue
    if (!source.text.trim() || (target.text && target.text !== source.text)) target.invalid = true
    target.text = source.text
  }
  for (const price of prices ?? []) {
    const target = get(price.url, price.capturedAt)
    if (!target) continue
    // A switch price was interpreted from script during discovery. Its
    // absence from the visible DOM alone can't establish a price change.
    if (price.evidence.startsWith("ტარიფის გადამრთველი: ")) target.hiddenPrice = true
    else target.prices.add(priceKey(price))
  }
  for (const row of assortment?.rows ?? []) {
    row.sources.forEach((raw, index) => get(raw, assortment?.capturedAt)?.listings.add(listingKey(row, index)))
  }
  return { pages: [...selected.values()], skipped: skipped.size }
}

export async function refreshSources(basis: BrandDossier, now: string, dependencies: Dependencies = {}): Promise<SourceRefresh> {
  const site = pageUrl(basis.payload.input.website)
  const { pages, skipped } = targets(basis, now, site)
  const report: SourceRefresh = { checkedAt: now, changed: [], unchanged: [], unavailable: [], skipped }
  if (!site || !pages.length) return report

  const controller = new AbortController()
  const timeout = Math.min(DEADLINE_MS, Math.max(1, dependencies.timeoutMs ?? DEADLINE_MS))
  const timer = setTimeout(() => controller.abort(), timeout)
  // A DNS lookup can outlive fetch's abort signal. Race the whole check and
  // refuse to start a late request. Only the returned results update the report.
  const expired = new Promise<undefined>(resolve => controller.signal.addEventListener("abort", () => resolve(undefined), { once: true }))
  try {
    const observed = await Promise.all(pages.map(page => page.invalid ? undefined : Promise.race([
      expired, inspectCatalogSnapshot(site.href, page.url, controller.signal, dependencies, page.text?.length).catch(() => undefined),
    ])))
    for (const [index, previous] of pages.entries()) {
      const { url, text } = previous
      const current = observed[index]
      if (!current || (!current.text.trim() && (text || (!current.prices?.length && !current.assortment?.length)))) {
        report.unavailable.push(url)
        continue
      }
      const change: Change = { url, fields: [] }
      if (text && compact(text) !== compact(current.text)) {
        change.fields.push("text")
        Object.assign(change, firstDifference(text, current.text))
      }
      if (differs(previous.listings, buildAssortment([current]).rows.map(row => listingKey(row, 0)))) change.fields.push("listings")
      if (differs(previous.prices, capturePrices([current], now).map(priceKey))) change.fields.push("prices")
      if (change.fields.length) report.changed.push(change)
      else if (previous.hiddenPrice) report.unavailable.push(url)
      else report.unchanged.push(url)
    }
    return report
  } finally {
    clearTimeout(timer)
  }
}
