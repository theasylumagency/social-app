import {randomUUID} from "node:crypto"
import type {Pool} from "pg"
import {normalizeOriginal,analyzeOriginal,originalVideoModel} from "../infrastructure/omni/original-video"
import {OmniError} from "../infrastructure/omni/transport"
import {reelTransaction} from "../infrastructure/postgres/reel-store"
import {studioProfile} from "../infrastructure/postgres/studio-access"

type Deps={normalize?:typeof normalizeOriginal;analyze?:typeof analyzeOriginal}
type Entry={id:string;brand_id:string;size_bytes:number}
export async function expireUploads(pool:Pool,owner:string){
  await pool.query(`DELETE FROM brand_video_uploads WHERE owner_id=$1 AND updated_at<now()-interval '20 minutes'`,[owner])
  // A lost reply is not permission for another provider request.
  await pool.query(`UPDATE brand_videos SET analysis_state='failed',review_context=NULL,analysis_updated_at=now()
    WHERE owner_id=$1 AND analysis_state IN ('queued','running') AND analysis_updated_at<now()-interval '20 minutes'`,[owner])
}

async function convert(pool:Pool,owner:string,fn:typeof normalizeOriginal){
  const row=(await pool.query<Entry>(`WITH q AS (SELECT id FROM brand_video_uploads WHERE owner_id=$1
    AND state='queued' AND received=size_bytes AND updated_at>now()-interval '20 minutes'
    ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE brand_video_uploads u SET state='running',updated_at=now() FROM q WHERE u.id=q.id
    RETURNING u.id,u.brand_id,u.size_bytes`,[owner])).rows[0]
  if(!row)return
  const args=[owner,row.brand_id,row.id]
  try{
    if(!await studioProfile(pool,owner,row.brand_id))throw Error()
    const parts=await pool.query<{content:Buffer}>(`SELECT c.content FROM brand_video_chunks c JOIN brand_video_uploads u ON u.id=c.upload_id
      WHERE u.owner_id=$1 AND u.brand_id=$2 AND u.id=$3 AND u.state='running' ORDER BY c.part`,args)
    const bytes=Buffer.concat(parts.rows.map(p=>p.content))
    if(bytes.length!==row.size_bytes)throw Error()
    parts.rows.length=0
    const film=await fn(bytes)
    await reelTransaction(pool,async db=>{
      if(!await studioProfile(db,owner,row.brand_id))throw Error()
      const created=await db.query(`WITH done AS (DELETE FROM brand_video_uploads
        WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='running' RETURNING *)
        INSERT INTO brand_videos(owner_id,brand_id,id,title,ai_generated,rights_confirmed_at,content,seconds,audio)
        SELECT owner_id,brand_id,id,title,ai_generated,created_at,$4,$5,$6 FROM done`,[...args,film.bytes,film.seconds,film.audio])
      if(created.rowCount!==1)throw Error()
    })
  }catch{
    await pool.query(`WITH failed AS (UPDATE brand_video_uploads SET state='failed',updated_at=now()
      WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='running' RETURNING id)
      DELETE FROM brand_video_chunks USING failed WHERE upload_id=failed.id`,args)
  }
}

async function review(pool:Pool,owner:string,fn:typeof analyzeOriginal){
  const job=(await pool.query<{id:string;brand_id:string;content:Buffer;review_context:string}>(`WITH q AS (
    SELECT id FROM brand_videos WHERE owner_id=$1 AND analysis_state='queued' AND review_consent_at>now()-interval '20 minutes'
      ORDER BY review_consent_at LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE brand_videos v SET analysis_state='running',analysis_updated_at=now() FROM q WHERE v.id=q.id
    RETURNING v.id,v.brand_id,v.content,v.review_context`,[owner])).rows[0]
  if(!job)return
  const brand=job.brand_id
  let result=null,usage:Record<string,unknown>={},costUsd:number|null=null,attempted=false
  try{
    const profile=await studioProfile(pool,owner,brand)
    if(!profile)throw Error()
    const goal=(await pool.query(`SELECT left(plan->>'objective',500) AS goal FROM cabinet_strategy_events
      WHERE actor_id=$1 AND brand_id=$2 AND kind IN ('approved','kept') ORDER BY id DESC LIMIT 1`,[owner,brand])).rows[0]?.goal
    const context=JSON.stringify({brand:profile.name.slice(0,160),goal:goal??"",note:job.review_context})
    attempted=true
    const answer=await fn(job.content,context)
    const {summary,recommendation,facebook,instagram,hold}=answer
    result={summary,recommendation,facebook,instagram,hold}
    usage=answer.usage
    costUsd=answer.costUsd
  }catch(err){
    if(err instanceof OmniError){usage=err.usage;costUsd=err.costUsd}
  }
  await reelTransaction(pool,async db=>{
    await db.query(`UPDATE brand_videos SET analysis=$4::jsonb,analysis_state=$5,review_context=NULL,analysis_updated_at=now()
      WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND analysis_state='running'`,[owner,brand,job.id,result,result?"ready":"failed"])
    if(attempted)await db.query(`INSERT INTO model_usage(id,occurred_at,owner_id,brand_id,stage,step,model,outcome,metered,
      input_tokens,output_tokens,invoice_usd,reel_meter) VALUES($1,now(),$2,$3,'videos','reel_review',$4,$5,$6,
      model_token_count($7::jsonb->'total_input_tokens'),model_token_count($7::jsonb->'total_output_tokens')+
      model_token_count($7::jsonb->'total_thought_tokens'),$8,$7::jsonb)`,
      ["original-review-"+randomUUID(),owner,brand,originalVideoModel,result?"ok":"failed",
        costUsd!==null||typeof usage.total_input_tokens==="number",JSON.stringify(usage),costUsd])
  })
}

export async function runOriginalTick(pool:Pool,owner:string,deps:Deps={}){
  await expireUploads(pool,owner)
  await convert(pool,owner,deps.normalize??normalizeOriginal)
  await review(pool,owner,deps.analyze??analyzeOriginal)
}
