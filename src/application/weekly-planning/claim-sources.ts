import { createHash } from "node:crypto"
import { instant, pageUrl, sensitive, sourceNeedsReview } from "./source-refresh"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import { isWeek, shiftWeek } from "../dashboard/model"

type ClaimSource = { ref: string; excerpt: string; capturedAt: string; url: string; validUntil: string }
type Page = Omit<ClaimSource, "ref" | "excerpt"> & { text: string; passages: string[] }
const day = 86_400_000

const compact = (value: string) => value.replace(/\s+/gu, " ").trim()
const list = <T>(values?: T[]): T[] => Array.isArray(values) ? values : []

// Prefixes allow for inflection when ranking passages. They never establish
// support for a claim or change the words and numbers in a source.
function terms(text: string) {
  const words = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]{4,}|\d{2,}/gu) ?? []
  return words.map(word => /\d/u.test(word) ? word : word.slice(0, 6))
}

/** Internal candidates for the fact checker. A citation only locates a passage
 * in the confirmed capture. It cannot supply its own wording or expiry. */
export function claimSources(run: PlanningRun, at: string, claims: string[] = []): ClaimSource[] {
  const basis = run.payload?.basis, study = basis?.payload
  const now = instant(at), confirmed = instant(basis?.confirmedAt)
  const site = pageUrl(study?.input?.website)
  if (!site || !(confirmed <= now) || !isWeek(run.week)) return []
  const refresh = run.payload.sourceRefresh
  if (refresh && !(confirmed <= instant(refresh.checkedAt) && instant(refresh.checkedAt) <= now)) return []
  const end = Date.parse(shiftWeek(run.week, 1) + "T00:00:00+04:00")
  if (now >= end) return []

  const queries = [...new Set(list(claims).filter(c => typeof c === "string" && c.trim()))]
    .map(c => new Set(terms(c))).filter(t => t.size)
  const wanted = new Set(queries.flatMap(query => [...query]))
  const pages = new Map<string, Page>()
  const seen = new Set<string>()
  for (const source of list(study.sources)) {
    const key = source?.key
    if (typeof key !== "string" || !key.trim() || /^(?:founder|owner|correction|notes?|private)$/iu.test(key.trim())) continue
    if (seen.has(key)) { pages.delete(key); continue }
    seen.add(key)
    const url = pageUrl(source.url, site), captured = instant(source.capturedAt)
    const until = Math.min(end, captured + 30 * day)
    if (!url || sourceNeedsReview(refresh, url.href) || !(captured <= confirmed && now < until) || typeof source.text !== "string" || !source.text.trim()) continue
    // Discovery keeps separate page blocks on separate lines, including headings
    // and navigation. Don't join them into a sentence during retrieval.
    const passages = wanted.size ? source.text.split(/[\r\n]+|(?<=[.!?…])\s+/u).filter(s => s.length <= 360) : []
    pages.set(key, { url: url.href, capturedAt: source.capturedAt, validUntil: new Date(until).toISOString(),
      text: compact(source.text), passages })
  }

  type Candidate = { item: ClaimSource; matches: string[]; extra: boolean }
  const candidates = new Map<string, Candidate>()
  function add(page: Page | undefined, quote?: string, extra = false) {
    if (!page || typeof quote !== "string" || quote.length > 700) return
    const excerpt = compact(quote)
    if (excerpt.length < 12 || sensitive.test(excerpt) || candidates.has(excerpt)) return
    const matches = wanted.size ? [...new Set(terms(excerpt).filter(term => wanted.has(term)))] : []
    if (extra && !matches.length) return
    const { text, url, capturedAt, validUntil } = page
    const start = text.indexOf(excerpt)
    if (start < 0 || /[\p{L}\p{N}]/u.test(text[start - 1] ?? "") ||
        /[\p{L}\p{N}]/u.test(text[start + excerpt.length] ?? "")) return
    // References must not change meaning when another capture expires.
    const identity = [run.brandId, basis.sessionId, basis.revision, url, capturedAt, excerpt]
    const ref = "web-" + createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 16)
    candidates.set(excerpt, { item: { ref, excerpt, capturedAt, url, validUntil }, matches, extra })
  }
  const u = study.understanding
  for (const citation of [...list(u?.offers), ...list(u?.distinctiveSignals), ...list(u?.audienceSignals), ...list(study.evidence)])
    if (citation) add(pages.get(citation.sourceKey), citation.exactExcerpt)

  const presentation = study.presentation
  if (presentation?.revision === basis.revision) for (const citation of list(presentation.sources)) {
    if (citation?.kind !== "page" || !citation.excerpt) continue
    const url = pageUrl(citation.url, site)
    if (url && !sourceNeedsReview(refresh, url.href)) for (const page of pages.values())
      if (new URL(page.url).pathname === url.pathname && instant(page.capturedAt) === instant(citation.capturedAt))
        add(page, citation.excerpt)
  }

  // A claim with several matching passages should not crowd out all
  // evidence for a different claim. Keep the same overall context budget.
  const cited = [...candidates.keys()]
  for (const page of pages.values()) for (const passage of page.passages)
    if (!cited.some(quote => quote.includes(compact(passage)))) add(page, passage, true)
  const result: ClaimSource[] = []
  let remaining = 3000, extras = 0
  const extraLimit = Math.min(10, Math.max(3, queries.length))
  const ranked = [...candidates.values()].sort((a,b) => b.matches.length-a.matches.length)
  const canFit = ({item,extra}:Candidate) => candidates.has(item.excerpt) &&
    item.excerpt.length <= remaining && (!extra || extras < extraLimit)
  const include = ({item,extra}:Candidate) => {
    if (extra) extras++
    result.push(item)
    candidates.delete(item.excerpt)
    remaining -= item.excerpt.length
  }
  // A passage can serve several questions. Allocate their strongest
  // matches first, with cited passages retaining priority on equal scores.
  const first = new Set<Candidate>()
  for (const query of queries) {
    if (first.size >= 10) break
    let best:Candidate|undefined
    let bestScore=0
    for (const candidate of ranked) {
      if (candidate.matches.length < bestScore) break
      const score = candidate.matches.filter(t => query.has(t)).length
      if (score > bestScore || (score && score===bestScore && best?.extra && !candidate.extra)) {
        best = candidate
        bestScore = score
      }
    }
    if (best) first.add(best)
  }
  for (const candidate of [...first,...ranked]) {
    if (result.length === 10) break
    if (canFit(candidate)) include(candidate)
  }
  return result
}
