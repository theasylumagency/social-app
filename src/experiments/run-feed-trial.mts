import { createHash, randomInt, randomUUID } from "node:crypto"
import { readFile, rename, unlink, writeFile } from "node:fs/promises"
import { Pool } from "pg"
import { planFeedTrial, type FeedRole } from "../application/weekly-planning/feed-trial"
import type { FeedArm, FeedReport } from "../blueprints/social/weekly-planning/feed-trial"
import { createBrandReasoner } from "../infrastructure/models/brand-reasoning"
import { modelFailure,postStageModel,studyModel,teamModel } from "../infrastructure/models/runtime-policy"
import { loadTrialSource } from "./feed-trial-source"
import { feedTrialHtml } from "./feed-trial-view"
import { type TrialId, trialSites } from "./feed-trial-report"
import { type TrialReceipt,trialMeter,trialReceipt } from "./feed-trial-meter"
import { REPLAY_DIR } from "./replay-view"

// Dedicated transient service, never imported into the web application.
if(process.env.UNDA_WEEKLY_TRIAL!=="read-only" || !process.env.CREDENTIALS_DIRECTORY)
  throw Error("Service only")
process.umask(0o077)
const config=JSON.parse(await readFile(process.env.CREDENTIALS_DIRECTORY+"/trial","utf8"))
for (const [k,v] of Object.entries(config)) {
  if(typeof v==="string" && /^(?:BILLING_MODE|DATABASE_URL|OPENAI_API_KEY|OPENAI_[A-Z_]+_MODEL)$/.test(k)) process.env[k]=v
}
if(!process.env.DATABASE_URL||!process.env.OPENAI_API_KEY)throw Error("TRIAL_CONFIG")
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:10000})
const week="2027-01-04"
const models={
  strategist:studyModel("strategy"),director:teamModel("director"),
  author:{model:postStageModel("writing"),reasoningEffort:"low" as const},
}
type RecordState={
  key:string; a:FeedArm; elapsedMs:number; usage:TrialReceipt[]
  answers:Record<string, {key:string;value:unknown}>
  done:boolean
}
const hash=(input:unknown)=>createHash("sha256").update(JSON.stringify(input)).digest("hex")
async function atomic(file:string,data:unknown) {
  const tmp=file+"."+randomUUID()
  try {
    await writeFile(tmp,JSON.stringify(data),{flag:"wx",mode:0o600})
    await rename(tmp,file)
  } finally { await unlink(tmp).catch(()=>{}) }
}
async function load(file:string):Promise<RecordState|undefined>{
  try {return JSON.parse(await readFile(file,"utf8"))}
  catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e}
}
async function perform(id:TrialId,checkOnly:boolean) {
  const root=REPLAY_DIR+"/feed-"+id
  const statePath=root+"-state.json", statusPath=root+"-status.json"
  let state: RecordState | undefined
  let stage="sources"
  let saveChain=Promise.resolve()
  const site=trialSites[id]
  let started=Date.now(), previousMs=0
  const save=()=>{
    if (!state)throw Error("TRIAL_STATE")
    state.elapsedMs=previousMs+(Date.now()-started)
    const snapshot=structuredClone(state)
    const info={stage,calls:state.usage.length,accepted:Object.keys(state.answers).length}
    return saveChain=saveChain.then(async()=>{
      await atomic(statePath,snapshot)
      await atomic(statusPath,info)
    })
  }
  try {
    const db=await pool.connect()
    const scope=await (async()=>{
      try {
        await db.query("SET default_transaction_read_only = on")
        await db.query("SET statement_timeout = '20s'")
        return await loadTrialSource(db,site)
      } finally { db.release() }
    })()
    const {name,ownerId,brandId,runId,sourceWeek,channels}=scope
    if(checkOnly) {
      await atomic(root+"-check.json",{stage:"eligible",channels:channels.length,basis:scope.dossier?"dossier":"week"})
      return true
    }
    const key=hash(["feed-v1",week,scope,models])
    const current=await load(statePath)
    if(current && current.key!==key)throw Error("TRIAL_SCOPE_CHANGED")
    if(current?.done)return true
    started=Date.now()
    previousMs=current?.elapsedMs??0
    const work: RecordState=current??{key,a:randomInt(2)?"open":"briefed",elapsedMs:0,usage:[],answers:{},done:false}
    state=work
    await save()
    const reason=(role:FeedRole)=>createBrandReasoner(async run=>{
      work.usage.push(trialReceipt(run,new Date().toISOString().slice(0,10)))
      await save()
    },models[role])
    const pages=await planFeedTrial({...scope,week},async(role,call)=>{
      const fingerprint=hash([role,call.step,call.input,call.schema,call.prompt,call.version])
      const cached=work.answers[call.step]
      if (cached) {
        if(cached.key!==fingerprint)throw Error("TRIAL_RESTART_MISMATCH")
        return cached.value
      }
      if(work.usage.length>=channels.length*16)throw Error("TRIAL_ATTEMPTS")
      stage=call.step
      await save()
      const value=await reason(role)(call)
      work.answers[call.step]={key:fingerprint,value}
      await save()
      return value
    },work.a)
    const report:FeedReport={name,week,pages,elapsedMs:previousMs+Date.now()-started,...trialMeter(work.usage)}
    await atomic(root+"-report.json",{site,ownerId,brandId,runId,week:sourceWeek,dossier:scope.dossier,until:Date.now()+14*86400000,html:feedTrialHtml(report)})
    stage="done"
    work.done=true
    await save()
    await atomic(statusPath,{stage,calls:report.calls,ms:report.elapsedMs,usd:report.costUsd,channels:pages.length,
      posts:pages.reduce((n,page)=>n+page.selection.posts.length,0)})
    return true
  } catch(error) {
    const msg=error instanceof Error?error.message:""
    const failure=modelFailure(error)
    const code=msg.startsWith("MODEL_CONTRACT")?"TRIAL_CONTRACT":/^TRIAL_[A-Z0-9_]+$/.test(msg)?msg:[failure.kind,failure.httpStatus,failure.networkCode].filter(Boolean).join("_")
    await saveChain.catch(()=>{})
    await atomic(checkOnly?root+"-check.json":statusPath,{stage,code,calls:state?.usage.length??0})
    return false
  }
}
try {
  const mode=process.argv[2]
  const sites:TrialId[]=mode==="rodo"?["rodo"]:mode==="others"?["agro","unda"]:mode==="check"?["rodo","agro","unda"]:[]
  if(!sites.length)throw Error("TRIAL_ARGUMENT")
  // Re-check all three scopes without sending anything to a model. Start
  // only RODO on this pass, leaving the other briefs for independent review.
  if(mode==="rodo"){
    const ready=await perform("rodo",true)
    await perform("agro",true)
    await perform("unda",true)
    if(!ready || !await perform("rodo",false))process.exitCode=1
  } else for(const site of sites) if(!await perform(site,mode==="check"))process.exitCode=1
}finally{await pool.end()}
