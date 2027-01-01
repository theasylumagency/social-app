import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { emptyDiscovery, parseDiscoveryInput } from "../../blueprints/social/brand-discovery/model"
import { reserveAnalysisRequest } from "./brand-discovery-store"
import { requireChannelStudy, researchScope } from "./channel-study"
import { assertEditorSettled } from "./editor-threads"
import { freeGrant, replanPilot, studioBrand, studioEnabled, studioProfile } from "./studio-access"
import { publishingIdle } from "./studio-publishing-guard"

// One closed-beta rehearsal, never a general "reset brand" permission. The
// predecessor remains an ordinary, immutable source for owner history.
export const freshBrand="brand:a901fc5e-dcf8-4f32-9ad4-ac6945d0b6ab"
export type FreshSource={studyId:string;strategyId:string;runId:string;week:string;version:number}
type FreshInput=Omit<FreshSource,"version"> & {
  updatedAt:string;strategyUpdatedAt:string;postsUpdatedAt:string;channelKey:string
}
const prior=`FROM brand_discovery_events e JOIN brand_discovery_sessions d ON d.id=e.session_id
  JOIN brands b ON b.id=d.brand_id JOIN workspaces w ON w.id=b.workspace_id
  WHERE d.owner_user_id=$1 AND w.owner_user_id=$1 AND b.id=$2 AND e.kind='studio-fresh'`

export async function hasFreshCycle(db:Pool|PoolClient,owner:string,brand:string) {
  return brand===freshBrand && (await db.query("SELECT 1 "+prior+" LIMIT 1",[owner,brand])).rowCount===1
}

export async function freshSource(db:Pool|PoolClient,owner:string,brand:string,sessionId:string):Promise<FreshSource|null>{
  if(brand!==freshBrand)return null
  const q=await db.query<{payload:FreshSource}>("SELECT e.payload "+prior+" AND d.id=$3 LIMIT 1",[owner,brand,sessionId])
  return q.rows[0]?.payload??null
}

function check(condition:unknown):asserts condition {
  if(!condition)throw Error("Fresh cycle unavailable")
}

// The cabinet supplies the server's snapshot, never identifiers from a form.
// Keep locks local. The normal leased worker reads the site only after commit.
export async function startFresh(pool:Pool,owner:string,brand:string,input:FreshInput):Promise<string> {
  check(brand===freshBrand && studioBrand()===brand && !freeGrant() && studioEnabled())
  const {studyId,strategyId,runId,week}=input
  const c=await pool.connect()
  try{
    await c.query("BEGIN")
    await reserveAnalysisRequest(c,owner)
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",["brand-confirm:"+brand])
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",["weekly-plan:"+brand+":"+week])
    const locked=await c.query(`SELECT 1 FROM brands b JOIN workspaces w ON w.id=b.workspace_id
      JOIN brand_profiles p ON p.brand_id=b.id
      WHERE w.owner_user_id=$1 AND b.id=$2 AND NOT p.archived FOR UPDATE OF b,p`,[owner,brand])
    check(locked.rowCount===1)
    const profile=await studioProfile(c,owner,brand)
    check(profile && replanPilot(profile.website,week) && !await hasFreshCycle(c,owner,brand))
    check(await publishingIdle(c,owner,brand))
    // A fresh study cannot resume another strategy's pending comparison. Bind
    // the check to this brand's Page, not all brands using the same ad account.
    const link=await c.query(`SELECT 1 FROM facebook_spaces f JOIN ad_connections a ON a.space=f.space
      JOIN ig_trial_connections g ON g.owner_id=f.owner_id AND g.brand_id=f.brand_id AND g.page_id=a.page_id
      WHERE f.owner_id=$1 AND f.brand_id=$2 AND f.expires_at IS NULL AND a.page_id=f.page->>'id'
        AND a.business_id=f.page->>'businessId' AND a.status=1 AND a.audience_research IS NULL
        AND NOT EXISTS(SELECT 1 FROM facebook_authorizations p WHERE p.space=f.space AND p.phase<>'done'
          AND p.expires_at>clock_timestamp())
        AND NOT EXISTS(SELECT 1 FROM visual_generations x WHERE x.brand_id=f.brand_id AND x.status='pending')
        AND NOT EXISTS(SELECT 1 FROM reel_jobs j WHERE j.brand_id=f.brand_id AND j.state IN ('queued','directing','render','rendering'))
        AND NOT EXISTS(SELECT 1 FROM weekly_video_production v WHERE v.brand_id=f.brand_id AND v.state IN ('pending','waiting'))
      FOR UPDATE OF f,a,g`,[owner,brand])
    check(link.rowCount===1)
    const state=await requireChannelStudy(c,owner,brand)
    check(state.basis.sessionId===studyId && state.report.key===input.channelKey)
    const scope=await researchScope(c,owner,brand)
    check(scope.active.includes("facebook") && scope.active.includes("instagram"))

    const snapshot=await c.query<{version:number}>(`SELECT r.version FROM weekly_planning_runs r
      JOIN weekly_post_batches p ON p.run_id=r.id
      JOIN social_strategies s ON s.brand_id=r.brand_id AND s.owner_user_id=r.owner_user_id
      JOIN brand_discovery_sessions d ON d.brand_id=r.brand_id AND d.owner_user_id=r.owner_user_id
      WHERE r.owner_user_id=$1 AND r.brand_id=$2 AND r.week_start=$3 AND r.id=$4
        AND r.status='ready' AND r.lease_token IS NULL AND date_trunc('milliseconds',r.updated_at)=$5
        AND p.status='ready' AND p.step='ready' AND p.approved_at IS NULL AND p.lease_token IS NULL
        AND date_trunc('milliseconds',p.updated_at)=$6 AND p.payload->>'studioReview'='true'
        AND s.id=$7 AND s.status='approved' AND date_trunc('milliseconds',s.updated_at)=$8
        AND s.lease_token IS NULL AND s.payload#>>'{conversation,-1,status}' IS DISTINCT FROM 'pending'
        AND s.payload#>>'{channelStudy,key}'=$9 AND s.payload->>'studioReverted' IS DISTINCT FROM 'true'
        AND d.id=$10 AND d.status='confirmed' AND d.lease_token IS NULL
        AND s.payload#>>'{basis,sessionId}'=d.id::text
        AND r.payload#>>'{basis,sessionId}'=d.id::text AND r.payload#>>'{socialStrategy,id}'=s.id::text
        AND NOT EXISTS(SELECT 1 FROM brand_discovery_sessions n WHERE n.brand_id=r.brand_id AND n.status<>'confirmed')
        AND NOT EXISTS(SELECT 1 FROM social_strategies n WHERE n.brand_id=s.brand_id
          AND n.revision>s.revision AND n.payload->>'studioReverted' IS DISTINCT FROM 'true')
        AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id AND n.week_start=r.week_start
          AND n.id<>r.id AND n.status NOT IN ('superseded','changesRequested'))
        AND (SELECT count(*) FROM weekly_planning_events e WHERE e.run_id=r.id AND e.kind='studio-order')=1
        AND EXISTS(SELECT 1 FROM weekly_planning_events e JOIN brands b ON b.id=r.brand_id
          WHERE e.run_id=r.id AND e.kind='studio-order' AND e.payload->>'workspace'=b.workspace_id::text
          AND e.payload->>'state'='done' AND e.payload->>'activeMovie' IS NULL
          AND jsonb_typeof(e.payload->'items')='array'
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(e.payload->'items') item WHERE item->>'status' IS DISTINCT FROM 'ready'))
        AND NOT EXISTS(SELECT 1 FROM weekly_planning_events e JOIN weekly_planning_runs n ON n.id=e.run_id
          WHERE n.brand_id=r.brand_id AND e.kind='studio-order' AND e.payload->>'state'='working')
      FOR UPDATE OF r,p,s,d`,[owner,brand,week,runId,input.updatedAt,input.postsUpdatedAt,
        strategyId,input.strategyUpdatedAt,input.channelKey,studyId])
    check(snapshot.rowCount===1)
    await assertEditorSettled(c,runId)
    const source:FreshSource={studyId,strategyId,runId,week,version:snapshot.rows[0]!.version}
    const session=randomUUID()
    const payload=emptyDiscovery(parseDiscoveryInput({website:profile.website,
      notes:[profile.name,profile.notes].filter(Boolean).join("\n"),language:state.basis.payload.input.language}))
    payload.paidResearch={...scope,status:"queued",reports:[]}
    // Retire only the candidate. Keep its payload, text approvals, timestamps,
    // production receipts, media and charges exactly as they were.
    check((await c.query("UPDATE weekly_planning_runs SET status='superseded' WHERE id=$1 AND status='ready'",[runId])).rowCount===1)
    await c.query(`INSERT INTO brand_discovery_sessions(id,owner_user_id,brand_id,status,step,payload)
      VALUES($1,$2,$3,'queued','sources',$4)`,[session,owner,brand,payload])
    await c.query(`INSERT INTO brand_discovery_events(session_id,revision,kind,payload)
      VALUES($1,1,'studio-fresh',$2),($1,1,'started',$3)`,[session,source,payload])
    await c.query("COMMIT")
    return session
  }catch(error){await c.query("ROLLBACK");throw error}finally{c.release()}
}
