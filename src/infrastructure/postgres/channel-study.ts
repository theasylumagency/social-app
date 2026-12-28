import { createHash, randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { NETWORKS, studyNetwork, type ChannelStudy } from "../../blueprints/social/strategy/channel-study"
import type { SocialStrategy } from "../../blueprints/social/strategy/model"
import { createBrandReasoner, type BrandReasoner } from "../models/brand-reasoning"
import { DEFAULT_ROLE_MODEL, OPERATOR_LEASE_MS } from "../models/runtime-policy"
import { readBrandDossier, readDiscovery, recordDiscoveryModelRun } from "./brand-discovery-store"
import { channelAccounts, accountEvidence } from "./channel-accounts"
import { freeGrant, hasDraftSubscription, studioBrand, withinStudio } from "./studio-access"

export type { ChannelStudy }
type Db = Pool | PoolClient
const kind = "channel-study-v1"
type Stored = ChannelStudy & { token?: string }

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
  const valid = last?.payload.key === key ? last.payload : null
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
    const reason = substitute ?? createBrandReasoner(run => recordDiscoveryModelRun(pool,session,run), {
      model: process.env.OPENAI_PLANNING_MODEL?.trim() || DEFAULT_ROLE_MODEL, reasoningEffort:"low",
    })
    const missing = NETWORKS.filter(channel => !claim.report.reports.some(r => r.channel === channel))
    await Promise.allSettled(missing.map(async channel => {
      const accounts = claim.accounts.filter(a => a.channel === channel)
      const evidence = await Promise.all(accounts.map(a => accountEvidence(pool,owner,brand,a)))
      const result = await studyNetwork(reason,claim.basis,channel,evidence)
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
