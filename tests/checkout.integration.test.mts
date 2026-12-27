import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import {readFile} from "node:fs/promises"
import test from "node:test"
import {Pool} from "pg"
import {editWorkspace,profiles} from "../src/lib/billing/workspace"
import {sandboxStore,selection,upgradeAmount} from "../src/lib/billing/orders"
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
    CREATE TABLE brands (id text primary key,workspace_id text,created_at timestamptz default now());
    INSERT INTO auth_user VALUES ('a'),('b')`)
  await pool.query(await readFile(new URL("../db/migrations/0020_authenticated_sandbox.sql",import.meta.url),"utf8"))
  await pool.query(await readFile(new URL("../db/migrations/0021_account_previews.sql",import.meta.url),"utf8"))
  await pool.query(await readFile(new URL("../db/migrations/0022_workspace_access.sql",import.meta.url),"utf8"))
  await pool.query(await readFile(new URL("../db/migrations/0023_flitt_test_merchant.sql",import.meta.url),"utf8"))
  await pool.query(await readFile(new URL("../db/migrations/0030_site_state.sql",import.meta.url),"utf8"))
  await pool.query(await readFile(new URL("../db/migrations/0037_personal_offers.sql",import.meta.url),"utf8"))
  const update=async(owner:string,fields:Record<string,string>)=>{
    const form=new FormData()
    for(const [k,v] of Object.entries(fields))form.set(k,v)
    return editWorkspace(pool,owner,form)
  }
  const add={action:"save",name:"River"}
  assert.equal(await update("a",add),null)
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
  assert.equal(await store.manage("b",id,"refund"),false)
  assert.equal(await store.manage("a",id,"renew"),true)
  assert.equal((await store.read("a"))?.demo_renew,true)
  assert.equal(await store.manage("a",id,"stop"),true)
  assert.equal((await store.draft("a")).notes,"draft")
  assert.equal(await store.manage("a",id,"refund"),true)
  assert.equal(await store.manage("a",id,"refund"),false)
  assert.equal(await store.save("a","","blocked"),false)
  await store.begin("a",choice)
  await store.notify(id)
  assert.equal(await store.manage("a",id,"refund"),false)
  assert.equal((await store.draft("a")).notes,"draft")

  const first=await store.begin("b",{plan:"solo",period:"month"})
  assert.ok(first)
  await store.notify(id)
  const m=(await store.account("b")).current!
  assert.equal(m.access_plan,"solo")
  const profile={...add,website:"almostanother.com"}
  const created=await Promise.all([update("b",profile),update("b",profile)])
  const brand=created.find(Boolean)!
  assert.ok(brand)
  assert.equal(created.filter(Boolean).length,1)
  assert.equal((await profiles(pool,"b"))[0]?.website,"https://almostanother.com")
  assert.equal(await update("b",{...add,id:brand,website:"javascript:alert(1)"}),null)
  assert.equal((await profiles(pool,"b"))[0]?.website,"https://almostanother.com")
  assert.equal(await update("b",{...add,id:brand,website:"www.almostanother.com/about"}),brand)
  assert.equal((await profiles(pool,"b"))[0]?.website,"https://www.almostanother.com/about")
  assert.equal(await update("a",{...add,id:brand}),null)
  assert.equal(await update("b",{action:"strategy",id:brand,body:"own goals"}),brand)
  const higher={plan:"studio",period:"month"}
  const expected={id:m.id,amount:upgradeAmount(m,higher)!}
  assert.equal(expected.amount,35000)
  assert.equal(await store.begin("b",higher,{...expected,amount:1}),null)
  state="created"
  await store.begin("b",higher,expected)
  assert.equal((await store.account("b")).current?.access_plan,"solo")
  assert.equal(await store.manage("b",m.id,"refund"),false)
  state="declined"
  await store.notify(id)
  assert.equal((await store.account("b")).current?.access_plan,"solo")
  await store.begin("b",higher,expected)
  state="approved"
  await Promise.all([store.notify(id),store.notify(id)])
  const upgraded=(await store.account("b")).current!
  assert.equal(upgraded.access_plan,"studio")
  assert.equal(upgraded.cycle_end.getTime(),m.cycle_end.getTime())
  const lower={plan:"solo",period:"year"}
  const second=await update("b",{...add,name:"Lake"})
  assert.ok(second)
  assert.equal(await store.manage("b",id,"schedule",lower),false)
  await pool.query("CREATE TABLE social_provider_account_bindings(brand_id text,binding_status text,connection_status text);CREATE TABLE social_connection_intents(brand_id text,consumed_at timestamptz,expires_at timestamptz)")
  assert.equal(await update("b",{action:"archive",id:second}),second)
  assert.equal(await store.manage("b",id,"schedule",lower),true)
  assert.equal(await update("b",add),null)
  assert.equal(await store.manage("b",id,"undo"),true)
  assert.equal((await store.account("b")).current?.next_plan,null)
  assert.equal(await store.manage("b",id,"schedule",lower),true)
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()-interval '1 second' WHERE id=$1",[id])
  const renewed=(await store.account("b")).current!
  assert.equal(renewed.access_plan,"solo")
  assert.equal(renewed.access_period,"year")
  assert.equal(renewed.next_plan,null)
  assert.equal((await profiles(pool,"b")).length,2)
  assert.equal(await store.manage("b",id,"stop"),true)
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()-interval '1 second' WHERE id=$1",[id])
  assert.equal((await store.account("b")).current,null)
  assert.equal(await update("b",{...add,id:brand}),null)
  assert.equal(await store.begin("b",lower,{id:"",amount:249000}),null) // stale price
  assert.equal(await store.begin("b",lower,{id:"",amount:349000})!==null,true)
  await store.notify(id)
  assert.equal(await store.manage("b",m.id,"refund"),false)
})
