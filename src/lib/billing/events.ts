import {createHash} from "node:crypto"
import type {Pool} from "pg"
import {merchantId,signedEvent,details} from "./flitt.mjs"
import {sandboxStore,serialized,type Order} from "./orders"
import {reconcileCreditOrder} from "./credit-payments"

type Topic="callback"|"subscription"|"chargeback"
export async function receive(pool:Pool,request:Request,category:Topic) {
  const no=(code:number)=>new Response(null,{status:code})
  const type=(request.headers.get("content-type")||"").split(";")[0]?.trim().toLowerCase()
  if(type!=="application/json"&&type!=="application/x-www-form-urlencoded")return no(415)
  const raw=await request.text()
  if(raw.length>65536)return no(413)
  let event
  try{
    if(type==="application/json"){
      const payload=JSON.parse(raw)
      event=payload?.response??payload
    }else{
      const params=new URLSearchParams(raw)
      if(new Set(params.keys()).size!==params.size)return no(400)
      event=Object.fromEntries(params)
    }
  }catch{return no(400)}
  if(!event||typeof event!=="object"||Array.isArray(event)||!signedEvent(event))return no(403)
  const id=event.order_id
  if(typeof id!=="string"||!/^unda-(?:(?:qa|check|vc)-)?[a-f0-9-]{36}$/.test(id))return no(400)
  const mid=merchantId()
  const digest=createHash("sha256").update(category+"|"+event.signature).digest("hex")
  const status=String(event.order_status??event.status??"received")
  const label=/^[a-z_]{1,24}$/i.test(status)?status:"received"
  const credit=id.startsWith("unda-vc-")
  const match=(await pool.query<Order>(credit
    ?"SELECT * FROM sandbox_credit_orders WHERE merchant_id=$1 AND id=$2"
    :"SELECT * FROM sandbox_checkouts WHERE merchant_id=$1 AND id=$2",[mid,id])).rows[0]
  if(match && category!=="chargeback"&&((event.currency&&event.currency!=="GEL")||
    (event.amount!=null&&Number(event.amount)!==match.amount)||(event.payment_id&&match.pid&&String(event.payment_id)!==match.pid)))return no(409)
  const record=await pool.query(`INSERT INTO flitt_test_events(event_digest,category,merchant_id,order_id,event_status,needs_review)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(event_digest) DO UPDATE SET event_digest=excluded.event_digest
    RETURNING processed_at`,[digest,category,mid,id,label,category==="chargeback"||(!match&&!id.startsWith("unda-qa-")&&!id.startsWith("unda-check-"))])
  if(record.rows[0]?.processed_at)return no(200)
  // Disputes are a manual review path. Never trigger refunds or suspend by callback.
  if(category!=="chargeback"){
    if(credit){
      if(!match||!await reconcileCreditOrder(pool,id))return no(503)
      // A disputed or reversed sandbox credit order must not modify a subscription.
      if(label==="reversed"||match.state==="approved"&&label!=="approved"){
        await pool.query("UPDATE flitt_test_events SET needs_review=true WHERE event_digest=$1",[digest])
      }
    }else if(id.startsWith("unda-qa-")){
      const qa=(await pool.query("SELECT * FROM flitt_test_checks WHERE id=$1 AND merchant_id=$2",[id,mid])).rows[0]
      if(!qa)return no(503)
      const result=await details(qa)
      await pool.query("UPDATE flitt_test_checks SET receipt=$2,callback_seen=true WHERE id=$1",[id,result.state])
    }else if(!match){
      if(!id.startsWith("unda-check-"))return no(503)
    }else if(["created","processing"].includes(match.state)){
      await sandboxStore(pool).notify(id)
      const updated=(await pool.query("SELECT state FROM sandbox_checkouts WHERE id=$1",[id])).rows[0]
      if(["created","processing"].includes(updated?.state))return no(503)
    }else if(match.state==="approved"&&!match.demo_refund_at){
      const result=await details(match)
      if(result.state==="reversed")await serialized(pool,match.workspace_id,async c=>{
        await c.query("UPDATE sandbox_checkouts SET demo_refund_at=now(),demo_renew=false,token_box=NULL WHERE id=$1 AND state='approved' AND demo_refund_at IS NULL",[id])
      })
      if(label==="reversed"&&result.state!=="reversed")return no(503)
    }
  }
  await pool.query("UPDATE flitt_test_events SET processed_at=now() WHERE event_digest=$1",[digest])
  return no(200)
}
