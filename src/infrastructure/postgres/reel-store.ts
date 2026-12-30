import { approved } from "./weekly-video-store"
import { validateOmniPhotos } from "../omni"
import { randomUUID } from "node:crypto"
import type { Pool,PoolClient } from "pg"
import { studioProfile } from "./studio-access"
import { VIDEO_10S_CREDITS } from "../../application/subscriptions/catalog.mjs"
import { isVideoFormat } from "../../blueprints/social/weekly-planning/production"
import { readVideoBudget, reserveVideoCredits } from "./video-credit-store"
import { currentWeek } from "../../application/dashboard/model"
import { visualUuid } from "../../application/visuals/input"
import { flowPrompt, omniPrompt, isFlowVoice, type ReelDirection } from "../../blueprints/social/reels"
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

function selection(v: Record<string,unknown>) {
  // A legacy client can supply one image. Mixed shapes risk dropping a selection.
  ensure(!(Object.hasOwn(v,"photoIds") && Object.hasOwn(v,"photoId")))
  const ids = Object.hasOwn(v,"photoIds") ? v.photoIds : [v.photoId]
  ensure(Array.isArray(ids) && ids.length>=1 && ids.length<=3 && ids.every(visualUuid))
  const ordered = ids.map(id => id.toLowerCase())
  ensure(new Set(ordered).size === ordered.length)
  return ordered
}
async function verifyAssets(db:DB,owner:string,brand:string,ids:string[]) {
  const photos=[]
  for (const id of ids) photos.push({data:await reelPhoto(db,owner,brand,id),mimeType:"image/webp"})
  await validateOmniPhotos(photos).catch(()=>{throw new ReelError(400)})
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
  id:string;createdAt:Date;state:string;concept:string;photoId:string|null;photoIds:string[];embeddedReference:boolean;direction:ReelDirection|null;
  flowPrompt:string;feedback:string;observation:string;audience:string;costUsd:number|null;failure:string|null;
  studioDirections:ReelDirection[]|null;seconds:number|null
  audio:boolean|null;inspection:string|null;inspectionNote:string|null;chargedCredits:number
}
export async function reelView(pool:Pool,owner:string,brand:string) {
  await reelAccess(pool,owner,brand)
  // Keep every clip from this week accessible, plus the most recent older
  // clips and any still-active work. The list does not include movie bytes.
  const [style,concepts,budget,pending,assets,jobs]=await Promise.all([profile(pool,owner,brand),choices(pool,owner,brand),
    readVideoBudget(pool,owner,brand),
    pool.query<{id:string;title:string;concept:string;date:string}>(`SELECT q.id,q.title,q.concept,to_char(q.due_date,'YYYY-MM-DD') AS date
      FROM weekly_video_production q WHERE q.owner_id=$1 AND q.brand_id=$2 AND q.state IN ('pending','waiting')
        AND q.photo_id IS NULL AND q.credits=$3 AND ${approved} ORDER BY q.due_date,q.approved_at`,[owner,brand,VIDEO_10S_CREDITS]),
    pool.query<{id:string}>(`SELECT g.id FROM visual_generations g JOIN visual_assets a ON a.generation_id=g.id
      JOIN brands b ON b.id=g.brand_id AND b.workspace_id=g.workspace_id JOIN workspaces w ON w.id=b.workspace_id
      WHERE w.owner_user_id=$1 AND b.id=$2 AND g.status='succeeded' AND octet_length(a.content) BETWEEN 1 AND 8388608
      ORDER BY g.created_at DESC,g.id DESC LIMIT 24`,[owner,brand]),
    pool.query<Item>(`SELECT id,created_at AS "createdAt",state,
    CASE WHEN profile->>'studioOrder'='true' THEN goal ELSE concept END AS concept,
    profile->'studioDirections' AS "studioDirections",seconds::float8 AS seconds,photo_id AS "photoId",
    array_remove(ARRAY[photo_id,photo_id_2,photo_id_3],NULL) AS "photoIds",
    reference_jpeg IS NOT NULL AS "embeddedReference",direction,coalesce(flow_prompt,'') AS "flowPrompt",
    feedback,observation,audience,cost_usd::float8 AS "costUsd",failure,audio,inspection,inspection_note AS "inspectionNote",
    (SELECT coalesce(-sum(l.delta),0)::int FROM visual_credit_ledger l WHERE l.video_job_id=j.id) AS "chargedCredits"
    FROM reel_jobs j WHERE owner_id=$1 AND brand_id=$2 AND (
      created_at>=($3::date::timestamp AT TIME ZONE 'Asia/Tbilisi')
      OR state IN ('queued','directing','render','rendering') OR inspection IN ('queued','running')
      OR id IN (SELECT id FROM reel_jobs WHERE owner_id=$1 AND brand_id=$2
        AND created_at<($3::date::timestamp AT TIME ZONE 'Asia/Tbilisi') ORDER BY created_at DESC,id DESC LIMIT 50))
    ORDER BY (state IN ('queued','directing','render','rendering') OR coalesce(inspection IN ('queued','running'),false)) DESC,
      created_at DESC,id DESC`,[owner,brand,currentWeek()])])
  return {...style,concepts,budget,items:jobs.rows,weekly:pending.rows,available:assets.rows.map(row=>row.id)}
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
    if(v.action==="references"){
      ensure(v.approve===true&&visualUuid(v.id)&&v.credits===VIDEO_10S_CREDITS)
      const ids=selection(v)
      await verifyAssets(db,owner,brand,ids)
      // Pin once to this exact, still-approved brief. Dispatch checks it again.
      const updated=await db.query(`UPDATE weekly_video_production q
        SET photo_id=$4,photo_id_2=$5,photo_id_3=$6,check_after=now()
        WHERE q.owner_id=$1 AND q.brand_id=$2 AND q.id=$3 AND q.credits=$7 AND q.photo_id IS NULL
        AND q.state IN ('pending','waiting') AND ${approved}`,[...args,v.id,ids[0],ids[1]??null,ids[2]??null,VIDEO_10S_CREDITS])
      ensure(updated.rowCount,409)
      return
    }
    if(v.action==="direct"){
      ensure(v.approve===true&&visualUuid(v.requestId))
      const ids=v.photoId===null && !("photoIds" in v) ? [] : selection(v)
      const concept=field(v.concept,3000),goal=field(v.goal??"",300)
      ensure(concept)
      const request=[...args,v.requestId,concept,goal,ids[0],ids[1]??null,ids[2]??null]
      const prior=await db.query(`SELECT brand_id=$2 AND concept=$4 AND goal=$5 AND photo_id IS NOT DISTINCT FROM $6::uuid
        AND photo_id_2 IS NOT DISTINCT FROM $7::uuid AND photo_id_3 IS NOT DISTINCT FROM $8::uuid AS same
        FROM reel_jobs WHERE owner_id=$1 AND request_id=$3`,request)
      if(prior.rowCount){ensure(prior.rows[0].same,409);return}
      if(ids.length)await verifyAssets(db,owner,brand,ids)
      await db.query(`INSERT INTO reel_jobs(owner_id,brand_id,request_id,concept,goal,photo_id,photo_id_2,photo_id_3,profile,id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[...request,await profile(db,owner,brand),randomUUID()])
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
    if (v.action==="render") {
      ensure(!("photoId" in v))
      const pinned=await db.query<{ids:string[];jpeg:Buffer|null;direction:ReelDirection;profile:Profile}>(`SELECT
        array_remove(ARRAY[photo_id,photo_id_2,photo_id_3],NULL) AS ids, reference_jpeg AS jpeg,direction,profile
        FROM reel_jobs WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='script' FOR UPDATE`,key)
      const job=pinned.rows[0]
      ensure(job,409)
      if(job.jpeg || job.ids.length) {
        ensure(!("photoIds" in v))
        if(job.jpeg) await validateOmniPhotos([{data:job.jpeg,mimeType:"image/jpeg"}]).catch(()=>{throw new ReelError(400)})
        else await verifyAssets(db,owner,brand,job.ids)
      } else {
        // A script alone costs no video credits. Bind its references atomically
        // with explicit render approval, including scripts saved before 0059.
        const ids=selection(v)
        await verifyAssets(db,owner,brand,ids)
        await db.query(`UPDATE reel_jobs SET photo_id=$4,photo_id_2=$5,photo_id_3=$6,
          omni_prompt=$7,flow_prompt=$8 WHERE owner_id=$1 AND brand_id=$2 AND id=$3`,
          [...key,ids[0],ids[1]??null,ids[2]??null,omniPrompt(job.direction,ids.length),
            flowPrompt(job.direction,ids.length,job.profile.flowVoice)])
      }
    }
    const result=await db.query(v.action==="inspect"?
      `UPDATE reel_jobs SET inspection='queued',inspection_at=now(),updated_at=now()
       WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='ready' AND inspection IS NULL`:
      `UPDATE reel_jobs SET state='render',rendered_request_at=now(),updated_at=now()
       WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='script' AND rendered_request_at IS NULL`,key)
    ensure(result.rowCount,409)
    if(v.action==="render")ensure(await reserveVideoCredits(db,owner,brand,v.id),402)
  })
}
