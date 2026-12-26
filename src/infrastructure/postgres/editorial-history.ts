import type { Pool, PoolClient } from "pg"
import { visualUuid } from "../../application/visuals/input"

export type EditorialSnapshot = {
  body?: string
  visuals?: string[]
  observation?: string
  feedback?: string
  audience?: string
  inspection?: string
}

export type EditorialRevision = {
  id: string
  savedAt: Date
  kind: "content" | "week" | "strategy" | "reel_feedback" | "reel_inspection"
  period: string | null
  reelId: string | null
  concept: string | null
  before: EditorialSnapshot | null
  after: EditorialSnapshot
  reason: string | null
}

export const editorialPageSize = 40

/** No provider calls. The same paid workspace and private pilot gates apply on reads. */
export async function readEditorialHistory(db: Pool | PoolClient, owner: string, brand: string) {
  const pilot = process.env.UNDA_ACCESS_MODE === "closed-beta" && process.env.META_TRIAL_OWNER_ID === owner &&
    process.env.BILLING_MODE === "flitt-sandbox" && (process.env.SOCIAL_PUBLISHING_ENABLED ?? "false") === "false"
  const { rows } = await db.query<EditorialRevision>(`
    SELECT e.id::text,e.saved_at AS "savedAt",e.kind,e.period,e.reel_id AS "reelId",
      left(j.concept,180) AS concept,e.before_state AS "before",e.after_state AS "after",e.reason
    FROM editorial_revisions e
    JOIN brands b ON b.id=e.brand_id
    JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=e.owner_id
    JOIN auth_user u ON u.id=w.owner_user_id AND u."emailVerified"
    LEFT JOIN brand_profiles p ON p.brand_id=b.id
    LEFT JOIN reel_jobs j ON j.id=e.reel_id AND j.owner_id=e.owner_id AND j.brand_id=e.brand_id
    WHERE e.owner_id=$1 AND e.brand_id=$2 AND NOT coalesce(p.archived,false)
      AND EXISTS (SELECT 1 FROM billing_access a WHERE a.workspace_id=w.id AND a.state='approved'
        AND a.demo_expired_at IS NULL AND a.demo_refund_at IS NULL AND a.cycle_end>now())
      AND (e.reel_id IS NULL OR ($3 AND j.state='ready'))
    ORDER BY e.id DESC LIMIT $4`, [owner, brand, pilot, editorialPageSize + 1])
  const entries = rows.slice(0, editorialPageSize)
  const ids = [...new Set(entries.flatMap(r => [...(r.before?.visuals ?? []), ...(r.after.visuals ?? [])]).filter(visualUuid))]
  if (ids.length) {
    // Do not link a stale reference to an asset now belonging to another brand.
    const refs = await db.query<{id:string}>(`SELECT g.id::text FROM visual_generations g
      JOIN visual_assets a ON a.generation_id=g.id
      JOIN brands b ON b.id=g.brand_id AND b.workspace_id=g.workspace_id
      JOIN workspaces w ON w.id=b.workspace_id
      WHERE w.owner_user_id=$1 AND b.id=$2 AND g.status='succeeded' AND g.id=ANY($3::uuid[])`,[owner,brand,ids])
    const visible = new Set(refs.rows.map(r => r.id))
    for (const entry of entries) for (const side of [entry.before,entry.after]) {
      if (side?.visuals) side.visuals = side.visuals.filter(id => visible.has(id))
    }
  } else {
    for (const entry of entries) for (const side of [entry.before,entry.after]) {
      if (side?.visuals) side.visuals = []
    }
  }
  return {entries,hasOlder: rows.length > editorialPageSize}
}
