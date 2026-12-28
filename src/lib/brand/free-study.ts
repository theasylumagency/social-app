import {randomUUID} from "node:crypto"
import type {Pool, PoolClient} from "pg"
import {ensurePersonalWorkspace} from "../../infrastructure/postgres/workspace-store"
import {serialized} from "../billing/orders"
import {domain, homepage, inspect, type Snapshot} from "../preview/website"
import {initialFrame, initialStudy, type StudyInput, type StudyResult} from "./initial-study"
import {lastSunday} from "./strategy"
import {validAnswer} from "./portrait"

export type {StudyInput, StudyResult} from "./initial-study"
type Failure="unavailable"|"insufficient"|"busy"|"technical"
export type DiagnosisReport = {
  engine: "diagnosis"
  presentation: import("../../blueprints/social/brand-discovery/presentation").PresentationDocument
  competitors: import("../../blueprints/social/study/model").StudyCompetitor[]
  summary: string
  evidence: StudyResult["evidence"]
  short?: never
}
export type FreeStudy=StudyInput & {
  previous?:StudyResult
  stage?:string
  status:"running"|"ready"|"failed"
  error:""|Failure
  createdAt:string
  retryAt:string|null
  durationMs:number|null
  brandId:string|null
  result:StudyResult|DiagnosisReport|null
}

// These inputs are revalidated on the server. A URL is a homepage, never
// credentials, a private URL path, or a social account connection.
export function validateStudy(raw:StudyInput):StudyInput|null{
  if(!raw||[raw.name,raw.website,raw.notes,raw.topic??"",raw.voice??"",raw.ownerComparisons===undefined?"":raw.ownerComparisons].some(x=>typeof x!=="string"||!x.isWellFormed()||x.includes("\0")))return null
  const name=raw.name.normalize().trim(),notes=raw.notes.normalize().trim()
  // Owner suggestions guide competitor search only. They cannot supply missing business facts.
  const ownerComparisons=raw.ownerComparisons?.normalize().trim()??""
  if(ownerComparisons.length>500||/\p{Cc}/u.test(ownerComparisons))return null
  const voice=raw.voice?.trim(),topic=raw.topic?.normalize().trim()
  if(name.length>100||/\p{Cc}/u.test(name)||notes.length>1400||(voice&&!validAnswer("voice",voice))||(topic&&!validAnswer("topic",topic)))return null
  let website=""
  if(raw.website.trim()){
    try{
      const page=homepage(raw.website)
      if(page.href.length>250||/(^|\.)(facebook\.com|fb\.com|fb\.me|instagram\.com)$/i.test(page.hostname))return null
      website=page.href
    }catch{return null}
  }else if(!name||notes.length<12)return null
  return {name:name||domain(website).slice(0,100),website,notes,...(voice?{voice}:{}),...(topic?{topic}:{}),...(ownerComparisons?{ownerComparisons}:{})}
}

const eligible=`SELECT 1 FROM auth_user u LEFT JOIN workspaces w ON w.owner_user_id=u.id
  WHERE u.id=$1 AND u."emailVerified"
    AND NOT EXISTS (SELECT 1 FROM brands b WHERE b.workspace_id=w.id)
    AND NOT EXISTS (SELECT 1 FROM workspace_subscriptions s WHERE s.workspace_id=w.id)
    AND NOT EXISTS (SELECT 1 FROM billing_access c WHERE c.workspace_id=w.id
      AND (c.cycle_start IS NOT NULL OR c.state IN ('approved','reversed')))`

export async function canStartStudy(pool:Pool|PoolClient,owner:string):Promise<boolean>{
  const r=await pool.query(eligible+" AND NOT EXISTS(SELECT 1 FROM free_studies WHERE owner_id=u.id)",[owner])
  return r.rowCount===1
}

type Row={
  brand_id:string|null
  input:StudyInput & {flow?:{previous?:StudyResult;stage:string}}
  result:StudyResult|DiagnosisReport|null
  error:FreeStudy["error"]
  status:FreeStudy["status"]
  created_at:Date
  lease_until:Date|null
  duration_ms:number|null
  stale:boolean
  checkpoint:string|null
}

// Use the worker's saved checkpoints only while its lease is live. The two
// indexed lookups expose only a label and, where useful, a completed count.
// A missing batch (e.g. before the first claim) keeps the broader stage.
const checkpoint=`CASE WHEN s.status='running' AND s.lease_until>now() THEN
  CASE s.input#>>'{flow,stage}'
    WHEN 'discovery' THEN (
      SELECT CASE WHEN d.step='profiles' AND NOT (d.payload ? 'buyerResearch') THEN 'buyer'
        ELSE 'discovery-'||d.step END
      FROM brand_discovery_sessions d WHERE d.id=(s.input#>>'{flow,id}')::uuid
        AND d.owner_user_id=s.owner_id AND d.brand_id=s.brand_id)
    WHEN 'creative' THEN (
      SELECT CASE
        WHEN p.step<>'outline' THEN 'schedule-review'
        WHEN p.payload ? 'ideaBank' THEN 'schedule'
        WHEN p.payload ? 'ideaQueue' THEN 'editor/'||jsonb_array_length(p.payload#>'{ideaQueue,reviewed}')
        WHEN p.payload#>'{f1,owner}'->0 IS NOT NULL THEN 'selection'
        WHEN p.payload#>'{f1,reader}'->0 IS NOT NULL THEN 'commercial'
        WHEN p.payload ? 'f1' THEN 'assessment/'||jsonb_array_length(p.payload#>'{f1,scores}')
        WHEN p.payload ? 'creative' THEN 'selection'
        WHEN p.payload#>'{situationWork,results}'<>'{}'::jsonb THEN 'ideas/'||
          (SELECT count(*) FROM jsonb_object_keys(p.payload#>'{situationWork,results}'))
        WHEN p.payload#>'{situationWork,reflections}' IS NOT NULL THEN 'observations/'||
          (SELECT count(*) FROM jsonb_object_keys(p.payload#>'{situationWork,reflections}'))
        WHEN p.payload ? 'audienceResearch' THEN 'ideas'
        WHEN p.payload ? 'channelPlan' THEN 'situations'
        ELSE 'channels' END
      FROM weekly_planning_runs r JOIN weekly_post_batches p ON p.run_id=r.id
      WHERE r.id=(s.input#>>'{flow,id}')::uuid AND r.owner_user_id=s.owner_id AND r.brand_id=s.brand_id)
  END END`
export async function getFreeStudy(pool:Pool|PoolClient,owner:string):Promise<FreeStudy|null>{
  const row=(await pool.query<Row>(`SELECT s.brand_id,s.input,s.result,s.error,s.status,s.created_at,s.lease_until,s.duration_ms,
    s.status='running' AND s.lease_until<=now() AS stale, ${checkpoint} AS checkpoint
    FROM free_studies s JOIN workspaces w ON w.id=s.workspace_id AND w.owner_user_id=s.owner_id
    WHERE s.owner_id=$1`,[owner])).rows[0]
  if(!row)return null
  const {flow,...publicInput}=row.input
  return {...publicInput,...(flow?.previous?{previous:flow.previous}:{}),...(flow?{stage:row.checkpoint??flow.stage}:{}),brandId:row.brand_id,result:row.result,error:row.stale?"technical":row.error,
    status:row.stale?"failed":row.status,createdAt:row.created_at.toISOString(),
    retryAt:row.stale?null:row.lease_until?.toISOString()??null,durationMs:row.duration_ms}
}

// Legacy report format, retained for compatibility and migration fixtures only.
// All application launches go through queueFreeResearch, with no template fallback.
type Reservation={workspace:string;owner:string;token:string;input:StudyInput}
type Mode={start:StudyInput}|{extra:string}
async function reserve(pool:Pool,owner:string,mode:Mode):Promise<Reservation|FreeStudy|null>{
  const {workspaceId:workspace}=await ensurePersonalWorkspace(pool,owner)
  return serialized(pool,workspace,async db=>{
    const previous=await getFreeStudy(db,owner)
    if(previous&&("start" in mode||previous.status!=="failed"))return previous
    if(!(await db.query(eligible+" AND w.id=$2",[owner,workspace])).rowCount)return null
    const token=randomUUID()
    if("start" in mode){
      await db.query(`INSERT INTO free_studies(owner_id,workspace_id,input,status,attempt_id,lease_until)
        VALUES($1,$2,$3,'running',$4,now()+interval '60 seconds')`,[owner,workspace,mode.start,token])
      return {workspace,owner,token,input:mode.start}
    }
    if(!previous)return null
    const {notes}=previous
    const extra=mode.extra.trim()
    if(extra&&(notes.length>=12||extra.length<12||!["insufficient","unavailable"].includes(previous.error)))return null
    const input=validateStudy({...previous,notes:[notes,extra].filter(Boolean).join("\n")})
    if(!input)return null
    await db.query(`UPDATE free_studies SET input=$2,status='running',attempts=attempts+1,attempt_id=$3,
      lease_until=now()+interval '60 seconds',error='',duration_ms=NULL WHERE owner_id=$1`,[owner,input,token])
    return {workspace,owner,token,input}
  })
}

async function saveResearch(db:PoolClient,reservation:Reservation,result:StudyResult,now:Date){
  const {workspace,owner,input}=reservation
  const {name,website,notes,voice,topic}=input
  const brand="brand:"+randomUUID()
  await db.query("INSERT INTO brands(id,workspace_id,created_at) VALUES($1,$2,now())",[brand,workspace])
  await db.query(`INSERT INTO brand_profiles(brand_id,name,website,notes,site_state)
    VALUES($1,$2,$3,$4,$5)`,[brand,name,website,notes,website?"existing":"unknown"])
  const record=async(kind:string,value:string)=>db.query(
    "INSERT INTO brand_portrait_events(brand_id,kind,value) VALUES($1,$2,$3)",[brand,kind,value])
  if(voice)await record("voice",voice)
  if(topic)await record("topic",topic)
  if(result.evidence.site){
    await db.query(`INSERT INTO brand_portrait_sites(brand_id,host,state,observed_at,snapshot)
      VALUES($1,$2,'ready',now(),$3)`,[brand,website,result.evidence.site])
    await record("site","შევისწავლეთ ვებსაიტის მთავარი გვერდი.")
  }
  // Preserve the proposal, not an approval. Nothing here grants posting
  // privileges, schedules a job or invents an owner decision.
  await db.query(`INSERT INTO cabinet_strategy_events(brand_id,actor_id,kind,period_end,account_set,plan,frame,reason)
    VALUES($1,$2,'proposal',$3,'initial-study',$4,$5,$6)`,[brand,owner,lastSunday(now),result.plan,initialFrame(now),
      "პირველი კვლევის საფუძველზე მომზადებული სტრატეგია. არხები სავარაუდოა, სანამ ანგარიშებს დააკავშირებ."])
  return brand
}

async function run(pool:Pool,request:Reservation|FreeStudy|null,reader:typeof inspect):Promise<FreeStudy|null>{
  if(!request||!("token" in request))return request
  const {workspace,owner,input,token}=request
  const began=performance.now()
  const duration=()=>Math.round(performance.now()-began)
  const fail=async(error:Failure)=>{
    await pool.query(`UPDATE free_studies SET status='failed',error=$3,duration_ms=$4,lease_until=NULL
      WHERE owner_id=$1 AND attempt_id=$2 AND status='running'`,[owner,token,error,duration()])
    return getFreeStudy(pool,owner)
  }
  let site:Snapshot|null=null
  if(input.website){
    try{
      const page=await reader(input.website)
      if(domain(page.url)!==domain(input.website))return fail("unavailable")
      site=page
    }catch(e){
      const reason=e instanceof Error?e.message:""
      if(reason==="busy")return fail("busy")
      if(input.notes.length<12)return fail(reason==="insufficient"?"insufficient":"unavailable")
    }
  }
  try{
    const now=new Date()
    const result=initialStudy(input,site,now)
    // The installer, paid checkout and this finalizer all serialize on the
    // workspace. An expired HTTP request cannot overwrite a newer attempt.
    return await serialized(pool,workspace,async db=>{
      const locked=await db.query(`SELECT 1 FROM free_studies s JOIN workspaces w ON w.id=s.workspace_id
        JOIN auth_user u ON u.id=w.owner_user_id AND u."emailVerified"
        WHERE s.owner_id=$1 AND s.workspace_id=$2 AND w.owner_user_id=s.owner_id AND s.attempt_id=$3
          AND s.status='running' FOR UPDATE OF s`,[owner,workspace,token])
      if(!locked.rowCount)return getFreeStudy(db,owner)
      if((await db.query("SELECT 1 FROM brands WHERE workspace_id=$1 LIMIT 1",[workspace])).rowCount)
        throw new Error("workspace changed")
      const brandId=await saveResearch(db,request,result,now)
      await db.query(`UPDATE free_studies SET brand_id=$3,status='ready',result=$4,
        completed_at=now(),lease_until=NULL,duration_ms=$5 WHERE owner_id=$1 AND attempt_id=$2`,
      [owner,token,brandId,result,duration()])
      return getFreeStudy(db,owner)
    })
  }catch{return fail("technical")}
}

export async function startFreeStudy(pool:Pool,owner:string,raw:StudyInput,reader=inspect){
  const input=validateStudy(raw)
  if(!input)return null
  return run(pool,await reserve(pool,owner,{start:input}),reader)
}
export async function retryFreeStudy(pool:Pool,owner:string,extra="",reader=inspect){
  return run(pool,await reserve(pool,owner,{extra}),reader)
}
