import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test, { type TestContext } from "node:test"
import { socialDeliveryFixture } from "./social-delivery-fixture"
import { createOffer,claimOffer,actOnOffer,getOffer,myOffer,payOffer,getPayment,receiveBogEvent,listOffers,countPendingOffers } from "../src/lib/billing/offers"
import { sandboxStore } from "../src/lib/billing/orders"
import { studioProfile } from "../src/infrastructure/postgres/studio-access"
import { subscribed } from "../src/lib/brand/access"
import { editWorkspace } from "../src/lib/billing/workspace"

const terms = {plan:"solo",amount:100,unit:"months",duration:1,expiryDays:7} as const
async function fixture(t:TestContext) {
  const {pool}=await socialDeliveryFixture(t)
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
   ('admin','Admin','admin@example.test',true),('other','Other','other@example.test',true),('new','New','new@example.test',false)`)
  Object.assign(process.env,{UNDA_PAYMENT_MODE:"live",BOG_CLIENT_ID:"fixture",BOG_CLIENT_SECRET:"test",BILLING_MODE:"flitt-sandbox",
    UNDA_ADMIN_EMAILS:"admin@example.test",AUTH_EMAIL_MODE:"disabled",SMTP_HOST:"",SMTP_FROM:"",RESEND_API_KEY:""})
  const orders=new Map<string,string>()
  const state={key:"created",amount:1,refund:0,requests:0,timeout:false}
  t.mock.method(globalThis,"fetch",async(url:string,opt:RequestInit)=>{
    const uri=new URL(url)
    if(uri.hostname==="oauth2.bog.ge")return Response.json({access_token:"fixture"})
    assert.equal(uri.hostname,"api.bog.ge")
    if(uri.pathname.endsWith("/orders")){
      const {external_order_id:id,purchase_units:units}=JSON.parse(String(opt.body))
      assert.equal(units.total_amount,1)
      const order=orders.get(id)??randomUUID()
      orders.set(id,order)
      if(state.timeout)throw new Error("timeout")
      return Response.json({id:order,_links:{redirect:{href:"https://payment.bog.ge/?order_id="+order}}})
    }
    if(uri.pathname.includes("/refund/")){
      state.requests++
      return Response.json({key:"request_received"})
    }
    const order_id=uri.pathname.split("/").at(-1)
    const external_order_id=[...orders].find(x=>x[1]===order_id)?.[0]
    return Response.json({order_id,external_order_id,capture:"automatic",order_status:{key:state.key},
      purchase_units:{currency_code:"GEL",request_amount:1,transfer_amount:state.key==="completed"?state.amount:0,refund_amount:state.refund}})
  })
  return {pool,state,orders}
}

test("an invitation has one verified owner, explicit approval, exact tetri, one charge, one term and a verified refund",async t=>{
  const {pool,state,orders}=await fixture(t)
  const code=await createOffer(pool,"admin",{...terms,email:"Owner@example.test",note:"internal"})
  const {id}=(await listOffers(pool))[0]!
  assert.equal(await getOffer(pool,code),null)
  assert.equal(await getOffer(pool,code,"other"),null)
  await assert.rejects(claimOffer(pool,code,"other"))
  await assert.rejects(claimOffer(pool,code,"new"))
  await claimOffer(pool,code,"owner")
  assert.equal(await countPendingOffers(pool),1)
  await assert.rejects(payOffer(pool,code,"owner"))
  await assert.rejects(actOnOffer(pool,"other",id,"approve"))
  await actOnOffer(pool,"admin",id,"approve")
  await assert.rejects(actOnOffer(pool,"admin",id,"approve"))
  assert.equal((await myOffer(pool,"owner"))?.status,"approved")
  await assert.rejects(payOffer(pool,code,"other"))
  const urls=await Promise.all([payOffer(pool,code,"owner"),payOffer(pool,code,"owner")])
  assert.ok(urls.some(u=>u.startsWith("https://payment.bog.ge/")))
  assert.equal(orders.size,1)
  const [externalId,orderId]=[...orders][0]!
  assert.equal(await getPayment(pool,externalId,"other"),null)
  assert.equal(await subscribed(pool,"owner"),false)
  assert.equal(await receiveBogEvent(pool,{externalId,orderId:randomUUID()}),false)
  state.key="completed"
  state.amount=0.01
  await assert.rejects(receiveBogEvent(pool,{externalId,orderId}))
  assert.equal(await studioProfile(pool,"owner","brand"),null)
  state.amount=1
  await Promise.all([receiveBogEvent(pool,{externalId,orderId}),receiveBogEvent(pool,{externalId,orderId}),getPayment(pool,externalId,"owner")])
  const r=await getOffer(pool,code,"owner")
  assert.ok(r && r.status==="active" && r.endsAt && r.startsAt)
  assert.ok(!("note" in r))
  // The admin can still be looking at a pending order after the signed callback.
  await assert.rejects(actOnOffer(pool,"other",id,"refresh"))
  await actOnOffer(pool,"admin",id,"refresh")
  assert.deepEqual(await getOffer(pool,code,"owner"),r)
  assert.equal((await pool.query("SELECT * FROM offer_events WHERE event='paid'")).rowCount,1)
  assert.equal((await pool.query("SELECT * FROM sandbox_checkouts")).rowCount,0)
  assert.equal(await subscribed(pool,"owner"),true)
  assert.ok(await studioProfile(pool,"owner","brand"))
  const store=sandboxStore(pool)
  const m=(await store.account("owner")).current!
  assert.equal(m.merchant_id,"bog")
  assert.equal(m.amount,100)
  assert.equal(m.demo_renew,false)
  assert.equal(await store.manage("owner",m.id,"refund"),false)
  const form=new FormData()
  form.set("action","save");form.set("name","second")
  assert.equal(await editWorkspace(pool,"owner",form),null)
  await actOnOffer(pool,"admin",id,"refund")
  await actOnOffer(pool,"admin",id,"refresh")
  assert.equal(state.requests,1)
  assert.equal((await myOffer(pool,"owner"))?.status,"refund_pending")
  assert.equal(await subscribed(pool,"owner"),true)
  state.key="refunded";state.refund=1
  await receiveBogEvent(pool,{externalId,orderId})
  assert.equal(await subscribed(pool,"owner"),false)
  state.key="completed";state.refund=0
  await receiveBogEvent(pool,{externalId,orderId})
  assert.equal((await getOffer(pool,code,"owner"))?.status,"refunded")
})

test("failed checkout is resumable and a declined order cannot grant access or consume its invitation",async t=>{
  const {pool,state,orders}=await fixture(t)
  const code=await createOffer(pool,"admin",terms)
  await claimOffer(pool,code,"owner")
  const {id}=(await listOffers(pool))[0]!
  await actOnOffer(pool,"admin",id,"approve")
  state.timeout=true
  await assert.rejects(payOffer(pool,code,"owner"))
  state.timeout=false
  await payOffer(pool,code,"owner")
  assert.equal(orders.size,1)
  const [externalId,orderId]=[...orders][0]!
  state.key="rejected"
  await receiveBogEvent(pool,{externalId,orderId})
  assert.equal((await myOffer(pool,"owner"))?.status,"approved")
  state.key="created"
  await payOffer(pool,code,"owner")
  assert.equal(orders.size,2)
  await receiveBogEvent(pool,{externalId,orderId})
  assert.equal((await myOffer(pool,"owner"))?.status,"processing")
  assert.equal(await subscribed(pool,"owner"),false)
})

test("grant, competing claims, expiry, revocation and concurrent offers never bypass administrator review",async t=>{
  const {pool,orders}=await fixture(t)
  await assert.rejects(createOffer(pool,"other",terms))
  await assert.rejects(createOffer(pool,"admin",{...terms,amount:0.1}))
  const code=await createOffer(pool,"admin",{...terms,unit:"days",duration:13,amount:0})
  const {id}=(await listOffers(pool))[0]!
  const attempts=await Promise.allSettled(["owner","other"].map(user=>claimOffer(pool,code,user)))
  assert.equal(attempts.filter(a=>a.status==="fulfilled").length,1)
  const owner=attempts[0]!.status==="fulfilled"?"owner":"other"
  await actOnOffer(pool,"admin",id,"approve")
  const r=await getOffer(pool,code,owner)
  assert.equal(r?.status,"active")
  assert.equal(r!.endsAt!.getTime()-r!.startsAt!.getTime(),13*86400000)
  assert.equal(orders.size,0)
  await assert.rejects(actOnOffer(pool,"admin",id,"refund"))
  const second=await createOffer(pool,"admin",terms)
  await claimOffer(pool,second,owner)
  const s=(await getOffer(pool,second,owner))!
  await assert.rejects(actOnOffer(pool,"admin",s.id,"approve"))
  await actOnOffer(pool,"admin",s.id,"revoke")
  await assert.rejects(payOffer(pool,second,owner))
  await pool.query("UPDATE personal_offers SET starts_at=now()-interval '14 days',ends_at=now()-interval '1 day' WHERE id=$1",[id])
  assert.equal((await getOffer(pool,code,owner))?.status,"ended")
  assert.equal(await subscribed(pool,owner),false)
  const old=await createOffer(pool,"admin",terms)
  await pool.query("UPDATE personal_offers SET created_at=now()-interval '8 days',expires_at=now()-interval '1 day' WHERE code=$1",[old])
  await assert.rejects(claimOffer(pool,old,owner))
})
