import { AsyncLocalStorage } from "node:async_hooks"
import type { Pool, PoolClient } from "pg"
import { hasSubscription } from "./subscription-store"
import { currentWeeklyOperation } from "./weekly-operation-access"

// Set only by the authenticated cabinet endpoint and its own draft-only callback.
// The general workspace, publishing, media and automation paths retain their own gates.
const scope = new AsyncLocalStorage<{ owner: string; brand: string }>()
export function withinStudio<T>(owner: string, brand: string, work: () => Promise<T>) {
  return scope.run({ owner, brand }, work)
}
export function studioBrand() { return scope.getStore()?.brand }
export function studioEnabled() {
  return !!process.env.OPENAI_API_KEY?.trim() && process.env.SOCIAL_STUDIO_ENABLED !== "false"
}
const eligible = `FROM brands b JOIN workspaces w ON w.id=b.workspace_id
  JOIN auth_user u ON u.id=w.owner_user_id AND u."emailVerified"=true
  LEFT JOIN brand_profiles bp ON bp.brand_id=b.id
  JOIN sandbox_checkouts c ON c.workspace_id=w.id AND c.state='approved'
    AND c.demo_expired_at IS NULL AND c.demo_refund_at IS NULL AND c.cycle_end>now()
  WHERE NOT coalesce(bp.archived,false)`
export async function studioProfile(db: Pool | PoolClient, owner: string, brand: string) {
  if (process.env.BILLING_MODE !== "flitt-sandbox") return null
  const result = await db.query<{ name:string; website:string; notes:string }>(
    "SELECT coalesce(bp.name,'') name,coalesce(bp.website,'') website,coalesce(bp.notes,'') notes " +
    eligible + " AND w.owner_user_id=$1 AND b.id=$2 LIMIT 1", [owner, brand])
  return result.rows[0] ?? null
}
export async function hasDraftSubscription(db: Pool | PoolClient, owner: string, brand?: string) {
  const active = scope.getStore()
  if (!active) return hasSubscription(db, owner)
  return active.owner === owner && (!brand || brand === active.brand) && !!await studioProfile(db, owner, active.brand)
}
// These three draft queries bind owner as $1, job as $2, token/version as $3.
export function draftOperation(owner: string) {
  const active = scope.getStore()
  if (!active) return { sql: currentWeeklyOperation, params: [] as string[] }
  if (active.owner !== owner || process.env.BILLING_MODE !== "flitt-sandbox") return { sql:"FALSE", params:[] }
  return { sql: `r.brand_id=$4 AND r.week_start=date_trunc('week',now() AT TIME ZONE 'Asia/Tbilisi')::date
    AND EXISTS(SELECT 1 FROM social_strategies s WHERE s.id::text=r.payload#>>'{socialStrategy,id}'
       AND s.brand_id=r.brand_id AND s.status='approved')
    AND EXISTS(SELECT 1 ${eligible} AND w.owner_user_id=r.owner_user_id AND b.id=r.brand_id)`, params:[active.brand] }
}
