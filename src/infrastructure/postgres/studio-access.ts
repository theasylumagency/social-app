import { AsyncLocalStorage } from "node:async_hooks"
import type { Pool, PoolClient } from "pg"
import { hasSubscription } from "./subscription-store"
import { currentWeeklyOperation } from "./weekly-operation-access"
import { currentWeek } from "../../application/dashboard/model"

/** Availability only. The studio still checks the paid owner, selected brand,
 * active strategy and completed order before creating a new draft. */
export function replanPilot(website:string,week:string) {
  if (process.env.UNDA_ACCESS_MODE!=="closed-beta" || week!==currentWeek()) return false
  try {
    const url=new URL(website)
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password &&
      ["rodo.ge","www.rodo.ge"].includes(url.hostname)
  } catch { return false }
}

// Set only by the authenticated cabinet endpoint and its own draft-only callback.
// The general workspace, publishing, media and automation paths retain their own gates.
type Grant = { id: string; token: string }
const scope = new AsyncLocalStorage<{ owner: string; brand: string; grant?: Grant }>()
export function withinFreeStudy<T>(owner:string, brand:string, grant:Grant, work:()=>Promise<T>){
  return scope.run({owner,brand,grant},work)
}
export const freeGrant=()=>scope.getStore()?.grant
// One leased study on an existing profile. No checkout, media, posting or account privileges.
const freeScope = `FROM free_studies f JOIN workspaces w ON w.id=f.workspace_id AND w.owner_user_id=f.owner_id
  JOIN auth_user u ON u.id=f.owner_id AND u."emailVerified"
  JOIN brands b ON b.id=f.brand_id AND b.workspace_id=w.id
  JOIN brand_profiles bp ON bp.brand_id=b.id AND NOT bp.archived
  WHERE f.status='running' AND f.lease_until>now() AND bp.website=f.input->>'website'
    AND bp.name=f.input->>'name' AND bp.notes=f.input->>'notes'`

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
  JOIN billing_access c ON c.workspace_id=w.id AND c.state='approved'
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
  if(active.grant) {
    if(active.owner!==owner || brand && brand!==active.brand || process.env.BILLING_MODE!=="flitt-sandbox") return false
    return !!(await db.query("SELECT 1 "+freeScope+" AND f.owner_id=$1 AND f.brand_id=$2 AND f.input#>>'{flow,id}'=$3 AND f.attempt_id=$4",
      [owner,active.brand,active.grant.id,active.grant.token])).rowCount
  }
  return active.owner === owner && (!brand || brand === active.brand) && !!await studioProfile(db, owner, active.brand)
}
// These three draft queries bind owner as $1, job as $2, token/version as $3.
export function draftOperation(owner: string) {
  const active = scope.getStore()
  if (!active) return { sql: currentWeeklyOperation, params: [] as string[] }
  if (active.owner !== owner || process.env.BILLING_MODE !== "flitt-sandbox") return { sql:"FALSE", params:[] }
  if(active.grant) return {sql: `r.brand_id=$4 AND r.id=$5::uuid
    AND EXISTS(SELECT 1 FROM social_strategies s WHERE s.id=r.id AND s.brand_id=r.brand_id
       AND s.owner_user_id=$1 AND s.status='proposed' AND s.id::text=r.payload#>>'{socialStrategy,id}')
    AND EXISTS(SELECT 1 ${freeScope} AND f.owner_id=$1 AND f.brand_id=r.brand_id AND f.attempt_id=$6
       AND f.input#>>'{flow,id}'=r.id::text)`,params:[active.brand,active.grant.id,active.grant.token]}
  return { sql: `r.brand_id=$4 AND r.week_start=date_trunc('week',now() AT TIME ZONE 'Asia/Tbilisi')::date
    AND EXISTS(SELECT 1 FROM social_strategies s WHERE s.id::text=r.payload#>>'{socialStrategy,id}'
       AND s.brand_id=r.brand_id AND s.status='approved')
    AND EXISTS(SELECT 1 ${eligible} AND w.owner_user_id=r.owner_user_id AND b.id=r.brand_id)`, params:[active.brand] }
}
