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

const reviewNeeded = "პოსტის შემოწმება სრულად ვერ დადასტურდა. გადაამოწმე ტექსტი და ვიზუალი."
const checkFacts = "პოსტში მოცემული ფაქტი ან პირობა დასაზუსტებელია. გადაამოწმე წყარო და მოქმედების ვადა."
const missingMedia = "პოსტს სურათი აკლია. დაამატე ყველა დაგეგმილი სურათი და შეამოწმე მათი რიგითობა."

// Signals supplement the team's own factual and editorial checks. Scan public
// fields only. A private boost recommendation never authorizes spending.
function publicRisk(parts: readonly string[]) {
  const text = parts.join(" ").normalize("NFKC").replace(/\p{Cf}/gu, "").toLowerCase()
  if (containsDiscount([text]) || /(?:^|[^\p{L}])აქცი(?:ა|ის|ით|აზე)|გარანტი|გპირდებით|დაგიბრუნებთ|უფასო (?:მიწოდებ|მიტან)|მარაგშია|მოგიტანთ|გამოგიგზავნით|\b(?:guarantee\w*|refund\w*|we promise|in stock|free shipping|we will deliver)\b|гаранти/u.test(text))
    return "შეთავაზება ან დაპირება შენს დასტურს საჭიროებს. გადაამოწმე ფასი, ვადა და პირობები."
  if (/(?:[₾$€£]\s*\d|\d\s*(?:[₾$€£]|ლარ|თეთრ|დოლარ|ევრო|gel\b|usd\b|eur\b))|სარეკლამო ბიუჯეტ|დაბუსტვ|გადმორიცხ|\b(?:ad spend|ad budget|boost this post|wire transfer)\b/u.test(text))
    return "ფასი ან ფინანსური პირობა გადაამოწმე. ავტოპილოტი რეკლამას არ უშვებს და თანხას არ ხარჯავს."
  if (/პირადი (?:ნომერ|მონაცემ)|პასპორტის|(?:კლიენტის|მომხმარებლის|დამკვეთის) (?:სახელ|ფოტო|ამბავ|ისტორია|ტელეფონ|მიმოწერ|შეფასებ)|პაციენტ|[\w.+-]+@[\w.-]+\.\w+|(?:\+?995[\s-]*)?5(?:[\s-]*\d){8}(?!\d)|(?:^|\D)\d{11}(?!\d)|\b(?:(?:customer|client) (?:story|testimonial)|personal (?:id|data)|patient)\b/u.test(text))
    return "მასალა შესაძლოა პირად მონაცემებს შეიცავდეს. შეამოწმე, გაქვს თუ არა გამოქვეყნების უფლება."
  if (/არჩევნებ|პოლიტიკუ|პოლიტიკოს|პარტიას|მიეცი(?:თ)? ხმა|საომარ|ომის მსხვერპლ|ტრაგედი|დაღუპულ|მკურნალობ|განკურნ|\b(?:elections?|vote for|political|tragedy|casualties|cures?)\b/u.test(text))
    return "თემა სენსიტიურია. გამოქვეყნებამდე გადაამოწმე კონტექსტი და ფორმულირება."
  if (/დაუდასტურებელ|გადასამოწმებელ|დასაზუსტებელ|\b(?:unverified|unconfirmed|tbd|todo|placeholder)\b|\{\{.+?\}\}/u.test(text))
    return checkFacts
  return null
}

function intervention(note: string) {
  return /(?:მფლობელის|დამკვეთის|ბრენდის|კლიენტის|შენი) (?:დასტურ|თანხმობ|გადაწყვეტილებ|ჩარევ|დადასტურებ)|დაადასტურ|გადაამოწმ|დასაზუსტებ|გადასამოწმებ|დაუდასტურებ|დადასტურება (?:საჭირო|მოითხოვ)|საჭიროა (?:თანხმობ|დასტურ|დადასტურებ|გადამოწმებ)|ჩარევა|ნებართვ|\b(?:approval|verify|unconfirmed|unverified|confirm with|human review|intervention|consent)\b/iu.test(note)
}

function teamRisk(run: WeeklySnapshot, key: string, post: PostOutline) {
  const { batch } = run
  const review = batch.review
  const concerns = run.payload.review?.concerns
  if (!run.reviewed.includes(key) || !Array.isArray(concerns) || !review?.summary?.trim() ||
    !Array.isArray(review.issues) || batch.needsCommissions || (batch.team && !batch.team.complete) ||
    (batch.f1 && !batch.f1.plannerAudit)) return reviewNeeded
  const notes = [
    ...concerns.filter(c => !c.directionKeys.length || c.directionKeys.includes(post.directionKey)),
    ...review.issues.filter(i => i.postKey === key),
  ]
  const flagged = notes.find(n => n.severity !== "advisory" || intervention(n.message))
  if (flagged || intervention(review.summary)) {
    const note = (flagged?.message || review.summary).replace(/\s+/gu," ").trim()
    const detail = publicRisk([note]) ?? (note.length > 240 ? note.slice(0,237) + "…" : note)
    return "გუნდმა პოსტი შეაჩერა. " + detail + " გადაამოწმე კვირის გეგმა."
  }
  const assessments = review.editorial?.posts.filter(p => p.postKey === key)
  if (assessments?.length !== 1) return reviewNeeded
  const assessment = assessments[0]!
  const dimensions = assessment.dimensions
  if (!Array.isArray(assessment.issues) || dimensions.length !== POST_EDITORIAL_DIMENSIONS.length ||
      POST_EDITORIAL_DIMENSIONS.some(d => !dimensions.some(r => r.dimension === d &&
        ["strong", "acceptable", "weak"].includes(r.rating) && r.note.trim()))) return reviewNeeded
  // Directed creative taste notes are advisory. Brand or task mismatches are not.
  if (dimensions.some(d => intervention(d.note) || d.rating === "weak" && (d.dimension === "brandFidelity" || d.dimension === "taskFit")) ||
      assessment.issues.some(i => intervention(i.repairInstruction)))
    return "რედაქტორის შენიშვნა შენს ჩარევას მოითხოვს. გადაამოწმე პოსტი."
  return null
}

function checkPost(run: WeeklySnapshot, key: string, post: PostOutline, due: Date,
  assets: WeeklySnapshot["assets"], now: Date, declarations: readonly MourningDeclaration[] | null) {
  const { batch } = run
  if (run.changed) return "გეგმა, არხი ან ბრენდის წესები შეიცვალა. შეამოწმე, ისევ აქტუალურია თუ არა პოსტი."
  const team = teamRisk(run, key, post)
  if (team) return team
  if (post.format !== "image" && post.format !== "carousel")
    return "ამ ფორმატს ავტოპილოტი ჯერ ვერ აქვეყნებს. გადაამოწმე მასალა და გამოაქვეყნე ხელით."
  const copy = batch.copies[key]
  const variant = copy?.variants.find(v => v.channel === "instagram")
  const rules = batch.operatingRules ?? run.payload.operatingRules ?? []
  if (!variant || !copy || validatePostCopy(copy, post).length || validateVariantOperatingRules(variant, rules).length)
    return reviewNeeded
  const content = postCopyTexts({ variants: [variant] })
  const risk = publicRisk(content)
  if (risk) return risk
  if (!declarations) return "გამოქვეყნების დღის გადამოწმება ვერ მოხერხდა. გადაამოწმე კალენდარი."
  const decision = reviewCalendarPost({ date: due.toISOString().slice(0, 10),
    content: [...content, post.visual.description, ...post.visual.frames], declarations })
  if (decision.state !== "clear") return decision.reasons[0] ?? "თარიღი და პოსტის ტონი გადასამოწმებელია."
  const tasks = preparationView(run, batch, run.assets, now.toISOString()).filter(t => t.postKeys.includes(key))
  const pending = tasks.find(t => !t.answer)
  if (pending) return pending.id.endsWith("-original")
    ? "საჭიროა ბრენდის ორიგინალი მასალა და მისი გამოყენების უფლების დადასტურება."
    : "გუნდს დამატებითი ინფორმაცია სჭირდება. ნახე პოსტის მოსამზადებელი პირობები."
  if (post.preparationFallback && !tasks.some(t => t.ideaIds.length)) return checkFacts
  const idea = batch.ideaBank?.find(i => i.key === post.creativeDirectionKey)
  if (idea?.components.claims.some(c => ["legal", "warranty", "safety", "delivery", "price", "stock"].includes(c.type))) return checkFacts
  if (validateVisualSource(post, run.payload.basis.payload.understanding).length) return reviewNeeded
  const frames = post.visual.frames.length
  if ((post.format === "image" ? frames !== 1 : frames < 2 || frames > 5) ||
      new Set(assets.map(a => a.id)).size !== assets.length || new Set(assets.map(a => a.slot)).size !== assets.length ||
      assets.some(a => !Number.isInteger(a.slot) || a.slot < 0 || a.slot >= frames || !a.id || !a.digest || a.width <= 0 || a.height <= 0))
    return "ვიზუალის ფორმატი შეუთავსებელია. შეამოწმე სურათები და მათი რიგითობა."
  if (assets.length < frames) return missingMedia
  return null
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
    let reason: string | null
    try { reason = checkPost(run, key, post, due, assets, now, declarations) }
    catch { reason = reviewNeeded } // Invalid historical data is never authorization.
    const assessments = batch.review?.editorial?.posts
    const issues = batch.review?.issues
    const version = fingerprint(["ig-week-v1", run.ownerId, run.brandId, run.id, run.version, key, due,
      payload.socialStrategy?.id, payload.basis?.sessionId, payload.basis?.revision, post, copy, assets, reason,
      Array.isArray(assessments) && assessments.find(p => p?.postKey === key),
      Array.isArray(issues) && issues.filter(i => i?.postKey === key)])
    return [{ runId: run.id, key, title: typeof post.title === "string" ? post.title : "პოსტი", kind,
      ...(reason === missingMedia ? { awaitingMedia: true } : {}),
      caption: typeof caption === "string" ? caption : "", due, reason, version, assetIds: assets.map(a => a.id) }]
  }).sort((a, b) => a.due.getTime() - b.due.getTime())
}
