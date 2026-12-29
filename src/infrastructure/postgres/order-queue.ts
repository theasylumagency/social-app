import type { Pool, PoolClient } from "pg"
import { validWeeklyChannels } from "./channel-study"
import { type ProductionOrder, cost, fingerprint, saveOrder } from "./order-record"
import { listPostAssets, readWeeklyPosts } from "./weekly-posts-store"
import { studioProfile, withinStudio } from "./studio-access"
import { readVisualPolicy, VisualError } from "../../application/visuals/policy"
import { checkPilotLimits } from "./visual-generation-store"
import { visualCreditPeriod } from "./visual-credit-store"
import { currentWeek } from "../../application/dashboard/model"

type Item=ProductionOrder["items"][number]
type MovieStart=(c:PoolClient,owner:string,brand:string,jobId:string,concept:string,goal:string,refs:string[])=>Promise<boolean>
type Picked={event:string;owner:string;brand:string;run:string;workspace:string}
type Context=Picked & {c:PoolClient;order:ProductionOrder}

function stop(item:Item) {
  item.status="failed"
  item.holds=[]
}

// One durable dispatch per asset. A lost worker must never resubmit an
// ambiguous paid request. Provider outcomes settle in their normal ledgers.
async function collect({c,order,owner,brand,workspace}:Context) {
  const active=order.items.filter(item=>item.status==="active")
  if(!active.length)return
  const ids=active.map(item=>item.job)
  // The private worker does not run the general visual queue's expiry sweep.
  // Release only this order's abandoned leases. Never requeue a paid call.
  const images=active.filter(item=>item.type==="image").map(item=>item.job)
  if(images.length)await c.query(`UPDATE visual_generations SET status='failed',completed_at=now(),
      lease_token=NULL,lease_until=NULL,error_message='გენერაცია შეწყდა. კრედიტი არ ჩამოჭრილა.'
    WHERE id=ANY($1::uuid[]) AND brand_id=$2 AND workspace_id=$3 AND metadata->>'orderId'=$4
      AND status='pending' AND (lease_until<now() OR (started_at IS NULL AND created_at<now()-interval '30 minutes'))`,
    [images,brand,workspace,order.id])
  if(order.activeMovie)await c.query(`UPDATE reel_jobs SET state='unknown',updated_at=now()
    WHERE id=$1 AND owner_id=$2 AND brand_id=$3 AND profile->>'studioOrder'='true'
    AND state IN ('directing','rendering') AND updated_at<now()-interval '30 minutes'`,
    [order.activeMovie,owner,brand])
  const rows=await c.query<{id:string;status:string}>(`
    SELECT g.id,g.status FROM visual_generations g
      WHERE g.id=ANY($1::uuid[]) AND g.brand_id=$2 AND g.workspace_id=$3 AND g.metadata->>'orderId'=$4
    UNION ALL SELECT j.id,j.state FROM reel_jobs j WHERE j.id=ANY($1::uuid[])
      AND j.brand_id=$2 AND j.owner_id=$5 AND j.profile->>'studioOrder'='true'`,[ids,brand,workspace,order.id,owner])
  for(const item of active){
    const state=rows.rows.find(r=>r.id===item.job)?.status
    if(state==="ready"||state==="succeeded")item.status="ready"
    else if(!state || state==="failed" || state==="unknown")stop(item)
    if(item.type==="movie" && item.status!=="active")delete order.activeMovie
  }
}

async function image(ctx:Context,item:Extract<Item,{type:"image"}>){
  const {c,order,brand,workspace,run}=ctx
  const policy=readVisualPolicy()
  const reservation=item.holds[0]
  if(!policy.enabled || !reservation || reservation.credits!==1 || item.prompt.length>4000 || !item.prompt){
    stop(item)
    return
  }
  try{await checkPilotLimits(c,workspace)}catch(e){
    if(!(e instanceof VisualError))throw e
    if(e.code!=="pilot_pending_limit")stop(item)
    return
  }
  const target=item.targets[0]
  await c.query(`INSERT INTO visual_generations(id,workspace_id,brand_id,request_id,request_fingerprint,prompt,model,quality,
    aspect_ratio,request_kind,target,status,credit_fund,allowance_start,sandbox_order,metadata)
    VALUES($1,$2,$3,$1,$4,$5,$6,$7,$8,'generate',$9::jsonb,'pending',$10,$11,$12,$13::jsonb)`,
    [item.job,workspace,brand,fingerprint([order.id,item.id]),item.prompt,policy.model,policy.quality,item.aspectRatio,
      target?JSON.stringify({...target,runId:run}):null,reservation.fund,reservation.start,
      order.sandbox,JSON.stringify({orderId:order.id,overlay:item.overlay})])
  item.status="active"
  item.holds=[]
}

async function movie(ctx:Context,start:MovieStart) {
  const {c,order,run,brand,owner}=ctx
  if(order.activeMovie)return
  for(const item of order.items){
    if(item.type!=="movie"||item.status!=="waiting")continue
    const refs=item.references.map(id=>order.items.find(t=>t.id===id && t.type==="image"))
    if(!refs.length || refs.length>3 || refs.some(r=>!r || r.status==="failed")){
      stop(item)
      continue
    }
    if(refs.some(r=>r?.status!=="ready"))continue
    if((await c.query(`SELECT 1 FROM reel_jobs WHERE owner_id=$1 AND brand_id=$2 AND
       (state IN ('queued','directing','render','rendering') OR inspection IN ('queued','running'))`,[owner,brand])).rowCount)return
    // Hand the hold to the existing reel reservation in this same locked transaction.
    order.activeMovie=item.job
    item.status="active"
    item.holds=[]
    await saveOrder(c,run,order)
    if(await start(c,owner,brand,item.job,item.concept,item.goal,refs.map(r=>r!.job)))
      return {jobId:item.job,brand,owner}
    delete order.activeMovie
    stop(item)
    return
  }
}

export async function advanceOrder(pool:Pool,startMovie?:MovieStart) {
  return (await advance(pool,startMovie,!startMovie))?.dispatch
}

// One private worker handles both media types on the closed-beta host. Select
// one order per tick, preferring a ready film before its next pair of images.
export function advanceStudioMedia(pool:Pool,startMovie:MovieStart) {
  return advance(pool,startMovie,true)
}

// Choose a workspace before locking the order. No transaction stays open
// across a provider call, including when resuming an unclaimed image.
async function advance(pool:Pool,startMovie:MovieStart|undefined,allowImages:boolean) {
  const c=await pool.connect()
  try{
    await c.query("BEGIN")
    const picked=await c.query<Picked>(`SELECT e.id event,r.id run,r.owner_user_id AS owner,r.brand_id AS brand,
        e.payload->>'workspace' AS workspace
      FROM weekly_planning_events e JOIN weekly_planning_runs r ON r.id=e.run_id
      WHERE e.kind='studio-order' AND e.payload->>'state'='working'
        AND (NOT $1::boolean OR e.payload->'items' @> '[{"type":"movie","status":"waiting"}]'::jsonb OR e.payload?'activeMovie')
      ORDER BY coalesce((e.payload->>'checkedAt')::timestamptz,e.created_at),e.id LIMIT 1`,[!allowImages])
    const row=picked.rows[0]
    if(!row){await c.query("COMMIT");return}
    const {owner,brand,workspace,run}=row
    await c.query("SELECT 1 FROM workspaces WHERE id=$1 FOR UPDATE",[workspace])
    const q=await c.query<{payload:ProductionOrder;current:boolean}>(`
      SELECT e.payload,(r.status='ready' AND r.week_start=$2::date AND
        EXISTS(SELECT 1 FROM brands b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=r.brand_id
          AND w.owner_user_id=r.owner_user_id AND b.workspace_id=$3) AND
        EXISTS(SELECT 1 FROM social_strategies s WHERE s.id::text=r.payload#>>'{socialStrategy,id}'
          AND s.brand_id=r.brand_id AND s.status='approved') AND
        NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id
          AND n.week_start=r.week_start AND n.version>r.version AND n.status<>'superseded')
        AND e.created_at>now()-interval '6 hours') AS current
      FROM weekly_planning_events e JOIN weekly_planning_runs r ON r.id=e.run_id
      WHERE e.id=$1 AND e.kind='studio-order' AND e.payload->>'state'='working'
      FOR UPDATE OF e`,[row.event,currentWeek(),workspace])
    const order=q.rows[0]?.payload
    if(!order){await c.query("COMMIT");return}
    const ctx={...row,order,c}
    await collect(ctx)
    const posts=await readWeeklyPosts(c,owner,run)
    const eligible=q.rows[0]!.current && posts?.status==="ready" && !posts.approvedAt &&
      !!await studioProfile(c,owner,brand) &&
      (await visualCreditPeriod(c,{workspaceId:workspace,userId:owner}))?.end.toISOString()===order.period &&
      fingerprint([posts.payload.outline,posts.payload.copies,await listPostAssets(c,owner,run)])===order.revision &&
      await withinStudio(owner,brand,()=>validWeeklyChannels(c,owner,run,order.channels))
    let dispatch
    let images:string[]=[]
    if(!eligible){
      for(const j of order.items)if(j.status==="waiting")stop(j)
    }else{
      for(const item of order.items)if(item.status==="waiting" && item.holds.reduce((n,h)=>n+h.credits,0)!==cost(item))
        stop(item)
      if(startMovie)dispatch=await movie(ctx,startMovie)
      if(!dispatch && !order.activeMovie && allowImages){
        const active=order.items.filter(t=>t.type==="image" && t.status==="active").length
        const next=order.items.filter(t=>t.type==="image" && t.status==="waiting").slice(0,Math.max(0,2-active))
        for(const item of next)if(item.type==="image")await image(ctx,item)
        if(startMovie){
          // Only return jobs authorized by this exact still-current order.
          // runVisualGeneration atomically claims before any model request.
          const ids=order.items.filter(t=>t.type==="image" && t.status==="active").map(t=>t.job)
          if(ids.length)images=(await c.query<{id:string}>(`SELECT id FROM visual_generations
              WHERE id=ANY($1::uuid[]) AND request_id=id AND brand_id=$2 AND workspace_id=$3
              AND metadata->>'orderId'=$4 AND status='pending' AND started_at IS NULL
              ORDER BY created_at,id LIMIT 2`,[ids,brand,workspace,order.id])).rows.map(row=>row.id)
        }
        if(order.items.some(t=>t.type==="movie" && t.status==="waiting") &&
           !(await c.query("SELECT 1 FROM reel_worker WHERE last_seen>now()-interval '5 minutes' LIMIT 1")).rowCount)
          for(const t of order.items)if(t.type==="movie" && t.status==="waiting")stop(t)
      }
    }
    order.checkedAt=new Date().toISOString()
    await saveOrder(c,run,order)
    await c.query("COMMIT")
    return {dispatch,images}
  }catch(error){
    await c.query("ROLLBACK")
    throw error
  }finally{c.release()}
}
