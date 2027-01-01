import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { ensurePersonalWorkspace } from "../../infrastructure/postgres/workspace-store"
import { SUBSCRIPTION_PLANS } from "../../application/subscriptions/policy"
import { brandCount, capacity, serialized } from "./orders"
import { isInternalAdminEmail } from "../auth/internal-admin"
import { createEmailSender } from "../auth/email"
import { renderEmail } from "../auth/email-layout"
import {gatewayFor,isLive,liveAccount,liveGateway} from "./payments"

type Db = Pool | PoolClient
type Status = "open"|"claimed"|"approved"|"processing"|"active"|"rejected"|"revoked"|"expired"|"refund_pending"|"refunded"|"review"|"ended"
type Terms = {plan:string; amount:number; unit:"days"|"months"; duration:number}
export type OfferView = Terms & {
  id:string; code:string; status:Status; expiresAt:Date; startsAt:Date|null; endsAt:Date|null
  paymentId:string|null; ready:boolean; catalog?:boolean; extra?:number
}
export type AdminOffer = Omit<OfferView,"paymentId"|"ready"> & {
  canRetryRefund?:boolean; createdAt:Date; email:string|null; note:string|null; customerEmail:string|null; customerName:string|null
}
type Row = AdminOffer & {
  catalogAmount:number|null; parentId:string|null; workspace:string|null; owner:string|null; verified:boolean; claimedEmail:string|null
  provider:string|null; paymentId:string|null; orderId:string|null; url:string|null; checkedAt:Date|null; sentAt:Date|null
}
type Action = "approve"|"reject"|"revoke"|"refund"|"refresh"|"retryRefund"
type Input = Terms & {email?:string; note?:string; expiryDays:number}
const canonical = (value:string)=>value.trim().toLowerCase()
const uuid = (value:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
function requireState(ok:unknown):asserts ok { if(!ok)throw new Error("Offer unavailable") }
const name = (plan:string)=>SUBSCRIPTION_PLANS[plan as keyof typeof SUBSCRIPTION_PLANS].name
const currentStatus = `CASE WHEN o.status IN ('open','claimed','approved') AND o.expires_at<=clock_timestamp() THEN 'expired'
  WHEN o.status='active' AND o.ends_at<=clock_timestamp() THEN 'ended' ELSE o.status END`
const columns = `o.id,o.code,o.plan,o.catalog_amount IS NOT NULL AS catalog,o.manager_extra AS extra,o.amount,o.unit,o.duration,o.expires_at AS "expiresAt",o.starts_at AS "startsAt",
  o.ends_at AS "endsAt",o.email,o.note,o.created_at AS "createdAt",o.claimed_email AS "customerEmail",
  u.name AS "customerName",${currentStatus} AS status`
const from = `FROM personal_offers o LEFT JOIN workspaces w ON w.id=o.workspace_id LEFT JOIN auth_user u ON u.id=w.owner_user_id`
const detail = `SELECT ${columns},o.catalog_amount AS "catalogAmount",o.parent_plan_id AS "parentId",o.workspace_id AS workspace,w.owner_user_id AS owner,
  u."emailVerified" AND lower(u.email)=o.claimed_email AS verified,p.provider,p.id AS "paymentId",p.order_id AS "orderId",
  p.checkout_url AS url,p.checked_at AS "checkedAt",p.refund_sent_at AS "sentAt"
  ${from} LEFT JOIN LATERAL (SELECT * FROM offer_payments WHERE offer_id=o.id ORDER BY created_at DESC LIMIT 1) p ON true`
async function read(db:Db, field:"id"|"code", value:string,lock=false) {
  if(!uuid(value))return null
  return (await db.query<Row>(detail+" WHERE o."+field+"=$1"+(lock?" FOR UPDATE OF o":""),[value])).rows[0]??null
}
async function event(db:Db,id:string,who:string|null,what:string) {
  await db.query("INSERT INTO offer_events(offer_id,actor,event) VALUES($1,$2,$3)",[id,who,what])
}
async function identity(db:Db,user:string,admin=false) {
  const found=(await db.query<{email:string}>('SELECT email FROM auth_user WHERE id=$1 AND "emailVerified"',[user])).rows[0]
  requireState(found && (!admin||isInternalAdminEmail(found.email)))
  return canonical(found.email)
}
async function transaction<T>(pool:Pool,fn:(db:PoolClient)=>Promise<T>) {
  const db=await pool.connect()
  try{
    await db.query("BEGIN")
    await db.query("SET LOCAL lock_timeout='10s'")
    const result=await fn(db)
    await db.query("COMMIT")
    return result
  }catch(error){await db.query("ROLLBACK");throw error}
  finally{db.release()}
}
export async function countPendingOffers(pool:Pool):Promise<number> {
  return (await pool.query("SELECT count(*)::int AS n FROM personal_offers WHERE status='claimed' AND expires_at>now()")).rows[0].n
}
export async function listOffers(pool:Pool):Promise<AdminOffer[]> {
  return (await pool.query<AdminOffer>(`SELECT ${columns},o.status='refund_pending' AND EXISTS (
      SELECT 1 FROM offer_payments a WHERE a.offer_id=o.id AND a.state='approved' AND a.refund_sent_at IS NULL
    ) AS "canRetryRefund" ${from}
    WHERE o.status IN ('open','claimed','approved','processing','refund_pending','review','active')
       OR o.id IN (SELECT id FROM personal_offers ORDER BY created_at DESC LIMIT 200)
    ORDER BY (o.status='claimed' AND o.expires_at>now()) DESC,o.created_at DESC`)).rows
}
export async function createOffer(pool:Pool,adminId:string,input:Input) {
  const {plan,unit,duration,amount,expiryDays}=input
  const email=canonical(input.email??""),note=input.note?.trim()||null
  requireState(Object.hasOwn(SUBSCRIPTION_PLANS,plan) && (unit==="days"||unit==="months")
    && Number.isInteger(amount)&&amount>=0&&amount<=10_000_000
    && Number.isInteger(duration)&&duration>0&&duration<=(unit==="months"?12:365)
    && Number.isInteger(expiryDays)&&expiryDays>0&&expiryDays<=90
    && (!email||email.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) && (!note||note.length<=500))
  return transaction(pool,async db=>{
    await identity(db,adminId,true)
    const id=randomUUID(),code=randomUUID()
    await db.query(`INSERT INTO personal_offers(id,code,created_by,plan,amount,unit,duration,expires_at,email,note)
      VALUES($1,$2,$3,$4,$5,$6,$7,now()+$8::integer*interval '24 hours',$9,$10)`,
      [id,code,adminId,plan,amount,unit,duration,expiryDays,email||null,note])
    await event(db,id,adminId,"created")
    return code
  })
}
function view(r:Row):OfferView {
  const {id,code,plan,amount,unit,duration,expiresAt,status,startsAt,endsAt,paymentId}=r
  return {id,code,plan,amount,unit,duration,expiresAt,status,startsAt,endsAt,
    ...(r.catalog?{catalog:true,extra:r.extra??0}:{}),
    paymentId:status==="processing"||status==="refund_pending"?paymentId:null,
    ready:!amount||isLive()&&(status==="processing"&&r.provider?gatewayFor(r.provider).configured():!!liveGateway())&&(status!=="processing"||expiresAt.getTime()>Date.now()&&(!r.orderId||!!r.url))}
}
export async function getOffer(pool:Pool,code:string,userId?:string):Promise<OfferView|null>{
  const r=await read(pool,"code",code)
  if(!r)return null
  if(r.owner) return r.owner===userId && r.verified?view(r):null
  if(!userId||r.email&&r.email!==await identity(pool,userId))return null
  return view(r)
}
export async function claimOffer(pool:Pool,code:string,userId:string){
  requireState(uuid(code))
  const email=await identity(pool,userId)
  const {workspaceId}=await ensurePersonalWorkspace(pool,userId)
  await serialized(pool,workspaceId,async db=>{
    const r=await read(db,"code",code,true)
    requireState(r && (!r.email||r.email===email))
    if(r.owner===userId && r.verified)return
    requireState(!r.owner&&r.status==="open")
    await db.query("UPDATE personal_offers SET status='claimed',workspace_id=$2,claimed_email=$3 WHERE id=$1",[r.id,workspaceId,email])
    await event(db,r.id,userId,"claimed")
  })
}
async function available(db:PoolClient,r:Row) {
  requireState(r.workspace&&r.verified)
  const pilot=await db.query(`SELECT 1 FROM sandbox_checkouts WHERE workspace_id=$1 AND
    (state IN ('created','processing') OR (state='approved' AND demo_refund_at IS NULL
     AND demo_expired_at IS NULL AND (cycle_end>now() OR (merchant_id='pilot' AND demo_renew))))`,[r.workspace])
  requireState(!pilot.rowCount)
  const other=await db.query(`SELECT 1 FROM personal_offers WHERE workspace_id=$1 AND id<>$2 AND
    (status IN ('processing','review','refund_pending') OR (status='active' AND ends_at>now()))`,[r.workspace,r.id])
  requireState(!other.rowCount && await brandCount(db,r.workspace)<=capacity(r.plan))
}
async function activate(db:PoolClient,r:Row) {
  if(r.catalog){
    // Keep the original billing window and monthly allowance anchor on upgrade.
    const paid=await db.query(`UPDATE personal_offers o SET status='active',
      starts_at=coalesce((SELECT p.starts_at FROM personal_offers p WHERE p.id=o.parent_plan_id),now()),
      ends_at=coalesce((SELECT p.ends_at FROM personal_offers p WHERE p.id=o.parent_plan_id),
        ((now() AT TIME ZONE 'Asia/Tbilisi')+o.duration*interval '1 month') AT TIME ZONE 'Asia/Tbilisi')
      WHERE o.id=$1 AND o.status='processing' AND o.starts_at IS NULL
        AND EXISTS (SELECT 1 FROM offer_payments a WHERE a.offer_id=o.id AND a.state='approved')
        AND (o.parent_plan_id IS NULL OR EXISTS (SELECT 1 FROM personal_offers p
          WHERE p.id=o.parent_plan_id AND p.workspace_id=o.workspace_id AND p.status='active'
          AND p.ends_at>now() AND p.catalog_amount IS NOT NULL))`,[r.id])
    if(!paid.rowCount){
      await db.query("UPDATE personal_offers SET status='review' WHERE id=$1",[r.id])
      await event(db,r.id,null,"plan_review")
    }else await event(db,r.id,null,"paid")
    return
  }
  // Use calendar months in Georgia, including the final day of short months.
  const result=await db.query(`UPDATE personal_offers SET status='active',starts_at=now(),
    ends_at=((now() AT TIME ZONE 'Asia/Tbilisi')+duration*CASE unit WHEN 'days' THEN interval '1 day' ELSE interval '1 month' END)
      AT TIME ZONE 'Asia/Tbilisi'
    WHERE id=$1 AND starts_at IS NULL AND ((amount=0 AND status='approved') OR
      (amount>0 AND status='processing' AND EXISTS(SELECT 1 FROM offer_payments WHERE offer_id=$1 AND state='approved')))`,[r.id])
  requireState(result.rowCount===1)
  await event(db,r.id,null,r.amount?"paid":"granted")
}
async function notify(pool:Pool,id:string) {
  const r=await read(pool,"id",id)
  if(!r?.verified||!r.customerEmail||!["approved","active"].includes(r.status))return
  const amount=r.amount?(r.amount/100).toLocaleString("ka-GE")+" ₾":"უფასო"
  const term=r.duration+(r.unit==="months"?" თვე":" დღე")
  const text=name(r.plan)+" · "+term+" · "+amount
  try{
    await createEmailSender()(renderEmail(r.customerEmail,"https://app.unda.pro/offer/"+r.code,{
      subject:r.amount?"UNDA — პირადი შეთავაზება დადასტურებულია":"UNDA — შენი პაკეტი გააქტიურდა",
      preview:text,title:r.amount?"შეთავაზება დადასტურებულია":"პაკეტი გააქტიურდა",intro:text,
      action:"შეთავაზების ნახვა",detailTitle:"მომსახურების ვადა",
      details:[r.amount?"ვადა დაიწყება გადახდის დადასტურებისთანავე. გადაიხადე "+r.expiresAt.toLocaleString("ka-GE",{timeZone:"Asia/Tbilisi"})+"-მდე (თბილისის დროით).":
        "წვდომა გაქვს "+r.endsAt!.toLocaleString("ka-GE",{timeZone:"Asia/Tbilisi"})+"-მდე (თბილისის დროით)."],
      notice:"ავტომატური განახლება გამორთულია. შეთავაზება მხოლოდ შენს ანგარიშზე მოქმედებს."
    }))
    await event(pool,id,null,"emailed")
  }catch{await event(pool,id,null,"email_failed")}
}

// All workspace writers lock the workspace before the offer. A checkout reservation
// is committed before contacting BOG, so even an ambiguous timeout reuses its ID.
async function locked<T>(pool:Pool,r:Row,run:(db:PoolClient,row:Row)=>Promise<T>){
  const work=async(db:PoolClient)=>{
    const current=await read(db,"id",r.id,true)
    requireState(current && r.workspace===current.workspace)
    return run(db,current)
  }
  return r.workspace?serialized(pool,r.workspace,work):transaction(pool,work)
}
function bankOrder(r:Row){
  requireState(r.paymentId&&r.orderId&&r.amount>0)
  return {id:r.paymentId,orderId:r.orderId,amount:r.amount}
}
async function sync(pool:Pool,r:Row) {
  const order=bankOrder(r)
  const state=await gatewayFor(r.provider!).details(order)
  return locked(pool,r,async(db,row)=>{
    if(row.provider!==r.provider||row.amount!==order.amount||row.paymentId!==order.id||row.orderId!==order.orderId||row.status==="refunded")return
    await db.query("UPDATE offer_payments SET checked_at=now() WHERE id=$1",[order.id])
    if(state==="pending")return
    if(state==="approved" && row.startsAt)return
    if(state==="declined" && row.status!=="processing")return
    if(state==="approved" && row.status!=="processing")return
    if(state==="partial" && row.status==="review")return
    await db.query(`UPDATE offer_payments SET state=$2,checkout_url=NULL WHERE id=$1`,[order.id,state])
    if(state==="approved"){
      await activate(db,row)
    }else{
      const status=state==="declined"?(row.catalog?"revoked":"approved"):state==="partial"?"review":"refunded"
      await db.query(`UPDATE personal_offers SET status=$2,
        refunded_at=CASE WHEN $2='refunded' THEN now() END WHERE id=$1`,[row.id,status])
      await event(db,row.id,null,state)
    }
  })
}

export async function payOffer(pool:Pool,code:string,userId:string,reservation?:string) {
  const found=await read(pool,"code",code)
  requireState(found && found.owner===userId&&found.verified)
  if(found.catalog){
    requireState(reservation && found.paymentId===reservation)
    if(found.status!=="processing")return "/payment/bog/"+reservation
  }else requireState(!reservation)
  if(found.status==="active")return "/offer/"+code
  requireState(isLive())
  if(found.status==="processing" && found.orderId) {
    await sync(pool,found)
    const fresh=await read(pool,"code",code)
    requireState(fresh && fresh.owner===userId && fresh.verified)
    if(fresh.paymentId!==found.paymentId || fresh.status!=="processing" || !fresh.url || fresh.expiresAt.getTime()<=Date.now())
      return "/payment/bog/"+found.paymentId
    return fresh.url
  }
  const id=await locked(pool,found,async(db,row)=>{
    requireState(row.owner===userId && row.verified && row.amount>0 && row.expiresAt.getTime()>Date.now())
    if(row.status==="processing" && row.paymentId)return row.paymentId
    const bank=liveGateway()
    requireState(bank && !row.catalog && row.status==="approved")
    await available(db,row)
    const recent=await db.query(`SELECT 1 FROM offer_payments WHERE offer_id=$1 AND created_at>now()-interval '1 hour' LIMIT 8`,[row.id])
    requireState(recent.rowCount!==8)
    const id=randomUUID()
    await db.query("INSERT INTO offer_payments(id,offer_id,provider) VALUES($1,$2,$3)",[id,row.id,bank.provider])
    await db.query("UPDATE personal_offers SET status='processing' WHERE id=$1",[row.id])
    await event(db,row.id,userId,"reserved")
    return id
  })
  return locked(pool,found,async(db,row)=>{
    if(row.status!=="processing"||row.paymentId!==id||row.orderId)return "/payment/bog/"+id
    requireState(row.verified&&row.owner===userId&&row.expiresAt.getTime()>Date.now())
    if(row.catalog){
      const scope=await liveAccount(db,userId,true)
      requireState(scope && scope.workspace===row.workspace && row.catalogAmount &&
        Math.round(row.catalogAmount/scope.divisor)===row.amount)
    }
    requireState(row.provider)
    const checkout=await gatewayFor(row.provider).checkout({id,amount:row.amount,description:row.catalog?
      "UNDA Social · "+name(row.plan)+" · "+capacity(row.plan,row.extra)+" ადგილი · "+(row.parentId?"დამატება":row.duration+" თვე"):
      "UNDA Social · "+name(row.plan)+" · "+row.duration+(row.unit==="months"?" თვე":" დღე")})
    await db.query("UPDATE offer_payments SET order_id=$2,checkout_url=$3 WHERE id=$1",[id,checkout.orderId,checkout.url])
    await event(db,row.id,userId,"checkout")
    return checkout.url
  })
}

async function payment(pool:Pool,id:string) {
  if(!uuid(id))return null
  const {rows:[p]}=await pool.query("SELECT offer_id FROM offer_payments WHERE id=$1",[id])
  return p?read(pool,"id",p.offer_id):null
}

export async function getPayment(pool:Pool,id:string,userId:string):Promise<OfferView|null>{
  const r=await payment(pool,id)
  if(!r||r.owner!==userId||!r.verified)return null
  if(id===r.paymentId && r.orderId && (r.status==="processing"||r.status==="refund_pending")){
    try{await sync(pool,r)}catch{/* An unavailable receipt is never a failure or a success. */}
  }
  return getOffer(pool,r.code,userId)
}

export async function receiveBogEvent(pool:Pool,ids:{orderId:string;externalId:string}){
  const {orderId,externalId}=ids
  const r=await payment(pool,externalId)
  if(!r||r.provider!=="bog")return false
  // A delayed notification about a previous attempt cannot replace a newer one.
  if(r.paymentId!==externalId)return true
  if(!r.orderId)throw Error("Checkout not persisted yet")
  if(r.orderId!==orderId)return false
  await sync(pool,r)
  return true
}

async function sendRefund(pool:Pool,r:Row) {
  if(r.status!=="refund_pending")return
  if(!r.sentAt){
    await gatewayFor(r.provider!).refund(bankOrder(r))
    await pool.query("UPDATE offer_payments SET refund_sent_at=now() WHERE id=$1",[r.paymentId])
  }
  await sync(pool,r)
}
export async function actOnOffer(pool:Pool,adminId:string,id:string,action:Action){
  await identity(pool,adminId,true)
  const r=await read(pool,"id",id)
  requireState(r)
  if(action==="retryRefund"){
    requireState(r.status==="refund_pending"&&!r.sentAt)
    await event(pool,id,adminId,"refund_retry")
    return sendRefund(pool,r)
  }
  if(action==="refresh"){
    // A callback or the buyer's return can settle the order while the admin
    // still has the previous screen open. A stale refresh only reloads the row.
    if(r.orderId && ["active","ended","refunded","approved","expired","revoked"].includes(r.status))return
    requireState(["processing","refund_pending","review"].includes(r.status))
    if(!r.orderId){
      // No checkout URL has ever been issued to the user. On expiration, close
      // the unexposed reservation without initiating any further order.
      requireState(r.expiresAt.getTime()<=Date.now())
      await locked(pool,r,async(db,row)=>{
        requireState(row.status==="processing"&&!row.orderId)
        await db.query("UPDATE personal_offers SET status='revoked' WHERE id=$1",[id])
        await event(db,id,adminId,"unissued_expired")
      })
      return
    }
    return sync(pool,r)
  }
  await locked(pool,r,async(db,row)=>{
    if(action==="approve"){
      requireState(row.status==="claimed")
      await available(db,row)
      await db.query("UPDATE personal_offers SET status='approved',approved_by=$2 WHERE id=$1",[id,adminId])
      await event(db,id,adminId,"approved")
      if(!row.amount)await activate(db,row)
    }else if(action==="refund"){
      requireState(row.amount>0 && row.orderId && ["active","ended"].includes(row.status) && row.provider && gatewayFor(row.provider).configured())
      if(row.catalog)requireState(!(await db.query(`SELECT 1 FROM personal_offers
        WHERE parent_plan_id=$1 AND status IN ('active','processing','review','refund_pending')`,[row.id])).rowCount)
      await db.query("UPDATE personal_offers SET status='refund_pending',refund_requested_at=now() WHERE id=$1",[id])
      await event(db,id,adminId,"refund_requested")
    }else{
      requireState(action==="revoke"&&["open","claimed","approved"].includes(row.status)||action==="reject"&&row.status==="claimed")
      const status=action==="reject"?"rejected":"revoked"
      await db.query("UPDATE personal_offers SET status=$2 WHERE id=$1",[id,status])
      await event(db,id,adminId,status)
    }
  })
  if(action==="approve")await notify(pool,id)
  if(action==="refund"){
    const row=await read(pool,"id",id)
    if(row)try{await sendRefund(pool,row)}catch{await event(pool,id,null,"refund_check_required")}
  }
}

export async function myOffer(pool:Pool,userId:string){
  const r=(await pool.query<Row>(detail+` WHERE w.owner_user_id=$1 AND u."emailVerified" AND lower(u.email)=o.claimed_email
    AND (o.status IN ('processing','refund_pending','review') OR (o.status IN ('approved','claimed') AND o.expires_at>now()) OR
      (o.status='active' AND o.ends_at>now())) ORDER BY (o.status='processing') DESC,o.starts_at DESC NULLS LAST,o.created_at DESC LIMIT 1`,[userId])).rows[0]
  return r?view(r):null
}
