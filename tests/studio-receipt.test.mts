import test from "node:test"
import assert from "node:assert/strict"
import { createRequire, Module } from "node:module"
import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import type { Membership } from "../src/lib/billing/orders"
import type { OfferView } from "../src/lib/billing/offers"
import { STUDIO_RECEIPT_COOKIE, studioReceipt, studioReturnCookie } from "../src/lib/billing/studio-receipt"

const payment = randomUUID()
const offerId = randomUUID()
const row = { workspace: "workspace", brand: "sample", plan: "studio", amount: 899,
  start: new Date("2026-12-28T22:30:00Z"), end: new Date("2027-01-28T22:30:00Z") }
const offer = { id: offerId, code: randomUUID(), catalog: true, plan: row.plan, amount: row.amount, extra: 1,
  unit: "months", duration: 1, status: "active", startsAt: row.start, endsAt: row.end, ready: true,
  expiresAt: row.end, paymentId: null } satisfies OfferView
const membership = { workspace_id: row.workspace, merchant_id: "bog", id: "offer-" + offerId, state: "approved",
  amount: row.amount, access_plan: row.plan, cycle_start: row.start, cycle_end: row.end } as Membership
let visible = true
const pool = { query: async (sql: string, params: unknown[]) => {
  const valid = /^\s*SELECT/.test(sql) && params[0] === payment && params[1] === "owner" && params[2] === offerId
  return { rows: valid && visible ? [row] : [] }
} } as unknown as Pool

test("a fresh study receipt rechecks ownership, confirmed order, selected brand and current term", async () => {
  const cookie = await studioReturnCookie(pool, "owner", payment, offer)
  assert.equal(cookie, STUDIO_RECEIPT_COOKIE + "=" + payment + "; Path=/cabinet; Max-Age=600; HttpOnly; Secure; SameSite=Lax")
  const message = await studioReceipt(pool, "owner", "sample", membership, payment)
  assert.match(message!, /8,99 ₾ · Manager/)
  assert.match(message!, /29 .*2026 .*29 .*2027/)
  assert.doesNotMatch(message!, /899|offer-|workspace/)
  for (const value of [undefined, "", "payment", randomUUID(), payment + "; Path=/"])
    assert.equal(await studioReceipt(pool, "owner", "sample", membership, value), null)
  assert.equal(await studioReceipt(pool, "other", "sample", membership, payment), null)
  assert.equal(await studioReceipt(pool, "owner", "other", membership, payment), null)
  for (const change of [{ id: "offer-" + randomUUID() }, { workspace_id: "different" }, { amount: 89900 },
    { merchant_id: "grant" }, { access_plan: "agency" }, { cycle_end: new Date(0) },
    { refund_requested_at: new Date() }, { replaces: "previous" }, { renewal_of: "original" }])
    assert.equal(await studioReceipt(pool, "owner", "sample", { ...membership, ...change }, payment), null)
  for (const status of ["processing", "review", "refund_pending", "refunded"] as const)
    assert.equal(await studioReturnCookie(pool, "owner", payment, { ...offer, status }), null)
  for (const query of [async () => ({ rows: [row, row] }), async () => { throw new Error("unavailable") }]) {
    const uncertain = { query } as unknown as Pool
    assert.equal(await studioReturnCookie(uncertain, "owner", payment, offer), null)
    assert.equal(await studioReceipt(uncertain, "owner", "sample", membership, payment), null)
  }
})

test("the bank return keeps pending and ambiguous payments on subscriptions and ignores browser hints", async t => {
  const require = createRequire(import.meta.url)
  const before = process.env.BETTER_AUTH_URL
  process.env.BETTER_AUTH_URL = "https://app.example.test"
  t.after(() => {
    visible = true
    if (before === undefined) delete process.env.BETTER_AUTH_URL
    else process.env.BETTER_AUTH_URL = before
  })
  function replace(name: string, exports: object) {
    const path = require.resolve(name), old = require.cache[path]
    require.cache[path] = Object.assign(new Module(path), { filename: path, exports, loaded: true })
    t.after(() => { if (old) require.cache[path] = old; else delete require.cache[path] })
  }
  let result: OfferView = offer
  replace("../src/app/_server/auth", {currentSession: () => ({ user: { id: "owner", emailVerified: true } })})
  replace("../src/app/_server/database", {getDatabasePool: () => pool})
  replace("../src/lib/billing/offers", {getPayment: () => result})
  const route = require("../src/app/payment/bog/[id]/route") as { GET: (r:Request, c:{params:Promise<{id:string}>})=>Promise<Response> }
  const visit = () => route.GET(new Request("https://app.example.test/payment/bog/"+payment+"?status=active&from=payment"),
    {params:Promise.resolve({id:payment})})
  const response = await visit()
  assert.equal(response.status,303)
  assert.equal(response.headers.get("location"),"https://app.example.test/cabinet?tab=brand&from=payment")
  assert.match(response.headers.get("cache-control")!,/no-store/)
  assert.match(response.headers.get("set-cookie")!,/HttpOnly; Secure; SameSite=Lax/)
  visible = false
  assert.equal(await studioReceipt(pool,"owner","sample",membership,payment),null)
  for (const status of ["active","processing","review"] as const) {
    result = { ...offer, status }
    const fallback = await visit()
    assert.match(fallback.headers.get("location")!,/tab=subscription&plan=studio&extra=1/)
    assert.equal(fallback.headers.get("set-cookie"),null)
  }
})
