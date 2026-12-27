import { randomUUID } from "node:crypto"
import type { Pool,PoolClient } from "pg"
import { studioProfile } from "./studio-access"
import { VIDEO_10S_CREDITS } from "../../application/subscriptions/catalog.mjs"
import { isVideoFormat } from "../../blueprints/social/weekly-planning/production"
import { readVideoBudget, reserveVideoCredits } from "./video-credit-store"
import { currentWeek } from "../../application/dashboard/model"
import { visualUuid } from "../../application/visuals/input"
import { isFlowVoice, type ReelDirection } from "../../blueprints/social/reels"
import type { Outline } from "../../lib/brand/week"
import type { PostsPayload } from "../../blueprints/social/weekly-planning/posts"

type DB = Pool|PoolClient
export class ReelError extends Error {
  constructor(readonly status:number){super("reel_"+status)}
}
function ensure(ok:unknown,status=400): asserts ok {
  if(!ok)throw new ReelError(status)
}
function field(value:unknown,max:number) {
  ensure(typeof value==="string"&&value.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))
  return value.trim()
}
export async function reelTransaction<T>(pool:Pool,work:(db:PoolClient)=>Promise<T>) {
  const db=await pool.connect()
  try {
    await db.query("BEGIN")
    const res=await work(db)
    await db.query("COMMIT")
    return res
  } catch(err) {
    await db.query("ROLLBACK")
    if ((err as {code?:string})?.code==="23505") throw new ReelError(409)
    throw err
  } finally { db.release() }
}
export type Profile={signature:string;voice:string;flowVoice:string}
async function profile(db:DB,owner:string,brand:string):Promise<Profile> {
  const found=await db.query<Profile>('SELECT signature,voice,flow_voice AS "flowVoice" FROM reel_profiles WHERE owner_id=$1 AND brand_id=$2',[owner,brand])
  return found.rows[0]??{signature:"",voice:"",flowVoice:""}
}
export async function reelAccess(db:DB,owner:string,brand:string) {
  const live=await studioProfile(db,owner,brand)
  ensure(live,403)
  return live.name||"ბრენდი"
}
export async function reelPhoto(db:DB,owner:string,brand:string,id:string) {
  const found=await db.query<{content:Buffer}>(`SELECT a.content FROM visual_assets a
    JOIN visual_generations g ON g.id=a.generation_id JOIN brands b ON b.id=g.brand_id AND b.workspace_id=g.workspace_id
    JOIN workspaces w ON w.id=b.workspace_id WHERE w.owner_user_id=$1 AND b.id=$2 AND g.id=$3
    AND g.status='succeeded' AND octet_length(a.content)<=8388608`,[owner,brand,id])
  ensure(found.rows[0],403)
  return found.rows[0].content
}

// Read existing creative directions only. Opening this screen cannot resume a paid workflow.
async function choices(db:DB,owner:string,brand:string) {
  const args=[owner,brand,currentWeek()]
  const plan=await db.query<{body:Outline}>(`SELECT body FROM cabinet_week_versions WHERE owner_id=$1 AND brand_id=$2
    AND week_start=$3 AND accepted ORDER BY id DESC LIMIT 1`,args)
  const posts=await db.query<{payload:PostsPayload}>(`SELECT p.payload FROM weekly_planning_runs r
    JOIN weekly_post_batches p ON p.run_id=r.id AND p.status='ready'
    WHERE r.owner_user_id=$1 AND r.brand_id=$2 AND r.week_start=$3 AND r.status IN ('approved','ready')
    AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id AND n.week_start=r.week_start AND n.version>r.version)
    ORDER BY r.version DESC LIMIT 1`,args)
  const picks=new Map<string,string>()
  function add(text:string|undefined,goal?:string){
    if(text?.trim() && !picks.has(text.trim()) && text.length<=3000)picks.set(text.trim(),goal?.trim().slice(0,300)||"")
  }
  const payload=posts.rows[0]?.payload
  if(payload&&!payload.outlineOnly) {
    if(payload.creative?.mode==="directed")for(const d of payload.creative.directions) add(d.coreThought,d.commission?.reaction)
    payload.outline?.posts.forEach((p,i)=>{
      for(const v of payload.copies["p"+(i+1)]?.variants??[]) if(v.script)add(v.script,p.why)
    })
  }
  for(const item of plan.rows[0]?.body.items??[]) if(isVideoFormat(item.format))add(item.title,item.why)
  return Array.from(picks,([concept,goal])=>({concept,goal}))
}

type Item = {
  id:string;createdAt:Date;state:string;concept:string;photoId:string|null;direction:ReelDirection|null;
  flowPrompt:string;feedback:string;observation:string;audience:string;costUsd:number|null;failure:string|null;
  audio:boolean|null;inspection:string|null;inspectionNote:string|null;chargedCredits:number
}
export async function reelView(pool:Pool,owner:string,brand:string) {
  await reelAccess(pool,owner,brand)
  // Keep every clip from this week accessible, plus the most recent older
  // clips and any still-active work. The list does not include movie bytes.
  const [style,concepts,budget,jobs]=await Promise.all([profile(pool,owner,brand),choices(pool,owner,brand),
    readVideoBudget(pool,owner,brand),
    pool.query<Item>(`SELECT id,created_at AS "createdAt",state,concept,photo_id AS "photoId",direction,coalesce(flow_prompt,'') AS "flowPrompt",
    feedback,observation,audience,cost_usd::float8 AS "costUsd",failure,audio,inspection,inspection_note AS "inspectionNote",
    (SELECT coalesce(-sum(l.delta),0)::int FROM visual_credit_ledger l WHERE l.video_job_id=j.id) AS "chargedCredits"
    FROM reel_jobs j WHERE owner_id=$1 AND brand_id=$2 AND (
      created_at>=($3::date::timestamp AT TIME ZONE 'Asia/Tbilisi')
      OR state IN ('queued','directing','render','rendering') OR inspection IN ('queued','running')
      OR id IN (SELECT id FROM reel_jobs WHERE owner_id=$1 AND brand_id=$2
        AND created_at<($3::date::timestamp AT TIME ZONE 'Asia/Tbilisi') ORDER BY created_at DESC,id DESC LIMIT 50))
    ORDER BY (state IN ('queued','directing','render','rendering') OR coalesce(inspection IN ('queued','running'),false)) DESC,
      created_at DESC,id DESC`,[owner,brand,currentWeek()])])
  return {...style,concepts,budget,items:jobs.rows}
}
export async function readMovie(db:DB,owner:string,brand:string,id:string):Promise<Buffer|null>{
  await reelAccess(db,owner,brand)
  if(!visualUuid(id)) return null
  return (await db.query<{content:Buffer}>(`SELECT m.content FROM reel_movies m JOIN reel_jobs j ON j.id=m.job_id
    WHERE j.owner_id=$1 AND j.brand_id=$2 AND j.id=$3 AND j.state='ready'`,[owner,brand,id])).rows[0]?.content??null
}
export async function reelAction(pool:Pool,owner:string,raw:unknown):Promise<void> {
  ensure(raw&&typeof raw==="object"&&!Array.isArray(raw))
  const v=raw as Record<string,unknown>
  const brand=field(v.brand,160)
  ensure(brand)
  await reelTransaction(pool,async db=>{
    const args=[owner,brand]
    if(v.action==="render") {
      // A browser that still offers the old pilot terms cannot authorize a debit.
      ensure(v.credits===VIDEO_10S_CREDITS,409)
      await db.query("SELECT id FROM workspaces WHERE owner_user_id=$1 FOR UPDATE",[owner])
    }
    await reelAccess(db,owner,brand)
    await db.query("SELECT id FROM brands WHERE id=$1 FOR UPDATE",[brand])
    if(v.action==="profile") {
      const signature=field(v.signature,600),voice=field(v.voice,240),flowVoice=field(v.flowVoice,60)
      ensure(!flowVoice||isFlowVoice(flowVoice))
      ensure(!/[@＠<>]/u.test(voice))
      await db.query(`INSERT INTO reel_profiles(owner_id,brand_id,signature,voice,flow_voice) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(owner_id,brand_id) DO UPDATE SET signature=$3,voice=$4,flow_voice=$5`,[...args,signature,voice,flowVoice])
      return
    }
    if(v.action==="direct"){
      ensure(v.approve===true&&visualUuid(v.requestId)&&(v.photoId===null||visualUuid(v.photoId)))
      const concept=field(v.concept,3000),goal=field(v.goal??"",300)
      ensure(concept)
      const request=[...args,v.requestId,concept,goal,v.photoId]
      const prior=await db.query(`SELECT brand_id=$2 AND concept=$4 AND goal=$5 AND photo_id IS NOT DISTINCT FROM $6::uuid AS same
       FROM reel_jobs WHERE owner_id=$1 AND request_id=$3`,request)
      if(prior.rowCount){ensure(prior.rows[0].same,409);return}
      if(v.photoId) await reelPhoto(db,owner,brand,v.photoId)
      await db.query(`INSERT INTO reel_jobs(owner_id,brand_id,request_id,concept,goal,photo_id,profile,id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[...request,await profile(db,owner,brand),randomUUID()])
      return
    }
    ensure(visualUuid(v.id))
    const key=[...args,v.id]
    if(v.action==="feedback"){
      const saved=await db.query(`UPDATE reel_jobs SET observation=$4,feedback=$5,audience=$6
        WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='ready'`,
        [...key,field(v.observation,1000),field(v.feedback,1000),field(v.audience,1000)])
      ensure(saved.rowCount,409)
      return
    }
    ensure(v.approve===true&&(v.action==="render"||v.action==="inspect"))
    const result=await db.query(v.action==="inspect"?
      `UPDATE reel_jobs SET inspection='queued',inspection_at=now(),updated_at=now()
       WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='ready' AND inspection IS NULL`:
      `UPDATE reel_jobs SET state='render',rendered_request_at=now(),updated_at=now()
       WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='script' AND rendered_request_at IS NULL`,key)
    ensure(result.rowCount,409)
    if(v.action==="render")ensure(await reserveVideoCredits(db,owner,brand,v.id),402)
  })
}
