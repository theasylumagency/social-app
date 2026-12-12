import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {readFile} from "node:fs/promises"
import test from "node:test"
import {Pool} from "pg"
import {sandboxStore,selection} from "../src/lib/billing/orders"
import {verify,sign,checkedUrl} from "../src/lib/billing/flitt.mjs"
import {SUBSCRIPTION_PLANS} from "../src/application/subscriptions/policy"

test("test checkout accepts only catalog prices, matching verified status and Flitt URLs",()=>{
  for(const [plan,prices] of Object.entries(SUBSCRIPTION_PLANS)){
    assert.equal(selection(plan,"month")?.amount,prices.monthlyPriceGel*100)
    assert.equal(selection(plan,"year")?.amount,prices.annualPriceGel*100)
  }
  assert.equal(selection("custom","month"),null)
  assert.equal(selection("solo","invalid"),null)
  assert.throws(()=>checkedUrl("https://pay.flitt.com.example/merchants/x?token=demo"))
  const payment={merchant_id:1549901,order_id:"i",payment_id:1,response_status:"success",amount:24900,currency:"GEL",order_status:"approved"}
  const order={id:"i",pid:"1",amount:24900}
  assert.equal(verify({...payment,signature:sign(payment)},order),"approved")
  assert.throws(()=>verify({...payment,signature:"invalid"},order))
  for(const changed of [{amount:1},{payment_id:2},{merchant_id:0},{order_id:"other"},{currency:"USD"}]){
    const data={...payment,...changed}
    assert.throws(()=>verify({...data,signature:sign(data)},order))
  }
})

test("status, idempotency, signed-in ownership, private drafts and no paid entitlement",{skip:!process.env.DATABASE_URL},async t=>{
  const admin = new Pool({connectionString:process.env.DATABASE_URL})
  const schema="payment_test_"+randomUUID().replaceAll("-","")
  await admin.query('CREATE SCHEMA "' + schema + '"')
  const pool=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await admin.query('DROP SCHEMA "'+schema+'" CASCADE');await admin.end()})
  await pool.query(`CREATE TABLE auth_user (id text primary key);
    CREATE TABLE workspaces (id text primary key, owner_user_id text unique references auth_user(id));
    INSERT INTO auth_user VALUES ('a'),('b')`)
  await pool.query(await readFile(new URL("../db/migrations/0020_authenticated_sandbox.sql",import.meta.url),"utf8"))
  await pool.query(await readFile(new URL("../db/migrations/0021_account_previews.sql",import.meta.url),"utf8"))
  let count=0,state="created",id=""
  const store=sandboxStore(pool,{
    checkout:async (key:string)=>{count++;id=key;return {url:"https://pay.flitt.com/merchants/test?token="+key,pid:"2"}},
    status:async()=>state,
  })
  const choice={plan:"studio",period:"year"}
  assert.equal(await store.save("a","","blocked"),false)
  const opens=await Promise.all([store.begin("a",choice),store.begin("a",choice)])
  assert.equal(count,1)
  assert.equal(opens[0],opens[1])
  state="processing"
  assert.equal(await store.begin("a",choice),null)
  assert.equal(count,1)
  state="declined"
  await store.begin("a",choice)
  assert.equal(count,2)
  state="approved"
  await store.notify(id)
  assert.equal((await store.read("a"))?.state,"approved")
  assert.equal(await store.read("b"),null)
  assert.equal(await store.begin("a",choice),null)
  assert.equal(count,2)
  assert.equal(await store.save("a","https://example.com","draft"),true)
  assert.equal(await store.save("b","","blocked"),false)
  assert.equal((await store.draft("a")).notes,"draft")
  assert.equal((await store.draft("b")).notes,"")
  assert.equal(await store.simulate("b",id,"refund"),false)
  assert.equal(await store.simulate("a",id,"renew"),true)
  assert.equal((await store.read("a"))?.demo_renew,true)
  assert.equal(await store.simulate("a",id,"stop"),true)
  assert.equal((await store.draft("a")).notes,"draft")
  assert.equal(await store.simulate("a",id,"refund"),true)
  assert.equal(await store.simulate("a",id,"refund"),false)
  assert.equal(await store.save("a","","blocked"),false)
  await store.begin("a",choice)
  await store.notify(id)
  assert.equal(await store.simulate("a",id,"refund"),false)
  assert.equal((await store.draft("a")).notes,"draft")
})
