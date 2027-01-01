import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { ensurePersonalWorkspace } from "../../infrastructure/postgres/workspace-store"
import { SUBSCRIPTION_PLANS } from "../../application/subscriptions/policy"
import { internalAdminEmails, isInternalAdminEmail } from "../auth/internal-admin"
import { isTest } from "./payments"
import { product } from "./plan-prices"
import * as flitt from "./flitt.mjs"

import { MANAGER_EXTRA_MONTHLY_GEL, MANAGER_EXTRA_ANNUAL_GEL } from "../../application/subscriptions/catalog.mjs"

export type Choice = { plan: string; period: string; extra?:number }
export type Order = Choice & {
  id: string; workspace_id: string; amount: number; pid: string; url: string | null
  state: "created" | "processing" | "approved" | "declined" | "expired" | "reversed"
  checked_at: Date | null; created_at: Date; replaces: string|null
  demo_expired_at: Date|null; demo_refund_at: Date|null; demo_renew: boolean
  cycle_start: Date|null; cycle_end: Date|null; access_plan: string|null; access_period: string|null
  next_plan: string|null; next_period: string|null
  manager_extra?:number; next_manager_extra?:number|null; manager_base?:number|null
  merchant_id:string; save_card:boolean; token_box:string|null; token_source:string|null
  renewal_of:string|null; refund_requested_at:Date|null; refund_sent_at:Date|null
}
export type Membership = Order & {cycle_start: Date; cycle_end: Date; access_plan:string; access_period:string}

// Only the server catalog determines a charge. A slot is pooled capacity,
// never a separately renewable subscription or a specific brand.
export function selection(plan:unknown,period:unknown,raw?:unknown) {
  if(typeof plan!=="string"||typeof period!=="string")return null
  if(raw!=null && typeof raw!=="number" && (typeof raw!=="string"||!/^[0-6]$/.test(raw)))return null
  const extra=Number(raw??0)
  if(!Number.isInteger(extra)||extra<0||extra>6||(extra!==0&&plan!=="studio"))return null
  const q=product(plan,period,extra)
  if(!q)return null
  const details=SUBSCRIPTION_PLANS[plan as keyof typeof SUBSCRIPTION_PLANS]
  const price=q.list/100
  return {plan,period,extra,name:String(q.name),brands:q.seats===1?"1 ბრენდი":q.seats+" ბრენდამდე",
    amount:price*100,price,base:plan==="studio"?Number(details.monthlyPriceGel):null,
    credits:q.credits}
}
const previousMonthly={solo:249,studio:599,agency:1590} as const
export function contractSelection(order:Order|null|undefined,plan:unknown,period:unknown,raw?:unknown){
  const match=!!order && (order.access_plan??order.plan)===plan
  const quote=selection(plan,period,raw??(match&&plan==="studio"?order?.manager_extra:0))
  if(!quote||!order||!match||personal(order))return quote
  // An add-on payment is a prorated difference. Carry the contracted base
  // forward separately so a legacy Manager never loses its protected rate.
  const old=previousMonthly[quote.plan as keyof typeof previousMonthly]
  const legacy=!order.replaces&&order.plan===plan&&["month","year"].includes(order.period)&&
    order.amount===old*(order.period==="year"?10:1)*100
  const base=plan==="studio"?order.manager_base??(legacy?old:quote.base):legacy?old:null
  if(base==null)return quote
  const price=base*(period==="year"?10:1)+quote.extra*(period==="year"?MANAGER_EXTRA_ANNUAL_GEL:MANAGER_EXTRA_MONTHLY_GEL)
  return {...quote,price,amount:price*100,base:plan==="studio"?base:null}
}
export function capacity(plan:string,extra=0){
  const limit=SUBSCRIPTION_PLANS[plan as keyof typeof SUBSCRIPTION_PLANS]?.brandLimit??0
  return limit+(plan==="studio"&&Number.isInteger(extra)&&extra>0&&extra<=6?extra:0)
}
export function nextExtra(m:Order){
  return (m.next_plan??m.access_plan)==="studio" ? m.next_manager_extra??m.manager_extra??0 : 0
}
export function brandLimit(m:Membership){
  return Math.min(capacity(m.access_plan,m.manager_extra),capacity(m.next_plan??m.access_plan,nextExtra(m)))
}
export function active(order?: Order | null) {
  return !!order && !order.demo_refund_at && !order.demo_expired_at && ["created","processing","approved"].includes(order.state)
}
// Calculate in tetri, in whole remaining days, so the preview and checkout agree.
// Never start a payment that might straddle a scheduled renewal.
export function personal(m?:Order|null) {return m?.merchant_id==="bog"||m?.merchant_id==="grant"}
export function changeQuote(m:Membership,choice:Choice,now=Date.now()){
  if(personal(m)||m.state!=="approved"||m.demo_expired_at||m.demo_refund_at||m.refund_requested_at||
    !Number.isFinite(now)||now<+m.cycle_start||now>=+m.cycle_end)return null
  const old=contractSelection(m,m.access_plan,m.access_period)
  const next=contractSelection(m,choice.plan,choice.period,choice.extra??0)
  if(!old||!next||next.period!==old.period||next.amount<=old.amount||
    capacity(next.plan,next.extra)<=capacity(old.plan,old.extra))return null
  if(m.access_plan==="studio"&&(m.next_plan||m.next_period))return null
  const days=Math.ceil((+m.cycle_end- +m.cycle_start)/86400000)
  const remaining=Math.ceil((+m.cycle_end-now)/86400000)
  if(days<1||days>366||remaining<1||remaining>days)return null
  return {old,next,remaining,days,amount:Math.round((next.amount-old.amount)*remaining/days)}
}
export function upgradeAmount(m:Membership,choice:Choice,now=Date.now()) {
  if(m.merchant_id==="pilot"||+m.cycle_end-now<=35*60000)return null
  return changeQuote(m,choice,now)?.amount??null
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
export function isPilotUser(email:string|null|undefined) {
  return process.env.BILLING_MODE==="flitt-sandbox" &&
    (isInternalAdminEmail(email)||isInternalAdminEmail(email,internalAdminEmails(process.env.UNDA_VISUAL_PILOT_EMAILS??"")))
}
async function pilotAllowed(c:PoolClient,workspace:string,owner:string){
  const {rows:[user]}=await c.query<{email:string}>(`SELECT u.email FROM auth_user u JOIN workspaces w ON w.owner_user_id=u.id
    WHERE w.id=$1 AND u.id=$2 AND u."emailVerified" FOR SHARE OF u`,[workspace,owner])
  return isPilotUser(user?.email)
}
// An unused fraction of a day counts for the customer, as in upgradeAmount.
// Calendar years use Tbilisi time and clamp February 29 to February 28.
export function pilotAnnualQuote(m:Membership,now:number){
  if(m.merchant_id!=="pilot" || m.access_period!=="month" || m.state!=="approved" ||
    m.demo_expired_at || m.demo_refund_at || m.refund_requested_at || m.next_plan || m.next_period ||
    !Number.isFinite(now) || now<+m.cycle_start || now>=+m.cycle_end)return null
  const annual=contractSelection(m,m.access_plan,"year")?.amount
  const monthly=contractSelection(m,m.access_plan,"month")?.amount
  if(!annual||!monthly)return null
  const days=Math.ceil((+m.cycle_end- +m.cycle_start)/86400000)
  const remaining=Math.ceil((+m.cycle_end-now)/86400000)
  if(days<28||days>31||remaining<1||remaining>days)return null
  const credit=Math.round(monthly*remaining/days)
  const shift=4*3600000, local=new Date(now+shift), month=local.getUTCMonth()
  local.setUTCFullYear(local.getUTCFullYear()+1)
  if(month!==local.getUTCMonth())local.setUTCDate(0)
  return {monthly,annual,remaining,days,credit,amount:annual-credit,finish:new Date(+local-shift)}
}

type AnnualConfirmation={id:string;plan:string;start:string;end:string;amount:number;renew:boolean;through?:string}
export const tbilisiDayKey=(d:Date)=>new Date(+d+4*3600000).toISOString().slice(0,10)
export async function convertPilotAnnual(pool:Pool,owner:string,expected:AnnualConfirmation){
  if(process.env.BILLING_MODE!=="flitt-sandbox"||typeof expected.renew!=="boolean"||
    !Number.isSafeInteger(expected.amount)||!expected.id.startsWith("pilot-"))return false
  const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
  return serialized(pool,workspaceId,async c=>{
    if(!await pilotAllowed(c,workspaceId,owner))return false
    // Check an exact period under the workspace lock, never process a renewal
    // or a pending provider payment as a side effect of an old confirmation.
    const m=(await c.query<Membership>(`SELECT * FROM sandbox_checkouts WHERE id=$1 AND workspace_id=$2
      AND merchant_id='pilot' AND state='approved' AND demo_expired_at IS NULL AND demo_refund_at IS NULL
      AND cycle_start<=now() AND cycle_end>now() FOR UPDATE`,[expected.id,workspaceId])).rows[0]
    if(!m||m.access_plan!==expected.plan||m.cycle_start.toISOString()!==expected.start||
      m.cycle_end.toISOString()!==expected.end||brandLimit(m)<await brandCount(c,workspaceId))return false
    const conflict=await c.query(`SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND state IN ('created','processing')
      UNION ALL SELECT 1 FROM personal_offers WHERE workspace_id=$1 AND
      (status IN ('processing','refund_pending','review') OR (status='active' AND ends_at>now()))
      UNION ALL SELECT 1 FROM workspace_subscriptions WHERE workspace_id=$1 AND expires_at>now()`,[workspaceId])
    if(conflict.rowCount)return false
    const start=(await c.query<{at:Date}>("SELECT clock_timestamp() AS at")).rows[0]!.at
    const q=pilotAnnualQuote(m,+start)
    if(!q||q.amount!==expected.amount||(expected.through!==undefined&&expected.through!==tbilisiDayKey(q.finish)))return false
    const receipt=await c.query(`INSERT INTO sandbox_pilot_annual
      (checkout_id,old_start,old_end,starts_at,ends_at,plan,monthly,annual,days,remaining,credit,amount,renew)
      SELECT id,cycle_start,cycle_end,$2,$3,access_plan,$4,$5,$6,$7,$8,$9,$10 FROM sandbox_checkouts WHERE id=$1
      ON CONFLICT DO NOTHING`,[m.id,start,q.finish,q.monthly,q.annual,q.days,q.remaining,q.credit,q.amount,expected.renew])
    if(receipt.rowCount!==1)return false
    await c.query(`UPDATE sandbox_checkouts SET access_period='year',cycle_start=$2,cycle_end=$3,
      demo_renew=$4,previous_renew=NULL WHERE id=$1`,[m.id,start,q.finish,expected.renew])
    return true
  })
}

// Explicit local opt-in only. Do not inspect a pending gateway order, even
// when the merchant is unreachable. The user must resolve that order first.
export async function startPilot(pool:Pool,userId:string,plan:string,period:string,renew=false,extra:unknown=0):Promise<boolean>{
  if(!isTest())return false
  const q=selection(plan,period,extra)
  if(!q||typeof renew!=="boolean"||process.env.BILLING_MODE!=="flitt-sandbox")return false
  const {workspaceId}=await ensurePersonalWorkspace(pool,userId)
  return serialized(pool,workspaceId,async c=>{
    if(!await pilotAllowed(c,workspaceId,userId)||capacity(plan,q.extra)<await brandCount(c,workspaceId))return false
    const blocked=await c.query(`SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND (
        state IN ('created','processing') OR (refund_requested_at IS NOT NULL AND demo_refund_at IS NULL)
        OR (state='approved' AND demo_expired_at IS NULL AND demo_refund_at IS NULL AND (cycle_end>now() OR demo_renew)))
      UNION ALL SELECT 1 FROM personal_offers WHERE workspace_id=$1 AND (status IN ('processing','review','refund_pending')
        OR (status='active' AND ends_at>now()) OR (status IN ('claimed','approved') AND expires_at>now()))
      UNION ALL SELECT 1 FROM workspace_subscriptions WHERE workspace_id=$1 AND expires_at>now()
      UNION ALL SELECT 1 FROM sandbox_credit_orders WHERE workspace_id=$1 AND state IN ('queued','created','processing')`,[workspaceId])
    if(blocked.rowCount)return false
    await c.query(`UPDATE sandbox_checkouts SET demo_expired_at=now(),token_box=NULL WHERE workspace_id=$1
      AND state='approved' AND demo_refund_at IS NULL AND demo_expired_at IS NULL AND cycle_end<=now() AND NOT demo_renew`,[workspaceId])
    await c.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,merchant_id,checked_at,
      cycle_start,cycle_end,access_plan,access_period,demo_renew,manager_extra,manager_base)
      VALUES($1,$2,$3,$4,$5,'approved','pilot',now(),now(),
        ((now() AT TIME ZONE 'Asia/Tbilisi')+CASE WHEN $4='year' THEN interval '1 year' ELSE interval '1 month' END)
          AT TIME ZONE 'Asia/Tbilisi',$3,$4,$6,$7,$8)`,["pilot-"+randomUUID(),workspaceId,plan,period,q.amount,renew,q.extra,q.base])
    return true
  })
}

// Only local pilots and historical public-demo orders are simulated.
// Never renew a gateway order without separate signed approval from Flitt.
export async function membership(c:PoolClient,workspace:string):Promise<Membership|null>{
  const {rows:[offer]}=await c.query<Membership>(`SELECT *,NULL::text AS url,''::text AS pid,false AS save_card,
    NULL::text AS token_box,NULL::text AS token_source,NULL::timestamptz AS refund_sent_at
    FROM billing_access WHERE workspace_id=$1 AND merchant_id IN ('bog','grant') AND state='approved'
    AND demo_refund_at IS NULL AND cycle_start<=now() AND cycle_end>now() ORDER BY cycle_start DESC LIMIT 1`,[workspace])
  if(offer)return offer
  const {rows:[m]}=await c.query<Membership>(`SELECT * FROM sandbox_checkouts WHERE workspace_id=$1 AND state='approved'
    AND demo_refund_at IS NULL AND demo_expired_at IS NULL FOR UPDATE`,[workspace])
  if(!m) return null
  if(m.merchant_id==="pilot" && process.env.BILLING_MODE!=="flitt-sandbox")return null
  if(m.cycle_end.getTime()>Date.now()) return m
  if(!m.demo_renew || (m.merchant_id!=="pilot" && !isTest())){
    await c.query("UPDATE sandbox_checkouts SET demo_expired_at=now(),token_box=NULL WHERE id=$1",[m.id])
    return null
  }
  if(m.merchant_id!==flitt.legacyId&&m.merchant_id!=="pilot")return null
  const {rows:[renewed]}=await c.query<Membership>(`UPDATE sandbox_checkouts SET
    access_plan=coalesce(next_plan,access_plan),access_period=coalesce(next_period,access_period),
    cycle_start=cycle_end,cycle_end=((cycle_end AT TIME ZONE 'Asia/Tbilisi')+
      CASE WHEN coalesce(next_period,access_period)='year' THEN interval '1 year' ELSE interval '1 month' END) AT TIME ZONE 'Asia/Tbilisi',
    manager_extra=CASE WHEN coalesce(next_plan,access_plan)='studio' THEN coalesce(next_manager_extra,manager_extra) ELSE 0 END,
    manager_base=CASE WHEN coalesce(next_plan,access_plan)='studio' THEN $2::integer ELSE NULL END,
    next_plan=NULL,next_period=NULL,next_manager_extra=NULL,previous_renew=NULL WHERE id=$1 RETURNING *`,
    [m.id,contractSelection(m,m.next_plan??m.access_plan,"month",0)?.base??null])
  return renewed && renewed.cycle_end.getTime()>Date.now()?renewed:membership(c,workspace)
}

export async function renewPilots(pool:Pool) {
  if(process.env.BILLING_MODE!=="flitt-sandbox")return 0
  const due=await pool.query<{workspace_id:string}>(`SELECT workspace_id FROM sandbox_checkouts
    WHERE merchant_id='pilot' AND state='approved' AND demo_renew AND cycle_end<=now()
      AND demo_expired_at IS NULL AND demo_refund_at IS NULL ORDER BY cycle_end`)
  let failed=0
  for(const {workspace_id} of due.rows){
    try{await serialized(pool,workspace_id,c=>membership(c,workspace_id))}catch{failed++}
  }
  return failed
}

type Gateway = Pick<typeof flitt, "checkout" | "status"> & Partial<Pick<typeof flitt,"merchantId"|"details"|"reverse"|"recur">>
export function sandboxStore(pool: Pool, api: Gateway = flitt) {
  const targetMerchant=()=>api.merchantId?api.merchantId():flitt.legacyId
  // Issuing a test token does not establish permission to charge it. Require
  // a completed, reversed QA renewal and its verified subscription callback.
  async function renewalReady(db:Pool|PoolClient=pool) {
    const mid=targetMerchant()
    if(mid===flitt.legacyId)return false
    const proof=await db.query(`SELECT 1 FROM flitt_test_checks q
      JOIN flitt_test_events e ON e.merchant_id=q.merchant_id AND e.order_id=q.id
      WHERE q.merchant_id=$1 AND q.scenario='rebill' AND q.receipt='reversed' AND q.callback_seen
        AND e.category='subscription' AND e.processed_at IS NOT NULL LIMIT 1`,[mid])
    return !!proof.rowCount
  }
  async function inspect(c:PoolClient,workspace:string,force:boolean){
    let current=await membership(c,workspace)
    if(current&&personal(current))return {readAt:Date.now(),current,last:current as Order,pending:null}
    const {rows:[recent]}=await c.query<Order>(
      "SELECT * FROM sandbox_checkouts WHERE workspace_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",[workspace])
    let last=recent??null
    if(last && ["created","processing"].includes(last.state) && (force||!last.checked_at||Date.now()-last.checked_at.getTime()>=3000)){
      let state:Order["state"]
      let token:string|null=null
      let pid=last.pid
      try {
        if(api.details){
          const info=await api.details(last)
          state=info.state
          token=info.token
          pid=info.pid||pid
        }else state=await api.status(last)
        if(last.renewal_of && state==="created")state="processing"
      } catch { state="processing" }
      // Replace the old entitlement only after a verified provider response. A late reply
      // cannot re-open a refunded, superseded or expired billing cycle.
      if(state==="approved" && last.replaces && (current?.id!==last.replaces || current.cycle_start.getTime()>last.created_at.getTime())) {
        await c.query("UPDATE sandbox_checkouts SET demo_expired_at=now(),token_box=NULL WHERE id=$1",[last.id])
      } else if(state==="approved" && current){
        await c.query("UPDATE sandbox_checkouts SET demo_expired_at=now(),demo_renew=false WHERE id=$1",[current.id])
      }
      const legacy=last.merchant_id===flitt.legacyId
      const saved=last?.renewal_of||!last.replaces||current?.id===last.replaces?token??(last.renewal_of?last.token_box:null):null
      const renew=isTest()&&state==="approved"&&(legacy?false:!!(last.save_card&&saved))
      last=(await c.query<Order>(`UPDATE sandbox_checkouts SET state=$1,checked_at=now(),url=CASE WHEN $1 IN ('created','processing') THEN url END,
        cycle_start=CASE WHEN $1='approved' THEN coalesce($3::timestamptz,now()) END,
        cycle_end=CASE WHEN $1='approved' THEN coalesce($4::timestamptz,now()+CASE WHEN period='year' THEN interval '1 year' ELSE interval '1 month' END) END,
        access_plan=plan,access_period=period,demo_renew=$5,pid=$6,
        token_box=CASE WHEN $1='approved' THEN $7 WHEN $1='processing' THEN token_box END,
        token_source=CASE WHEN $1='approved' THEN $8 WHEN $1='processing' THEN token_source END
        WHERE id=$2 RETURNING *`,
        [state,last.id,current?.cycle_start,current?.cycle_end,renew,pid,saved,token?last.id:last.token_source])).rows[0]!
      if(state==="approved") {
        if(!last.demo_expired_at&&(last.replaces||last.renewal_of))await c.query("UPDATE sandbox_checkouts SET token_box=NULL,demo_renew=false WHERE id=$1 AND workspace_id=$2",[last.replaces??last.renewal_of,workspace])
        current=await membership(c,workspace)
      }
    }
    return {readAt:Date.now(),current,last,pending:last&&["processing","created"].includes(last.state)?last:null}
  }
  async function account(owner:string,force=false) {
    const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
    return serialized(pool,workspaceId,c=>inspect(c,workspaceId,force))
  }
  return {
    account,
    renewalReady,
    async read(owner:string){ const a=await account(owner);return a.current??a.last },
    async first(owner:string){
      const {rows}=await pool.query<Order>(`SELECT s.* FROM billing_access s JOIN workspaces w ON s.workspace_id=w.id
        WHERE w.owner_user_id=$1 AND s.cycle_start IS NOT NULL AND s.replaces IS NULL AND s.renewal_of IS NULL
        ORDER BY ((s.merchant_id='pilot')=EXISTS(SELECT 1 FROM sandbox_checkouts p WHERE p.workspace_id=w.id
          AND p.merchant_id='pilot' AND p.demo_expired_at IS NULL AND p.demo_refund_at IS NULL AND p.cycle_end>now())) DESC,
        s.checked_at,s.id LIMIT 1`,[owner])
      return rows[0]??null
    },
    async manage(owner:string,id:string,action:string,choice?:Choice & {previous?:number;end?:string}){
      const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
      return serialized(pool,workspaceId,async c=>{
        const {current,pending}=await inspect(c,workspaceId,false)
        if(!current||personal(current)||pending||current.refund_requested_at)return false
        if(!isTest() && current.merchant_id!=="pilot" && !["stop","refund"].includes(action))return false
        if(current.merchant_id!==flitt.legacyId&&current.merchant_id!=="pilot"&&["renew","schedule"].includes(action)
          &&(!current.token_box||!await renewalReady(c)))return false
        if(action==="refund"){
          // Record the request before a network call. The worker can safely resume it.
          const result=await c.query(`WITH RECURSIVE chain AS (
            SELECT id,replaces FROM sandbox_checkouts WHERE id=$2 AND workspace_id=$3
            UNION ALL SELECT s.id,s.replaces FROM sandbox_checkouts s JOIN chain p ON s.id=p.replaces WHERE s.workspace_id=$3)
            UPDATE sandbox_checkouts SET refund_requested_at=now(),demo_renew=false,next_plan=NULL,next_period=NULL,next_manager_extra=NULL,
              token_box=NULL,demo_refund_at=CASE WHEN merchant_id IN ('1549901','pilot') THEN now() END
            WHERE id IN (SELECT id FROM chain) AND $1 IN (SELECT id FROM chain) AND $1=(
              SELECT id FROM sandbox_checkouts WHERE workspace_id=$3 AND cycle_start IS NOT NULL
              AND replaces IS NULL AND renewal_of IS NULL AND (merchant_id='pilot')=$4 ORDER BY checked_at,id LIMIT 1)
            AND EXISTS(SELECT 1 FROM sandbox_checkouts WHERE id=$1 AND demo_refund_at IS NULL AND state='approved'
              AND checked_at+interval '720 hours'>=now())`,[id,current.id,workspaceId,current.merchant_id==="pilot"])
          return !!result.rowCount
        }
        if(current.id!==id || (current.next_plan&&action==="renew"))return false
        if(action==="reduce"&&choice){
          const q=contractSelection(current,choice.plan,choice.period,choice.extra)
          if(!q||current.access_plan!=="studio"||q.plan!=="studio"||q.period!==current.access_period||
             current.next_plan||current.next_period||q.extra>=(current.manager_extra??0)||
             choice.previous!==current.manager_extra||choice.end!==current.cycle_end.toISOString()||
             capacity(q.plan,q.extra)<await brandCount(c,workspaceId))return false
          // Cancellation never opts the user into recurring billing.
          await c.query(`UPDATE sandbox_checkouts SET previous_renew=demo_renew,
            next_plan='studio',next_period=access_period,next_manager_extra=$2 WHERE id=$1`,[id,q.extra])
          return true
        }
        if(action==="schedule" && choice){
          const q=contractSelection(current,choice.plan,choice.period,choice.extra)
          if(!q||capacity(q.plan,q.extra)<await brandCount(c,workspaceId)||
            (current.merchant_id!=="pilot"&&capacity(q.plan,q.extra)>capacity(current.access_plan,current.manager_extra))||
            (q.plan===current.access_plan&&(q.period===current.access_period||q.extra!==(current.manager_extra??0)))||
            (current.access_plan==="studio"&&current.next_plan))return false
          await c.query("UPDATE sandbox_checkouts SET previous_renew=coalesce(previous_renew,demo_renew),next_plan=$2,next_period=$3,next_manager_extra=$4,demo_renew=true WHERE id=$1",
            [id,q.plan,q.period,q.plan==="studio"?q.extra:null])
          return true
        }
        if(!["renew","stop","undo"].includes(action))return false
        await c.query(`UPDATE sandbox_checkouts SET demo_renew=CASE WHEN $2='undo' THEN coalesce(previous_renew,demo_renew) ELSE $2='renew' END,previous_renew=NULL,next_plan=NULL,next_period=NULL,next_manager_extra=NULL WHERE id=$1`,[id,action])
        return true
      })
    },
    async reconcileRefund(workspace:string){
      if(!api.reverse)return false
      const item=await serialized(pool,workspace,async c=>{
        const {rows:[r]}=await c.query<Order>(`SELECT * FROM sandbox_checkouts WHERE workspace_id=$1 AND merchant_id=$2
          AND refund_requested_at IS NOT NULL AND demo_refund_at IS NULL ORDER BY created_at ASC LIMIT 1 FOR UPDATE`,[workspace,targetMerchant()])
        if(!r)return null
        if(r.refund_sent_at&&Date.now()-r.refund_sent_at.getTime()<60000)return null
        await c.query('UPDATE sandbox_checkouts SET refund_sent_at=now() WHERE id=$1',[r.id])
        return r
      })
      if(!item)return false
      if(await api.reverse(item)){
        await serialized(pool,workspace,async c=>{
          await c.query("UPDATE sandbox_checkouts SET demo_refund_at=now(),demo_renew=false,token_box=NULL WHERE id=$1 AND demo_refund_at IS NULL",[item.id])
        })
        return true
      }
      return false
    },
    async renewDue(workspace:string){
      if(!isTest()||!api.recur||!await renewalReady())return false
      const task=await serialized(pool,workspace,async c=>{
        const {rows:[source]}=await c.query<Order>(`SELECT * FROM sandbox_checkouts WHERE workspace_id=$1 AND state='approved'
          AND merchant_id=$2 AND demo_renew AND cycle_end<=now() AND demo_expired_at IS NULL AND demo_refund_at IS NULL
          AND refund_requested_at IS NULL AND token_box IS NOT NULL FOR UPDATE`,[workspace,targetMerchant()])
        if(!source)return null
        if(api===flitt){
          // Check mode and prior receipt before reserving an irreversible attempt.
          if(await flitt.status(source)!=="approved")return null
        }
        if((await c.query("SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND state IN ('created','processing')",[workspace])).rowCount)return null
        const q=contractSelection(source,source.next_plan??source.access_plan,source.next_period??source.access_period,nextExtra(source))
        if(!q||capacity(q.plan,q.extra)<await brandCount(c,workspace))return null
        const {rows:[order]}=await c.query<Order>(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,merchant_id,renewal_of,save_card,token_box,token_source,manager_extra,manager_base)
          VALUES($1,$2,$3,$4,$5,'processing',$6,$7,true,$8,$9,$10,$11) RETURNING *`,["unda-"+randomUUID(),workspace,q.plan,q.period,q.amount,
          source.merchant_id,source.id,source.token_box,source.token_source??source.id,q.extra,q.base])
        await c.query("UPDATE sandbox_checkouts SET demo_expired_at=now(),demo_renew=false,token_box=NULL WHERE id=$1",[source.id])
        return {source,order:order!}
      })
      if(!task)return false
      // The order and its unique renewal_of constraint are durable before submission.
      // An uncertain result is polled by id. It must never cause a second submission.
      await api.recur(task.order,task.source)
      await serialized(pool,workspace,c=>inspect(c,workspace,true))
      return true
    },
    async notify(id:string){
      const {rows:[found]}=await pool.query<{workspace_id:string}>("SELECT workspace_id FROM sandbox_checkouts WHERE id=$1 AND state IN ('created','processing')",[id])
      if(found)await serialized(pool,found.workspace_id,c=>inspect(c,found.workspace_id,true))
    },
    async begin(owner:string,choice:Choice,expected?:{id:string;amount:number;save?:boolean}){
      if(!isTest())return null
      if(!selection(choice.plan,choice.period,choice.extra))throw Error("Invalid plan")
      const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
      return serialized(pool,workspaceId,async c=>{
        if((await c.query("SELECT 1 FROM personal_offers WHERE workspace_id=$1 AND status='processing'",[workspaceId])).rowCount)return null
        if(expected?.save&&!await renewalReady(c))return null
        const {pending,current}=await inspect(c,workspaceId,true)
        const q=contractSelection(current,choice.plan,choice.period,choice.extra??0)
        if(!q||personal(current))return null
        if((await c.query(`SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND merchant_id='pilot'
          AND demo_refund_at IS NULL AND demo_expired_at IS NULL AND cycle_end>now()`,[workspaceId])).rowCount)return null
        if(pending){
          if(pending.save_card&&(!expected?.save||!await renewalReady(c)))return null
          if(pending.state==="created"&&pending.url&&pending.plan===q.plan&&pending.period===q.period&&(pending.manager_extra??0)===q.extra&&(!expected||(pending.amount===expected.amount&&(pending.replaces??"")===expected.id)))return flitt.checkedUrl(pending.url)
          return null
        }
        if(current?.refund_requested_at||(await c.query(`SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND
          ((refund_requested_at IS NOT NULL AND demo_refund_at IS NULL) OR
           (demo_renew AND cycle_end<=now() AND demo_expired_at IS NULL AND demo_refund_at IS NULL))`,[workspaceId])).rowCount)return null
        const amount=current?upgradeAmount(current,q):q.amount
        if(!amount || (current&&!expected)|| (expected&&(expected.id!==(current?.id??"")||expected.amount!==amount)))return null
        if(capacity(q.plan,q.extra)<await brandCount(c,workspaceId))return null
        const {rowCount}=await c.query("SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND created_at>now()-interval '1 hour' LIMIT 5",[workspaceId])
        if(rowCount===5)return "limit"
        const id="unda-"+randomUUID()
        const mid=targetMerchant()
        const save=!!expected?.save
        const {url,pid}=await api.checkout(id,{...q,amount},{save})
        const target=flitt.checkedUrl(url)
        await c.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,pid,url,state,replaces,merchant_id,save_card,manager_extra,manager_base)
          VALUES ($1,$2,$3,$4,$5,$6,$7,'created',$8,$9,$10,$11,$12)`,[id,workspaceId,q.plan,q.period,amount,pid,target,current?.id,mid,save,q.extra,q.base])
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

type SlotConfirmation={
  id:string;plan:string;period:string;extra:number;previous:number;amount:number
  start:string;end:string;renew:boolean
}
// Cardless pilot only. Preserve the original receipt and cycle anchor. An
// increase needs its own confirmation including the new renewal amount.
export async function addPilotSlots(pool:Pool,owner:string,expected:SlotConfirmation) {
  if(process.env.BILLING_MODE!=="flitt-sandbox"||!expected.id.startsWith("pilot-")||
     typeof expected.renew!=="boolean"||!Number.isSafeInteger(expected.amount))return false
  const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
  return serialized(pool,workspaceId,async c=>{
    if(!await pilotAllowed(c,workspaceId,owner))return false
    const m=(await c.query<Membership>(`SELECT * FROM sandbox_checkouts WHERE id=$1 AND workspace_id=$2
      AND merchant_id='pilot' AND state='approved' AND access_plan='studio'
      AND demo_expired_at IS NULL AND demo_refund_at IS NULL AND refund_requested_at IS NULL
      AND cycle_start<=now() AND cycle_end>now() FOR UPDATE`,[expected.id,workspaceId])).rows[0]
    if(!m||m.manager_extra!==expected.previous||m.cycle_start.toISOString()!==expected.start||
      m.cycle_end.toISOString()!==expected.end||m.next_plan||m.next_period)return false
    const conflict=await c.query(`SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND state IN ('created','processing')
      UNION ALL SELECT 1 FROM personal_offers WHERE workspace_id=$1 AND
      (status IN ('processing','refund_pending','review') OR (status='active' AND ends_at>now()))
      UNION ALL SELECT 1 FROM workspace_subscriptions WHERE workspace_id=$1 AND expires_at>now()`,[workspaceId])
    if(conflict.rowCount)return false
    const quote=changeQuote(m,expected)
    if(!quote||quote.amount!==expected.amount||!["studio","agency"].includes(quote.next.plan))return false
    const {old,next,days,remaining,amount}=quote
    const limit=capacity(next.plan,next.extra)
    if(limit<await brandCount(c,workspaceId))return false
    const receipt=await c.query(`INSERT INTO sandbox_manager_changes
      (checkout_id,cycle_start,cycle_end,old_limit,new_limit,days,remaining,amount,renew)
      SELECT id,cycle_start,cycle_end,$2,$3,$4,$5,$6,$7 FROM sandbox_checkouts WHERE id=$1
      ON CONFLICT DO NOTHING`,[m.id,capacity(old.plan,old.extra),limit,days,remaining,amount,expected.renew])
    if(receipt.rowCount!==1)return false
    await c.query(`UPDATE sandbox_checkouts SET manager_extra=$2,manager_base=$3,access_plan=$4,
      demo_renew=$5,previous_renew=NULL WHERE id=$1`,[m.id,next.extra,next.base,next.plan,expected.renew])
    return true
  })
}
