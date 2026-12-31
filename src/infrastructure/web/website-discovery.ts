import { readDeclaredSpec, type DeclaredSpec } from "../../blueprints/social/brand-discovery/declared-spec"
import { readMeasurement, type Measurement } from "../../blueprints/social/brand-discovery/measurements"
import { publicLanguages } from "./social-language"
import type { PublicLanguages } from "../../blueprints/social/strategy/language"
import { createPriceCollector, servicePlanPrices } from "./price-capture"
import { readSwitch } from "./price-switch"
import { assembleStreamedHtml } from "./streamed-html"
import type { AssortmentLabel } from "../../blueprints/social/brand-discovery/assortment"
import { createHash } from "node:crypto"
import { lookup } from "node:dns/promises"
import { isIP } from "node:net"

import { loadBuffer, type CheerioAPI } from "cheerio"

import {
  analyzeBrandWebsiteWithModel,
  type BrandModelAnalysis,
  type SourcedWebsiteService,
  type SourcedWebsiteValue,
  type WebsiteCorpusPage,
} from "./brand-model-extraction"

export type WebsiteDiscoveryEvidence = {
  readonly businessName?: SourcedWebsiteValue
  readonly industry?: SourcedWebsiteValue
  readonly description?: SourcedWebsiteValue
  readonly locations: readonly SourcedWebsiteValue[]
  readonly services: readonly SourcedWebsiteService[]
}

export type WebsiteDiscovery = {
  readonly requestedUrl: string
  readonly finalUrl: string
  readonly pageTitle?: string
  readonly businessName?: string
  readonly description?: string
  readonly industry?: string
  readonly location?: string
  readonly language?: "ka" | "en"
  readonly logoUrl?: string
  readonly facebookPage?: string
  readonly services: readonly string[]
  readonly serviceCategories: readonly string[]
  readonly evidence: WebsiteDiscoveryEvidence
  readonly analysis: {
    readonly method: "deterministic" | "ai"
    readonly pagesAnalyzed: number
    readonly modelsTried: readonly string[]
  }
  readonly warnings: readonly string[]
}

export type WebsiteDiscoveryErrorCode =
  | "invalidUrl"
  | "privateAddress"
  | "unreachable"
  | "notHtml"
  | "unsupportedImage"
  | "tooLarge"
  | "tooManyRedirects"

export class WebsiteDiscoveryError extends Error {
  readonly code: WebsiteDiscoveryErrorCode

  constructor(code: WebsiteDiscoveryErrorCode, message: string) {
    super(message)
    this.name = "WebsiteDiscoveryError"
    this.code = code
  }
}

export type WebsiteDiscoveryDependencies = {
  readonly fetchPage?: typeof fetch
  readonly resolveAddresses?: (hostname: string) => Promise<readonly string[]>
  readonly analyzeBrand?: (
    pages: readonly WebsiteCorpusPage[],
  ) => Promise<BrandModelAnalysis>
  /** Token counts of each paid extraction call. Does not affect the cache. */
  readonly onUsage?: (call: { model: string; usage: unknown; ok: boolean }) => void
}

const MAX_RESPONSE_BYTES = 1_000_000
const MAX_IMAGE_BYTES = 3_000_000
const MAX_REDIRECTS = 3
const REQUEST_TIMEOUT_MS = 8_000
const MAX_CRAWLED_PAGES = 5
const MAX_CORPUS_PAGE_CHARS = 18_000
// Delivery, warranty and returns decide a purchase, but never outrank an offer page.
const MAX_CONDITION_PAGES = 3
const MAX_CONDITION_PAGE_CHARS = 5_000
const DISCOVERY_CACHE_TTL_MS = 10 * 60 * 1_000
const MAX_DISCOVERY_CACHE_ENTRIES = 50
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const GENERIC_SCHEMA_TYPES = new Set([
  "thing",
  "organization",
  "localbusiness",
  "webpage",
  "website",
])

function cleanText(value: string | undefined, maxLength = 500): string | undefined {
  if (value === undefined) {
    return undefined
  }
  const cleaned = value.replace(/\s+/gu, " ").trim()
  if (cleaned.length === 0) {
    return undefined
  }
  return cleaned.slice(0, maxLength)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? cleanText(value) : undefined
}

function schemaTypes(value: unknown): readonly string[] {
  if (typeof value === "string") {
    return [value]
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => (typeof item === "string" ? [item] : []))
  }
  return []
}

function collectJsonLdNodes(
  value: unknown,
  nodes: Record<string, unknown>[],
  depth = 0,
): void {
  if (depth > 8 || nodes.length >= 120) {
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectJsonLdNodes(item, nodes, depth + 1)
    }
    return
  }
  if (!isRecord(value)) {
    return
  }

  nodes.push(value)
  const graph = value["@graph"]
  if (graph !== undefined) {
    collectJsonLdNodes(graph, nodes, depth + 1)
  }
}

function jsonLdNodes($: CheerioAPI): readonly Record<string, unknown>[] {
  const nodes: Record<string, unknown>[] = []
  $("script[type='application/ld+json']")
    .slice(0, 20)
    .each((_index, element) => {
      const raw = $(element).text().trim()
      if (raw.length === 0 || raw.length > 200_000) {
        return
      }
      try {
        collectJsonLdNodes(JSON.parse(raw), nodes)
      } catch {
        // Invalid third-party JSON-LD is ignored; other page metadata still applies.
      }
    })
  return nodes
}

function metaContent($: CheerioAPI, selectors: readonly string[]): string | undefined {
  for (const selector of selectors) {
    const value = cleanText($(selector).first().attr("content"))
    if (value !== undefined) {
      return value
    }
  }
  return undefined
}

function schemaOrganization(
  nodes: readonly Record<string, unknown>[],
): Record<string, unknown> | undefined {
  return nodes.find((node) => {
    const types = schemaTypes(node["@type"])
    const knownOrganization = types.some((type) => {
      const normalized = type.toLocaleLowerCase("en-US")
      return normalized === "organization" || normalized.endsWith("business")
    })
    const likelyOrganization =
      typeof node.name === "string" &&
      (node.address !== undefined ||
        node.logo !== undefined ||
        node.sameAs !== undefined) &&
      !types.some((type) =>
        ["webpage", "website", "article"].includes(
          type.toLocaleLowerCase("en-US"),
        ),
      )
    return knownOrganization || likelyOrganization
  })
}

function addressText(value: unknown): string | undefined {
  if (typeof value === "string") {
    return cleanText(value, 200)
  }
  if (!isRecord(value)) {
    return undefined
  }

  const parts = [
    value.streetAddress,
    value.addressLocality,
    value.addressRegion,
    value.postalCode,
    value.addressCountry,
  ].flatMap((part) => (typeof part === "string" ? [part.trim()] : []))
  return cleanText(parts.filter((part) => part.length > 0).join(", "), 200)
}

function absoluteHttpUrl(value: unknown, baseUrl: string): string | undefined {
  if (typeof value !== "string") {
    if (isRecord(value)) {
      return absoluteHttpUrl(value.url ?? value.contentUrl, baseUrl)
    }
    return undefined
  }
  try {
    const url = new URL(value, baseUrl)
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : undefined
  } catch {
    return undefined
  }
}

function isFacebookUrl(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.toLocaleLowerCase("en-US")
    return hostname === "facebook.com" || hostname.endsWith(".facebook.com")
  } catch {
    return false
  }
}

function facebookUrl(
  $: CheerioAPI,
  nodes: readonly Record<string, unknown>[],
  baseUrl: string,
): string | undefined {
  const candidates: string[] = []
  for (const node of nodes) {
    const sameAs = node.sameAs
    if (typeof sameAs === "string") {
      candidates.push(sameAs)
    } else if (Array.isArray(sameAs)) {
      candidates.push(
        ...sameAs.flatMap((item) => (typeof item === "string" ? [item] : [])),
      )
    }
  }
  $("a[href]").each((_index, element) => {
    const href = $(element).attr("href")
    if (href !== undefined && href.toLocaleLowerCase("en-US").includes("facebook.com")) {
      candidates.push(href)
    }
  })

  for (const candidate of candidates) {
    const absolute = absoluteHttpUrl(candidate, baseUrl)
    if (absolute !== undefined && isFacebookUrl(absolute)) {
      const secure = new URL(absolute)
      secure.protocol = "https:"
      return secure.toString()
    }
  }
  return undefined
}

function collectServiceNames(
  nodes: readonly Record<string, unknown>[],
): readonly string[] {
  const names = new Map<string, string>()
  const add = (value: unknown) => {
    const name = stringValue(value)
    if (name !== undefined && name.length <= 160) {
      names.set(name.toLocaleLowerCase("ka-GE"), name)
    }
  }
  const addNamedValue = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) {
        addNamedValue(item)
      }
    } else if (isRecord(value)) {
      add(value.name)
      add(value.serviceType)
      addNamedValue(value.itemOffered)
      addNamedValue(value.itemListElement)
    }
  }

  for (const node of nodes) {
    const types = schemaTypes(node["@type"])
    if (types.some((type) => ["service", "product"].includes(type.toLocaleLowerCase("en-US")))) {
      add(node.name)
      add(node.serviceType)
    }
    add(node.serviceType)
    addNamedValue(node.makesOffer)
    addNamedValue(node.hasOfferCatalog)
    if (names.size >= 50) {
      break
    }
  }
  return [...names.values()].slice(0, 50)
}

function simplifiedTitle(title: string | undefined): string | undefined {
  if (title === undefined) {
    return undefined
  }
  const firstSegment = title.split(/\s(?:\||—|–|-|·)\s/u)[0]
  return cleanText(firstSegment ?? title, 120)
}

function pageLanguage($: CheerioAPI): "ka" | "en" | undefined {
  const language = $("html").attr("lang")?.toLocaleLowerCase("en-US")
  if (language?.startsWith("ka") === true) {
    return "ka"
  }
  if (language?.startsWith("en") === true) {
    return "en"
  }
  return undefined
}

export function extractWebsiteDiscovery(
  html: Buffer,
  requestedUrl: string,
  finalUrl = requestedUrl,
): WebsiteDiscovery {
  const $ = loadBuffer(html, {
    baseURI: finalUrl,
    encoding: { defaultEncoding: "utf-8" },
  })
  const nodes = jsonLdNodes($)
  const organization = schemaOrganization(nodes)
  const pageTitle = cleanText($("title").first().text(), 200)
  const description =
    metaContent($, [
      "meta[property='og:description']",
      "meta[name='description']",
      "meta[name='twitter:description']",
    ]) ?? stringValue(organization?.description)
  const businessName =
    metaContent($, [
      "meta[property='og:site_name']",
      "meta[name='application-name']",
    ]) ??
    stringValue(organization?.name) ??
    simplifiedTitle(pageTitle)
  const type = schemaTypes(organization?.["@type"]).find(
    (item) => !GENERIC_SCHEMA_TYPES.has(item.toLocaleLowerCase("en-US")),
  )
  const industry =
    stringValue(organization?.industry) ??
    stringValue(organization?.category) ??
    type
  const logoCandidate =
    organization?.logo ??
    metaContent($, ["meta[property='og:image']", "meta[name='twitter:image']"]) ??
    $("link[rel~='icon']").first().attr("href")
  const services = collectServiceNames(nodes)
  const location = addressText(organization?.address)
  const language = pageLanguage($)
  const logoUrl = absoluteHttpUrl(logoCandidate, finalUrl)
  const discoveredFacebookPage = facebookUrl($, nodes, finalUrl)
  const usefulFieldCount = [businessName, description, industry].filter(
    (value) => value !== undefined,
  ).length + services.length

  return {
    requestedUrl,
    finalUrl,
    ...(pageTitle === undefined ? {} : { pageTitle }),
    ...(businessName === undefined ? {} : { businessName }),
    ...(description === undefined ? {} : { description }),
    ...(industry === undefined ? {} : { industry }),
    ...(location === undefined ? {} : { location }),
    ...(language === undefined ? {} : { language }),
    ...(logoUrl === undefined ? {} : { logoUrl }),
    ...(discoveredFacebookPage === undefined
      ? {}
      : { facebookPage: discoveredFacebookPage }),
    services,
    serviceCategories: [],
    evidence: { locations: [], services: [] },
    analysis: {
      method: "deterministic",
      pagesAnalyzed: 1,
      modelsTried: [],
    },
    warnings:
      usefulFieldCount < 2
        ? ["ვებგვერდზე ცოტა სტრუქტურირებული ინფორმაცია ვიპოვეთ"]
        : [],
  }
}

function normalizeWebsiteUrl(value: string): URL {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 500) {
    throw new WebsiteDiscoveryError("invalidUrl", "Website URL is invalid")
  }
  const candidate = /^[a-z][a-z\d+.-]*:/iu.test(trimmed)
    ? trimmed
    : `https://${trimmed}`
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    throw new WebsiteDiscoveryError("invalidUrl", "Website URL is invalid")
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    (url.port.length > 0 && url.port !== "80" && url.port !== "443")
  ) {
    throw new WebsiteDiscoveryError("invalidUrl", "Website URL is not allowed")
  }
  return url
}

function forbiddenIpv4(address: string): boolean {
  const octets = address.split(".").map(Number)
  const first = octets[0]
  const second = octets[1]
  if (first === undefined || second === undefined) {
    return true
  }
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && (second === 0 || second === 168)) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224
  )
}

function forbiddenIp(address: string): boolean {
  const normalized = address.replace(/^\[|\]$/gu, "").toLocaleLowerCase("en-US")
  const family = isIP(normalized)
  if (family === 4) {
    return forbiddenIpv4(normalized)
  }
  if (family !== 6) {
    return true
  }
  const mappedIpv4 = /::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(normalized)?.[1]
  if (mappedIpv4 !== undefined) {
    return forbiddenIpv4(mappedIpv4)
  }
  return (
    normalized === "::" ||
    normalized === "::1" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    /^fe[89ab]/u.test(normalized) ||
    normalized.startsWith("ff")
  )
}

async function defaultResolveAddresses(hostname: string): Promise<readonly string[]> {
  const addresses = await lookup(hostname, { all: true, verbatim: true })
  return addresses.map((item) => item.address)
}

async function assertPublicUrl(
  url: URL,
  resolveAddresses: (hostname: string) => Promise<readonly string[]>,
): Promise<void> {
  const hostname = url.hostname
    .replace(/^\[|\]$/gu, "")
    .toLocaleLowerCase("en-US")
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new WebsiteDiscoveryError("privateAddress", "Private URLs are not allowed")
  }
  let addresses: readonly string[]
  try {
    addresses = isIP(hostname) === 0 ? await resolveAddresses(hostname) : [hostname]
  } catch {
    throw new WebsiteDiscoveryError("unreachable", "Website DNS lookup failed")
  }
  if (addresses.length === 0 || addresses.some(forbiddenIp)) {
    throw new WebsiteDiscoveryError("privateAddress", "Private URLs are not allowed")
  }
}

async function readLimitedBody(
  response: Response,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<Buffer> {
  const declaredLength = Number(response.headers.get("content-length") ?? 0)
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new WebsiteDiscoveryError("tooLarge", "Website response is too large")
  }
  if (response.body === null) {
    return Buffer.alloc(0)
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new WebsiteDiscoveryError("tooLarge", "Website response is too large")
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

type CrawledWebsitePage = WebsiteCorpusPage & {
  readonly html: Buffer
}

async function fetchHtmlPage(
  requested: URL,
  fetchPage: typeof fetch,
  resolveAddresses: (hostname: string) => Promise<readonly string[]>,
  catalogOrigin?: string,
): Promise<CrawledWebsitePage> {
  let current = requested

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (catalogOrigin && (current.origin !== catalogOrigin || transactionalLink(current))) {
      throw new WebsiteDiscoveryError("invalidUrl", "Catalog must stay on a public listing of the same site")
    }
    await assertPublicUrl(current, resolveAddresses)
    let response: Response
    try {
      response = await fetchPage(current, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          accept: "text/html,application/xhtml+xml",
          "user-agent": "UNDA-Social-Operator/0.1 (+brand-discovery)",
        },
      })
    } catch (error) {
      if (error instanceof WebsiteDiscoveryError) {
        throw error
      }
      throw new WebsiteDiscoveryError("unreachable", "Website could not be reached")
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location")
      if (location === null) {
        throw new WebsiteDiscoveryError("unreachable", "Redirect has no location")
      }
      current = normalizeWebsiteUrl(new URL(location, current).toString())
      continue
    }
    if (!response.ok) {
      throw new WebsiteDiscoveryError("unreachable", `Website returned ${response.status}`)
    }
    const contentType = response.headers.get("content-type")?.toLocaleLowerCase("en-US")
    if (
      contentType !== undefined &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      throw new WebsiteDiscoveryError("notHtml", "Website did not return HTML")
    }

    const html = assembleStreamedHtml(await readLimitedBody(response))
    const document = corpusDocument(html, current.toString())
    return { ...document, html }
  }

  throw new WebsiteDiscoveryError("tooManyRedirects", "Website redirected too many times")
}

function corpusDocument(html: Buffer, url: string): WebsiteCorpusPage {
  const $ = loadBuffer(html, {
    baseURI: url,
    encoding: { defaultEncoding: "utf-8" },
  })
  $("script,style,noscript,template,svg,[hidden],[aria-hidden='true']").remove()
  const title = cleanText($("title").first().text(), 200)
  const blocks: string[] = []
  const seen = new Set<string>()
  let size = 0
  const add = (value: string | undefined) => {
    const text = cleanText(value, 600)
    if (text === undefined) {
      return
    }
    const identity = text.toLocaleLowerCase("ka-GE")
    if (seen.has(identity) || size + text.length + 1 > MAX_CORPUS_PAGE_CHARS) {
      return
    }
    seen.add(identity)
    blocks.push(text)
    size += text.length + 1
  }

  add(title)
  // Carry the same public identity and description used in the preview as
  // website evidence. They are never attributed to the business owner.
  add($('meta[property="og:site_name"]').first().attr("content"))
  add($('meta[name="description"],meta[property="og:description"]').first().attr("content"))
  // A plan selector often uses only div, strong and span. Preserve the active
  // quote together, before prose deduplication or truncation loses its unit.
  const plans = servicePlanPrices($)
  for (const plan of plans) add(plan.evidence)
  const scope = $("main").first().length > 0 ? $("main").first() : $("body")
  const spec = /გარანტი|სიმძლავრე|ცხ[./]|დამზადების|გამოშვების|წარმოების|warranty|horsepower/iu
  scope.find("h1,h2,h3,h4,h5,li,a[href],p,tr").each((_index, element) => {
    // Keep a specification label together with its value in a table.
    if (element.tagName === "tr" && !spec.test($(element).text())) return
    // Cheerio's text() joins adjacent nested elements without a separator. That
    // turns visible text such as "2026" + "Bread" into "2026Bread", which is
    // hard for readers and makes otherwise faithful model citations unverifiable.
    const readable = $(element).clone()
    const hasBreaks = readable.find("br").length > 0
    readable.find("br").replaceWith("\n")
    readable.find("*").each((_childIndex, child) => {
      $(child).before(" ").after(" ")
    })
    const block = readable.text()
    add(block)
    // A long description may end in a second set of specifications beyond the per-block cap.
    if (hasBreaks && block.length > 600) {
      for (const line of block.split("\n")) if (spec.test(line)) add(line)
    }
  })

  return {
    url,
    ...(title === undefined ? {} : { title }),
    text: blocks.join("\n"),
    ...(plans.length && { prices: plans }),
  }
}

const PRIORITY_LINK_PATTERNS: readonly [RegExp, number][] = [
  [/services?|service|servicios|servizi|услуг|сервис|მომსახურ|სერვის/iu, 120],
  [/products?|solutions?|capabilit|expertise|what[-_ ]?we[-_ ]?do|პროდუქტ|გადაწყვეტ/iu, 100],
  [/\b(?:collections?|editions?)\b|კოლექცი|კატალოგ|ფასები|ტარიფ|\bpricing\b/iu, 90],
  [/\bworks\b/iu, 65],
  [/\barchive\b/iu, 40],
  [/about|agency|company|studio|о[-_ ]?нас|компани|ჩვენ[-_ ]?შესახებ|ჩვენს[-_ ]?შესახებ/iu, 60],
]

const LOW_VALUE_LINK_PATTERN =
  /blog|news|privacy|terms|cookie|career|vacanc|contact|login|sign[-_ ]?in|cart|checkout/iu

const CONDITION_LINK_PATTERNS: readonly [RegExp, number][] = [
  [/warrant|guarantee|гаранти|გარანტი/iu, 3],
  [/deliver|shipping|доставк|მიწოდებ|მიტანის|განვადებ/iu, 2],
  [/refund|\breturns?\b|возврат|დაბრუნებ/iu, 1],
]
const conditionScore = (searchable: string) =>
  LOW_VALUE_LINK_PATTERN.test(searchable) ? 0 : CONDITION_LINK_PATTERNS.find(([pattern]) => pattern.test(searchable))?.[1] ?? 0

function transactionalLink(url: URL) {
  return /\/(cart|checkout|logout|sign-out|purchase|add-to-cart)(?:\/|$)/iu.test(url.pathname) ||
    [...url.searchParams.keys()].some(k => /^(?:add[-_]to[-_]cart|remove_item|action|_wpnonce|checkout|token)$/iu.test(k))
}

function priorityLinks(html: Buffer, baseUrl: string): { offers: readonly URL[]; conditions: readonly URL[] } {
  const $ = loadBuffer(html, {
    baseURI: baseUrl,
    encoding: { defaultEncoding: "utf-8" },
  })
  const base = new URL(baseUrl)
  const candidates = new Map<string, { readonly url: URL; readonly score: number }>()
  const conditions = new Map<string, { readonly url: URL; readonly score: number }>()

  $("a[href]").each((_index, element) => {
    const href = $(element).attr("href")
    if (href === undefined) {
      return
    }
    let url: URL
    try {
      url = new URL(href, base)
    } catch {
      return
    }
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username || url.password || url.port || transactionalLink(url) ||
      url.hostname.toLocaleLowerCase("en-US") !==
        base.hostname.toLocaleLowerCase("en-US")
    ) {
      return
    }
    const fragment = url.hash
    url.hash = ""
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid)/iu.test(key)) {
        url.searchParams.delete(key)
      }
    }
    if (url.toString() === base.toString() || /\.(?:pdf|jpe?g|png|webp|gif|svg|zip)$/iu.test(url.pathname)) {
      return
    }

    const label = cleanText($(element).text(), 180) ?? ""
    const searchable = `${url.pathname} ${label} ${/^#pricing$/iu.test(fragment) ? "pricing" : ""}`
    // A product may be sold "with a warranty", so only a page named after the condition counts.
    const condition = label.length <= 60 && !/\d/u.test(label) ? conditionScore(searchable) : 0
    if (condition) {
      const key = url.toString()
      if ((conditions.get(key)?.score ?? 0) < condition) conditions.set(key, { url, score: condition })
      return
    }
    let score = 0
    for (const [pattern, weight] of PRIORITY_LINK_PATTERNS) {
      if (pattern.test(searchable)) {
        score = Math.max(score, weight)
      }
    }
    // A collection may use an original title, with its commercial context in a sibling.
    const nearby = $(element).parent()
    if (nearby.children("a").length === 1 && !nearby.is("nav, footer")) {
      const label = nearby.text().replace(/\s+/gu, " ").trim()
      if (label.length <= 180 && /[€$₾£]\s*\d|\d\s*[€$₾£]|\b(?:GEL|EUR|USD|GBP)\b/iu.test(label)) score = Math.max(score, 95)
    }
    if (score === 0) {
      return
    }
    if (LOW_VALUE_LINK_PATTERN.test(searchable)) {
      score -= 80
    }
    const key = url.toString()
    const existing = candidates.get(key)
    if (existing === undefined || score > existing.score) {
      candidates.set(key, { url, score })
    }
  })

  const best = (items: typeof candidates, limit: number) => [...items.values()]
    .sort((left, right) => right.score - left.score || left.url.pathname.length - right.url.pathname.length)
    .slice(0, limit)
    .map((item) => item.url)
  return { offers: best(new Map([...candidates].filter(([key]) => !conditions.has(key))), MAX_CRAWLED_PAGES - 1), conditions: best(conditions, MAX_CONDITION_PAGES) }
}

const GENERIC_OFFER_LABELS = new Set([
  "service",
  "services",
  "our services",
  "products",
  "solutions",
  "what we do",
  "what we actually build",
  "learn more",
  "read more",
  "view more",
  "see all",
  "услуги",
  "сервисы",
  "наши услуги",
  "все услуги",
  "смотреть услуги",
  "смотреть направление",
  "услуги этого направления",
  "полный спектр стоматологии",
  "не знаете, с чего начать?",
  "что входит",
  "другие направления",
  "მომსახურება",
  "სერვისები",
  "ჩვენი სერვისები",
])

function isUsefulOfferLabel(value: string | undefined): value is string {
  const text = cleanText(value, 160)
  if (text === undefined || text.length < 3 || text.split(/\s+/u).length > 14) {
    return false
  }
  return !GENERIC_OFFER_LABELS.has(text.toLocaleLowerCase("ka-GE"))
}

function visibleServiceCandidates(page: CrawledWebsitePage): readonly string[] {
  const $ = loadBuffer(page.html, {
    baseURI: page.url,
    encoding: { defaultEncoding: "utf-8" },
  })
  $("script,style,noscript,template,svg,[hidden],[aria-hidden='true'],footer").remove()
  const pageSignalsOffer = PRIORITY_LINK_PATTERNS.slice(0, 2).some(([pattern]) =>
    pattern.test(`${new URL(page.url).pathname} ${page.title ?? ""} ${$("h1").first().text()}`),
  )
  const candidates = new Map<string, string>()
  const add = (value: string | undefined) => {
    if (!isUsefulOfferLabel(value)) {
      return
    }
    const text = cleanText(value, 160)!
    candidates.set(text.toLocaleLowerCase("ka-GE"), text)
  }

  const scope = $("main").first().length > 0 ? $("main").first() : $("body")
  const offerMarker = scope.find("*").filter((_index, element) => {
    const directText = $(element)
      .contents()
      .filter((_childIndex, child) => child.type === "text")
      .text()
    return /what we (?:actually )?build|our services|наши услуги|услуги этого направления|ჩვენი სერვისები/iu.test(
      directText,
    )
  }).first()
  if (offerMarker.length > 0) {
    let section = offerMarker
    for (let depth = 0; depth < 5 && section.length > 0; depth += 1) {
      const headings = section
        .find("h3")
        .toArray()
        .flatMap((element) => {
          const value = $(element).text()
          return isUsefulOfferLabel(value) ? [cleanText(value, 160)!] : []
        })
      if (headings.length >= 2 && headings.length <= 12) {
        return uniqueTextValues(headings)
      }
      section = section.parent()
    }
  }
  const explicitOfferHeadings = scope
    .find("h4")
    .toArray()
    .flatMap((element) => {
      const value = $(element).text()
      return isUsefulOfferLabel(value) ? [cleanText(value, 160)!] : []
    })
  if (explicitOfferHeadings.length >= 3) {
    return uniqueTextValues(explicitOfferHeadings)
  }

  $("a[href]").each((_index, element) => {
    const href = $(element).attr("href") ?? ""
    if (PRIORITY_LINK_PATTERNS.slice(0, 2).some(([pattern]) => pattern.test(href))) {
      add($(element).text())
    }
  })
  $("[class*='service'],[id*='service'],[class*='product'],[id*='product'],[class*='capabil'],[class*='expertise']")
    .find("h2,h3,h4,h5,a[href]")
    .each((_index, element) => add($(element).text()))
  if (pageSignalsOffer) {
    scope.find("h2,h3,h4").each((_index, element) => add($(element).text()))
  }
  return [...candidates.values()].slice(0, 50)
}

async function crawlWebsite(
  requested: URL,
  fetchPage: typeof fetch,
  resolveAddresses: (hostname: string) => Promise<readonly string[]>,
): Promise<readonly CrawledWebsitePage[]> {
  const root = await fetchHtmlPage(requested, fetchPage, resolveAddresses)
  const rootHostname = new URL(root.url).hostname.toLocaleLowerCase("en-US")
  const { offers, conditions } = priorityLinks(root.html, root.url)
  const results = await Promise.allSettled([
    ...offers.map((url) => fetchHtmlPage(url, fetchPage, resolveAddresses)),
    ...conditions.map(async (url) => {
      const page = await fetchHtmlPage(url, fetchPage, resolveAddresses)
      return { ...page, text: page.text.slice(0, MAX_CONDITION_PAGE_CHARS) }
    }),
  ])
  const pages = [root]
  const seen = new Set([root.url])
  for (const result of results) {
    if (result.status !== "fulfilled") {
      continue
    }
    const page = result.value
    if (
      new URL(page.url).hostname.toLocaleLowerCase("en-US") === rootHostname &&
      !seen.has(page.url)
    ) {
      pages.push(page)
      seen.add(page.url)
    }
  }
  return pages
}

export type SupportedWebsiteImageMediaType =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/gif"

export type WebsiteImageCapture = {
  readonly requestedUrl: string
  readonly finalUrl: string
  readonly mediaType: SupportedWebsiteImageMediaType
  readonly contentHash: string
  readonly content: Uint8Array
}

const SUPPORTED_IMAGE_MEDIA_TYPES = new Set<SupportedWebsiteImageMediaType>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
])

function isExpectedImageBytes(
  content: Buffer,
  mediaType: SupportedWebsiteImageMediaType,
): boolean {
  if (mediaType === "image/png") {
    return content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  }
  if (mediaType === "image/jpeg") {
    return content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff
  }
  if (mediaType === "image/gif") {
    const signature = content.subarray(0, 6).toString("ascii")
    return signature === "GIF87a" || signature === "GIF89a"
  }
  return (
    content.subarray(0, 4).toString("ascii") === "RIFF" &&
    content.subarray(8, 12).toString("ascii") === "WEBP"
  )
}

export async function captureWebsiteImage(
  imageUrl: string,
  {
    fetchPage = fetch,
    resolveAddresses = defaultResolveAddresses,
  }: WebsiteDiscoveryDependencies = {},
): Promise<WebsiteImageCapture> {
  const requested = normalizeWebsiteUrl(imageUrl)
  let current = requested

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    await assertPublicUrl(current, resolveAddresses)
    let response: Response
    try {
      response = await fetchPage(current, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          accept: "image/png,image/jpeg,image/webp,image/gif",
          "user-agent": "UNDA-Social-Operator/0.1 (+brand-discovery)",
        },
      })
    } catch {
      throw new WebsiteDiscoveryError("unreachable", "Website image could not be reached")
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get("location")
      if (location === null) {
        throw new WebsiteDiscoveryError("unreachable", "Image redirect has no location")
      }
      current = normalizeWebsiteUrl(new URL(location, current).toString())
      continue
    }
    if (!response.ok) {
      throw new WebsiteDiscoveryError("unreachable", `Website image returned ${response.status}`)
    }

    const mediaType = response.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLocaleLowerCase("en-US") as SupportedWebsiteImageMediaType | undefined
    if (mediaType === undefined || !SUPPORTED_IMAGE_MEDIA_TYPES.has(mediaType)) {
      throw new WebsiteDiscoveryError("unsupportedImage", "Website image type is unsupported")
    }
    const content = await readLimitedBody(response, MAX_IMAGE_BYTES)
    if (!isExpectedImageBytes(content, mediaType)) {
      throw new WebsiteDiscoveryError("unsupportedImage", "Website image content is invalid")
    }

    return {
      requestedUrl: requested.toString(),
      finalUrl: current.toString(),
      mediaType,
      contentHash: `sha256:${createHash("sha256").update(content).digest("hex")}`,
      content,
    }
  }

  throw new WebsiteDiscoveryError("tooManyRedirects", "Website image redirected too many times")
}

type DiscoveryCacheEntry = {
  readonly expiresAt: number
  readonly value: WebsiteDiscovery
}

const discoveryCache = new Map<string, DiscoveryCacheEntry>()

function cachedDiscovery(key: string): WebsiteDiscovery | undefined {
  const entry = discoveryCache.get(key)
  if (entry === undefined) {
    return undefined
  }
  if (entry.expiresAt <= Date.now()) {
    discoveryCache.delete(key)
    return undefined
  }
  return entry.value
}

function rememberDiscovery(keys: readonly string[], value: WebsiteDiscovery): void {
  const entry = { expiresAt: Date.now() + DISCOVERY_CACHE_TTL_MS, value }
  for (const key of keys) {
    discoveryCache.delete(key)
    discoveryCache.set(key, entry)
  }
  while (discoveryCache.size > MAX_DISCOVERY_CACHE_ENTRIES) {
    const oldest = discoveryCache.keys().next().value as string | undefined
    if (oldest === undefined) {
      break
    }
    discoveryCache.delete(oldest)
  }
}

function uniqueTextValues(values: readonly string[], limit = 50): readonly string[] {
  const unique = new Map<string, string>()
  for (const value of values) {
    const cleaned = cleanText(value, 160)
    if (cleaned !== undefined) {
      const key = cleaned.toLocaleLowerCase("ka-GE")
      if (!unique.has(key)) {
        unique.set(key, cleaned)
      }
    }
    if (unique.size >= limit) {
      break
    }
  }
  return [...unique.values()]
}

function visibleIndustry(pages: readonly CrawledWebsitePage[]): string | undefined {
  const pattern =
    /\b(?:digital|creative|marketing|branding|advertising|design) agency\b|\bdesign studio\b|\bdental clinic\b|стоматологическая клиника|ციფრული სააგენტო|კრეატიული სააგენტო|მარკეტინგული სააგენტო|დიზაინის სტუდია|სტომატოლოგიური კლინიკა/iu
  for (const page of pages) {
    const $ = loadBuffer(page.html, {
      baseURI: page.url,
      encoding: { defaultEncoding: "utf-8" },
    })
    $("script,style,noscript,template,svg").remove()
    const match = pattern.exec(`${page.text}\n${$("body").text()}`)?.[0]
    const cleaned = cleanText(match, 120)
    if (cleaned !== undefined) {
      return cleaned
    }
    if (
      new URL(page.url).hostname.toLocaleLowerCase("en-US").endsWith(".agency") &&
      /\bdigital\b|\bbrand\b|\bwebsites?\b|interaction systems?/iu.test(
        `${page.title ?? ""}\n${page.text}`,
      )
    ) {
      return "Digital agency"
    }
  }
  return undefined
}

function mergedDiscovery(
  base: WebsiteDiscovery,
  pages: readonly CrawledWebsitePage[],
  analysis: BrandModelAnalysis,
): WebsiteDiscovery {
  const extracted = analysis.extraction
  const structuredServices = uniqueTextValues(
    pages.flatMap((page) =>
      extractWebsiteDiscovery(page.html, base.requestedUrl, page.url).services,
    ),
  )
  const offerIndexPage = pages.find((page) =>
    /\/(?:services?|products?|solutions?)\/?$/iu.test(new URL(page.url).pathname),
  )
  const visibleServices = uniqueTextValues(
    (offerIndexPage === undefined ? pages : [offerIndexPage]).flatMap(
      visibleServiceCandidates,
    ),
  )
  const modelServices = extracted?.services.map((item) => item.value) ?? []
  const services = uniqueTextValues(
    modelServices.length > 0
      ? [...modelServices, ...visibleServices]
      : visibleServices.length >= 5
        ? visibleServices
        : [...structuredServices, ...visibleServices],
  )
  const businessName = extracted?.brandName?.value ?? base.businessName
  const description = extracted?.valueProposition?.value ?? base.description
  const industry = extracted?.industry?.value ?? visibleIndustry(pages) ?? base.industry
  const location = extracted?.locations[0]?.value ?? base.location
  const language = extracted?.language ?? base.language
  const usefulFieldCount = [businessName, description, industry].filter(
    (item) => item !== undefined,
  ).length + services.length
  const warnings: string[] = []
  if (!analysis.attempted) {
    warnings.push("ღრმა AI-ანალიზი ჯერ გამორთულია; ველები ვებგვერდის ტექსტიდან შევავსეთ")
  } else if (extracted === undefined) {
    warnings.push("AI-ანალიზი ვერ დასრულდა; ველები ვებგვერდის ტექსტიდან შევავსეთ")
  } else if (extracted.completeness !== "complete") {
    warnings.push("ვებგვერდის ნაწილი არასრული ან ორაზროვანი იყო — გადაამოწმეთ შევსებული ველები")
  }
  if (usefulFieldCount < 2) {
    warnings.push("ვებგვერდზე ცოტა გამოსადეგი ინფორმაცია ვიპოვეთ")
  }

  return {
    ...base,
    ...(businessName === undefined ? {} : { businessName }),
    ...(description === undefined ? {} : { description }),
    ...(industry === undefined ? {} : { industry }),
    ...(location === undefined ? {} : { location }),
    ...(language === undefined ? {} : { language }),
    services,
    serviceCategories: extracted?.serviceCategories.map((item) => item.value) ?? [],
    evidence: {
      ...(extracted?.brandName === undefined
        ? {}
        : { businessName: extracted.brandName }),
      ...(extracted?.industry === undefined
        ? {}
        : { industry: extracted.industry }),
      ...(extracted?.valueProposition === undefined
        ? {}
        : { description: extracted.valueProposition }),
      locations: extracted?.locations ?? [],
      services: extracted?.services ?? [],
    },
    analysis: {
      method: extracted === undefined ? "deterministic" : "ai",
      pagesAnalyzed: pages.length,
      modelsTried: analysis.modelsTried,
    },
    warnings,
  }
}

export async function discoverWebsite(
  websiteUrl: string,
  dependencies: WebsiteDiscoveryDependencies = {},
): Promise<WebsiteDiscovery> {
  const requested = normalizeWebsiteUrl(websiteUrl)
  const useCache =
    dependencies.fetchPage === undefined &&
    dependencies.resolveAddresses === undefined &&
    dependencies.analyzeBrand === undefined
  if (useCache) {
    const cached = cachedDiscovery(requested.toString())
    if (cached !== undefined) {
      return cached
    }
  }

  const fetchPage = dependencies.fetchPage ?? fetch
  const resolveAddresses = dependencies.resolveAddresses ?? defaultResolveAddresses
  const analyzeBrand = dependencies.analyzeBrand ?? ((corpus: Parameters<typeof analyzeBrandWebsiteWithModel>[0]) =>
    analyzeBrandWebsiteWithModel(corpus, dependencies.onUsage ? { onUsage: dependencies.onUsage } : {}))
  const pages = await crawlWebsite(requested, fetchPage, resolveAddresses)
  const root = pages[0]
  if (root === undefined) {
    throw new WebsiteDiscoveryError("unreachable", "Website returned no pages")
  }
  const base = extractWebsiteDiscovery(
    root.html,
    requested.toString(),
    root.url,
  )
  const analysis = await analyzeBrand(
    pages.map(({ url, title, text }) => ({
      url,
      ...(title === undefined ? {} : { title }),
      text,
    })),
  )
  const result = mergedDiscovery(base, pages, analysis)
  if (useCache) {
    rememberDiscovery([requested.toString(), result.finalUrl], result)
  }
  return result
}

// Capture the listing independently of the prose limit and the model's summary.
// Neither arbitrary navigation links nor prices/availability become product names.
const CATALOG_CATEGORY = /\/(?:product-category|product-categories|products?\/categor(?:y|ies)|shop\/categor(?:y|ies)|catalog\/categor(?:y|ies)|პროდუქტის-კატეგორია)\//iu
const CATALOG_INDEX = /\/(?:shop|catalog(?:ue)?|products?|მაღაზია|კატალოგი|პროდუქტები)(?:\/(?:page\/\d+\/?)?)?$/iu
const CATALOG_NAV = /^(?:მეტის ნახვა|დამატება|კალათაში დამატება|შეძენა|დეტალურად|ყველა პროდუქტი|add to cart|buy now|shop now|view product|all products)$/iu

function readCatalog(page: CrawledWebsitePage, rootOrigin: string) {
  const $ = loadBuffer(page.html, { baseURI: page.url, encoding: { defaultEncoding: "utf-8" } })
  const prices = createPriceCollector($, page.prices)
  const rows: AssortmentLabel[] = []
  const links = new Set<string>()
  const clean = (s: unknown) => typeof s === "string" ? s.replace(/\s+/gu, " ").trim() : ""
  const add = (kind: NonNullable<AssortmentLabel["kind"]>, value: unknown, group?: unknown, code?: unknown, measurements?: Measurement[], declarations?: DeclaredSpec[]) => {
    const name = clean(value)
    if (!name || name.length > 240 || GENERIC_OFFER_LABELS.has(name.toLocaleLowerCase("ka")) || CATALOG_NAV.test(name)) return
    const category = clean(group)
    const sku = typeof code === "number" ? String(code) : clean(code)
    rows.push({ kind, name, ...(category && { category }), ...(sku && { sku }), ...(measurements?.length && { measurements }),
      ...(kind === "product" && sku && sku.length <= 100 && declarations?.length && { declarations }) })
  }
  const visit = (node: unknown, depth = 0, group = ""): void => {
    if (depth > 12) return
    if (Array.isArray(node)) {
      node.forEach(child => visit(child, depth + 1, group))
      return
    }
    if (!isRecord(node)) return
    const types = schemaTypes(node["@type"]).map(t => t.slice(t.lastIndexOf("/") + 1).toLowerCase())
    const category = clean(isRecord(node.category) ? node.category.name : node.category) || group
    if (types.some(t => ["product", "productgroup", "service"].includes(t))) prices.structured(node)
    if (types.includes("offer") && isRecord(node.itemOffered)) prices.structured(node.itemOffered, node)
    if (types.includes("product") || types.includes("productgroup")) add("product", node.name, category, node.sku)
    if (types.includes("service")) add("service", node.name, category)
    if (types.includes("offercatalog")) {
      group = clean(node.name) || group
      add("category", group)
    }
    for (const key of ["@graph", "mainEntity", "hasOfferCatalog", "itemListElement", "item", "itemOffered", "hasVariant", "offers"]) {
      if (node[key]) visit(node[key], depth + 1, group)
    }
  }
  $('script[type="application/ld+json"]').each((_i, element) => {
    try { visit(JSON.parse($(element).text())) } catch { /* Malformed markup does not erase other listings. */ }
  })
  $("script,style,noscript,template,svg,[hidden],[aria-hidden='true']").remove()

  let pagePath = new URL(page.url).pathname
  try { pagePath = decodeURIComponent(pagePath) } catch { /* Malformed paths are left unclassified. */ }
  const group = CATALOG_CATEGORY.test(pagePath) ? clean($("main h1, h1.page-title").first().text()) : ""
  if (group) add("category", group)
  const cardSelector = '[itemtype$="/Product"], [itemtype$="/Service"], .product-card, .product-item, li.product, .service-card, [data-product-name]'
  // Read individual cards before prose deduplication drops repeated values.
  // Price and physical data remain independent, including on unpriced works.
  const measures = (box: ReturnType<CheerioAPI>) => box.find('p,.dimensions,[itemprop="size"],[itemprop="weight"],[data-measurement]')
    .toArray().slice(0, 24).map(node => readMeasurement($(node).text())).filter((m): m is Measurement => !!m)
  // Read declarations from one labelled card before corpus de-duplication.
  // Never borrow a sibling's measurements, variant, price or stock status.
  const cardFields = (card: ReturnType<CheerioAPI>) => {
    const codes = new Set<string>()
    const collect = (value: unknown) => { const id = clean(value); if (id) codes.add(id) }
    collect(card.attr("data-sku"))
    card.find('[itemprop="sku"],.sku,[data-sku]').each((_i, el) => {
      const node = $(el)
      collect(node.attr("data-sku"))
      if (node.is('[itemprop="sku"],.sku')) {
        collect(node.attr("content"))
        collect(node.text())
      }
    })
    const declarations: DeclaredSpec[] = []
    if (card.find('article,[itemtype$="/ProductGroup"],.variations,.variations_form').length) return {}
    let ambiguous = false
    const lines = card.find("p,li,tr,dd,.description,.product-description,[itemprop=description]").toArray()
    if (lines.length > 120) return {}
    for (const el of lines) {
      const node = $(el)
      if (node.find("p,li,tr,dd,del,s,ins,button,input").length) continue
      const cells = node.children("td,th")
      if (node.is("tr") && cells.length !== 2) continue
      const text = cells.length === 2 ? cells.first().text()+" "+cells.last().text()
        : node.is("dd") ? node.prev("dt").text()+" "+node.text() : node.clone().find("br").replaceWith("\n").end().text()
      for (const raw of text.split(/\r?\n/u)) {
        const id = /^(?:(?:product )?(?:id|sku|code)|(?:პროდუქტის )?(?:კოდი|id|sku))(?: *[:#] *| +)(.+)$/iu
          .exec(clean(raw).replace(/^[*•-] +/u,""))
        if (id) { collect(id[1]); continue }
        const spec = readDeclaredSpec(raw)
        if (spec) declarations.push(spec)
        if (declarations.length > 16) ambiguous = true
      }
    }
    if (codes.size !== 1 || ambiguous) return {}
    return { sku: [...codes][0], declarations }
  }
  $("article").each((_i, el) => {
    const box = $(el)
    if (box.closest(cardSelector).length || box.find(cardSelector + ", article").length) return
    const title = box.find("h2,h3,h4")
    if (title.length !== 1) return
    const observations = measures(box)
    const data = cardFields(box)
    if (observations.length || data.declarations?.length)
      add("product", title.find("a").first().text() || title.text(), group, box.attr("data-sku") || data.sku, observations, data.declarations)
  })
  $(cardSelector).each((_i, el) => {
    const card = $(el)
    if (card.is(".product-category")) return
    const title = card.find('[itemprop="name"], .product-title, .product-name, .woocommerce-loop-product__title, h2, h3, h4').first()
    const name = card.attr("data-product-name") || title.attr("content") || title.text()
    const category = card.attr("data-category-name") || clean(card.find('[itemprop="category"], .product-category').first().text()) || group
    const single = !card.find(cardSelector).length
    const sku = card.attr("data-sku") || card.find('[itemprop="sku"]').first().attr("content")
    const service = card.is('.service-card, [itemtype$="/Service"]')
    const fields = single && !service && card.find("h2,h3,h4").length <= 1 ? cardFields(card) : {}
    if (single) prices.card(card, name, sku)
    add(service ? "service" : "product", name, category, sku || fields.sku, single ? measures(card) : undefined, fields.declarations)
  })
  $("a[href]").each((_i, element) => {
    const anchor = $(element)
    const raw = anchor.attr("href")
    if (!raw || !URL.canParse(raw, page.url)) return
    const link = new URL(raw, page.url)
    if (link.origin !== rootOrigin || link.username || link.password || link.href.length > 500) return
    link.hash = ""
    for (const k of [...link.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid)/i.test(k)) link.searchParams.delete(k)
      else if (!/^(?:page|paged|product-page|category|product_cat|lang)$/iu.test(k)) return
    }
    let path: string
    try { path = decodeURIComponent(link.pathname) } catch { return }
    if (LOW_VALUE_LINK_PATTERN.test(path)) return
    const category = CATALOG_CATEGORY.test(path) || /^\/(?:[a-z]{2}\/)?catalog\/[\p{Letter}\d_-]+\/?$/iu.test(path) ||
      link.searchParams.has("product_cat") ||
      (anchor.closest(".product-category, .product-categories, [data-product-category]").length > 0 && !/\/products?\//iu.test(path))
    if (category) {
      const label = anchor.clone()
      label.find(".count, small, .badge").remove()
      add("category", label.text().replace(/\s*\(\d+\)\s*$/u, ""))
    }
    // A CSS module can put an entire product inside one link with no heading.
    // Pair one titled item and one labelled amount inside that same link only.
    if (/\/(?:p|products?)\/[^/]+\/?$/iu.test(path) && anchor.closest("article").length &&
        !anchor.closest(cardSelector).length && !anchor.find("article,button,input").length) {
      const title = anchor.find('[class]').filter((_i,n) => /(?:^|[ _-])(?:name|productName)(?: |$)/iu.test($(n).attr("class")!))
      const price = anchor.find('[class]').filter((_i,n) => /(?:^|[ _-])price(?: |$)/iu.test($(n).attr("class")!))
      const name = clean(title.text())
      if (title.length === 1 && name && price.length === 1 && /^(?:ფასი|price)\s*:/iu.test(clean(price.text())) &&
          !price.find("del,s,ins").length && !price.closest(".shipping,.delivery,.installment").length) {
        const pair = $("<div>").append(price.clone().addClass("price"))
        prices.card(pair,name)
        add("product",name,group)
      }
    }
    const product = /\/products?\/[^/]+\/?$/iu.test(path) && !category
    if (product && !anchor.closest(cardSelector).length && !anchor.find(".price, button, input").length) {
      const title = anchor.find("h2,h3,h4,.product-title,.product-name").first()
      const name = clean(title.length ? title.text() : anchor.text())
      if (!/[₾$€]|\bGEL\b|ლარი/iu.test(name)) add("product", name, group)
    }
    if (category || CATALOG_INDEX.test(path) || (anchor.is('[rel~="next"]') && rows.length > 0 && /\/(?:page\/\d+|shop|products?|catalog)\/?$/iu.test(path))) links.add(link.href)
  })
  for (const plan of page.prices ?? []) add("service", plan.name)
  const listed = new Set(rows.map(r => r.name))
  prices.otherCards(cardSelector, (name, sku) => {
    if (!listed.has(name)) {
      add("product", name, group, sku)
      listed.add(name)
    }
  })
  const observations = prices.results()
  return { rows, links, prices: observations }
}

// Additional public catalog pages share the existing redirect, SSRF and response
// size checks. The text model still gets only the original, bounded prose corpus.
async function captureCatalog(
  pages: readonly CrawledWebsitePage[],
  fetchPage: typeof fetch,
  resolveAddresses: (hostname: string) => Promise<readonly string[]>,
): Promise<WebsiteCorpusPage[]> {
  const rootOrigin = new URL(pages[0]!.url).origin
  const pending = new Set<string>()
  const visited = new Set(pages.map(page => page.url))
  const output: WebsiteCorpusPage[] = []
  function record(page: CrawledWebsitePage, extra: boolean) {
    const { rows, links, prices } = readCatalog(page, rootOrigin)
    for (const url of links) if (!visited.has(url)) pending.add(url)
    if (!extra || rows.length || prices.length) output.push({
      ...(prices.length && { prices }),
      url: page.url, ...(page.title && { title: page.title }), text: extra ? "" : page.text,
      ...(rows.length && { assortment: rows }), ...(extra && { catalogOnly: true }),
    })
  }
  pages.forEach(page => record(page, false))
  const seenFinalUrls = new Set(visited)
  let partial = false
  for (let wave = 0; wave < 3 && pending.size; wave++) {
    const batch = [...pending].slice(0, 4)
    for (const url of batch) { visited.add(url); pending.delete(url) }
    const results = await Promise.allSettled(batch.map(url => fetchHtmlPage(normalizeWebsiteUrl(url), fetchPage, resolveAddresses, rootOrigin)))
    for (const result of results) {
      if (result.status === "rejected" || new URL(result.value.url).origin !== rootOrigin) {
        partial = true
        continue
      }
      const page = result.value
      if (seenFinalUrls.has(page.url)) continue
      seenFinalUrls.add(page.url)
      visited.add(page.url)
      pending.delete(page.url)
      record(page, true)
    }
  }
  if (partial || pending.size) output[0] = { ...output[0]!, partialCatalog: true }
  return output
}

/** Public first-party code for the plan switch. Read as text and never executed. */
async function fetchScript(url: URL, fetchPage: typeof fetch, resolveAddresses: (hostname: string) => Promise<readonly string[]>): Promise<string> {
  await assertPublicUrl(url, resolveAddresses)
  const response = await fetchPage(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { accept: "text/javascript,application/javascript", "user-agent": "UNDA-Social-Operator/0.1 (+brand-discovery)" } })
  if (!response.ok || !/javascript|ecmascript/iu.test(response.headers.get("content-type") ?? "")) return ""
  return (await readLimitedBody(response, 400_000)).toString("utf8")
}

async function withPriceSwitch(pages: readonly WebsiteCorpusPage[], crawled: readonly CrawledWebsitePage[], fetchPage: typeof fetch,
  resolveAddresses: (hostname: string) => Promise<readonly string[]>): Promise<readonly WebsiteCorpusPage[]> {
  for (const [index, page] of pages.entries()) {
    const source = page.catalogOnly ? undefined : crawled.find(candidate => candidate.url === page.url)
    if (!source || !page.prices?.length) continue
    const $ = loadBuffer(source.html, { baseURI: page.url, encoding: { defaultEncoding: "utf-8" } })
    const priceSwitch = await readSwitch($, page.url, page.prices, url => fetchScript(url, fetchPage, resolveAddresses)).catch(() => undefined)
    if (priceSwitch) return pages.map((entry, i) => i === index ? { ...entry, priceSwitch } : entry)
  }
  return pages
}

/** A durable setup stores this corpus once; downstream stages never crawl again. */
export async function captureBrandWebsite(
  websiteUrl: string,
  dependencies: WebsiteDiscoveryDependencies = {},
): Promise<readonly WebsiteCorpusPage[]> {
  const requested = normalizeWebsiteUrl(websiteUrl)
  const pages = await crawlWebsite(requested, dependencies.fetchPage ?? fetch, dependencies.resolveAddresses ?? defaultResolveAddresses)
  const fetchPage = dependencies.fetchPage ?? fetch, resolveAddresses = dependencies.resolveAddresses ?? defaultResolveAddresses
  return withPriceSwitch(await captureCatalog(pages, fetchPage, resolveAddresses), pages, fetchPage, resolveAddresses)
}

/** Bounded single-page inspection using the existing SSRF/size/redirect protections. */
export async function inspectPublicPage(url: string): Promise<{ url: string; text: string; socialLinks: string[]; publicLanguages?: PublicLanguages }> {
  const page = await fetchHtmlPage(normalizeWebsiteUrl(url), fetch, defaultResolveAddresses)
  const $ = loadBuffer(page.html)
  const socialLinks = new Set<string>()
  $("a[href]").each((_i, element) => {
    try {
      const link = new URL($(element).attr("href")!, page.url)
      if (link.protocol === "https:" && /(^|\.)(facebook|instagram|linkedin|tiktok|youtube)\.com$/i.test(link.hostname)) socialLinks.add(link.href)
    } catch { /* Ignore invalid hyperlinks. */ }
  })
  const samples = publicLanguages($, page.url)
  return { url: page.url, text: corpusDocument(page.html, page.url).text.slice(0, 12000), socialLinks: [...socialLinks].slice(0, 12),
    ...(samples ? { publicLanguages: samples } : {}) }
}

type InspectionDependencies = Pick<WebsiteDiscoveryDependencies, "fetchPage" | "resolveAddresses">

/** Reuse the catalog's DNS, origin, transaction, body and redirect checks.
 * A redirect may normalize a trailing slash but cannot select another path.
 * The caller's deadline covers the whole group of public page reads. */
async function inspectCatalogPage(website: string, page: string, signal: AbortSignal,
  dependencies: InspectionDependencies,
): Promise<CrawledWebsitePage> {
  const root = normalizeWebsiteUrl(website)
  const target = normalizeWebsiteUrl(page)
  const read = dependencies.fetchPage ?? fetch
  return fetchHtmlPage(target, (input, init) => {
    signal.throwIfAborted()
    const current = new URL(String(input))
    if (current.pathname.replace(/\/$/, "") !== target.pathname.replace(/\/$/, "") ||
        current.search !== target.search || current.origin !== root.origin)
      throw new WebsiteDiscoveryError("invalidUrl", "Unexpected catalog redirect")
    return read(current, { ...init, credentials: "omit", cache: "no-store",
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal })
  }, dependencies.resolveAddresses ?? defaultResolveAddresses, root.origin)
}

export async function inspectCatalogHtml(website: string, page: string, signal: AbortSignal,
  dependencies: InspectionDependencies = {},
): Promise<{ url: string; html: Buffer }> {
  const { url, html } = await inspectCatalogPage(website, page, signal, dependencies)
  return { url, html }
}

/** Compare one known page using discovery's own text, product and price readers.
 * No script requests, catalog traversal or new sources during a weekly check. */
export async function inspectCatalogSnapshot(website: string, page: string, signal: AbortSignal,
  dependencies: InspectionDependencies, priorLength?: number,
): Promise<WebsiteCorpusPage> {
  const result = await inspectCatalogPage(website, page, signal, dependencies)
  signal.throwIfAborted()
  const { rows, prices } = readCatalog(result, new URL(result.url).origin)
  // A prior conditions page only stored its first 5,000 characters. Keep the
  // comparison within that capture instead of reporting its tail as new text.
  const text = priorLength === MAX_CONDITION_PAGE_CHARS ? result.text.slice(0, priorLength) : result.text
  return { url: result.url, text, assortment: rows, prices }
}
