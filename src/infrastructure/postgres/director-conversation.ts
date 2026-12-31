import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import { consultDirector, type DirectorTurn, type DirectorReply } from "../../blueprints/social/strategy/director-dialogue"
import type { SocialStrategy } from "../../blueprints/social/strategy/model"
import { contextLoader } from "./team-context-cache"
import { createTeamReasoner } from "./team-reasoner"
import { type BrandReasoner } from "../models/brand-reasoning"
import { DEFAULT_ROLE_MODEL } from "../models/runtime-policy"
import { requireChannelStudy } from "./channel-study"
import { proposeStrategy, readStrategyView, readWeekEvidence, strategyTransaction } from "./social-strategy-store"
import { freeGrant, studioBrand, studioEnabled } from "./studio-access"

export function canDiscuss(s:SocialStrategy) {
  return !!s.payload.proposal && (s.status==="proposed" || s.status==="approved") &&
    s.payload.channelStudy?.status==="ready" && !!s.payload.channelStudy.active.length &&
    !freeGrant() && studioBrand()===s.brandId && studioEnabled()
}

// Both tabs may have read the same token. Recheck the snapshot under the
// same brand lock as approval. A retry replaces the unanswered turn.
export function startDirectorTurn(pool:Pool, owner:string, brand:string, shown:SocialStrategy, question:string) {
  return strategyTransaction(pool,owner,brand,async c=>{
    const {latest:s}=await readStrategyView(c,owner,brand)
    if (!s || !canDiscuss(s) || s.id!==shown.id || s.updatedAt!==shown.updatedAt || s.status!==shown.status ||
        !question.trim() || question.length>3000) throw Error("Invalid strategy turn")
    await requireChannelStudy(c,owner,brand,s)
    const history=s.payload.conversation ?? []
    const last=history.at(-1)
    if (last?.status==="pending") throw Error("Director reply in progress")
    if (last?.status==="failed" && last.question===question) history.pop()
    history.push({id:randomUUID(),revision:s.revision,question,status:"pending",askedAt:new Date().toISOString()})
    const result=await c.query(`UPDATE social_strategies SET payload=jsonb_set(payload,'{conversation}',$4::jsonb),
      updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond')
      WHERE id=$1 AND owner_user_id=$2 AND brand_id=$3 AND status=$5 AND lease_token IS NULL`,
      [s.id,owner,brand,JSON.stringify(history),s.status])
    if (!result.rowCount) throw Error("Strategy no longer available")
  })
}

// Reserve only an outstanding message. Polls and a second worker cannot
// duplicate the model request. A crashed process can be replaced on read.
async function claim(pool:Pool, owner:string, brand:string, id:string) {
  return strategyTransaction(pool,owner,brand,async c=>{
    const {latest:s}=await readStrategyView(c,owner,brand)
    const last=s?.payload.conversation?.at(-1)
    if (!s || s.id!==id || !canDiscuss(s) || last?.status!=="pending" || last.revision!==s.revision) return
    await requireChannelStudy(c,owner,brand,s)
    const lease=randomUUID()
    const result=await c.query(`UPDATE social_strategies SET lease_token=$4,lease_until=now()+interval '3 minutes'
      WHERE id=$1 AND owner_user_id=$2 AND brand_id=$3 AND status=$5
      AND (lease_token IS NULL OR lease_until<now()) AND payload#>>'{conversation,-1,id}'=$6`,
      [id,owner,brand,lease,s.status,last.id])
    if (result.rowCount) return {s,last,lease}
  })
}

async function finish(pool:Pool, strategy:SocialStrategy, turn:DirectorTurn, lease:string, response?:DirectorReply) {
  const {ownerId:owner,brandId:brand,id}=strategy
  await strategyTransaction(pool,owner,brand,async c=>{
    const {latest}=await readStrategyView(c,owner,brand)
    if (!latest || latest.id!==id || latest.status!==strategy.status) return
    if (response) await requireChannelStudy(c,owner,brand,latest)
    const result:DirectorTurn=response ? {...turn,status:"done",reply:response.reply,decision:response.decision} :
      {...turn,status:"failed"}
    await c.query(`UPDATE social_strategies SET payload=jsonb_set(payload,'{conversation,-1}',$5::jsonb),
      lease_token=NULL,lease_until=NULL,updated_at=greatest(clock_timestamp(),updated_at+interval '1 millisecond')
      WHERE id=$1 AND owner_user_id=$2 AND brand_id=$3 AND lease_token=$4 AND lease_until>now()
      AND status=$6 AND payload#>>'{conversation,-1,id}'=$7 AND payload#>>'{conversation,-1,status}'='pending'`,
      [id,owner,brand,lease,JSON.stringify(result),strategy.status,turn.id])
  })
}

export async function runDirectorTurn(pool:Pool, owner:string, id:string, injected?:BrandReasoner) {
  const brand=studioBrand()
  if (!brand || freeGrant() || !studioEnabled()) return
  const job=await claim(pool,owner,brand,id)
  if (!job) return
  const {s,last,lease}=job
  try {
    const weeks=await readWeekEvidence(pool,owner,brand)
    const reason=injected ?? createTeamReasoner(pool, owner, async run=>{
      await pool.query("INSERT INTO social_strategy_model_runs(id,strategy_id,payload) VALUES($1,$2,$3::jsonb)",
        [run.id,id,JSON.stringify(run)])
    },{model:process.env.OPENAI_PLANNING_MODEL?.trim() || DEFAULT_ROLE_MODEL,
      teamContext:contextLoader(pool,owner,brand,{basis:s.payload.basis,strategy:s}),
      reasoningEffort:"low",requestTimeoutMs:45_000,maxOutputTokens:3200},{study:s.payload.basis.payload,evidence:weeks})
    const today=new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Tbilisi"})
    const response=await consultDirector(reason,s,s.payload.conversation!.slice(0,-1),last.question,
      weeks,today)
    if (response.decision==="revise") {
      await proposeStrategy(pool,owner,{id:randomUUID(),brandId:brand,parentId:id,
        reason:s.status==="approved" ? response.reason : "founderFeedback",comment:response.brief,
        dialogue:{turnId:last.id,lease,response}})
    } else await finish(pool,s,last,lease,response)
  } catch {
    // A failure is visible and retryable. Never guess the director's answer
    // or turn invalid output into a new strategy.
    await finish(pool,s,last,lease)
  }
}
