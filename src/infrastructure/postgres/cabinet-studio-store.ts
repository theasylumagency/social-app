import { orderView } from "./studio-order"
import { freshBrand, hasFreshCycle, startFresh } from "./studio-fresh"
import { earlierCycle, previousOrder } from "./studio-previous"
import { completeDesk } from "./editor-signoff"
import { PhotoInputError } from "./editor-photos"
import type { EditorDesk } from "../../lib/brand/weekly-editor"
import { editorHistory, editorStage } from "./editor-threads"
import { editWeek, runWeeklyEditor } from "./weekly-editor-store"
import { startDirectorTurn, runDirectorTurn, canDiscuss } from "./director-conversation"
import { researchScope, readChannelStudy, runChannelStudy, retryChannelStudy } from "./channel-study"
import { undoKind, reviewStudioStep, savedPresentations, restorePresentation } from "./studio-review"
import { createHash, randomUUID } from "node:crypto"
import type { Pool } from "pg"
import { currentWeek } from "../../application/dashboard/model"
import { parseDiscoveryInput, type DiscoveryPayload } from "../../blueprints/social/brand-discovery/model"
import { compileBrandKnowledge } from "../../blueprints/social/brand-discovery/knowledge"
import type { BrandMemory } from "../../blueprints/social/strategy/model"
import { publicSourceUrl } from "../../blueprints/social/brand-discovery/public-source-url"
import { NETWORKS, type ChannelStudy, type Network } from "../../blueprints/social/strategy/channel-study"
import { movieTiming } from "../../blueprints/social/weekly-planning/movie-timing"
import { isVideoFormat } from "../../blueprints/social/weekly-planning/production"
import { creativeExplorationEnabled } from "../models/runtime-policy"
import { heldDrafts, type StudioSnapshot, type StudioPreview } from "../../lib/brand/studio-model"
import { runBrandDiscovery } from "../../worker/brand-discovery"
import { runSocialStrategy } from "../../worker/social-strategy"
import { runWeeklyPlanning } from "../../worker/weekly-planning"
import { runWeeklyPosts } from "../../worker/weekly-posts"
import { readBrandDossier, readDiscovery, startPaidDiscovery, confirmDiscovery, retryDiscovery } from "./brand-discovery-store"
import { readStrategyView, proposeStrategy, approveStrategy, retryStrategy } from "./social-strategy-store"
import { approvePlanningRun, readPlanningView, beginWeeklyPlanning, retryPlanningRun } from "./weekly-planning-store"
import { beginWeeklyPosts } from "./weekly-posts-store"
import { replanPilot, studioEnabled, studioProfile, withinStudio } from "./studio-access"

const headers = { "Cache-Control": "private, no-store" }
const error = (status: number, message: string) => Response.json({ message }, { status, headers })
const stale = () => error(409, "მონაცემები შეიცვალა. განაახლეთ გვერდი და გადაამოწმეთ მიმდინარე ეტაპი.")
const unavailable = "მომზადება შეჩერდა. შენახული ეტაპიდან შეგიძლიათ გააგრძელოთ."
const busy = (s?: string) => s === "queued" || s === "running"

// A progress card is a projection of completed stages. Never serialize a
// partially written response, source corpus, link parameters or raw account.
function label(value:unknown, limit:number) {
  if (typeof value!=="string") return
  const text=value.trim().replace(/\s+/gu," ")
  if (!text || text.length>limit || /[<>\p{Cc}\p{Cf}@]|https?:|www\.|(?:token|api[_-]?key|password|secret)\s*[=:]/iu.test(text)) return
  return text
}
function domain(url:string) {
  const publicUrl=publicSourceUrl(url)
  return publicUrl ? new URL(publicUrl).hostname.replace(/^www\./,"") : null
}
function progressPreview(payload:DiscoveryPayload):StudioPreview|undefined {
  const review=payload.marketReview
  const offers:StudioPreview["offers"]=[]
  const firstDecision=payload.buyerResearch?.decisions[0]
  const question=label(firstDecision?.question,240)
  // Show dated observations separately. An advertised price is not a quote.
  // Do not compute a difference between items that may have different terms.
  if (review) {
    const own=domain(payload.input.website)
    const price=payload.prices?.find(p=>firstDecision?.priceIds.includes(p.id) && p.kind==="listed") ??
      payload.prices?.find(p=>p.kind==="listed")
    const product=label(price?.name,120)
    const brand=label(payload.understanding?.name,120)
    if (own && brand && price && product && domain(price.url)===own && price.evidence?.trim() &&
        /^\d{1,12}(?:\.\d{1,4})?$/.test(price.amount) && /^[A-Z]{3}$/.test(price.currency) &&
        Number.isFinite(Date.parse(price.capturedAt))) {
      offers.push({name:brand,offer:product,price:price.amount+" "+price.currency,source:own,capturedAt:price.capturedAt})
    }
    for (const peer of review.local) {
      if (offers.length===3) break
      const source=domain(peer.url), name=label(peer.name,120), offer=label(peer.offer,450)
      if (!source || source===own || !name || !offer || !Number.isFinite(Date.parse(review.checkedAt))) continue
      offers.push({name,offer,price:label(peer.price,160)??null,source,capturedAt:review.checkedAt})
    }
  }
  if (question?.endsWith("?")) return {offers,question}
  return offers.length ? {offers} : undefined
}

async function connectedNames(pool:Pool,owner:string,brand:string,active:Network[]) {
  if (!active.includes("facebook")) return
  const result=await pool.query<{page:string; username:string|null}>([
    "SELECT f.page->>'name' page, g.account->>'username' username FROM facebook_spaces f",
    "LEFT JOIN ig_trial_connections g ON g.owner_id=f.owner_id AND g.brand_id=f.brand_id",
    "AND g.page_id=f.page->>'id' AND g.account->>'id' ~ '^[1-9][0-9]*$'",
    "WHERE f.owner_id=$1 AND f.brand_id=$2 AND f.expires_at IS NULL AND f.page->>'id' ~ '^[1-9][0-9]*$' LIMIT 2",
  ].join(" "),[owner,brand])
  if (result.rows.length!==1) return
  const {page,username}=result.rows[0]!
  const facebook=label(page,120)
  const instagram=active.includes("instagram") && username && /^[a-z0-9_.]{1,30}$/i.test(username) ? "@"+username : undefined
  if (facebook || instagram) return {...(facebook?{facebook}:{}),...(instagram?{instagram}:{})}
}

function previousReports(revision:number,study:ChannelStudy|undefined):StudioSnapshot["previousResearch"] {
  if (study?.status!=="ready" || !study.active?.length || !study.active.every(c=>NETWORKS.includes(c)) ||
      !Array.isArray(study.reports) || study.reports.length!==NETWORKS.length ||
      !NETWORKS.every(c=>study.reports.some(r=>r.channel===c && r.connected===study.active.includes(c)))) return
  return {revision,active:study.active,reports:study.reports.map(({channel,connected,summary,evidence,advice,unknown})=>
    ({channel,connected,summary,evidence,advice,unknown}))}
}

// Compare only with the immediately preceding reviewed scope. The prior
// assessments are for the owner, never part of the next model's input.
async function archivedReports(pool:Pool,owner:string,brand:string,id:string,revision:number,current:ChannelStudy) {
  const result=await pool.query<{research:ChannelStudy}>([
    "SELECT e.payload->'paidResearch' research FROM brand_discovery_events e",
    "JOIN brand_discovery_sessions d ON d.id=e.session_id",
    "WHERE d.owner_user_id=$1 AND d.brand_id=$2 AND d.id=$3 AND d.revision=$4",
    "AND e.kind='studio-reverted' AND e.revision=d.revision-1 AND e.payload->'input'=d.payload->'input'",
    "AND e.payload#>>'{presentation,version}'='1' AND e.payload#>>'{presentation,revision}'=e.revision::text",
    "AND e.payload#>>'{paidResearch,status}'='ready' LIMIT 2",
  ].join(" "),[owner,brand,id,revision])
  const previous=result.rows.length===1 ? result.rows[0]?.research : undefined
  return previous && previous.key!==current.key ? previousReports(revision-1,previous) : undefined
}

async function load(pool: Pool, owner: string, brand: string, week: string, pilot:boolean) {
  const [open, view, planning] = await Promise.all([
    readDiscovery(pool, owner, undefined, brand), readStrategyView(pool, owner, brand),
    readPlanningView(pool, owner, brand, week),
  ])
  const dossier = !open && planning.basis ? await readBrandDossier(pool,owner,brand) : null
  const study = open ?? (dossier && { id:dossier.sessionId, revision:dossier.revision, status:"confirmed" as const, payload:dossier.payload })
  const scope=study?.status==="confirmed" ? null : await researchScope(pool,owner,brand)
  const choice=open?.payload.paidResearch
  const selecting=scope && (!choice || choice.key!==scope.key || !scope.active.length)
  const names=selecting ? await connectedNames(pool,owner,brand,scope.active) : undefined
  const intake=selecting ?
    {active:scope.active,previous:!!open?.payload.presentation,changed:!!choice,...(names?{names}:{})} : null
  const channelStudy=study?.status==="confirmed" ? await readChannelStudy(pool,owner,brand) :
    !intake && open?.status==="ready" && choice?.status==="ready" ? choice : null
  const stage=open?.step==="profiles"&&!open.payload.buyerResearch?"buyer_decision":
    open?.step==="audiences"&&open.payload.marketReview===undefined?"market_review":
    open?.step==="audiences"&&choice?.status==="queued"?"specialists":
    open?.step==="goals"?"presentation":open?.step
  const tracking=!intake&&open&&stage&&(busy(open.status)||open.status==="failed")?(await pool.query<{attempts:number;elapsed:number}>(`
    SELECT (count(*) FILTER (WHERE r.step=$3))::int attempts,
      greatest(0,floor(extract(epoch FROM now()-d.updated_at)))::int elapsed
    FROM brand_discovery_sessions d LEFT JOIN brand_discovery_model_runs r ON r.session_id=d.id AND r.revision=d.revision
    WHERE d.id=$1 AND d.owner_user_id=$2 AND d.brand_id=$4 GROUP BY d.updated_at`,[open.id,owner,stage,brand])).rows[0]:undefined
  const archive=study && study.revision>1 && !busy(study.status) ? await savedPresentations(pool,owner,brand,study.id) : []
  let previousResearch:StudioSnapshot["previousResearch"]
  if (open?.status==="ready" && choice?.status==="ready" && open.payload.presentation?.revision===open.revision) {
    if (intake?.changed) {
      const previous=previousReports(open.revision,choice)
      if (previous) previousResearch={...previous,document:open.payload.presentation}
    } else if (archive.some(e=>e.revision===open.revision-1)) {
      previousResearch=await archivedReports(pool,owner,brand,open.id,open.revision,choice)
    }
  }
  const preview = view.latest?.id===study?.id && !!view.latest && !view.latest.payload.basis.confirmedAt && !view.latest.payload.council
  const actionable=channelStudy?.status==="ready" && channelStudy.active.length>0
  const strategy=preview || study?.status!=="confirmed" || (!actionable ||
    view.latest?.payload.channelStudy?.key!==channelStudy.key) ? null : view.latest
  // A free study can have a provisional run even before the owner reviews
  // its basis. An interrupted run must not mask those two decisions.
  const provisional = strategy && strategy.id===study?.id && strategy.id===planning.run?.id
    && (study.status!=="confirmed" || strategy.status!=="approved")
  const run = !strategy || provisional || planning.stale || strategy.status!=="approved" || (planning.run && planning.run.id===study?.id && (preview||strategy?.id!==study.id)) ? null : planning.run
  const posts = !run || provisional || planning.posts?.payload.outlineOnly ? null : planning.posts ?? null
  const deskStage=run && !intake ? editorStage(run,posts) : undefined
  const writable=studioEnabled() && actionable
  const editor:EditorDesk|undefined=run && deskStage && planning.desk ? {
    stage:deskStage,writable,...planning.desk,turns:await editorHistory(pool,run,posts,deskStage,writable),
    ...(run.payload.review?.concerns.some(c=>c.severity==="blocking") ||
        posts?.payload.review?.issues.some(i=>i.severity==="blocking") ? {blocked:true} : {}),
  }:undefined
  if(run && editor)await completeDesk(pool,run,posts,planning.preparation??[],editor,planning.reviewContext)
  if(run && posts && editor){
    const order=await orderView(pool,run,posts,editor)
    if(order){
      editor.order=order
      if(order.state!=="quote"){
        for(const turn of editor.turns)delete turn.action
      }
    }
  }
  const previous=await previousOrder(pool,run)
  const freshEligible=brand===freshBrand && pilot && writable && !intake && study?.status==="confirmed" &&
    strategy?.status==="approved" && run?.status==="ready" && posts?.status==="ready" &&
    editor?.order?.state==="done" && !editor.turns.some(t=>t.status==="pending"||t.action==="apply")
  const canStartFresh=freshEligible && !await hasFreshCycle(pool,owner,brand)
  const earlier=study && !canStartFresh && brand===freshBrand ? await earlierCycle(pool,owner,brand,study.id) : undefined
  const canReplan=pilot && !previous && writable && !intake && study?.status==="confirmed" &&
    strategy?.status==="approved" && !!strategy.payload.proposal?.weeklyBrief && run?.status==="ready" &&
    posts?.status==="ready" && editor?.order?.state==="done" && !editor.turns.some(t=>t.status==="pending")
  // An undo can reactivate the same paid plan. A tab from before the fork
  // must not be able to issue its original command a second time.
  const token = createHash("sha256").update(JSON.stringify([brand, week, planning.history[0]?.version, study?.id, study?.revision, study?.status,
    scope?.key, open?.updatedAt, channelStudy?.key,channelStudy?.status,channelStudy?.reports.length, strategy?.id, strategy?.revision, strategy?.status, strategy?.updatedAt, strategy?.payload.conversation?.at(-1)?.id, strategy?.payload.conversation?.at(-1)?.status,
    run?.id, run?.version, run?.status, run?.updatedAt, posts?.status, posts?.updatedAt,editor?.turns,editor?.requests,editor?.texts,editor?.recheck,editor?.order])).digest("hex")
  const held = heldDrafts(posts, studioEnabled() && creativeExplorationEnabled() && !planning.stale &&
    study?.status === "confirmed" && strategy?.status === "approved" && !!run && run.id === posts?.runId &&
    ["ready","approved"].includes(run.status) && !run.payload.review?.concerns.some(c => c.severity === "blocking"))
  return { week, token, scope, intake, study, stage, tracking, archive, previousResearch, channelStudy, actionable, strategy, run, posts, planning, held, preview, editor, previous, canReplan, canStartFresh, earlier }
}
type State = Awaited<ReturnType<typeof load>>

// Studio shows only the director's choice. Never forward a council draft or raw quotations.
function memoryExcerpt(memory: BrandMemory | null | undefined) {
  if (!memory) return {}
  const { audience, moment, desiredFeeling, reason, voice, test, reconsiderIf } = memory
  return { brandMemory: { audience, moment, desiredFeeling, reason, voice, test, reconsiderIf } }
}

function present(state: State): StudioSnapshot {
  const {week, token, study, strategy, run, posts, planning, held}=state
  const canUndo=(!state.editor?.order||state.editor.order.state==="quote")&&(!posts||posts.payload.studioReview)&&(!strategy||strategy.status!=="proposed"||strategy.payload.council)&&!state.preview
    ?undoKind(state):null
  const plan = run?.payload.plan
  const paused=!!posts?.payload.studioPause
  // Keep evidence, the team's private production checklist and contingencies
  // on the server. The outline is an owner review, not a publication request.
  const outline = posts?.status === "ready" && !paused ? posts.payload.outline : null
  const notes: string[] = []
  const items = outline?.posts.flatMap((post, index) => {
    const advice = post.consideration
    if (advice && !state.editor) {
      const label = { test:"რეკლამის გამოცდა", observe:"დაკვირვება", skip:"რეკლამის გარეშე" }[advice.boost.decision]
      notes.push([post.title, advice.purchaseStep, label, advice.boost.reason, advice.boost.signal,
        advice.boost.study?.audience, advice.boost.study?.question, advice.boost.study?.stopRule,
        advice.series?.next, advice.series?.continueWhen, advice.series?.closeWhen].filter(Boolean).join(" · "))
    }
    const date = (state.editor?.order && state.editor.order.state!=="quote" ?
      state.editor.order.moves.find(m=>m.postKey==="p"+(index+1))?.to:undefined) ?? new Date(Date.parse(week + "T00:00:00Z") + post.dayOffset * 86400000).toISOString().slice(0,10)
    const cut = state.editor && isVideoFormat(post.format) ? posts?.payload.editorial?.scripts?.["p"+(index+1)] : undefined
    let end=0
    const soundPlan = cut && movieTiming(cut.segments,cut.script)?.segments.flatMap(({seconds,speech,soundCue})=>{
      const start=end
      end+=seconds
      return soundCue===undefined ? [] : [start+"–"+end+" წმ · "+(soundCue || (speech?"მხოლოდ საუბარი":"სიჩუმე"))]
    })
    return (posts?.payload.copies["p"+(index+1)]?.variants ?? []).map(v => ({
      channel:v.channel, date, title:post.title, ...(state.editor ? {
        postKey:"p"+(index+1),format:post.format,caption:v.caption,frames:v.frames,script:v.script,
        onScreenText:v.onScreenText,copy:v.caption,visual:"",
        ...(soundPlan?.length && cut?.script===v.script ? {soundPlan}:{}),
        ...(planning.scenes?.["p"+(index+1)]?{scenes:planning.scenes["p"+(index+1)]!}:{}),
        ...(planning.visuals?.["p"+(index+1)]?{visualPreview:planning.visuals["p"+(index+1)]!}:{})
      } : {copy:[v.caption, ...v.frames.map(f => f.heading+"\n"+f.body),
        v.script, ...v.onScreenText].filter(Boolean).join("\n\n"), visual:post.visual.description}),
    }))
  }) ?? []
  if (outline && !state.editor) notes.push(...(posts?.payload.review?.issues.map(i => i.message) ?? []))
  const previous={...(state.previousResearch?{previousResearch:state.previousResearch}:{}),
    ...(state.earlier?{earlierCycle:state.earlier}:{}),...(state.canStartFresh?{canStartFresh:true as const}:{})}
  if(state.intake) return {
    ...previous,
    week,token,intake:state.intake,channelStudy:null,study:study?.status==="draft"?{
      id:study.id,revision:study.revision,status:"draft",summary:"",questions:[],prices:0,goals:[],error:null
    }:null, ...(state.archive.length?{archive:state.archive}:{}),strategy:null,plan:null,posts:null
  }
  const preview=study && state.tracking && busy(study.status) ? progressPreview(study.payload) : undefined
  const review=strategy?.payload.council?.clarification
  const note=review?.notes.at(-1)
  const earlier=strategy?.payload.previousProposal
  const knowledge=study?.payload.understanding && ["ready","confirmed"].includes(study.status)
    ? compileBrandKnowledge(study.payload) : undefined
  const experience=knowledge?.experience.map(({person,situation,before,during,after,alternative})=>
    ({person,situation,before,during,after,alternative}))
  const decisionGuides=knowledge?.decisionGuides.map(({category,decision,criteria,verify,limits})=>
    ({category,decision,criteria,verify,limits}))
  return { week, token, ...previous, ...(state.editor?{editor:state.editor}:{}),channelStudy:state.channelStudy, ...(state.archive.length?{archive:state.archive}:{}), ...(canUndo?{undo:canUndo}:{}),
    ...(state.previous?{previousOrder:state.previous}:{}),...(state.canReplan?{canReplan:true as const}:{}),
    study: study && { id:study.id, revision:study.revision, status:study.status,
      ...(decisionGuides?.length ? {decisionGuides} : {}),
      ...(experience?.length ? {experience} : {}),
      ...(state.stage ? {stage:state.stage}:{}),
      ...(state.tracking ? {progress:{...state.tracking,...(preview?{preview}:{}),
        sources:study.payload.sources.length,comparisons:(study.payload.marketReview?.local.length??0)+(study.payload.marketReview?.international.length??0),
        audiences:study.payload.hypotheses.length}}:{}),
      ...(study.payload.presentation ? {presentation:study.payload.presentation}:{}),
      ...(study.payload.ownerResponses ? {ownerResponses:study.payload.ownerResponses}:{}),
      summary:study.payload.understanding?.summary ?? "",
      questions:(study.payload.presentation?.questions ?? study.payload.understanding?.openQuestions ?? []).map(q => q.question),
      prices:study.payload.prices?.length ?? 0, goals:study.payload.goals.map(({id,title})=>({id,title})),
      error:study.status === "failed" ? ("error" in study&&study.error?study.error:unavailable) : null },
    strategy:strategy && { id:strategy.id, revision:strategy.revision, status:strategy.status,
      ...(canDiscuss(strategy) ? {canTalk:true} : {}),
      ...(strategy.payload.conversation ? {conversation:strategy.payload.conversation.map(({askedAt,...turn})=>turn)} : {}),
      ...(review && note && earlier ? {clarification:{
        statement:note.statement,receivedAt:note.receivedAt,
        previous:{revision:review.parentRevision, objective:earlier.objective, rationale:earlier.rationale,
          ...memoryExcerpt(earlier.brandMemory),
          ...(earlier.weeklyBrief?{brief:earlier.weeklyBrief}:{}),
          ...(review.previousDecision?{advice:review.previousDecision}:{})},
      }}:{}),
      ...(strategy.payload.council?.decision ? {advice:strategy.payload.council.decision}:{}),
      ...(strategy.payload.proposal?.weeklyBrief?{brief:strategy.payload.proposal.weeklyBrief}:{}),
      ...(["proposed","approved"].includes(strategy.status) ? memoryExcerpt(strategy.payload.proposal?.brandMemory) : {}),
      objective:strategy.payload.proposal?.objective ?? "", rationale:strategy.payload.proposal?.rationale ?? "",
      error:strategy.status === "failed" ? unavailable : null },
    plan:run && { id:run.id, version:run.version, status:run.status, objective:plan?.objective.objective ?? "",
      directions:plan?.contentDirections.map(d=>d.direction).filter(d=>d!==plan.objective.objective) ?? [],
      error:planning.stale && study?.status==="confirmed" && strategy?.status==="approved" ? "ამ გეგმის საფუძველი შეიცვალა. შეამოწმეთ სტრატეგია." :
        run.status === "failed" ? unavailable : null },
    posts:posts ? { ...planning.studio, status:paused?"review":posts.status, approved:!!posts.approvedAt,
      decisions:outline && !state.editor ? posts.payload.editorialDecisions??[] : [], ...(held ? {held} : {}), items,
      tasks:outline && !state.editor ? [...new Set((planning.preparation ?? []).filter(t=>!t.answer)
        .map(t=>[t.deadline,t.action].filter(Boolean).join(" · ")))] : [], notes,
      error:posts.status === "failed" ? unavailable : null } : null,
  }
}

// A queued draft is resumed on open after a process restart. No read creates a job.
// DB leases guard other processes. In-process deduplication avoids overlapping polls.
// Each model call can consume the remaining time in the worker's slice.
// Resume only a queued session that we advanced. Other workers own running leases.
async function finishResearch(pool:Pool, owner:string, id:string) {
  let previous=""
  while (studioEnabled()) {
    const row=await readDiscovery(pool,owner,id)
    if (!row || !busy(row.status) || row.updatedAt===previous || (previous && row.status!=="queued")) return
    previous=row.updatedAt
    await runBrandDiscovery(pool,owner,id)
  }
}
const active = new Set<string>()
function continueDraft(pool: Pool, owner: string, brand: string, state: State, dispatch: (work:()=>Promise<void>)=>void) {
  const { study, strategy, run, posts, planning } = state
  const talking=strategy?.payload.conversation?.at(-1)?.status==="pending"
  const editorPending=state.editor?.turns.at(-1)?.status==="pending"
  if(state.intake || posts?.payload.studioPause && !talking && !editorPending)return
  const job = study && busy(study.status) ? {id:study.id, work:finishResearch} :
    busy(state.channelStudy?.status) ? {id:brand,work:runChannelStudy} :
    strategy && talking ? {id:strategy.id,work:runDirectorTurn} :
    run && editorPending ? {id:run.id,work:runWeeklyEditor} :
    strategy && busy(strategy.status) ? {id:strategy.id, work:runSocialStrategy} :
    run && !planning.stale && busy(run.status) ? {id:run.id, work:runWeeklyPlanning} :
    run && !planning.stale && busy(posts?.status) ? {id:run.id, work:runWeeklyPosts} : null
  if (!job || !studioEnabled()) return
  const key = [owner,brand,job.id,job.work.name].join("/")
  if (active.has(key)) return
  dispatch(async () => {
    if (active.has(key)) return
    active.add(key)
    try {
      await withinStudio(owner, brand, async () => {
        if (studioEnabled() && await studioProfile(pool,owner,brand)) await job.work(pool,owner,job.id)
      })
    } catch { console.error("Studio draft interrupted. Its database lease permits recovery.") }
    finally { active.delete(key) }
  })
}

export async function cabinetStudio(pool: Pool, owner: string, form: FormData, dispatch:(work:()=>Promise<void>)=>void) {
  const brand = form.get("id"), action = form.get("action")
  if (typeof brand !== "string" || !brand || brand.length>160 || typeof action !== "string")
    return error(400, "შეამოწმეთ ბრენდი.")
  const profile = await studioProfile(pool,owner,brand)
  if (!profile) return error(403, "გადაამოწმეთ ბრენდი და გამოწერა.")
  return withinStudio(owner,brand,async()=>{
    const week=currentWeek()
    const pilot=replanPilot(profile.website,week)
    let state = await load(pool,owner,brand,week,pilot)
    const { study, strategy, run, posts, planning } = state
    if (action !== "studio.read") {
      if (!studioEnabled()) return error(503, "კვლევის მომზადება დროებით მიუწვდომელია.")
      if (form.get("expected") !== state.token || strategy?.payload.conversation?.at(-1)?.status==="pending") return stale()
      if(state.editor?.turns.some(t=>t.status==="pending"))return stale()
      const fresh=action==="studio.fresh" && state.canStartFresh
      const replan=action==="studio.replan" && state.canReplan
      if(state.editor?.order && state.editor.order.state!=="quote" && action!=="studio.editor" && !replan && !fresh)return stale()
      if(state.editor?.order && action==="studio.approve")return stale()
      const editorAction=["studio.produce","studio.reopen","studio.editor-recheck","studio.editor-material","studio.editor-texts","studio.editor","studio.editor-apply","studio.editor-dismiss","studio.editor-restore"].includes(action)
      if(!editorAction && state.editor?.turns.some(t=>t.action==="apply"))return stale()
      if (state.intake && action!=="studio.start" && action!=="studio.restore") return stale()
      if (!state.intake && [study,state.channelStudy,strategy,run,...(posts?.payload.studioPause?[]:[posts])].some(row => busy(row?.status))) return stale()
      try {
        if(fresh && study && strategy && run && posts && state.channelStudy && !planning.stale){
          const required=["id","expected","action","archive"]
          if(form.get("archive")!=="yes" || required.some(k=>form.getAll(k).length!==1) ||
              [...form.keys()].some(k=>!required.includes(k)))return stale()
          await startFresh(pool,owner,brand,{studyId:study.id,strategyId:strategy.id,runId:run.id,week,
            channelKey:state.channelStudy.key,updatedAt:run.updatedAt,strategyUpdatedAt:strategy.updatedAt,
            postsUpdatedAt:posts.updatedAt})
        } else if(editorAction && run && state.editor && !planning.stale && state.actionable){
          await editWeek(pool,{run,posts},state.editor,action,form)
        } else if(action==="studio.restore" && study?.status==="draft" && !strategy && !run) {
          const revision=Number(form.get("revision"))
          if(!state.archive.some(item=>item.revision===revision))return stale()
          await restorePresentation(pool,owner,brand,study,revision)
        } else if (action==="studio.undo" || action==="studio.write") {
          if(action==="studio.undo" && (!present(state).undo||form.get("undo")!==present(state).undo))return stale()
          if(action==="studio.write" && (!posts?.payload.studioPause || planning.stale))return stale()
          await reviewStudioStep(pool,owner,brand,state,action==="studio.write")
        } else if(action==="studio.approve" && run && !planning.stale && posts?.status==="ready" && !posts.approvedAt && form.get("approved")==="yes"){
          await approvePlanningRun(pool,owner,run.id,run.version)
        } else if (action === "studio.start" && state.intake && state.scope?.active.length && !strategy && !run) {
          const language = form.get("language")
          if (language !== "ka" && language !== "en") return error(400,"აირჩიეთ ენა.")
          const notes=[profile.name,profile.notes].filter(Boolean).join("\n")
          if ((!profile.website && notes.trim().length<40) || profile.website.length>500)
            return error(422,"ბრენდის გვერდზე დაამატეთ ვებსაიტი ან აღწერეთ ბიზნესი სულ მცირე 40 სიმბოლოთი.")
          const input = parseDiscoveryInput({website:profile.website,notes,language})
          if (!await startPaidDiscovery(pool,owner,brand,study,state.scope.key,input)) return stale()
        } else if (action === "studio.confirm" && study?.status==="ready" && state.actionable) {
          await confirmDiscovery(pool,owner,study.id,study.revision,form.getAll("goal"),study.payload.input.language,form.getAll("answer"),form.get("correction")??"")
        } else if (action === "studio.strategy" && study?.status==="confirmed" && state.actionable && !strategy) {
          await proposeStrategy(pool,owner,{id:randomUUID(),brandId:brand})
        } else if (action === "studio.talk" && strategy && canDiscuss(strategy) && study?.status==="confirmed" && state.actionable) {
          const comments=form.getAll("comment")
          const comment=comments[0]
          if (comments.length!==1 || typeof comment!=="string" || !comment.trim() || comment.length>3000 || comment.includes("\0"))
            return error(400,"შეტყობინება უნდა შეიცავდეს 1-დან 3000 სიმბოლომდე.")
          await startDirectorTurn(pool,owner,brand,strategy,comment.trim())
        } else if (action === "studio.accept" && strategy?.status==="proposed" && study?.status==="confirmed") {
          if (form.has("comment")) return error(400,"დაზუსტებისთვის გაესაუბრე სტრატეგიულ დირექტორს.")
          await approveStrategy(pool,owner,brand,strategy.id,strategy.revision)
        } else if (replan && run && !planning.stale) {
          if([...form.keys()].some(k=>!["id","expected","action"].includes(k)) ||
            ["id","expected","action"].some(k=>form.getAll(k).length!==1))return stale()
          await beginWeeklyPlanning(pool,owner,{id:randomUUID(),brandId:brand,week,replan:true,
            parentId:run.id,parentVersion:run.version})
        } else if (action === "studio.week" && strategy?.status==="approved" && !run && study?.status==="confirmed") {
          const priority = form.get("priority") ?? ""
          if (typeof priority !== "string" || priority.length>1200) return error(400,"პრიორიტეტი შეამოკლეთ.")
          await beginWeeklyPlanning(pool,owner,{id:randomUUID(),brandId:brand,week,priority})
        } else if (action === "studio.posts" && run && ["ready","approved"].includes(run.status) && !posts && !planning.stale) {
          if (run.payload.review?.concerns.some(c=>c.severity==="blocking")) return error(422,"ჯერ გეგმის შენიშვნებია გადასახედი.")
          await beginWeeklyPosts(pool,owner,run.id,run.version)
        } else if (action === "studio.retry-held" && run && posts && state.held?.canRetry) {
          // The expected studio token covers the server snapshot. The batch lock checks it again.
          await beginWeeklyPosts(pool,owner,run.id,run.version,{heldAt:posts.updatedAt})
        } else if (action === "studio.retry") {
          if (study?.status==="failed") await retryDiscovery(pool,owner,study.id,study.revision)
          else if (state.channelStudy?.status==="failed") await retryChannelStudy(pool,owner,brand)
          else if (strategy?.status==="failed") await retryStrategy(pool,owner,brand,strategy.id)
          else if (run?.status==="failed" && !planning.stale) await retryPlanningRun(pool,owner,run.id,run.version)
          else if (run && posts?.status==="failed" && !planning.stale) await beginWeeklyPosts(pool,owner,run.id,run.version,true)
          else return stale()
        } else return stale()
      } catch(e) {
        if(e instanceof PhotoInputError)return error(422,e.message)
        return error(409,"ეტაპი ვერ შესრულდა. გადაამოწმეთ მონაცემები და სცადეთ მოგვიანებით.")
      }
      state = await load(pool,owner,brand,week,pilot)
    }
    continueDraft(pool,owner,brand,state,dispatch)
    return Response.json(present(state),{headers})
  })
}
