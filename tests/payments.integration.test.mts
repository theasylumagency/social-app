import {test} from "node:test"
import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {socialDeliveryFixture} from "./social-delivery-fixture"
import {liveAccount,liveGateway,paymentHistory} from "../src/lib/billing/payments"
import {bankPlans,beginBankPlan} from "../src/lib/billing/plan-checkout"
import {sandboxStore,startPilot} from "../src/lib/billing/orders"
import {actOnOffer,receiveBogEvent} from "../src/lib/billing/offers"

test("verified full price, no sandbox fallback, immutable provider, account isolation and one receipt after switching",async t=>{
  const old={...process.env}
  t.after(()=>{process.env=old})
  Object.assign(process.env,{BILLING_MODE:"flitt-sandbox",UNDA_PAYMENT_MODE:"live",UNDA_PAYMENT_PROVIDER:"bog",
    UNDA_ACCESS_MODE:"closed-beta",UNDA_BETA_MEMBER_IDS:"owner,unverified",
    UNDA_ADMIN_EMAILS:"owner@example.test",BOG_CLIENT_ID:"fixture",BOG_CLIENT_SECRET:"fixture"})
  const {pool}=await socialDeliveryFixture(t)
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
    ('unverified','A','a@example.test',false),('other','B','b@example.test',true)`)
  await pool.query("INSERT INTO workspaces(id,owner_user_id) VALUES ('a','unverified'),('b','other')")
  assert.equal(await liveAccount(pool,"other"),null)
  assert.equal(await liveAccount(pool,"unverified"),null)
  const owner=(await liveAccount(pool,"owner"))!
  assert.equal(owner.divisor,1)
  const menu=async()=>bankPlans(pool,owner,1,Date.now())
  const q=(await menu())!.choices.find(c=>c.plan==="solo"&&c.period==="month")!
  assert.equal(q.amount,34900)
  let calls=0,refunds=0,status="completed"
  const orderId=randomUUID()
  let externalId=""
  t.mock.method(globalThis,"fetch",async(input:string,init:RequestInit)=>{
    const url=new URL(input)
    if(url.hostname==="oauth2.bog.ge")return Response.json({access_token:"fixture"})
    assert.equal(url.hostname,"api.bog.ge")
    if(url.pathname.endsWith("/orders")){
      const data=JSON.parse(String(init.body))
      assert.equal(data.purchase_units.total_amount,349)
      assert.equal(data.save_card,undefined)
      externalId=data.external_order_id
      calls++
      return Response.json({id:orderId,_links:{redirect:{href:"https://payment.bog.ge/?order_id="+orderId}}})
    }
    if(url.pathname.endsWith("/refund/"+orderId)){refunds++;return Response.json({key:"request_received"})}
    assert.ok(url.pathname.endsWith("/receipt/"+orderId))
    return Response.json({order_id:orderId,external_order_id:externalId,capture:"automatic",order_status:{key:status},
      purchase_units:{currency_code:"GEL",request_amount:349,transfer_amount:349,refund_amount:status==="refunded"?349:0}})
  })
  const form=new FormData()
  for(const [k,v] of Object.entries({actor:"owner",kind:"bank",plan:q.plan,period:q.period,extra:"0",amount:"34900",current:""}))form.set(k,v)
  const pay=()=>beginBankPlan(pool,"owner",form)
  const store=sandboxStore(pool)
  assert.equal(await store.begin("owner",q),null)
  assert.equal(await store.renewDue(owner.workspace),false)
  assert.equal(await startPilot(pool,"owner","solo","month"),false)
  assert.equal(await beginBankPlan(pool,"other",form),null)
  form.set("provider","bog")
  assert.equal(await pay(),null)
  form.delete("provider")
  form.set("amount","349")
  assert.equal(await pay(),null)
  form.set("amount","34900")
  process.env.UNDA_PAYMENT_MODE="test"
  assert.equal(await pay(),null)
  process.env.UNDA_PAYMENT_MODE="live"
  process.env.UNDA_PAYMENT_PROVIDER="missing"
  assert.equal(await pay(),null)
  assert.equal(calls,0)
  process.env.UNDA_PAYMENT_PROVIDER="bog"
  await Promise.all([pay(),pay()])
  assert.equal(calls,1)
  assert.equal((await paymentHistory(pool,"owner"))[0]?.state,"pending")
  assert.equal((await menu())!.active,null)
  process.env.UNDA_PAYMENT_PROVIDER="unconfigured"
  assert.equal(liveGateway(),null)
  assert.equal(await receiveBogEvent(pool,{orderId:randomUUID(),externalId}),false)
  await Promise.all([1,2].map(()=>receiveBogEvent(pool,{orderId,externalId})))
  const {rows:[p]}=await pool.query("SELECT provider,offer_id FROM offer_payments WHERE id=$1",[externalId])
  assert.equal(p.provider,"bog")
  const history=await paymentHistory(pool,"owner")
  assert.deepEqual(history.map(h=>[h.kind,h.amount,h.state]),[["plan",34900,"approved"]])
  assert.deepEqual(await paymentHistory(pool,"other"),[])
  assert.equal((await menu())!.active!.name,"Single")
  await actOnOffer(pool,"owner",p.offer_id,"refund")
  assert.equal(refunds,1)
  assert.equal((await paymentHistory(pool,"owner"))[0]?.state,"refund_pending")
  status="refunded"
  await receiveBogEvent(pool,{orderId,externalId})
  assert.equal((await paymentHistory(pool,"owner"))[0]?.state,"refunded")
  assert.equal((await menu())!.active,null)
  assert.equal((await pool.query("SELECT 1 FROM sandbox_checkouts")).rowCount,0)
})
