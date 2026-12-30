import { workspaceReserve } from "./illustration-reserve-store"
import { videoAllowed } from "../../application/illustration-reserve"
import type { Pool, PoolClient } from "pg"
import { VIDEO_10S_CREDITS } from "../../application/subscriptions/catalog.mjs"
import { lockedVisualWallet } from "./visual-credit-store"
import { studioMovieCredits } from "./order-record"

export type VideoBudget = {
  availableCredits: number
  includedCredits: number
  purchasedCredits: number
  periodEnd: string
  /** True only for an already covered next month, e.g. within a paid year. */
  continues: boolean
  quota: number
  reserve: Awaited<ReturnType<typeof workspaceReserve>>
}

// Every brand shares its workspace wallet. Serialize sync, images and video
// admission on the same row, even when two workers see the same balance.
async function lockBrandWorkspace(db: PoolClient, owner: string, brand: string) {
  const result = await db.query<{id: string}>(`SELECT w.id
    FROM brands b JOIN workspaces w ON w.id=b.workspace_id
    JOIN auth_user u ON u.id=w.owner_user_id AND u."emailVerified"
    LEFT JOIN brand_profiles p ON p.brand_id=b.id
    WHERE b.id=$1 AND w.owner_user_id=$2 AND NOT coalesce(p.archived,false)
    FOR UPDATE OF w`, [brand, owner])
  return result.rows[0] ? { userId: owner, workspaceId: result.rows[0].id } : null
}

async function lockedBudget(db: PoolClient, owner: string, brand: string): Promise<VideoBudget | null> {
  const access = await lockBrandWorkspace(db, owner, brand)
  if (!access) return null
  const { period, availableCredits, includedCredits, purchasedCredits } = await lockedVisualWallet(db, access)
  if (!period) return null
  return { reserve:await workspaceReserve(db,access.workspaceId,period.end), availableCredits, includedCredits, purchasedCredits, periodEnd: period.end.toISOString(),
    continues: period.continues, quota: period.quota }
}

/** PoolClient callers already hold a transaction. No purchases or reservations. */
export async function readVideoBudget(db: Pool | PoolClient, owner: string, brand: string): Promise<VideoBudget | null> {
  if ("release" in db) return lockedBudget(db, owner, brand)
  const c = await db.connect()
  try {
    await c.query("BEGIN")
    const result = await lockedBudget(c, owner, brand)
    await c.query("COMMIT")
    return result
  } catch (error) { await c.query("ROLLBACK"); throw error } finally { c.release() }
}

/**
 * Inside the same transaction as the approved queue/render decision.
 * On false, do not commit a runnable job. Only a stored movie converts the
 * hold to a debit. SQL triggers also release all failed and unknown jobs.
 */
export async function reserveVideoCredits(db: PoolClient, owner: string, brand: string, jobId: string): Promise<boolean> {
  const access = await lockBrandWorkspace(db, owner, brand)
  if (!access) return false
  const job = await db.query<{concept:string;studio:boolean}>(`SELECT concept,profile->>'studioOrder'='true' AS studio FROM reel_jobs
    WHERE id=$1 AND owner_id=$2 AND brand_id=$3 AND state IN ('queued','render')
    AND NOT EXISTS(SELECT 1 FROM reel_movies WHERE job_id=$1)
    AND NOT EXISTS(SELECT 1 FROM visual_credit_ledger WHERE video_job_id=$1) FOR UPDATE`,
    [jobId, owner, brand])
  const film = job.rows[0]
  if (!film) return false
  // Legacy and interactive jobs may have arbitrary prose as their concept.
  // Only the studio's signed order carries a priced segment timeline.
  const amount = film.studio ? studioMovieCredits(film.concept) : VIDEO_10S_CREDITS
  if (amount === null) return false
  const prior = await db.query<{credits:number}>(`SELECT sum(credits)::int AS credits FROM reel_credit_reservations
    WHERE job_id=$1 AND workspace_id=$2 GROUP BY job_id`, [jobId, access.workspaceId])
  if (prior.rows[0]) return prior.rows[0].credits === amount

  const wallet = await lockedVisualWallet(db, access)
  if (!wallet.period || wallet.availableCredits < amount) return false
  const floor = await workspaceReserve(db, access.workspaceId, wallet.period.end)
  if (!videoAllowed(wallet.availableCredits, floor.total, amount)) return false
  let needed = amount
  for (const bucket of wallet.spendable) {
    if (bucket.fund === "demo") continue
    const credits = Math.min(needed, bucket.available)
    await db.query(`INSERT INTO reel_credit_reservations(job_id,workspace_id,fund,allowance_start,credits)
      VALUES ($1,$2,$3,$4,$5)`, [jobId, access.workspaceId, bucket.fund, bucket.allowance_start, credits])
    needed -= credits
    if (needed === 0) return true
  }
  throw Error("Video reservation and wallet disagree")
}
