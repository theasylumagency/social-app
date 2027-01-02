import {recheckTeamPosts} from "../application/weekly-planning/team-recheck"
import {preparationView} from "../application/weekly-planning/preparation"
import {recheckKeys,checkedScope} from "../infrastructure/postgres/editor-recheck"
import {textReview} from "../infrastructure/postgres/editor-signoff"
import type {TeamCheck} from "../lib/brand/weekly-editor"
import type {PostsBatch} from "../blueprints/social/weekly-planning/posts"
import type {BrandReasoner} from "../infrastructure/models/brand-reasoning"
import {recheckModel} from "../infrastructure/models/runtime-policy"
import {createHash,randomUUID} from "node:crypto"
import type {PoolClient} from "pg"
import {isWeek} from "../application/dashboard/model"
import {advanceWeeklyPlanning} from "../application/weekly-planning/advance"
import {advanceEditorial,advanceScreenplay} from "../application/weekly-planning/editorial"
import {advanceTeam,finishTeam} from "../application/weekly-planning/team"
import {advancePostSchedule,advancePostReview,postChannels,writePost} from "../application/weekly-planning/posts"
import {orderPlan} from "../application/weekly-planning/order-plan"
import {commercialContext} from "../blueprints/social/brand-discovery/commercial"
import type {StrategyCouncil} from "../blueprints/social/strategy/council"
import type {ReconSource,SocialStrategy,SocialStrategyProposal} from "../blueprints/social/strategy/model"
import {accountModes,modelWeeks} from "../blueprints/social/strategy/small-account"
import {attachLanguageEvidence,languageEvidence} from "../blueprints/social/strategy/language"
import {planningEvidenceSnapshot} from "../blueprints/social/weekly-planning/account-evidence"
import type {PlanningPayload,PlanningRun} from "../blueprints/social/weekly-planning/model"
import {emptyPosts,applyPostReview,type PostsPayload} from "../blueprints/social/weekly-planning/posts"
import {creativeProduction} from "../blueprints/social/weekly-planning/production"
import {editorialSummary,editorialSharing,visualTeamLabel} from "../blueprints/social/weekly-planning/editorial"
import {SOCIAL_CHANNEL_NAMES} from "../core/domain/operating-policy"
import {createBrandReasoner,type BrandModelRun} from "../infrastructure/models/brand-reasoning"
import {DEFAULT_ROLE_MODEL,teamModel,postStageModel} from "../infrastructure/models/runtime-policy"
import {withinStudio} from "../infrastructure/postgres/studio-access"
import {requireChannelStudy} from "../infrastructure/postgres/channel-study"
import {proposeDirectorRecommendation} from "../worker/social-strategy"

const stages={
  strategy:"სტრატეგიული დირექტორი",weekly:"კვირის გეგმა",editorial:"რედაქცია და არხები",
  team:"ჩანაფიქრების დამუშავება",outline:"განრიგი",writing:"სცენარები და ტექსტები",
  review:"შემოწმება",followup:"ავტორებთან გადამოწმება",quote:"კრედიტების შეფასება",done:"მონახაზები მზადაა",
}
type Stage=keyof typeof stages
type Source=Required<Pick<PlanningPayload,"basis"|"evidence"|"plannedOn"|"channelPolicies"|"operatingRules">> & {
  production:PlanningPayload["production"]|null
  ownerId:string;brandId:string;runId:string;name:string;studyKey:string;sources:ReconSource[]
  notes:NonNullable<StrategyCouncil["clarification"]>["notes"]
}
type Weekly=Pick<PlanningPayload,"objective"|"focus"|"directions"|"adaptation"|"experiment"|"review"|"plan">
type Usage=Pick<BrandModelRun,"id"|"model"|"step"|"durationMs"> & {valid:boolean;usage:Record<string,unknown>}
export type ReplayState={
  key:string;ownerId:string;brandId:string;runId:string;replayId:string;name:string;site:string
  week:string;plannedOn:string;createdAt:string;stage:Stage;usage:Usage[]
  ownerNotes:number;active:string[];council:StrategyCouncil;proposal?:SocialStrategyProposal;weekly?:Weekly;posts:PostsPayload
  followup?:TeamCheck; available?:number
  quote?:Omit<ReturnType<typeof orderPlan>,"work"|"attached">
}
export type ReplayOptions={site:string;week:string;resume?:ReplayState|undefined;save:(state:ReplayState)=>Promise<void>}

// Only frozen factual inputs, approved research and the owner's own messages.
// Never read old decisions, prior ideas, scripts, copies, material or an order body.
async function inputs(c:PoolClient,site:string,week:string) {
  if(!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(site)||!isWeek(week))throw Error("Invalid replay scope")
  await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
  try{
    const {rows}=await c.query<Source>(`SELECT r.id AS "runId",r.brand_id AS "brandId",r.owner_user_id AS "ownerId",p.name,
      r.payload->'basis' AS basis,r.payload->>'plannedOn' AS "plannedOn",
      (r.payload->'production')-'deferred' AS production, r.payload->'evidence' AS evidence,
      r.payload->'channelPolicies' AS "channelPolicies",r.payload->'operatingRules' AS "operatingRules",
      s.payload->'sources' AS sources,s.payload#>>'{channelStudy,key}' AS "studyKey",
      coalesce(s.payload#>'{council,clarification,notes}','[]'::jsonb) AS notes
      FROM weekly_planning_runs r JOIN brand_profiles p ON p.brand_id=r.brand_id AND NOT p.archived
      JOIN brands b ON b.id=r.brand_id JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=r.owner_user_id
      JOIN social_strategies s ON s.id::text=r.payload#>>'{socialStrategy,id}' AND s.status='approved'
        AND s.owner_user_id=r.owner_user_id AND s.brand_id=r.brand_id
      WHERE regexp_replace(split_part(regexp_replace(lower(trim(p.website)),'^https?://',''),'/',1),'^www[.]','')=$1
        AND r.week_start=$2::date AND r.status IN ('ready','approved')
        AND (SELECT e.payload->>'state' FROM weekly_planning_events e WHERE e.run_id=r.id
          AND e.kind='studio-order' ORDER BY e.id DESC LIMIT 1) IN ('done','partial') LIMIT 2`,[site,week])
    if(rows.length!==1)throw Error("Replay requires exactly one matching completed order")
    const row=rows[0]!
    if(!Array.isArray(row.notes)||!row.notes.length||row.notes.some(n=>n.source!=="owner"||!n.statement?.trim()))
      throw Error("Missing original owner clarification")
    const {report,basis}=await withinStudio(row.ownerId,row.brandId,()=>requireChannelStudy(c,row.ownerId,row.brandId))
    if(report.key!==row.studyKey||basis.sessionId!==row.basis.sessionId||basis.revision!==row.basis.revision||
       !Array.isArray(row.sources)||!row.plannedOn||!row.basis?.payload?.understanding)
      throw Error("Missing or changed replay inputs")
    await c.query("COMMIT")
    return {row,report,basis}
  }catch(error){await c.query("ROLLBACK");throw error}
}

function numericUsage(value:unknown):Record<string,unknown>{
  const out:Record<string,unknown>={}
  if(value&&typeof value==="object")for(const [key,n] of Object.entries(value)){
    if(typeof n==="number"&&/^(?:[a-z_]*tokens|web_search_calls)$/.test(key))out[key]=n
    if(key==="input_tokens_details"||key==="output_tokens_details")out[key]=numericUsage(n)
  }
  return out
}

/** Dedicated read-only connection, one private checkpoint file per experiment.
 * The caller serializes launches and atomically saves the supplied snapshot. */
export async function replayWeek(client:PoolClient,{site,week,resume,save}:ReplayOptions):Promise<ReplayState>{
  site=site.trim().toLowerCase().replace(/^www\./,"")
  const {row,report,basis}=await inputs(client,site,week)
  const {ownerId,brandId,runId,plannedOn,production,sources,notes}=row
  const capabilities=production?{production}:{}
  const key=createHash("sha256").update(JSON.stringify(["replay-v1",site,week,row,report])).digest("hex")
  if(resume&&(resume.key!==key||resume.runId!==runId||resume.ownerId!==ownerId||resume.brandId!==brandId||
    resume.site!==site||resume.week!==week||resume.plannedOn!==plannedOn))throw Error("Replay checkpoint mismatch")
  const state:ReplayState=resume?structuredClone(resume):{
    key,ownerId,brandId,runId,plannedOn,week,site,name:row.name,replayId:randomUUID(),createdAt:new Date().toISOString(),
    ownerNotes:notes.length,active:report.active,usage:[],stage:"strategy",council:{},posts:{...emptyPosts(),studioReview:true},
  }
  // An earlier dry run can finish the initial repair without having dispatched
  // its normal studio follow-up. Resume only this step, once per revision.
  if(state.stage==="done"){
    if(state.followup || !state.posts.review?.issues.some(i=>i.severity==="blocking"))return state
    if(!state.proposal || !state.weekly || !state.posts.outline)throw Error("Incomplete prior review")
    delete state.quote
    state.stage="followup"
  }
  let saves=Promise.resolve()
  function checkpoint(stage?:Stage){
    if(stage)state.stage=stage
    const snapshot=structuredClone(state)
    return saves=saves.then(()=>save(snapshot))
  }
  async function log({id,model,step,durationMs,validationErrors,usage}:BrandModelRun){
    state.usage.push({id,model,step,durationMs,valid:!validationErrors.length,usage:numericUsage(usage)})
    await checkpoint()
  }
  const planModel=createBrandReasoner(log,{model:process.env.OPENAI_PLANNING_MODEL?.trim()||DEFAULT_ROLE_MODEL,reasoningEffort:"low"})
  const reasonFor=(stage:"outline"|"writing"|"review")=>createBrandReasoner(log,{model:postStageModel(stage),reasoningEffort:"low"})
  const active=report.active
  const weeks=(row.evidence??[]).filter(e=>e.availability==="available")
  const p=basis.payload
  const languages=languageEvidence(sources,weeks,p.input.language)
  const connected=(channel:string)=>active.some(c=>c===channel)
  if(!state.proposal){
    await checkpoint("strategy")
    const context={
      ...creativeProduction(production??undefined),active,channelResearch:report.reports.filter(r=>r.connected),
      ...(notes.length?{ownerClarifications:notes.map(({receivedAt,statement})=>({receivedAt,statement}))}:{}),
      ...(p.ownerResponses?{ownerResponses:p.ownerResponses}:{}),...(p.marketReview?{marketReview:p.marketReview}:{}),
      ...commercialContext(p),brand:p.understanding,audiences:p.landscape,envelope:p.envelope,
      socialSources:sources.map(({channel,url,capturedAt,text,availability})=>({channel,url,capturedAt,text,availability})),
      languageEvidence:languages,accountModes:accountModes(weeks,languages,week).filter(a=>connected(a.channel)),
      evidence:modelWeeks(weeks),week,
    }
    const proposal=await proposeDirectorRecommendation(planModel,{context,council:state.council,sources,active,week,checkpoint,
      ownerStatements:notes.map(n=>n.statement)})
    state.proposal=attachLanguageEvidence(proposal,languages)
    await checkpoint("weekly")
  }
  const base={ownerId,brandId,id:state.replayId,createdAt:state.createdAt,updatedAt:state.createdAt,error:null}
  const strategy:SocialStrategy={...base,revision:1,status:"proposed",payload:{basis,sources,channelStudy:report,proposal:state.proposal,
    previousProposal:null,reason:null,comment:"",approvedAt:null}}
  const snapshot=planningEvidenceSnapshot(strategy,weeks,state.createdAt,week)
  const run:PlanningRun={...base,week,version:1,status:"running",step:"objective",leaseUntil:null,payload:{
    ...snapshot,accountModes:snapshot.accountModes.filter(a=>connected(a.channel)),basis:row.basis,...capabilities,plannedOn,
    evidence:row.evidence??[],channelPolicies:row.channelPolicies??[],operatingRules:row.operatingRules??[],
    founderPosts:true,manualPostDrafts:true,priority:"",revisionNote:"",priorCopy:[],priorWeeks:[],previousVersion:null,
    objective:null,focus:null,directions:[],adaptation:[],experiment:null,review:null,plan:null,
  }}
  if(!state.weekly){
    const weeklyModel=createBrandReasoner(log,{model:process.env.OPENAI_PLANNING_MODEL?.trim()||process.env.OPENAI_BRAND_MODEL?.trim()||DEFAULT_ROLE_MODEL,reasoningEffort:"low"})
    const {payload:{objective,focus,directions,adaptation,experiment,review,plan}}=await advanceWeeklyPlanning(run,weeklyModel,state.createdAt)
    state.weekly={objective,focus,directions,adaptation,experiment,review,plan}
    await checkpoint("editorial")
  }
  Object.assign(run.payload,state.weekly)
  run.status="ready"
  run.step="ready"
  let posts=state.posts
  if(!postChannels(run).length){
    posts.outline={summary:"ამ კვირაში აქტიური არხი არ არის.",cadenceReason:"",channelReason:"",posts:[]}
  }
  while(!posts.outline&&!posts.channelPlan){
    await advanceEditorial(run,posts,role=>role==="author"?reasonFor("writing"):createBrandReasoner(log,teamModel(role==="director"?"director":"brief")),async()=>[])
    await checkpoint(posts.channelPlan?"team":"editorial")
  }
  const team=posts.team
  while(team&&!team.complete){
    const done=await advanceTeam(team,{brandId,week,objective:run.payload.objective,...capabilities,
      directions:run.payload.directions,operatingRules:row.operatingRules??[]},
      stage=>createBrandReasoner(log,teamModel(stage)),async(id,value)=>{
        team.records[id]=value
        await checkpoint()
        return true
      })
    if(done)finishTeam(team,posts,true)
    await checkpoint(done?"outline":"team")
  }
  while(!posts.outline){
    posts.outline=await advancePostSchedule(run,reasonFor("outline"),posts)
    if(posts.outline)delete posts.sequenceReview
    await checkpoint(posts.outline?"writing":"outline")
  }
  if(!posts.outline.posts.length)posts.review={summary:posts.outline.summary,issues:[]}
  const writer=reasonFor("writing")
  while(posts.outline.posts.length&&state.stage!=="quote"&&state.stage!=="followup"){
    while(await advanceScreenplay(run,posts,writer))await checkpoint("writing")
    for(const [i] of posts.outline.posts.entries()){
      const postKey="p"+(i+1)
      if(posts.copies[postKey])continue
      posts.copies[postKey]=await writePost(run,posts,postKey,writer)
      await checkpoint("writing")
    }
    await checkpoint("review")
    const review=await advancePostReview(run,posts,reasonFor("review"))
    if(!review){await checkpoint();continue}
    const next=applyPostReview(posts,review)
    if(next==="writing"){await checkpoint("writing");continue}
    const unmet=posts.editorial?.confirmation?.unresolved
    if(unmet&&!review.issues.some(i=>i.message===unmet))review.issues.push({postKey:"p1",severity:"blocking",message:unmet})
    await checkpoint("quote")
    break
  }
  // Same eligibility, authors and independent checks as the paid desk.
  // There are no approval receipts or uploaded assets in the isolated run.
  const inspect=()=>{
    const batch:PostsBatch={runId:run.id,status:"ready",step:"ready",payload:posts,error:null,
      leaseUntil:null,approvedAt:null,updatedAt:run.updatedAt}
    const summary=textReview(run,batch,preparationView(run,posts,[]),new Set()).summary
    return {summary,keys:recheckKeys(batch,summary)}
  }
  if(!state.followup && posts.review?.issues.some(i=>i.severity==="blocking")){
    const {keys}=inspect()
    if(keys.length){
      await checkpoint("followup")
      const deadline=Date.now()+285000
      const reader:BrandReasoner=async call=>{
        if(Date.now()>=deadline)throw Error("Recheck time limit")
        return createBrandReasoner(log,{model:recheckModel(call.step),requestTimeoutMs:60000,reasoningEffort:"low"})(call)
      }
      const result=await recheckTeamPosts(run,structuredClone(posts),keys,reader)
      state.followup=checkedScope(posts,keys,result)
      state.posts=posts=result.payload
      await checkpoint("quote")
    }else state.followup={keys,resolved:[],unresolved:[],failed:[]}
  }
  state.available=inspect().summary.available
  const {count,total,lines,moves,blocked,reused}=orderPlan(run,posts,[],plannedOn)
  state.quote={count,total,lines,moves,blocked,reused}
  await checkpoint("done")
  return state
}

const format={text:"ტექსტი",story:"სთორი",image:"სურათი",carousel:"კარუსელი",reel:"რილსი",video:"ვიდეოპოსტი",video_story:"ვიდეოსთორი"}
const escapeHtml=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;")
const para=(s?:string|null)=>s?"<p>"+escapeHtml(s)+"</p>":""
const list=(lines:string[])=>lines.length?"<ul>"+lines.map(line=>"<li>"+escapeHtml(line)+"</li>").join("")+"</ul>":""
const day=(s:string,n:number)=>new Date(Date.parse(s)+n*86400000).toISOString().slice(0,10)

// This is an explicit, inert projection. Never stringify the internal checkpoint.
export function replayHtml(state:ReplayState):string {
  const {proposal,week,posts,quote,usage}=state
  const desk=posts.editorial,brief=proposal?.weeklyBrief,sharing=desk&&editorialSharing(desk)
  const render=(posts.outline?.posts??[]).map((post,index)=>{
    const id="p"+(index+1),draft=desk?.scripts?.[id],variant=posts.copies[id]?.variants[0],team=post.visual.producer
    const mismatch=draft && variant && (variant.script!==draft.script || JSON.stringify(variant.onScreenText)!==JSON.stringify(draft.onScreenText))
    const script=mismatch?undefined:draft
    let end=0
    const shots=script?.segments?.map(s=>{
      const start=end
      end+=s.seconds
      return start+"–"+end+" წმ · "+s.action+(s.speech?"\n„"+s.speech+"“":"")+
        (s.soundCue===undefined?"":"\nხმა · "+(s.soundCue || (s.speech?"მხოლოდ საუბარი":"სიჩუმე")))
    })??[]
    const captions=script?.onScreenText.map((t,i)=>{
      const time=script.titleTimes?.[i]
      return (time?time.start+"–"+time.end+" წმ · ":"")+t
    })??[]
    const variants=posts.copies[id]?.variants.map(v=>
      "<h3>"+SOCIAL_CHANNEL_NAMES[v.channel]+"</h3><div class=copy>"+para(v.caption)+
      list(v.frames.map(f=>[f.heading,f.body].filter(Boolean).join("\n")))+
      (script?"":para(v.script)+list(v.onScreenText))+"</div>").join("")??""
    return {offset:post.dayOffset,html:"<article><small>"+day(week,post.dayOffset)+" · "+post.channels.map(c=>SOCIAL_CHANNEL_NAMES[c.channel]).join(" / ")+
      " · "+format[post.format]+(team&&visualTeamLabel[team]?" · "+visualTeamLabel[team]:"")+"</small><h2>"+escapeHtml(post.title)+"</h2>"+
      variants+para(post.why)+(mismatch?para("შესწორებული ტექსტი ჯერ არ ემთხვევა მონტაჟს."): "")+(script?"<h3>ვიდეო · "+end+" წმ</h3>"+para(script.treatment)+list(shots)+
      (captions.length?"<h3>ტექსტი ეკრანზე</h3>"+list(captions):""):"")+
      (post.visual.description?"<details><summary>ვიზუალური ჩანაფიქრი</summary>"+para(post.visual.description)+list(post.visual.frames)+"</details>":"")+
      "</article>"}
  }).sort((a,b)=>a.offset-b.offset).map(v=>v.html).join("")
  const tokens=(field:string)=>usage.reduce((sum,row)=>sum+Number(row.usage[field]??0),0).toLocaleString("en-US")
  const coordination=desk?.active.flatMap(channel=>{
    const original=desk.first[channel],final=desk.replies[channel]
    if(!original)return []
    const decisions=[desk.opinion?.[channel]?"კრეატიული დირექტორის მოსაზრება":"",
      desk.assignment?.[channel]?.suggestion?"რედაქტორის რჩევა":"",
      desk.assignment?.[channel]?.mandatory?"სავალდებულო შესწორება":"",
      desk.sourceOffers?.some(o=>o.channels.includes(channel))?"საერთო მასალის შეთავაზება":""].filter(Boolean)
    if(!decisions.length && !final)return []
    const key=(d:typeof original)=>d.posts.map(p=>[p.concept,p.date,p.format])
    const result=final ? JSON.stringify(key(final))===JSON.stringify(key(original))?"თარიღები, ფორმატები და ჩანაფიქრები უცვლელია":"შეიცვალა თარიღი, ფორმატი ან ჩანაფიქრი" : "პირველი ვერსია"
    return [SOCIAL_CHANNEL_NAMES[channel]+" · "+decisions.join(" / ")+" · "+result]
  })??[]
  const check=state.followup
  const followup=check?.keys.length ? '<section><h2>რედაქტორის დავალება ავტორებს</h2>'+
    para("გადამოწმდა "+check.keys.length+" მონახაზი. შესწორდა "+check.resolved.length+".")+
    list(check.unresolved.map(u=>[posts.outline?.posts[Number(u.key.slice(1))-1]?.title,u.reason,u.question].filter(Boolean).join(" · ")))+
    list(check.failed.map(k=>"გადამოწმება ვერ დასრულდა · "+posts.outline?.posts[Number(k.slice(1))-1]?.title))+'</section>' : ''
  const name=escapeHtml(state.name)
  return '<!doctype html><html lang="ka"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<title>'+name+' · UNDA</title><style>'+
    '*{box-sizing:border-box}body{background:#141616;color:#f5f6f3;font:16px/1.7 system-ui,sans-serif;margin:0 auto;padding:4vh 5vw 9vh;max-width:1000px;overflow-wrap:anywhere}'+
    'h1,h2,h3{line-height:1.45;margin:.7em 0}h1{font-size:clamp(1.55rem,4vw,2.2rem)}h2{font-size:1.32rem}h3{font-size:1rem}p,li{white-space:pre-line}'+
    'article,section{padding:clamp(16px,3vw,32px);border:1px solid #383f3e;background:#1c1f1f;border-radius:16px;margin:1.5em 0}'+
    'summary,small,h3{color:#94e0c9}summary{cursor:pointer}ul{padding-left:1.35em}li{margin:.55em 0}.copy{border-left:2px solid #94e0c9;padding-left:1em}footer{color:#bcc7c5;font-size:.88rem}'+
    '</style><main><small>UNDA · კერძო ექსპერიმენტი</small><h1>'+name+' · '+escapeHtml(week)+' — '+day(week,6)+'</h1>'+
    '<p>'+stages[state.stage]+' · დაგეგმვის თარიღი '+escapeHtml(state.plannedOn)+'</p>'+
    '<p>საცდელი ვერსია. მოქმედი გეგმა უცვლელია. მედია არ შექმნილა, კრედიტები არ ჩამოჭრილა და არაფერი გამოქვეყნებულა.</p>'+
    (proposal?'<section><h2>სტრატეგიული დირექტორი</h2>'+para(proposal.objective)+para(proposal.rationale)+
      '<h3>კვირის მიზანი</h3>'+para(brief?.goal)+para(brief?.audience)+
      list(proposal.channels.map(c=>c.channel+' · '+c.role+' — '+c.reason))+
      (state.weekly?.objective?para(state.weekly.objective.objective===brief?.goal?"რედაქციამ კვირის მიზანი უცვლელად მიიღო.":state.weekly.objective.objective):'')+'</section>':'')+
    (desk?'<section><h2>რედაქცია და არხები</h2>'+para(desk.confirmation?.lead)+list(editorialSummary(posts))+list(coordination)+
      (sharing?para('საერთო მასალის შეთავაზება · '+sharing.proposed+' / შეთანხმება · '+sharing.agreed):'')+
      para(posts.outline?.summary)+'</section>':'')+render+
    (posts.review?'<section><h2>შემოწმება</h2>'+para(posts.review.summary)+
      list(posts.review.issues.map(i=>(i.severity==="blocking"?"დასაზუსტებელია":"რეკომენდაცია")+' · '+
        (posts.outline?.posts[Number(i.postKey.slice(1))-1]?.title??i.postKey)+' — '+i.message))+'</section>':'')+
    followup+(quote && state.available!==undefined ? para("ტექსტის დასამტკიცებლად მზადაა "+state.available+" პოსტი "+quote.count+"-დან."):"")+
    (quote?'<section><h2>'+(quote.blocked.length?"ნაწილობრივი შეფასება":"წარმოების შეფასება")+' · '+quote.total+' კრედიტი</h2>'+
      list(quote.lines.map(l=>l.label+' × '+l.count+' · '+l.credits+' კრედიტი'))+list(quote.blocked)+
      para('ეს წინასწარი შეფასებაა. მოქმედი ბალანსი და ხელმისაწვდომობა არ შემოწმებულა.')+'</section>':'')+
    (desk?.sourceOffers?.length?'<details><summary>საერთო მასალის ვარიანტები</summary>'+list(desk.sourceOffers.map(o=>
      o.channels.map(c=>SOCIAL_CHANNEL_NAMES[c]).join(" / ")+" · "+o.description))+'</details>':'')+
    '</main><footer>მოდელის გამოძახება · '+usage.length+' &nbsp; მიღებული ტოკენები · '+tokens('input_tokens')+
    ' &nbsp; გენერირებული ტოკენები · '+tokens('output_tokens')+'</footer></html>'
}
