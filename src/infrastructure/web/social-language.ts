import type { CheerioAPI } from "cheerio"
import { isoDay, socialProfile, type PublicLanguages, type PublicSample } from "../../blueprints/social/strategy/language"

type RecordData = Record<string, unknown>
const record = (x: unknown): x is RecordData => !!x && typeof x === "object" && !Array.isArray(x)
const list = (x: unknown): unknown[] => Array.isArray(x) ? x.slice(0,100) : [x]
const typed = (node: RecordData, type: string) => list(node["@type"]).includes(type)

function classify(text: string, tag: unknown): keyof PublicSample["counts"] {
  const letters = text.replace(/https?:\/\/\S+|[@#][\p{L}\p{N}_.-]+/gu, "").match(/\p{L}/gu)?.join("") ?? ""
  if (letters.length < 3) return "unknown"
  const latin = /^\p{Script=Latin}+$/u.test(letters)
  const ka = /^\p{Script=Georgian}+$/u.test(letters)
  const language = typeof tag === "string" ? tag.toLowerCase().split(/[-_]/)[0] : null
  if (language === "ka") return ka ? "ka" : "unknown"
  if (language === "en") return latin ? "en" : "unknown"
  if (language && /^[a-z]{2,3}$/.test(language) && !["und","zxx","mul"].includes(language)) return "other"
  return ka ? "georgianScript" : latin ? "latinScript" : "unknown"
}

// Read only dated, public JSON-LD associated with the requested account.
// Never parse names, UI chrome, page locale, follower counts or opaque scripts
// as language evidence. Do not persist third-party handles or comment text.
export function publicLanguages($: CheerioAPI, url: string, today = new Date().toISOString().slice(0,10)): PublicLanguages | undefined {
  const profile = socialProfile(url)
  if (!profile) return
  const handle = profile.handle
  const samples: PublicLanguages = { captions: null, comments: null }
  const seen = new Set<string>()
  const author = (node: RecordData) => {
    if (!record(node.author)) return
    const ref = node.author.url ?? node.author["@id"]
    const account = typeof ref === "string" ? socialProfile(ref) : null
    return account?.channel === profile.channel ? account.handle : undefined
  }
  const date = (node: RecordData) => {
    const value = node.datePublished
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || !isoDay(value.slice(0,10))) return
    const day = new Date(value).toISOString().slice(0,10)
    return day <= today ? day : undefined
  }
  function add(key: keyof PublicLanguages, node: RecordData, by: string, day: string) {
    const text = node.text ?? (key === "captions" ? node.articleBody ?? node.caption : undefined)
    if (typeof text !== "string" || !text.trim() || seen.size >= 250) return
    const body = text.trim().slice(0,2000)
    const identity = JSON.stringify([key,by,day,body])
    if (seen.has(identity)) return
    seen.add(identity)
    const s = samples[key] ??= { first: day, last: day, counts: { ka:0, en:0, other:0, unknown:0, georgianScript:0, latinScript:0 } }
    if (day < s.first) s.first = day
    if (day > s.last) s.last = day
    s.counts[classify(body,node.inLanguage)]++
  }
  let budget = 400
  function visit(value: unknown, depth = 0) {
    if (depth > 6 || budget <= 0) return
    for (const node of list(value)) {
      if (--budget < 0) return
      if (!record(node)) continue
      if (["SocialMediaPosting","DiscussionForumPosting","BlogPosting","ImageObject","VideoObject"].some(t => typed(node,t))) {
        const day = date(node)
        const owner = author(node)
        if (!day || !owner || owner !== handle) continue
        add("captions",node,owner,day)
        for (const comment of list(node.comment)) {
          if (!record(comment) || !typed(comment,"Comment")) continue
          const who = author(comment)
          const when = date(comment)
          if (who && who !== owner && when && when >= day) add("comments",comment,who,when)
        }
      }
      for (const key of ["@graph","mainEntity","hasPart","itemListElement","item"]) {
        if (node[key]) visit(node[key],depth+1)
      }
    }
  }
  $("script[type='application/ld+json']").slice(0,12).each((_i,el) => {
    const json = $(el).text()
    if (json.length > 256000) return
    try { visit(JSON.parse(json)) } catch { /* Unreadable data supplies no evidence. */ }
  })
  return samples.captions || samples.comments ? samples : undefined
}
