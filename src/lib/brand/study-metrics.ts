import { createHmac } from "node:crypto"
import type { Pool, PoolClient } from "pg"

type Viewer = { emailVerified: boolean; email: string }
type Visitor = { browser: string; network: string }
type ShareAction = "share" | "click" | "copy"
const localDay = "(now() AT TIME ZONE 'Asia/Tbilisi')::date"

export function studyAdmin(user: Viewer) {
  const email = user.email.trim().toLowerCase()
  return user.emailVerified === true && /^[^\s,@*]+@[^\s,@*]+$/.test(email) &&
    (process.env.UNDA_STUDY_ADMINS ?? "").split(",").some(item => item.trim().toLowerCase() === email)
}

// A study costs up to half a dollar and any site may be studied by any verified
// account, so the day needs a ceiling even when nobody has set one.
const DEFAULT_DAILY_LIMIT = 100
function dailyLimit() {
  const raw = process.env.UNDA_STUDY_DAILY_LIMIT ?? ""
  return /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : DEFAULT_DAILY_LIMIT
}

// visitor() provides HMAC digests. Never store IP addresses or reusable cookie values.
const digest = (key: string, input: string) => createHmac("sha256", key).update(input).digest("hex")
const recent = "observed_at > now() - interval '24 hours'"

async function windowTransaction<T>(pool: Pool, lock: string, work: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect()
  try {
    await db.query("BEGIN")
    await db.query("SET LOCAL lock_timeout='3s'")
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["UNDA:study:" + lock])
    // Exclude expired entries in reads as well, including after long idle periods.
    await db.query("DELETE FROM study_windows WHERE observed_at <= now() - interval '24 hours'")
    const result = await work(db)
    await db.query("COMMIT")
    return result
  } catch (error) {
    await db.query("ROLLBACK")
    throw error
  } finally {
    db.release()
  }
}

// Call without an owner at the public link, then with the verified account on return.
// Only a new account in the same browser can claim the visit. Analytics failures
// must never interrupt an invitation, authentication or access to the report.
export async function recordFriendVisit(pool: Pool, visitor: Visitor, owner?: string) {
  const browser = digest(visitor.browser, "friend")
  try {
    await windowTransaction(pool, browser, async db => {
      if (!owner) {
        const event = await db.query(`INSERT INTO study_windows(kind,browser_hash)
          VALUES('visit',$1) ON CONFLICT DO NOTHING`, [browser])
        if (event.rowCount) await db.query(`INSERT INTO study_daily_totals(day,visit) VALUES(${localDay},1)
          ON CONFLICT(day) DO UPDATE SET visit=study_daily_totals.visit+1`)
        return
      }
      const event = await db.query(`INSERT INTO study_friend_signups(owner_id,registered_at)
        SELECT u.id,u."createdAt" FROM auth_user u JOIN study_windows v
        ON v.kind='visit' AND v.browser_hash=$1 AND v.claimed=false AND ${recent}
        WHERE u.id=$2 AND u."emailVerified" AND u."createdAt">=v.observed_at
        ON CONFLICT DO NOTHING`, [browser,owner])
      if (event.rowCount) await db.query("UPDATE study_windows SET claimed=true WHERE kind='visit' AND browser_hash=$1",[browser])
    })
  } catch {
    console.warn("UNDA study referral metrics unavailable")
  }
}

// Only completed free studies can send events. The client reports separate events
// for button activation, a successful clipboard write and a resolved share dialog.
export async function recordStudyShare(pool: Pool, owner: string, kind: ShareAction) {
  if (kind !== "share" && kind !== "click" && kind !== "copy") return false
  try {
    const result = await pool.query(`INSERT INTO study_daily_totals(day,click,share,copy)
      SELECT ${localDay},$2,$3,$4 FROM free_studies f
      WHERE f.owner_id=$1 AND f.status='ready' AND NOT EXISTS (
        SELECT 1 FROM billing_access c WHERE c.workspace_id=f.workspace_id
        AND (c.cycle_start IS NOT NULL OR c.state IN ('approved','reversed')))
        AND NOT EXISTS (SELECT 1 FROM workspace_subscriptions s WHERE s.workspace_id=f.workspace_id)
      ON CONFLICT(day) DO UPDATE SET
        click=study_daily_totals.click+excluded.click, share=study_daily_totals.share+excluded.share,
        copy=study_daily_totals.copy+excluded.copy`, [owner,Number(kind==="click"),Number(kind==="share"),Number(kind==="copy")])
    return result.rowCount === 1
  } catch {
    console.warn("UNDA study share metrics unavailable")
    return false
  }
}

// Called for an eligible, validated start or retry only. A shared office network
// by itself cannot block a second account. The lock protects only the counters,
// never the website fetch or the study itself. A refusal creates no study.
export async function admitStudy(pool: Pool, owner: string, visitor: Visitor) {
  const browser = digest(visitor.browser,"free-study")
  const network = digest(visitor.network,"free-study")
  const networkActor = digest(visitor.network, "owner:" + owner)
  const browserActor = digest(visitor.browser, "owner:" + owner)
  const limit = dailyLimit()
  return windowTransaction(pool, "admit", async db => {
    const {rows:[usage]} = await db.query<{
      busy: boolean; familiar: boolean; shared: boolean; cap: boolean
    }>(`SELECT
      count(*) FILTER (WHERE browser_hash=$1 AND observed_at>now()-interval '10 minutes') >= 10 OR
      count(*) FILTER (WHERE network_hash=$2 AND observed_at>now()-interval '10 minutes') >= 50 AS busy,
      count(*) FILTER (WHERE browser_hash=$1 AND browser_actor_hash<>$5) > 0 AS familiar,
      count(*) FILTER (WHERE network_hash=$2 AND actor_hash<>$3) > 0 AS shared,
      COALESCE((SELECT admitted >= $4::bigint FROM study_daily_totals WHERE day=${localDay}),false) AS cap
      FROM study_windows WHERE kind='attempt' AND ${recent} AND (browser_hash=$1 OR network_hash=$2)`,
      [browser,network,networkActor,limit,browserActor])
    if (!usage || usage.busy || usage.cap) {
      await db.query(`INSERT INTO study_daily_totals(day,slowed) VALUES(${localDay},1)
        ON CONFLICT(day) DO UPDATE SET slowed=study_daily_totals.slowed+1`)
      console.warn(usage?.cap ? "UNDA study daily limit reached" : "UNDA study burst guard")
      return false
    }
    await db.query(`INSERT INTO study_windows(kind,browser_hash,network_hash,actor_hash,browser_actor_hash)
      VALUES('attempt',$1,$2,$3,$4)`, [browser,network,networkActor,browserActor])
    await db.query(`INSERT INTO study_daily_totals(day,admitted,repeat_browser,repeat_network)
      VALUES(${localDay},1,$1,$2) ON CONFLICT(day) DO UPDATE SET
      admitted=study_daily_totals.admitted+1,
      repeat_browser=study_daily_totals.repeat_browser+excluded.repeat_browser,
      repeat_network=study_daily_totals.repeat_network+excluded.repeat_network`,
      [Number(usage.familiar), Number(usage.shared)])
    return true
  })
}

type Totals = {
  started: number; completed: number; failed: number; running: number; average_ms: number | null
  converted: number; linked: number; registered: number; linked_studies: number
  clicks: number; copies: number; shares: number; visits: number
  repeat_browser: number; repeat_network: number; slowed: number; today: number
}

// Scope: all campaign data since launch. No email, URL, user id, browser hash,
// workspace, checkout details or brand information is returned to the operator.
export async function readStudyStats(pool: Pool, user: Viewer) {
  if (!studyAdmin(user)) return null
  const {rows:[row]} = await pool.query<Totals>(`WITH activation AS (
      SELECT w.owner_user_id AS owner_id, min(coalesce(c.cycle_start,c.created_at)) AS activated
      FROM workspaces w JOIN billing_access c ON c.workspace_id=w.id
      WHERE c.state='approved' AND c.demo_refund_at IS NULL
      GROUP BY w.owner_user_id
    ), studies AS (
      SELECT count(*)::int AS started, count(*) FILTER (WHERE f.status='ready')::int AS completed,
        count(*) FILTER (WHERE f.status='failed' OR (f.status='running' AND f.lease_until<=now()))::int AS failed,
        count(*) FILTER (WHERE f.status='running' AND f.lease_until>now())::int AS running,
        round(avg(f.duration_ms) FILTER (WHERE f.status='ready'))::int AS average_ms,
        count(*) FILTER (WHERE a.activated>=f.completed_at)::int AS converted
      FROM free_studies f LEFT JOIN activation a USING(owner_id)
    ), signups AS (
      SELECT count(*)::int AS registered, count(*) FILTER (WHERE a.activated>=s.registered_at)::int AS linked,
        count(*) FILTER (WHERE f.status='ready')::int AS linked_studies
      FROM study_friend_signups s LEFT JOIN activation a USING(owner_id) LEFT JOIN free_studies f USING(owner_id)
    ), events AS (
      SELECT coalesce(sum(click),0)::int AS clicks, coalesce(sum(copy),0)::int AS copies,
        coalesce(sum(share),0)::int AS shares, coalesce(sum(visit),0)::int AS visits,
        coalesce(sum(repeat_browser),0)::int AS repeat_browser, coalesce(sum(repeat_network),0)::int AS repeat_network,
        coalesce(sum(slowed),0)::int AS slowed, coalesce(sum(admitted) FILTER (WHERE day=${localDay}),0)::int AS today
      FROM study_daily_totals
    ) SELECT * FROM studies CROSS JOIN signups CROSS JOIN events`)
  return row ? {...row, limit: dailyLimit()} : null
}
