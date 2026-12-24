/**
 * Offline comparison for one manual promotion of an existing Facebook post.
 * Inputs are independent server records. Each revision identifies immutable terms,
 * including Meta expansion settings, destination and payment disclosures.
 * A match cannot authorize a provider call. The application must authenticate the
 * owner, verify live assets and atomically consume one grant for one operation.
 */
const identifiers = [
  "workspaceId", "brandId", "pageId", "adAccountId", "postId", "postRevision",
  "promotionId", "promotionRevision", "objective", "audienceRevision",
  "placementsRevision", "destinationRevision", "billingRevision", "stopRuleRevision",
  "timeZone",
] as const

export type PromotionTerms = Readonly<Record<typeof identifiers[number], string> & {
  channel: "facebook"
  budgetKind: "lifetime"
  currency: string
  budgetMinor: number
  startsAtMs: number
  endsAtMs: number
}>

export type PromotionConsent = Readonly<{
  id: string
  action: "launch_paid_promotion"
  state: "unused" | "revoked" | "consumed"
  approvedBy: string
  approvedAtMs: number
  expiresAtMs: number
  terms: PromotionTerms
}>

export type PromotionCheck = Readonly<{
  trigger: "owner_click" | "background"
  actorId: string
  ownerId: string
  nowMs: number
  current: PromotionTerms
  consent: PromotionConsent | null
}>

const keys = [...identifiers, "channel", "budgetKind", "currency", "budgetMinor",
  "startsAtMs", "endsAtMs"] as const

function present(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value
}

function instant(value: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000
}

function valid(terms: PromotionTerms) {
  return !!terms && typeof terms === "object" && !Array.isArray(terms)
    && Object.keys(terms).length === keys.length && keys.every(k => Object.hasOwn(terms, k))
    && identifiers.every(k => present(terms[k]))
    && terms.channel === "facebook" && terms.budgetKind === "lifetime"
    && typeof terms.currency === "string" && /^[A-Z]{3}$/.test(terms.currency)
    && Number.isSafeInteger(terms.budgetMinor) && terms.budgetMinor > 0
    && instant(terms.startsAtMs) && instant(terms.endsAtMs) && terms.startsAtMs < terms.endsAtMs
}

export function comparePromotionConsent(check: PromotionCheck) {
  const { actorId, ownerId, trigger, consent, current, nowMs } = check
  if (trigger !== "owner_click" || !present(ownerId) || actorId !== ownerId) return "owner_required"
  if (!consent || consent.action !== "launch_paid_promotion" || consent.state !== "unused"
    || !present(consent.id) || consent.approvedBy !== ownerId) return "consent_required"
  if (!instant(nowMs) || !instant(consent.approvedAtMs) || !instant(consent.expiresAtMs)
    || nowMs < consent.approvedAtMs || nowMs >= consent.expiresAtMs) return "invalid_consent_time"
  if (!valid(current) || !valid(consent.terms)) return "invalid_terms"
  if (keys.some(k => current[k] !== consent.terms[k])) return "terms_changed"
  // First pilot has no delayed activations. An expired run cannot be restarted.
  if (nowMs < current.startsAtMs || nowMs >= current.endsAtMs) return "outside_run"
  return "matched"
}
