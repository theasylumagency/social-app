import { createHash, randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { shift } from "../../application/analytics/brand-overview"
import { movieCredits } from "../../application/weekly-planning/movie-credits"
import { VIDEO_10S_CREDITS } from "../../application/subscriptions/catalog.mjs"
import { cabinetVideo, type VideoTask, type VideoOverview } from "../../application/weekly-video"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import type { PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { canGenerateVideo, type ProductionCapabilities } from "../../blueprints/social/weekly-planning/production"
import type { Outline } from "../../lib/brand/week"
import { memberPilot } from "../meta/channel-config"
import { readVideoBudget, reserveVideoCredits } from "./video-credit-store"
import { studioProfile } from "./studio-access"

type Db = Pool | PoolClient
const today = "(now() AT TIME ZONE 'Asia/Tbilisi')::date"
export const videoPilot = (owner: string) => process.env.UNDA_ACCESS_MODE === "closed-beta" &&
  process.env.META_TRIAL_OWNER_ID === owner && process.env.BILLING_MODE === "flitt-sandbox" &&
  (process.env.SOCIAL_PUBLISHING_ENABLED ?? "false") === "false"

// No credit purchase, reservation, model call or publication happens on a view.
export async function productionForWeek(db: Db, owner: string, brand: string, week: string): Promise<ProductionCapabilities | undefined> {
  if (!videoPilot(owner)) return
  const budget = await readVideoBudget(db, owner, brand)
  if (!budget) return
  const pilot = await memberPilot(db,owner,brand)
  const history = await db.query<{title:string;goal:string;fallback:string;renewalAt: Date|null}>(`
    SELECT title,goal,fallback,renewal_at AS "renewalAt" FROM weekly_video_production
    WHERE owner_id=$1 AND brand_id=$2 AND week_start=$3::date-7 AND state IN ('waiting','expired')
    ORDER BY due_date,approved_at`,[owner,brand,week])
  return {
    aiVideo: true, instagramVideoStory: !!pilot?.instagram?.businessVerified,
    illustrationReserve:budget.reserve.total, forecastFromPlan:budget.reserve.usingCurrent,
    videoPaused:budget.availableCredits<budget.reserve.total+movieCredits(3),
    availableCredits: budget.availableCredits, videoCredits: VIDEO_10S_CREDITS,
    renewalAt: budget.periodEnd, renewalConfirmed: budget.continues,
    ...(history.rowCount ? {deferred:history.rows.map(r=>({...r,renewalAt:r.renewalAt?.toISOString()??null}))} : {}),
  }
}

export async function videoOverview(db: Db, owner: string, brand: string, week: string): Promise<VideoOverview | undefined> {
  const production = await productionForWeek(db, owner, brand, week)
  if (!production) return
  const tasks = await db.query<VideoTask>(`SELECT q.post_key AS "postKey",q.title,to_char(q.due_date,'YYYY-MM-DD') AS date,
    num_nonnulls(q.photo_id,q.photo_id_2,q.photo_id_3) AS "referenceCount",
    q.fallback,q.renewal_at AS "renewalAt",q.renewal_confirmed AS confirmed,q.state,q.job_id AS job,j.state AS stage
    FROM weekly_video_production q LEFT JOIN reel_jobs j ON j.id=q.job_id AND j.brand_id=q.brand_id AND j.owner_id=q.owner_id
    WHERE q.owner_id=$1 AND q.brand_id=$2 AND q.week_start=$3 AND q.state<>'superseded' ORDER BY q.due_date,q.approved_at`,[owner,brand,week])
  return {production,tasks:tasks.rows}
}

type Brief = { key:string; title:string; date:string; goal:string; concept:string; fallback:string; format:string }
type Source = { run:string; revision?:never } | { revision:string; run?:never }
const defaultFallback = "ვიდეოს იდეა გადავიტანოთ შემდეგ გეგმაში. ამ კვირაში გამოვიყენოთ უკვე არსებული მასალა."
// Approval holds the same brand lock as a revision. Identical briefs in a
// revised week keep their existing movie (or failure), never a second charge.
async function record(db: PoolClient, owner: string, brand: string, week: string, source: Source, briefs: Brief[], cap: ProductionCapabilities) {
  await db.query(`UPDATE weekly_video_production SET state='superseded'
    WHERE owner_id=$1 AND brand_id=$2 AND week_start=$3 AND state IN ('pending','waiting')
      AND (run_id IS DISTINCT FROM $4::uuid OR revision_id IS DISTINCT FROM $5::bigint)`,
    [owner,brand,week,source.run??null,source.revision??null])
  let available = (cap.availableCredits ?? 0) - (cap.illustrationReserve??0)
  for (const b of briefs.sort((a,b)=>a.date.localeCompare(b.date))) {
    const content = b.concept.trim().slice(0,3000)
    const goal = b.goal.trim().slice(0,300)
    if (!content) continue
    const fingerprint = createHash("sha256").update(JSON.stringify([content,goal])).digest("hex")
    const state = available >= VIDEO_10S_CREDITS ? "pending" : "waiting"
    const added = await db.query(`INSERT INTO weekly_video_production
      (id,owner_id,brand_id,week_start,due_date,run_id,revision_id,post_key,fingerprint,title,concept,goal,fallback,format,credits,state,renewal_at,renewal_confirmed)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18 WHERE $5::date>=${today}
      ON CONFLICT(owner_id,brand_id,week_start,fingerprint) DO UPDATE SET
        -- An old approval screen must not authorize even an identical replacement brief.
        id=excluded.id,photo_id=NULL,photo_id_2=NULL,photo_id_3=NULL,
        due_date=excluded.due_date,run_id=excluded.run_id,revision_id=excluded.revision_id,post_key=excluded.post_key,
        state=excluded.state,approved_at=now(),check_after=now(),fallback=excluded.fallback,
        renewal_at=excluded.renewal_at,renewal_confirmed=excluded.renewal_confirmed
        WHERE weekly_video_production.state IN ('superseded','expired') RETURNING id`,
      [randomUUID(),owner,brand,week,b.date,source.run??null,source.revision??null,b.key,fingerprint,b.title,content,goal,
        b.fallback||defaultFallback,b.format,VIDEO_10S_CREDITS,state,cap.renewalAt,cap.renewalConfirmed])
    if (added.rowCount && state==="pending") available -= VIDEO_10S_CREDITS
  }
}

export async function approveWeeklyVideos(db:PoolClient,run:PlanningRun,p:PostsPayload) {
  if (!videoPilot(run.ownerId) || p.outlineOnly || !run.payload.production?.aiVideo ||
      run.payload.production.videoCredits !== VIDEO_10S_CREDITS) return
  const cap = await productionForWeek(db, run.ownerId,run.brandId,run.week)
  if (!cap) return
  const briefs = (p.outline?.posts??[]).flatMap((post,i)=>{
    const key = "p"+(i+1)
    const copy = p.copies[key]?.variants[0]
    // Timed cuts require a quoted studio order. The old single-clip pilot
    // cannot reinterpret that approval or commission a second movie.
    if (p.editorial?.scripts?.[key]?.segments || !copy || !canGenerateVideo(post,cap,run.payload.basis.payload.understanding)) return []
    return [{key, title:post.title, format:post.format, date:shift(run.week,post.dayOffset), goal:post.why,
      fallback:post.videoFallback || defaultFallback,
      concept:[post.title,post.visual.description,...post.visual.frames,...[p.editorial?.scripts?.[key]?.treatment].filter(Boolean),copy.script||"სიტყვების გარეშე",...copy.onScreenText].join("\n")}]
  })
  await record(db,run.ownerId,run.brandId,run.week,{run:run.id},briefs,cap)
}

export async function approveCabinetVideos(db:PoolClient,owner:string,brand:string,week:string,revision:string,plan:Outline) {
  const cap = await productionForWeek(db,owner,brand,week)
  if (!cap) return
  await record(db,owner,brand,week,{revision},plan.items.flatMap((p,i)=>cabinetVideo(p,cap)?[{
    key:"p"+(i+1),title:p.title,format:p.format,date:p.date,goal:p.why,concept:[p.title,plan.focus].join("\n"),fallback:defaultFallback,
  }]:[]),cap)
}

// Check the exact source version again both before commissioning a director
// and immediately before rendering. Draft revisions cannot grant consent.
export const approved = `(q.due_date>=${today} AND (
  EXISTS(SELECT 1 FROM cabinet_week_versions v WHERE v.id=q.revision_id AND v.accepted
    AND v.brand_id=q.brand_id AND v.owner_id=q.owner_id AND v.week_start=q.week_start
    AND NOT EXISTS(SELECT 1 FROM cabinet_week_versions n WHERE n.owner_id=q.owner_id AND n.brand_id=q.brand_id
      AND n.week_start=q.week_start AND n.id>v.id)) OR
  EXISTS(SELECT 1 FROM weekly_planning_runs r JOIN weekly_post_batches p ON p.run_id=r.id
    WHERE r.id=q.run_id AND r.status='approved' AND r.brand_id=q.brand_id AND r.owner_user_id=q.owner_id
      AND r.week_start=q.week_start AND p.status='ready' AND p.approved_at IS NOT NULL AND p.approved_by_user_id=q.owner_id
      AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=q.brand_id AND n.week_start=q.week_start AND n.version>r.version))
))`

// Count distinct, accessible assets without loading their bytes into the queue.
// Losing one reference invalidates the selection. Never silently render a subset.
const accessible = `(q.photo_id IS NOT NULL AND num_nonnulls(q.photo_id,q.photo_id_2,q.photo_id_3)=(
  SELECT count(*) FROM visual_generations g JOIN visual_assets a ON a.generation_id=g.id
  JOIN brands b ON b.id=g.brand_id AND b.workspace_id=g.workspace_id
  JOIN workspaces w ON w.id=b.workspace_id
  WHERE w.owner_user_id=q.owner_id AND b.id=q.brand_id AND g.status='succeeded'
    AND octet_length(a.content) BETWEEN 1 AND 8388608 AND g.id IN (q.photo_id,q.photo_id_2,q.photo_id_3)
))`

// Called only by the configured reel worker. Public reads and plan previews
// cannot start anything. One active film per brand protects the existing
// director history, while the approval queue itself has no volume ceiling.
export async function dispatchWeeklyVideo(pool: Pool, owner: string) {
  if (!owner || process.env.UNDA_REEL_OWNER_ID!==owner || process.env.BILLING_MODE!=="flitt-sandbox") return false
  const db = await pool.connect()
  try {
    await db.query("BEGIN")
    const finish = async (value=false) => { await db.query("COMMIT"); return value }
    const row = (await db.query<{id:string;brand_id:string}>(`
      SELECT q.id,q.brand_id FROM weekly_video_production q
      WHERE q.owner_id=$1 AND q.state IN ('pending','waiting') AND (
        NOT ${approved} OR q.credits<>$2 OR
        (q.photo_id IS NOT NULL AND q.check_after<=now()
          AND NOT EXISTS(SELECT 1 FROM reel_jobs j WHERE j.brand_id=q.brand_id AND j.owner_id=q.owner_id
            AND (j.state IN ('queued','directing','render','rendering') OR j.inspection IN ('queued','running')))))
      ORDER BY q.due_date,q.check_after,q.approved_at,length(q.post_key),q.post_key LIMIT 1`,[owner,VIDEO_10S_CREDITS])).rows[0]
    if (!row) return await finish()
    const brand = row.brand_id
    await db.query("SELECT id FROM workspaces WHERE owner_user_id=$1 AND id=(SELECT workspace_id FROM brands WHERE id=$2) FOR UPDATE",[owner,brand])
    await db.query("SELECT id FROM brands WHERE id=$1 FOR UPDATE",[brand])
    const task = (await db.query<{valid:boolean;expired:boolean;credits:number;due:boolean;accessible:boolean}>(`
      SELECT ${approved} AS valid,q.due_date<${today} AS expired,credits,
        q.check_after<=now() AND q.photo_id IS NOT NULL AS due,${accessible} AS accessible
      FROM weekly_video_production q WHERE q.id=$1 AND q.owner_id=$2 AND q.brand_id=$3 AND q.state IN ('pending','waiting')
      FOR UPDATE OF q`, [row.id,owner,brand])).rows[0]
    if (!task) return await finish()
    if (!task.valid || task.credits!==VIDEO_10S_CREDITS) {
      await db.query("UPDATE weekly_video_production SET state=$2 WHERE id=$1",[row.id,task.expired?"expired":"superseded"])
      return await finish()
    }
    if (!task.due) return await finish()
    if (!task.accessible) {
      await db.query("UPDATE weekly_video_production SET photo_id=NULL,photo_id_2=NULL,photo_id_3=NULL WHERE id=$1",[row.id])
      return await finish()
    }
    const budget = await studioProfile(db,owner,brand) && await readVideoBudget(db,owner,brand)
    if (!budget || budget.availableCredits<task.credits+budget.reserve.total) {
      // A refill can arrive earlier than renewal. A forecast never authorizes
      // spending: the next tick will require real funds and a current plan.
      await db.query(`UPDATE weekly_video_production SET state='waiting',
        renewal_at=$2,renewal_confirmed=$3,
        check_after=least(now()+interval '90 seconds',coalesce($2::timestamptz,'infinity'))
        WHERE id=$1`,[row.id,budget?.periodEnd??null,budget?.continues??false])
      return await finish()
    }
    const job = randomUUID()
    const inserted = await db.query(`INSERT INTO reel_jobs(id,request_id,owner_id,brand_id,concept,goal,photo_id,photo_id_2,photo_id_3,profile)
      SELECT $2,q.id,q.owner_id,q.brand_id,q.concept,q.goal,q.photo_id,q.photo_id_2,q.photo_id_3,jsonb_build_object(
        'weeklySource',true,'signature',coalesce(p.signature,''),'voice',coalesce(p.voice,''),'flowVoice',coalesce(p.flow_voice,''))
      FROM weekly_video_production q LEFT JOIN reel_profiles p ON p.owner_id=q.owner_id AND p.brand_id=q.brand_id
      WHERE q.id=$1 ON CONFLICT DO NOTHING RETURNING id`,[row.id,job])
    if (!inserted.rowCount) return await finish()
    if (!await reserveVideoCredits(db,owner,brand,job)) {
      await db.query("ROLLBACK")
      return false
    }
    await db.query("UPDATE weekly_video_production SET state='linked',job_id=$2 WHERE id=$1",[row.id,job])
    return await finish(true)
  } catch (error) { await db.query("ROLLBACK"); throw error } finally { db.release() }
}

// No row means a manually initiated job. It follows the interactive path.
export async function automaticVideoAllowed(pool: Pool, owner: string, brand: string, id: string) {
  const result = await pool.query<{valid:boolean}>(`SELECT ${approved} AND q.owner_id=$2 AND q.brand_id=$3
    AND ${accessible} AND EXISTS(SELECT 1 FROM reel_jobs j WHERE j.id=q.job_id
      AND j.owner_id=q.owner_id AND j.brand_id=q.brand_id AND j.photo_id=q.photo_id
      AND j.photo_id_2 IS NOT DISTINCT FROM q.photo_id_2 AND j.photo_id_3 IS NOT DISTINCT FROM q.photo_id_3)
    AND q.credits=$4 AND q.credits=(SELECT sum(credits) FROM reel_credit_reservations WHERE job_id=q.job_id)
    AS valid FROM weekly_video_production q WHERE q.job_id=$1`,[id,owner,brand,VIDEO_10S_CREDITS])
  if (!result.rowCount) return false
  if (!result.rows[0]!.valid || owner!==process.env.UNDA_REEL_OWNER_ID) throw Error("VIDEO_PLAN_CHANGED")
  return true
}
