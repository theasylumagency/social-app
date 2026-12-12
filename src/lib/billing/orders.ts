import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { ensurePersonalWorkspace } from "../../infrastructure/postgres/workspace-store"
import { SUBSCRIPTION_PLANS } from "../../application/subscriptions/policy"
import * as flitt from "./flitt.mjs"

export type Choice = { plan: string; period: string }
export type Order = Choice & {
  id: string; workspace_id: string; amount: number; pid: string; url: string | null
  state: "created" | "processing" | "approved" | "declined" | "expired" | "reversed"
  checked_at: Date | null; created_at: Date; replaces: string|null
  demo_expired_at: Date|null; demo_refund_at: Date|null; demo_renew: boolean
  cycle_start: Date|null; cycle_end: Date|null; access_plan: string|null; access_period: string|null
  next_plan: string|null; next_period: string|null
}
export type Membership = Order & {cycle_start: Date; cycle_end: Date; access_plan:string; access_period:string}

export function selection(plan: unknown, period: unknown) {
  if (typeof plan !== "string" || typeof period !== "string") return null
  const q = flitt.quote(plan, period)
  return q ? { plan, period, name: String(q.name), brands: String(q.brands), amount: Number(q.amount), price: Number(q.price) } : null
}
export function capacity(plan:string) {
  return SUBSCRIPTION_PLANS[plan as keyof typeof SUBSCRIPTION_PLANS]?.brandLimit ?? 0
}
export function active(order?: Order | null) {
  return !!order && !order.demo_refund_at && !order.demo_expired_at && ["created","processing","approved"].includes(order.state)
}
// Calculate in tetri, in whole remaining days, so the preview and checkout agree.
// Never start a payment that might straddle a scheduled renewal.
export function upgradeAmount(m:Membership,choice:Choice,now=Date.now()) {
  const old=selection(m.access_plan,m.access_period), next=selection(choice.plan,choice.period)
  const remaining=m.cycle_end.getTime()-now
  if (!next||!old||next.period!==old.period||next.amount<=old.amount||remaining<=35*60000) return null
  const days=(ms:number)=>Math.ceil(ms/86400000)
  return Math.round((next.amount-old.amount)*days(remaining)/days(m.cycle_end.getTime()-m.cycle_start.getTime()))
}

export async function serialized<T>(pool: Pool, workspace: string, fn: (db: PoolClient) => Promise<T>) {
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
export async function brandCount(c:PoolClient,workspace:string){
  const result=await c.query(`SELECT count(*)::int AS n FROM brands b LEFT JOIN brand_profiles p ON b.id=p.brand_id
    WHERE b.workspace_id=$1 AND NOT coalesce(p.archived,false)`,[workspace])
  return result.rows[0].n as number
}
// Sandbox renewals only advance app access. They never issue a charge or invent a bank payment.
export async function membership(c:PoolClient,workspace:string):Promise<Membership|null>{
  const {rows:[m]}=await c.query<Membership>(`SELECT * FROM sandbox_checkouts WHERE workspace_id=$1 AND state='approved'
    AND demo_refund_at IS NULL AND demo_expired_at IS NULL FOR UPDATE`,[workspace])
  if(!m) return null
  if(m.cycle_end.getTime()>Date.now()) return m
  if(!m.demo_renew){
    await c.query("UPDATE sandbox_checkouts SET demo_expired_at=now() WHERE id=$1",[m.id])
    return null
  }
  const {rows:[renewed]}=await c.query<Membership>(`UPDATE sandbox_checkouts SET
    access_plan=coalesce(next_plan,access_plan),access_period=coalesce(next_period,access_period),
    cycle_start=cycle_end,cycle_end=cycle_end+CASE WHEN coalesce(next_period,access_period)='year' THEN interval '1 year' ELSE interval '1 month' END,
    next_plan=NULL,next_period=NULL,previous_renew=NULL WHERE id=$1 RETURNING *`,[m.id])
  return renewed && renewed.cycle_end.getTime()>Date.now()?renewed:membership(c,workspace)
}

type Gateway = Pick<typeof flitt, "checkout" | "status">
export function sandboxStore(pool: Pool, api: Gateway = flitt) {
  async function inspect(c:PoolClient,workspace:string,force:boolean){
    let current=await membership(c,workspace)
    const {rows:[recent]}=await c.query<Order>(
      "SELECT * FROM sandbox_checkouts WHERE workspace_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",[workspace])
    let last=recent??null
    if(last && ["created","processing"].includes(last.state) && (force||!last.checked_at||Date.now()-last.checked_at.getTime()>=3000)){
      let state:Order["state"]
      try { state=await api.status(last) } catch { state="processing" }
      // Replace the old entitlement only after a verified provider response. A late reply
      // cannot re-open a refunded, superseded or expired billing cycle.
      if(state==="approved" && last.replaces && (current?.id!==last.replaces || current.cycle_start.getTime()>last.created_at.getTime())) {
        await c.query("UPDATE sandbox_checkouts SET demo_expired_at=now() WHERE id=$1",[last.id])
      } else if(state==="approved" && current){
        await c.query("UPDATE sandbox_checkouts SET demo_expired_at=now(),demo_renew=false WHERE id=$1",[current.id])
      }
      last=(await c.query<Order>(`UPDATE sandbox_checkouts SET state=$1,checked_at=now(),url=CASE WHEN $1 IN ('created','processing') THEN url END,
        cycle_start=CASE WHEN $1='approved' THEN coalesce($3::timestamptz,now()) END,
        cycle_end=CASE WHEN $1='approved' THEN coalesce($4::timestamptz,now()+CASE WHEN period='year' THEN interval '1 year' ELSE interval '1 month' END) END,
        access_plan=plan,access_period=period,demo_renew=$5 WHERE id=$2 RETURNING *`,
        [state,last.id,current?.cycle_start,current?.cycle_end,state==="approved"&&!!current?.demo_renew])).rows[0]!
      if(state==="approved")current=await membership(c,workspace)
    }
    return {readAt:Date.now(),current,last,pending:last&&["processing","created"].includes(last.state)?last:null}
  }
  async function account(owner:string,force=false) {
    const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
    return serialized(pool,workspaceId,c=>inspect(c,workspaceId,force))
  }
  return {
    account,
    async read(owner:string){ const a=await account(owner);return a.current??a.last },
    async first(owner:string){
      const {rows}=await pool.query<Order>(`SELECT s.* FROM sandbox_checkouts s JOIN workspaces w ON s.workspace_id=w.id
        WHERE w.owner_user_id=$1 AND s.state='approved' ORDER BY s.checked_at,s.id LIMIT 1`,[owner])
      return rows[0]??null
    },
    async simulate(owner:string,id:string,action:string,choice?:Choice){
      const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
      return serialized(pool,workspaceId,async c=>{
        const {current,pending}=await inspect(c,workspaceId,false)
        if(!current||pending)return false
        if(action==="refund"){
          const result=await c.query(`WITH RECURSIVE chain AS (
            SELECT id,replaces FROM sandbox_checkouts WHERE id=$2 AND workspace_id=$3
            UNION ALL SELECT s.id,s.replaces FROM sandbox_checkouts s JOIN chain p ON s.id=p.replaces WHERE s.workspace_id=$3)
            UPDATE sandbox_checkouts SET demo_refund_at=now(),demo_renew=false,next_plan=NULL,next_period=NULL
            WHERE id IN (SELECT id FROM chain) AND $1 IN (SELECT id FROM chain) AND $1=(
              SELECT id FROM sandbox_checkouts WHERE workspace_id=$3 AND state='approved' ORDER BY checked_at,id LIMIT 1)
            AND EXISTS(SELECT 1 FROM sandbox_checkouts WHERE id=$1 AND demo_refund_at IS NULL AND checked_at+interval '720 hours'>=now())`,[id,current.id,workspaceId])
          return !!result.rowCount
        }
        if(current.id!==id || (current.next_plan&&action==="renew"))return false
        if(action==="schedule" && choice){
          const q=selection(choice.plan,choice.period)
          if(!q||capacity(q.plan)<await brandCount(c,workspaceId)||capacity(q.plan)>capacity(current.access_plan)
            ||(q.plan===current.access_plan&&q.period===current.access_period))return false
          await c.query("UPDATE sandbox_checkouts SET previous_renew=coalesce(previous_renew,demo_renew),next_plan=$2,next_period=$3,demo_renew=true WHERE id=$1",[id,q.plan,q.period])
          return true
        }
        if(!["renew","stop","undo"].includes(action))return false
        await c.query(`UPDATE sandbox_checkouts SET demo_renew=CASE WHEN $2='undo' THEN coalesce(previous_renew,demo_renew) ELSE $2='renew' END,previous_renew=NULL,next_plan=NULL,next_period=NULL WHERE id=$1`,[id,action])
        return true
      })
    },
    async notify(id:string){
      const {rows:[found]}=await pool.query<{workspace_id:string}>("SELECT workspace_id FROM sandbox_checkouts WHERE id=$1 AND state IN ('created','processing')",[id])
      if(found)await serialized(pool,found.workspace_id,c=>inspect(c,found.workspace_id,true))
    },
    async begin(owner:string,choice:Choice,expected?:{id:string;amount:number}){
      const q=selection(choice.plan,choice.period)
      if(!q)throw Error("Invalid plan")
      const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
      return serialized(pool,workspaceId,async c=>{
        const {pending,current}=await inspect(c,workspaceId,true)
        if(pending){
          if(pending.state==="created"&&pending.url&&pending.plan===q.plan&&pending.period===q.period&&(!expected||(pending.amount===expected.amount&&(pending.replaces??"")===expected.id)))return flitt.checkedUrl(pending.url)
          return null
        }
        const amount=current?upgradeAmount(current,q):q.amount
        if(!amount || (current&&!expected)|| (expected&&(expected.id!==(current?.id??"")||expected.amount!==amount)))return null
        if(capacity(q.plan)<await brandCount(c,workspaceId))return null
        const {rowCount}=await c.query("SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND created_at>now()-interval '1 hour' LIMIT 5",[workspaceId])
        if(rowCount===5)return "limit"
        const id="unda-"+randomUUID()
        const {url,pid}=await api.checkout(id,{...q,amount})
        const target=flitt.checkedUrl(url)
        await c.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,pid,url,state,replaces)
          VALUES ($1,$2,$3,$4,$5,$6,$7,'created',$8)`,[id,workspaceId,q.plan,q.period,amount,pid,target,current?.id])
        return target
      })
    },
    async draft(owner:string){
      const {rows}=await pool.query<{website:string;notes:string}>(`SELECT d.website,d.notes FROM sandbox_drafts d
        JOIN workspaces w ON w.id=d.workspace_id WHERE w.owner_user_id=$1`,[owner])
      return rows[0]??{website:"",notes:""}
    },
    async save(owner:string,website:string,notes:string){
      if(!website&&!notes||website.length>250||notes.length>1400||!validWebsite(website))return false
      const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
      return serialized(pool,workspaceId,async c=>{
        if(!await membership(c,workspaceId))return false
        await c.query(`INSERT INTO sandbox_drafts(workspace_id,website,notes) VALUES ($1,$2,$3)
          ON CONFLICT(workspace_id) DO UPDATE SET website=excluded.website,notes=excluded.notes,updated_at=now()`,[workspaceId,website,notes])
        return true
      })
    }
  }
}
export function validWebsite(website:string){
  if(!website)return true
  try { const u=new URL(website); return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password }
  catch {return false}
}
