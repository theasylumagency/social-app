import type { PostOutline, PostsPayload } from "../weekly-planning/posts"
import { plannableIdeas, validDay, type BankIdea, type Finding } from "./index"

export type PreparationTask = {
  id: string
  postKeys: string[]
  ideaIds: string[]
  owner: "brand" | "production" | "editor" | "specialist"
  action: string
  deadline: string
  fallback: string
  invalid: boolean
}

/** Only the reviewed fragment in the current exploration is a candidate. */
export function planningCandidates(payload: PostsPayload, at: string, brandId: string) {
  const creative = payload.creative
  if (!creative?.mode || !payload.ideaBank) return []
  const bank = payload.ideaBank
  const count = new Map<string, number>()
  for (const row of bank) count.set(row.key, (count.get(row.key) ?? 0) + 1)
  const directions = new Map(creative.directions.map(d => [d.key, d.coreThought]))
  if (directions.size !== creative.directions.length) return []
  return plannableIdeas(bank, at, brandId).filter(r =>
    count.get(r.key) === 1 && r.id === creative.id + "/" + r.key && directions.get(r.key) === r.raw)
}

export function ideaFamily(row: BankIdea, bank: readonly BankIdea[]): string {
  const seen = new Set<string>()
  let root = row
  while (root.parentId && !seen.has(root.id)) {
    seen.add(root.id)
    const prior = bank.find(r => r.id === root.parentId && r.brandId === row.brandId)
    if (!prior) return root.parentId
    root = prior
  }
  return root.id
}

export function validatePreparation(posts: PostOutline[], candidates: readonly BankIdea[], bank: readonly BankIdea[]) {
  const selected = new Map<string, string>()
  const errors: string[] = []
  for (const post of posts) {
    const row = candidates.find(r => r.key === post.creativeDirectionKey)
    if (row?.verdict.state !== "conditional" && post.preparationFallback != null)
      errors.push("Set preparationFallback to null for non-conditional choices.")
    if (!row) continue
    const family = ideaFamily(row, bank)
    if (selected.has(family) && selected.get(family) !== row.key)
      errors.push("Choose one version of a concept. The same version can be adapted for different channels.")
    selected.set(family, row.key)
    if (row.verdict.state === "conditional" && !post.preparationFallback?.trim())
      errors.push("Provide a concrete preparationFallback for the provisional post.")
  }
  return errors
}

const defer = "გადავდოთ გამოქვეყნება და ხელახლა განვიხილოთ იდეა."
type Assignment = Pick<PreparationTask, "owner" | "action">

// Keep the saved owner copy separate from private finding notes, claim text
// and proof references. A question must also explain why the answer matters.
const unsafe = /[\p{Cc}\p{Cf}<>@{}\[\]#*~`]|https?:|www\.|(?:\d[\s().+-]*){8}|პაროლ|წვდომის კოდ|password|bearer|api[_-]?key|token|evidenceRef|claim-\d|web-[a-f\d]{6}|\b[cpdgaf]\d+\b/iu
// Neither half can consist entirely of a request for "this information"
// and boilerplate about checking or preparing a post.
const generic = /^(?:გთხოვ|შეგიძლი|შეიძლება|რომ|როგორ|რადგან|რათა|უნდა|არის|იყოს|ამის|ჩვენ|თქვენ|შენი|მოცემულ|აღნიშნულ|მეტი|დამატებით|საჭირო|სწორ|უფრო|კარგ|კონკრეტულ|მნიშვნელოვან|აუცილებელ|ინფორმაცი|დეტალ|მონაცემ|წყარო|ფაქტ|პასუხ|პოსტ|ტექსტ|მასალ|კონტენტ|ჩანაფიქრ)|დასტურ|ზუსტ|ზიარ|მოწმ|მზად|გვჭირდ|დაგვეხმარ|დაგვჭირდ|გვეხმარ|დავწერ|შევადგ/iu
export function validOwnerQuestion(value: unknown): value is string {
  if (typeof value !== "string" || unsafe.test(value)) return false
  const parts = /^([^?]{4,190})\? ([^?]{6,210})\.$/u.exec(value)
  return !!parts && [parts[1]!,parts[2]!].every(s => s === s.trim() && /[ა-ჰ]{3}/u.test(s) &&
    s.match(/[\p{L}\p{N}]{3,}/gu)?.some(word => !generic.test(word)))
}

/** The review can change the responsible person, never establish proof.
 * Verified claims must pass the separate idea-bank evidence checks. */
export function reviewedAssignment(payload: PostsPayload, row: BankIdea, finding: Finding): Assignment | undefined {
  const facts = payload.outlineFacts
  if (!facts || finding.reason !== "unverified_claim") return
  const claim = row.components.claims.find(c => c.id === finding.claimId)
  if (!claim || ["technical","legal","safety"].includes(claim.type)) return
  const matches = facts.version === 1 && Array.isArray(facts.decisions) ? facts.decisions.filter(d =>
    d.key === row.key && d.ideaId === row.id && d.claimId === claim.id) : []
  const decision = matches.length === 1 && matches[0]?.text === claim.text ? matches[0] : undefined
  if (claim.verification === "unverified" && decision?.disposition === "ask" && validOwnerQuestion(decision.question))
    return {owner:"brand",action:decision.question}
  const gap = decision?.advice === "scope" ? "წყარო მხოლოდ ნაწილის თქმის საშუალებას გვაძლევს."
    : decision?.advice === "conflicting" ? "წყაროებში განსხვავებული ცნობებია."
    : decision?.advice === "fictional" ? "ეს სცენა შეიძლება გამოგონილი იყოს."
    : decision?.advice === "incidental" || decision?.disposition === "omit" ? "რედაქტორის აზრით, ამბავი ამ დეტალის გარეშეც შეიძლება გამოვიდეს."
    : decision?.advice === "clarify" ? "დამკვეთისთვის განკუთვნილ კითხვას დაზუსტება სჭირდება."
    : decision?.advice === "specialist" ? "დაგვეხმარება დარგის სპეციალისტი."
    : "ამ ფორმულირებისთვის საკმარისი წყარო ჯერ არ ჩანს."
  const action = gap + " ავტორი წყვეტს, მოიძიოს წყარო, მიმართოს კოლეგას თუ სხვაგვარად გადმოსცეს იდეა. დაუდასტურებელი რჩება — „" + claim.text + "“"
  return {owner:"editor",action}
}

function assignment(row: BankIdea, finding: Finding, payload?: PostsPayload): Assignment {
  const claim = row.components.claims.find(c => c.id === finding.claimId)
  const reviewed = payload && reviewedAssignment(payload,row,finding)
  if (reviewed) return reviewed
  const owner = finding.reason === "production_check" || finding.reason === "asset_missing" ? "production"
    : ["stock", "budget", "client_approval"].includes(finding.reason) ? "brand"
    : claim && ["technical", "legal", "safety"].includes(claim.type) ? "specialist"
    : payload?.studioReview && claim?.type === "other" ? "editor"
    : claim ? "brand" : "editor"
  const note = finding.note.trim()
  const fix = finding.fix?.trim()
  const check = owner === "specialist" ? "ფაქტად გამოსაყენებლად საჭიროა სპეციალისტის დასკვნა." : "ფაქტად გამოსაყენებლად საჭიროა წყარო."
  const action = claim ? check + " ავტორი თავად ირჩევს, როგორ განავითაროს ჩანაფიქრი. გასარკვევია — „" + claim.text + "“"
    : fix && fix !== note ? note + " " + fix : note || fix || "გადაამოწმეთ იდეის გამოყენების პირობები."
  return { owner, action }
}

export function planningConditions(row: BankIdea) {
  return row.verdict.findings.map(f => ({ reason: f.reason, ...assignment(row, f) }))
}

// Use the saved Tbilisi planning date, never the date the screen is opened.
// A retained post may predate a replan, so its day is still the upper bound.
export function preparationDeadline(deadline: string, week: string, dayOffset: number, plannedOn?: string) {
  if (!plannedOn || !validDay(plannedOn) || plannedOn <= deadline || !validDay(week) ||
      !Number.isInteger(dayOffset) || dayOffset < 0 || dayOffset > 6) return deadline
  const postDay = new Date(Date.parse(week) + dayOffset * 86400000).toISOString().slice(0, 10)
  return plannedOn < postDay ? plannedOn : postDay
}

/**
 * Recompute on read, edit and approval. Copy, asset or version changes invalidate
 * saved evidence in the server revision check. No proof is created by selection.
 */
export function preparationTasks(payload: PostsPayload, week: string, brandId: string, at: string, plannedOn?: string): PreparationTask[] {
  const creative = payload.creative
  if (!payload.outline || (creative && !creative.mode && !payload.ideaBank)) return []
  const candidates = planningCandidates(payload, at, brandId)
  const groups = new Map<string, PreparationTask>()
  const families = new Map<string, string>()
  payload.outline.posts.forEach((post, i) => {
    if (post.creativeDirectionKey == null && creative?.mode !== "directed") return
    const postKey = "p" + (i + 1)
    const row = candidates.find(r => r.key === post.creativeDirectionKey)
    const direction = creative?.directions.find(d => d.key === post.creativeDirectionKey)
    const family = row && ideaFamily(row, payload.ideaBank!)
    const known = family && families.get(family)
    const dayValid = validDay(week) && Number.isInteger(post.dayOffset) && post.dayOffset >= 0 && post.dayOffset <= 6
    const day = dayValid ? new Date(Date.parse(week) + post.dayOffset * 86400000).toISOString().slice(0, 10) : week
    const job = direction?.commission
    const wrongJob = creative?.mode === "directed" && (!job || known || post.directionKey !== job.directionKey ||
      post.channels.length !== 1 || post.channels[0]?.channel !== job.channel || post.consideration?.boost?.signal !== job.signal ||
      (job.purpose !== "sale" && post.consideration?.purchaseStep !== null))
    if (wrongJob || !row || !family || !direction || !dayValid || (known && known !== row.key) ||
        post.channels.some(c => !direction.platforms.includes(c.channel))) {
      groups.set(postKey, {
        id: postKey + "-0", postKeys: [postKey], ideaIds: [], owner: "editor", invalid: true, deadline: day,
        action: "იდეის დამოწმება ვერ მოხერხდა. საჭიროა ახალი შეფასება.", fallback: defer,
      })
      return
    }
    families.set(family, row.key)
    const deadline = new Date(Date.parse(day) - (post.dayOffset ? 86400000 : 0)).toISOString().slice(0, 10)
    const fallback = post.preparationFallback?.trim() || defer
    row.verdict.findings.forEach((f, n) => {
      const { owner, action } = assignment(row, f, payload)
      // Share only identical and equally scoped work. Per-asset checks and
      // delegations must remain tied to the individual execution.
      const claim = row.components.claims.find(c => c.id === f.claimId)
      // Directed reviewers do not label products. Only an explicit, unambiguous
      // catalogue code in an identical technical question can supply that missing
      // scope. Sharing the task never transfers a source, permission or approval.
      const specific = !row.components.product && creative?.mode === "directed" &&
        f.reason === "unverified_claim" && claim?.type === "technical" && claim.kind === "explicit"
        ? technicalSubject(claim.text,creative.input.prices?.items) : null
      const shareable = f.reason === "unverified_claim" && !!claim && (!!row.components.product?.trim() || !!specific)
      const scope = shareable ? [day, claim.type, claim.kind, claim.evidenceRef, row.components.audience, row.components.moment,
        ...(specific ? [specific,post.directionKey] : [])] : [postKey, n]
      // A reviewed owner question deliberately doesn't quote the claim. Its
      // wording alone cannot merge otherwise distinct evidence obligations.
      const group = JSON.stringify([owner, f.reason, action, claim?.text, row.components.product, scope])
      const due = row.verdict.unlock[n]?.deadline
      const date = preparationDeadline(due && validDay(due) && due < deadline ? due : deadline, week, post.dayOffset, plannedOn)
      const existing = groups.get(group)
      if (existing) {
        if (!existing.postKeys.includes(postKey)) existing.postKeys.push(postKey)
        if (!existing.ideaIds.includes(row.id)) existing.ideaIds.push(row.id)
        if (date < existing.deadline) existing.deadline = date
        if (existing.fallback !== fallback) existing.fallback = defer
      } else groups.set(group, {
        id: postKey + "-" + (n + 1), postKeys: [postKey], ideaIds: [row.id], owner, action,
        deadline: date, fallback, invalid: false,
      })
    })
  })
  return [...groups.values()]
}

// A partial code, number alone or more than one model is insufficient.
// The working set is local to this brand, week and frozen plan revision.
function technicalSubject(text: string, items: readonly {sku?:string; name:string}[] = []) {
  const tokens = new Set(text.match(/[\p{L}\p{N}_\/-]+/gu))
  const matches = items.filter(({sku}) => sku && sku.length >= 4 && /[a-z]/i.test(sku) && /\d/.test(sku) && tokens.has(sku))
  const item = matches[0]
  return item && matches.every(x => x.sku === item.sku && x.name === item.name) ? [item.sku,item.name] : null
}
