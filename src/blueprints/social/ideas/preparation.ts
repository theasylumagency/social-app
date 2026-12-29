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
function assignment(row: BankIdea, finding: Finding): Pick<PreparationTask, "owner" | "action"> {
  const claim = row.components.claims.find(c => c.id === finding.claimId)
  const owner = finding.reason === "production_check" || finding.reason === "asset_missing" ? "production"
    : ["stock", "budget", "client_approval"].includes(finding.reason) ? "brand"
    : claim && ["technical", "legal", "safety"].includes(claim.type) ? "specialist"
    : claim ? "brand" : "editor"
  const note = finding.note.trim()
  const fix = finding.fix?.trim()
  const check = owner === "specialist" ? "სთხოვეთ შესაბამის სპეციალისტს მტკიცების წყაროთი გადამოწმება" : "გადაამოწმეთ წყაროთი"
  const action = claim ? check + " ან ამოიღეთ დაუდასტურებელი მტკიცება — „" + claim.text + "“"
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
      const { owner, action } = assignment(row, f)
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
      const group = JSON.stringify([owner, f.reason, action, row.components.product, scope])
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
