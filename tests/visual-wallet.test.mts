import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { creditMonth } from "../src/application/visuals/credit-period"
import { readVisualPolicy } from "../src/application/visuals/policy"
import { parseVisualInput } from "../src/application/visuals/input"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { addVisualCredits, readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import { createPendingVisualGeneration, claimVisualGeneration, markVisualGenerationFailed, markVisualGenerationSucceeded } from "../src/infrastructure/postgres/visual-generation-store"

test("visual grants use each original local anniversary and stop at expiry", () => {
  const start = new Date("2027-01-31T00:30:00+04:00")
  const until = new Date("2028-01-31T00:30:00+04:00")
  const feb = new Date("2027-02-28T00:30:00+04:00"), mar = new Date("2027-03-31T00:30:00+04:00")
  assert.deepEqual(creditMonth("solo",start,until,feb),{start:feb,end:mar,quota:300,plan:"solo"})
  assert.equal(creditMonth("studio",start,until,new Date(+feb-1))?.quota,600)
  assert.equal(creditMonth("agency",start,until,mar)?.quota,1800)
  assert.equal(creditMonth("solo",start,new Date(+mar-1),new Date(+feb+1))?.end.getTime(),+mar-1)
  assert.equal(creditMonth("solo",start,until,until),null)
  assert.equal(creditMonth("solo",start,until,new Date(+start-1)),null)
})

test("sandbox wallet separates real costs from grants, reserves by period and queues only on a settled crossing",
  { skip: !process.env.DATABASE_URL }, async t => {
  // No provider/network calls. All writes use a per-test schema.
  const admin = new Pool({ connectionString: process.env.DATABASE_URL })
  const schema = "credit_test_" + randomUUID().replaceAll("-","")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => { await pool.end(); await admin.query("DROP SCHEMA "+schema+" CASCADE"); await admin.end() })
  const dir = new URL("../db/migrations/",import.meta.url)
  for (const f of (await readdir(dir)).filter(f=>f.endsWith(".sql")).sort()) await pool.query(await readFile(new URL(f,dir),"utf8"))
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES('pilot','test','pilot@example.test',true)`)
  const access = await ensurePersonalWorkspace(pool,"pilot"), id = access.workspaceId
  const policy = readVisualPolicy({ VISUAL_MODE:"test" })
  process.env.BILLING_MODE="flitt-sandbox"
  process.env.FLITT_TEST_ID="1987654"
  process.env.FLITT_TEST_KEY="unusable-test-placeholder"
  const wallet = () => readVisualWallet(pool,access)
  const start = async () => {
    const g = await createPendingVisualGeneration(pool,access,parseVisualInput({requestId:randomUUID(),prompt:"test"}),policy)
    const claim = (await claimVisualGeneration(pool,g.id))!
    return {id:g.id,token:claim.token}
  }
  const succeed = (g:{id:string;token:string}) => markVisualGenerationSucceeded(pool,access,g.id,g.token,{
    content:Buffer.from([1,2,3]), width:1,height:1,metadata:{},providerCostUsd:null,providerRequestId:null,providerAssetId:null,
  })
  const queued = async () => (await pool.query("SELECT * FROM sandbox_credit_orders WHERE workspace_id=$1",[id])).rows
  assert.equal((await wallet()).availableCredits,0)
  await assert.rejects(start())
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
    VALUES ('order-1',$1,'solo','year',249000,'approved',now()-interval '1 day',now()+interval '364 day','solo','year')`,[id])
  await pool.query(`INSERT INTO visual_credit_ledger (id,workspace_id,delta,reason,grant_key,fund)
    VALUES ($1,$2,20,'demo_seed','demo_seed:v1','demo')`,[randomUUID(),id])
  const first = await Promise.all(Array.from({length:6},wallet))
  assert.ok(first.every(w=>w.includedCredits===300 && w.availableCredits===300))
  assert.equal(first[0]!.history.filter(x=>x.reason==="subscription_allowance").length,1)
  await pool.query(`INSERT INTO sandbox_credit_settings(workspace_id,merchant_id,enabled,threshold,quantity,unit_price,monthly_limit,
    revision,membership_id,source_id,token_box) VALUES ($1,'1987654',true,290,20,20,800,$2,'order-1','order-1','none')`, [id,randomUUID()])
  const calls = await Promise.all(Array.from({length:11},start))
  assert.equal((await wallet()).availableCredits,289)
  assert.equal((await queued()).length,0)
  const rejected = calls.pop()!
  await markVisualGenerationFailed(pool,rejected.id,rejected.token,"failed")
  assert.equal((await wallet()).availableCredits,290)
  assert.equal((await queued()).length,0)
  await Promise.all(calls.map(succeed))
  assert.equal((await queued()).length,1)
  assert.equal((await queued())[0].amount,400)
  assert.equal(await succeed(calls[0]!),false)
  const grant = () => addVisualCredits(pool,access,{reason:"credit_purchase",delta:20,grantKey:"sandbox:1"})
  await Promise.all([grant(),grant()])
  assert.equal((await wallet()).purchasedCredits,20)
  assert.equal((await wallet()).availableCredits,310)
  await pool.query("UPDATE sandbox_checkouts SET access_plan='studio' WHERE id='order-1'")
  assert.equal((await wallet()).includedCredits,590)
  const pending = await start()
  await pool.query("UPDATE sandbox_checkouts SET cycle_start=now()-interval '35 days' WHERE id='order-1'")
  assert.equal((await wallet()).includedCredits,600)
  await succeed(pending)
  assert.equal((await wallet()).availableCredits,620)
  assert.equal((await wallet()).purchasedCredits,20)
  assert.equal((await wallet()).reservedCredits,0)
  await pool.query("UPDATE sandbox_checkouts SET demo_expired_at=now() WHERE id='order-1'")
  assert.equal((await wallet()).includedCredits,0)
  assert.equal((await wallet()).purchasedCredits,20)
  await assert.rejects(start())
  delete process.env.BILLING_MODE
  assert.equal((await wallet()).purchasedCredits,0)
})
