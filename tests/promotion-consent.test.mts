import assert from "node:assert/strict"
import test from "node:test"
import {
  comparePromotionConsent as compare, type PromotionCheck, type PromotionConsent, type PromotionTerms,
} from "../src/blueprints/social/advertising/promotion-consent"

const now = Date.UTC(2026, 11, 24, 10)
const current: PromotionTerms = Object.freeze({
  workspaceId: "workspace-1", brandId: "brand-1", channel: "facebook", pageId: "page-1",
  adAccountId: "account-1", postId: "post-1", postRevision: "text-and-asset-1",
  promotionId: "promotion-1", promotionRevision: "draft-1", objective: "qualified_inquiry",
  audienceRevision: "audience-1", placementsRevision: "placements-1",
  destinationRevision: "url-1", billingRevision: "payer-and-terms-1", stopRuleRevision: "stop-1",
  timeZone: "Asia/Tbilisi", budgetKind: "lifetime", currency: "USD", budgetMinor: 3000,
  startsAtMs: now - 60_000, endsAtMs: now + 3 * 86_400_000,
})
const consent: PromotionConsent = Object.freeze({
  id: "approval-1", action: "launch_paid_promotion", state: "unused", approvedBy: "owner",
  approvedAtMs: now - 1000, expiresAtMs: now + 60_000, terms: Object.freeze({ ...current }),
})
const base: PromotionCheck = Object.freeze({
  trigger: "owner_click", actorId: "owner", ownerId: "owner", nowMs: now, current, consent,
})

test("the exact immutable terms match at the owner's click without consuming the grant", () => {
  assert.equal(compare(base), "matched")
  assert.equal(consent.state, "unused")
})

test("a recommendation, organic approval or other actor cannot supply consent", () => {
  assert.equal(compare({ ...base, consent: null }), "consent_required")
  for (const action of ["test", "approve_post", "publish", "create_audience", "resume"]) {
    assert.equal(compare({ ...base, consent: { ...consent, action } as PromotionConsent }), "consent_required")
  }
  for (const override of [{ trigger: "background" as const }, { ownerId: "new" }, { actorId: "editor" }]) {
    assert.equal(compare({ ...base, ...override }), "owner_required")
  }
  for (const override of [{ approvedBy: "other" }, { id: "" }, { state: "revoked" as const },
    { state: "consumed" as const }]) {
    assert.equal(compare({ ...base, consent: { ...consent, ...override } }), "consent_required")
  }
})

test("any single change invalidates the previous approval, including a lower cap", () => {
  for (const key of Object.keys(current) as (keyof PromotionTerms)[]) {
    const value = current[key]
    const changed = key === "currency" ? "EUR" : typeof value === "number" ? value + 1 : value + "-changed"
    const outcome = compare({ ...base, current: { ...current, [key]: changed } })
    assert.equal(outcome, ["budgetKind", "channel"].includes(key) ? "invalid_terms" : "terms_changed", key)
  }
  assert.equal(compare({ ...base, current: { ...current, budgetMinor: 2999 } }), "terms_changed")
})

test("even matching terms must be complete and have a finite whole lifetime budget and valid interval", () => {
  const invalid = [
    ...[0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].map(budgetMinor => ({ budgetMinor })),
    { currency: "usd" }, { budgetKind: "daily" }, { adAccountId: "" }, { audienceRevision: "  " },
    { additionalSpend: 5 }, { startsAtMs: NaN }, { endsAtMs: current.startsAtMs }, { endsAtMs: Infinity },
  ]
  for (const override of invalid) {
    const terms = { ...current, ...override } as PromotionTerms
    assert.equal(compare({ ...base, current: terms, consent: { ...consent, terms } }), "invalid_terms")
  }
  const incomplete: Partial<PromotionTerms> = { ...current, stopRuleRevision: "" }
  const missing = Object.fromEntries(Object.entries(incomplete).filter(([k]) => k !== "stopRuleRevision"))
  assert.equal(compare({ ...base, consent: { ...consent, terms: missing as PromotionTerms } }), "invalid_terms")
})

test("approval expiry and run end are exclusive and no future activation is queued", () => {
  for (const nowMs of [NaN, Infinity, 0, consent.approvedAtMs - 1, consent.expiresAtMs]) {
    assert.equal(compare({ ...base, nowMs }), "invalid_consent_time")
  }
  for (const override of [{ expiresAtMs: NaN }, { approvedAtMs: NaN }, { approvedAtMs: now + 1 }]) {
    assert.equal(compare({ ...base, consent: { ...consent, ...override } }), "invalid_consent_time")
  }
  for (const override of [{ startsAtMs: now + 1 }, { endsAtMs: now }]) {
    const terms = { ...current, ...override }
    assert.equal(compare({ ...base, current: terms, consent: { ...consent, terms } }), "outside_run")
  }
})
