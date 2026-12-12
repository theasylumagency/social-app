import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { ensurePersonalWorkspace } from "../../infrastructure/postgres/workspace-store"
import * as flitt from "./flitt.mjs"

export type Choice = { plan: string; period: string }
export type Order = Choice & {
  id: string; workspace_id: string; amount: number; pid: string; url: string | null
  state: "created" | "processing" | "approved" | "declined" | "expired" | "reversed"
  checked_at: Date | null
  demo_expired_at: Date|null; demo_refund_at: Date|null; demo_renew: boolean
}

export function selection(plan: unknown, period: unknown) {
  if (typeof plan !== "string" || typeof period !== "string") return null
  const q = flitt.quote(plan, period)
  return q ? { plan, period, name: String(q.name), brands: String(q.brands), amount: Number(q.amount), price: Number(q.price) } : null
}

export function active(order?: Order | null) {
  return !!order && !order.demo_refund_at && !order.demo_expired_at && ["created","processing","approved"].includes(order.state)
}

async function serialized<T>(pool: Pool, workspace: string, fn: (db: PoolClient) => Promise<T>) {
  const c = await pool.connect()
  try {
    await c.query("BEGIN")
    await c.query("SET LOCAL lock_timeout='11s'")
    await c.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [workspace])
    const result = await fn(c)
    await c.query("COMMIT")
    return result
  } catch (error) {
    await c.query("ROLLBACK")
    throw error
  } finally { c.release() }
}

type Gateway = Pick<typeof flitt, "checkout" | "status">
export function sandboxStore(pool: Pool, api: Gateway = flitt) {
  async function last(c: PoolClient, workspace: string, force: boolean) {
    const { rows: [order] } = await c.query<Order>(
      "SELECT * FROM sandbox_checkouts WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 1", [workspace])
    if (order?.state==="approved" && active(order)) {
      const ended=await c.query<Order>(`UPDATE sandbox_checkouts SET demo_expired_at=now(),demo_renew=false WHERE id=$1
        AND checked_at + CASE WHEN period='year' THEN interval '1 year' ELSE interval '1 month' END <= now() RETURNING *`,[order.id])
      return ended.rows[0]??order
    }
    if (!order || !active(order)) return order ?? null
    if (!force && order.checked_at && Date.now()-order.checked_at.getTime()<3000) return order
    // Only status fetched directly from Flitt and checked against this exact order counts.
    let state: Order["state"]
    try { state = await api.status(order) }
    catch { state = "processing" }
    const { rows } = await c.query<Order>(
      "UPDATE sandbox_checkouts SET state=$1, checked_at=now(), url=CASE WHEN $1 IN ('created','processing') THEN url END WHERE id=$2 RETURNING *",
      [state,order.id])
    return rows[0]!
  }

  return {
    async read(owner: string) {
      const {workspaceId} = await ensurePersonalWorkspace(pool, owner)
      return serialized(pool, workspaceId, c => last(c, workspaceId, false))
    },
    async first(owner:string){
      const {rows}=await pool.query<Order>(`SELECT s.* FROM sandbox_checkouts s JOIN workspaces w ON s.workspace_id=w.id
        WHERE w.owner_user_id=$1 AND s.state='approved' ORDER BY s.checked_at,s.id LIMIT 1`,[owner])
      return rows[0]??null
    },
    // UI rehearsal only: never contact a provider or write a paid entitlement.
    async simulate(owner:string,id:string,action:string){
      const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
      return serialized(pool,workspaceId,async c=>{
        if(action==="refund"){
          const r=await c.query(`UPDATE sandbox_checkouts SET demo_refund_at=now(),demo_renew=false
            WHERE id=$1 AND workspace_id=$2 AND demo_refund_at IS NULL
            AND checked_at + interval '720 hours' >= now() AND id=(
              SELECT id FROM sandbox_checkouts WHERE workspace_id=$2 AND state='approved' ORDER BY checked_at,id LIMIT 1)`,[id,workspaceId])
          return r.rowCount===1
        }
        if(action!=="stop"&&action!=="renew")return false
        const r=await c.query(`UPDATE sandbox_checkouts SET demo_renew=$3 WHERE id=$1 AND workspace_id=$2
          AND state='approved' AND demo_refund_at IS NULL AND demo_expired_at IS NULL AND
          checked_at+CASE WHEN period='year' THEN interval '1 year' ELSE interval '1 month' END>now()`,[id,workspaceId,action==="renew"])
        return r.rowCount===1
      })
    },
    async notify(id: string) {
      const {rows:[found]} = await pool.query<{workspace_id:string}>(
        "SELECT workspace_id FROM sandbox_checkouts WHERE id=$1 AND state IN ('created','processing')", [id])
      if (found) await serialized(pool,found.workspace_id,c=>last(c,found.workspace_id,false))
    },
    async begin(owner: string, choice: Choice) {
      const q = selection(choice.plan, choice.period)
      if (!q) throw Error("Invalid plan")
      const {workspaceId} = await ensurePersonalWorkspace(pool, owner)
      return serialized(pool, workspaceId, async c => {
        const order = await last(c, workspaceId, true)
        if (order && active(order)) {
          if (order.state === "created" && order.url && order.plan===q.plan && order.period===q.period) return flitt.checkedUrl(order.url)
          return null
        }
        const {rowCount} = await c.query("SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND created_at>now()-interval '1 hour' LIMIT 5",[workspaceId])
        if (rowCount === 5) return "limit"
        const id = "unda-" + randomUUID()
        const {url,pid} = await api.checkout(id,q)
        const target = flitt.checkedUrl(url)
        await c.query(`INSERT INTO sandbox_checkouts (id,workspace_id,plan,period,amount,pid,url,state)
          VALUES ($1,$2,$3,$4,$5,$6,$7,'created')`,[id,workspaceId,q.plan,q.period,q.amount,pid,target])
        return target
      })
    },
    async draft(owner: string) {
      const {rows} = await pool.query<{website:string;notes:string}>(`SELECT d.website,d.notes FROM sandbox_drafts d
        JOIN workspaces w ON w.id=d.workspace_id JOIN sandbox_checkouts s ON s.workspace_id=w.id
        WHERE w.owner_user_id=$1 AND s.state='approved' AND s.demo_refund_at IS NULL AND s.demo_expired_at IS NULL AND s.checked_at + CASE WHEN s.period='year' THEN interval '1 year' ELSE interval '1 month' END>now()`,[owner])
      return rows[0] ?? {website:"",notes:""}
    },
    async save(owner: string, website: string, notes: string) {
      if (!website && !notes || website.length>250 || notes.length>1400) return false
      if (website) {
        try {
          const url = new URL(website)
          if (!["http:","https:"].includes(url.protocol) || url.username || url.password) return false
        } catch { return false }
      }
      const saved = await pool.query(`INSERT INTO sandbox_drafts(workspace_id,website,notes)
        SELECT w.id,$2,$3 FROM workspaces w JOIN sandbox_checkouts s ON w.id=s.workspace_id
        WHERE w.owner_user_id=$1 AND s.state='approved' AND s.demo_refund_at IS NULL AND s.demo_expired_at IS NULL AND s.checked_at + CASE WHEN s.period='year' THEN interval '1 year' ELSE interval '1 month' END>now()
        ON CONFLICT(workspace_id) DO UPDATE SET website=excluded.website,notes=excluded.notes,updated_at=now()`,
      [owner,website,notes])
      return saved.rowCount===1
    },
  }
}
