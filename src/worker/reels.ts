import { advanceStudioMedia } from "../infrastructure/postgres/order-queue"
import { runVisualGeneration } from "../application/visuals/generate"
import { assertVisualEnabled, readVisualPolicy } from "../application/visuals/policy"
import { startOrderMovie,runOrderMovie } from "../infrastructure/postgres/order-movie"
import { automaticVideoAllowed } from "../infrastructure/postgres/weekly-video-store"
import type { Pool,PoolClient } from "pg"
import { flowPrompt,omniPrompt,reelDirectionCall,type ReelMemory,type ReelDirection } from "../blueprints/social/reels"
import { createBrandReasoner,type BrandReasoner,type BrandModelRun } from "../infrastructure/models/brand-reasoning"
import { teamModel } from "../infrastructure/models/runtime-policy"
import { renderOmni,OmniError,omniModel,type OmniMeter } from "../infrastructure/omni"
import { observerModel,observeOmni } from "../infrastructure/omni/observe"
import { readMovie,reelAccess,reelPhoto,reelTransaction,type Profile } from "../infrastructure/postgres/reel-store"

type Deps={reason?:BrandReasoner;render?:typeof renderOmni;observe?:typeof observeOmni;image?:Parameters<typeof runVisualGeneration>[2]}
type Job={
  id:string;owner_id:string;brand_id:string;concept:string;goal:string;profile:Profile & { weeklySource?:boolean;studioDirections?:ReelDirection[] };photo_id:string|null;photo_id_2:string|null;photo_id_3:string|null;reference_jpeg:Buffer|null
  state:"directing"|"rendering"|"ready";direction:ReelDirection;omni_prompt:string
}
// A claim is durable before any network request. A crashed worker must never
// authorize a second charge. Pending requests also expire without submission.
async function claim(pool:Pool,owner:string) {
  await pool.query(`UPDATE reel_jobs SET
    state=CASE WHEN state IN ('directing','rendering') THEN 'unknown'
      WHEN state IN ('queued','render') THEN 'failed' ELSE state END,
    inspection=CASE WHEN inspection='running' THEN 'unknown' WHEN inspection='queued' THEN 'failed' ELSE inspection END,
    failure='მოთხოვნის დრო ამოიწურა. ხელახლა არ გაგვიგზავნია.', updated_at=now()
    WHERE owner_id=$1 AND updated_at<now()-interval '20 minutes' AND
    (state IN ('directing','rendering','queued','render') OR inspection IN ('queued','running'))`,[owner])
  return (await pool.query<Job>(`WITH chosen AS (
    SELECT id FROM reel_jobs WHERE owner_id=$1 AND (state IN ('queued','render') OR inspection='queued')
    ORDER BY updated_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE reel_jobs j SET state=CASE j.state WHEN 'queued' THEN 'directing' WHEN 'render' THEN 'rendering' ELSE j.state END,
      inspection=CASE WHEN j.inspection='queued' THEN 'running' ELSE j.inspection END,updated_at=now()
    FROM chosen WHERE j.id=chosen.id RETURNING j.*`,[owner])).rows[0]
}
function textMeter(db:Pool,job:Job,run:BrandModelRun) {
  return db.query(`SELECT add_model_usage($1,now(),$2,$3,NULL,'ideas','reel_direction',$4,$5::jsonb,$6::jsonb)`,
    ["reel-script-"+job.id,job.owner_id,job.brand_id,run.model,JSON.stringify(run.usage),JSON.stringify(run.validationErrors)]).then(()=>{})
}
async function googleMeter(db:PoolClient,job:Job,meter:OmniMeter,outcome:"ok"|"failed"|"rejected") {
  const video=job.state==="rendering"
  const {usage,costUsd}=meter
  await db.query(`INSERT INTO model_usage(id,occurred_at,owner_id,brand_id,stage,step,model,outcome,metered,
      input_tokens,output_tokens,invoice_usd,reel_meter)
    VALUES($1,now(),$2,$3,'videos',$4,$5,$6,$7,
      model_token_count($8::jsonb->'total_input_tokens'),
      model_token_count($8::jsonb->'total_output_tokens')+model_token_count($8::jsonb->'total_thought_tokens'),$9,$8::jsonb)
    ON CONFLICT(id) DO NOTHING`,
    [(video?"reel-video-":"reel-review-")+job.id,job.owner_id,job.brand_id,video?"reel_video":"reel_review",
      video?omniModel:observerModel,outcome,costUsd!==null||typeof usage.total_input_tokens==="number",JSON.stringify(usage),costUsd])
}
function references(j: Job) {
  const ids = [j.photo_id,j.photo_id_2,j.photo_id_3].filter((id): id is string => !!id)
  return { ids, count: ids.length + Number(!!j.reference_jpeg) }
}

async function direct(pool:Pool,j:Job,brand:string,deps:Deps,automated:boolean) {
  const {count}=references(j)
  if (automated && !count) throw new OmniError("invalid_input")
  const history=await pool.query<ReelMemory>(`SELECT brand_id AS "brandId",concept,direction,state,
      observation,inspection_note AS "inspectionNote",feedback,audience,failure
    FROM reel_jobs WHERE owner_id=$1 AND brand_id=$2 AND id<>$3 AND state IN ('ready','failed','unknown','script')
    ORDER BY created_at DESC LIMIT 8`,[j.owner_id,j.brand_id,j.id])
  const call=reelDirectionCall({...j.profile,brandId:j.brand_id,brand,concept:j.concept,goal:j.goal,photo:count>0,referenceCount:count,history:history.rows})
  const reason=deps.reason??createBrandReasoner(r=>textMeter(pool,j,r),{
    ...teamModel("director"),singleAttempt:true,maxOutputTokens:4800,
  })
  const result=await reason<ReelDirection>(call)
  if(call.validate(result).length)throw Error("invalid direction")
  await pool.query(`UPDATE reel_jobs SET state=CASE WHEN $5 THEN 'render' ELSE 'script' END,
    rendered_request_at=CASE WHEN $5 THEN now() ELSE NULL END,direction=$2,omni_prompt=$3,flow_prompt=$4,updated_at=now()
    WHERE id=$1 AND state='directing'`,[j.id,result,omniPrompt(result,count),flowPrompt(result,count,j.profile.flowVoice),automated])
}
async function render(pool:Pool,j:Job,deps:Deps) {
  // Resolve every approved asset in order. Never downgrade an incomplete request.
  const {ids,count}=references(j)
  if (!count || count>3 || omniPrompt(j.direction,count)!==j.omni_prompt) throw new OmniError("invalid_input")
  const photos=j.reference_jpeg ? [{data:j.reference_jpeg,mimeType:"image/jpeg"}] : []
  for (const id of ids) {
    const data=await reelPhoto(pool,j.owner_id,j.brand_id,id).catch(()=>{throw new OmniError("invalid_input")})
    photos.push({data,mimeType:"image/webp"})
  }
  const clip=await (deps.render??renderOmni)({prompt:j.omni_prompt,photos})
  await reelTransaction(pool,async db=>{
    await googleMeter(db,j,clip,"ok")
    const saved=await db.query(`UPDATE reel_jobs SET state='ready',audio=$2,seconds=$3,cost_usd=$4,updated_at=now()
      WHERE id=$1 AND state='rendering'`,[j.id,clip.audio,clip.seconds,clip.costUsd])
    if(saved.rowCount)await db.query("INSERT INTO reel_movies(job_id,content) VALUES($1,$2)",[j.id,clip.video])
  }).catch(()=>{ throw new OmniError("invalid_output",200,clip) })
}
async function inspect(pool:Pool,j:Job,deps:Deps) {
  const clip=await readMovie(pool,j.owner_id,j.brand_id,j.id)
  if(!clip)throw Error("no film")
  const result=await (deps.observe??observeOmni)(clip,j.direction,j.profile.studioDirections)
  await reelTransaction(pool,async db=>{
    await googleMeter(db,j,result,"ok")
    await db.query(`UPDATE reel_jobs SET inspection='done',inspection_note=$2,updated_at=now()
      WHERE id=$1 AND inspection='running'`,[j.id,result.observation])
  }).catch(()=>{throw new OmniError("invalid_output",200,result)})
}

export async function runReelTick(pool:Pool,owner:string,deps:Deps={}):Promise<boolean>{
  if((!Object.keys(deps).length || deps.image) && process.env.UNDA_REEL_OWNER_ID===owner && process.env.GEMINI_API_KEY && process.env.BILLING_MODE==="flitt-sandbox"){
    try{
      assertVisualEnabled(readVisualPolicy(),process.env.OPENAI_API_KEY)
      const next=await advanceStudioMedia(pool,startOrderMovie)
      const film=next?.dispatch
      if(film){await runOrderMovie(pool,film.owner,film.brand,film.jobId,deps);return true}
      if(next?.images.length){
        // Heartbeats and private uploads have independent clocks. Await the
        // complete pair here so the next tick cannot overlap provider work.
        const jobs=await Promise.allSettled(next.images.map(id=>runVisualGeneration(pool,id,deps.image)))
        if(jobs.some(job=>job.status==="rejected"))console.error("Studio image settlement deferred")
        return true
      }
    }catch{ console.error("Studio media dispatch deferred") }
  }
  const j=await claim(pool,owner)
  if(!j)return false
  let authorized=false
  try {
    const brand=await reelAccess(pool,owner,j.brand_id)
    const automated=j.state!=="ready"&&j.profile.weeklySource===true
    if (automated && !await automaticVideoAllowed(pool,owner,j.brand_id,j.id)) throw Error("VIDEO_PLAN_CHANGED")
    authorized=true
    if(j.state==="directing")await direct(pool,j,brand,deps,automated)
    else if(j.state==="rendering")await render(pool,j,deps)
    else await inspect(pool,j,deps)
  } catch(e) {
    const google=e instanceof OmniError?e:null
    const unknown=authorized&&(google?google.code==="transport"||Number(google.httpStatus)>=500:
      !(e instanceof Error&&e.message.startsWith("MODEL_CONTRACT")))
    const message=google?.code==="invalid_input"?
      "შეამოწმე სცენარი და 1–3 რეფერენსი. ვიდეოს მოთხოვნა არ გაგზავნილა.":e instanceof Error&&e.message==="VIDEO_PLAN_CHANGED"?
      "გეგმა შეიცვალა ან ვადა გავიდა. ვიდეოს კრედიტები არ ჩამოგჭრიათ.":!authorized?"ბრენდის წვდომა ან გამოწერა შეიცვალა.":google?.code==="invalid_output"?
      "მიღებული ფაილი შემოწმებას ვერ გადის. ხარჯი შესაძლოა უკვე გაწეულია.":j.state==="directing"?
      "სცენარის მომზადება ვერ დასრულდა. მოთხოვნას ავტომატურად აღარ გავიმეორებთ.":
      "ვიდეოს მომზადება ვერ დასრულდა. მოთხოვნას ავტომატურად აღარ გავიმეორებთ."
    await reelTransaction(pool,async db=>{
      if(google&&google.code!=="configuration"&&google.code!=="invalid_input")
        await googleMeter(db,j,google,google.code==="invalid_output"?"rejected":"failed")
      const state=unknown?"unknown":"failed"
      if(j.state==="ready")await db.query("UPDATE reel_jobs SET inspection=$2,updated_at=now() WHERE id=$1 AND inspection='running'",[j.id,state])
      else await db.query(`UPDATE reel_jobs SET state=$2,failure=$3,cost_usd=$4,updated_at=now()
        WHERE id=$1 AND state IN ('directing','rendering')`,[j.id,state,message,google?.costUsd??null])
    })
  }
  return true
}
