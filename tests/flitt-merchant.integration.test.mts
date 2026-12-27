import assert from "node:assert/strict"
import {randomUUID,randomBytes} from "node:crypto"
import {readdir,readFile} from "node:fs/promises"
import test from "node:test"
import {Pool} from "pg"
import * as gateway from "../src/lib/billing/flitt.mjs"
import {changeQuote,sandboxStore,type Membership} from "../src/lib/billing/orders"
import {readVisualWallet} from "../src/infrastructure/postgres/visual-credit-store"
import {receive} from "../src/lib/billing/events"
const mid="9000097"
process.env.FLITT_TEST_ID=mid
process.env.BILLING_MODE="flitt-sandbox"
process.env.FLITT_TEST_KEY=randomBytes(22).toString("hex")
process.env.FLITT_VAULT_KEY=randomBytes(32).toString("hex")
function signed<T extends object>(fields:T){return {...fields,signature:gateway.sign(fields,mid)}}
function provider(t:import("node:test").TestContext){
  const orders=new Map<string,Record<string,string|number>>(), requests:{url:string;r:Record<string,string|number>}[]=[]
  let live=false
  t.mock.method(globalThis,"fetch",async (url:string,options:{body:string})=>{
    assert.ok(url.startsWith("https://pay.flitt.com/api/"))
    const {request:r}=JSON.parse(options.body)
    requests.push({url,r})
    assert.equal(r.merchant_id,Number(mid))
    assert.equal(r.signature,gateway.sign(r,mid))
    const order=orders.get(r.order_id)
    const send=(response:object)=>Response.json({response:signed({...response, response_status:"success"})})
    if(url.endsWith("/checkout/url")||url.endsWith("/recurring")){
      const p={order_id:r.order_id,amount:String(r.amount),currency:"GEL",merchant_id:Number(mid),payment_id:orders.size+1,
        order_status:r.rectoken?"approved":"created",reversal_amount:"0",additional_info:JSON.stringify({is_test:!live})}
      orders.set(r.order_id,p)
      return send(r.rectoken?p:{payment_id:p.payment_id,checkout_url:"https://pay.flitt.com/merchants/x?token="+randomUUID()})
    }
    assert.ok(order)
    if(url.endsWith("/reverse/order_id")){
      assert.equal(r.reverse_id,'r-'+order.order_id)
      Object.assign(order,{order_status:'reversed',reversal_amount:r.amount})
      return send({order_id:r.order_id,merchant_id:r.merchant_id,reverse_status:'approved',reverse_id:r.reverse_id})
    }
    assert.ok(url.endsWith("/status/order_id"))
    return send(order)
  })
  return {orders,requests,goLive:()=>{live=true}}
}
test("a signed LIVE or ambiguous response cannot expose checkout, renew, or activate",async t=>{
  const api=provider(t)
  api.goLive()
  await assert.rejects(gateway.testModeProbe(),/test mode/)
  const data={merchant_id:mid,order_id:"test",amount:"100",currency:"GEL",order_status:"approved",payment_id:1,response_status:"success"}
  const row={merchant_id:mid,id:"test",amount:100}
  assert.throws(()=>gateway.verify(signed(data),row),/test mode/)
  assert.throws(()=>gateway.verify(signed({...data,additional_info:'{"is_test":false}',response_signature_string:'masked diagnostic'}),row))
  assert.throws(()=>gateway.verify({...signed(data),signature:gateway.sign(data)},row),/signature/)
  process.env.BILLING_MODE="live"
  try{await assert.rejects(gateway.testModeProbe(),/configuration/)}finally{process.env.BILLING_MODE="flitt-sandbox"}
  assert.equal(api.requests.filter(x=>x.url.endsWith("/recurring")).length,0)
})
async function isolated(t:import("node:test").TestContext){
  const db=new Pool({connectionString:process.env.DATABASE_URL})
  const schema="flitt_test_"+randomUUID().replaceAll("-","")
  await db.query("CREATE SCHEMA "+schema)
  const pool=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await db.query("DROP SCHEMA "+schema+" CASCADE");await db.end()})
  const dir=new URL("../db/migrations/",import.meta.url)
  for(const file of (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort()){
    await pool.query(await readFile(new URL(file,dir),"utf8"))
  }
  for(const id of ["a","b","c"]){
    await pool.query('INSERT INTO auth_user(id,name,email,"emailVerified") VALUES($1,$1,$2,true)',[id,id+"@example.test"])
  }
  return pool
}
test("merchant switch, signed callbacks, consent, disputes, renewal race and refund", {skip:!process.env.DATABASE_URL},async t=>{
  const {requests,orders}=provider(t)
  const pool=await isolated(t)
  const store=sandboxStore(pool)
  const pay=async(owner:string,save:boolean)=>{
    const url=await store.begin(owner,{plan:"solo",period:"month"},{id:"",amount:34900,save})
    assert.ok(url)
    const order=(await store.account(owner)).pending!
    assert.equal(order.merchant_id,mid)
    const req=requests.find(x=>x.r.order_id===order.id)!.r
    assert.equal(req.required_rectoken,save?"Y":undefined)
    assert.equal(req.server_callback_url,gateway.links.callback)
    assert.equal(req.response_url,"https://app.unda.pro/payment/result")
    const remote=orders.get(order.id)
    assert.ok(remote)
    remote.order_status="approved"
    remote.rectoken="a-test-only-mocked-recurring-token"
    const event=signed({...remote,response_status:"success"})
    const post=(data:object,kind:"subscription"|"chargeback"|"callback"="callback")=>receive(pool,new Request(gateway.links[kind],{method:"POST",body:JSON.stringify(data),headers:{"content-type":"application/json"}}),kind)
    assert.equal((await post({...event,amount:100})).status,403)
    assert.equal((await post(signed({...remote,currency:"EUR"}))).status,409)
    assert.equal((await post(event)).status,200)
    assert.equal((await post(event)).status,200)
    const active=(await store.account(owner)).current!
    assert.equal(active.demo_renew,save)
    assert.equal(!!active.token_box,save)
    assert.notEqual(active.token_box,remote.rectoken)
    assert.equal((await post(event,"chargeback")).status,200)
    assert.equal((await store.account(owner)).current?.id,order.id)
    assert.equal((await pool.query("SELECT count(*)::int n FROM flitt_test_events WHERE order_id=$1",[order.id])).rows[0].n,2)
    return active
  }
  const a=await pay("a",false)
  assert.equal(await store.manage("a",a.id,"renew"),false)
  assert.equal(await store.manage("b",a.id,"refund"),false)
  assert.equal(await store.manage("a",a.id,"refund"),true)
  assert.ok((await store.account("a")).current)
  await Promise.all([store.reconcileRefund(a.workspace_id),store.reconcileRefund(a.workspace_id)])
  assert.equal((await store.account("a")).current,null)
  assert.equal(requests.filter(r=>r.url.endsWith("/reverse/order_id")).length,1)
  assert.equal(await store.manage("a",a.id,"refund"),false)
  // Token issuance alone is insufficient. A verified QA cycle unlocks consent.
  assert.equal(await store.renewalReady(),false)
  const before=requests.length
  assert.equal(await store.begin("b",{plan:"solo",period:"month"},{id:"",amount:34900,save:true}),null)
  assert.equal(requests.length,before)
  const qa="unda-qa-"+randomUUID()
  await pool.query(`INSERT INTO flitt_test_checks(id,merchant_id,amount,scenario,receipt,callback_seen,batch_id)
    VALUES ($1,$2,100,'rebill','reversed',true,$3)`,[qa,mid,randomUUID()])
  assert.equal(await store.renewalReady(),false)
  await pool.query(`INSERT INTO flitt_test_events(event_digest,category,merchant_id,order_id,event_status,processed_at)
    VALUES ('test','subscription',$1,$2,'approved',now())`,[mid,qa])
  assert.equal(await store.renewalReady(),true)
  const b=await pay("b",true)
  assert.equal(await store.manage("b",b.id,"stop"),true)
  assert.equal(await store.manage("b",b.id,"renew"),true)
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()-interval '1 second' WHERE id=$1",[b.id])
  assert.equal((await store.account("b")).current,null)
  await Promise.all([store.renewDue(b.workspace_id),store.renewDue(b.workspace_id)])
  const after=(await store.account("b")).current!
  assert.equal(after.renewal_of,b.id)
  assert.equal(after.demo_renew,true)
  const recurring=requests.filter(x=>x.url.endsWith("/recurring"))
  assert.equal(recurring.length,1)
  assert.equal(recurring[0]!.r.server_callback_url,gateway.links.subscription)
  assert.equal(recurring[0]!.r.rectoken,"a-test-only-mocked-recurring-token")
  const c=await pay("c",true)
  await store.manage("c",c.id,"stop")
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()-interval '1 second' WHERE id=$1",[c.id])
  assert.equal(await store.renewDue(c.workspace_id),false)
  assert.equal((await store.account("c")).current,null)
})

test("Mock Flitt Manager extended online with explicit renewal, reduction and next bill", {skip:!process.env.DATABASE_URL},async t=>{
  const {orders,requests}=provider(t)
  const pool=await isolated(t)
  const qa="unda-qa-"+randomUUID()
  await pool.query(`INSERT INTO flitt_test_checks(id,merchant_id,amount,scenario,receipt,callback_seen,batch_id)
    VALUES ($1,$2,100,'rebill','reversed',true,$3)`,[qa,mid,randomUUID()])
  await pool.query(`INSERT INTO flitt_test_events(event_digest,category,merchant_id,order_id,event_status,processed_at)
    VALUES ('test','subscription',$1,$2,'approved',now())`,[mid,qa])
  const store=sandboxStore(pool)
  async function pay(extra:number,previous:Membership|null=null){
    const plan={plan:"studio",period:"month",extra}
    const amount=previous ? changeQuote(previous,plan)!.amount : 69900+extra*20000
    const url=await store.begin("a",plan,{id:previous?.id??"",amount,save:true})
    assert.ok(url)
    const order=(await store.account("a")).pending!
    assert.equal(order.amount,amount)
    const remote=orders.get(order.id)
    assert.ok(remote)
    remote.order_status="approved"
    remote.rectoken="a-test-only-mocked-recurring-token"
    await store.notify(order.id)
    const current=(await store.account("a")).current!
    assert.equal(current.manager_extra,extra)
    assert.equal(current.demo_renew,true)
    return current
  }
  const m=await pay(1)
  await pool.query("UPDATE sandbox_checkouts SET cycle_start=now()-interval '15 days 5 hours',cycle_end=now()+interval '14 days 19 hours' WHERE id=$1",[m.id])
  const owner={userId:"a",workspaceId:m.workspace_id}
  const lower=(await store.account("a")).current!
  assert.equal((await readVisualWallet(pool,owner)).availableCredits,800)
  const higher=await pay(6,lower)
  assert.equal(higher.amount,50000)
  assert.equal((await readVisualWallet(pool,owner)).availableCredits,1800)
  const reduce={plan:"studio",period:"month",extra:4,previous:6,end:higher.cycle_end.toISOString()}
  assert.ok(await store.manage("a",higher.id,"reduce",reduce))
  assert.equal((await readVisualWallet(pool,owner)).availableCredits,1800)
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()-interval '1 second' WHERE id=$1",[higher.id])
  assert.ok(await store.renewDue(m.workspace_id))
  const renewal=(await store.account("a")).current!
  assert.equal(renewal.manager_extra,4)
  assert.equal(renewal.amount,149900)
  assert.equal((await readVisualWallet(pool,owner)).availableCredits,1400)
  assert.equal(requests.filter(r=>r.url.endsWith("/recurring")).length,1)
})
