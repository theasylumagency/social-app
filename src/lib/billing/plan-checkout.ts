import {randomUUID} from "node:crypto"
import type {Pool,PoolClient} from "pg"
import {brandCount,serialized} from "./orders"
import {payOffer} from "./offers"
import * as bog from "./bog.mjs"
import {bankSelection,planOptions,product,type PaidTerm,type PriceRule} from "./plan-prices"

type Db = Pool | PoolClient
type Access = {workspace:string; email:string; divisor:PriceRule}
type Pending = {id:string; code:string; plan:string; period:string; extra:number; amount:number}
const ruleSQL=`SELECT w.id AS workspace,lower(u.email) AS email,a.divisor
  FROM bog_plan_access a JOIN workspaces w ON w.id=a.workspace_id AND w.owner_user_id=a.owner_id
  JOIN auth_user u ON u.id=w.owner_user_id WHERE a.enabled AND a.owner_id=$1 AND u."emailVerified"`

export async function liveAccount(db:Db,user:string,lock=false): Promise<Access|null> {
  const found=(await db.query<Access>(ruleSQL+(lock?" FOR SHARE OF a,u":""),[user])).rows[0]
  return found && (found.divisor===1 || found.divisor===100) ? found : null
}

// Match the same projection as brand access. An existing invitation, pilot
// or settlement in doubt may not be replaced with a new purchase.
async function context(db:Db,access:Access){
  const ws=access.workspace
  const active=(await db.query<PaidTerm & {blocked:boolean}>(`SELECT o.id,o.plan,
    c.access_period AS period,c.manager_extra AS extra,c.cycle_start AS start,c.cycle_end AS end,
    o.status<>'active' AS blocked
    FROM billing_access c JOIN personal_offers o ON c.id='offer-'||o.id AND c.workspace_id=o.workspace_id
    WHERE c.workspace_id=$1 AND o.catalog_amount IS NOT NULL AND c.state='approved'
    AND c.demo_refund_at IS NULL AND c.cycle_start<=now() AND c.cycle_end>now()`,[ws])).rows
  const pending=(await db.query<Pending>(`SELECT p.id,o.code,o.plan,o.amount,o.manager_extra AS extra,
    CASE WHEN o.duration=12 THEN 'year' ELSE 'month' END AS period
    FROM personal_offers o JOIN offer_payments p ON p.offer_id=o.id AND p.state='pending'
    WHERE o.workspace_id=$1 AND o.status='processing' AND o.catalog_amount IS NOT NULL
      AND o.claimed_email=$2`,[ws,access.email])).rows[0]??null
  const blocked=await db.query(`SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND
    (state IN ('created','processing') OR (state='approved' AND demo_expired_at IS NULL
      AND demo_refund_at IS NULL AND (demo_renew OR cycle_end>now())))
    UNION ALL SELECT 1 FROM personal_offers WHERE workspace_id=$1 AND
      (status IN ('review','refund_pending') OR (catalog_amount IS NULL AND (status='processing'
       OR (status='active' AND ends_at>now()) OR (status IN ('claimed','approved') AND expires_at>now()))))`,[ws])
  return {pending,active:active[0]??null,blocked:!!blocked.rowCount || active.length>1 || !!active[0]?.blocked}
}

export async function bankPlans(pool:Pool,access:Access,count:number,now:number) {
  const {pending,active,blocked}=await context(pool,access)
  if (blocked && !pending) return null
  const chosen=active&&product(active.plan,active.period,active.extra)
  const waiting=pending&&product(pending.plan,pending.period,pending.extra)
  return {discount:access.divisor===100,choices:planOptions(access.divisor,count,active,now),
    active:active&&chosen?{name:chosen.name,seats:chosen.seats,credits:chosen.credits,
      end:active.end.toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi",day:"numeric",month:"long",year:"numeric"})}:null,
    pending:pending&&waiting?{id:pending.id,amount:pending.amount,name:waiting.name,seats:waiting.seats}:null,
    activePeriod:active?.period}
}

export async function beginBankPlan(pool:Pool,owner:string,data:FormData) {
  const access=await liveAccount(pool,owner)
  if (!access || !bog.configured() || data.get("actor")!==owner) return null
  const selected=bankSelection(data,owner)
  const resume=data.get("kind")==="resume" && Array.from(data.keys()).length===3 && typeof data.get("id")==="string"
  if(!selected&&!resume)return null
  // A durable reservation is made before any external I/O. A double submit
  // cannot create a second order or silently accept another quote.
  const reserved=await serialized(pool,access.workspace,async db=>{
    const locked=await liveAccount(db,owner,true)
    if (!locked || locked.workspace!==access.workspace) return null
    const {pending,active,blocked}=await context(db,locked)
    if (pending) return resume && pending.id===data.get("id") ? pending : null
    if (blocked || !selected) return null
    const choices=planOptions(locked.divisor,await brandCount(db,locked.workspace),active,Date.now())
    const q=choices.find(o=>!o.disabled && o.plan===selected.plan && o.period===selected.period &&
        o.extra===selected.extra && o.current===selected.current && o.amount===selected.amount)
    if (!q) return null
    const recent=await db.query(`SELECT 1 FROM personal_offers WHERE workspace_id=$1 AND catalog_amount IS NOT NULL
      AND created_at>now()-interval '1 hour' LIMIT 8`,[locked.workspace])
    if (recent.rowCount===8) return null
    const offer=randomUUID(),code=randomUUID(),id=randomUUID()
    await db.query(`INSERT INTO personal_offers
       (id,code,created_by,approved_by,workspace_id,claimed_email,plan,amount,unit,duration,expires_at,
        status,catalog_amount,manager_extra,parent_plan_id,note)
       VALUES($1,$2,$3,$3,$4,$5,$6,$7,'months',$8,least(now()+interval '30 minutes',$9::timestamptz),
        'processing',$10,$11,$12,$13)`,
       [offer,code,owner,locked.workspace,locked.email,q.plan,q.amount,q.period==="year"?12:1,
        active?.end??null,q.full,q.extra,active?.id??null,
        (active?"პაკეტის გაფართოება":"პაკეტის შეძენა")+" · "+q.seats+" ადგილი · "+q.credits+" კრედიტი თვეში"])
    await db.query("INSERT INTO offer_payments(id,offer_id) VALUES($1,$2)",[id,offer])
    await db.query("INSERT INTO offer_events(offer_id,actor,event) VALUES($1,$2,'plan_reserved')",[offer,owner])
    return {code,id}
  })
  if (!reserved) return null
  return payOffer(pool,reserved.code,owner,reserved.id)
}
