import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import { brandLimit, sandboxStore } from "../src/lib/billing/orders"
import { receiveBogEvent } from "../src/lib/billing/offers"
import { bankPlans, beginBankPlan, liveAccount } from "../src/lib/billing/plan-checkout"

function buy(extra=1,amount=899,current="",actor="mgr"){
  const data=new FormData()
  for (const [key,value] of Object.entries({kind:"bank",actor,plan:"studio",period:"month",extra,amount,current})) {
    data.set(key,String(value))
  }
  return data
}

test("one discounted account, exact amount, one settlement, full seats and credits, term-preserving upgrade",
  {skip: !process.env.DATABASE_URL},async t=>{
  const old={...process.env}
  Object.assign(process.env,{UNDA_PAYMENT_MODE:"live",BOG_CLIENT_ID:"fixture",BOG_CLIENT_SECRET:"fixture",BILLING_MODE:"flitt-sandbox",
    AUTH_EMAIL_MODE:"disabled",SMTP_HOST:"",SMTP_FROM:"",RESEND_API_KEY:"",UNDA_VISUAL_PILOT_EMAILS:""})
  t.after(()=>{process.env=old})
  let requests=0, price=8.99, amount=8.99, status="completed"
  let ids={externalId:"",orderId:""}
  t.mock.method(globalThis,"fetch",async(url:string,opt:RequestInit)=>{
    const uri=new URL(url)
    if(uri.hostname==="oauth2.bog.ge")return Response.json({access_token:"fixture"})
    assert.equal(uri.hostname,"api.bog.ge")
    if(uri.pathname.endsWith("/orders")){
      const order=JSON.parse(String(opt.body))
      assert.equal(order.purchase_units.total_amount,price)
      assert.equal(order.purchase_units.basket[0].unit_price,price)
      assert.equal(order.purchase_units.currency,"GEL")
      assert.equal(order.save_card,undefined)
      requests++
      ids={externalId:order.external_order_id,orderId:randomUUID()}
      return Response.json({id:ids.orderId,_links:{redirect:{href:"https://payment.bog.ge/?order_id="+ids.orderId}}})
    }
    assert.equal(uri.pathname.split("/").at(-1),ids.orderId)
    return Response.json({order_id:ids.orderId,external_order_id:ids.externalId,capture:"automatic",order_status:{key:status},
      purchase_units:{currency_code:"GEL",request_amount:price,transfer_amount:amount,refund_amount:0}})
  })
  const db=new Pool({connectionString:process.env.DATABASE_URL})
  const schema="plans_"+randomUUID().replaceAll("-","")
  await db.query("CREATE SCHEMA "+schema)
  const pool=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{await pool.end();await db.query("DROP SCHEMA "+schema+" CASCADE");await db.end()})
  const dir=new URL("../db/migrations/",import.meta.url)
  for(const file of (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort()){
    await pool.query(await readFile(new URL(file,dir),"utf8"))
  }
  for(const id of ["mgr","other"]){
    await pool.query('INSERT INTO auth_user(id,name,email,"emailVerified") VALUES($1,$1,$2,true)',[id,id+"@example.test"])
  }
  const owner=await ensurePersonalWorkspace(pool,"mgr")
  await ensurePersonalWorkspace(pool,"other")
  assert.equal((await liveAccount(pool,"mgr"))?.divisor,1)
  await pool.query("INSERT INTO bog_plan_access(owner_id,workspace_id) VALUES('mgr',$1)",[owner.workspaceId])
  assert.equal((await liveAccount(pool,"other"))?.divisor,1)
  const menu=async()=>bankPlans(pool,(await liveAccount(pool,"mgr"))!,1,Date.now())
  const options=(await menu())!.choices
  assert.equal(options.length,18)
  for(const q of options)assert.equal(q.amount*100,q.full)
  assert.equal(await beginBankPlan(pool,"other",buy(1,899,"","other")),null)
  assert.equal(await beginBankPlan(pool,"mgr",buy(1,89900)),null)
  assert.equal(await beginBankPlan(pool,"mgr",buy(2,899)),null)
  const forged=buy()
  forged.set("divisor","100")
  assert.equal(await beginBankPlan(pool,"mgr",forged),null)
  await pool.query("UPDATE bog_plan_access SET divisor=1")
  assert.equal(await beginBankPlan(pool,"mgr",buy()),null)
  await pool.query("UPDATE bog_plan_access SET divisor=100")
  assert.equal(requests,0)
  const urls=await Promise.all([beginBankPlan(pool,"mgr",buy()),beginBankPlan(pool,"mgr",buy())])
  assert.equal(urls.filter(u=>u?.startsWith("https://payment.bog.ge/")).length,1)
  assert.equal(requests,1)
  assert.equal((await menu())!.pending!.amount,899)
  amount=899
  await assert.rejects(receiveBogEvent(pool,ids))
  assert.equal((await menu())!.active,null)
  amount=8.99
  await Promise.all([receiveBogEvent(pool,ids),receiveBogEvent(pool,ids)])
  const current=async()=>(await sandboxStore(pool).account("mgr")).current!
  const four=await current()
  assert.equal(brandLimit(four),4)
  assert.equal((await readVisualWallet(pool,owner)).includedCredits,800)
  const upgrade=(await menu())!.choices.find(q=>q.seats===5)!
  assert.equal(upgrade.amount,200)
  price=2
  amount=0
  status="rejected"
  const add=()=>beginBankPlan(pool,"mgr",buy(2,200,upgrade.current))
  assert.ok(await add())
  await receiveBogEvent(pool,ids)
  assert.equal(brandLimit(await current()),4)
  assert.ok(await add())
  status="completed"
  amount=2
  await receiveBogEvent(pool,ids)
  const five=await current()
  assert.equal(brandLimit(five),5)
  assert.deepEqual(five.cycle_end,four.cycle_end)
  const wallet=await readVisualWallet(pool,owner)
  assert.equal(wallet.includedCredits,1000)
  assert.deepEqual(wallet.history.map(x=>x.delta).sort((a,b)=>a-b),[200,800])
  assert.equal(await add(),null)
  assert.equal(requests,3)
  assert.equal((await pool.query("SELECT 1 FROM sandbox_checkouts")).rowCount,0)
})
