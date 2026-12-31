import { COMPONENTS, IDEA_CHECKS, isHard, validateIdeaReviews, validDay, type Claim, type Component, type Finding, type IdeaReview, type Reason } from "./review"
export { COMPONENTS, IDEA_CHECKS, IDEA_REVIEW_PROMPT, IDEA_REVIEW_SCHEMA, isHard, validDay, validateIdeaReviews, type Claim, type Component, type Finding, type IdeaCheck, type IdeaReview, type IdeaReviews, type Reason } from "./review"

export type TransformOp = "shift_moment" | "widen_frame" | "swap_claim" | "invert_constraint" | "swap_audience" | "swap_product" | "add_safeguard" | "adapt" | "reframe"
export type ClaimEvidence = {
  ref: string
  brandId: string
  type: Claim["type"]
  text: string
  source: string
  verifiedAt: string
  validUntil: string
  result: "verified" | "false"
}
type ReviewedClaim = Claim & { id: string; evidence: ClaimEvidence | null; verification: "unverified" | "verified" | "false" }
type Condition = {
  type: "date_window" | "fact_verified" | "stock" | "budget" | "asset_ready" | "client_approval" | "review"
  ref: string
  check: "auto" | "human"
  deadline: string | null
  onExpire: "transform" | "notify" | "archive"
  expireOp?: TransformOp
}
export type BankIdea = Omit<IdeaReview, "components" | "findings"> & {
  id: string
  brandId: string
  raw: string
  version: number
  parentId: string | null
  inspiredBy: string | null
  origin: { op: "new" | "recheck" | TransformOp; by: string; at: string }
  changed: Component[]
  components: Omit<IdeaReview["components"], "claims"> & { claims: ReviewedClaim[] }
  archivedAt: string | null
  recall?: "review" | "transform"
  verdict: {
    state: "approved" | "in_review" | "conditional" | "blocked"
    findings: Finding[]
    ignored: Finding[]
    missing: string[]
    unlock: Condition[]
    salvage: Component[]
    suggestedOps: TransformOp[]
  }
}
type Direction = { key: string; coreThought: string; prior?: BankIdea; op?: TransformOp; inspiredBy?: BankIdea }
export type IdeaQueue = { pending: Direction[]; reviewed: BankIdea[]; transform?: BankIdea[]; adapted: boolean }
type BankInput = {
  brandId: string
  explorationId: string
  at: string
  directions: readonly Direction[]
  reviews: readonly IdeaReview[]
  by?: string
  evidence?: readonly ClaimEvidence[]
  clientApprovalRequired?: boolean
}

const instant = (at: string) =>
  typeof at === "string" && validDay(at.slice(0, 10)) && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(at) && Number.isFinite(Date.parse(at))
const date = (at: string) => {
  if (!instant(at)) throw Error("Expected ISO timestamp with timezone")
  return Date.parse(at)
}
const isCurrent = (proof: ClaimEvidence, at: string) =>
  !!proof.source.trim() && instant(proof.verifiedAt) && instant(proof.validUntil) &&
  Date.parse(proof.verifiedAt) <= date(at) && date(at) < Date.parse(proof.validUntil)

function verifyClaims(input: BankInput, direction: Direction, review: IdeaReview, changed: Component[]): ReviewedClaim[] {
  const prev = direction.prior ?? direction.inspiredBy
  // Old proof cannot silently travel to a new SKU, audience, visual or other execution.
  const modified = !!prev && (direction.coreThought !== prev.raw || changed.some(k => k !== "measurement"))
  return review.components.claims.map((claim, i) => {
    const candidates = (input.evidence ?? []).filter(p => claim.evidenceRef && p.ref === claim.evidenceRef &&
      p.brandId === input.brandId && claim.text === p.text && claim.type === p.type && isCurrent(p, input.at))
    const proof = candidates.length === 1 ? candidates[0] : null
    const stale = modified && prev?.components.claims.some(c => c.evidence?.ref === proof?.ref)
    const evidence = proof && !stale ? structuredClone(proof) : null
    return { ...claim, id: "claim-" + (i + 1), evidence, verification: evidence?.result ?? "unverified" }
  })
}

const conditionType: Partial<Record<Reason, Condition["type"]>> = {
  unverified_claim: "fact_verified", timing: "date_window", stock: "stock", budget: "budget",
  asset_missing: "asset_ready", client_approval: "client_approval",
}
const operations: Partial<Record<Reason, TransformOp[]>> = {
  production_check: ["adapt", "add_safeguard"],
  timing: ["shift_moment", "widen_frame"], stock: ["swap_product"], false_claim: ["swap_claim", "reframe"],
  unverified_claim: ["swap_claim", "invert_constraint"], sensitive_moment: ["shift_moment", "reframe"],
  safety_normalised: ["add_safeguard"], offensive: ["reframe"], privacy: ["reframe"],
}
function verdict(review: IdeaReview, claims: ReviewedClaim[], approvalRequired: boolean): BankIdea["verdict"] {
  const { checks, strategy, components, revisitOn } = review
  const findings = review.findings.filter(f => f.reason !== "client_approval" || approvalRequired)
  const ignored = review.findings.filter(f => f.reason === "client_approval" && !approvalRequired)
  const missing = IDEA_CHECKS.filter(c => !checks.includes(c))
  if (approvalRequired && !findings.some(f => f.reason === "client_approval")) {
    findings.push({ reason: "client_approval", component: "frame", note: "დელეგირების წესით საჭიროა კლიენტის თანხმობა.", fix: null })
  }
  if (strategy.priority === "use" && !components.measurement && !findings.some(f => f.reason === "measurement_gap")) {
    findings.push({ reason: "measurement_gap", component: "measurement", note: "დასაზუსტებელია იდეის ან კამპანიის შედეგის შეფასების გზა.", fix: null })
  }
  for (const claim of claims) {
    if (claim.verification === "verified") continue
    findings.push({ component: "claims", reason: claim.verification === "false" ? "false_claim" : "unverified_claim",
      claimId: claim.id, note: claim.text, fix: null })
  }
  const blocked = findings.some(f => isHard(f.reason))
  const state = blocked ? "blocked" : missing.length ? "in_review" : findings.length ? "conditional" : "approved"
  const unlock = findings.filter(f => !isHard(f.reason)).map((f): Condition => {
    const type = conditionType[f.reason] ?? "review"
    const op = operations[f.reason]?.[0]
    return {
      type, ref: f.claimId ?? f.reason, check: type === "date_window" || type === "stock" ? "auto" : "human",
      deadline: revisitOn, onExpire: op ? "transform" : "notify", ...(op ? { expireOp: op } : {}),
    }
  })
  const salvage = COMPONENTS.filter(c => !findings.some(f => f.component === c) &&
    (c === "claims" ? !!claims.length : components[c] !== null))
  const suggestedOps = [...new Set(findings.flatMap(f => operations[f.reason] ?? []))]
  return { state, findings, ignored, missing, unlock, salvage, suggestedOps }
}

/** A bank entry is a versioned private interpretation. Its verdict is never publication permission. */
export function buildIdeaBank(input: BankInput): BankIdea[] {
  date(input.at)
  if (!input.brandId.trim() || !input.explorationId.trim()) throw Error("Missing idea identity")
  const errors = validateIdeaReviews({ reviews: input.reviews }, input.directions.map(d => d.key))
  if (errors.length) throw Error(errors.join(", "))
  const byKey = new Map(input.reviews.map(r => [r.key, structuredClone(r)]))
  return input.directions.map(direction => {
    const { key, coreThought, prior, inspiredBy } = direction
    const ancestor = prior ?? inspiredBy
    const id = input.explorationId + "/" + key
    if (!coreThought.trim() || (prior && inspiredBy)) throw Error("Invalid raw idea or lineage")
    if (ancestor && (ancestor.brandId !== input.brandId || ancestor.id === id || date(ancestor.origin.at) > date(input.at))) throw Error("Invalid ancestor")
    const review = byKey.get(key)!
    if (review.components.measurement === null) review.measurementScope = null
    if (review.components.insight === null) review.insightBasis = null
    const changed = ancestor ? COMPONENTS.filter(c => {
      if (c !== "claims") return ancestor.components[c] !== review.components[c]
      const previous = ancestor.components.claims
      return previous.length !== review.components.claims.length || review.components.claims.some((claim, i) => {
        const old = previous[i]!
        return old.text !== claim.text || old.kind !== claim.kind || old.type !== claim.type || old.evidenceRef !== claim.evidenceRef
      })
    }) : []
    const claims = verifyClaims(input, direction, review, changed)
    const op = ancestor ? direction.op ?? (ancestor.raw === coreThought ? "recheck" : "adapt") : "new"
    return {
      id, key, brandId: input.brandId, raw: coreThought, version: (prior?.version ?? 0) + 1,
      parentId: prior?.id ?? null, inspiredBy: inspiredBy?.id ?? null, archivedAt: null,
      origin: { op, by: input.by ?? "editor", at: input.at }, changed,
      components: { ...review.components, claims }, insightBasis: review.insightBasis, measurementScope: review.measurementScope,
      strategy: review.strategy, signals: review.signals, revisitOn: review.revisitOn, checks: review.checks,
      verdict: verdict(review, claims, input.clientApprovalRequired === true),
    }
  })
}

function latest(bank: readonly BankIdea[]) {
  const replaced = new Set(bank.flatMap(i => i.parentId ? [i.brandId + "/" + i.parentId] : []))
  return bank.filter(i => !i.archivedAt && !replaced.has(i.brandId + "/" + i.id))
}
const expired = (idea: BankIdea, at: string) =>
  idea.components.claims.some(c => c.evidence !== null && !isCurrent(c.evidence, at))

/** Strict cleared-only projection remains separate from provisional planning. */
export function usableIdeas(bank: readonly BankIdea[], at: string): BankIdea[] {
  const now = date(at)
  return latest(bank).filter(i => !i.recall && date(i.origin.at) <= now && i.strategy.priority === "use" &&
    i.verdict.state === "approved" && IDEA_CHECKS.every(c => i.checks.includes(c)) &&
    !i.verdict.findings.length && i.components.claims.every(c => c.verification === "verified" && c.evidence && isCurrent(c.evidence, at)))
}

/**
 * A changed rendition competes with its source. A recheck of the same material
 * supersedes the earlier judgment. Only the owning run supplies brandId.
 */
export function plannableIdeas(bank: readonly BankIdea[], at: string, brandId: string): BankIdea[] {
  const now = date(at)
  if (!brandId) return []
  const superseded = new Set(bank.filter(i => i.brandId === brandId && i.origin.op === "recheck").map(i => i.parentId))
  return bank.filter(i => {
    if (i.brandId !== brandId || i.archivedAt || i.recall || superseded.has(i.id) ||
        !instant(i.origin.at) || date(i.origin.at) > now || i.strategy.priority !== "use") return false
    const { state, findings, missing } = i.verdict
    if (state !== "approved" && state !== "conditional") return false
    if ((state === "conditional") !== (findings.length > 0) || findings.some(f => isHard(f.reason)) ||
        missing.length || !IDEA_CHECKS.every(c => i.checks.includes(c))) return false
    return i.components.claims.every(c => {
      if (c.verification === "unverified")
        return !c.evidence && findings.some(f => f.reason === "unverified_claim" && f.claimId === c.id)
      const proof = c.evidence
      return c.verification === "verified" && proof && proof.result === "verified" && proof.brandId === brandId &&
        !!c.evidenceRef && c.evidenceRef === proof.ref && c.type === proof.type && c.text === proof.text && isCurrent(proof, at)
    })
  })
}

type Retrieval = {
  brandId: string
  at: string
  signals?: readonly string[]
  usedIds?: readonly string[]
  timeZone?: string
}
const normalized = (s: string) => s.normalize("NFC").trim().toLowerCase()
export function bankAction(idea: BankIdea, query: Retrieval): "wait" | "review" | "transform" | "notify" | "archive" {
  if (idea.archivedAt || idea.brandId !== query.brandId || date(idea.origin.at) >= date(query.at) ||
      query.usedIds?.includes(idea.id)) return "wait"
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: query.timeZone ?? "Asia/Tbilisi" }).format(new Date(query.at))
  const triggers = new Set(query.signals?.map(normalized).filter(Boolean))
  const due = !!idea.revisitOn && idea.revisitOn <= today
  const matches = idea.signals.some(s => triggers.has(normalized(s)))
  if (idea.verdict.state === "blocked") return (due || matches) ? "transform" : "wait"
  const unmet = idea.verdict.unlock.filter(c => !triggers.has(normalized(c.ref)))
  const elapsed = unmet.find(c => c.deadline && c.deadline <= today)
  if (elapsed) return elapsed.onExpire
  if (expired(idea, query.at) || idea.verdict.state === "in_review") return "review"
  if (idea.verdict.unlock.length && unmet.length === 0) return "review"
  if (due || matches) return "review"
  if (!idea.revisitOn && idea.strategy.priority !== "pass" && !idea.verdict.unlock.length) return "review"
  return "wait"
}

/** Signals schedule another independent review. They never confirm facts or mutate the old verdict. */
export function retrieveIdeas(bank: readonly BankIdea[], query: Retrieval): BankIdea[] {
  return latest(bank).flatMap((idea): BankIdea[] => {
    const recall = bankAction(idea, query)
    return recall === "review" || recall === "transform" ? [{ ...structuredClone(idea), recall }] : []
  })
}

export function archiveIdea(idea: BankIdea, at: string): BankIdea {
  if (date(at) < date(idea.origin.at)) throw Error("Cannot archive a future idea")
  return { ...idea, archivedAt: idea.archivedAt ?? at }
}

/** Attach only scoped, current proof. Rebuild the derived conditions without
 * changing the idea, its lineage or any independent review finding. */
export function substantiateIdea(row:BankIdea, at:string, proofs:ReadonlyMap<string,ClaimEvidence>):BankIdea {
  if (!proofs.size) return row
  const claims = row.components.claims.map(c => {
    const proof = proofs.get(c.id)
    if (!proof || c.verification !== "unverified" || c.type !== "other" || !proof.ref ||
        proof.result !== "verified" || proof.brandId !== row.brandId || proof.type !== c.type ||
        proof.text !== c.text || !isCurrent(proof,at)) return c
    return {...c, evidenceRef:proof.ref, evidence:{...proof}, verification:"verified" as const}
  })
  const components = {...row.components,claims}
  const findings = row.verdict.findings.filter(f => !(f.reason==="unverified_claim" &&
    claims.some(c=>c.id===f.claimId)))
  const updated = verdict({...row, components, findings},claims,findings.some(f=>f.reason==="client_approval"))
  return {...row,components,verdict:{...updated,ignored:row.verdict.ignored}}
}
