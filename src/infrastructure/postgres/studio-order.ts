import { randomUUID } from "node:crypto"
import type { Pool,PoolClient } from "pg"
import type { EditorDesk } from "../../lib/brand/weekly-editor"
import type { OrderView } from "../../lib/brand/production-order"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import type { PostsBatch } from "../../blueprints/social/weekly-planning/posts"
import { currentMourningDeclarations } from "../../blueprints/social/calendar/declarations.server"
import { orderPlan } from "../../application/weekly-planning/order-plan"
import { preparationView } from "../../application/weekly-planning/preparation"
import { readVisualPolicy } from "../../application/visuals/policy"
import { validWeeklyChannels } from "./channel-study"
import { reviewTexts } from "./editor-signoff"
import { listPostAssets,readWeeklyPosts } from "./weekly-posts-store"
import { lockedVisualWallet } from "./visual-credit-store"
import { workspaceReserve } from "./illustration-reserve-store"
import { allocate, cost, fingerprint, projection, type ProductionOrder } from "./order-record"

function check(value:unknown):asserts value {
  if(!value)throw Error("Changed weekly order")
}

export async function existingOrder(c:PoolClient,id:string) {
  const row=await c.query<{payload:ProductionOrder}>(`SELECT payload FROM weekly_planning_events
    WHERE run_id=$1 AND kind='studio-order' ORDER BY id DESC LIMIT 1`,[id])
  return row.rows[0]?.payload
}

// The owner can withdraw exactly the latest text receipt. Append an event so
// history, materials, costs, previous receipts and all nine drafts survive.
export async function reopenDrafts(c:PoolClient,run:PlanningRun,posts:PostsBatch,desk:EditorDesk){
  check(!posts.approvedAt && run.status==="ready" && desk.texts?.approved && !await existingOrder(c,run.id))
  const assets=await listPostAssets(c,run.ownerId,run.id)
  const {summary}=await reviewTexts(c,run,posts,preparationView(run,posts.payload,assets),desk.turns)
  check(fingerprint(summary)===fingerprint(desk.texts))
  const result=await c.query(`INSERT INTO weekly_planning_events(run_id,kind,payload)
    SELECT e.run_id,'editor-reopened',jsonb_build_object('by',$2::text,'receipt',e.id::text)
    FROM weekly_planning_events e
    WHERE e.run_id=$1 AND e.kind='editor-texts' AND e.payload->>'by'=$2
      AND NOT EXISTS(SELECT 1 FROM weekly_planning_events r WHERE r.run_id=e.run_id AND r.id>e.id
        AND (r.kind='studio-posts-reverted' OR r.kind='editor-reopened' AND r.payload->>'receipt'=e.id::text))
    ORDER BY e.id DESC LIMIT 1`,[run.id,run.ownerId])
  check(result.rowCount===1)
}

async function build(c:PoolClient,run:PlanningRun,posts:PostsBatch,desk:EditorDesk) {
  const profile=await c.query<{workspace:string;today:string;film:boolean}>(`
    SELECT w.id AS workspace,to_char(now() AT TIME ZONE 'Asia/Tbilisi','YYYY-MM-DD') AS today,
      EXISTS(SELECT 1 FROM reel_worker WHERE last_seen>now()-interval '90 seconds') AS film
    FROM workspaces w JOIN brands b ON b.workspace_id=w.id
    WHERE w.owner_user_id=$1 AND b.id=$2 FOR UPDATE OF w`,[run.ownerId,run.brandId])
  const workspace=profile.rows[0]?.workspace
  check(workspace)
  const {today,film}=profile.rows[0]!
  const access={userId:run.ownerId,workspaceId:workspace}
  const wallet=await lockedVisualWallet(c,access)
  const assets=await listPostAssets(c,run.ownerId,run.id)
  const tasks=preparationView(run,posts.payload,assets)
  const {summary,receipts}=await reviewTexts(c,run,posts,tasks,desk.turns)
  const plan=orderPlan(run,posts.payload,assets,today,currentMourningDeclarations())
  const {work,count,total,lines,moves,reused}=plan
  const channels=Array.from(new Set(posts.payload.outline!.posts.flatMap(p=>p.channels.map(t=>t.channel))))
  const blocked=[...plan.blocked]
  const videos=work.filter(t=>t.type==="movie")
  const needsImages=work.some(t=>t.type==="image")
  const balance=wallet.availableCredits
  if(!wallet.period)blocked.push("გადაამოწმე გამოწერის ვადა.")
  if(needsImages && !readVisualPolicy().enabled)blocked.push("სურათების მომზადება დროებით შეჩერებულია.")
  if(videos.length && !film)blocked.push("ვიდეოგუნდი დროებით მიუწვდომელია. ცოტა ხანში განაახლე გვერდი.")
  if(videos.length && wallet.period && balance>=total){
    const floor=await workspaceReserve(c,workspace,wallet.period.end)
    if(balance-total<floor.total)blocked.push("ვიდეოების შექმნის შემდეგ ამ პერიოდის ილუსტრაციებისთვის საკმარისი კრედიტები აღარ დაგრჩება. რედაქტორთან შეგიძლია განიხილო სხვა ფორმატი.")
  }
  if(!count || desk.blocked || summary.available+summary.approved!==summary.total ||
     tasks.some(t=>!t.answer && (t.invalid||t.owner==="brand"||t.id.endsWith("-original"))))
    blocked.push("მონახაზებში დარჩენილ საკითხებს რედაქტორთან ერთად გადაამოწმე.")
  if(!await validWeeklyChannels(c,run.ownerId,run.id,channels))
    blocked.push("არხების კავშირი შეიცვალა. გადაამოწმე დაკავშირებული გვერდები.")
  const revision=fingerprint([posts.payload.outline,posts.payload.copies,assets])
  const period=wallet.period?.end.toISOString()??""
  const quoted=fingerprint(["commission-v1",run.id,run.version,run.ownerId,run.brandId,run.week,
    run.updatedAt,posts.updatedAt,today,workspace,period,balance,summary,revision,plan,blocked])
  const view:OrderView={state:"quote",quoted,count,total,balance,lines,moves,reused,
    blocked:[...new Set(blocked)],finished:0,units:work.length,spent:0,media:[]}
  return {view,plan,revision,channels,receipts,summary,workspace,period,sandbox:!!wallet.period?.sandboxOrder,funds:wallet.spendable}
}

// A read can display a new month's entitlement without applying grants or
// expirations. Admission repeats the whole calculation under the writer locks.
export async function orderView(pool:Pool,run:PlanningRun,posts:PostsBatch,desk:EditorDesk) {
  if(desk.stage!=="copy"||!desk.texts||run.status!=="ready"||posts.approvedAt)return
  const c=await pool.connect()
  try{
    await c.query("BEGIN")
    const saved=await existingOrder(c,run.id)
    if(saved)return projection(saved)
    if(desk.texts.approved+desk.texts.available!==desk.texts.total && !desk.texts.approved)return
    // readPlanningView intentionally redacts private production notes.
    const batch=await readWeeklyPosts(c,run.ownerId,run.id)
    check(batch && batch.updatedAt===posts.updatedAt && batch.payload.outline)
    return (await build(c,run,batch,desk)).view
  }finally{
    try{await c.query("ROLLBACK")}finally{c.release()}
  }
}

// Caller owns the plan/brand + batch locks and verified the editor conversation.
export async function commission(c:PoolClient,run:PlanningRun,posts:PostsBatch,desk:EditorDesk,form:FormData){
  check(run.status==="ready" && posts.status==="ready" && posts.step==="ready" && !posts.approvedAt &&
    posts.payload.studioReview && !posts.payload.studioPause && !posts.payload.outlineOnly &&
    !posts.payload.heldConcepts?.length && desk.order?.state==="quote" && !desk.order.blocked.length &&
    !desk.turns.some(t=>t.action==="apply" || t.status==="pending") &&
    form.getAll("approved").length===1 && form.get("approved")==="yes" &&
    form.getAll("quoted").length===1 && form.get("quoted")===desk.order.quoted &&
    !await existingOrder(c,run.id))
  const {view,plan,revision,channels,receipts,summary,workspace,period,sandbox,funds}=await build(c,run,posts,desk)
  check(view.quoted===form.get("quoted") && !view.blocked.length && period && view.total<=view.balance &&
    view.total===plan.work.reduce((s,t)=>s+cost(t),0) && view.total===plan.lines.reduce((s,l)=>s+l.credits,0) &&
    summary.total>0 && summary.approved+receipts.length===summary.total)
  const holds=allocate(plan.work,funds)
  if(receipts.length)await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'editor-texts',$2::jsonb)",
    [run.id,JSON.stringify({by:run.ownerId,receipts})])
  const order:ProductionOrder={id:randomUUID(),workspace,period,sandbox,revision,channels,estimate:view,
    attached:plan.attached,state:plan.work.length?"working":"done",
    items:plan.work.map((item,i)=>({...item,job:randomUUID(),status:"waiting",holds:holds[i]!}))}
  await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'studio-order',$2::jsonb)",
    [run.id,JSON.stringify(order)])
}
