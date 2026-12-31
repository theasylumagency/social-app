import { loadBuffer } from "cheerio"
import type { DiscoveryPayload } from "../../blueprints/social/brand-discovery/model"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import type { PostOutline } from "../../blueprints/social/weekly-planning/posts"
import { publicSourceUrl } from "../../blueprints/social/brand-discovery/public-source-url"
import { inspectCatalogHtml, type WebsiteDiscoveryDependencies } from "../../infrastructure/web/website-discovery"

type Candidate = { label: string; page: string; url: string }
type Dependencies = Pick<WebsiteDiscoveryDependencies, "fetchPage" | "resolveAddresses">
const MAX_PAGES = 4
const MAX_RESULTS = 6
const catalog = /^\/(?:[a-z]{2}\/)?(?:p|products?|product-category|catalog(?:ue)?|shop|store|collections?|portfolio|gallery|category|items?|search)(?:\/|$)/iu
const unsafe = /(?:^|\/)(?:api|admin|user|account|login|sign[-_]?out|logout|cart|checkout|order|add-to-cart|pay|payment|reset|delete|action|purchase|auth|private|download|redirect|callback|token|session)(?:\.|\/|$)/iu
const image = /\.(?:jpe?g|png|webp)$/iu
const decoration = /(?:^|[\/._-])(?:logo|sprite|icon|placeholder|avatar|pixel|tracker|favicon)(?:$|[\/._-])/iu

function site(raw: string) {
  const value = raw?.trim()
  if (!value || value.length > 500) return null
  const href = publicSourceUrl(/^[a-z][a-z\d+.-]*:/iu.test(value) ? value : "https://" + value)
  if (!href) return null
  const root = new URL(href)
  if (root.protocol !== "https:" || root.port || root.search || !safePath(root)) return null
  return root
}
function safePath(url: URL) {
  try {
    if (/%2f|%5c/iu.test(url.pathname)) return false
    const decoded = decodeURIComponent(url.pathname)
    return !/[\\%?#\p{Cc}]/u.test(decoded) && !unsafe.test(decoded)
  } catch { return false }
}

// Never crawl user text or an image proxy. Only same-site public catalog links
// and direct image filenames are returned. The optimizer is unwrapped locally.
function resolve(raw: string | undefined, base: URL, photo = false): URL | null {
  if (!raw || raw.length > 1600 || /[\\\p{Cc}]/u.test(raw)) return null
  try {
    let url = new URL(raw, base)
    if (url.origin !== base.origin || url.username || url.password) return null
    if (photo && url.pathname === "/_next/image") {
      const source = url.searchParams.get("url")
      if (!source || url.searchParams.getAll("url").length !== 1) return null
      url = new URL(source, base)
    }
    if (url.origin !== base.origin || url.username || url.password || !safePath(url)) return null
    const safe = publicSourceUrl(url.href)
    if (!safe || safe.length > 500) return null
    url = new URL(safe)
    if (photo) {
      if (!image.test(url.pathname) || decoration.test(decodeURIComponent(url.pathname)) ||
          (url.search && !/^\?v=[a-z0-9.-]{1,32}$/iu.test(url.search))) return null
    } else if (!catalog.test(url.pathname) || (url.search && !/^\?page=\d{1,3}$/.test(url.search))) return null
    return url
  } catch { return null }
}

/** Reuse the editor's same-origin, public catalog rules for observed listings. */
export function catalogPage(website: string, raw: string) {
  const root = site(website)
  return root ? resolve(raw, root)?.href : undefined
}

export function productDetail(url: URL) {
  return /^\/(?:[a-z]{2}\/)?(?:p|products?|items?)\/[^/]+\/?$/iu.test(url.pathname)
}

function words(value: string) {
  const parts = value.normalize("NFKC").toLocaleLowerCase("ka").match(/[\p{L}\d]{4,}/gu) ?? []
  return new Set(parts.filter(w=>!/^\d+$|^(?:როგორ|რატომ|სადაც|არის|მინდა|ჩემი|შენი|ერთი|იყოს|ფოტო|სურათ|პროდუქტ|მოდელ|ტექნიკ|კარუსელ|ფირფიტ|ილუსტრ|ქართულ|გამოიყენ|ფოტოგრაფ|შექმენი|საერთო|მთლიან|photo|picture|image|products?|model|with|your|this|that|from|have|what|which|about)$/iu.test(w))
    .map(w => /[ა-ჰ]/u.test(w) ? w.replace(/(?:ების|ებს|ები|ის|ში|ი)$/u, "").slice(0, 7) : w))
}
function clean(value: string) {
  const label = value.normalize("NFC").replace(/\s+/gu, " ").trim()
  return label && !/[<>\p{Cc}\p{Cf}@]|https?:|www\.|(?:token|api[_-]?key|password|secret)\s*[=:]/iu.test(label)
    ? label.slice(0,120) : ""
}

/** Candidate references from visible markup. Nothing here sees the pixels,
 * verifies suitability or usage rights, attaches media or records approval. */
export async function editorImages(run: PlanningRun, website: string, posts: PostOutline[], dependencies: Dependencies = {}): Promise<Candidate[]> {
  const subjects = posts.slice(0,30).filter(post => post.format !== "text")
    .map(post => ({ title: post.title, context: post.visual.description + " " + post.brief.takeaway }))
  return matchingImages(run.payload.basis.payload, website, subjects, dependencies)
}

export async function matchingImages(study: DiscoveryPayload, website: string, subjects: { title: string; context?: string }[], dependencies: Dependencies = {}): Promise<Candidate[]> {
  const root = site(website)
  if (!root || !subjects.length) return []
  const approved = root.href
  if (study.input?.website && site(study.input.website)?.origin !== root.origin) return []
  const wanted = new Map<string,number>()
  for (const subject of subjects.slice(0,30)) {
    for (const term of words(subject.title)) wanted.set(term, 4)
    for (const term of words(subject.context ?? "")) if (!wanted.has(term)) wanted.set(term, 1)
  }
  if (!wanted.size) return []
  const score = (label:string) => [...words(label)].reduce((sum,w) => sum+(wanted.get(w) ?? 0), 0)
  const visited = new Set<string>()
  const pages = new Map<string, number>()
  const photos = new Map<string, Candidate & {score:number}>()
  const queue = (url:URL|null, rank:number) => {
    if (url && rank > 0 && !visited.has(url.href) && rank > (pages.get(url.href) ?? 0)) pages.set(url.href,rank)
  }
  queue(root, Number.MAX_SAFE_INTEGER)
  for (const s of study.sources?.slice(0,60) ?? []) queue(resolve(s.url ?? undefined,root),score(s.title))
  for (const item of study.assortment?.rows.slice(0,500) ?? []) {
    const rank = score(item.name + " " + (item.category ?? ""))
    for (const source of item.sources.slice(0,3)) queue(resolve(source,root),rank)
  }

  const control = new AbortController()
  const timeout = new Promise<void>(done => control.signal.addEventListener("abort", () => done(), {once:true}))
  const timer = setTimeout(() => control.abort(), 4800)
  async function inspect(page:string) {
    const result = await inspectCatalogHtml(approved, page, control.signal, dependencies)
    if (control.signal.aborted) return
    const base = new URL(result.url)
    const $ = loadBuffer(result.html,{encoding:{defaultEncoding:"utf-8"}})
    $("script,style,noscript,template,svg,[hidden],footer").remove()
    const heading = clean($("h1").first().text() || $("title").first().text())
    const isProduct = productDetail(base)
    $("a[href]").slice(0,240).each((_i,node) => {
      const link = $(node)
      const href = resolve(link.attr("href"),base)
      if (!href) return
      const label = [link.find("img").first().attr("alt"), link.find("h2,h3").first().text(),link.text().slice(0,180)].join(" ")
      const rank = score(label)
      // A listing can contain matching products even when its category heading is broad.
      queue(href,rank || (/^\/(?:catalog(?:ue)?|shop|products|search)(?:\/|$)/iu.test(href.pathname) ? .25 : 0))
    })
    const add = (raw:string|undefined, label:string, detail:URL|null) => {
      if (!label) return
      const rank = score(label)
      if (!rank) return
      const src = resolve(raw,base,true)
      if (!src) return
      const quality = rank + (!detail && isProduct ? 2 : detail ? 1 : 0)
      if ((photos.get(src.href)?.score ?? 0) < quality)
        photos.set(src.href,{url:src.href,page:detail?.href ?? base.href,label,score:quality})
    }
    $("img").slice(0,200).each((_i,node) => {
      const img = $(node)
      if (img.closest("nav,header,aside,[hidden]").length) return
      const parent = img.closest("a[href]")
      const detail = resolve(parent.attr("href"),base)
      const alt = img.attr("alt") || img.closest("button").attr("aria-label") ||
        parent.find("h2,h3").first().text() || img.closest("figure").find("figcaption").text() ||
        (isProduct && img.closest("main").length && !parent.length ? heading : "")
      add(img.attr("data-src") || img.attr("src"),clean(alt),detail)
    })
    add($('meta[property="og:image"]').first().attr("content"),heading,null)
  }

  try {
    while (pages.size && visited.size < MAX_PAGES && !control.signal.aborted) {
      const remaining = MAX_PAGES - visited.size
      const urls = [...pages.entries()].sort((a,b)=>b[1]-a[1]).slice(0, Math.min(remaining,2)).map(([url])=>url)
      for (const url of urls) { pages.delete(url); visited.add(url) }
      await Promise.race([Promise.allSettled(urls.map(inspect)),timeout])
    }
  } finally { clearTimeout(timer) }
  return [...photos.values()].sort((a,b)=>b.score-a.score).slice(0,MAX_RESULTS).map(({url,page,label})=>({url,page,label}))
}
