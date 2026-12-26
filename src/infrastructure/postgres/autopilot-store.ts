import { createHash } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { currentWeek } from "../../application/dashboard/model"
import { visualUuid } from "../../application/visuals/input"
import type { Pilot } from "../meta/pilot"
import type { FBScope } from "../meta/facebook-types"
import type { AutoPanel, AutoItem } from "../web/autopilot-view"
import { verifyCandidate } from "./autopilot-source"

export const pilotMatches = (p:Pilot) => p.graph.appId==="1717116366864383" &&
  p.graph.businessId==="4568349533377368" && p.pageId==="1549294398259662" &&
  p.instagram?.id==="17841449780554151" && p.instagram.username==="unda_pro"
export const ids = (p:Pilot) => [p.ownerId,p.brandId]
type Db = Pool|PoolClient

export async function transaction<T>(pool:Pool,run:(db:PoolClient)=>Promise<T>){
  const db=await pool.connect()
  try {
    await db.query("BEGIN")
    const result=await run(db)
    await db.query("COMMIT")
    return result
  }catch(error){
    await db.query("ROLLBACK")
    throw error
  }finally{db.release()}
}

export async function isManagedJob(db:Db,p:Pilot,id:string){
  return !!(await db.query("SELECT 1 FROM ig_autopilot_items WHERE owner_id=$1 AND brand_id=$2 AND job_id=$3",
    [...ids(p),id])).rowCount
}

// A fresh grant has to be delegated again, even for the same Instagram handle.
export async function delegation(db:Db,p:Pilot,lock=false){
  const {rows}=await db.query<{mode:AutoPanel["mode"];email:boolean;revision:string;since:Date;
      online:boolean;valid:boolean;name:string;grant:string|null}>(`SELECT a.mode,a.email,a.revision,a.since,
    coalesce(p.name,'UNDA') AS name,g.connected_at::text AS grant,
    coalesce(a.heartbeat_at>clock_timestamp()-interval '3 minutes',false) AS online,
    coalesce(g.page_id=$3 AND g.account->>'id'=$4 AND g.account->>'pageId'=$3 AND lower(g.account->>'username')=$5
      AND f.page->>'id'=$3 AND f.page->>'businessId'=$6 AND f.expires_at IS NULL
      AND (a.mode='manual' OR (a.bound_at=g.connected_at AND a.destination_id=$4))
      AND NOT coalesce(p.archived,false) AND u."emailVerified" AND w.owner_user_id=a.owner_id
      AND EXISTS (SELECT 1 FROM billing_access l WHERE l.workspace_id=w.id AND l.state='approved'
        AND l.demo_expired_at IS NULL AND l.demo_refund_at IS NULL
        AND l.cycle_start<=clock_timestamp() AND l.cycle_end>clock_timestamp()),false) AS valid
    FROM ig_autopilot a JOIN brands b ON b.id=a.brand_id JOIN workspaces w ON w.id=b.workspace_id
    JOIN auth_user u ON u.id=a.owner_id LEFT JOIN brand_profiles p ON p.brand_id=a.brand_id
    LEFT JOIN ig_trial_connections g ON g.owner_id=a.owner_id AND g.brand_id=a.brand_id
    LEFT JOIN facebook_spaces f ON f.owner_id=a.owner_id AND f.brand_id=a.brand_id
    WHERE a.owner_id=$1 AND a.brand_id=$2 ${lock?"FOR UPDATE OF a":""}`,
    [...ids(p),p.pageId,p.instagram?.id,p.instagram?.username,p.graph.businessId])
  return rows[0]
}

export async function autopilotPanel(db:Db,p:Pilot):Promise<AutoPanel>{
  const a=await delegation(db,p)
  const items=(await db.query<Omit<AutoItem,"week">&{version:string;decision_time:string}>(`SELECT id,title,due_at AS due,state,
    job_id AS "jobId",version,recheck_requested AS checking,updated_at::text AS decision_time,
    (state='queued' AND due_at>clock_timestamp() AND EXISTS(
      SELECT 1 FROM direct_channel_jobs j WHERE j.id=job_id AND j.state='draft'
    )) AS "canHold",
    (awaiting_approval AND created_at>=$3 AND due_at>clock_timestamp() AND EXISTS(
      SELECT 1 FROM direct_channel_jobs j WHERE j.id=job_id AND j.owner_id=$1 AND j.brand_id=$2
        AND j.channel='instagram' AND j.kind IN ('image','carousel') AND j.destination_id=$4 AND j.state='draft'
    )) AS "canApprove",
    (state='held' AND job_id IS NULL AND created_at>=$3 AND due_at>clock_timestamp()) AS "canRecheck",
    CASE WHEN mail_failed THEN reason||' შეტყობინება ელფოსტაზე ვერ გაიგზავნა.' ELSE reason END reason
    FROM ig_autopilot_items WHERE owner_id=$1 AND brand_id=$2 AND acknowledged_at IS NULL
      AND (state NOT IN ('published','cancelled') OR updated_at>now()-interval '7 days')
    ORDER BY due_at,id`,[...ids(p),a?.since,p.instagram?.id])).rows.map(i=>({
      ...i,week:currentWeek(i.due),
      // Approval remains valid when an unrelated post progresses in the queue.
      ...(i.canApprove?{approvalRevision:createHash("sha256").update(JSON.stringify(
        ["ig.item.v1",p.ownerId,p.brandId,a?.revision,a?.grant,i.id,i.jobId,i.version,i.due,i.decision_time])).digest("base64url")}:{})
    }))
  const revision=createHash("sha256").update(JSON.stringify([a?.revision,a?.mode,a?.grant,items])).digest("base64url")
  return {mode:a?.mode??"manual",online:!!a?.online&&a.valid&&pilotMatches(p),email:a?.email??false,items,
    username:p.instagram?.username??"",brandName:a?.name??"UNDA",revision}
}

export async function changeAutopilot(pool:Pool,p:Pilot,scope:FBScope,form:URLSearchParams,verify=verifyCandidate){
  if(!pilotMatches(p)||scope.review!==false||scope.ownerId!==p.ownerId||scope.brandId!==p.brandId)return false
  return transaction(pool,async db=>{
    if(!(await db.query(`SELECT 1 FROM auth_session s JOIN auth_user u ON s."userId"=u.id
      JOIN workspaces w ON w.owner_user_id=u.id JOIN brands b ON b.workspace_id=w.id
      WHERE u.id=$1 AND b.id=$2 AND s.id=$3 AND s."expiresAt">clock_timestamp() AND u."emailVerified"
      FOR SHARE OF s,u,b,w`,[...ids(p),scope.sessionId])).rowCount)return false
    const action=form.get("action"),mode=form.get("mode"),item=form.get("item")
    const a=await delegation(db,p,true)
    if(!a)return false
    const panel=await autopilotPanel(db,p)
    if(action==="auto_approve"){
      const job=form.get("job")
      const shown=panel.items.find(i=>i.id===item)
      if(!panel.online||panel.mode==="manual"||!visualUuid(item)||!visualUuid(job)||form.get("confirm")!=="yes"||
        !shown?.canApprove||shown.jobId!==job||shown.approvalRevision!==form.get("revision"))return false
      const decision=(await db.query<{source_run:string;source_key:string;version:string;due_at:Date;
          caption:string;kind:string;at:Date}>(`SELECT i.source_run,i.source_key,i.version,i.due_at,j.caption,j.kind,clock_timestamp() AS at
        FROM ig_autopilot_items i JOIN direct_channel_jobs j ON j.id=i.job_id AND j.owner_id=i.owner_id AND j.brand_id=i.brand_id
        WHERE i.owner_id=$1 AND i.brand_id=$2 AND i.id=$3 AND j.id=$4 AND j.destination_id=$5
          AND i.state='held' AND i.awaiting_approval AND i.created_at>=$6 AND i.due_at>clock_timestamp()
          AND j.state='draft' AND j.channel='instagram' AND j.kind IN ('image','carousel')
        FOR UPDATE OF i,j`,[...ids(p),item,job,p.instagram?.id,a.since])).rows[0]
      if(!decision)return false
      const fresh=await verify(db,p.ownerId,p.brandId,a.since,decision.at,decision.source_run,decision.source_key)
      if(!fresh||(fresh.reason!==null&&!fresh.needsApproval)||fresh.version!==decision.version||+fresh.due!==+decision.due_at||
        fresh.kind!==decision.kind||fresh.caption!==decision.caption)return false
      return !!(await db.query(`UPDATE ig_autopilot_items SET state='queued',awaiting_approval=false,
        owner_approved_at=clock_timestamp(),owner_approved_version=version,reason=NULL,mail_failed=false,
        mail_claimed_at=NULL,updated_at=clock_timestamp()
        WHERE id=$1 AND awaiting_approval AND due_at>clock_timestamp()`,[item])).rowCount
    }
    // Stop always wins, including from an older tab. No stale form can opt back in.
    if(action!=="auto_stop"&&panel.revision!==form.get("revision"))return false
    if(action==="auto_set"||action==="auto_stop"){
      const stop=action==="auto_stop"
      if(!stop&&(!panel.online||form.get("confirm")!=="yes"||(mode!=="weekly"&&mode!=="auto")))return false
      const next=stop?"manual":mode
      if(next!==a.mode||stop)await db.query(`UPDATE ig_autopilot_items SET state='cancelled',recheck_requested=false,
        awaiting_approval=false,updated_at=clock_timestamp()
        WHERE owner_id=$1 AND brand_id=$2 AND (state IN ('queued','review') OR recheck_requested OR awaiting_approval)`,ids(p))
      await db.query(`UPDATE ig_autopilot SET mode=$3,revision=revision+1,email=$4,bound_at=$5,destination_id=$6,
        since=CASE WHEN mode=$3 THEN since ELSE clock_timestamp() END WHERE owner_id=$1 AND brand_id=$2`,
        [...ids(p),next,!stop&&form.get("email")==="yes",stop?null:a.grant,stop?null:p.instagram?.id])
      return true
    }
    if(action==="auto_week"&&panel.online&&panel.mode==="weekly"&&form.get("confirm")==="yes"){
      const group=panel.items.filter(i=>i.week===form.get("week")&&i.state==="review")
      if(!group.length||group.some(i=>!i.jobId))return false
      const chosen=group.map(i=>i.id)
      const updated=await db.query(`UPDATE ig_autopilot_items SET state='queued',updated_at=clock_timestamp()
        WHERE owner_id=$1 AND brand_id=$2 AND state='review' AND id=ANY($3::uuid[])
        AND NOT EXISTS(SELECT 1 FROM ig_autopilot_items WHERE id=ANY($3::uuid[]) AND due_at<=statement_timestamp())`,
        [...ids(p),chosen])
      if(updated.rowCount!==chosen.length)throw new Error("Week changed")
      return true
    }
    if(!visualUuid(item))return false
    if(action==="auto_hold"&&panel.mode!=="manual"){
      return !!(await db.query(`UPDATE ig_autopilot_items i SET state='held',awaiting_approval=true,
        owner_approved_at=NULL,owner_approved_version=NULL,updated_at=clock_timestamp(),
        reason='ეს პოსტი შენი მოთხოვნით შევაჩერეთ. შეამოწმე ტექსტი და ფოტოები და გადაწყვიტე, გამოქვეყნდეს თუ არა.',
        mail_claimed_at=NULL,mail_failed=false
        WHERE i.owner_id=$1 AND i.brand_id=$2 AND i.id=$3 AND i.state='queued' AND i.due_at>clock_timestamp()
          AND EXISTS (SELECT 1 FROM direct_channel_jobs j WHERE j.id=i.job_id AND j.state='draft')`,
        [...ids(p),item])).rowCount
    }
    if(action==="auto_recheck"&&panel.online&&panel.mode!=="manual"&&form.get("confirm")==="yes"){
      return !!(await db.query(`UPDATE ig_autopilot_items SET recheck_requested=true
        WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='held' AND job_id IS NULL
          AND created_at>=$4 AND due_at>clock_timestamp() AND NOT recheck_requested AND acknowledged_at IS NULL`,
      [...ids(p),item,a.since])).rowCount
    }
    if(action!=="auto_cancel"&&action!=="auto_ack")return false
    const update=action==="auto_ack"?"acknowledged_at=clock_timestamp()":"state='cancelled',awaiting_approval=false"
    const allowed=action==="auto_ack"?"state IN ('held','unknown') AND NOT awaiting_approval":
      "(state IN ('queued','review') OR awaiting_approval)"
    return !!(await db.query(`UPDATE ig_autopilot_items SET ${update},recheck_requested=false,updated_at=clock_timestamp()
      WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND acknowledged_at IS NULL AND ${allowed}`,
      [...ids(p),item])).rowCount
  })
}
