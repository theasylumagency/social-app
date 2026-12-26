import { createHash } from "node:crypto"
import { containsDiscount, reviewCalendarPost, type MourningDeclaration } from "../../blueprints/social/calendar/editorial"
import { POST_EDITORIAL_DIMENSIONS, postCopyTexts } from "../../blueprints/social/weekly-planning/post-editorial"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import { validatePostCopy, type PostAsset, type PostOutline, type PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { validateVariantOperatingRules } from "../../blueprints/social/weekly-planning/post-context"
import { validateVisualSource } from "../../blueprints/social/weekly-planning/visual-source"
import { preparationView } from "../weekly-planning/preparation"

export type Candidate = {
  runId: string; key: string; title: string; kind: "image" | "carousel" | "story" | "reel" | "unsupported"
  caption: string; due: Date; reason: string | null; version: string; assetIds: string[]
  /** Exact-version owner consent can resolve this editorial hold. Never inferred from the reason. */
  needsApproval?: boolean
  /** A normal work-in-progress attachment gap. All other holds need immediate attention. */
  awaitingMedia?: boolean
}
export type WeeklySnapshot = Pick<PlanningRun, "id" | "brandId" | "ownerId" | "version" | "week" | "payload"> & {
  batch: PostsPayload
  assets: (PostAsset & { digest: string })[]
  written: string[]
  reviewed: string[]
  scheduled: string[]
  changed: boolean
}

type Hold = { kind: "owner" | "correction" | "media"; reason: string }
const correction = (reason: string): Hold => ({ kind: "correction", reason })
const ownerDecision = (reason: string): Hold => ({ kind: "owner", reason })
const reviewNeeded = correction("პოსტის შემოწმება სრულად ვერ დადასტურდა. გადაამოწმე ტექსტი და ვიზუალი.")
const checkFacts = correction("პოსტში მოცემული ფაქტი ან პირობა დასაზუსტებელია. გადაამოწმე წყარო და მოქმედების ვადა.")
const missingMedia = "პოსტს სურათი აკლია. დაამატე ყველა დაგეგმილი სურათი და შეამოწმე მათი რიგითობა."

// Signals supplement the team's own factual and editorial checks. Scan public
// fields only. A private boost recommendation never authorizes spending.
function publicRisk(parts: readonly string[]): Hold | null {
  const text = parts.join(" ").normalize("NFKC").replace(/\p{Cf}/gu, "").toLowerCase()
  // Owner consent to a price must never override an independent privacy or safety issue.
  if (/პირადი (?:ნომერ|მონაცემ)|პასპორტის|(?:კლიენტის|მომხმარებლის|დამკვეთის) (?:სახელ|ფოტო|ამბავ|ისტორია|ტელეფონ|მიმოწერ|შეფასებ)|პაციენტ|[\w.+-]+@[\w.-]+\.\w+|(?:\+?995[\s-]*)?5(?:[\s-]*\d){8}(?!\d)|(?:^|\D)\d{11}(?!\d)|\b(?:(?:customer|client) (?:story|testimonial)|personal (?:id|data)|patient)\b/u.test(text))
    return correction("მასალა შესაძლოა პირად მონაცემებს შეიცავდეს. შეამოწმე, გაქვს თუ არა გამოქვეყნების უფლება.")
  if (/არჩევნებ|პოლიტიკუ|პოლიტიკოს|პარტიას|მიეცი(?:თ)? ხმა|საომარ|ომის მსხვერპლ|ტრაგედი|დაღუპულ|მკურნალობ|განკურნ|\b(?:elections?|vote for|political|tragedy|casualties|cures?)\b/u.test(text))
    return correction("თემა სენსიტიურია. გამოქვეყნებამდე გადაამოწმე კონტექსტი და ფორმულირება.")
  if (/დაუდასტურებელ|გადასამოწმებელ|დასაზუსტებელ|\b(?:unverified|unconfirmed|tbd|todo|placeholder)\b|\{\{[^}]*\}\}|\[(?:ფასი|თარიღი|ბმული|price|date|link)\]/u.test(text))
    return checkFacts
  if (containsDiscount([text]) || /(?:^|[^\p{L}])აქცი(?:ა|ის|ით|აზე)|გარანტი|გპირდებით|დაგიბრუნებთ|უფასო (?:მიწოდებ|მიტან)|მარაგშია|მოგიტანთ|გამოგიგზავნით|\b(?:guarantee\w*|refund\w*|we promise|in stock|free shipping|we will deliver)\b|гаранти/u.test(text))
    return ownerDecision("შეთავაზება ან დაპირება შენს დასტურს საჭიროებს. გადაამოწმე ფასი, ვადა და პირობები.")
  if (/(?:[₾$€£]\s*\d|\d\s*(?:[₾$€£]|ლარ|თეთრ|დოლარ|ევრო|gel\b|usd\b|eur\b))|სარეკლამო ბიუჯეტ|დაბუსტვ|გადმორიცხ|\b(?:ad spend|ad budget|boost this post|wire transfer)\b/u.test(text))
    return ownerDecision("ფასი ან ფინანსური პირობა გადაამოწმე. ავტოპილოტი რეკლამას არ უშვებს და თანხას არ ხარჯავს.")
  return null
}

function intervention(note: string) {
  return /(?:მფლობელის|დამკვეთის|ბრენდის|კლიენტის|შენი) (?:დასტურ|თანხმობ|გადაწყვეტილებ|ჩარევ|დადასტურებ)|დაადასტურ|გადაამოწმ|დასაზუსტებ|გადასამოწმებ|დაუდასტურებ|დადასტურება (?:საჭირო|მოითხოვ)|საჭიროა (?:თანხმობ|დასტურ|დადასტურებ|გადამოწმებ)|ჩარევა|ნებართვ|\b(?:approval|verify|unconfirmed|unverified|confirm with|human review|intervention|consent)\b/iu.test(note)
}

// Summary prose is shared across the week. Only structured issues, affected directions
// and an unambiguous reference to this placement can request an individual decision.
function scopedReview(run: WeeklySnapshot, key: string, post: PostOutline, now: Date) {
  const { review, outline } = run.batch
  const concerns = run.payload.review?.concerns
  if (!review?.summary?.trim() || !Array.isArray(review.issues) || !Array.isArray(concerns) ||
      !Array.isArray(review.editorial?.posts)) return null
  const assessments = review.editorial.posts.filter(p => p.postKey === key)
  if (assessments.length !== 1) return null
  const issues = review.issues.filter(i => i.postKey === key)
  const here = (text: string) => {
    const refs: string[] = text.toLowerCase().match(/\bp\d+\b/g) ?? []
    return refs.length ? refs.includes(key) : outline?.posts.length === 1
  }
  const directions = concerns.filter(c => c.directionKeys.length
    ? c.directionKeys.includes(post.directionKey)
    : here(c.message) || c.severity === "blocking" && !/\bp\d+\b/i.test(c.message))
  // A sentence comparing several posts cannot override their indexed reviews.
  const summary = review.summary.split(/[.?!;\n]+/u).filter(note =>
    intervention(note) && here(note) && new Set(note.toLowerCase().match(/\bp\d+\b/g)).size <= 1)
  const preparation = preparationView(run, run.batch, run.assets, now.toISOString())
    .filter(t => t.postKeys.includes(key)).map(t => ({ id: t.id, revision: t.revision, answer: t.answer, ideaIds: t.ideaIds }))
  const claims = run.batch.ideaBank?.find(i => i.key === post.creativeDirectionKey)?.components.claims ?? []
  return { assessment: assessments[0]!, issues, directions, summary, preparation, claims }
}

type PostReview = NonNullable<ReturnType<typeof scopedReview>>
function teamRisk(run: WeeklySnapshot, key: string, scope: PostReview): Hold | null {
  const { batch } = run
  if (!run.reviewed.includes(key) || batch.needsCommissions || (batch.team && !batch.team.complete) ||
    (batch.f1 && !batch.f1.plannerAudit)) return reviewNeeded
  const { assessment, issues, directions, summary } = scope
  const { dimensions } = assessment
  if (!Array.isArray(assessment.issues) || dimensions.length !== POST_EDITORIAL_DIMENSIONS.length ||
      POST_EDITORIAL_DIMENSIONS.some(d => !dimensions.some(r => r.dimension === d &&
        ["strong", "acceptable", "weak"].includes(r.rating) && r.note.trim()))) return reviewNeeded
  const texts = postCopyTexts(batch.copies[key]!)
  if (assessment.issues.some(i => !i.basis.trim() || !i.repairInstruction.trim() || !i.observedText.trim() ||
      !texts.some(t => t.includes(i.observedText)) || !dimensions.some(d => d.dimension === i.dimension && d.rating === "weak")) ||
      dimensions.some(d => d.rating === "weak" && !assessment.issues.some(i => i.dimension === d.dimension))) return reviewNeeded
  // A directed concept may carry taste notes. Mandatory repairs and operating
  // rule failures cannot be waived through the owner confirmation button.
  if (dimensions.some(d => d.rating === "weak" && (d.dimension === "brandFidelity" || d.dimension === "taskFit")))
    return correction("რედაქტორმა პოსტში შეუსაბამობა იპოვა. გამოქვეყნებამდე შეასწორე პოსტი.")
  const notes = [...directions, ...issues]
  if (notes.some(n => !["advisory", "blocking"].includes(n.severity) || !n.message.trim())) return reviewNeeded
  const repair = notes.find(n => n.severity === "blocking" && !intervention(n.message))
  const requests = [...notes.map(n => n.message), ...dimensions.map(d => d.note),
    ...assessment.issues.map(i => i.repairInstruction), ...summary].filter(intervention)
  if (!repair && !requests.length) return null
  const note = (repair?.message ?? requests[0]!).replace(/\s+/gu, " ").trim()
  const risk = publicRisk([note, ...requests])
  const detail = risk?.reason ?? (note.length > 240 ? note.slice(0, 237) + "…" : note)
  const reason = "გუნდმა პოსტი შეაჩერა. " + detail
  return repair || risk?.kind === "correction" ? correction(reason) : ownerDecision(reason)
}

function checkPost(run: WeeklySnapshot, key: string, post: PostOutline, due: Date,
  assets: WeeklySnapshot["assets"], declarations: readonly MourningDeclaration[] | null,
  scope: PostReview): Hold | null {
  const { batch } = run
  if (run.changed) return correction("გეგმა, არხი ან ბრენდის წესები შეიცვალა. შეამოწმე, ისევ აქტუალურია თუ არა პოსტი.")
  if (post.format !== "image" && post.format !== "carousel")
    return correction("ამ ფორმატს ავტოპილოტი ჯერ ვერ აქვეყნებს. გადაამოწმე მასალა და გამოაქვეყნე ხელით.")
  const copy = batch.copies[key]
  const variant = copy?.variants.find(v => v.channel === "instagram")
  const rules = batch.operatingRules ?? run.payload.operatingRules ?? []
  if (!variant || !copy || validatePostCopy(copy, post).length || validateVariantOperatingRules(variant, rules).length ||
      /\p{Cc}/u.test(variant.caption.replace(/[\t\n\r]/g, "")) ||
      (variant.caption.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0) > 30 ||
      (variant.caption.match(/@[A-Za-z0-9._]+/g)?.length ?? 0) > 20) return reviewNeeded
  const team = teamRisk(run, key, scope)
  if (team?.kind === "correction") return team
  const content = postCopyTexts({ variants: [variant] })
  const risk = publicRisk(content)
  if (risk?.kind === "correction") return risk
  if (!declarations) return correction("გამოქვეყნების დღის გადამოწმება ვერ მოხერხდა. გადაამოწმე კალენდარი.")
  const decision = reviewCalendarPost({ date: due.toISOString().slice(0, 10),
    content: [...content, post.visual.description, ...post.visual.frames], declarations })
  if (decision.state !== "clear") return correction(decision.reasons[0] ?? "თარიღი და პოსტის ტონი გადასამოწმებელია.")
  const { preparation: tasks, claims } = scope
  const pending = tasks.find(t => !t.answer)
  if (pending) return correction(pending.id.endsWith("-original")
    ? "საჭიროა ბრენდის ორიგინალი მასალა და მისი გამოყენების უფლების დადასტურება."
    : "გუნდს დამატებითი ინფორმაცია სჭირდება. ნახე პოსტის მოსამზადებელი პირობები.")
  if (post.preparationFallback && !tasks.some(t => t.ideaIds.length)) return checkFacts
  if (claims.some(c => c.verification === "false" || c.type === "legal" || c.type === "safety")) return checkFacts
  const commercial = claims.some(c => ["warranty", "delivery", "price", "stock"].includes(c.type))
    ? ownerDecision("გადაამოწმე შეთავაზების პირობები და დაადასტურე მათი სისწორე.") : null
  if (validateVisualSource(post, run.payload.basis.payload.understanding).length) return reviewNeeded
  const frames = post.visual.frames.length
  if ((post.format === "image" ? frames !== 1 : frames < 2 || frames > 5) ||
      new Set(assets.map(a => a.id)).size !== assets.length || new Set(assets.map(a => a.slot)).size !== assets.length ||
      assets.some(a => !Number.isInteger(a.slot) || a.slot < 0 || a.slot >= frames || !a.id || !a.digest || a.width <= 0 || a.height <= 0))
    return correction("ვიზუალის ფორმატი შეუთავსებელია. შეამოწმე სურათები და მათი რიგითობა.")
  const owner = team ?? risk ?? commercial
  if (assets.length < frames) return owner
    ? correction(missingMedia + " " + owner.reason)
    : { kind: "media", reason: missingMedia }
  return owner
}

function fingerprint(value: unknown) {
  const canonical = JSON.stringify(value, (_, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)
  return createHash("sha256").update(canonical).digest("hex")
}

/** A week fixes the date but carries no clock time. Tbilisi uses UTC+04:00. */
export function evaluateWeek(run: WeeklySnapshot, since: Date, now: Date, declarations: readonly MourningDeclaration[] | null): Candidate[] {
  const { batch, payload } = run
  const posts = batch.outline?.posts
  if (batch.outlineOnly || !payload.founderPosts || !Array.isArray(posts) || posts.length > 15 ||
      payload.plan?.brandId !== run.brandId || payload.plan.startsOn !== run.week ||
      !["approved", "awaitingReview"].includes(payload.plan.state)) return []
  return posts.flatMap((post, index): Candidate[] => {
    const key = "p" + (index + 1)
    if (!Array.isArray(post?.channels) || !post.channels.some(c => c?.channel === "instagram") ||
        !run.written.includes(key) || run.scheduled.includes(key) ||
        !Number.isInteger(post.dayOffset) || post.dayOffset < 0 || post.dayOffset > 6) return []
    const due = new Date(Date.parse(run.week + "T18:00:00+04:00") + post.dayOffset * 86400000)
    if (!(due > since)) return []
    const assets = run.assets.filter(a => a.postKey === key).sort((a, b) => a.slot - b.slot)
    const copy = batch.copies?.[key]
    const caption = Array.isArray(copy?.variants) ? copy.variants.find(v => v?.channel === "instagram")?.caption : null
    const kind = post.format === "image" || post.format === "carousel" || post.format === "reel" ||
      post.format === "story" ? post.format : "unsupported"
    let scope: ReturnType<typeof scopedReview> = null
    let hold: Hold | null
    try {
      scope = scopedReview(run, key, post, now)
      hold = scope ? checkPost(run, key, post, due, assets, declarations, scope) : reviewNeeded
    } catch { hold = reviewNeeded } // Invalid historical data is never authorization.
    const reason = hold?.reason ?? null
    const version = fingerprint(["ig-week-v2", run.ownerId, run.brandId, run.id, run.version, key, due,
      payload.socialStrategy?.id, payload.basis?.sessionId, payload.basis?.revision, post, copy, assets, hold, scope])
    return [{ runId: run.id, key, title: typeof post.title === "string" ? post.title : "პოსტი", kind,
      ...(hold?.kind === "media" ? { awaitingMedia: true } : {}),
      ...(hold?.kind === "owner" ? { needsApproval: true as const } : {}),
      caption: typeof caption === "string" ? caption : "", due, reason, version, assetIds: assets.map(a => a.id) }]
  }).sort((a, b) => a.due.getTime() - b.due.getTime())
}
