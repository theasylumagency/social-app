import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { assertWorkspaceAccess, type WorkspaceAccess } from "../../infrastructure/postgres/workspace-store"
import { grantVisualPurchase, visualCreditPeriod } from "../../infrastructure/postgres/visual-credit-store"
import { membership, personal, sandboxStore, serialized, type Membership } from "./orders"
import { budget, continuous, recordPilotCredits, settings, CREDIT_LIMIT, CREDIT_UNIT_TETRI, type Refill } from "./credit-queue"
import { isLive, isTest } from "./payments"
import { liveCreditAction, readLiveCredits } from "./live-credits"
import * as flitt from "./flitt.mjs"

type CreditOrder = {
  id: string; workspace_id: string; merchant_id: string; quantity: number; unit_price: number; amount: number
  revision: string | null; automatic: boolean; save_card: boolean; created_at: Date
  state: string; pid: string; url: string | null; period_start: Date; period_end: Date
}
type Source = {
  id: string; merchant_id: string; pid: string; amount: number; token_box: string; save_card: boolean
}
type Result = { status: "saved" | "disabled" | "invalid" | "rate" | "unavailable" | "pending" | "gateway" | "card" | "result" } | { url: string }
type Db = Pool | PoolClient
// A new, disabled refill form suggests two purchases per month. Existing
// limits and orders always retain the agreed amount in tetri.
const defaultQuantity = 20
const pending = "state IN ('queued','created','processing')"
const key = (n: FormDataEntryValue | null) => typeof n === "string" ? n : ""
const integer = (s: string, min: number) => /^\d{1,6}$/.test(s) && +s >= min && +s <= CREDIT_LIMIT ? +s : null
export function limitTetri(value: string) {
  const parts = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(value)
  if (!parts) return null
  const n = Number(parts[1]) * 100 + Number((parts[2] ?? "").padEnd(2, "0"))
  return n > 0 && n <= 100_000_000 ? n : null
}
export function refillTerms(data: FormData) {
  const quantity = integer(key(data.get("quantity")), 1)
  const threshold = integer(key(data.get("threshold")), 0)
  const limit = limitTetri(key(data.get("limit")))
  if (!quantity || threshold === null || !limit || limit < quantity * CREDIT_UNIT_TETRI ||
    key(data.get("unit")) !== String(CREDIT_UNIT_TETRI)) return null
  return { quantity, threshold, limit, enabled: data.get("enabled") === "yes" }
}
function midOrNull() {
  try { return flitt.merchantId() } catch { return null }
}

async function currentOrder(c: Db, workspace: string) {
  const { rows } = await c.query<CreditOrder>(`SELECT * FROM sandbox_credit_orders WHERE workspace_id=$1 AND ${pending}`, [workspace])
  return rows[0]
}
// A stale external checkout must not send a pilot workspace to the gateway.
async function syncOpenOrder(pool: Pool, workspace: string) {
  const { rows: [order] } = await pool.query<{id: string; merchant_id: string}>(`SELECT id,merchant_id
    FROM sandbox_credit_orders WHERE workspace_id=$1 AND state IN ('created','processing')
      AND merchant_id<>'pilot' AND NOT EXISTS (SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1
        AND merchant_id='pilot' AND state='approved' AND demo_refund_at IS NULL AND demo_expired_at IS NULL)`, [workspace])
  if (order && order.merchant_id === midOrNull()) await reconcileCreditOrder(pool, order.id)
}
// A credit-only authorization keeps a sealed copy separate from the renewal consent.
// Its source must belong to the same workspace and the configured test merchant.
async function source(c: PoolClient, m: Membership, mid: string, cfg: Refill | null): Promise<Source | null> {
  if (cfg?.enabled && cfg.token_box && cfg.source_id && await continuous(c, m, cfg.membership_id)) {
    const table = cfg.source_id.startsWith("unda-vc-") ? "sandbox_credit_orders" : "sandbox_checkouts"
    const { rows: [row] } = await c.query<Source>(`SELECT id,merchant_id,pid,amount,save_card FROM ${table}
      WHERE workspace_id=$1 AND merchant_id=$2 AND id=$3 AND state='approved' AND save_card
      ${table === "sandbox_checkouts" ? "AND demo_refund_at IS NULL AND refund_requested_at IS NULL" : ""}`,
      [m.workspace_id, mid, cfg.source_id])
    if (row) return { ...row, token_box: cfg.token_box }
  }
  const { rows: [card] } = await c.query<Source>(`SELECT id,merchant_id,pid,amount,save_card,token_box FROM sandbox_credit_orders
    WHERE workspace_id=$1 AND merchant_id=$2 AND state='approved' AND token_box IS NOT NULL AND save_card
    ORDER BY created_at DESC LIMIT 1`, [m.workspace_id, mid])
  if (card) return card
  if (m.merchant_id !== mid || !m.token_box || !m.save_card) return null
  const { rows: [token] } = await c.query<Source>(`SELECT id,merchant_id,pid,amount,save_card FROM sandbox_checkouts
    WHERE id=$1 AND workspace_id=$2 AND merchant_id=$3 AND state='approved' AND demo_refund_at IS NULL
    AND refund_requested_at IS NULL AND save_card`, [m.token_source ?? m.id, m.workspace_id, mid])
  return token ? { ...token, token_box: m.token_box } : null
}

async function cancelQueued(c: PoolClient, workspace: string) {
  await c.query("UPDATE sandbox_credit_orders SET state='cancelled',checked_at=now() WHERE workspace_id=$1 AND state='queued'", [workspace])
}
async function disable(c: PoolClient, workspace: string) {
  await cancelQueued(c, workspace)
  await c.query(`UPDATE sandbox_credit_settings SET enabled=false,token_box=NULL,source_id=NULL,issue=NULL,
    changed_at=now(),revision=$2 WHERE workspace_id=$1`, [workspace, randomUUID()])
  await c.query("UPDATE sandbox_credit_orders SET token_box=NULL WHERE workspace_id=$1 AND token_box IS NOT NULL", [workspace])
}

export async function creditAction(pool: Pool, access: WorkspaceAccess, data: FormData): Promise<Result> {
  const workspace = access.workspaceId, action = key(data.get("action"))
  if (process.env.BILLING_MODE !== "flitt-sandbox") return { status: "unavailable" }
  // A saved test form cannot turn into a real purchase, or vice versa.
  if (data.has("mode")) return liveCreditAction(pool, access, data)
  if (isTest() && (action === "buy" || action === "resume")) await syncOpenOrder(pool, workspace)
  return serialized<Result>(pool, workspace, async c => {
    await assertWorkspaceAccess(c, access)
    if (action === "disable") {
      await disable(c, workspace)
      return { status: "disabled" }
    }
    const m = await membership(c, workspace)
    const local = m?.merchant_id === "pilot"
    if (!local && (!isTest() || personal(m))) return { status: "unavailable" }
    const mid = local ? "pilot" : midOrNull()
    const period = await visualCreditPeriod(c, access)
    if (!mid || !m || m.refund_requested_at || !period) return { status: "unavailable" }
    if (action === "settings") {
      const t = refillTerms(data)
      if (!t) return { status: "invalid" }
      if (!local && t.enabled && !await sandboxStore(pool).renewalReady(c)) return { status: "unavailable" }
      const cfg = await settings(c, workspace, mid)
      const card = !local && t.enabled ? await source(c, m, mid, cfg) : null
      if (!local && t.enabled && !card) return { status: "card" }
      await cancelQueued(c, workspace)
      await c.query(`INSERT INTO sandbox_credit_settings(workspace_id,merchant_id,threshold,quantity,monthly_limit,enabled,
        unit_price,revision,source_id,token_box,membership_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT(workspace_id) DO UPDATE SET merchant_id=excluded.merchant_id,threshold=excluded.threshold,
        quantity=excluded.quantity,monthly_limit=excluded.monthly_limit,enabled=excluded.enabled,
        unit_price=excluded.unit_price,revision=excluded.revision,source_id=excluded.source_id,token_box=excluded.token_box,
        membership_id=excluded.membership_id,issue=NULL,changed_at=now()`,
        [workspace, mid, t.threshold, t.quantity, t.limit, t.enabled, CREDIT_UNIT_TETRI, randomUUID(), card?.id, card?.token_box, m.id])
      if (!t.enabled && cfg?.enabled) await disable(c, workspace)
      return { status: "saved" }
    }
    if (action !== "buy" && action !== "resume") return { status: "invalid" }
    const quantity = integer(key(data.get("quantity")), 1)
    const requestId = key(data.get("requestId"))
    const save = data.get("save") === "yes"
    if (local && (save || action === "resume")) return { status: "invalid" }
    const open = local ? null : await currentOrder(c, workspace)
    if (action === "resume" || open) {
      if (action === "resume" && open?.id === data.get("id") && open.state === "created" && open.url
        && open.merchant_id === mid && !open.automatic && open.unit_price === CREDIT_UNIT_TETRI) {
        return { url: flitt.checkedUrl(open.url) }
      }
      return { status: open ? "pending" : "result" }
    }
    if (!quantity || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(requestId)
      || data.get("amount") !== String(quantity * CREDIT_UNIT_TETRI)) return { status: "invalid" }
    if ((await c.query("SELECT 1 FROM sandbox_credit_orders WHERE workspace_id=$1 AND NOT automatic AND request_id=$2", [workspace, requestId])).rowCount) {
      return { status: "result" }
    }
    if (save && !await sandboxStore(pool).renewalReady(c)) return { status: "unavailable" }
    if ((await c.query(`SELECT 1 FROM sandbox_credit_orders WHERE workspace_id=$1 AND NOT automatic
      AND (merchant_id='pilot')=$2 AND created_at>now()-interval '1 hour' LIMIT 5`, [workspace, local])).rowCount === 5) return { status: "rate" }
    if (local) {
      await recordPilotCredits(c, access, requestId, quantity, period.start, period.end)
      return { status: "result" }
    }
    const id = "unda-vc-" + randomUUID(), amount = quantity * CREDIT_UNIT_TETRI
    const checkout = await flitt.checkout(id, { amount, name: quantity + " credits", period: "one-time" },
      { save, returnUrl: flitt.origin + "/payment/result?section=credits" })
    const url = flitt.checkedUrl(checkout.url)
    await c.query(`INSERT INTO sandbox_credit_orders(id,workspace_id,merchant_id,request_id,automatic,quantity,unit_price,
      amount,period_start,period_end,state,url,pid,save_card) VALUES ($1,$2,$3,$4,false,$5,$6,$7,$8,$9,'created',$10,$11,$12)`,
      [id, workspace, mid, requestId, quantity, CREDIT_UNIT_TETRI, amount, period.start, period.end, url, checkout.pid, save])
    return { url }
  })
}

// Only a fresh, signed, test-marked provider response can commit an order.
// The grant and receipt share a transaction. No payment row ever extends membership.
export async function reconcileCreditOrder(pool: Pool, id: string) {
  const mid = flitt.merchantId()
  const { rows: [order] } = await pool.query<CreditOrder>(
    "SELECT * FROM sandbox_credit_orders WHERE id=$1 AND merchant_id=$2", [id, mid])
  if (!order || order.state === "queued") return false
  if (!["processing", "created"].includes(order.state)) return true
  const receipt = await flitt.details(order)
  const next = order.automatic && receipt.state === "created" ? "processing" : receipt.state
  return serialized(pool, order.workspace_id, async c => {
    const { rows: [locked] } = await c.query<CreditOrder>("SELECT * FROM sandbox_credit_orders WHERE id=$1 FOR UPDATE", [id])
    if (!locked || !["processing", "created"].includes(locked.state)) return true
    if (locked.pid && locked.pid !== receipt.pid) throw Error("Credit payment mismatch")
    if (next === "approved") {
      const { rows: [owner] } = await c.query<{ owner_user_id: string }>("SELECT owner_user_id FROM workspaces WHERE id=$1", [locked.workspace_id])
      if (!owner) throw Error("Credit owner missing")
      await grantVisualPurchase(c, { workspaceId: locked.workspace_id, userId: owner.owner_user_id },
        { delta: locked.quantity, grantKey: "sandbox:" + id, note: locked.automatic ? "ავტომატური შევსება · სატესტო" : "კრედიტების შეძენა · სატესტო" })
      if (receipt.token) await c.query("UPDATE sandbox_credit_orders SET token_box=NULL WHERE workspace_id=$1 AND token_box IS NOT NULL", [locked.workspace_id])
      await c.query("UPDATE sandbox_credit_settings SET issue=NULL WHERE workspace_id=$1 AND merchant_id=$2", [locked.workspace_id, mid])
    }
    await c.query(`UPDATE sandbox_credit_orders SET state=$2,pid=coalesce(nullif($3,''),pid),checked_at=now(),
      url=CASE WHEN $2='created' THEN url END,token_box=$4 WHERE id=$1`, [id, next, receipt.pid, receipt.token])
    return next !== "processing" && next !== "created"
  })
}

// Claim once, commit, then talk to the gateway. An interrupted dispatch is reconciled
// by the same order id. A background task must never re-submit an uncertain rebill.
async function dispatch(pool: Pool, item: CreditOrder) {
  const mid = flitt.merchantId()
  const workspace = item.workspace_id
  const task = await serialized(pool, workspace, async c => {
    const order = await currentOrder(c, workspace)
    if (order?.state !== "queued" || order.id !== item.id || order.merchant_id !== mid) return null
    const cfg = await settings(c, workspace, mid)
    const m = await membership(c, workspace)
    async function stop(reason: string) {
      await cancelQueued(c, workspace)
      await c.query("UPDATE sandbox_credit_settings SET issue=$2 WHERE workspace_id=$1 AND revision=$3", [workspace, reason, item.revision])
      return null
    }
    if (!isTest() || !m || m.merchant_id === "pilot" || personal(m) || m.refund_requested_at || !cfg?.enabled || cfg.revision !== order.revision ||
      !await continuous(c, m, cfg.membership_id)) return stop("inactive")
    if (order.period_end.getTime() <= Date.now()) return stop("period")
    if (cfg.unit_price !== CREDIT_UNIT_TETRI || order.unit_price !== cfg.unit_price || order.quantity !== cfg.quantity) return stop("price")
    const reserved = await budget(c, workspace, order.period_start, order.period_end)
    if (reserved.spent + reserved.pending > cfg.monthly_limit) return stop("limit")
    const card = await source(c, m, mid, cfg)
    if (!card || card.id !== cfg.source_id || !await sandboxStore(pool).renewalReady(c)) return stop("card")
    await c.query("UPDATE sandbox_credit_orders SET state='processing',claimed_at=now(),checked_at=now() WHERE id=$1", [order.id])
    return { order, card }
  })
  if (!task) return
  let sent = false
  try {
    await flitt.recur({ ...task.order, renewal_of: task.card.id, plan: "credits", period: "auto" },
      task.card, () => { sent = true })
  } catch (error) {
    if (!sent) await serialized(pool, workspace, async c => {
      const cancelled = await c.query("UPDATE sandbox_credit_orders SET state='cancelled',checked_at=now() WHERE id=$1 AND state='processing'", [item.id])
      if (cancelled.rowCount) await c.query("UPDATE sandbox_credit_settings SET issue='gateway' WHERE workspace_id=$1 AND revision=$2", [workspace, item.revision])
    })
    throw error
  }
  await reconcileCreditOrder(pool, item.id)
}

export async function processCreditPayments(pool: Pool) {
  const mid = flitt.merchantId()
  const due = await pool.query<CreditOrder>(`WITH next AS (
    SELECT id FROM sandbox_credit_orders WHERE merchant_id=$1 AND ${pending}
      AND (checked_at IS NULL OR checked_at<now()-CASE WHEN created_at>now()-interval '1 day'
           THEN interval '1 minute' ELSE interval '1 hour' END)
    ORDER BY checked_at NULLS FIRST,created_at LIMIT 20 FOR UPDATE SKIP LOCKED)
    UPDATE sandbox_credit_orders o SET checked_at=now() FROM next WHERE o.id=next.id RETURNING o.*`, [mid])
  let failed = 0
  for (const order of due.rows) {
    try {
      if (order.state === "queued") await dispatch(pool, order)
      else await reconcileCreditOrder(pool, order.id)
    } catch { failed++ }
  }
  return failed
}

export async function readCreditPayments(pool: Pool, access: WorkspaceAccess, force = false) {
  const workspace = access.workspaceId
  let serviceIssue: string | null = null
  if (isLive()) {
    const pilot = await serialized(pool, workspace, async c => {
      await assertWorkspaceAccess(c, access)
      return (await membership(c, workspace))?.merchant_id === "pilot"
    })
    if (!pilot) return readLiveCredits(pool, access, force)
  }
  if (force && isTest() && process.env.BILLING_MODE === "flitt-sandbox") {
    try { await syncOpenOrder(pool, workspace) } catch { serviceIssue = "gateway" }
  }
  return serialized(pool, workspace, async c => {
    await assertWorkspaceAccess(c, access)
    const m = process.env.BILLING_MODE === "flitt-sandbox" ? await membership(c, workspace) : null
    const local = m?.merchant_id === "pilot"
    const mid = local ? "pilot" : midOrNull()
    const period = mid && m ? await visualCreditPeriod(c, access) : null
    const ready = !!(mid && m && !m.refund_requested_at && period && (local || (isTest() && period.sandboxOrder)))
    const canSave = !local && ready && await sandboxStore(pool).renewalReady(c)
    const cfg = mid ? await settings(c, workspace, mid) : null
    const hasCard = !!(!local && mid && ready && m && await source(c, m, mid, cfg))
    const active = !!(ready && m && cfg?.enabled && await continuous(c, m, cfg.membership_id))
    const samePrice = !cfg || cfg.unit_price === CREDIT_UNIT_TETRI
    const spend = period ? await budget(c, workspace, period.start, period.end, local) : { spent: 0, pending: 0 }
    const issue = cfg?.issue === "limit" && spend.spent + spend.pending + cfg.quantity * CREDIT_UNIT_TETRI <= cfg.monthly_limit
      ? null : cfg?.issue ?? null
    const { rows } = await c.query<CreditOrder>(`SELECT * FROM sandbox_credit_orders
      WHERE workspace_id=$1 AND merchant_id=$2 ORDER BY created_at DESC LIMIT 15`, [workspace, mid])
    return {
      live: false, ready, local, canSave, hasCard,
      settings: { enabled: active && samePrice && (local || (hasCard && canSave)), threshold: cfg?.threshold ?? 10, quantity: cfg?.quantity ?? defaultQuantity,
        limit: cfg?.monthly_limit ?? 2 * defaultQuantity * CREDIT_UNIT_TETRI, ...spend },
      orders: rows.map(o => ({ id: o.id, quantity: o.quantity, amount: o.amount, automatic: o.automatic,
        createdAt: o.created_at.toISOString(), state: o.state, resume: !o.automatic && o.state === "created" && !!o.url && o.unit_price === CREDIT_UNIT_TETRI })),
      issue: serviceIssue ?? (!samePrice ? "price" : cfg?.enabled && !active ? "inactive" : issue),
    }
  })
}
