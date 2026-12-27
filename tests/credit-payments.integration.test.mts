import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import { test, type TestContext } from "node:test"
import { Pool } from "pg"
import { creditAction, limitTetri, processCreditPayments, readCreditPayments, reconcileCreditOrder, refillTerms } from "../src/lib/billing/credit-payments"
import { queueCreditTopUp, crossed } from "../src/lib/billing/credit-queue"
import { receive } from "../src/lib/billing/events"
import * as gateway from "../src/lib/billing/flitt.mjs"
import { serialized } from "../src/lib/billing/orders"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { readVisualWallet, visualCreditPeriod } from "../src/infrastructure/postgres/visual-credit-store"

import { createPendingVisualGeneration, claimVisualGeneration, markVisualGenerationFailed,
  markVisualGenerationSucceeded } from "../src/infrastructure/postgres/visual-generation-store"
import { readVisualPolicy } from "../src/application/visuals/policy"

function form(fields: Record<string, string>) {
  const data = new FormData()
  for (const [k, v] of Object.entries(fields)) data.set(k, v)
  return data
}
const auto = { action: "settings", enabled: "yes", threshold: "10", quantity: "20", limit: "8", unit: "20" }
test("a balance crossing is distinct from a low balance, including threshold zero", () => {
  assert.ok(crossed(1, 0, 0))
  assert.ok(crossed(11, 10, 10))
  assert.ok(!crossed(10, 9, 10))
  assert.ok(!crossed(10, 10, 10))
  assert.ok(!crossed(11, 11, 10))
  assert.equal(limitTetri("0.20"), 20)
  assert.equal(limitTetri("32,11"), 3211)
  for (const s of ["1.999", "1e2", "-8", "0", "", "1000001"]) assert.equal(limitTetri(s), null)
  assert.deepEqual(refillTerms(form({ ...auto, threshold: "0" })), { enabled: true, limit: 800, quantity: 20, threshold: 0 })
  for (const fields of [{ threshold: "-1" }, { quantity: "0" }, { unit: "1" }, { unit: "80" }, { limit: "3.99" }]) {
    assert.equal(refillTerms(form({ ...auto, ...fields })), null)
  }
})

const mid = "9000097"
function mockProvider(t: TestContext) {
  const orders = new Map<string, Record<string, string | number>>()
  const calls: string[] = []
  const config = { live: false, fail: false, disconnect: false }
  t.mock.method(globalThis, "fetch", async (url: string, options: { body: string }) => {
    assert.ok(url.startsWith("https://pay.flitt.com/api/"))
    const { request: r } = JSON.parse(options.body)
    assert.equal(r.merchant_id, Number(mid))
    assert.equal(r.signature, gateway.sign(r, mid))
    const send = (body: object) => {
      const response = { ...body, response_status: "success" }
      return Response.json({ response: { ...response, signature: gateway.sign(response, mid) } })
    }
    if (url.endsWith("/status/order_id")) {
      const known = orders.get(r.order_id)
      assert.ok(known)
      return send(known)
    }
    if (url.endsWith("/recurring")) {
      calls.push(r.order_id)
      assert.equal(r.rectoken, "mock-test-authorization")
      assert.equal(r.server_callback_url, gateway.links.subscription)
    } else {
      assert.ok(url.endsWith("/checkout/url"))
      if (r.order_id.startsWith("unda-vc-")) {
        assert.equal(r.response_url, "https://app.unda.pro/payment/result?section=credits")
        assert.equal(r.cancel_url, r.response_url)
      }
    }
    const p = { order_id: r.order_id, amount: String(r.amount), currency: "GEL", merchant_id: Number(mid),
      payment_id: orders.size + 1, order_status: r.rectoken ? config.fail ? "declined" : "approved" : "created",
      reversal_amount: "0", additional_info: JSON.stringify({ is_test: !config.live }) }
    orders.set(r.order_id, p)
    if (r.rectoken && config.disconnect) throw Error("test timeout")
    return send(r.rectoken ? p : { payment_id: p.payment_id, checkout_url: "https://pay.flitt.com/merchants/test?token=" + randomUUID() })
  })
  return { calls, orders, config }
}

async function fixture(t: TestContext) {
  process.env.BILLING_MODE = "flitt-sandbox"
  process.env.FLITT_TEST_ID = mid
  process.env.FLITT_TEST_KEY = randomBytes(20).toString("hex")
  process.env.FLITT_VAULT_KEY = randomBytes(32).toString("hex")
  const api = mockProvider(t)
  const schema = "test_credits_" + randomUUID().replaceAll("-", "")
  const db = new Pool({ connectionString: process.env.DATABASE_URL })
  await db.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => { await pool.end(); await db.query("DROP SCHEMA " + schema + " CASCADE"); await db.end() })
  const dir = new URL("../db/migrations/", import.meta.url)
  for (const f of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) await pool.query(await readFile(new URL(f, dir), "utf8"))
  await pool.query(`INSERT INTO auth_user (id,name,email,"emailVerified") VALUES('credit-test','test','test@example.test',true)`)
  const access = await ensurePersonalWorkspace(pool, "credit-test")
  const workspace = access.workspaceId
  await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,merchant_id,plan,period,amount,state,access_plan,access_period,cycle_start,cycle_end)
    VALUES('test-plan',$1,$2,'solo','month',24900,'approved','solo','month',now()-interval '1 day',now()+interval '15 days')`, [workspace, mid])
  const act = (fields: Record<string,string>) => creditAction(pool, access, form(fields))
  async function queue(before: number, after: number, generationId = randomUUID()) {
    const period = await visualCreditPeriod(pool, access)
    assert.ok(period)
    await serialized(pool, workspace, c => queueCreditTopUp(c, access,
      { periodStart: period.start, periodEnd: period.end, before, after, generationId }))
  }
  const prove = async () => {
    await pool.query(`INSERT INTO flitt_test_checks(id,merchant_id,amount,scenario,receipt,callback_seen,batch_id)
      VALUES('qa',$1,100,'rebill','reversed',true,$2)`, [mid,randomUUID()])
    await pool.query(`INSERT INTO flitt_test_events(event_digest,category,merchant_id,order_id,event_status,processed_at)
      VALUES('qa','subscription',$1,'qa','approved',now())`, [mid])
  }
  return { pool, access, act, prove, queue, ...api }
}

test("sandbox-only credit checkout, signed callback, single grant, independent opt-in and reserved cap",
  { skip: !process.env.DATABASE_URL }, async t => {
    const { pool, access, act, orders, calls, config, queue, prove } = await fixture(t)
    const view = () => readCreditPayments(pool, access)
    const wallet = () => readVisualWallet(pool, access)
    const buy = { action: "buy", quantity: "20", amount: "400", requestId: randomUUID(), save: "yes" }
    assert.equal((await wallet()).availableCredits, 300)
    assert.deepEqual(await act(auto), { status: "unavailable" })
    assert.deepEqual(await act(buy), { status: "unavailable" })
    await prove()
    assert.deepEqual(await act(auto), { status: "card" })
    assert.deepEqual(await act({ ...buy, amount: "1" }), { status: "invalid" })
    config.live = true
    await assert.rejects(act(buy), /test mode/)
    assert.equal((await view()).orders.length, 0)
    config.live = false
    assert.ok("url" in await act(buy))
    const first = (await view()).orders[0]!
    assert.ok(first.resume)
    assert.ok("url" in await act({ action: "resume", id: first.id }))
    assert.deepEqual(await act(buy), { status: "pending" })
    const remote = orders.get(first.id)!
    remote.order_status = "approved"
    remote.rectoken = "mock-test-authorization"
    const event = { ...remote, response_status: "success" }
    const callback = (signature: string) => receive(pool, new Request("https://app.unda.pro/payment/callback", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...event, signature }),
    }), "callback")
    assert.equal((await callback("bad")).status, 403)
    assert.equal((await wallet()).purchasedCredits, 0)
    const result = await Promise.all([callback(gateway.sign(event, mid)), callback(gateway.sign(event, mid)), reconcileCreditOrder(pool, first.id)])
    assert.equal(result[0].status, 200)
    assert.equal(result[1].status, 200)
    assert.equal((await wallet()).purchasedCredits, 20)
    assert.deepEqual(await act(buy), { status: "result" })
    const a = await view()
    assert.equal(a.hasCard, true)
    assert.equal(a.settings.enabled, false)
    assert.ok(!JSON.stringify(a).includes("token"))
    await queue(11,10)
    assert.equal((await view()).orders.length, 1)
    assert.deepEqual(await act(auto), { status: "saved" })
    const generation = randomUUID()
    await Promise.all([queue(11,10,generation), queue(11,10,generation)])
    assert.equal((await view()).settings.pending, 400)
    await Promise.all([processCreditPayments(pool), processCreditPayments(pool)])
    assert.equal(calls.length, 1)
    assert.equal((await wallet()).purchasedCredits, 40)
    assert.equal((await view()).settings.spent, 400)
    await queue(11,10,generation)
    await queue(10,9)
    await processCreditPayments(pool)
    assert.equal(calls.length, 1)
    config.disconnect = true
    await queue(11,10)
    assert.equal(await processCreditPayments(pool), 1)
    assert.equal((await view()).settings.pending, 400)
    await readCreditPayments(pool,access,true)
    assert.equal(calls.length, 2)
    assert.equal((await wallet()).purchasedCredits, 60)
    await queue(11,10)
    assert.equal((await view()).issue, "limit")
    assert.equal((await view()).settings.spent, 800)
    assert.deepEqual((await pool.query("SELECT state,demo_renew FROM sandbox_checkouts")).rows, [{ state: "approved", demo_renew: false }])
    config.disconnect = false
    config.fail = true
    assert.deepEqual(await act({ ...auto, limit: "12", threshold: "0" }), { status: "saved" })
    await queue(1,0)
    await processCreditPayments(pool)
    assert.equal(calls.length, 3)
    assert.equal((await wallet()).purchasedCredits, 60)
    assert.equal((await view()).settings.pending, 0)
    assert.equal((await view()).settings.spent, 800)
    config.live = true
    await queue(1,0)
    assert.equal(await processCreditPayments(pool), 1)
    assert.equal(calls.length, 3)
    assert.equal((await view()).settings.pending, 0)
    assert.equal((await view()).orders[0]?.state, "cancelled")
    config.live = false
    await queue(1,0)
    assert.deepEqual(await act({ action:"disable" }), { status: "disabled" })
    await processCreditPayments(pool)
    assert.equal(calls.length, 3)
    assert.equal((await view()).hasCard, false)
    process.env.BILLING_MODE = "live"
    assert.deepEqual(await act(buy), { status: "unavailable" })
    assert.equal((await wallet()).purchasedCredits, 0)
    await assert.rejects(processCreditPayments(pool), /configuration/)
    assert.equal(calls.length, 3)
  })

test("successful image debit alone triggers refill, even when subscription renewal is off", { skip: !process.env.DATABASE_URL }, async t => {
  const { pool, access, prove, act, orders, calls } = await fixture(t)
  await prove()
  orders.set("test-plan", { order_id: "test-plan", amount: "24900", currency: "GEL", merchant_id: Number(mid), payment_id: 123,
    order_status: "approved", reversal_amount: "0", additional_info: JSON.stringify({ is_test: true }) })
  await pool.query("UPDATE sandbox_checkouts SET pid='123',save_card=true,token_source=id,token_box=$1 WHERE id='test-plan'",
    [gateway.seal("test-plan","mock-test-authorization")])
  assert.deepEqual(await act({ ...auto,threshold:"299" }), { status:"saved" })
  const view = () => readCreditPayments(pool, access)
  const wallet = () => readVisualWallet(pool, access)
  const claim = async () => {
    const pending = await createPendingVisualGeneration(pool, access, {
      requestId: randomUUID(), brandId: null, aspectRatio: "1:1", requestKind: "generate", target: null, prompt: "A bottle"
    }, readVisualPolicy({ VISUAL_MODE:"test" }))
    const item = await claimVisualGeneration(pool,pending.id)
    assert.ok(item)
    return item
  }
  const failed = await claim()
  assert.equal((await wallet()).availableCredits, 299)
  assert.equal((await view()).orders.length, 0)
  await markVisualGenerationFailed(pool,failed.id,failed.token,"mock failure")
  assert.equal((await wallet()).availableCredits, 300)
  assert.equal((await view()).orders.length, 0)
  const item = await claim()
  const image = { content:Buffer.from("test"), width:1, height:1, providerRequestId:"test", providerAssetId:null, providerCostUsd:null,
    metadata:{usage:{input_tokens:1000,output_tokens:439}} }
  assert.equal(await markVisualGenerationSucceeded(pool,access,item.id,item.token,image),true)
  assert.equal(await markVisualGenerationSucceeded(pool,access,item.id,item.token,image),false)
  assert.equal((await view()).orders[0]!.state,"queued")
  assert.equal((await view()).settings.pending,400)
  assert.equal((await wallet()).availableCredits,299)
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM model_usage WHERE stage='images' AND outcome='ok' AND metered")).rows[0].n,1)
  assert.equal(await processCreditPayments(pool),0)
  assert.equal(calls.length,1)
  assert.equal((await wallet()).availableCredits,319)
  assert.equal((await pool.query("SELECT demo_renew FROM sandbox_checkouts")).rows[0].demo_renew,false)
  await pool.query("UPDATE sandbox_checkouts SET demo_expired_at=now()")
  assert.equal((await view()).settings.enabled,false)
  assert.equal((await wallet()).purchasedCredits,20)
  assert.equal((await wallet()).includedCredits,0)
  assert.deepEqual(await act({action:"buy",requestId:randomUUID(),quantity:"20",amount:"400"}),{status:"unavailable"})
})

test("a refill queued under the previous price never dispatches at a changed rate", { skip: !process.env.DATABASE_URL }, async t => {
  const { pool, access, calls, act, queue, prove } = await fixture(t)
  await prove()
  await pool.query("UPDATE sandbox_checkouts SET pid='123',save_card=true,token_source=id,token_box=$1 WHERE id='test-plan'",
    [gateway.seal("test-plan","mock-test-authorization")])
  assert.deepEqual(await act(auto), { status: "saved" })
  await queue(11,10)
  await pool.query("UPDATE sandbox_credit_settings SET unit_price=80, monthly_limit=3200")
  await pool.query("UPDATE sandbox_credit_orders SET unit_price=80, amount=quantity*80")
  assert.equal(await processCreditPayments(pool), 0)
  const view = await readCreditPayments(pool, access)
  assert.equal(calls.length, 0)
  assert.equal(view.orders[0]?.state, "cancelled")
  assert.equal(view.orders[0]?.amount, 1600)
  assert.equal(view.settings.enabled, false)
  assert.equal(view.issue, "price")
  assert.equal((await readVisualWallet(pool,access)).purchasedCredits, 0)
})

test("a pending old-price purchase cannot reopen but still settles once at its original quantity", { skip: !process.env.DATABASE_URL }, async t => {
  const { pool, access, act, orders } = await fixture(t)
  const view = () => readCreditPayments(pool, access)
  assert.ok("url" in await act({ action: "buy", quantity: "20", amount: "400", requestId: randomUUID() }))
  const { id } = (await view()).orders[0]!
  await pool.query("UPDATE sandbox_credit_orders SET unit_price=80,amount=quantity*80 WHERE id=$1",[id])
  const remote = orders.get(id)!
  remote.amount = "1600"
  assert.equal((await view()).orders[0]?.resume, false)
  assert.deepEqual(await act({ action: "resume", id }), { status: "pending" })
  remote.order_status = "approved"
  assert.equal(await reconcileCreditOrder(pool,id), true)
  assert.equal(await reconcileCreditOrder(pool,id), true)
  assert.equal((await view()).orders[0]?.amount, 1600)
  assert.equal((await readVisualWallet(pool,access)).purchasedCredits, 20)
})
