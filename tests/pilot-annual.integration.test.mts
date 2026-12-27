import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test, { type TestContext } from "node:test"
import { Pool } from "pg"
import { readVisualPolicy } from "../src/application/visuals/policy"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import { claimVisualGeneration, createPendingVisualGeneration, markVisualGenerationSucceeded } from "../src/infrastructure/postgres/visual-generation-store"
import { creditAction } from "../src/lib/billing/credit-payments"
import { convertPilotAnnual, pilotAnnualQuote, sandboxStore, startPilot, type Membership } from "../src/lib/billing/orders"

const database = { skip: !process.env.DATABASE_URL }

async function setup(t: TestContext) {
  const network = t.mock.method(globalThis, "fetch", async () => { throw Error("Unexpected external request") })
  t.after(() => assert.equal(network.mock.callCount(), 0))
  for (const key of ["BILLING_MODE", "UNDA_VISUAL_PILOT_EMAILS", "UNDA_ADMIN_EMAILS", "FLITT_TEST_ID", "FLITT_TEST_KEY", "FLITT_VAULT_KEY"]) {
    const old = process.env[key]
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
    delete process.env[key]
  }
  process.env.BILLING_MODE = "flitt-sandbox"
  process.env.UNDA_VISUAL_PILOT_EMAILS = "manager@example.test,other@example.test"
  const schema = "annual_pilot_" + randomUUID().replaceAll("-", "")
  const db = new Pool({ connectionString: process.env.DATABASE_URL })
  await db.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => { await pool.end(); await db.query("DROP SCHEMA " + schema + " CASCADE"); await db.end() })
  const dir = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file, dir), "utf8"))
  }
  for (const id of ["manager", "other"]) {
    await pool.query('INSERT INTO auth_user(id,name,email,"emailVerified") VALUES($1,$1,$2,true)', [id, id + "@example.test"])
    assert.equal(await startPilot(pool, id, "studio", "month", id === "manager"), true)
  }
  // Keep the preview well away from rounding boundaries, independent of the date of the test.
  await pool.query(`UPDATE sandbox_checkouts SET cycle_start=now()-interval '11 days 6 hours',
    cycle_end=now()+interval '18 days 18 hours',checked_at=now()-interval '11 days 6 hours'`)
  const store = sandboxStore(pool)
  const owner = await ensurePersonalWorkspace(pool, "manager")
  const m = (await store.account(owner.userId)).current!
  const wallet = () => readVisualWallet(pool, owner)
  const receipts = async () => (await pool.query("SELECT count(*)::int n FROM sandbox_pilot_annual")).rows[0].n
  return { pool, store, owner, m, wallet, receipts }
}

function confirm(m: Membership, renew = false) {
  const quote = pilotAnnualQuote(m, Date.now())
  assert.ok(quote)
  return { id: m.id, plan: m.access_plan, amount: quote.amount, start: m.cycle_start.toISOString(), end: m.cycle_end.toISOString(), renew }
}

test("Manager monthly becomes annual today once, without a second allowance, card, or lost purchased credit", database, async t => {
  const { pool, store, owner, m, wallet, receipts } = await setup(t)
  const quote = pilotAnnualQuote(m, Date.now())!
  assert.equal(quote.days, 30)
  assert.equal(quote.remaining, 19)
  assert.equal(quote.annual, 699000)
  assert.equal(quote.credit, Math.round(69900 * 19 / 30))
  assert.equal(quote.amount, 699000 - quote.credit)
  assert.equal(pilotAnnualQuote(m, +m.cycle_end), null)
  const leap = { ...m, cycle_start: new Date("2024-02-01T00:00:00+04:00"), cycle_end: new Date("2024-03-01T00:00:00+04:00") }
  const finalDay = pilotAnnualQuote(leap, Date.parse("2024-02-29T00:30:00+04:00"))!
  assert.equal(finalDay.days, 29)
  assert.equal(finalDay.remaining, 1)
  assert.equal(finalDay.credit, Math.round(69900 / 29))
  assert.equal(+finalDay.finish, Date.parse("2025-02-28T00:30:00+04:00"))

  const data = new FormData()
  for (const [key, value] of Object.entries({ action: "buy", quantity: "5", amount: "100", requestId: randomUUID() })) data.set(key, value)
  assert.deepEqual(await creditAction(pool, owner, data), { status: "result" })
  const pending = await createPendingVisualGeneration(pool, owner, {
    requestId: randomUUID(), brandId: null, aspectRatio: "1:1", requestKind: "generate", target: null, prompt: "Test"
  }, readVisualPolicy({ VISUAL_MODE: "test" }))
  const claim = await claimVisualGeneration(pool, pending.id)
  assert.ok(claim)
  assert.equal(await markVisualGenerationSucceeded(pool, owner, claim.id, claim.token, {
    content: Buffer.from([1]), width: 1, height: 1, metadata: {}, providerCostUsd: null, providerAssetId: null, providerRequestId: null
  }), true)
  assert.equal((await wallet()).availableCredits, 604)
  const expected = confirm(m)
  const before = Date.now()
  const results = await Promise.all(Array.from({ length: 4 }, () => convertPilotAnnual(pool, owner.userId, expected)))
  const after = Date.now()
  assert.equal(results.filter(Boolean).length, 1)
  assert.equal(await convertPilotAnnual(pool, owner.userId, expected), false)
  assert.equal(await receipts(), 1)
  const changed = (await store.account(owner.userId)).current!
  assert.equal(changed.id, m.id)
  assert.equal(changed.access_plan, "studio")
  assert.equal(changed.access_period, "year")
  assert.ok(+changed.cycle_start >= before - 1000 && +changed.cycle_start <= after + 1000)
  assert.equal(+changed.cycle_end, +pilotAnnualQuote(m, +changed.cycle_start)!.finish)
  assert.equal(changed.demo_renew, false)
  assert.equal(changed.checked_at?.getTime(), m.checked_at?.getTime())
  assert.equal(pilotAnnualQuote(changed, Date.now()), null)
  assert.equal(changed.merchant_id, "pilot")
  assert.equal(changed.pid, "")
  assert.equal(changed.url, null)
  assert.equal(changed.save_card, false)
  assert.equal(changed.token_box, null)
  assert.equal(changed.token_source, null)
  const { rows: [receipt] } = await pool.query(`SELECT *,((starts_at AT TIME ZONE 'Asia/Tbilisi') +
    interval '1 month') AT TIME ZONE 'Asia/Tbilisi' AS next_month FROM sandbox_pilot_annual WHERE checkout_id=$1`, [m.id])
  assert.equal(receipt.amount, quote.amount)
  assert.equal(receipt.credit, quote.credit)
  assert.equal(receipt.renew, false)
  assert.equal(+receipt.old_start, +m.cycle_start)
  assert.equal(+receipt.old_end, +m.cycle_end)
  assert.equal(+receipt.starts_at, +changed.cycle_start)
  assert.equal(+receipt.ends_at, +changed.cycle_end)
  const balance = await wallet()
  assert.equal(balance.period?.start.getTime(), +m.cycle_start)
  assert.equal(balance.period?.end.getTime(), +receipt.next_month)
  assert.equal(balance.includedCredits, 599)
  assert.equal(balance.purchasedCredits, 5)
  assert.equal(balance.availableCredits, 604)
  assert.equal((await wallet()).availableCredits, 604)
  assert.equal((await pool.query("SELECT 1 FROM workspace_subscriptions")).rowCount, 0)
  assert.equal((await pool.query("SELECT 1 FROM flitt_test_events")).rowCount, 0)
  const other = (await store.account("other")).current!
  assert.equal(other.access_period, "month")
  assert.equal(await convertPilotAnnual(pool, "other", confirm(other, true)), true)
  assert.equal((await store.account("other")).current?.demo_renew, true)
  assert.equal(await store.manage("other", other.id, "refund"), true)
  assert.equal((await store.account("other")).current, null)
  // Advance the fixture past one monthly allowance boundary, keeping the
  // receipt, checkout, and original allowance in the same timeline.
  await pool.query(`UPDATE sandbox_pilot_annual SET old_start=old_start-interval '35 days',old_end=old_end-interval '35 days',
    starts_at=starts_at-interval '35 days',ends_at=ends_at-interval '35 days' WHERE checkout_id=$1`, [m.id])
  await pool.query(`UPDATE sandbox_checkouts SET checked_at=checked_at-interval '35 days',cycle_start=cycle_start-interval '35 days',
    cycle_end=cycle_end-interval '35 days' WHERE id=$1`, [m.id])
  await pool.query(`UPDATE visual_credit_ledger SET allowance_start=allowance_start-interval '35 days'
    WHERE workspace_id=$1 AND fund='allowance'`, [owner.workspaceId])
  const next = await wallet()
  assert.equal(next.includedCredits, 600)
  assert.equal(next.purchasedCredits, 5)
  assert.equal(next.availableCredits, 605)
  assert.equal((await wallet()).availableCredits, 605)
  assert.equal(await store.manage(owner.userId, m.id, "refund"), false)
})

test("annual conversion rejects stale, cross-user, scheduled, pending, refunded, and non-pilot requests", database, async t => {
  const { pool, store, owner, m, receipts } = await setup(t)
  const expected = confirm(m)
  for (const patch of [{ id: "old" }, { start: expected.end }, { end: expected.start }, { plan: "solo" },
    { amount: expected.amount - 1 }, { through: "2000-01-01" }]) {
    assert.equal(await convertPilotAnnual(pool, owner.userId, { ...expected, ...patch }), false)
  }
  assert.equal(await convertPilotAnnual(pool, "other", expected), false)
  process.env.BILLING_MODE = "live"
  assert.equal(await convertPilotAnnual(pool, owner.userId, expected), false)
  process.env.BILLING_MODE = "flitt-sandbox"
  const allow = process.env.UNDA_VISUAL_PILOT_EMAILS!
  process.env.UNDA_VISUAL_PILOT_EMAILS = "other@example.test"
  assert.equal(await convertPilotAnnual(pool, owner.userId, expected), false)
  process.env.UNDA_VISUAL_PILOT_EMAILS = allow
  await pool.query('UPDATE auth_user SET "emailVerified"=false WHERE id=$1', [owner.userId])
  assert.equal(await convertPilotAnnual(pool, owner.userId, expected), false)
  await pool.query('UPDATE auth_user SET "emailVerified"=true WHERE id=$1', [owner.userId])
  assert.equal(await store.manage(owner.userId, m.id, "schedule", { plan: "solo", period: "year" }), true)
  assert.equal(await convertPilotAnnual(pool, owner.userId, expected), false)
  assert.equal(await store.manage(owner.userId, m.id, "undo"), true)
  await pool.query(`INSERT INTO sandbox_checkouts (id,workspace_id,plan,period,amount,state)
    VALUES ('pending',$1,'studio','year',599000,'processing')`, [owner.workspaceId])
  assert.equal(await convertPilotAnnual(pool, owner.userId, expected), false)
  await pool.query("UPDATE sandbox_checkouts SET state='declined' WHERE id='pending'")
  await pool.query("UPDATE sandbox_checkouts SET refund_requested_at=now() WHERE id=$1", [m.id])
  assert.equal(await convertPilotAnnual(pool, owner.userId, expected), false)
  await pool.query("UPDATE sandbox_checkouts SET refund_requested_at=NULL,merchant_id='9000097' WHERE id=$1", [m.id])
  const gateway = (await store.account(owner.userId)).current!
  assert.equal(pilotAnnualQuote(gateway, Date.now()), null)
  assert.equal(await convertPilotAnnual(pool, owner.userId, expected), false)
  assert.equal(await receipts(), 0)
  assert.equal(gateway.access_period, "month")
  assert.equal(+gateway.cycle_end, +m.cycle_end)
})
