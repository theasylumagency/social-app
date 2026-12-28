import type { Pool, PoolClient } from "pg"
import { emptyDiscovery } from "../../blueprints/social/brand-discovery/model"
import type { DiscoveryPayload } from "../../blueprints/social/brand-discovery/model"
import { studioProfile } from "./studio-access"

type Entry = { id:string; status:string; updatedAt?:string | undefined }
type Inputs = { study: Entry|null; strategy:Entry|null; run:Entry|null; week:string
  posts:{status:string; updatedAt:string;approvedAt:string|null;payload:{studioPause?:boolean;studioReviewed?:boolean}}|null }

export function undoKind(s:Inputs) {
  const {study,strategy,run,posts}=s
  if(posts)return run?.status==="ready"&&!posts.approvedAt&&
    (posts.payload.studioPause||posts.status==="ready"||posts.status==="failed")
    ? posts.payload.studioReviewed?"copy":"outline":null
  if(run)return ["ready","failed"].includes(run.status)?"plan":null
  if(strategy)return strategy.id!==study?.id&&["proposed","failed"].includes(strategy.status)?"strategy":null
  return study&&["ready","failed"].includes(study.status)?"study":null
}

const requireRow=(count:number|null)=>{ if(count!==1)throw Error("stale studio snapshot") }
async function apply(c:PoolClient,owner:string,brand:string,s:Inputs,forward:boolean) {
  const {study,strategy,run,week,posts}=s
  const kind=undoKind(s)
  if(!kind||forward&&!posts?.payload.studioPause)throw Error("no review")
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",["brand-confirm:"+brand])
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",["weekly-plan:"+brand+":"+week])
  if(!await studioProfile(c,owner,brand))throw Error("access changed")
  if(kind==="study"&&study){
    const q=await c.query<{payload:DiscoveryPayload}>(`SELECT payload FROM brand_discovery_sessions d
      WHERE d.owner_user_id=$1 AND d.brand_id=$2 AND d.id=$3 AND d.status IN ('ready','failed')
      AND date_trunc('milliseconds',d.updated_at)=$4 AND d.lease_token IS NULL
      AND NOT EXISTS(SELECT 1 FROM free_studies f WHERE f.brand_id=$2 AND f.input#>>'{flow,id}'=d.id::text)
      AND NOT EXISTS(SELECT 1 FROM brand_dossiers b WHERE b.session_id=d.id) FOR UPDATE`,
      [owner,brand,study.id,study.updatedAt])
    requireRow(q.rowCount)
    const old=q.rows[0]!.payload, fresh=emptyDiscovery(old.input)
    fresh.feedback.founderAudiences=old.feedback.founderAudiences
    await c.query(`INSERT INTO brand_discovery_events(session_id,revision,kind,payload)
      SELECT id,revision,'studio-reverted',payload FROM brand_discovery_sessions WHERE id=$1`,[study.id])
    await c.query(`UPDATE brand_discovery_sessions SET payload=$2::jsonb,status='draft',step='sources',
      revision=revision+1,lease_until=NULL,error=NULL,updated_at=clock_timestamp() WHERE id=$1`,[study.id,fresh])
    return
  }
  if(kind==="strategy"&&strategy){
    const result=await c.query(`UPDATE social_strategies s SET status='superseded',
      payload=payload||'{"studioReverted":true}'::jsonb,updated_at=clock_timestamp()
      WHERE s.owner_user_id=$1 AND s.brand_id=$2 AND s.id=$3 AND date_trunc('milliseconds',s.updated_at)=$4
      AND s.status IN ('proposed','failed') AND s.lease_token IS NULL AND s.payload ? 'council'
      AND NOT EXISTS(SELECT 1 FROM social_strategies n WHERE n.brand_id=s.brand_id AND n.revision>s.revision AND n.status<>'superseded')
      AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs r WHERE r.brand_id=$2 AND r.status<>'superseded'
        AND r.payload#>>'{socialStrategy,id}'=s.id::text)`,[owner,brand,strategy.id,strategy.updatedAt])
    requireRow(result.rowCount)
    return
  }
  if(!run)throw Error("missing run")
  const locked=await c.query(`SELECT id FROM weekly_planning_runs r WHERE r.owner_user_id=$1 AND r.brand_id=$2
    AND r.id=$3 AND r.week_start=$4 AND date_trunc('milliseconds',r.updated_at)=$5 AND r.lease_token IS NULL
    AND r.status IN ('ready','failed')
    AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id AND n.week_start=r.week_start
      AND n.version>r.version AND n.status<>'superseded')
    AND NOT EXISTS(SELECT 1 FROM weekly_video_production q WHERE q.run_id=r.id)
    AND NOT EXISTS(SELECT 1 FROM cabinet_week_versions v WHERE v.brand_id=r.brand_id AND v.week_start=r.week_start AND v.created_at>r.created_at)
    FOR UPDATE`,[owner,brand,run.id,week,run.updatedAt])
  requireRow(locked.rowCount)
  if(kind==="plan"){
    const record=await c.query(`SELECT payload FROM weekly_planning_events WHERE run_id=$1 AND kind='studio-start' ORDER BY id DESC LIMIT 1`,[run.id])
    requireRow(record.rowCount)
    const {previous,priority}=record.rows[0].payload
    const existing=await c.query("SELECT objective FROM weekly_briefs WHERE brand_id=$1 AND week_start=$2 FOR UPDATE",[brand,week])
    if((existing.rows[0]?.objective??"")!==priority)throw Error("edited brief")
    const reset=await c.query(`UPDATE weekly_planning_runs SET status='superseded',updated_at=clock_timestamp()
      WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM weekly_post_batches b WHERE b.run_id=$1)`,[run.id])
    requireRow(reset.rowCount)
    if(previous)await c.query(`INSERT INTO weekly_briefs(brand_id,week_start,objective,updated_by,updated_at) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(brand_id,week_start) DO UPDATE SET objective=excluded.objective,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
      [brand,week,previous.objective,previous.updated_by,previous.updated_at])
    else await c.query("DELETE FROM weekly_briefs WHERE brand_id=$1 AND week_start=$2",[brand,week])
    await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'studio-reverted','{}')",[run.id])
    return
  }
  if(!posts)throw Error("missing batch")
  const batch=await c.query(`SELECT payload FROM weekly_post_batches WHERE run_id=$1 AND approved_at IS NULL AND lease_token IS NULL
    AND date_trunc('milliseconds',updated_at)=$2 AND (status IN ('ready','failed') OR (status='queued' AND payload->>'studioPause'='true'))
    AND NOT EXISTS (SELECT 1 FROM weekly_post_assets WHERE run_id=$1)
    AND NOT EXISTS (SELECT 1 FROM visual_generations WHERE brand_id=$3 AND target->>'runId'=$1::text AND status IN ('pending','succeeded'))
    FOR UPDATE`,[run.id,posts.updatedAt,brand])
  requireRow(batch.rowCount)
  const p=batch.rows[0].payload
  if(!p.studioReview)throw Error("not a reviewed draft")
  if(forward){
    if(!p.studioPause)throw Error("already advanced")
    await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'studio-outline',$2)",[run.id,p])
    await c.query(`UPDATE weekly_post_batches SET payload=(payload-'studioPause')||'{"studioReviewed":true}'::jsonb,
      updated_at=clock_timestamp() WHERE run_id=$1`,[run.id])
    return
  }
  await c.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'studio-posts-reverted',$2)",[run.id,p])
  if(kind==="copy"){
    const updated=await c.query(`UPDATE weekly_post_batches b SET status='queued',step='writing',payload=old.payload,
      updated_at=clock_timestamp(),error=NULL,lease_until=NULL FROM (SELECT payload FROM weekly_planning_events
      WHERE run_id=$1 AND kind='studio-outline' ORDER BY id DESC LIMIT 1) old WHERE b.run_id=$1`,[run.id])
    requireRow(updated.rowCount)
  }else{
    // Only this unapproved working batch is cleared. The receipt and usage
    // rows belong to the planning run, not the disposable draft.
    await c.query("DELETE FROM weekly_post_batches WHERE run_id=$1",[run.id])
  }
}

export async function reviewStudioStep(pool:Pool,owner:string,brand:string,s:Inputs,forward:boolean) {
  const c=await pool.connect()
  try{
    await c.query("BEGIN")
    await apply(c,owner,brand,s,forward)
    await c.query("COMMIT")
  }catch(error){await c.query("ROLLBACK");throw error}
  finally{c.release()}
}
