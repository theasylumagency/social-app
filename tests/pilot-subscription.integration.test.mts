import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir,readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import { isPilotUser, renewPilots, sandboxStore, startPilot } from "../src/lib/billing/orders"

test("local pilot requires explicit verified opt-in, never overlaps checkout, and renews without a gateway or token",
  { skip: !process.env.DATABASE_URL }, async t => {
  const admin = new Pool({connectionString:process.env.DATABASE_URL})
  const schema = "subscription_pilot_" + randomUUID().replaceAll("-","")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({connectionString:process.env.DATABASE_URL, options:"-c search_path="+schema})
  t.after(async () => { await pool.end(); await admin.query("DROP SCHEMA "+schema+" CASCADE"); await admin.end() })
  const dir = new URL("../db/migrations/",import.meta.url)
  for (const f of (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort()) await pool.query(await readFile(new URL(f,dir),"utf8"))
  for(const k of ["BILLING_MODE","UNDA_ADMIN_EMAILS","UNDA_VISUAL_PILOT_EMAILS"]){
    const old=process.env[k]
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old})
  }
  process.env.UNDA_ADMIN_EMAILS=" Admin@example.test "
  process.env.UNDA_VISUAL_PILOT_EMAILS="pilot@example.test, UNVERIFIED@example.test,other@example.test"
  const account = async (id:string) => {
    await pool.query('INSERT INTO auth_user(id,name,email,"emailVerified") VALUES($1,$1,$2,$3)', [id,id+"@example.test",id!=="unverified"])
    return ensurePersonalWorkspace(pool,id)
  }
  const owner=await account("pilot"), other=await account("other")
  await account("admin")
  await account("unknown")
  await account("unverified")
  let calls=0
  const blocked=async ():Promise<never>=>{calls++;throw Error("no provider calls")}
  const store=sandboxStore(pool,{checkout:blocked,status:blocked,recur:blocked,reverse:blocked})
  const start=(user="pilot")=>startPilot(pool,user,"studio","month")
  process.env.BILLING_MODE="live"
  assert.equal(isPilotUser("admin@example.test"),false)
  assert.equal(await start(),false)
  process.env.BILLING_MODE="flitt-sandbox"
  assert.equal(isPilotUser("admin@example.test"),true)
  assert.equal(isPilotUser("OTHER@example.test"),true)
  assert.equal(isPilotUser("unknown@example.test"),false)
  assert.equal(await start("unverified"),false)
  assert.equal(await start("unknown"),false)
  assert.equal(await startPilot(pool,"pilot","no","month"),false)
  assert.equal(await startPilot(pool,"pilot","solo","bad"),false)
  const id=other.workspaceId
  await pool.query(`INSERT INTO sandbox_checkouts (id,workspace_id,plan,period,amount,state) VALUES('pending',$1,'solo','month',24900,'created')`,[id])
  assert.equal(await start("other"),false)
  await pool.query(`UPDATE sandbox_checkouts SET state='approved',checked_at=now(),cycle_start=now(),cycle_end=now()+interval '1 day',
    access_plan=plan,access_period=period WHERE id='pending'`)
  assert.equal(await start("other"),false)
  await pool.query("UPDATE sandbox_checkouts SET demo_expired_at=now() WHERE id='pending'")
  await pool.query(`INSERT INTO personal_offers (id,code,created_by,workspace_id,plan,unit,duration,amount,status,expires_at)
    VALUES(gen_random_uuid(),gen_random_uuid(),'admin',$1,'solo','months',1,24900,'processing',now()+interval '1 day')`,[id])
  assert.equal(await start("other"),false)
  await pool.query(`UPDATE personal_offers SET status='active',approved_by='admin',starts_at=now(),ends_at=now()+interval '1 day'`)
  assert.equal(await start("other"),false)
  assert.equal((await Promise.all(Array.from({length:6},()=>start()))).filter(Boolean).length,1)
  const m=(await store.account("pilot",true)).current!
  assert.ok(m.id.startsWith("pilot-"))
  assert.equal(m.merchant_id,"pilot")
  assert.equal(m.amount,69900)
  assert.equal(m.demo_renew,false)
  assert.equal(m.save_card,false)
  assert.equal(m.token_box,null)
  assert.equal((await readVisualWallet(pool,owner)).availableCredits,600)
  await assert.rejects(pool.query("UPDATE sandbox_checkouts SET token_box='x' WHERE id=$1",[m.id]),/check constraint/i)
  assert.equal(await store.begin("pilot",{plan:"agency",period:"month"},{id:m.id,amount:140000}),null)
  assert.equal(await store.manage("admin",m.id,"stop"),false)
  assert.equal(await store.manage("pilot",m.id,"renew"),true)
  assert.equal(await store.manage("pilot",m.id,"stop"),true)
  assert.equal(await store.manage("pilot",m.id,"schedule",{plan:"agency",period:"year"}),true)
  assert.equal((await store.account("pilot")).current?.next_plan,"agency")
  assert.equal(await store.manage("pilot",m.id,"undo"),true)
  assert.equal((await store.account("pilot")).current?.demo_renew,false)
  assert.equal(await store.manage("pilot",m.id,"schedule",{plan:"solo",period:"year"}),true)
  await pool.query(`UPDATE sandbox_checkouts SET cycle_start=now()-interval '31 days',cycle_end=now()-interval '5 minutes' WHERE id=$1`,[m.id])
  delete process.env.UNDA_VISUAL_PILOT_EMAILS
  await Promise.all([renewPilots(pool),renewPilots(pool)])
  const renewed=(await store.account("pilot")).current!
  assert.equal(renewed.access_plan,"solo")
  assert.equal(renewed.access_period,"year")
  assert.equal(renewed.demo_renew,true)
  assert.equal((await readVisualWallet(pool,owner)).availableCredits,300)
  assert.equal(await startPilot(pool,"admin","agency","year",true),true)
  const first=(await store.first("admin"))!
  assert.equal(first.demo_renew,true)
  assert.equal(await store.manage("admin",first.id,"refund"),true)
  assert.ok((await store.first("admin"))!.demo_refund_at)
  assert.equal((await store.account("admin")).current,null)
  assert.equal((await pool.query("SELECT count(*)::int n FROM workspace_subscriptions")).rows[0].n,0)
  assert.equal(calls,0)
})
