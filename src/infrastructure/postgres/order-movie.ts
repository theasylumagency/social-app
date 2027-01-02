import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { movieCredits } from "../../application/weekly-planning/movie-credits"
import { movieTiming, validTitleTimes, type MovieClip, type TitleTime } from "../../blueprints/social/weekly-planning/movie-timing"
import { visualUuid } from "../../application/visuals/input"
import { omniPrompt, reelDirectionCall, validateReelDirection, type ReelDirection, type ReelMemory } from "../../blueprints/social/reels"
import { createBrandReasoner, type BrandReasoner } from "../models/brand-reasoning"
import { teamModel } from "../models/runtime-policy"
import { OmniError, omniModel, renderOmni, validateOmniPhotos, type OmniMeter, type OmniPhoto } from "../omni"
import { assembleMovie } from "../omni/studio-montage"
import { reelPhoto, reelTransaction, type Profile } from "./reel-store"
import { studioProfile } from "./studio-access"
import { reserveVideoCredits } from "./video-credit-store"

type Job = { concept:string; goal:string; refs:string[]; profile:Profile }
type Providers = { reason?:BrandReasoner; render?:typeof renderOmni }

function approvedCopy(concept:string) {
  try {
    const b=JSON.parse(concept)
    if (!b || typeof b.script!=="string" || (b.script && !/[ა-ჰᲐ-Ჰ]/u.test(b.script)) ||
        !Array.isArray(b.onScreenText) || b.onScreenText.length>6 ||
        b.onScreenText.some((v:unknown)=>typeof v!=="string" || v.length>180 || !v.trim())) return
    const timing=movieTiming(b.segments,b.script)
    if (!timing || !validTitleTimes(b.titleTimes,b.onScreenText.length,timing.seconds)) return
    const segments:MovieClip[]=timing.segments.length ? timing.segments : [{seconds:timing.seconds,speech:b.script}]
    return {segments, credits:movieCredits(timing.seconds), overlays:b.onScreenText as string[],
      titleTimes:b.titleTimes as TitleTime[]|undefined}
  } catch { return }
}

// Called only from the workspace-locked order transaction. No queued or render
// state is ever committed, so the interactive director cannot pick up a batch clip.
export async function startOrderMovie(c:PoolClient, owner:string, brand:string, jobId:string, concept:string, goal:string, refs:string[]):Promise<boolean> {
  if (!visualUuid(jobId) || !Array.isArray(refs) || refs.length<1 || refs.length>3 ||
      !refs.every(visualUuid) || new Set(refs.map(id=>id.toLowerCase())).size!==refs.length ||
      concept.length>3000 || !approvedCopy(concept) || goal.length>300 || !await studioProfile(c,owner,brand)) return false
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
async function active(db:Pool|PoolClient,key:string[],job:Job,credits:number) {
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
      FOR UPDATE OF e`,[...key,job.concept,job.refs,credits])
  if (row.rowCount!==1) throw Error("MOVIE_ORDER_INACTIVE")
  return name.name || "ბრენდი"
}

async function logRender(db:Pool|PoolClient,key:string[],index:number,meter:OmniMeter,outcome:"ok"|"failed"|"rejected") {
  const {usage,costUsd}=meter
  await db.query(`INSERT INTO model_usage(id,occurred_at,owner_id,brand_id,stage,step,model,outcome,metered,
    input_tokens,output_tokens,invoice_usd,reel_meter)
    VALUES($1,now(),$2,$3,'videos','reel_video',$4,$5,$6,
      model_token_count($7::jsonb->'total_input_tokens'),
      model_token_count($7::jsonb->'total_output_tokens')+model_token_count($7::jsonb->'total_thought_tokens'),$8,$7::jsonb)
    ON CONFLICT(id) DO NOTHING`,
    ["reel-video-"+key[2]+(index?"-"+(index+1):""),key[0],key[1],omniModel,outcome,costUsd!==null||typeof usage.total_input_tokens==="number",JSON.stringify(usage),costUsd])
}

// Preserve the editor's timing across cuts. Repeating the cue in every shot
// would replay the reveal. The stored direction and the render use the same plan.
function approvedSound(direction:ReelDirection,cue:string|undefined):ReelDirection {
  if (cue===undefined) return direction
  const plan=cue ? "ხმის გეგმა მთელი სეგმენტისთვის — "+cue : "სიჩუმე."
  return {...direction,shots:direction.shots.map((shot,i)=>({...shot,
    sound:i && cue ? "მიჰყევი სეგმენტის ხმის გეგმას." : plan,
  }))}
}

// One directing pass sees the complete story. Validate all cuts and all
// approved lines before dispatching even the first video generation.
async function direct(call:ReturnType<typeof reelDirectionCall>,
    segments:MovieClip[], reason:BrandReasoner) {
  const prompt=call.prompt+
    "\nAn empty script or speech means no dialogue. Time the action to the approved nonverbal sound and pauses. When a segment has soundCue, that field supplies its complete nonverbal soundtrack from local time zero. Empty soundCue means no effects or ambience. Include the key sound or deliberate silence in the listening check in review."+
    "\nKeep the approved treatment. Titles will be added separately in postproduction. Do not write them into the shots. Keep key gestures clear of the lower third."
  if (segments.length===1) {
    const direction=await reason<ReelDirection>({...call,prompt:prompt+
      "\nThe approved JSON concept contains the final script. Copy its script verbatim to speech."})
    if (call.validate(direction).length || direction.speech!==segments[0]!.speech) throw Error("MOVIE_ORDER_DIRECTION")
    return [direction]
  }
  const validate=(value:unknown)=>{
    const directions=(value as {directions?:unknown[]}|null)?.directions
    if (!Array.isArray(directions) || directions.length!==segments.length) return ["Direct every segment exactly once"]
    return segments.flatMap(({seconds,speech},i)=>{
      const errors=validateReelDirection(directions[i],call.input.preferredVoice,true,seconds)
      if (!errors.length && (directions[i] as ReelDirection).speech!==speech) errors.push("Preserve approved speech")
      return errors.map(error=>"Segment "+(i+1)+" — "+error)
    })
  }
  const result=await reason<{directions:ReelDirection[]}>({...call,version:call.version+"-montage",validate,
    prompt:prompt+"\nDirect the approved segments as one continuous film. Return one direction per segment in the approved order. Keep each short segment concise. Each is generated separately with the same photos. Describe continuity at each cut, including appearance, positions, light, voice and sound. Do not restart the story. Use the exact approved action and purpose. Each segment starts at local time zero. Its shots must sum to the segment seconds. Copy only that segment's speech verbatim. Empty speech means no dialogue.",
    schema:{type:"object",required:["directions"],additionalProperties:false,
      properties:{directions:{type:"array",minItems:segments.length,maxItems:segments.length,items:call.schema}}}})
  if (validate(result).length) throw Error("MOVIE_ORDER_DIRECTION")
  return result.directions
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
  let pending:OmniMeter|undefined, attempted=false, index=0
  let aggregate:number|null=0
  const cost=(meter:OmniMeter)=>aggregate===null || meter.costUsd===null ? null : aggregate+meter.costUsd
  try {
    const copy=approvedCopy(job.concept)
    if (!copy || job.refs.length<1 || job.refs.length>3 || !deps.render && !process.env.GEMINI_API_KEY?.trim()) throw Error("MOVIE_ORDER_INVALID")
    const name=await active(pool,key,job,copy.credits)
    const photos:OmniPhoto[]=[]
    for (const id of job.refs) photos.push({data:await reelPhoto(pool,owner,brand,id),mimeType:"image/webp"})
    await validateOmniPhotos(photos)
    const history=await pool.query<ReelMemory>(`SELECT brand_id AS "brandId",concept,direction,state,
      observation,inspection_note AS "inspectionNote",feedback,audience,failure FROM reel_jobs
      WHERE owner_id=$1 AND brand_id=$2 AND id<>$3 AND state IN ('ready','failed','unknown','script')
      ORDER BY created_at DESC LIMIT 8`,[owner,brand,jobId])
    const call=reelDirectionCall({...job.profile,brandId:brand,brand:name,concept:job.concept,goal:job.goal,
      photo:true,referenceCount:photos.length,history:history.rows,seconds:copy.segments[0]!.seconds,multiSegment:copy.segments.length>1})
    const reason=deps.reason??createBrandReasoner(run=>pool.query(
      "SELECT add_model_usage($1,now(),$2,$3,NULL,'ideas','reel_direction',$4,$5::jsonb,$6::jsonb)",
      ["reel-script-"+jobId,owner,brand,run.model,JSON.stringify(run.usage),JSON.stringify(run.validationErrors)]).then(()=>{}),
      {...teamModel("director"),singleAttempt:true,maxOutputTokens:Math.min(10000,4800+1600*(copy.segments.length-1))})
    const directions=(await direct(call,copy.segments,reason)).map((direction,i)=>approvedSound(direction,copy.segments[i]!.soundCue))
    const prompts=directions.map((direction,i)=>omniPrompt(direction,photos.length,copy.segments[i]!.seconds))
    const {content,info}=await assembleMovie(copy.overlays,async cut=>{
      for (const [i,prompt] of prompts.entries()) {
        // Renew the existing claim before each paid call. Never hold a database
        // transaction while the provider is working or FFmpeg is running.
        await reelTransaction(pool,async db=>{
          await active(db,key,job,copy.credits)
          const transition=i===0
            ? await db.query(`UPDATE reel_jobs SET state='rendering',rendered_request_at=now(),
                direction=$5,omni_prompt=$6,profile=profile||jsonb_build_object('studioDirections',$7::jsonb),updated_at=now()
                WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND profile->>'orderClaim'=$4 AND state='directing'`,
              [...key,directions[0],prompt,JSON.stringify(directions)])
            : await db.query(`UPDATE reel_jobs SET updated_at=now()
                WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND profile->>'orderClaim'=$4 AND state='rendering'`,key)
          if (transition.rowCount!==1) throw Error("MOVIE_ORDER_CHANGED")
        })
        const segment=copy.segments[i]!
        attempted=true
        const clip=await (deps.render??renderOmni)({prompt,photos,seconds:segment.seconds})
        pending={costUsd:clip.costUsd,usage:clip.usage}
        await cut.append(clip.video,segment)
        // Keep actual per-call usage even if a later segment fails. Credit
        // settlement remains atomic and depends on one saved final master.
        await logRender(pool,key,index,pending,"ok")
        aggregate=cost(pending)
        pending=undefined
        attempted=false
        index++
      }
    },copy.titleTimes)
    await reelTransaction(pool,async db=>{
      await active(db,key,job,copy.credits)
      const update=await db.query(`UPDATE reel_jobs SET state='ready',audio=$5,seconds=$6,cost_usd=$7,updated_at=now()
        WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND profile->>'orderClaim'=$4 AND state='rendering'`,
        [...key,info.audio,info.seconds,aggregate])
      if (update.rowCount!==1) throw Error("MOVIE_ORDER_CHANGED")
      await db.query("INSERT INTO reel_movies(job_id,content) VALUES($1,$2)",[jobId,content])
    })
  } catch(error) {
    const provider=error instanceof OmniError?error:null
    const uncertain=attempted && !pending && (!provider || provider.code==="transport" || Number(provider.httpStatus)>=500)
    const message="ვიდეოს მომზადება შეწყდა. ვიდეოს კრედიტები არ ჩამოგეჭრა. მოთხოვნას ავტომატურად აღარ გავიმეორებთ."
    await reelTransaction(pool,async db=>{
      if (pending) await logRender(db,key,index,pending,"rejected")
      else if (provider && attempted && provider.code!=="invalid_input" && provider.code!=="configuration")
        await logRender(db,key,index,provider,provider.code==="invalid_output"?"rejected":"failed")
      await db.query(`UPDATE reel_jobs SET state=$5,failure=$6,cost_usd=$7,updated_at=now()
        WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND profile->>'orderClaim'=$4 AND state IN ('directing','rendering')`,
        [...key,uncertain?"unknown":"failed",message,pending ? cost(pending) : provider && attempted ? cost(provider) : index && !attempted ? aggregate : null])
    })
  }
}
