import {hasBusinessDescription} from "../../application/brand-discovery/source-notes"
import {randomUUID} from "node:crypto"
import type {Pool} from "pg"
import {ensurePersonalWorkspace} from "../../infrastructure/postgres/workspace-store"
import {withinFreeStudy, hasDraftSubscription} from "../../infrastructure/postgres/studio-access"
import {readDiscovery,saveDiscoveryDraft,startDiscovery,retryDiscovery} from "../../infrastructure/postgres/brand-discovery-store"
import {proposeStrategy,readStrategyView,retryStrategy} from "../../infrastructure/postgres/social-strategy-store"
import {beginWeeklyPlanning,readPlanningRun,retryPlanningRun} from "../../infrastructure/postgres/weekly-planning-store"
import {beginWeeklyPosts,readWeeklyPosts} from "../../infrastructure/postgres/weekly-posts-store"
import {currentWeek} from "../../application/dashboard/model"
import {runBrandDiscovery} from "../../worker/brand-discovery"
import {runSocialStrategy,type StudyStrategyInput} from "../../worker/social-strategy"
import {runShortStudy,runDiagnosis} from "../../worker/short-study"
import {studyModel} from "../../infrastructure/models/runtime-policy"
import type {StudyWork} from "../../blueprints/social/study/model"
import {runWeeklyPlanning} from "../../worker/weekly-planning"
import {runWeeklyPosts} from "../../worker/weekly-posts"
import {serialized} from "../billing/orders"
import {domain,inspect,type Snapshot} from "../preview/website"
import {initialFrame,studyEvidence,type StudyInput,type StudyResult} from "./initial-study"
import {canStartStudy,validateStudy,type DiagnosisReport} from "./free-study"
import {lastSunday} from "./strategy"
import {researchReport,shortStudyReport} from "./research-report"

type Job={owner:string;workspace:string;brand:string;id:string;token:string;input:StudyInput;short?:boolean;diagnosis?:boolean;work?:StudyWork}
// A flow without a kind belongs to the longer study that was already running.
type Flow={id:string;stage:string;previous?:StudyResult;kind?:"short"|"diagnosis";work?:StudyWork}
type Row={brand_id:string|null;input:StudyInput&{flow?:Flow};result:StudyResult|null;error:string;status:string;stale:boolean}
const lease="interval '12 minutes'"

// One owner, one immutable intake, one set of durable stage IDs. The attempt
// token alone changes after a failure. No worker is started inside a DB lock.
export async function queueFreeResearch(pool:Pool,owner:string,action:"start"|"retry"|"upgrade",raw:StudyInput|null,extra=""):Promise<Job|null>{
  const {workspaceId:workspace}=await ensurePersonalWorkspace(pool,owner)
  return serialized(pool,workspace,async db=>{
    const allowed=await db.query(`SELECT 1 FROM workspaces w JOIN auth_user u ON u.id=w.owner_user_id
      WHERE w.id=$1 AND u.id=$2 AND u."emailVerified"
      AND NOT EXISTS(SELECT 1 FROM workspace_subscriptions WHERE workspace_id=w.id)
      AND NOT EXISTS(SELECT 1 FROM billing_access WHERE workspace_id=w.id
          AND (cycle_start IS NOT NULL OR state IN ('approved','reversed')))`,[workspace,owner])
    if(!allowed.rowCount)return null
    const old=(await db.query<Row>(`SELECT *,lease_until<=now() AS stale FROM free_studies
      WHERE owner_id=$1 AND workspace_id=$2 FOR UPDATE`,[owner,workspace])).rows[0]
    if(action==="start"){
      if(old||!raw||!await canStartStudy(db,owner))return null
    }else{
      if(!old||raw)return null
      if(action==="upgrade"&&(!old.brand_id||old.status!=="ready"||!old.result||old.result.engine||old.input.flow))return null
      if(action==="retry"&&!(old.status==="failed"||old.status==="running"&&old.stale))return null
    }
    const base=old?.input??raw
    if(!base)return null
    extra=extra.trim()
    if(extra&&(action!=="retry"||!old||hasBusinessDescription(base.notes)||extra.length<12||!["insufficient","unavailable"].includes(old.error)))return null
    const input=validateStudy({...base,notes:[base.notes,extra].filter(Boolean).join("\n")})
    if(!input||old&&input.website!==old.input.website)return null
    const brand=old?.brand_id??"brand:"+randomUUID(), token=randomUUID()
    const flow:Flow=old?.input.flow??{id:randomUUID(),stage:"discovery",kind:"diagnosis",...(old?.result?{previous:old.result}:{})}
    if(old?.brand_id){
      const matches=await db.query(`SELECT 1 FROM brands b JOIN brand_profiles p ON p.brand_id=b.id
        WHERE b.id=$1 AND b.workspace_id=$2 AND NOT p.archived AND p.website=$3 AND p.name=$4 AND p.notes=$5
        AND NOT EXISTS(SELECT 1 FROM brand_discovery_sessions WHERE brand_id=b.id AND id<>$6::uuid)
        AND NOT EXISTS(SELECT 1 FROM social_strategies WHERE brand_id=b.id AND id<>$6::uuid)
        AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs WHERE brand_id=b.id AND id<>$6::uuid)
        FOR UPDATE OF p`,[brand,workspace,input.website,input.name,base.notes,flow.id])
      if(!matches.rowCount)return null
      if(extra)await db.query("UPDATE brand_profiles SET notes=$2,updated_at=now() WHERE brand_id=$1",[brand,input.notes])
    }else{
      if((await db.query("SELECT 1 FROM brands WHERE workspace_id=$1 LIMIT 1",[workspace])).rowCount)return null
      await db.query("INSERT INTO brands(id,workspace_id,created_at) VALUES($1,$2,now())",[brand,workspace])
      await db.query("INSERT INTO brand_profiles(brand_id,name,website,notes,site_state) VALUES($1,$2,$3,$4,$5)",
        [brand,input.name,input.website,input.notes,input.website?"existing":"unknown"])
      for(const key of ["voice","topic"] as const)if(input[key])await db.query(
        "INSERT INTO brand_portrait_events(brand_id,kind,value) VALUES($1,$2,$3)",[brand,key,input[key]])
    }
    const args=[owner,workspace,brand,{...input,flow},token]
    if(old)await db.query(`UPDATE free_studies SET brand_id=$3,input=$4,status='running',attempt_id=$5,
      attempts=attempts+1,lease_until=now()+${lease},error='',result=NULL,completed_at=NULL,duration_ms=NULL
      WHERE owner_id=$1 AND workspace_id=$2`,args)
    else await db.query(`INSERT INTO free_studies(owner_id,workspace_id,brand_id,input,status,attempt_id,lease_until)
      VALUES($1,$2,$3,$4,'running',$5,now()+${lease})`,args)
    return {owner,workspace,brand,id:flow.id,token,input,short:flow.kind==="short"||flow.kind==="diagnosis",diagnosis:flow.kind==="diagnosis",work:flow.work??{}}
  })
}

const workers={runDiagnosis,runShortStudy,runBrandDiscovery,runSocialStrategy,runWeeklyPlanning,runWeeklyPosts,inspect}
const budget=3600000
export async function runFreeResearch(pool:Pool,job:Job,overrides:Partial<typeof workers>={}){
  const tasks={...workers,...overrides}
  const {owner,workspace,brand,id,token,input}=job
  const started=performance.now()
  const duration=()=>Math.round(performance.now()-started)
  let phase="discovery"
  const fence="owner_id=$1 AND attempt_id=$2 AND status='running' AND lease_until>now()"
  const touch=async(stage:string)=>{
    const update=await pool.query(`UPDATE free_studies SET lease_until=now()+${lease},
      input=jsonb_set(input,'{flow,stage}',to_jsonb($3::text)) WHERE ${fence}`,[owner,token,stage])
    if(!update.rowCount)throw Error("Expired study")
    phase=stage
  }
  return withinFreeStudy(owner,brand,{id,token},async()=>{
    if(!await hasDraftSubscription(pool,owner,brand))return
    const timer=setInterval(()=>{void pool.query(`UPDATE free_studies SET lease_until=now()+${lease} WHERE ${fence}`,
      [owner,token]).catch(()=>{})},60000)
    let failure="technical"
    try{
      const intro={language:"ka" as const,website:input.website,notes:[
        "ბრენდის სახელი: "+input.name,input.notes&&"ბიზნესის აღწერა: "+input.notes,
        input.topic&&"თემა: "+input.topic,input.voice&&"მიმართვის ფორმა: "+(input.voice==="formal"?"თქვენობით":"შენობით")
      ].filter(Boolean).join("\n")}
      // The short study keeps the same durable session and stops before the
      // audience stage, where the paid preparation later continues.
      const stop=job.short?"audiences":null
      const finished=(session:{status:string;step:string}|null)=>!!session&&(session.status==="ready"||session.status==="queued"&&session.step===stop)
      let d=await readDiscovery(pool,owner,id)??await saveDiscoveryDraft(pool,owner,id,intro,brand)
      if(d.brandId!==brand||d.id!==id)throw Error("Study mismatch")
      if(!finished(d)){
        await touch("discovery")
        if(d.status==="draft"||d.status==="failed"&&d.step==="sources"&&d.payload.input.notes!==intro.notes)
          await startDiscovery(pool,owner,id,d.revision,intro)
        else if(d.status==="failed")await retryDiscovery(pool,owner,id,d.revision)
        await tasks.runBrandDiscovery(pool,owner,id,budget,job.short?{until:"audiences",...studyModel("reading")}:{})
        const fresh=await readDiscovery(pool,owner,id)
        if(!fresh||!finished(fresh)){
          if(fresh?.step==="sources"&&input.website)failure="unavailable"
          throw Error("Discovery incomplete")
        }
        d=fresh
      }
      const proposed=async(study?:StudyStrategyInput)=>{
        let s=await proposeStrategy(pool,owner,{id,brandId:brand,...(study?{beforeProfiles:true}:{})})
        if(s.id!==id)throw Error("Strategy mismatch")
        if(s.status!=="proposed"){
          if(s.status==="failed")await retryStrategy(pool,owner,brand,id)
          await tasks.runSocialStrategy(pool,owner,id,study)
          const fresh=(await readStrategyView(pool,owner,brand)).latest
          if(fresh?.id!==id||fresh.status!=="proposed")throw Error("Strategy incomplete")
          s=fresh
        }
        if(!s.payload.proposal)throw Error("Missing proposal")
        return s.payload.proposal
      }
      const session=d
      let report:(site:Snapshot|null)=>StudyResult|DiagnosisReport
      if(job.short){
        const work={...job.work}
        const save=async(patch:StudyWork)=>{
          Object.assign(work,patch)
          const saved=await pool.query(`UPDATE free_studies SET input=jsonb_set(input,'{flow,work}',$3::jsonb) WHERE ${fence}`,
            [owner,token,JSON.stringify(work)])
          if(!saved.rowCount)throw Error("Expired study")
        }
        if(job.diagnosis){
          const diagnosis=await tasks.runDiagnosis(pool,{session,work,touch,save,
            ...(input.ownerComparisons?{ownerComparisons:input.ownerComparisons}:{})})
          report=site=>({engine:"diagnosis",...diagnosis,summary:diagnosis.presentation.lead,
            evidence:studyEvidence(input,site,new Date())})
        }else{
        const {strategy,...stages}=await tasks.runShortStudy(pool,{session,topic:input.topic??"",
          ...(input.ownerComparisons?{ownerComparisons:input.ownerComparisons}:{}),
          voice:input.voice==="formal"||input.voice==="informal"?input.voice:"",work,touch,save,propose:proposed})
        report=site=>shortStudyReport(input,site,session,strategy,stages,new Date())
        }
      }else{
        await touch("strategy")
        const strategy=await proposed()
        await touch("planning")
        let run=await readPlanningRun(pool,owner,id)??await beginWeeklyPlanning(pool,owner,
          {id,brandId:brand,week:currentWeek(),priority:input.topic??""})
        if(run.id!==id||run.brandId!==brand)throw Error("Planning mismatch")
        if(run.status!=="ready"){
          if(run.status==="failed")await retryPlanningRun(pool,owner,id,run.version)
          await tasks.runWeeklyPlanning(pool,owner,id,budget)
          const fresh=await readPlanningRun(pool,owner,id)
          if(fresh?.status!=="ready")throw Error("Planning incomplete")
          run=fresh
        }
        await touch("creative")
        let posts=await readWeeklyPosts(pool,owner,id)
        if(!posts||posts.status==="failed")await beginWeeklyPosts(pool,owner,id,run.version,!!posts)
        if(posts?.status!=="ready"){
          await tasks.runWeeklyPosts(pool,owner,id,budget)
          posts=await readWeeklyPosts(pool,owner,id)
        }
        if(posts?.status!=="ready"||!posts.payload.outline||Object.keys(posts.payload.copies).length||
          posts.payload.outline.posts.length&&!posts.payload.outlineOnly)throw Error("Outline incomplete")
        const [plan,outline]=[run,posts]
        report=site=>researchReport(input,site,session,strategy,plan,outline)
      }
      await touch("report")
      let site:Snapshot|null=null
      if(input.website&&d.payload.sources.some(source=>source.url)){
        try{
          const page=await tasks.inspect(input.website)
          if(domain(page.url)===domain(input.website))site=page
        }catch{/* Discovery holds the actual captured pages; preview metadata is optional. */}
      }
      const result=report(site)
      await serialized(pool,workspace,async db=>{
        if(!await hasDraftSubscription(db,owner,brand))return
        const ready=await db.query(`UPDATE free_studies SET status='ready',result=$3,
          completed_at=now(),lease_until=NULL,duration_ms=$4 WHERE ${fence} AND brand_id=$5`,
          [owner,token,result,duration(),brand])
        if(!ready.rowCount)return
        if(site)await db.query(`INSERT INTO brand_portrait_sites(brand_id,host,state,observed_at,snapshot)
          VALUES($1,$2,'ready',now(),$3) ON CONFLICT(brand_id) DO UPDATE
          SET state='ready',observed_at=now(),attempted_at=now(),snapshot=excluded.snapshot,host=excluded.host`,
          [brand,input.website,site])
        if(result.engine==="diagnosis")return
        const now=new Date()
        await db.query(`INSERT INTO cabinet_strategy_events(brand_id,actor_id,kind,period_end,account_set,plan,frame,reason)
          VALUES($1,$2,'proposal',$3,'initial-study',$4,$5,$6)`,[brand,owner,lastSunday(now),result.plan,initialFrame(now),
          "კვლევის საფუძველზე შემოთავაზებული სტრატეგია. არხები და განრიგი რეკომენდაციაა."])
      })
    }catch(error){
      console.error("Free research paused",phase,error instanceof Error?error.name:"unknown")
      await pool.query(`UPDATE free_studies SET status='failed',error=$3,duration_ms=$4,lease_until=NULL WHERE ${fence}`,
        [owner,token,failure,duration()])
    }finally{clearInterval(timer)}
  })
}
