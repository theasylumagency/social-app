import { randomUUID } from "node:crypto"
import type { PoolClient } from "pg"
import { CREDIT_UNIT_TETRI } from "../../application/subscriptions/catalog.mjs"
import type { WorkspaceAccess } from "../../infrastructure/postgres/workspace-store"
import { grantVisualPurchase } from "../../infrastructure/postgres/visual-credit-store"
import { membership, personal, type Membership } from "./orders"
import { isTest } from "./payments"
import { merchantId } from "./flitt.mjs"

export { CREDIT_UNIT_TETRI }
export const CREDIT_LIMIT = 100_000
export type RefillEvent = {
  generationId: string; before: number; after: number; periodStart: Date; periodEnd: Date
}
export type Refill = {
  merchant_id: string; enabled: boolean; threshold: number; quantity: number; monthly_limit: number; unit_price: number
  revision: string; source_id: string | null; token_box: string | null; membership_id: string | null; issue: string | null
}
export async function settings(c: PoolClient, workspace: string, mid: string): Promise<Refill | null> {
  return (await c.query<Refill>("SELECT * FROM sandbox_credit_settings WHERE workspace_id=$1 AND merchant_id=$2", [workspace, mid])).rows[0] ?? null
}
export async function budget(c: PoolClient, workspace: string, start: Date, end: Date, local = false) {
  // Count authorized orders by their original period, including unresolved attempts.
  const { rows: [row] } = await c.query<{ spent: string; pending: string }>(`SELECT
    coalesce(sum(amount) FILTER (WHERE state='approved'),0) AS spent,
    coalesce(sum(amount) FILTER (WHERE state IN ('queued','processing','created')),0) AS pending
    FROM sandbox_credit_orders WHERE workspace_id=$1 AND automatic AND period_start >= $2 AND period_start < $3
    AND (merchant_id='pilot')=$4`,
    [workspace, start, end, local])
  return { spent: Number(row!.spent), pending: Number(row!.pending) }
}
export function crossed(before: number, after: number, threshold: number) {
  return before > threshold && after <= threshold
}
// Renewals/upgrades retain explicit consent. An unrelated later subscription cannot revive it.
export async function continuous(c: PoolClient, m: Membership, original: string | null) {
  if (original === m.id) return true
  if (!original) return false
  return !!(await c.query(`WITH RECURSIVE lineage AS (
    SELECT id,replaces,renewal_of FROM sandbox_checkouts WHERE workspace_id=$1 AND id=$2
    UNION SELECT o.id,o.replaces,o.renewal_of FROM sandbox_checkouts o
      JOIN lineage l ON o.id=coalesce(l.renewal_of,l.replaces) WHERE o.workspace_id=$1 AND (o.merchant_id='pilot')=$4)
    SELECT 1 FROM lineage WHERE id=$3`, [m.workspace_id, m.id, original, m.merchant_id === "pilot"])).rowCount
}

// A pilot grant has no card, receipt or external dispatch. Its local order and
// wallet entry commit together, under the same workspace lock as the debit.
export async function recordPilotCredits(c: PoolClient, access: WorkspaceAccess, requestId: string,
  quantity: number, start: Date, end: Date, revision: string | null = null) {
  const id = "unda-vc-" + randomUUID()
  const created = await c.query(`INSERT INTO sandbox_credit_orders
    (id,workspace_id,merchant_id,request_id,automatic,quantity,unit_price,amount,period_start,period_end,revision,state,checked_at)
    VALUES ($1,$2,'pilot',$3,$4,$5,$6,$7,$8,$9,$10,'approved',now())
    ON CONFLICT (workspace_id,automatic,request_id) DO NOTHING`,
    [id, access.workspaceId, requestId, !!revision, quantity, CREDIT_UNIT_TETRI, quantity * CREDIT_UNIT_TETRI, start, end, revision])
  if (!created.rowCount) return
  await grantVisualPurchase(c, access, { delta: quantity, grantKey: "sandbox:" + id,
    note: revision ? "ავტომატური შევსება · პილოტი" : "კრედიტების შეძენა · პილოტი" })
}

// Called inside the successful generation transaction under the workspace lock.
// Flitt receives only a durable intent here. No network I/O or new card request.
export async function queueCreditTopUp(c: PoolClient, access: WorkspaceAccess, e: RefillEvent) {
  if (process.env.BILLING_MODE !== "flitt-sandbox") return
  const workspace = access.workspaceId
  const { rows: [cfg] } = await c.query<Refill>(
    "SELECT * FROM sandbox_credit_settings WHERE workspace_id=$1 AND enabled", [workspace])
  if (!cfg || !crossed(e.before, e.after, cfg.threshold)) return
  const m = await membership(c, workspace)
  if (!m || m.refund_requested_at || !await continuous(c, m, cfg.membership_id)) return
  const local = m.merchant_id === "pilot"
  let mid: string
  try { mid = local ? "pilot" : merchantId() } catch { return }
  if (cfg.merchant_id !== mid || (!local && (!isTest() || personal(m)))) return
  const amount = cfg.quantity * CREDIT_UNIT_TETRI
  const { spent, pending } = await budget(c, workspace, e.periodStart, e.periodEnd, local)
  let issue: string | null = null
  if (cfg.unit_price !== CREDIT_UNIT_TETRI) issue = "price"
  else if (spent + pending + amount > cfg.monthly_limit) issue = "limit"
  else if (local) {
    await recordPilotCredits(c, access, e.generationId, cfg.quantity, e.periodStart, e.periodEnd, cfg.revision)
  } else {
    const created = await c.query(`INSERT INTO sandbox_credit_orders
      (id,workspace_id,merchant_id,request_id,automatic,quantity,unit_price,amount,period_start,period_end,revision,state)
      VALUES ($1,$2,$3,$4,true,$5,$6,$7,$8,$9,$10,'queued') ON CONFLICT DO NOTHING`,
      ["unda-vc-" + randomUUID(), workspace, mid, e.generationId, cfg.quantity, CREDIT_UNIT_TETRI, amount,
        e.periodStart, e.periodEnd, cfg.revision])
    if (!created.rowCount) return
  }
  await c.query("UPDATE sandbox_credit_settings SET issue=$2 WHERE workspace_id=$1", [workspace, issue])
}
