import type { Pool } from "pg"
import { SUBSCRIPTION_PLANS } from "../../application/subscriptions/policy"
import type { Membership } from "./orders"
import type { OfferView } from "./offers"

// Navigation hint only. A query string or a saved ID is never proof of payment.
export const STUDIO_RECEIPT_COOKIE = "__Secure-unda-study-return"
const uuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s)
type Receipt = {
  brand: string
  workspace: string
  plan: keyof typeof SUBSCRIPTION_PLANS
  amount: number
  start: Date
  end: Date
}

// Both the bank return and the cabinet read this projection independently.
// Only an initial purchase can resume the owner's one completed free study.
// Extra seats on the initial order belong to that order, unlike a later upgrade.
async function verified(pool: Pool, owner: string, payment: string, offer: string) {
  if (!owner || !uuid(payment) || !uuid(offer)) return null
  try {
    const { rows } = await pool.query<Receipt>(`
      SELECT b.id AS brand, w.id AS workspace, o.plan, o.amount,
        c.cycle_start AS "start", c.cycle_end AS "end"
      FROM offer_payments p JOIN personal_offers o ON o.id=p.offer_id
      JOIN workspaces w ON w.id=o.workspace_id
      JOIN auth_user u ON u.id=w.owner_user_id AND u."emailVerified" AND lower(u.email)=o.claimed_email
      JOIN billing_access c ON c.workspace_id=w.id AND c.id='offer-'||o.id AND c.merchant_id='bog'
      JOIN free_studies s ON s.owner_id=u.id AND s.workspace_id=w.id
      JOIN brands b ON b.id=s.brand_id AND b.workspace_id=w.id
      JOIN brand_profiles profile ON profile.brand_id=b.id AND NOT profile.archived
      WHERE p.id=$1 AND u.id=$2 AND o.id=$3 AND o.created_by=u.id
        AND s.status='ready' AND s.completed_at<=o.created_at
        AND p.state='approved' AND p.checked_at IS NOT NULL AND p.refund_sent_at IS NULL
        AND o.catalog_amount IS NOT NULL AND o.amount>0 AND o.parent_plan_id IS NULL
        AND o.status='active' AND o.refund_requested_at IS NULL AND o.refunded_at IS NULL
        AND c.state='approved' AND c.access_plan=o.plan AND c.amount=o.amount
        AND c.cycle_start BETWEEN now()-interval '10 minutes' AND now() AND c.cycle_end>now()
        AND NOT EXISTS (SELECT 1 FROM brands other JOIN workspaces ws ON ws.id=other.workspace_id
          LEFT JOIN brand_profiles bp ON bp.brand_id=other.id
          WHERE ws.owner_user_id=u.id AND other.id<>b.id AND NOT coalesce(bp.archived,false))
        AND NOT EXISTS (SELECT 1 FROM personal_offers earlier WHERE earlier.workspace_id=w.id
          AND earlier.id<>o.id AND earlier.starts_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM sandbox_checkouts earlier WHERE earlier.workspace_id=w.id
          AND (earlier.state='approved' OR earlier.cycle_start IS NOT NULL))
      LIMIT 2`, [payment, owner, offer])
    const row = rows.length === 1 ? rows[0] : null
    if (!row?.brand || !row.workspace || !Object.hasOwn(SUBSCRIPTION_PLANS, row.plan) ||
        !Number.isSafeInteger(row.amount) || row.amount <= 0 ||
        !(row.start instanceof Date && row.end instanceof Date && +row.start < +row.end)) return null
    return row
  } catch {
    // If the optional redirect cannot be established, retain normal billing UI.
    return null
  }
}

export async function studioReturnCookie(pool: Pool, owner: string, payment: string, offer: OfferView) {
  if (!offer.catalog || offer.status !== "active") return null
  const row = await verified(pool, owner, payment, offer.id)
  if (!row || offer.plan !== row.plan || offer.amount !== row.amount) return null
  return STUDIO_RECEIPT_COOKIE + "=" + payment + "; Path=/cabinet; Max-Age=600; HttpOnly; Secure; SameSite=Lax"
}

export async function studioReceipt(pool: Pool, owner: string, brand: string, current: Membership, cookie?: string) {
  if (!cookie || current.merchant_id !== "bog" || current.state !== "approved" ||
      current.refund_requested_at || current.demo_refund_at || current.demo_expired_at ||
      current.renewal_of || current.replaces || !current.id.startsWith("offer-")) return null
  const row = await verified(pool, owner, cookie, current.id.slice(6))
  if (!row || row.brand !== brand || row.workspace !== current.workspace_id || row.plan !== current.access_plan ||
      row.amount !== current.amount || +row.start !== +current.cycle_start || +row.end !== +current.cycle_end) return null
  const date = new Intl.DateTimeFormat("ka-GE", {timeZone:"Asia/Tbilisi", day:"numeric", month:"long", year:"numeric"})
  const paid = (row.amount / 100).toFixed(2).replace(".", ",")
  return `გადახდილია ${paid} ₾ · ${SUBSCRIPTION_PLANS[row.plan].name} · ${date.format(row.start)} — ${date.format(row.end)}`
}
