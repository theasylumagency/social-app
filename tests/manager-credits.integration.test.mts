import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { creditMonth } from "../src/application/visuals/credit-period"
import { readVisualPolicy } from "../src/application/visuals/policy"
import { addVisualCredits, readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import { claimVisualGeneration, createPendingVisualGeneration, markVisualGenerationSucceeded } from "../src/infrastructure/postgres/visual-generation-store"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"

test("Manager grants 200 per paid slot each month, including annual billing", () => {
  const start = new Date("2027-01-31T11:00:00+04:00")
  const end = new Date("2028-01-31T11:00:00+04:00")
  const second = new Date("2027-02-28T11:00:00+04:00")
  for (const [extra, quota] of [600, 800, 1000, 1200, 1400, 1600, 1800].entries()) {
    assert.equal(creditMonth("studio", start, end, start, extra)?.quota, quota)
    assert.deepEqual(creditMonth("studio", start, end, second, extra), {
      plan: "studio", start: second, end: new Date("2027-03-31T11:00:00+04:00"), quota,
    })
    assert.equal(creditMonth("studio", start, end, end, extra), null)
  }
  assert.equal(creditMonth("solo", start, end, start, 1)?.quota, 300)
  assert.equal(creditMonth("agency", start, end, start, 6)?.quota, 1800)
})

test("Manager allowance follows approved access, preserves reservations and purchases, and expires only at the boundary",
  { skip: !process.env.DATABASE_URL }, async t => {
  const old = process.env.BILLING_MODE
  process.env.BILLING_MODE = "flitt-sandbox"
  t.after(() => { if (old === undefined) delete process.env.BILLING_MODE; else process.env.BILLING_MODE = old })
  const admin = new Pool({ connectionString: process.env.DATABASE_URL })
  const schema = "manager_wallet_" + randomUUID().replaceAll("-", "")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => { await pool.end(); await admin.query("DROP SCHEMA " + schema + " CASCADE"); await admin.end() })
  const dir = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file, dir), "utf8"))
  }
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES('mgr','test','mgr@example.test',true)`)
  const owner = await ensurePersonalWorkspace(pool, "mgr")
  const read = () => readVisualWallet(pool, owner)
  const grants = async () => (await read()).history.filter(i => i.reason === "subscription_allowance").map(i => i.delta).sort((a,b) => a-b)
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
    VALUES ('initial',$1,'studio','year',699000,'approved',now()-interval '10 days',now()+interval '355 days','studio','year')`,
    [owner.workspaceId])
  const initial = await read()
  assert.equal(initial.includedCredits, 600)
  await addVisualCredits(pool, owner, { reason: "credit_purchase", delta: 7, grantKey: "sandbox:extra" })
  const pending = await createPendingVisualGeneration(pool, owner, {
    requestId: randomUUID(), brandId: null, aspectRatio: "1:1", requestKind: "generate", target: null, prompt: "Mock"
  }, readVisualPolicy({ VISUAL_MODE: "test" }))
  const claim = await claimVisualGeneration(pool, pending.id)
  assert.ok(claim)
  // A pending checkout for the fourth brand grants nothing. An approved
  // replacement with a new ID and unchanged cycle dates grants only 200.
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,replaces,manager_extra)
    VALUES ('fourth',$1,'studio','year',194521,'processing','initial',1)`, [owner.workspaceId])
  assert.equal((await read()).includedCredits, 599)
  await pool.query("UPDATE sandbox_checkouts SET demo_expired_at=now() WHERE id='initial'")
  await pool.query(`UPDATE sandbox_checkouts s SET state='approved',access_plan=s.plan,access_period=s.period,
    cycle_start=prior.cycle_start,cycle_end=prior.cycle_end FROM sandbox_checkouts prior WHERE s.id='fourth' AND prior.id=s.replaces`)
  const concurrent = await Promise.all(Array.from({ length: 6 }, read))
  for (const w of concurrent) {
    assert.deepEqual(w.period?.start, initial.period?.start)
    assert.equal(w.period?.quota, 800)
    assert.equal(w.includedCredits, 799)
    assert.equal(w.reservedCredits, 1)
    assert.equal(w.purchasedCredits, 7)
  }
  assert.deepEqual(await grants(), [200, 600])
  assert.ok(await markVisualGenerationSucceeded(pool, owner, claim.id, claim.token, {
    content: Buffer.from([1]), width: 1, height: 1, metadata: {}, providerCostUsd: null, providerRequestId: null, providerAssetId: null,
  }))
  // In-place addition and a scheduled removal do not reset prior spending.
  await pool.query(`UPDATE sandbox_checkouts SET manager_extra=2 WHERE id='fourth'`)
  assert.equal((await read()).includedCredits, 999)
  await pool.query(`UPDATE sandbox_checkouts SET next_plan='studio',next_period='year',next_manager_extra=1 WHERE id='fourth'`)
  assert.equal((await read()).includedCredits, 999)
  assert.deepEqual(await grants(), [200, 200, 600])
  // Simulate the next monthly allowance while the annual subscription
  // continues, then the effective reduction at renewal.
  await pool.query(`UPDATE sandbox_checkouts SET cycle_start=now()-interval '45 days',cycle_end=now()+interval '320 days' WHERE id='fourth'`)
  assert.equal((await read()).includedCredits, 1000)
  await pool.query(`UPDATE sandbox_checkouts SET cycle_start=now()-interval '1 day',cycle_end=now()+interval '364 days',
    manager_extra=next_manager_extra,next_manager_extra=NULL,next_plan=NULL,next_period=NULL WHERE id='fourth'`)
  const renewed = await read()
  assert.equal(renewed.includedCredits, 800)
  assert.equal(renewed.purchasedCredits, 7)
  assert.equal(renewed.availableCredits, 807)
  assert.equal(renewed.history.filter(x=>x.reason==="generation_success").length, 1)
  assert.deepEqual(await grants(), [200, 200, 600, 800, 1000])
  await pool.query(`UPDATE sandbox_checkouts SET demo_expired_at=now() WHERE id='fourth'`)
  assert.equal((await read()).includedCredits, 0)
  assert.equal((await read()).purchasedCredits, 7)
})
