import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import { test, type TestContext } from "node:test"
import { Pool } from "pg"
import { readVisualPolicy } from "../src/application/visuals/policy"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import { createPendingVisualGeneration, claimVisualGeneration, markVisualGenerationFailed,
  markVisualGenerationSucceeded } from "../src/infrastructure/postgres/visual-generation-store"
import { creditAction, processCreditPayments, readCreditPayments } from "../src/lib/billing/credit-payments"
import { startPilot } from "../src/lib/billing/orders"

const auto = { action: "settings", threshold: "299", quantity: "1", unit: "20", limit: "0.40", enabled: "yes" }
const buy = () => ({ action: "buy", requestId: randomUUID(), quantity: "5", amount: "100" })
const database = { skip: !process.env.DATABASE_URL }

async function fixture(t: TestContext) {
  const blocked = t.mock.method(globalThis, "fetch", async () => { throw Error("Unexpected external request") })
  t.after(() => assert.equal(blocked.mock.callCount(), 0))
  for (const name of ["BILLING_MODE", "FLITT_TEST_ID", "FLITT_TEST_KEY", "FLITT_VAULT_KEY", "UNDA_VISUAL_PILOT_EMAILS"]) {
    const old = process.env[name]
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old })
    delete process.env[name]
  }
  process.env.BILLING_MODE = "flitt-sandbox"
  process.env.UNDA_VISUAL_PILOT_EMAILS = "pilot@example.test"
  const schema = "test_local_credits_" + randomUUID().replaceAll("-", "")
  const db = new Pool({ connectionString: process.env.DATABASE_URL })
  await db.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => { await pool.end(); await db.query("DROP SCHEMA " + schema + " CASCADE"); await db.end() })
  const dir = new URL("../db/migrations/", import.meta.url)
  for (const f of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) await pool.query(await readFile(new URL(f, dir), "utf8"))
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES('pilot','pilot','pilot@example.test',true)`)
  const access = await ensurePersonalWorkspace(pool, "pilot")
  const start = () => startPilot(pool, access.userId, "solo", "month")
  const act = (fields: Record<string, string>) => {
    const data = new FormData()
    for (const [key, value] of Object.entries(fields)) data.set(key, value)
    return creditAction(pool, access, data)
  }
  const view = () => readCreditPayments(pool, access, true)
  const wallet = () => readVisualWallet(pool, access)
  async function reserve() {
    const pending = await createPendingVisualGeneration(pool, access, {
      requestId: randomUUID(), brandId: null, aspectRatio: "1:1", requestKind: "generate", target: null, prompt: "A bottle"
    }, readVisualPolicy({ VISUAL_MODE: "test" }))
    const item = await claimVisualGeneration(pool, pending.id)
    assert.ok(item)
    return {
      fail: () => markVisualGenerationFailed(pool, item.id, item.token, "test failure"),
      succeed: () => markVisualGenerationSucceeded(pool, access, item.id, item.token, {
        content: Buffer.from([1]), width: 1, height: 1, metadata: {}, providerCostUsd: null, providerAssetId: null, providerRequestId: null
      })
    }
  }
  return { pool, start, act, view, wallet, reserve }
}

test("pilot credit orders require server-approved access and never create a receipt or store a card", database, async t => {
  const { pool, start, act, view, wallet } = await fixture(t)
  assert.equal((await view()).local, false)
  assert.deepEqual(await act({ ...buy(), merchant_id: "pilot", local: "yes" }), { status: "unavailable" })
  assert.equal(await start(), true)
  const first = await view()
  assert.ok(first.local && first.ready && !first.hasCard && !first.canSave && !first.settings.enabled)
  assert.deepEqual(await act({ ...buy(), save: "yes" }), { status: "invalid" })
  assert.deepEqual(await act({ ...buy(), amount: "1" }), { status: "invalid" })
  const order = buy()
  assert.deepEqual(await Promise.all([act(order), act(order)]), [{ status: "result" }, { status: "result" }])
  assert.equal((await wallet()).purchasedCredits, 5)
  assert.equal((await view()).settings.spent, 0)
  assert.deepEqual((await pool.query(`SELECT merchant_id,automatic,amount,state,pid,url,save_card,token_box FROM sandbox_credit_orders`)).rows,
    [{ merchant_id: "pilot", automatic: false, amount: 100, state: "approved", pid: "", url: null, save_card: false, token_box: null }])
  await assert.rejects(pool.query("UPDATE sandbox_credit_orders SET pid='123'"), /check constraint/i)
  process.env.FLITT_TEST_ID = "9000097"
  process.env.FLITT_TEST_KEY = "unusable-test-placeholder"
  assert.deepEqual(await act(buy()), { status: "result" })
  assert.equal((await wallet()).purchasedCredits, 10)
  assert.equal(await processCreditPayments(pool), 0)
  assert.equal((await view()).orders.length, 2)
  await pool.query("UPDATE sandbox_checkouts SET demo_expired_at=now()")
  assert.deepEqual(await act(buy()), { status: "unavailable" })
  assert.equal((await wallet()).purchasedCredits, 10)
  assert.equal((await view()).local, false)
  process.env.BILLING_MODE = "live"
  assert.equal((await wallet()).purchasedCredits, 0)
  assert.deepEqual(await act(buy()), { status: "unavailable" })
})

test("pilot refill commits once per successful debit, with independent consent, a cap and no token", database, async t => {
  const { pool, start, act, view, wallet, reserve } = await fixture(t)
  assert.equal(await start(), true)
  assert.deepEqual(await act({ ...auto, enabled: "" }), { status: "saved" })
  assert.equal((await view()).settings.enabled, false)
  assert.deepEqual(await act({ ...auto, limit: "0.19" }), { status: "invalid" })
  assert.deepEqual(await act(auto), { status: "saved" })
  assert.equal((await view()).settings.enabled, true)
  assert.deepEqual((await pool.query("SELECT merchant_id,source_id,token_box FROM sandbox_credit_settings")).rows,
    [{ merchant_id: "pilot", source_id: null, token_box: null }])
  await assert.rejects(pool.query("UPDATE sandbox_credit_settings SET token_box='invalid'"), /check constraint/i)
  const failed = await reserve()
  assert.equal((await wallet()).availableCredits, 299)
  assert.equal((await view()).orders.length, 0)
  await failed.fail()
  assert.equal((await wallet()).availableCredits, 300)
  assert.equal((await view()).orders.length, 0)
  const a = await reserve(), b = await reserve()
  const results = await Promise.all([a.succeed(), a.succeed(), b.succeed()])
  assert.equal(results.filter(Boolean).length, 2)
  assert.equal((await wallet()).availableCredits, 300)
  assert.equal((await wallet()).purchasedCredits, 2)
  assert.ok((await view()).orders.every(o => o.automatic && o.state === "approved" && !o.resume))
  assert.deepEqual((await view()).settings, { enabled: true, threshold: 299, quantity: 1, limit: 40, spent: 40, pending: 0 })
  assert.equal(await (await reserve()).succeed(), true)
  assert.equal((await wallet()).availableCredits, 299)
  assert.equal((await view()).issue, "limit")
  assert.equal((await view()).orders.length, 2)
  assert.deepEqual(await act({ ...auto, limit: "0.80", threshold: "298" }), { status: "saved" })
  const scheduled = await reserve()
  assert.deepEqual(await act({ action: "disable" }), { status: "disabled" })
  assert.equal(await scheduled.succeed(), true)
  assert.equal((await wallet()).availableCredits, 298)
  assert.equal((await view()).orders.length, 2)
  assert.deepEqual(await act({ ...auto, limit: "0.80", threshold: "301" }), { status: "saved" })
  assert.equal((await pool.query("SELECT demo_renew FROM sandbox_checkouts")).rows[0].demo_renew, false)
  await pool.query("UPDATE sandbox_checkouts SET demo_expired_at=now()")
  assert.equal(await start(), true)
  assert.equal((await view()).settings.enabled, false)
  assert.equal((await wallet()).availableCredits, 302)
  assert.equal(await (await reserve()).succeed(), true)
  assert.equal((await wallet()).availableCredits, 301)
  assert.equal((await view()).orders.length, 2)
})

test("an existing active wallet only gains the allowance delta, keeps prior spending and requires fresh refill consent", database, async t => {
  const { pool, start, act, view, wallet, reserve } = await fixture(t)
  assert.equal(await start(), true)
  assert.equal(await (await reserve()).succeed(), true)
  assert.deepEqual(await act(buy()), { status: "result" })
  assert.deepEqual(await act({ ...auto, threshold: "303", limit: "1.60" }), { status: "saved" })

  // Reproduce a current month from the prior tariff with a consumed image,
  // five credits already purchased and an 80 tetri refill approval.
  await pool.query(`UPDATE visual_credit_ledger SET delta=20, grant_key='legacy-month'
    WHERE reason='subscription_allowance'`)
  await pool.query("UPDATE sandbox_credit_orders SET unit_price=80, amount=quantity*80")
  await pool.query("UPDATE sandbox_credit_settings SET unit_price=80")
  const snapshots = await Promise.all(Array.from({ length: 4 }, wallet))
  for (const w of snapshots) {
    assert.equal(w.includedCredits, 299)
    assert.equal(w.purchasedCredits, 5)
    assert.deepEqual(w.history.filter(e => e.reason === "subscription_allowance").map(e => e.delta).sort((a,b) => a-b), [20,280])
  }
  assert.equal((await view()).settings.enabled, false)
  assert.equal((await view()).issue, "price")
  assert.deepEqual(await act({ ...buy(), amount: "400" }), { status: "invalid" })
  assert.deepEqual(await act({ ...auto, unit: "80", limit: "1.60" }), { status: "invalid" })
  assert.equal(await (await reserve()).succeed(), true)
  assert.equal((await wallet()).availableCredits, 303)
  const before = await view()
  assert.equal(before.orders.length, 1)
  assert.equal(before.orders[0]?.amount, 400)
  assert.equal(before.settings.enabled, false)
  assert.equal(before.settings.limit, 160)

  assert.deepEqual(await act({ ...auto, threshold: "302" }), { status: "saved" })
  assert.equal(await (await reserve()).succeed(), true)
  const after = await view()
  assert.equal(after.orders.length, 2)
  assert.equal(after.orders.find(o => o.automatic)?.amount, 20)
  assert.equal(after.settings.spent, 20)
})
