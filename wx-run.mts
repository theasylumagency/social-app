// Read-only, in-memory equivalent of weekly-planning.ts + the paid creative
// team's outline branch in weekly-posts.ts. The caller supplies the verified
// connected-channel policies, brand and balance snapshot, and model journal.
import type { PlanningRun as TrialRun } from "./src/blueprints/social/weekly-planning/model"
import type { BrandReasoner as TrialReasoner } from "./src/infrastructure/models/brand-reasoning"
import { emptyPosts as trialEmpty, type PostsPayload as TrialPosts } from "./src/blueprints/social/weekly-planning/posts"
import { advanceWeeklyPlanning as trialAdvance } from "./src/application/weekly-planning/advance"
import { createChannelPlan as trialChannels } from "./src/application/weekly-planning/channel-plan"
import { postChannels as trialAllowed, advancePostSchedule as trialSchedule } from "./src/application/weekly-planning/posts"
import { researchAudienceSituations as trialResearch } from "./src/application/weekly-planning/creative"
import { compileCreativeInput as trialInput } from "./src/blueprints/social/creative/context"
import { startTeam as trialStart, advanceTeam as trialWave, finishTeam as trialFinish } from "./src/application/weekly-planning/team"
import * as trialPolicy from "./src/infrastructure/models/runtime-policy"

type TrialState = {run:TrialRun;payload:TrialPosts}
export async function execute(
  initial: TrialRun,
  reason:(options:{model:string;reasoningEffort?:"low"|"medium"})=>TrialReasoner,
  checkpoint:(name:string,data:TrialState)=>Promise<unknown> = async()=>{},
  resume?:TrialPosts
):Promise<TrialState>{
  let run=structuredClone(initial)
  const payload=resume ? structuredClone(resume) : trialEmpty()
  const save=async(name:string)=>{await checkpoint(name,{run,payload})}
  if(!resume && run.step!=="ready") delete run.payload.cadence
  const allowed=trialAllowed(run,true)
  const weekly=reason({
    model:process.env.OPENAI_PLANNING_MODEL?.trim()||process.env.OPENAI_BRAND_MODEL?.trim()||"gpt-5.6-terra",
    ...(run.payload.founderPosts ? {reasoningEffort:"low" as const} : {})
  })
  const planner=reason({model:trialPolicy.postStageModel("outline"),reasoningEffort:"low"})
  while(run.step!=="ready"){
    const next=await trialAdvance(run,weekly)
    run={...run,...next,status:next.step==="ready"?"ready":"queued",updatedAt:new Date().toISOString()}
    await save("strategy")
  }
  if(!payload.channelPlan){
    payload.channelPlan=await trialChannels(run,planner,payload)
    await save("channels")
  }
  if(payload.channelPlan.channels.some(c=>c.count>0&&!allowed.includes(c.channel)))throw Error("CHANNEL_UNAVAILABLE")
  if(payload.channelPlan.channels.some(c=>c.count>0)&&!payload.team?.complete&&!payload.outline){
    if(!trialPolicy.creativeTeamEnabled())throw Error("PAID_CREATIVE_TEAM_DISABLED")
    if(!payload.audienceResearch){
      payload.audienceResearch=await trialResearch(run.payload.basis,reason({
        model:trialPolicy.creativeStageModel("exploration"),reasoningEffort:"low"
      }))
      await save("audience")
    }
    if(!payload.team){
      const input=trialInput(run.payload.basis,allowed,{week:run.week},payload.audienceResearch,run.payload.production)
      const pilot=process.env.UNDA_ACCESS_MODE==="closed-beta"&&process.env.META_TRIAL_OWNER_ID===run.ownerId
      const style=pilot&&!process.env.SOCIAL_CREATIVE_DIRECTOR_STYLE?"curious":trialPolicy.creativeDirectorStyle()
      const compare=pilot&&run.week>="2026-12-21"&&run.week<="2027-01-11"&&
        run.payload.plannedOn>="2026-12-26"&&run.payload.plannedOn<"2027-01-12"
      payload.team=trialStart(input,payload,style,compare?run:undefined)
      await save("commissions")
    }
    const work=payload.team
    const rules=payload.operatingRules??run.payload.operatingRules
    while(!work.complete){
      try{
        const done=await trialWave(work,{
          brandId:run.brandId,week:run.week,objective:run.payload.objective,directions:run.payload.directions,
          ...(run.payload.production?{production:run.payload.production}:{}),
          ...(rules?{operatingRules:rules}:{})
        },stage=>reason(trialPolicy.teamModel(stage)),async id=>!Object.hasOwn(work.records,id))
        if(done)trialFinish(work,payload,true)
      }finally{
        // advanceTeam settles all siblings before throwing. Preserve successful siblings.
        await save(work.complete?"directed":"wave")
      }
    }
  }
  while(!payload.outline){
    const result=await trialSchedule(run,planner,payload)
    if(result){
      if(result.posts.some(p=>!p.channels.length||p.channels.some(c=>!allowed.includes(c.channel))))throw Error("CHANNEL_UNAVAILABLE")
      payload.outline=result
      delete payload.sequenceReview
      payload.outlineOnly=true
    }
    await save(result?"schedule":"progress")
  }
  return {run,payload}
}
import {createBrandReasoner} from "./src/infrastructure/models/brand-reasoning"
import {canGenerateVideo,isVideoFormat} from "./src/blueprints/social/weekly-planning/production"
import {usageCost} from "./src/application/admin-console/prices"
import {scenarios} from "./wx-input.mts"
import {compilePlanningContext} from "./src/application/weekly-planning/advance"
import * as fs from "node:fs"
const base=process.env.WX_TMP+"/"
function read(name:string){return fs.existsSync(base+name)?JSON.parse(fs.readFileSync(base+name,"utf8")):null}
function write(name:string,v:any){
 fs.writeFileSync(base+name+".tmp",JSON.stringify(v),{mode:0o600})
 fs.renameSync(base+name+".tmp",base+name)
}
function costing(rows){
 const sum=k=>rows.reduce((n,r)=>n+(r[k]||0),0)
 return [rows.length,sum("i"),sum("c"),sum("w"),sum("o"),sum("bad"),sum("fee").toFixed(7),rows.filter(r=>r.fee==null).length].join(" ")
}
const codes=["u","g","r"]
export async function prepare(db,list,owner,mode,tr){
 const task=mode==="run"||mode==="go"||mode==="test"
 const plans=task&&mode!=="go"?await scenarios(db,list,owner,process.env.WX_PARAMS):[]
 if(mode==="test"){
  for(const {code,run} of plans){
   const c=compilePlanningContext(run)
   console.log(code,c.audiences.length,c.socialStrategy?.channels.map(x=>x.channel),trialAllowed(run,true),run.payload.production)
  }
  return
 }
 return async()=>{
  if(task){
   if(mode==="run"){
    if(codes.some(code=>read(code)))throw Error("Trial already started")
    for(const {code,run} of plans){
     console.log("START",code,trialAllowed(run,true).join(","),run.payload.production.availableCredits,run.payload.production.instagramVideoStory)
     write(code,{run})
    }
   }
   await Promise.all(codes.map(async code=>{
    const current=read(code)
    if(!current||current.payload?.outline)return
    const rows=read(code+"cost")||[]
    let tag="start"
    const reason=opt=>createBrandReasoner(async rec=>{
      const u=rec.usage as any,d=u?.input_tokens_details??{},i=u?.input_tokens??0,c=d.cached_tokens??0,w=d.cache_write_tokens??0,o=u?.output_tokens??0
      const fee=i+o?usageCost({model:rec.model,day:"2026-12-27",long:i>272000,input:i,cached:c,cacheWrite:w,output:o,seconds:0,searches:u.web_search_calls||0}):null
      rows.push({step:rec.step,model:rec.model,i,c,w,o,fee,bad:rec.validationErrors.length?1:0,issue:tr(rec.validationErrors[0]??"").slice(0,150)})
      write(code+"cost",rows)
    },{...opt,model:"gpt-6.3-astra"})
    try{
     await execute(current.run,reason,async(key,x)=>{
      tag=key;write(code,x)
      if(["channels","audience","directed","progress","schedule"].includes(key))console.log("WX",code,tag,x.payload.channelPlan?.channels.map(a=>a.count).join("-"),rows.length,x.payload.heldConcepts?.length??0)
     },current.payload)
    }catch(e){
     const last=rows.filter(r=>r.bad).at(-1)
     const msg=tr(e?.message??"").slice(0,148)
     console.log("PAUSE",code,tag,msg,last?.step,last?.issue)
     write(code+"note",{tag,msg})
    }
   }))
  }
  if(task||mode==="s"){
   console.log("CODE attempts input read write out flags cost unknown")
   for(const k of codes){
    const x=read(k),a=read(k+"cost")??[]
    console.log(k,costing(a),x?.payload?.outline?"done":"incomplete",x?.payload?.heldConcepts?.length??0)
    const ps=x?.payload?.outline?.posts||[]
    const generated=ps.filter(v=>canGenerateVideo(v,x.run.payload.production,x.run.payload.basis.payload.understanding)).length
    const imgs=ps.reduce((s,p)=>s+(!isVideoFormat(p.format)&&p.visual.source==="illustrative"?p.visual.frames.length:0),0)
    console.log(" ",ps.length,"posts",ps.flatMap(p=>p.channels).length,"slots",ps.filter(p=>isVideoFormat(p.format)).length,"motion",generated,"AI",imgs,"frames")
   }
   return
  }
  if(mode==="m"){
    for(const k of codes){
     const a=read(k+"cost")??[]
     for(const stage of [...new Set(a.map(r=>r.step))]){
      const rr=a.filter(r=>r.step===stage)
      console.log(k,stage,costing(rr))
     }
     console.log("models",k,[...new Set(a.map(r=>r.model))].join(","))
    }
    return
  }
  const code=mode[0], state=codes.includes(code)&&read(code)
  if(!state)return
  const {run,payload}=state
  const ps=payload?.outline?.posts??payload?.scheduleProgress?.posts??[]
  const ed=payload.channelPlan?.editorial
  if(mode[1]==="e" && ed){
    console.log("WHO",tr(ed.audience).slice(0,245))
    console.log("HOW",tr(ed.reach).slice(0,430))
    console.log("OFFER",ed.commercial.channel,tr(ed.commercial.offerOrReason).slice(0,275))
    console.log("NEXT",tr(ed.commercial.nextStepOrReview).slice(0,230))
    console.log("ADS",ed.promotion.channel,ed.promotion.budgetGel,tr(ed.promotion.rationale).slice(0,320))
    console.log("REVIEW",tr(ed.promotion.timingAndReview).slice(0,265))
  }else if(mode[1]==="d"){
    const start=Number(mode[2]||1)-1
    for(const [j,p] of ps.slice(start,start+4).entries()){
      const dir=payload.creative.directions.find(d=>d.key===p.creativeDirectionKey)
      console.log("P",start+j+1,dir?.commission?.purpose||"-",tr(dir?.coreThought||p.visual.description).slice(0,375))
      if(p.consideration?.purchaseStep)console.log("BUY",tr(p.consideration.purchaseStep).slice(0,165))
      if(p.consideration?.boost?.decision==="test")console.log("TEST",tr(p.consideration.boost.reason).slice(0,140))
    }
  }else if(mode.length===1){
    console.log(code,"objective",tr(run.payload.objective?.objective).slice(0,220))
    const cp=payload?.channelPlan?.channels||[]
    console.log("plan",cp.map(c=>c.channel+" "+c.count).join(" "),"held",payload?.heldConcepts?.length??0)
    for(const [idx,p] of ps.entries()){
      console.log(idx+1,p.dayOffset,p.channels.map(c=>c.channel[0]).join(""),p.format,p.visual.source?.[0]??"-",p.visual.frames.length,p.consideration?.boost?.decision||"-",payload.creative?.directions.find(d=>d.key===p.creativeDirectionKey)?.commission?.purpose||"-",tr(p.title).slice(0,93))
    }
    console.log("why",tr(payload?.outline?.cadenceReason).slice(0,260))
  }else if(mode[1]==="m"){
   for(const [j,p] of ps.entries())if(isVideoFormat(p.format))console.log(j+1,tr(p.visual.description).slice(0,270),"/",tr(p.why).slice(0,160))
  }else if(mode[1]==="w"){
    for(const c of payload?.channelPlan?.channels??[])console.log(c.channel,c.count,tr(c.omissionReason||c.reason).slice(0,275))
    console.log(tr(payload?.outline?.summary).slice(0,300))
    console.log("TEST",tr(run.payload.experiment?.experiment?.hypothesis||run.payload.experiment?.rationale).slice(0,210))
  }else if(mode[1]==="x"){
   for(const a of (read(code+"cost")??[]).filter(r=>r.bad))console.log(a.step,a.issue)
  }else {
   const i=Number(mode.slice(1))||1
   for(const [n,p] of ps.slice(i-1,i+4).entries())console.log(i+n,tr(p.brief.takeaway).slice(0,150),tr(p.visual.description).slice(0,148))
  }
 }
}
