import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import { readAudienceRequest, type AudienceRequest } from "../../application/team/audience-research"
import { reassessAudience, type ResearchDesk } from "../../blueprints/social/strategy/growth"
import type { StrategyPayload } from "../../blueprints/social/strategy/model"
import { privateBrandText } from "../../blueprints/social/shared-reference"
import { privateNoteIssues } from "../../blueprints/social/weekly-planning/validation"
import { subscribed } from "../../lib/brand/access"
import { DEFAULT_ROLE_MODEL } from "../models/runtime-policy"
import { createTeamReasoner } from "./team-reasoner"

// A shared ad account does not imply shared market evidence or shared permission.
const ownerPage=`facebook_spaces f
  JOIN brands b ON b.id=f.brand_id
  JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=f.owner_id
  JOIN auth_user u ON u.id=f.owner_id AND u."emailVerified"
  WHERE f.owner_id=$1 AND f.brand_id=$2 AND f.expires_at IS NULL
    AND f.space=c.space AND c.page_id=f.page->>'id' AND c.business_id=f.page->>'businessId'
    AND c.business_id IN ('4568349533377368','2956711234714981') AND c.status=1
    AND NOT EXISTS(SELECT 1 FROM brand_profiles p WHERE p.brand_id=b.id AND p.archived)`
const eligible=`s.id=$3 AND s.brand_id=$2 AND s.owner_user_id=$1
  AND s.status IN ('proposed','approved') AND s.payload->>'studioReverted' IS DISTINCT FROM 'true'`
async function replace(pool:Pool,owner:string,brand:string,revision:string,previous:unknown,next:AudienceRequest){
  if(!readAudienceRequest(next) || !next.strategyId)return false
  const change=await pool.query(`UPDATE ad_connections c SET audience_research=$6::jsonb FROM `+ownerPage+`
    AND c.revision=$4 AND c.audience_research IS NOT DISTINCT FROM $5::jsonb
    AND EXISTS(SELECT 1 FROM social_strategies s WHERE `+eligible+")",
    [owner,brand,next.strategyId,revision,previous==null?null:JSON.stringify(previous),JSON.stringify(next)])
  return change.rowCount===1
}

type Desk=ResearchDesk & {save:()=>Promise<boolean>}
export async function researchDesk(pool:Pool,owner:string,brand:string,strategyId:string):Promise<Desk|undefined>{
  const result=await pool.query<{revision:string;previous:unknown}>(
    "SELECT c.revision,c.audience_research AS previous FROM ad_connections c,"+ownerPage,[owner,brand])
  if(result.rows.length!==1)return
  const {revision,previous}=result.rows[0]!
  const current=readAudienceRequest(previous)
  if(current)return {save:async()=>false,...(current.evidence?{evidence:current.evidence}:{})}
  let proposed:AudienceRequest|null=null
  return {
    propose:({question,plan})=>{
      proposed=readAudienceRequest({id:randomUUID(),createdAt:new Date().toISOString(),strategyId,question,plan})
    },
    save:async()=>proposed ? replace(pool,owner,brand,revision,previous,proposed) : false,
  }
}

// The read-only callback already committed the observation. A failed or stale
// second opinion must never undo it, change an approval or queue publication.
export async function reviewAudience(pool:Pool,owner:string,brand:string,revision:string,id:string) {
  if(!await subscribed(pool,owner))return false
  const result=await pool.query<{observation:unknown}>(
    "SELECT c.audience_research AS observation FROM ad_connections c,"+ownerPage+" AND c.revision=$3",[owner,brand,revision])
  const request=readAudienceRequest(result.rows[0]?.observation)
  if(!request || request.id!==id || !request.strategyId || !request.evidence || request.review)return false
  const {strategyId,question,plan,evidence}=request
  const row=await pool.query<{payload:StrategyPayload}>("SELECT s.payload FROM social_strategies s WHERE "+eligible,[owner,brand,strategyId])
  const p=row.rows[0]?.payload
  if(!p?.basis?.payload || !p.proposal)return false
  const reason=createTeamReasoner(pool,owner,async run=>{
    await pool.query("INSERT INTO social_strategy_model_runs(id,strategy_id,payload) VALUES($1,$2,$3::jsonb)",
      [run.id,strategyId,JSON.stringify(run)])
  },{model:process.env.OPENAI_PLANNING_MODEL?.trim()||DEFAULT_ROLE_MODEL,reasoningEffort:"low",requestTimeoutMs:35000},
  {study:p.basis.payload})
  const review=await reassessAudience(reason,{question,plan,evidence,objective:p.proposal.objective,
    audience:p.council?.growth?.audience ?? p.proposal.weeklyBrief?.audience ?? ""})
  const notes=privateBrandText(p.basis.payload).filter((v):v is string=>!!v)
  if(privateNoteIssues(review,[...notes,p.comment??""]).length || !await subscribed(pool,owner))return false
  return replace(pool,owner,brand,revision,request,{...request,review})
}
