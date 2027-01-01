import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { VisualError, type VisualPolicy } from "../../application/visuals/policy"
import type { VisualBalance, VisualCreditReason } from "../../application/visuals/types"
import { creditMonth, type VisualCreditPeriod } from "../../application/visuals/credit-period"
import { isLive, isTest } from "../../lib/billing/payments"
import type { WorkspaceAccess } from "./workspace-store"

type Db = Pool | PoolClient
type Fund = "purchase" | "sandbox" | "allowance" | "demo"
type Bucket = { fund: Fund; allowance_start: Date | null; remaining: number; reserved: number; issued: number }
type Grant = { delta: number; grantKey: string; note?: string }
type Item = { id: string; delta: number; reason: VisualCreditReason | "allowance_expired"; createdAt: Date; brand: string | null; note: string | null }

export async function lockVisualWorkspace(c: PoolClient, access: WorkspaceAccess) {
  const row = await c.query("SELECT id FROM workspaces WHERE id=$1 AND owner_user_id=$2 FOR UPDATE", [access.workspaceId, access.userId])
  if (!row.rowCount) throw new VisualError("not_found", "სამუშაო სივრცე ვერ მოიძებნა.", 404)
}
async function transaction<T>(pool: Pool, access: WorkspaceAccess, work: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect()
  try {
    await c.query("BEGIN")
    await lockVisualWorkspace(c, access)
    const result = await work(c)
    await c.query("COMMIT")
    return result
  } catch (e) { await c.query("ROLLBACK"); throw e } finally { c.release() }
}

export async function visualCreditPeriod(db: Db, access: WorkspaceAccess): Promise<(VisualCreditPeriod & { sandboxOrder: boolean; continues: boolean }) | null> {
  const sandbox = process.env.BILLING_MODE === "flitt-sandbox"
  const { rows: [r] } = await db.query<{ plan: string; start: Date; finish: Date; today: Date; sandbox_order:boolean; old_start?:Date|null; manager_extra?:number }>(
    sandbox ? `SELECT c.access_plan AS plan,c.cycle_start AS start,c.cycle_end AS finish,now() AS today,c.merchant_id NOT IN ('bog','grant') AS sandbox_order,a.old_start,
        coalesce(c.manager_extra,0)::int AS manager_extra
      FROM workspaces w JOIN billing_access c ON c.workspace_id=w.id
      LEFT JOIN sandbox_pilot_annual a ON c.merchant_id='pilot' AND a.checkout_id=c.id AND a.starts_at=c.cycle_start
      WHERE w.id=$1 AND w.owner_user_id=$2 AND c.state='approved' AND c.demo_expired_at IS NULL
      AND c.demo_refund_at IS NULL AND c.cycle_start<=now() AND c.cycle_end>now()
      ORDER BY c.cycle_start DESC LIMIT 1`
    : `SELECT s.plan,s.paid_at AS start,s.expires_at AS finish,now() AS today,false AS sandbox_order
      FROM workspaces w JOIN workspace_subscriptions s ON s.workspace_id=w.id
      WHERE w.id=$1 AND w.owner_user_id=$2 AND s.paid_at<=now() AND s.expires_at>now()`,
    [access.workspaceId, access.userId])
  if (!r) return null
  const period = creditMonth(r.plan, r.start, r.finish, r.today, r.manager_extra)
  // Keep the existing grant, reservations and refill cap in the first
  // annual month. Later months follow the new start date.
  if(period && r.old_start && +period.start===+r.start)period.start=r.old_start
  return period && { ...period, sandboxOrder: r.sandbox_order, continues: +r.finish > +period.end }
}

// A fixture seed is only for legacy stand-alone demos. Never add it to a
// Flitt / pilot workspace, even when the image provider is in demo mode.
export async function seedDemoCreditsIfNeeded(db: Db, access: WorkspaceAccess, policy: VisualPolicy) {
  if (!policy.seedCredits || !policy.enabled || process.env.BILLING_MODE === "flitt-sandbox") return
  await db.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,fund)
    SELECT $1,id,$3,'demo_seed','demo_seed:v1','demo' FROM workspaces w WHERE id=$2 AND owner_user_id=$4
    AND NOT EXISTS(SELECT 1 FROM workspace_subscriptions WHERE workspace_id=w.id)
    ON CONFLICT DO NOTHING`, [randomUUID(), access.workspaceId, policy.seedCredits, access.userId])
}

async function buckets(c: PoolClient, workspace: string) {
  return (await c.query<Bucket>(`SELECT fund,allowance_start,sum(delta)::int AS remaining,
    sum(pending)::int AS reserved,
    coalesce(sum(delta) FILTER (WHERE delta>0),0)::int AS issued FROM (
      SELECT fund,allowance_start,delta,0 AS pending FROM visual_credit_ledger WHERE workspace_id=$1
      UNION ALL SELECT credit_fund,allowance_start,0,1 FROM visual_generations WHERE workspace_id=$1 AND status='pending'
      UNION ALL SELECT fund,allowance_start,0,credits FROM reel_credit_reservations WHERE workspace_id=$1
      -- Waiting work is reserved, never debited. A worker atomically replaces
      -- each hold with a normal generation or reel reservation, or releases it.
      UNION ALL SELECT h->>'fund',(h->>'start')::timestamptz,0,(h->>'credits')::int
        FROM weekly_planning_events e
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN e.kind='studio-order' THEN e.payload->'items' END) item
        CROSS JOIN LATERAL jsonb_array_elements(item->'holds') h
        WHERE e.kind='studio-order' AND e.payload->>'workspace'=$1
          AND e.payload->>'state'='working' AND item->>'status'='waiting'
    ) entries GROUP BY fund,allowance_start`, [workspace])).rows
}
const unused = (b: Bucket) => b.remaining - b.reserved
const isPlan = (b: Bucket) => b.fund === "allowance" || b.fund === "demo"

/** Must hold the workspace lock. Lazily synchronize on every balance read and
 * admission. An unused intervening month cannot add to this month's balance. */
export async function lockedVisualWallet(c: PoolClient, access: WorkspaceAccess) {
  const period = await visualCreditPeriod(c, access)
  const sandbox = process.env.BILLING_MODE === "flitt-sandbox"
  const rows = await buckets(c, access.workspaceId)
  const active = rows.find(b => b.fund === "allowance" && period && b.allowance_start?.getTime() === period.start.getTime())
  const expired = rows.filter(b => b.fund === "allowance" ? b !== active : b.fund === "demo" && (!!period || sandbox))
  for (const b of expired) {
    const amount = unused(b)
    if (amount <= 0) continue
    await c.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,fund,allowance_start)
      VALUES($1,$2,$3,'manual_adjustment',$4,$5,$6)`,
      [randomUUID(),access.workspaceId,-amount,"wallet:expiry:"+randomUUID(),b.fund,b.allowance_start])
    b.remaining -= amount
  }
  if (period) {
    // Upgrades keep the same cycle_start. Only grant the difference.
    let granted = active?.issued ?? 0
    if (rows.some(b => b.fund === "demo")) {
      const prior = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM visual_generations
        WHERE workspace_id=$1 AND credit_fund='demo' AND created_at>=$2 AND status IN ('succeeded','pending')`,
      [access.workspaceId,period.start])
      granted += prior.rows[0]!.n
    }
    const delta = period.quota - granted
    if (delta > 0) {
      const key = "wallet:month:" + period.start.toISOString() + ":" + granted + ":" + period.quota
      await c.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,fund,allowance_start)
        VALUES($1,$2,$3,'subscription_allowance',$4,'allowance',$5)`,
        [randomUUID(),access.workspaceId,delta,key,period.start])
      if (active) active.remaining += delta
      else rows.push({ fund:"allowance", allowance_start:period.start, remaining:delta, reserved:0, issued:delta })
    }
  }
  // Historical pilot and Flitt balances stay in their original fund. A live
  // term cannot spend a test grant, even during the mixed-mode rollout.
  const showSandbox = sandbox && (period?.sandboxOrder ?? isTest())
  const protectPurchases = showSandbox && isLive()
  const usable = rows.filter(b => !expired.includes(b) && (showSandbox || b.fund !== "sandbox") &&
    (!protectPurchases || b.fund !== "purchase"))
  const includedCredits = usable.filter(isPlan).reduce((n,b) => n + unused(b),0)
  const purchasedCredits = usable.filter(b => !isPlan(b)).reduce((n,b) => n + unused(b),0)
  const availableCredits = includedCredits + purchasedCredits
  const reservedCredits = rows.reduce((n,b) => n + b.reserved,0)
  const remainingCredits = availableCredits + reservedCredits
  const settled = usable.reduce((n,b) => n + b.remaining,0)
  const spendable = (["allowance", "demo", "sandbox", "purchase"] as const).flatMap(fund =>
    usable.filter(b => b.fund === fund && unused(b) > 0).map(b => ({ ...b, available: unused(b) })))
  return { showSandbox, includedCredits, purchasedCredits, availableCredits, reservedCredits, remainingCredits, period,
    next: spendable[0], settled, spendable }
}

export async function getVisualCreditBalance(db: Db, access: WorkspaceAccess): Promise<VisualBalance> {
  const data = "release" in db ? await lockedVisualWallet(db,access) : await transaction(db,access,c => lockedVisualWallet(c,access))
  return { remainingCredits:data.remainingCredits, reservedCredits:data.reservedCredits, availableCredits:data.availableCredits }
}

export async function readVisualWallet(pool: Pool, access: WorkspaceAccess) {
  return transaction(pool, access, async c => {
    const {showSandbox,remainingCredits,reservedCredits,availableCredits,includedCredits,purchasedCredits,period} = await lockedVisualWallet(c,access)
    // A video can span monthly and purchased credits. Show one transaction.
    const history = (await c.query<Item>(`SELECT coalesce(l.video_job_id,l.id) AS id,sum(l.delta)::int AS delta,
       l.created_at AS "createdAt",p.name AS brand,
       CASE WHEN bool_or(l.grant_key LIKE 'wallet:expiry:%') THEN 'allowance_expired' ELSE l.reason END AS reason,
       max(l.note) FILTER (WHERE l.reason='credit_purchase' AND l.fund='sandbox') AS note
       FROM visual_credit_ledger l LEFT JOIN visual_generations g ON g.id=l.generation_id
       LEFT JOIN reel_jobs j ON j.id=l.video_job_id
       LEFT JOIN brand_profiles p ON p.brand_id=coalesce(g.brand_id,j.brand_id)
       WHERE l.workspace_id=$1 AND ($2::boolean OR l.fund<>'sandbox')
       AND (NOT $3::boolean OR l.fund<>'purchase')
       AND (l.grant_key IS NULL OR l.grant_key NOT LIKE 'wallet:legacy-adjust:%')
       GROUP BY coalesce(l.video_job_id,l.id),l.created_at,p.name,l.reason
       ORDER BY l.created_at DESC,id DESC LIMIT 60`,
       [access.workspaceId,showSandbox,showSandbox&&isLive()])).rows
    return {remainingCredits,reservedCredits,availableCredits,includedCredits,purchasedCredits,period,history}
  })
}

type GrantReason = Exclude<VisualCreditReason, "generation_success" | "video_success" | "demo_seed">
async function grant(c: PoolClient, access: WorkspaceAccess, input: Grant & { reason: GrantReason }) {
  if (!Number.isSafeInteger(input.delta) || !input.delta || Math.abs(input.delta) > 1_000_000 || !input.grantKey || input.grantKey.startsWith("wallet:") || (input.reason !== "manual_adjustment" && input.delta < 0)) throw Error("Invalid visual credit grant")
  const prior = await c.query("SELECT delta,reason FROM visual_credit_ledger WHERE workspace_id=$1 AND grant_key=$2", [access.workspaceId,input.grantKey])
  if (prior.rows[0]) {
    if (prior.rows[0].delta !== input.delta || prior.rows[0].reason !== input.reason) throw Error("Credit grant key already used")
    return
  }
  let fund: Fund = input.grantKey.startsWith("sandbox:") ? "sandbox" : "purchase"
  const period = input.reason === "subscription_allowance" ? await visualCreditPeriod(c,access) : null
  if (input.reason === "subscription_allowance") {
    if (!period) throw Error("No active subscription")
    fund = "allowance"
  }
  if (input.delta < 0) {
    const source = (await buckets(c,access.workspaceId)).find(b => b.fund===fund)
    if (!source || unused(source)+input.delta<0) throw Error("Credit adjustment exceeds available balance")
  }
  await c.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,note,fund,allowance_start)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(),access.workspaceId,input.delta,input.reason,input.grantKey,input.note ?? null,fund,period?.start ?? null])
}

export async function grantVisualPurchase(c: PoolClient, access: WorkspaceAccess, input: Grant) {
  await lockVisualWorkspace(c,access)
  await grant(c,access,{ ...input, reason:"credit_purchase" })
}

export async function addVisualCredits(pool: Pool, access: WorkspaceAccess, input: Grant & { reason: GrantReason }) {
  return transaction(pool,access,c => grant(c,access,input))
}

// Called only after a provider verifies a full refund. A partially spent or
// reserved purchase is left for review instead of overdrawing the wallet.
export async function reverseVisualPurchase(c: PoolClient, access: WorkspaceAccess, key: string, quantity: number) {
  await lockVisualWorkspace(c, access)
  if (!key.startsWith("live-credit:") || !Number.isSafeInteger(quantity) || quantity < 1) throw Error("Invalid credit reversal")
  const source = await c.query(`SELECT 1 FROM visual_credit_ledger WHERE workspace_id=$1 AND grant_key=$2
    AND reason='credit_purchase' AND delta=$3 AND fund='purchase'`, [access.workspaceId,key,quantity])
  if (!source.rowCount) throw Error("Missing credit purchase")
  const balance = (await buckets(c,access.workspaceId)).find(b => b.fund==="purchase")
  if (!balance || unused(balance) < quantity) return false
  await grant(c,access,{ delta:-quantity,grantKey:"refund:"+key,reason:"manual_adjustment",note:"კრედიტების საფასურის დაბრუნება" })
  return true
}
