import { commission,existingOrder,reopenDrafts } from "./studio-order"
import { recheckTeamPosts, type TeamRecheck, type TeamFeedback } from "../../application/weekly-planning/team-recheck"
import { checkedScope, editingAllowed, recheckKeys } from "./editor-recheck"
import type { TeamCheck } from "../../lib/brand/weekly-editor"
import { preparationView } from "../../application/weekly-planning/preparation"
import { readPhotos, savePhotos, materialContext } from "./editor-photos"
import { reviewTexts } from "./editor-signoff"
import { editorPreparation } from "../../lib/brand/editor-preparation"
import { listPostAssets } from "./weekly-posts-store"
import type { EditorMaterial } from "../../lib/brand/weekly-editor"
import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { Pool, PoolClient } from "pg"
import { currentWeek } from "../../application/dashboard/model"
import { consultWeeklyEditor, type EditorDecision } from "../../application/weekly-planning/editor-dialogue"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import type { PostsBatch } from "../../blueprints/social/weekly-planning/posts"
import type { EditorDesk, EditorTurn } from "../../lib/brand/weekly-editor"
import { confirmedBasis } from "./outline-sources"
import { weeklyContext } from "./team-context-cache"
import { weeklyAssistantScope } from "../../application/team/shared-assistant"
import { createTeamReasoner } from "./team-reasoner"
import { type BrandReasoner } from "../models/brand-reasoning"
import { DEFAULT_ROLE_MODEL, recheckModel } from "../models/runtime-policy"
import { requireChannelStudy } from "./channel-study"
import { readPlanningRun, recordPlanningModelRun } from "./weekly-planning-store"
import { readWeeklyPosts } from "./weekly-posts-store"
import { readStrategyView } from "./social-strategy-store"
import { studioBrand, studioProfile, freeGrant, studioEnabled } from "./studio-access"
import { editorHistory, editorRecord, editorRules, editorStage, type DraftVersion, type EditorRecord } from "./editor-threads"

function requireState(ok:unknown):asserts ok {
  if(!ok)throw Error("Editor draft version changed")
}

type Draft={run:PlanningRun;posts:PostsBatch|null}
type Locked=Draft & {c:PoolClient;history:EditorTurn[];editable:boolean;website:string}
// Hold a lock only for a read/commit, never while inference is in flight.
async function locked<T>(pool:Pool,shown:Draft,fn:(ctx:Locked)=>Promise<T>) {
  const {ownerId:owner,brandId:brand,id,week}=shown.run
  requireState(brand===studioBrand() && !freeGrant() && week===currentWeek())
  const c=await pool.connect()
  try {
    await c.query("BEGIN")
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",["brand-confirm:"+brand])
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",["weekly-plan:"+brand+":"+week])
    const profile=await studioProfile(c,owner,brand)
    requireState(profile)
    const current=await c.query(`SELECT r.payload,${editingAllowed} AS editable
      FROM weekly_planning_runs r WHERE r.id=$1 AND r.brand_id=$2 AND r.owner_user_id=$3 AND r.week_start=$4
      AND date_trunc('milliseconds',r.updated_at)=$5 AND r.status=$6 AND r.lease_token IS NULL
      AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id AND n.week_start=r.week_start
        AND n.version>r.version AND n.status<>'superseded') FOR UPDATE`,[id,brand,owner,week,shown.run.updatedAt,shown.run.status])
    requireState(current.rowCount)
    const run:PlanningRun={...shown.run,payload:current.rows[0].payload}
    const strategy=run.payload.socialStrategy
    requireState(strategy && (await readStrategyView(c,owner,brand)).active?.id===strategy.id)
    await requireChannelStudy(c,owner,brand,strategy)
    const batch=await c.query(`SELECT payload,status,approved_at,updated_at,lease_token FROM weekly_post_batches WHERE run_id=$1 FOR UPDATE`,[id])
    const b=batch.rows[0]
    requireState(shown.posts ? b && b.updated_at.toISOString()===shown.posts.updatedAt && !b.lease_token &&
      b.status===shown.posts.status && (b.approved_at?.toISOString()??null)===shown.posts.approvedAt : !b)
    const posts=shown.posts?{...shown.posts,payload:b.payload}:null
    const stage=editorStage(run,posts)
    requireState(stage)
    const editable=run.status==="ready" && !posts?.approvedAt && !!current.rows[0].editable
    const history=await editorHistory(c,run,posts,stage,true)
    const result=await fn({c,run,posts,history,editable,website:profile.website})
    await c.query("COMMIT")
    return result
  } catch(e){await c.query("ROLLBACK");throw e}finally{c.release()}
}

async function save(c:PoolClient,id:string,data:EditorRecord){
  await c.query("UPDATE weekly_planning_events SET payload=$2::jsonb WHERE id=$1 AND kind='weekly-editor'",[id,JSON.stringify(data)])
}

function sameView(expected:EditorDesk,history:EditorTurn[]){
  requireState(isDeepStrictEqual(expected.turns,history))
}


async function scope(ctx:Locked){
  const {c,posts,run,history}=ctx
  if(!ctx.editable || !posts || editorStage(run,posts)!=="copy" ||
     history.some(t=>t.action==="apply"))return []
  const tasks=preparationView(run,posts.payload,await listPostAssets(c,run.ownerId,run.id))
  return recheckKeys(posts,(await reviewTexts(c,run,posts,tasks,history)).summary)
}

async function assignTeam(ctx:Locked,automatic:boolean) {
  const {run,posts,c,history}=ctx
  if(!posts || history.some(t=>t.status==="pending" || (automatic && t.team)))return false
  const keys=await scope(ctx)
  if(!keys.length)return false
  const turn:EditorTurn={id:randomUUID(),stage:"copy",team:true,title:"გუნდის გადამოწმება",
    question:"პასუხისმგებელმა რედაქტორმა გადასამოწმებელი ტექსტები ავტორებს დაუბრუნა.",
    status:"pending",teamCheck:{keys,resolved:[],unresolved:[],failed:[]}}
  const record:EditorRecord={turn,planAt:run.updatedAt,batchAt:posts.updatedAt}
  // Only a team turn on this exact revision retains teamCheck. Carry just
  // the affected authors' last rejected candidates, never a sibling or a
  // conversation as authority to make a claim.
  const prior=history.findLast(t=>t.teamCheck && !t.restored)
  if(prior){
    const source=(await editorRecord(c,run.id,prior.id))?.payload
    if(source?.rejected && source.planAt===run.updatedAt && source.batchAt===posts.updatedAt){
      record.rejected=Object.fromEntries(Object.entries(source.rejected).filter(([key])=>keys.includes(key)))
    }
  }
  await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'weekly-editor',$2::jsonb)",[run.id,JSON.stringify(record)])
  return true
}

// Called only at completion of a fresh paid drafting cycle. Reading a finished
// week never starts a new paid assignment. Polls may resume an already queued one.
export async function queueTeamRecheck(pool:Pool,owner:string,id:string) {
  if(!studioBrand() || freeGrant() || !studioEnabled())return false
  const run=await readPlanningRun(pool,owner,id)
  if(!run || run.brandId!==studioBrand() || run.status!=="ready")return false
  const posts=await readWeeklyPosts(pool,owner,id)
  if(!posts || editorStage(run,posts)!=="copy")return false
  return locked(pool,{run,posts},ctx=>assignTeam(ctx,true))
}

async function finishTeamCheck(pool:Pool,shown:Draft,last:EditorTurn,lease:string,
  injected:BrandReasoner|undefined,recheck:typeof recheckTeamPosts,previous:TeamFeedback) {
  const {run,posts}=shown
  const keys=last.teamCheck?.keys
  requireState(posts && keys?.length)
  const deadline=Date.now()+4*60_000+45_000
  // Use the existing role models and usage ledger, without a new execution or
  // publication grant. Do not start a request too late for the current lease.
  const teamContext=weeklyContext(pool,run)
  const reason:BrandReasoner=injected??(async call=>{
    if(Date.now()>=deadline)throw Error("Recheck time limit")
    return createTeamReasoner(pool, run.ownerId, log=>recordPlanningModelRun(pool,run.id,log),{
      teamContext,model:recheckModel(call.step),requestTimeoutMs:60000,reasoningEffort:"low"
    },weeklyAssistantScope(run.payload,async()=>(await confirmedBasis(pool,run)).payload))(call)
  })
  let answer:TeamRecheck|undefined
  let outcome:TeamCheck={keys,resolved:[],unresolved:[],failed:keys}
  try {
    const result=await recheck(run,structuredClone(posts.payload),[...keys],reason,previous)
    outcome=checkedScope(posts.payload,keys,result)
    answer=result
  } catch { /* Keep the exact held draft and make an explicit retry available. */ }
  await locked(pool,shown,async ctx=>{
    const {c}=ctx
    const row=await editorRecord(c,run.id,last.id)
    if(!row || row.payload.lease!==lease || row.payload.turn.status!=="pending")return
    const data=row.payload
    delete data.lease
    delete data.expires
    if(!answer || !isDeepStrictEqual(keys,await scope(ctx))){
      outcome={keys,resolved:[],unresolved:[],failed:keys}
    }else{
      // Technical failures retain the last known substantive review. Never
      // promote a rejected candidate to the public draft or an evidence receipt.
      const open=new Set([...outcome.unresolved.map(row=>row.key),...outcome.failed])
      const feedback=Object.entries({...data.rejected,...answer.feedback}).filter(([key])=>open.has(key))
      if(feedback.length)data.rejected=Object.fromEntries(feedback)
      else delete data.rejected
    }
    const success=outcome.resolved.length
    const failed=outcome.failed.length===keys.length
    data.turn={...last,teamCheck:outcome,status:failed?"failed":"done",
      reply:failed?"გადამოწმება ვერ დასრულდა. არსებული ვერსია შენახულია.":
        [success?"ხელახლა შევამოწმეთ და განვაახლეთ "+success+" პოსტის ტექსტი.":"",
          outcome.unresolved.length?"დარჩენილი შენიშვნები შესაბამის პოსტებთანაა.":"",
          outcome.failed.length?"ზოგიერთი ტექსტის გადამოწმება ვერ დასრულდა.":""].filter(Boolean).join(" ")}
    if(success && answer){
      const changed=await c.query(`UPDATE weekly_post_batches SET payload=$2::jsonb,
        updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond')
        WHERE run_id=$1 AND status='ready' AND step='ready' AND approved_at IS NULL
        AND lease_token IS NULL RETURNING updated_at`,[run.id,JSON.stringify(answer.payload)])
      requireState(changed.rowCount)
      data.previous={posts:posts.payload}
      // Compare against the exact text the client already saw. Project an
      // allowlist rather than exposing arbitrary fields of an internal copy.
      data.turn.teamBefore=Object.fromEntries(outcome.resolved.map(key=>[key,{
        variants:posts.payload.copies[key]!.variants.map(({channel,caption,frames,script,onScreenText})=>({
          channel,caption,frames:frames.map(({heading,body})=>({heading,body})),script,onScreenText
        }))
      }]))
      // A second successful handoff advances the entire batch timestamp.
      // Carry forward only already-visible comparisons for unchanged posts.
      // Never carry forward approvals, questions, private drafts or restore rights.
      for(const turn of ctx.history){
        if(!turn.team || !turn.applied || turn.restored || turn.status!=="done" || !turn.teamCheck)continue
        for(const key of [...turn.teamCheck.resolved,...(turn.teamCarried??[])]){
          const old=turn.teamBefore?.[key]
          if(!old || keys.includes(key))continue
          data.turn.teamBefore[key]=old
          const carried=data.turn.teamCarried??=[]
          if(!carried.includes(key))carried.push(key)
        }
      }
      data.batchAt=changed.rows[0].updated_at.toISOString()
      data.turn.applied=true
    }
    await save(c,row.id,data)
  })
}

export async function editWeek(pool:Pool,shown:Draft,desk:EditorDesk,action:string,form:FormData) {
  const photos=action==="studio.editor-material"?await readPhotos(form):[]
  await locked(pool,shown,async ({c,run,posts,history,editable,website})=>{
    if(action==="studio.editor" && desk.order && desk.order.state!=="quote"){
      sameView(desk,history.map(({action:_,...turn})=>turn))
    }else sameView(desk,history)
    requireState(desk.writable && !history.some(t=>t.status==="pending"))
    const id=run.id
    if(action==="studio.produce" || action==="studio.reopen"){
      requireState(desk.stage==="copy" && posts && !posts.approvedAt && run.status==="ready"
        && !history.some(t=>t.action==="apply"))
      if(action==="studio.reopen")await reopenDrafts(c,run,posts,desk)
      else await commission(c,run,posts,desk,form)
      return
    }
    if(action!=="studio.editor" && await existingOrder(c,id))throw Error("Production already started")
    if(action==="studio.editor-recheck"){
      requireState(desk.stage==="copy" && desk.recheck?.canStart &&
        await assignTeam({c,run,posts,history,editable,website},false))
      return
    }
    if(action==="studio.editor-material" || action==="studio.editor-texts"){
      requireState(posts && !posts.approvedAt && run.status==="ready" && !history.some(t=>t.action==="apply" && !(t.material && action==="studio.editor-texts")))
      const tasks=preparationView(run,posts.payload,await listPostAssets(c,run.ownerId,id))
      if(action==="studio.editor-texts"){
        requireState(desk.stage==="copy" && form.get("approved")==="yes" && form.getAll("approved").length===1)
        const {summary,receipts}=await reviewTexts(c,run,posts,tasks,history)
        requireState(receipts.length && isDeepStrictEqual(summary,desk.texts))
        await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'editor-texts',$2::jsonb)",
          [id,JSON.stringify({by:run.ownerId,receipts})])
        return
      }
      const mode=form.get("mode"),requestId=form.get("requestId")
      requireState(typeof requestId==="string" && requestId && form.getAll("requestId").length===1 && form.getAll("mode").length===1)
      const request=editorPreparation(tasks,posts,run).requests.find(r=>r.photo?.id===requestId)
      requireState(request?.photo && desk.requests.some(r=>r.photo?.id===requestId) && (mode==="unavailable" ||
          mode==="upload" || mode==="illustration" && request.photo.illustration || mode==="website" && request.photo.website && website))
      const turnId=randomUUID()
      const material:EditorMaterial={mode,postKeys:request.postKeys,requestId,uploaded:photos.length}
      const question={unavailable:"ფოტოები არ გვაქვს.",website:"მოძებნეთ შესაფერისი ფოტოები ჩვენს ვებგვერდზე.",
        illustration:"შემომთავაზეთ ილუსტრაციის ვარიანტი.",upload:"გიგზავნით ფოტოებს. ვადასტურებ, რომ ამ პოსტებისთვის მათი გამოყენების უფლება გვაქვს."}[mode]
      await savePhotos(c,run,turnId,material,photos)
      const turn:EditorTurn={id:turnId,stage:desk.stage,status:"pending",question,material,title:request.text.split("\n")[0]!}
      const record:EditorRecord={turn,planAt:run.updatedAt,batchAt:posts.updatedAt}
      await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'weekly-editor',$2::jsonb)",[id,JSON.stringify(record)])
      return
    }
    if(action==="studio.editor"){
      const raw=form.get("comment"),key=form.get("postKey")||""
      requireState(typeof raw==="string" && raw.trim() && raw.length<=3000 && !raw.includes("\0"))
      requireState(typeof key==="string" && (!key || /^p[1-9]\d{0,4}$/.test(key)))
      const post=key?posts?.payload.outline?.posts[Number(key.slice(1))-1]:undefined
      requireState(!key||post)
      const turn:EditorTurn={id:randomUUID(),stage:desk.stage,status:"pending",question:raw.trim(),
        ...(post?{postKey:key,title:post.title}:{})}
      const record:EditorRecord={turn,planAt:run.updatedAt,batchAt:posts?.updatedAt??null}
      const index=form.get("answerIndex")
      if(index!==null){
        // The studio token covers this server-rendered list. Never accept
        // question text, claims or evidence from a hidden form field.
        requireState(typeof index==="string" && /^(0|[1-9]\d*)$/.test(index) && form.getAll("answerIndex").length===1)
        const request=desk.requests[Number(index)]
        requireState(request && !request.photo && request.postKeys.length &&
          (request.postKeys.length===1 ? key===request.postKeys[0] : !key))
        record.answerTo={text:request.text,postKeys:request.postKeys}
      }
      await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'weekly-editor',$2::jsonb)",[id,JSON.stringify(record)])
      return
    }
    const turnId=form.get("turnId")
    requireState(typeof turnId==="string")
    const previous=history.find(t=>t.id===turnId)
    requireState(previous?.action && previous.stage===desk.stage)
    const row=await editorRecord(c,id,turnId)
    requireState(row)
    const data=row.payload
    if(action==="studio.editor-dismiss"){
      requireState(previous.action==="apply")
      delete data.proposal
      data.turn.dismissed=true
      return save(c,row.id,data)
    }
    const undo=action==="studio.editor-restore"
    requireState(editable && (undo?previous.action==="restore":action==="studio.editor-apply"&&previous.action==="apply"))
    requireState(!history.some(t=>t.action==="apply"&&t.id!==turnId))
    const next=undo?data.previous:data.proposal
    requireState(next)
    const before:DraftVersion=posts?{posts:posts.payload}:{plan:run.payload}
    if(posts){
      requireState(next.posts && !next.plan)
      const changed=await c.query(`UPDATE weekly_post_batches SET payload=$2::jsonb,
        updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond') WHERE run_id=$1
        AND approved_at IS NULL AND lease_token IS NULL RETURNING updated_at`,[id, JSON.stringify(next.posts)])
      data.batchAt=changed.rows[0].updated_at.toISOString()
    }else{
      requireState(next.plan && !next.posts)
      const changed=await c.query(`UPDATE weekly_planning_runs SET payload=$2::jsonb,
        updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond') WHERE id=$1 AND status='ready'
        RETURNING updated_at`,[id,JSON.stringify(next.plan)])
      data.planAt=changed.rows[0].updated_at.toISOString()
    }
    // Preserve both versions. A restore must match the exact published-to-studio version.
    if(undo){data.turn.restored=true;delete data.previous}
    else {data.turn.applied=true;data.previous=before;delete data.proposal}
    await save(c,row.id,data)
    await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,$2,$3::jsonb)",
      [id,undo?"editor-restored":"editor-applied",JSON.stringify({turnId,before})])
  })
}

// One-post change requests are enforced at the persistence boundary too.
function proposal(run:PlanningRun,posts:PostsBatch|null,turn:EditorTurn,result:EditorDecision,answerTo?:EditorRecord["answerTo"]):DraftVersion {
  requireState(result.preview?.length)
  if(!posts){
    requireState(!turn.postKey && !result.payload && (result.plan||result.instruction))
    const p=structuredClone(run.payload)
    if(result.plan){
      requireState(result.plan.id===p.plan?.id && result.plan.contentDirections.length===p.directions.length)
      p.plan=result.plan
      p.directions=p.directions.map((d,i)=>{
        const {direction,purpose,rationale}=result.plan!.contentDirections[i]!
        return {...d,direction,purpose,rationale}
      })
    }
    if(result.instruction)p.editorInstructions=[...(p.editorInstructions??[]),result.instruction]
    return {plan:p}
  }
  const next=result.payload,old=posts.payload
  requireState(next && !result.plan && next.outline && old.outline && next.outline.posts.length===old.outline.posts.length &&
    next.studioReview===old.studioReview && next.studioPause===old.studioPause && next.studioReviewed===old.studioReviewed &&
    isDeepStrictEqual(next.preparationEvidence,old.preparationEvidence) &&
    isDeepStrictEqual(Object.keys(next.copies).sort(),Object.keys(old.copies).sort()))
  old.outline.posts.forEach((post,i)=>{
    const key="p"+(i+1),candidate=next.outline!.posts[i]!
    requireState(post.format===candidate.format && candidate.dayOffset===post.dayOffset && isDeepStrictEqual(post.channels,candidate.channels))
    if((turn.postKey&&turn.postKey!==key)||(turn.material&&!turn.material.postKeys.includes(key))||(answerTo&&!answerTo.postKeys.includes(key)))
      requireState(isDeepStrictEqual(post,candidate)&&isDeepStrictEqual(old.copies[key],next.copies[key]))
  })
  return {posts:next}
}

export async function runWeeklyEditor(pool:Pool,owner:string,id:string,injected?:BrandReasoner,
  inspect:typeof materialContext=materialContext,recheck:typeof recheckTeamPosts=recheckTeamPosts){
  const run=await readPlanningRun(pool,owner,id)
  if(!run || run.brandId!==studioBrand() || freeGrant())return
  const posts=await readWeeklyPosts(pool,owner,id)
  const job=await locked(pool,{run,posts},async ({c,history,editable,website})=>{
    const last=history.at(-1)
    if(last?.status!=="pending")return
    const row=await editorRecord(c,id,last.id)
    if(!row || (row.payload.expires??0)>Date.now())return
    if(last.team && (row.payload.lease || !editable || !isDeepStrictEqual(last.teamCheck?.keys,
        await scope({c,run,posts,history,editable,website})))){
      // An expired team lease is a visible failure, never an unbounded paid loop.
      const data=row.payload
      delete data.lease
      delete data.expires
      data.turn.status="failed"
      if(data.turn.teamCheck)data.turn.teamCheck.failed=data.turn.teamCheck.keys
      await save(c,row.id,data)
      return
    }
    const lease=randomUUID()
    await save(c,row.id,{...row.payload,lease,expires:Date.now()+8*60_000})
    return {last,history:history.slice(0,-1),editable,lease,website,rejected:row.payload.rejected,
      answerTo:row.payload.answerTo,standing:await editorRules(c,owner,run.brandId)}
  })
  if(!job)return
  const {last,history,lease,standing}=job
  if(last.team)return finishTeamCheck(pool,{run,posts},last,lease,injected,recheck,job.rejected??{})
  let result:EditorDecision|undefined,patch:DraftVersion|undefined
  let material:Awaited<ReturnType<typeof materialContext>>|undefined
  try{
    const reason=injected??createTeamReasoner(pool, owner, log=>recordPlanningModelRun(pool,id,log),{
      teamContext:weeklyContext(pool,run),model:process.env.OPENAI_PLANNING_MODEL?.trim()||DEFAULT_ROLE_MODEL,reasoningEffort:"low",requestTimeoutMs:65000,maxOutputTokens:10000},weeklyAssistantScope(run.payload,async()=>(await confirmedBasis(pool,run)).payload))
    const requests=posts ? editorPreparation(preparationView(run,posts.payload,await listPostAssets(pool,owner,id)),posts,run).requests : []
    if(last.material){
      requireState(posts?.payload.outline)
      const request=requests.find(r=>r.photo?.id===last.material!.requestId)
      requireState(request && isDeepStrictEqual(request.postKeys,last.material.postKeys))
      const rows=request.postKeys.map(key=>posts.payload.outline!.posts[Number(key.slice(1))-1]!)
      const vision=injected??createTeamReasoner(pool, owner, log=>recordPlanningModelRun(pool,id,log),{
        model:process.env.OPENAI_BRAND_MODEL?.trim()||DEFAULT_ROLE_MODEL,singleAttempt:true,
        reasoningEffort:"low",requestTimeoutMs:35000,maxOutputTokens:1400})
      material=await inspect(pool,run,last.id,last.material,request,rows,job.website,vision)
    }
    const reply=await consultWeeklyEditor(run,posts,{question:last.question,history,standing,requests,editable:job.editable,
      ...(job.answerTo?{answerTo:job.answerTo}:{}),
      ...(material?{material}:{}),...(last.postKey?{postKey:last.postKey}:{})},reason)
    if(reply.decision==="change"){
      requireState(job.editable)
      patch=proposal(run,posts,last,reply,job.answerTo)
    }
    result=reply
  }catch{ /* A failed attempt is retryable; never manufacture an answer. */ }
  await locked(pool,{run,posts},async ({c,editable})=>{
    const row=await editorRecord(c,id,last.id)
    if(!row || row.payload.lease!==lease || row.payload.turn.status!=="pending")return
    const data=row.payload
    delete data.lease
    delete data.expires
    if(!result || patch&&!editable)data.turn={...last,status:"failed"}
    else{
      data.turn={...last,status:"done",decision:result.decision,reply:result.reply}
      if(material && data.turn.material && material.images.length){
        data.turn.material.sources=material.images.filter((item,i,all)=>all.findIndex(p=>p.page===item.page)===i)
      }
      if(patch){
        requireState(result.preview?.length)
        data.proposal=patch
        data.turn.preview=result.preview
        if(result.instruction)data.instruction=result.instruction
        if(result.permanent&&result.instruction)data.turn.permanent=true
        // A new proposal supersedes only the unaccepted preview. Questions do not change drafts.
        for(const t of history.filter(t=>t.action==="apply")){
          const prior=await editorRecord(c,id,t.id)
          if(prior){delete prior.payload.proposal;prior.payload.turn.dismissed=true;await save(c,prior.id,prior.payload)}
        }
      }
    }
    await save(c,row.id,data)
  })
}
