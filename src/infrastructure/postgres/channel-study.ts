import { createHash, randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { NETWORKS, studyNetwork, type ChannelStudy, type Network } from "../../blueprints/social/strategy/channel-study"
import { studyDay, studyKey } from "../../application/brand-discovery/study-reuse"
import { observedUnderstanding, type DiscoveryPayload, type DiscoverySession } from "../../blueprints/social/brand-discovery/model"
import type { SocialStrategy } from "../../blueprints/social/strategy/model"
import { contextLoader } from "./team-context-cache"
import { createTeamReasoner } from "./team-reasoner"
import { type BrandReasoner } from "../models/brand-reasoning"
import { DEFAULT_ROLE_MODEL, OPERATOR_LEASE_MS } from "../models/runtime-policy"
import { readBrandDossier, readDiscovery, recordDiscoveryModelRun } from "./brand-discovery-store"
import { channelAccounts, accountEvidence } from "./channel-accounts"
import { freeGrant, hasDraftSubscription, studioBrand, withinStudio } from "./studio-access"

export type { ChannelStudy }
type Db = Pool | PoolClient
const kind = "channel-study-v1"
type Stored = ChannelStudy & { token?: string }
type Accounts = Awaited<ReturnType<typeof channelAccounts>>
type Scope = { key: string; active: Network[] }
type ChannelKeys = Partial<Record<Network,string>>

// Bind a research request to destinations and grants, never to metrics.
// An unlinked and reconnected Page is a new grant even with the same Page ID.
function accountScope(owner:string, brand:string, accounts:Accounts):Scope {
  const grants = accounts.map(a => JSON.stringify([
    a.channel,a.provider,a.id,a.account,a.profile,a.allowed,a.since,
  ])).sort()
  const key = createHash("sha256").update(JSON.stringify(["paid-research-v1",owner,brand,grants])).digest("hex")
  return {key,active:NETWORKS.filter(channel=>accounts.some(a=>a.channel===channel))}
}

export async function researchScope(db:Db, owner:string, brand:string):Promise<Scope> {
  return accountScope(owner,brand,await channelAccounts(db,owner,brand))
}

function matches(scope:Scope, selected:Scope) {
  return scope.key===selected.key && scope.active.length===selected.active.length &&
    scope.active.every((channel,i)=>channel===selected.active[i])
}

// Only an additive change qualifies. A different destination, rotated grant,
// removal or unknown legacy basis invalidates the prior candidates.
export async function studyCandidates(db:Db, owner:string, brand:string, p:DiscoveryPayload, scope:Scope) {
  const old=p.paidResearch, market=p.marketReview, memo=p.researchMemo
  if (!old?.active.length || old.active.length>=scope.active.length ||
      !market || !memo?.marketKey || !memo.channels || !market.local.length && !market.international.length ||
      studyDay(market.checkedAt)!==studyDay(new Date().toISOString())) return
  const accounts=await channelAccounts(db,owner,brand)
  if (!matches(scope,accountScope(owner,brand,accounts))) return
  const previous=accountScope(owner,brand,accounts.filter(a=>old.active.includes(a.channel)))
  const reports=reusableReports(old,previous)
  if (reports) return {marketKey:memo.marketKey,channels:memo.channels,previous:{market,reports}}
}

async function assess(pool:Pool, owner:string, brand:string, accounts:Accounts,
  basis:Parameters<typeof studyNetwork>[1], reason:BrandReasoner, channel:Network, keys?:ChannelKeys) {
  const own=accounts.filter(a=>a.channel===channel)
  const evidence=await Promise.all(own.map(a=>accountEvidence(pool,owner,brand,a)))
  if (keys && "ownerId" in basis) {
    // Read provider evidence anew. Only normalize the poll clock, not published
    // dates, measured posts, their counts or whether a measurement was available.
    const measurements=evidence.map(({metrics,measuredPosts})=>({
      metrics:metrics?{...metrics,observed:studyDay(metrics.observed)}:null,measuredPosts,
    }))
    const p=basis.payload
    const key=studyKey(basis,["channel-research-v2",studyDay(new Date().toISOString()),channel,
      accountScope(owner,brand,own).key,measurements,observedUnderstanding(p.understanding),p.ownerResponses,p.landscape,
      p.buyerResearch,p.marketReview,p.goals,p.feedback.selectedGoalIds])
    keys[channel]=key
    const previous=p.researchMemo?.previous?.reports.find(r=>r.channel===channel)
    if (previous && previous.connected===!!own.length && p.researchMemo?.channels?.[channel]===key) return previous
  }
  return studyNetwork(reason,basis,channel,evidence)
}

// The pre-confirmation read uses an explicitly chosen set of accounts. Do not
// return a partial report or mix an old account's measurements into a new one.
export async function researchChannels(pool:Pool, owner:string, brand:string, session:DiscoverySession, reason:BrandReasoner, keys:ChannelKeys={}):Promise<ChannelStudy> {
  const selected=session.payload.paidResearch
  if (session.ownerId!==owner || session.brandId!==brand || !session.payload.understanding ||
    selected?.status!=="queued" || freeGrant() || (studioBrand() && studioBrand()!==brand) ||
    !await hasDraftSubscription(pool,owner,brand)) throw Error("კვლევისთვის გადაამოწმეთ ანგარიში და ბრენდი.")
  const accounts=await channelAccounts(pool,owner,brand)
  const scope=accountScope(owner,brand,accounts)
  if (!matches(scope,selected)) throw Error("სოციალური გვერდები შეიცვალა. გადაამოწმეთ არხები.")
  const results=await Promise.allSettled(NETWORKS.map(channel=>assess(pool,owner,brand,accounts,session,reason,channel,keys)))
  if (!await hasDraftSubscription(pool,owner,brand) || !matches(await researchScope(pool,owner,brand),selected))
    throw Error("სოციალური გვერდები შეიცვალა. გადაამოწმეთ არხები.")
  const reports=results.map(result=>{
    if (result.status==="rejected") throw result.reason
    return result.value
  })
  return {...scope,status:"ready",reports}
}

function reusableReports(previous:ChannelStudy|undefined, scope:Scope) {
  if (previous?.status!=="ready" || !matches(scope,previous) || previous.reports.length!==NETWORKS.length) return null
  return NETWORKS.every((channel,i)=>previous.reports[i]?.channel===channel &&
    previous.reports[i]?.connected===scope.active.includes(channel)) ? previous.reports : null
}

export function channelKey(basis: NonNullable<Awaited<ReturnType<typeof readBrandDossier>>>, accounts: readonly unknown[]) {
  return createHash("sha256").update(JSON.stringify([
    kind, basis.sessionId, basis.revision, basis.confirmedAt, basis.payload.ownerResponses, accounts,
  ])).digest("hex")
}

async function snapshot(db: Db, owner: string, brand: string) {
  if (freeGrant() || (studioBrand() && studioBrand() !== brand) || !await hasDraftSubscription(db,owner,brand)) return null
  const basis = await readBrandDossier(db,owner,brand)
  if (!basis?.payload.understanding || !basis.payload.envelope) return null
  const accounts = await channelAccounts(db,owner,brand)
  const active = NETWORKS.filter(channel => accounts.some(a => a.channel === channel))
  const key = channelKey(basis,accounts)
  const last = (await db.query<{ payload: Stored; expired: boolean }>(`
    SELECT payload, created_at + ($4*interval '1 millisecond') <= now() AS expired
    FROM brand_discovery_events WHERE session_id=$1 AND revision=$2 AND kind=$3 ORDER BY id DESC LIMIT 1`,
    [basis.sessionId,basis.revision,kind,OPERATOR_LEASE_MS])).rows[0]
  // A confirmed, unchanged brief inherits the three reviewed reports. Use
  // the confirmed dossier key downstream, not the earlier grant fingerprint.
  const inherited=!basis.payload.ownerResponses?.length && basis.payload.paidResearch
    ? reusableReports(basis.payload.paidResearch,accountScope(owner,brand,accounts)) : null
  const valid: Stored | null = last?.payload.key === key ? last.payload :
    inherited ? {key,status:"ready",active,reports:inherited} : null
  const status = valid?.status === "running" && last?.expired ? "queued" : valid?.status ?? "queued"
  const report: ChannelStudy = { key, status, active, reports:valid?.reports ?? [] }
  return { basis, accounts, report, token:valid?.token }
}

export async function readChannelStudy(db: Db, owner: string, brand: string): Promise<ChannelStudy | null> {
  return (await snapshot(db,owner,brand))?.report ?? null
}

export async function requireChannelStudy(db: Db, owner: string, brand: string, strategy?: SocialStrategy | null) {
  const result = await snapshot(db,owner,brand)
  if (result?.report.status !== "ready") throw Error("ჯერ სამივე არხის კვლევა უნდა დასრულდეს.")
  if (!result.report.active.length) throw Error("სტრატეგიის შესადგენად დაუკავშირეთ ბრენდს ერთი სოციალური გვერდი მაინც.")
  if (strategy !== undefined && (!strategy || strategy.payload.channelStudy?.key !== result.report.key))
    throw Error("არხები ან ბრენდის მონაცემები შეიცვალა. განაახლეთ სტრატეგია.")
  return result
}

type Snapshot = NonNullable<Awaited<ReturnType<typeof snapshot>>>
// Keep the confirmed dossier immutable. Each claim, retry and completed sibling
// is a separate checkpoint. A changed grant or new dossier fences late callbacks.
async function transition(pool: Pool, owner: string, brand: string, update: (state: Snapshot) => Stored | null) {
  const c = await pool.connect()
  try {
    await c.query("BEGIN")
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",["brand-confirm:"+brand])
    const state = await snapshot(c,owner,brand)
    const next = state && update(state)
    if (next && state) {
      await c.query("INSERT INTO brand_discovery_events(session_id,revision,kind,payload) VALUES($1,$2,$3,$4::jsonb)",
        [state.basis.sessionId,state.basis.revision,kind,JSON.stringify(next)])
    }
    await c.query("COMMIT")
    return next ? state : null
  } catch (error) { await c.query("ROLLBACK"); throw error } finally { c.release() }
}

export async function retryChannelStudy(pool: Pool, owner: string, brand: string) {
  const changed = await transition(pool,owner,brand,({ report }) =>
    report.status === "failed" ? { ...report, status:"queued" } : null)
  if (!changed) throw Error("არხების კვლევის მდგომარეობა შეიცვალა. განაახლეთ გვერდი.")
}

export async function runChannelStudy(pool: Pool, owner: string, brand: string, substitute?: BrandReasoner) {
  const token = randomUUID()
  const claim = await transition(pool,owner,brand,({ report }) =>
    report.status === "queued" ? { ...report, status:"running", token } : null)
  if (!claim) return
  const live = (state: Snapshot) => state.token === token && state.report.status === "running" && claim.report.key === state.report.key
  try {
    const session = await readDiscovery(pool,owner,claim.basis.sessionId)
    if (session?.status !== "confirmed" || session.brandId !== brand || session.revision !== claim.basis.revision) return
    const reason = substitute ?? createTeamReasoner(pool, owner, run => recordDiscoveryModelRun(pool,session,run), {
      teamContext:contextLoader(pool,owner,brand,{basis:claim.basis,active:[]}),
      model: process.env.OPENAI_PLANNING_MODEL?.trim() || DEFAULT_ROLE_MODEL, reasoningEffort:"low",
    })
    const missing = NETWORKS.filter(channel => !claim.report.reports.some(r => r.channel === channel))
    await Promise.allSettled(missing.map(async channel => {
      const result = await assess(pool,owner,brand,claim.accounts,claim.basis,reason,channel)
      await transition(pool,owner,brand,state => {
        if (!live(state)) return null
        const reports = [...state.report.reports, result].sort((a,b) => NETWORKS.indexOf(a.channel)-NETWORKS.indexOf(b.channel))
        return { ...state.report, reports, token }
      })
    }))
  } finally {
    await transition(pool,owner,brand,state => live(state)
      ? { ...state.report, status:state.report.reports.length === NETWORKS.length ? "ready" : "failed" } : null)
  }
}

// Check the current account set before resuming a worker, including a previously
// queued job on an older connection. Legacy, approved drafts remain readable.
export async function validWeeklyChannels(db: Db, owner: string, runId: string, channels: readonly string[] = []) {
  if (freeGrant()) return freeGrant()?.id === runId
  const row = (await db.query<{ brand_id:string; key:string }>(`
    SELECT r.brand_id, r.payload#>>'{socialStrategy,payload,channelStudy,key}' AS key
    FROM weekly_planning_runs r WHERE r.id=$1 AND r.owner_user_id=$2`, [runId,owner])).rows[0]
  if (!row?.key) return false
  const study = await readChannelStudy(db,owner,row.brand_id)
  return study?.status === "ready" && study.active.length > 0 && row.key === study.key &&
    channels.every(channel => study.active.some(c => c === channel))
}

/** A held lease survives a disconnect. Recheck both the original paid scope and
 * current destinations before the worker can persist an outline or copy. */
export async function validChannelLease(db: Db, runId: string, token: string, channels: readonly string[], planning=false) {
  if (freeGrant()) return freeGrant()?.id === runId
  const lease = (await db.query<{ owner_user_id:string; brand_id:string; studio:boolean }>(`
    SELECT r.owner_user_id, r.brand_id, r.payload->>'manualPostDrafts'='true' AS studio FROM weekly_planning_runs r
    ${planning ? "" : "JOIN weekly_post_batches p ON p.run_id=r.id"} WHERE r.id=$1 AND ${planning ? "r" : "p"}.lease_token=$2`,
    [runId,token])).rows[0]
  if (!lease) return false
  const check = () => validWeeklyChannels(db,lease.owner_user_id,runId,channels)
  return lease.studio && !studioBrand() ? withinStudio(lease.owner_user_id,lease.brand_id,check) : check()
}
