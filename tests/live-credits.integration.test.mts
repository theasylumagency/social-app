import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test, { type TestContext } from "node:test"
import { Pool } from "pg"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { addVisualCredits, readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import { creditAction, readCreditPayments } from "../src/lib/billing/credit-payments"
import { paymentHistory } from "../src/lib/billing/payments"
import { creditReturn, receiveCreditEvent } from "../src/lib/billing/live-credits"

const noDb = { skip: !process.env.DATABASE_URL }
const form = (fields: Record<string,string>) => {
  const data = new FormData()
  for (const [k,v] of Object.entries(fields)) data.set(k,v)
  return data
}
const buy = () => ({ action:"buy", mode:"live", actor:"buyer", requestId:randomUUID(), amount:"400", quantity:"20" })
async function fixture(t: TestContext) {
  const old = { ...process.env }
  Object.assign(process.env, { BILLING_MODE:"flitt-sandbox", UNDA_PAYMENT_MODE:"live", UNDA_PAYMENT_PROVIDER:"bog",
    UNDA_ACCESS_MODE:"closed-beta", UNDA_BETA_MEMBER_IDS:"buyer",
    BOG_CLIENT_ID:"fixture", BOG_CLIENT_SECRET:"fixture" })
  t.after(() => { process.env = old })
  const db = new Pool({ connectionString: process.env.DATABASE_URL })
  const schema = "live_credits_" + randomUUID().replaceAll("-","")
  await db.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString:process.env.DATABASE_URL, options:"-c search_path=" + schema })
  t.after(async () => { await pool.end(); await db.query("DROP SCHEMA " + schema + " CASCADE"); await db.end() })
  const dir = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file,dir),"utf8"))
  }
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified")
    VALUES('buyer','test','buyer@example.test',true),('other','test','other@example.test',true)`)
  const access = await ensurePersonalWorkspace(pool,"buyer")
  await pool.query(`INSERT INTO personal_offers(id,code,created_by,approved_by,workspace_id,claimed_email,
    plan,amount,unit,duration,expires_at,status,starts_at,ends_at)
    VALUES($1,$2,'buyer','buyer',$3,'buyer@example.test','solo',100,'months',1,now()+interval '1 day',
      'active',now()-interval '1 minute',now()+interval '1 month')`,[randomUUID(),randomUUID(),access.workspaceId])
  const keys: string[] = []
  const bank = { status:"created", amount:4, fail:false, externalId:"", orderId:randomUUID() }
  const ids = () => ({ externalId:bank.externalId, orderId:bank.orderId })
  t.mock.method(globalThis,"fetch", async (url:string, init:RequestInit) => {
    const u = new URL(url)
    if (u.hostname==="oauth2.bog.ge") return Response.json({access_token:"test"})
    assert.equal(u.hostname, "api.bog.ge")
    if (u.pathname.endsWith("/orders")) {
      const order = JSON.parse(String(init.body))
      assert.equal(order.purchase_units.total_amount, 4)
      assert.equal(order.purchase_units.currency, "GEL")
      assert.equal(order.save_card, undefined)
      assert.equal(order.payment_method[0], "card")
      assert.equal((await pool.query("SELECT 1 FROM live_credit_orders WHERE id=$1 AND state='pending'",
        [order.external_order_id])).rowCount,1,"durable intent before contacting the bank")
      bank.externalId = order.external_order_id
      keys.push(new Headers(init.headers).get("Idempotency-Key")!)
      if (bank.fail) throw Error("uncertain response")
      return Response.json({id:bank.orderId,_links:{redirect:{href:"https://payment.bog.ge/?order_id="+bank.orderId}}})
    }
    assert.equal(u.pathname.split("/").at(-1),bank.orderId)
    return Response.json({ order_id:bank.orderId,external_order_id:bank.externalId,capture:"automatic",
      order_status:{key:bank.status},purchase_units:{currency_code:"GEL",request_amount:bank.amount,
        transfer_amount:bank.status==="rejected"?0:bank.amount,
        refund_amount:bank.status==="refunded"?bank.amount:bank.status==="refunded_partially"?1:0} })
  })
  return { pool,access,keys,bank,ids,
    act:(fields:Record<string,string>)=>creditAction(pool,access,form(fields)),
    wallet:()=>readVisualWallet(pool,access),
    view:(force=false)=>readCreditPayments(pool,access,force),
    event:()=>receiveCreditEvent(pool,ids()),
  }
}

test("one-time purchase: paid verified workspace, fresh receipt, atomic grant and full reversal", noDb, async t => {
  const { pool,access,keys,bank,ids,act,wallet,view,event } = await fixture(t)
  const before = await view()
  assert.ok(before.live && before.ready && !before.canSave && !before.settings.enabled)
  const order = buy()
  for (const bad of [{ amount:"20" },{ quantity:"1" },{ mode:"" },{ save:"yes" },{ actor:"other" },{ action:"settings" }]) {
    assert.ok("status" in await act({ ...order, ...bad }))
  }
  const duplicate = form(order)
  duplicate.append("quantity","20")
  assert.deepEqual(await creditAction(pool,access,duplicate),{status:"invalid"})
  assert.deepEqual(await act({ action:"buy", quantity:"20", amount:"400", requestId:randomUUID() }),{status:"unavailable"})
  await pool.query(`UPDATE auth_user SET "emailVerified"=false WHERE id='buyer'`)
  assert.deepEqual(await act(order),{status:"unavailable"})
  await pool.query(`UPDATE auth_user SET "emailVerified"=true WHERE id='buyer'`)
  await pool.query("UPDATE personal_offers SET amount=0")
  assert.deepEqual(await act(order),{status:"unavailable"})
  await pool.query("UPDATE personal_offers SET amount=100")
  assert.equal(keys.length,0)
  const sent = await Promise.all([act(order),act(order),act(buy())])
  assert.equal(sent.filter(r=>"url" in r).length,1)
  assert.equal(keys.length,1)
  assert.equal((await view()).orders[0]!.resume,true)
  assert.equal(await creditReturn(pool,"other",bank.externalId),null)
  assert.equal(await receiveCreditEvent(pool,{...ids(),orderId:randomUUID()}),404)
  assert.equal(await receiveCreditEvent(pool,ids(),"another"),404)
  assert.equal(await receiveCreditEvent(pool,{...ids(),externalId:randomUUID()}),null)
  assert.equal((await wallet()).purchasedCredits,0)
  bank.status="completed"
  bank.amount=5
  await assert.rejects(event())
  assert.equal((await wallet()).purchasedCredits,0)
  bank.amount=4
  await Promise.all([event(),event(),creditReturn(pool,"buyer",bank.externalId)])
  assert.equal((await wallet()).purchasedCredits,20)
  assert.deepEqual(await act(order),{status:"result"})
  assert.equal((await view()).orders[0]!.state,"approved")
  const history = await paymentHistory(pool,"buyer")
  assert.equal(history.length,1)
  assert.equal(history[0]!.kind,"credits")
  assert.equal(history[0]!.amount,400)
  assert.equal(history[0]!.quantity,20)
  assert.equal((await paymentHistory(pool,"other")).length,0)
  assert.equal((await pool.query("SELECT 1 FROM sandbox_credit_orders")).rowCount,0)
  await addVisualCredits(pool,access,{reason:"credit_purchase",grantKey:"sandbox:legacy",delta:7})
  assert.equal((await wallet()).purchasedCredits,20,"sandbox credits remain separate")
  bank.status="refunded"
  await Promise.all([event(),event()])
  assert.equal((await wallet()).purchasedCredits,0)
  assert.equal((await wallet()).includedCredits,300)
  assert.equal((await view()).orders[0]!.state,"refunded")
  assert.equal((await pool.query("SELECT 1 FROM visual_credit_ledger WHERE fund='purchase'")).rowCount,2)
})

test("uncertain credit checkout retries one key, settles after plan expiry and provider switch", noDb, async t => {
  const { pool,keys,bank,act,wallet,event,view } = await fixture(t)
  bank.fail=true
  await assert.rejects(act(buy()))
  const resume = {mode:"live",actor:"buyer",action:"resume",id:bank.externalId}
  assert.deepEqual(await act(resume),{status:"pending"})
  assert.deepEqual(await act({...resume,actor:"other"}),{status:"unavailable"})
  await pool.query("UPDATE live_credit_orders SET claimed_at=now()-interval '1 minute'")
  bank.fail=false
  assert.ok("url" in await act(resume))
  assert.equal(keys.length,2)
  assert.equal(keys[0],keys[1])
  await pool.query("UPDATE personal_offers SET ends_at=now()-interval '1 second'")
  process.env.UNDA_PAYMENT_PROVIDER="unsupported"
  bank.status="completed"
  assert.equal(await event(),200)
  assert.equal((await wallet()).purchasedCredits,20)
  assert.equal((await view()).ready,false)
  assert.deepEqual(await act(buy()),{status:"unavailable"})
})

test("decline, partial refund and insufficient purchased balance cannot consume monthly credits", noDb, async t => {
  const { pool,access,bank,act,wallet,event,view } = await fixture(t)
  assert.ok("url" in await act(buy()))
  bank.status="rejected"
  assert.equal((await view(true)).orders[0]!.state,"declined")
  assert.equal((await wallet()).purchasedCredits,0)
  bank.orderId=randomUUID()
  assert.ok("url" in await act(buy()))
  bank.status="completed"
  await event()
  await addVisualCredits(pool,access,{reason:"manual_adjustment",grantKey:"used",delta:-10})
  bank.status="refunded_partially"
  await event()
  assert.equal((await view()).orders[0]!.state,"review")
  bank.status="refunded"
  await event()
  assert.equal((await view()).orders[0]!.state,"review")
  assert.equal((await wallet()).purchasedCredits,10)
  assert.equal((await wallet()).includedCredits,300)
  await addVisualCredits(pool,access,{reason:"credit_purchase",grantKey:"newer",delta:20})
  await event()
  assert.equal((await wallet()).purchasedCredits,30,"a late refund replay cannot debit a later purchase")
})
