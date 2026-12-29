import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import type { Pool, PoolClient } from "pg"
import sharp from "sharp"
import { VIDEO_10S_CREDITS } from "../../application/subscriptions/catalog.mjs"
import { visualUuid } from "../../application/visuals/input"
import { omniPrompt, reelDirectionCall, type ReelDirection, type ReelMemory } from "../../blueprints/social/reels"
import { createBrandReasoner, type BrandReasoner } from "../models/brand-reasoning"
import { teamModel } from "../models/runtime-policy"
import { OmniError, omniModel, renderOmni, validateOmniPhotos, type OmniMeter } from "../omni"
import { inspectOmniVideo } from "../omni/mp4"
import { reelPhoto, reelTransaction, type Profile } from "./reel-store"
import { studioProfile } from "./studio-access"
import { reserveVideoCredits } from "./video-credit-store"

type Job = { concept:string; goal:string; refs:string[]; profile:Profile }
type Providers = { reason?:BrandReasoner; render?:typeof renderOmni }

function approvedCopy(concept:string) {
  try {
    const b=JSON.parse(concept)
    if (!b || typeof b.script!=="string" || b.script.length>240 || (b.script && !/[ა-ჰᲐ-Ჰ]/u.test(b.script)) ||
        !Array.isArray(b.onScreenText) || b.onScreenText.length>6 ||
        b.onScreenText.some((v:unknown)=>typeof v!=="string" || v.length>180 || !v.trim())) return
    return {script:b.script as string, overlays:b.onScreenText as string[]}
  } catch { return }
}

// Called only from the workspace-locked order transaction. No queued or render
// state is ever committed, so the interactive director cannot pick up a batch clip.
export async function startOrderMovie(c:PoolClient, owner:string, brand:string, jobId:string, concept:string, goal:string, refs:string[]):Promise<boolean> {
  if (!visualUuid(jobId) || !Array.isArray(refs) || refs.length<1 || refs.length>3 ||
      !refs.every(visualUuid) || new Set(refs.map(id=>id.toLowerCase())).size!==refs.length ||
      !approvedCopy(concept) || concept.length>3000 || goal.length>300 || !await studioProfile(c,owner,brand)) return false
  const row=await c.query(`INSERT INTO reel_jobs(id,request_id,owner_id,brand_id,concept,goal,photo_id,photo_id_2,photo_id_3,profile)
    SELECT $3,$3,$1,$2,$4,$5,$6,$7,$8,jsonb_build_object('studioOrder',true,
      'signature',coalesce(p.signature,''),'voice',coalesce(p.voice,''),'flowVoice',coalesce(p.flow_voice,''))
    FROM brands b JOIN workspaces w ON b.workspace_id=w.id
    LEFT JOIN reel_profiles p ON p.owner_id=w.owner_user_id AND p.brand_id=b.id
    WHERE w.owner_user_id=$1 AND b.id=$2 AND
      (SELECT count(*) FROM visual_generations g JOIN visual_assets a ON a.generation_id=g.id
        WHERE g.id=ANY($9::uuid[]) AND g.brand_id=b.id AND g.workspace_id=w.id AND g.status='succeeded'
          AND octet_length(a.content) BETWEEN 1 AND 8388608)=cardinality($9::uuid[])
    ON CONFLICT DO NOTHING`,[owner,brand,jobId,concept,goal,refs[0],refs[1]??null,refs[2]??null,refs])
  if (!row.rowCount) return false
  const reserved=await reserveVideoCredits(c,owner,brand,jobId)
  const update=await c.query(`UPDATE reel_jobs SET state=$2,updated_at=now() WHERE id=$1 AND state='queued'`,
    [jobId,reserved?"directing":"failed"])
  if (update.rowCount!==1) throw Error("MOVIE_ORDER_LOST")
  return reserved
}

// Only the current paid order can commission this job. Validate every reference
// against that same order, not just a successful image elsewhere in the account.
async function active(db:Pool|PoolClient,key:string[],job:Job) {
  const name=await studioProfile(db,key[0]!,key[1]!)
  if (!name) throw Error("MOVIE_ORDER_INACTIVE")
  const row=await db.query(`SELECT 1 FROM weekly_planning_events e JOIN weekly_planning_runs r ON r.id=e.run_id
    JOIN brands b ON b.id=r.brand_id JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=r.owner_user_id
    JOIN reel_jobs j ON j.id=$3 AND j.owner_id=r.owner_user_id AND j.brand_id=b.id
    WHERE r.owner_user_id=$1 AND r.brand_id=$2 AND r.status='ready'
      AND e.kind='studio-order' AND e.payload->>'state'='working' AND e.payload->>'activeMovie'=j.id::text
      AND e.payload->>'workspace'=w.id AND e.created_at>now()-interval '6 hours'
      AND r.week_start=date_trunc('week',now() AT TIME ZONE 'Asia/Tbilisi')::date
      AND j.profile->>'orderClaim'=$4 AND j.state IN ('directing','rendering')
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(e.payload->'items') AS film
        WHERE film->>'type'='movie' AND film->>'job'=j.id::text AND film->>'status'='active'
          AND film->>'concept'=j.concept AND film->>'goal'=j.goal
          AND ARRAY(SELECT image->>'job'
            FROM jsonb_array_elements_text(film->'references') WITH ORDINALITY ref(id,position)
            JOIN jsonb_array_elements(e.payload->'items') image ON image->>'id'=ref.id
            WHERE image->>'type'='image' AND image->>'status'='ready'
            ORDER BY ref.position) = ($6::uuid[])::text[])
      AND j.concept=$5 AND array_remove(ARRAY[j.photo_id,j.photo_id_2,j.photo_id_3],NULL)=$6::uuid[]
      AND NOT EXISTS (SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=b.id AND n.week_start=r.week_start AND n.version>r.version AND n.status<>'superseded')
      AND (SELECT sum(credits) FROM reel_credit_reservations WHERE job_id=j.id AND workspace_id=w.id)=$7
      AND (SELECT count(*) FROM visual_generations g JOIN visual_assets a ON a.generation_id=g.id
        WHERE g.id=ANY($6::uuid[]) AND g.brand_id=b.id AND g.workspace_id=w.id AND g.status='succeeded'
          AND g.metadata->>'orderId'=e.payload->>'id' AND octet_length(a.content) BETWEEN 1 AND 8388608)=cardinality($6::uuid[])
      FOR UPDATE OF e`,[...key,job.concept,job.refs,VIDEO_10S_CREDITS])
  if (row.rowCount!==1) throw Error("MOVIE_ORDER_INACTIVE")
  return name.name || "ბრენდი"
}

async function logRender(db:PoolClient,key:string[],meter:OmniMeter,outcome:"ok"|"failed"|"rejected") {
  const {usage,costUsd}=meter
  await db.query(`INSERT INTO model_usage(id,occurred_at,owner_id,brand_id,stage,step,model,outcome,metered,
    input_tokens,output_tokens,invoice_usd,reel_meter)
    VALUES($1,now(),$2,$3,'videos','reel_video',$4,$5,$6,
      model_token_count($7::jsonb->'total_input_tokens'),
      model_token_count($7::jsonb->'total_output_tokens')+model_token_count($7::jsonb->'total_thought_tokens'),$8,$7::jsonb)
    ON CONFLICT(id) DO NOTHING`,
    ["reel-video-"+key[2],key[0],key[1],omniModel,outcome,costUsd!==null||typeof usage.total_input_tokens==="number",JSON.stringify(usage),costUsd])
}

// Keep approved lettering out of the generative model. Rasterize escaped text
// locally, clear of the vertical player's controls. No prose goes to a shell.
async function titleCard(label:string) {
  const escaped=label.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
  const {data,info}=await sharp({text:{
    text:'<span foreground="#ffffff">'+escaped+'</span>', font:"DejaVu Sans Bold 34",
    rgba:true, width:540, align:"centre", wrap:"word-char", spacing:5,
  }}).png().toBuffer({resolveWithObject:true})
  if (info.height>560 || info.width>590) throw Error("MOVIE_TITLE_SIZE")
  return sharp({create:{width:info.width+48,height:info.height+36,channels:4,background:{r:12,g:19,b:22,alpha:0.84}}})
    .composite([{input:data,gravity:"centre"}]).png().toBuffer()
}

const command=promisify(execFile)
async function composeTitles(video:Buffer,cards:Buffer[]) {
  if (!cards.length) return video
  const cwd=await mkdtemp(join(tmpdir(),"unda-order-"))
  try {
    const save=(name:string,data:Buffer)=>writeFile(join(cwd,name),data,{flag:"wx",mode:0o600})
    await save("in.mp4",video)
    const args=["-nostdin","-v","error","-max_alloc","67108864","-max_pixels","9437184",
      "-protocol_whitelist","file","-format_whitelist","mov","-f","mov","-enable_drefs","0","-use_absolute_path","0",
      "-ignore_chapters","1","-codec_whitelist","h264,hevc,aac","-max_streams","8","-threads","2","-i","in.mp4"]
    const filters:string[]=[]
    for(const [i,data] of cards.entries()){
      const name="title"+i+".png"
      await save(name,data)
      args.push("-protocol_whitelist","file","-threads","1","-i",name)
      const start=(i*10/cards.length+0.10).toFixed(3),end=((i+1)*10/cards.length-0.10).toFixed(3)
      filters.push("["+(i?"v"+i:"0:v:0")+"]["+(i+1)+":v]overlay=(W-w)/2-16:H-h-285:enable='between(t,"+start+","+end+")'[v"+(i+1)+"]")
    }
    args.push("-filter_complex_threads","1","-filter_complex",filters.join(";"),"-map","[v"+cards.length+"]","-map","0:a:0?",
      "-map_metadata","-1","-map_chapters","-1","-threads","2","-c:v","libx264","-preset","fast","-crf","18",
      "-pix_fmt","yuv420p","-c:a","copy","-movflags","+faststart","-t","10.5","out.mp4")
    await command("/usr/bin/prlimit",["--cpu=120","--as=1610612736","--nofile=48","--core=0","--fsize=50331648",
      "--","/usr/bin/ffmpeg",...args],{cwd,env:{NODE_ENV:"production",LC_ALL:"C",OPENBLAS_NUM_THREADS:"1"},timeout:150_000,killSignal:"SIGKILL",maxBuffer:65536})
    return await readFile(join(cwd,"out.mp4"))
  } finally { await rm(cwd,{recursive:true,force:true}) }
}

// Claim only once before any provider call. A crashed or timed-out attempt is
// retired by order expiry. It is never re-submitted by this or the pilot worker.
export async function runOrderMovie(pool:Pool,owner:string,brand:string,jobId:string,deps:Providers={}):Promise<void> {
  const key=[owner,brand,jobId,randomUUID()]
  const job=(await pool.query<Job>(`UPDATE reel_jobs SET updated_at=now(),profile=profile||jsonb_build_object('orderClaim',$4::text)
    WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='directing' AND profile->>'studioOrder'='true'
      AND NOT profile ? 'orderClaim'
    RETURNING concept,goal,profile,array_remove(ARRAY[photo_id,photo_id_2,photo_id_3],NULL) AS refs`,key)).rows[0]
  if (!job) return
  let meter:OmniMeter|undefined, attempted=false
  try {
    const name=await active(pool,key,job)
    const copy=approvedCopy(job.concept)
    if (!copy || job.refs.length<1 || job.refs.length>3 || !deps.render && !process.env.GEMINI_API_KEY?.trim()) throw Error("MOVIE_ORDER_INVALID")
    const photos=[]
    for (const id of job.refs) photos.push({data:await reelPhoto(pool,owner,brand,id),mimeType:"image/webp"})
    await validateOmniPhotos(photos)
    const cards=await Promise.all(copy.overlays.map(titleCard))
    const history=await pool.query<ReelMemory>(`SELECT brand_id AS "brandId",concept,direction,state,
      observation,inspection_note AS "inspectionNote",feedback,audience,failure FROM reel_jobs
      WHERE owner_id=$1 AND brand_id=$2 AND id<>$3 AND state IN ('ready','failed','unknown','script')
      ORDER BY created_at DESC LIMIT 8`,[owner,brand,jobId])
    const call=reelDirectionCall({...job.profile,brandId:brand,brand:name,concept:job.concept,goal:job.goal,
      photo:true,referenceCount:photos.length,history:history.rows})
    const reason=deps.reason??createBrandReasoner(run=>pool.query(
      "SELECT add_model_usage($1,now(),$2,$3,NULL,'ideas','reel_direction',$4,$5::jsonb,$6::jsonb)",
      ["reel-script-"+jobId,owner,brand,run.model,JSON.stringify(run.usage),JSON.stringify(run.validationErrors)]).then(()=>{}),
      {...teamModel("director"),singleAttempt:true,maxOutputTokens:4800})
    const direction=await reason<ReelDirection>({...call,prompt:call.prompt+
      "\nThe approved JSON concept contains the final script. Copy its script verbatim to speech. Empty script means silence. Keep the approved treatment. Titles will be added separately in postproduction. Do not write them into the shots. Keep key gestures clear of the lower third."})
    if (call.validate(direction).length || direction.speech!==copy.script) throw Error("MOVIE_ORDER_DIRECTION")
    const prompt=omniPrompt(direction,photos.length)
    await reelTransaction(pool,async db=>{
      await active(db,key,job)
      const transition=await db.query(`UPDATE reel_jobs SET state='rendering',rendered_request_at=now(),
        direction=$5,omni_prompt=$6,updated_at=now()
        WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND profile->>'orderClaim'=$4 AND state='directing'`,
        [...key,direction,prompt])
      if (transition.rowCount!==1) throw Error("MOVIE_ORDER_CHANGED")
    })
    attempted=true
    const clip=await (deps.render??renderOmni)({prompt,photos})
    meter=clip
    inspectOmniVideo(clip.video)
    const content=await composeTitles(clip.video,cards)
    const info=inspectOmniVideo(content)
    if (copy.script && !info.audio) throw Error("MOVIE_ORDER_AUDIO")
    await reelTransaction(pool,async db=>{
      await active(db,key,job)
      await logRender(db,key,clip,"ok")
      const update=await db.query(`UPDATE reel_jobs SET state='ready',audio=$5,seconds=$6,cost_usd=$7,updated_at=now()
        WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND profile->>'orderClaim'=$4 AND state='rendering'`,
        [...key,info.audio,info.seconds,clip.costUsd])
      if (update.rowCount!==1) throw Error("MOVIE_ORDER_CHANGED")
      await db.query("INSERT INTO reel_movies(job_id,content) VALUES($1,$2)",[jobId,content])
    })
  } catch(error) {
    const provider=error instanceof OmniError?error:null
    const uncertain=attempted && !meter && (!provider || provider.code==="transport" || Number(provider.httpStatus)>=500)
    const message="ვიდეოს მომზადება შეწყდა. ვიდეოს კრედიტები არ ჩამოგეჭრა. მოთხოვნას ავტომატურად აღარ გავიმეორებთ."
    await reelTransaction(pool,async db=>{
      if (meter) await logRender(db,key,meter,"rejected")
      else if (provider && attempted && provider.code!=="invalid_input" && provider.code!=="configuration")
        await logRender(db,key,provider,provider.code==="invalid_output"?"rejected":"failed")
      await db.query(`UPDATE reel_jobs SET state=$5,failure=$6,cost_usd=$7,updated_at=now()
        WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND profile->>'orderClaim'=$4 AND state IN ('directing','rendering')`,
        [...key,uncertain?"unknown":"failed",message,meter?.costUsd??provider?.costUsd??null])
    })
  }
}
