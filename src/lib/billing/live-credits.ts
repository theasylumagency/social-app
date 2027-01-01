import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import type { WorkspaceAccess } from "../../infrastructure/postgres/workspace-store"
import { assertWorkspaceAccess } from "../../infrastructure/postgres/workspace-store"
import { grantVisualPurchase, reverseVisualPurchase } from "../../infrastructure/postgres/visual-credit-store"
import { CREDIT_LIMIT, CREDIT_UNIT_TETRI } from "./credit-queue"
import { serialized } from "./orders"
import { betaMember } from "../auth/beta"
import { gatewayFor, isLive, liveGateway } from "./payments"

type Order = {
  id: string; workspace_id: string; owner_id: string; provider: string; amount: number
  quantity: number; unit_price: number; state: string; order_id: string | null
  checkout_url: string | null; created_at: Date; credited_at: Date | null; refunded_at: Date | null
}
type Result = { status: "unavailable" | "invalid" | "result" | "pending" | "rate" } | { url: string }
const uuid = (id: unknown): id is string => typeof id === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
const grantKey = (id: string) => "live-credit:" + id

// Only an active, paid, non-disputed plan can *start* a live transaction.
// A receipt for an existing order still settles after the term or a bank switch.
async function eligible(c: PoolClient, access: WorkspaceAccess) {
  if (!betaMember(access.userId)) return false
  const found = await c.query(`SELECT 1 FROM personal_offers o
    JOIN billing_access b ON b.workspace_id=o.workspace_id AND b.id='offer-'||o.id
    JOIN workspaces w ON w.id=o.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
    WHERE w.id=$1 AND u.id=$2 AND u."emailVerified" AND lower(u.email)=o.claimed_email
      AND o.amount>0 AND o.status='active' AND o.refund_requested_at IS NULL
      AND b.state='approved' AND b.cycle_start<=now() AND b.cycle_end>now()
    LIMIT 1 FOR SHARE OF o,u`, [access.workspaceId, access.userId])
  return found.rowCount === 1
}

async function reconcile(pool: Pool, order: Order, bankId = order.order_id) {
  if (!bankId || (order.order_id && order.order_id !== bankId)) throw Error("Credit order mismatch")
  const receipt = await gatewayFor(order.provider).details({ id: order.id, orderId: bankId, amount: order.amount })
  await serialized(pool, order.workspace_id, async c => {
    const { rows: [locked] } = await c.query<Order>("SELECT * FROM live_credit_orders WHERE id=$1 FOR UPDATE", [order.id])
    if (!locked || (locked.order_id && locked.order_id !== bankId) || locked.provider !== order.provider ||
        locked.workspace_id !== order.workspace_id || locked.owner_id !== order.owner_id ||
        locked.amount !== order.amount || locked.quantity !== order.quantity) throw Error("Credit order changed")
    // A duplicate full refund callback must never debit a later purchase
    // when the original reversal was left for manual review.
    if (locked.refunded_at || locked.state === "declined") return
    const access = { workspaceId: locked.workspace_id, userId: locked.owner_id }
    await assertWorkspaceAccess(c, access)
    let next = locked.state
    if (receipt === "approved" && locked.state === "pending") {
      await grantVisualPurchase(c, access, { delta: locked.quantity, grantKey: grantKey(locked.id) })
      next = "approved"
    } else if (receipt === "declined" && locked.state === "pending") {
      next = "declined"
    } else if (receipt === "partial") {
      next = "review"
    } else if (receipt === "refunded") {
      // A reversal can arrive before approval. Never take a plan allowance or
      // consume reserved credits to cover a purchase that was already used.
      const recovered = !locked.credited_at ||
        await reverseVisualPurchase(c, access, grantKey(locked.id), locked.quantity)
      next = recovered ? "refunded" : "review"
    }
    await c.query(`UPDATE live_credit_orders SET order_id=$2, checked_at=now(), state=$3,
        credited_at=CASE WHEN $3='approved' THEN coalesce(credited_at,now()) ELSE credited_at END,
        refunded_at=CASE WHEN $4 THEN now() ELSE refunded_at END,
        checkout_url=CASE WHEN $3='pending' THEN checkout_url END WHERE id=$1`, [locked.id, bankId, next, receipt === "refunded"])
  })
}

// Called only after verification of the provider signature. The order and amount
// are checked against a fresh receipt, including when the callback raced creation.
export async function receiveCreditEvent(pool: Pool, ids: { externalId: string; orderId: string }, provider = "bog"): Promise<number | null> {
  if (!uuid(ids.externalId)) return null
  const { rows: [order] } = await pool.query<Order>("SELECT * FROM live_credit_orders WHERE id=$1", [ids.externalId])
  if (!order) return null
  if (order.provider !== provider || (order.order_id && ids.orderId !== order.order_id)) return 404
  await reconcile(pool, order, ids.orderId)
  return 200
}

export async function creditReturn(pool: Pool, owner: string, id: string): Promise<string | null> {
  if (!uuid(id)) return null
  const { rows: [order] } = await pool.query<Order>(`SELECT o.* FROM live_credit_orders o
    JOIN workspaces w ON w.id=o.workspace_id AND w.owner_user_id=o.owner_id
    WHERE o.id=$1 AND o.owner_id=$2`, [id, owner])
  if (!order) return null
  const back = "/cabinet?tab=usage&credit="
  try {
    if (order.order_id && order.state === "pending") await reconcile(pool, order)
    return back + "result"
  } catch { return back + "gateway" }
}

function exact(data: FormData, keys: string[]) {
  return Array.from(data.keys()).length === keys.length &&
    keys.every(k => data.getAll(k).length === 1 && typeof data.get(k) === "string")
}
export async function liveCreditAction(pool: Pool, access: WorkspaceAccess, data: FormData): Promise<Result> {
  const workspace = access.workspaceId
  const owner = access.userId
  if (!isLive() || data.get("actor") !== owner || data.get("mode") !== "live") return { status: "unavailable" }
  const resume = data.get("action") === "resume"
  const request = data.get("requestId")
  const quantity = Number(data.get("quantity"))
  const amount = quantity * CREDIT_UNIT_TETRI
  const common = ["action", "actor", "mode"]
  if (resume ? !exact(data, [...common, "id"]) || !uuid(data.get("id")) :
      !exact(data, [...common, "requestId", "quantity", "amount"]) || data.get("action") !== "buy" ||
      !uuid(request) || !Number.isInteger(quantity) || quantity < 1 || quantity > CREDIT_LIMIT ||
      String(quantity) !== data.get("quantity") || String(amount) !== data.get("amount")) return { status: "invalid" }

  const reserved = await serialized<Result | Order>(pool, workspace, async c => {
    await assertWorkspaceAccess(c, access)
    const { rows: [current] } = await c.query<Order>(
      "SELECT * FROM live_credit_orders WHERE workspace_id=$1 AND state='pending'", [workspace])
    if (resume) {
      if (!current || current.owner_id !== owner || current.id !== data.get("id")) return { status: "invalid" }
      return current
    }
    if (current) return { status: "pending" }
    const gateway = liveGateway()
    if (!gateway || !await eligible(c, access)) return { status: "unavailable" }
    const seen = await c.query("SELECT 1 FROM live_credit_orders WHERE workspace_id=$1 AND request_id=$2", [workspace, request])
    if (seen.rowCount) return { status: "result" }
    const recent = await c.query(`SELECT 1 FROM live_credit_orders WHERE workspace_id=$1
      AND created_at>now()-interval '1 hour' LIMIT 5`, [workspace])
    if (recent.rowCount === 5) return { status: "rate" }
    const { rows: [order] } = await c.query<Order>(`INSERT INTO live_credit_orders
      (id,workspace_id,owner_id,request_id,provider,quantity,unit_price,amount)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [randomUUID(), workspace, owner, request, gateway.provider, quantity, CREDIT_UNIT_TETRI, amount])
    return order!
  })
  if ("status" in reserved || "url" in reserved) return reserved
  if (reserved.order_id) await reconcile(pool, reserved)
  // Reserve and claim in committed transactions. Never hold a workspace lock
  // during network I/O. A timed-out POST reuses the order's idempotency key.
  const claim = await serialized<Result | Order>(pool, workspace, async c => {
    await assertWorkspaceAccess(c, access)
    const { rows: [order] } = await c.query<Order>(`SELECT * FROM live_credit_orders
      WHERE id=$1 AND owner_id=$2 AND workspace_id=$3 AND state='pending' FOR UPDATE`, [reserved.id, owner, workspace])
    if (!order) return { status: "result" }
    if (!await eligible(c, access)) return { status: "unavailable" }
    if (order.order_id) return order.checkout_url ? { url: order.checkout_url } : { status: "pending" }
    const lease = await c.query(`UPDATE live_credit_orders SET claimed_at=now()
      WHERE id=$1 AND (claimed_at IS NULL OR claimed_at<now()-interval '45 seconds')`, [order.id])
    return lease.rowCount ? order : { status: "pending" }
  })
  if ("status" in claim || "url" in claim) return claim
  const checkout = await gatewayFor(claim.provider).checkout({
    id: claim.id, amount: claim.amount, description: "UNDA Social · " + claim.quantity + " კრედიტი",
  })
  const stored = await pool.query(`UPDATE live_credit_orders SET order_id=$2,checkout_url=$3
    WHERE id=$1 AND state='pending' AND (order_id IS NULL OR order_id=$2)`,
  [claim.id, checkout.orderId, checkout.url])
  return stored.rowCount ? { url: checkout.url } : { status: "result" }
}

export async function readLiveCredits(pool: Pool, access: WorkspaceAccess, force: boolean) {
  let issue: string | null = null
  if (force) {
    const { rows: [open] } = await pool.query<Order>(`SELECT * FROM live_credit_orders
      WHERE workspace_id=$1 AND owner_id=$2 AND state='pending'`, [access.workspaceId, access.userId])
    if (open?.order_id) {
      try { await reconcile(pool, open) } catch { issue = "gateway" }
    }
  }
  return serialized(pool, access.workspaceId, async c => {
    await assertWorkspaceAccess(c, access)
    const active = await eligible(c, access)
    const ready = active && !!liveGateway()
    const { rows } = await c.query<Order>(`SELECT * FROM live_credit_orders
      WHERE workspace_id=$1 AND owner_id=$2 ORDER BY created_at DESC LIMIT 15`, [access.workspaceId, access.userId])
    return {
      live: true, ready, local: false, canSave: false, hasCard: false, issue,
      settings: { enabled: false, threshold: 0, quantity: 0, limit: 0, spent: 0, pending: 0 },
      orders: rows.map(o => ({ id: o.id, quantity: o.quantity, amount: o.amount, automatic: false,
        createdAt: o.created_at.toISOString(), state: o.state === "pending" ? "processing" : o.state,
        resume: active && o.state === "pending" && (!o.order_id || !!o.checkout_url) })),
    }
  })
}
