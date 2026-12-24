// Deployment probe. No provider requests, card operations, wallet seeding,
// checkout polling or customer identifiers. Environment checks do not attest
// to OpenAI account quota or model access.
import { Pool } from "pg"
import { monthRange, summarizeCosts, tbilisiDay } from "../src/application/admin-console/model"
import { priceFor } from "../src/application/admin-console/prices"
import { readVisualPolicy, assertVisualEnabled } from "../src/application/visuals/policy"
import { readUsage } from "../src/infrastructure/postgres/admin-console-store"
import { readImageCosts } from "../src/infrastructure/postgres/image-costs"
import { merchantId } from "../src/lib/billing/flitt.mjs"
import { sandboxStore } from "../src/lib/billing/orders"

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10_000,
  options: "-c default_transaction_read_only=on -c statement_timeout=20000" })
const report = (key: string, value: boolean | number) => console.log(`CREDITS_${key}=${Number(value)}`)
function configured(check: () => unknown) {
  try { check(); return true } catch { return false }
}
let step = "CONFIG"
try {
  const now = new Date()
  const month = monthRange(null, now)
  const merchant = configured(() => merchantId())
  const vault = /^[a-f0-9]{64}$/i.test(process.env.FLITT_VAULT_KEY || "")
  const policy = readVisualPolicy()
  const images = configured(() => assertVisualEnabled(policy, process.env.OPENAI_API_KEY))
  const priced = !!priceFor(policy.model, tbilisiDay(now))
  report("SANDBOX_CONFIGURED", merchant)
  report("VAULT_CONFIGURED", vault)
  report("OPENAI_CONFIGURED", images)
  report("IMAGE_TARIFF_KNOWN", priced)
  if (!process.env.DATABASE_URL) throw Error()
  step = "DATABASE"
  const db = await pool.connect()
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    const { rows: [state] } = await db.query<{ trigger_ok: boolean; orders: number; refills: number }>(`
      SELECT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='visual_generations'::regclass
        AND tgname='model_usage_images' AND tgenabled IN ('O','A')) AS trigger_ok,
        (SELECT count(*)::int FROM sandbox_credit_orders WHERE state='approved' AND checked_at IS NOT NULL) AS orders,
        (SELECT count(*)::int FROM sandbox_credit_settings WHERE enabled) AS refills`)
    if (!state) throw Error()
    report("USAGE_TRIGGER", state.trigger_ok)
    report("APPROVED_ORDERS", state.orders)
    report("ENABLED_REFILLS", state.refills)
    step = "RENEWAL"
    const proof = merchant && await sandboxStore(pool).renewalReady(db)
    report("RENEWAL_PROOF", proof)
    report("RENEWAL_READY", proof && vault)
    step = "MONTH"
    const usage = summarizeCosts(await readUsage(db, month))
    const ledger = usage.byStage.find(row => row.key === "images")
    const { all, test } = await readImageCosts(db, month)
    report("MONTH_IMAGE_CALLS", all.calls)
    report("MONTH_SANDBOX_CALLS", test.calls)
    report("MONTH_UNKNOWN_COSTS", all.unknown)
    report("MONTH_LEDGER_MATCH", (ledger?.calls ?? 0) === all.calls)
    step = "PILOT"
    const pilot = await readImageCosts(db, month, true)
    report("PILOT_IMAGE_CALLS", pilot.all.calls)
    report("PILOT_UNKNOWN_COSTS", pilot.all.unknown)
    const totals = [usage.usd, all.usd, test.usd, pilot.all.usd]
    if (!totals.every(n => Number.isFinite(n) && n >= 0) || test.calls > all.calls
      || test.usd > all.usd || pilot.all.calls !== pilot.test.calls || pilot.all.usd !== pilot.test.usd) throw Error()
    report("COSTS_VALID", true)
    step = "REQUIREMENTS"
    if (!merchant || !images || !priced || !state.trigger_ok) throw Error()
  } finally {
    try { await db.query("ROLLBACK") } finally { db.release() }
  }
  console.log("CREDITS_CHECK_OK")
} catch {
  // Never print error details, which can contain connection strings or rows.
  console.log(`CREDITS_FAILED_${step}=1`)
  console.log("CREDITS_CHECK_FAILED")
  process.exitCode = 1
} finally { await pool.end() }
