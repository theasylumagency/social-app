import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { renderToStaticMarkup } from "react-dom/server"
import { imageAmount, imageCharge, summarizeImages, type ImageAttempt } from "../src/application/admin-console/image-costs"
import { ImageCosts } from "../src/app/admin/image-costs"
import { generateImageFromPrompt, type ImageMetering } from "../src/infrastructure/openai/image-generation"
import { readImageCosts } from "../src/infrastructure/postgres/image-costs"
import { readMoney, readMonthCosts } from "../src/infrastructure/postgres/admin-console-store"
import { parseVisualInput } from "../src/application/visuals/input"
import { readVisualPolicy } from "../src/application/visuals/policy"
import { createPendingVisualGeneration } from "../src/infrastructure/postgres/visual-generation-store"
import { runVisualGeneration } from "../src/application/visuals/generate"
import { monthRange } from "../src/application/admin-console/model"
import { MoneyView } from "../src/app/admin/views"

const model = "gpt-image-2.5-sunburst"
const attempt = (data: Partial<ImageAttempt> = {}): ImageAttempt => ({
  owner: "a", brand: "first", name: "RODO", day: "2026-12-24", model, quality: "medium", aspect: "1:1",
  input: 1_000, output: 439, billed: null, rate: 2.5, delivered: true, used: true, sandbox: true, debited: true, ...data,
})
const near = (value: number | null | undefined, target: number) =>
  assert.ok(value != null && Math.abs(value - target) < 1e-10, String(value))

test("series labels are optional, normalized and bounded", () => {
  const base = { requestId: randomUUID(), prompt: "sample" }
  assert.deepEqual(parseVisualInput({ ...base, project: "  " }), parseVisualInput(base))
  assert.equal(parseVisualInput({ ...base, project: "  ვალიკო  \n  2 " }).project, "ვალიკო 2")
  assert.equal(parseVisualInput({ ...base, project: "ა".repeat(60) }).project?.length, 60)
  for (const project of ["ა".repeat(61), "x\u0000", "x\u202e", 1, []])
    assert.throws(() => parseVisualInput({ ...base, project }), { code: "invalid_input" })
})

test("actual calls use metered tokens and dated tariffs, a reconciled amount takes priority", () => {
  near(imageCharge(attempt()).usd, 0.01817)
  const confirmed = imageCharge(attempt({ billed: "0.025", input: null }))
  assert.deepEqual(confirmed, { confirmed: true, usd: 0.025 })
  assert.equal(imageCharge(attempt({ billed: "0" })).usd, 0)
  assert.equal(imageCharge(attempt({ model: "unpriced" })).usd, null)
  assert.equal(imageCharge(attempt({ input: null })).usd, null)
  assert.equal(imageCharge(attempt({ output: "5" })).usd, null)
})

test("distinct owners, brands, retries, sandbox and historical GEL conversions", () => {
  const result = summarizeImages([
    attempt({ billed: "0.05", rate: 2 }),
    attempt({ billed: "0.15", rate: 3, brand: "second", name: "ვალიკო", used: false }),
    attempt({ billed: "0.20", delivered: false, used: false, debited: false }),
    attempt({ billed: "0.50", owner: "b", brand: "third", name: "UNDA", sandbox: false, used: false }),
  ])
  assert.equal(result.byOwner.length, 2)
  assert.equal(result.byOwner.find(o => o.summary.key === "a")?.brands.length, 2)
  assert.equal(result.all.calls, 4)
  assert.equal(result.test.calls, 3)
  assert.equal(result.test.credits, 2)
  near(imageAmount(result.test)?.usd, 0.40)
  near(imageAmount(result.all)?.gel, 2.30)
  near(imageAmount(result.all, result.all.delivered)?.usd, 0.30)
  near(imageAmount(result.all, result.all.used)?.usd, 0.90)
  near(imageAmount(result.all, result.all.calls)?.usd, 0.225)
  near(result.perOwner?.usd, 0.45)
})

test("missing costs show lower bounds and suppress averages only for affected groups", () => {
  const result = summarizeImages([attempt({ used: null }), attempt({ owner: "b", output: null })])
  assert.equal(result.all.untracked, 1)
  assert.equal(imageAmount(result.all)?.incomplete, true)
  assert.equal(imageAmount(result.all, result.all.delivered), null)
  assert.equal(result.perOwner, null)
  near(imageAmount(result.byOwner[0]!.summary, 1)?.usd, 0.01817)
  assert.equal(imageAmount(result.byOwner[1]!.summary), null)
  assert.equal(imageAmount(result.byOwner[0]!.summary, 0), null)
  assert.equal(imageAmount(summarizeImages([attempt({ rate: null })]).all)?.gel, null)
  assert.equal(imageAmount(summarizeImages([]).all), null)
})

test("admin view labels sandbox spend, incomplete amounts and used assets", () => {
  const images = summarizeImages([attempt(), attempt({ brand: "second", name: "ვალიკო", output: null })])
  const html = renderToStaticMarkup(ImageCosts({ images, people: new Map(), month: "2026-12", pilot: false }))
  for (const part of ["RODO", "ვალიკო", "სატესტო გადახდების შემოსავალი · 0 ₾", "უცნობი ხარჯი", "≥", "images=pilot"]) assert.ok(html.includes(part), part)
})

test("metered provider response survives a later image validation failure", async () => {
  const charges: ImageMetering[] = []
  const usage = { input_tokens: 50, output_tokens: 120 }
  await assert.rejects(generateImageFromPrompt({ prompt: "fixture", model, quality: "medium", aspectRatio: "1:1" }, {
    apiKey: "test", fetch: async () => Response.json({ data: [], usage, model: model + "-2026-12-20" }, { headers: { "x-request-id": "req-evidence" } }),
    onMetering: value => charges.push(value),
  }))
  assert.deepEqual(charges.at(-1), { requestId: "req-evidence", usage, model: model + "-2026-12-20" })
  await assert.rejects(generateImageFromPrompt({ prompt: "fixture", model, quality: "medium", aspectRatio: "1:1" }, {
    apiKey: "test", fetch: async () => Response.json({ error: { message: "private error" }, usage }, { status: 400 }),
    onMetering: value => charges.push(value),
  }))
  assert.deepEqual(charges.at(-1), { requestId: null, usage, model })
})

test("PostgreSQL: sandbox expenses survive expiry, periods do not overlap and credit debits never multiply", {
  skip: !process.env.DATABASE_URL || process.env.IMAGE_COST_PG_TEST !== "1",
}, async t => {
  const schema = "image_test_" + randomUUID().replaceAll("-", "")
  const db = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
  t.after(async () => { try { await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`) } finally { await db.end() } })
  await db.query(`CREATE SCHEMA "${schema}"; SET search_path = "${schema}"`)
  const dir = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) await db.query(await readFile(new URL(file, dir), "utf8"))
  await db.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('a','Test','a@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('w','a');
    INSERT INTO brands(id,workspace_id,created_at) VALUES ('b','w',now());
    INSERT INTO brand_profiles(brand_id,name) VALUES ('b','RODO');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,demo_expired_at)
      VALUES ('order','w','solo','month',24900,'approved','2026-12-20T00:00:00+04','2027-01-20T00:00:00+04','2027-01-20T00:00:00+04')`)
  const months = { from: "2026-12-01T00:00:00+04", to: "2027-01-01T00:00:00+04" }
  for (const [day, ok] of [["2026-12-31T23:59:59+04",true],["2027-01-01T00:00:00+04",false]] as const) {
    const id = randomUUID()
    await db.query(`INSERT INTO visual_generations(id,workspace_id,brand_id,request_id,request_fingerprint,prompt,model,quality,aspect_ratio,
      request_kind,status,started_at) VALUES ($1,'w','b',$2,'fixture','fixture',$3,'medium','1:1','generate','pending',$4)`,
    [id, randomUUID(), model, day])
    await db.query(`UPDATE visual_generations SET status=$1,completed_at=$2,metadata=$3 WHERE id=$4`, [
      ok ? "succeeded" : "failed", day, { usage: { input_tokens: 1000, output_tokens: 439 }, exchange: { rate: 2.5 }, ...(ok ? { firstAttachedAt: day } : {}) }, id,
    ])
    if (ok) await db.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,generation_id)
      VALUES($1,'w',-1,'generation_success',$2)`, [randomUUID(), id])
  }
  const december = await readImageCosts(db, months)
  assert.equal(december.all.calls, 1)
  assert.equal(december.test.credits, 1)
  assert.equal(december.test.used, 1)
  near(imageAmount(december.all)?.gel, 0.01817 * 2.5)
  const pilot = await readImageCosts(db, months, true)
  assert.equal(pilot.test.calls, 2)
  assert.equal(pilot.all.delivered, 1)
  near(imageAmount(pilot.all, pilot.all.delivered)?.usd, 0.03634)
  assert.equal((await db.query("SELECT 1 FROM model_usage WHERE stage='images'")).rowCount, 2)
  const dec = monthRange("2026-12", new Date("2027-02-01T00:00:00Z"))
  const nov = monthRange("2026-11", new Date("2027-02-01T00:00:00Z"))
  near((await readMonthCosts(db, dec, nov)).summary.usd, 0.01817)
  await db.query(`INSERT INTO sandbox_credit_orders(id,workspace_id,merchant_id,request_id,automatic,quantity,unit_price,
      amount,period_start,period_end,state,checked_at) VALUES ('test','w','1549901',$1,false,20,80,1600,now(),now()+interval '1 month','approved',now())`,
    [randomUUID()])
  const money = await readMoney(db)
  assert.equal(money.recent.length, 0)
  assert.equal(money.testOrders.length, 1)
  assert.equal(money.testCredits.amount, "1600")
  const html = renderToStaticMarkup(MoneyView({ ...money, testing: true }))
  assert.ok(html.includes("მიღებული შემოსავალი 0 ₾"))
  // A successful provider response lost before storage is paid work with no delivery or debit.
  await db.query(`UPDATE sandbox_checkouts SET access_plan='solo',access_period='month',demo_expired_at=NULL,cycle_start=now()-interval '1 day',cycle_end=now()+interval '29 days'`)
  const access = { userId: "a", workspaceId: "w" }, requested = "image-alias"
  const policy = readVisualPolicy({ VISUAL_MODE: "test", OPENAI_IMAGE_MODEL: requested })
  const input = parseVisualInput({ requestId: randomUUID(), prompt: "fixture", brandId: "b", project: " ვალიკო " })
  const { id } = await createPendingVisualGeneration(db, access, input, policy)
  assert.equal((await createPendingVisualGeneration(db, access, input, policy)).id, id)
  await assert.rejects(createPendingVisualGeneration(db, access, { ...input, project: "other" }, policy), { code: "idempotency_conflict" })
  const { id: delivered } = await createPendingVisualGeneration(db, access, { ...input, requestId: randomUUID() }, policy)
  await runVisualGeneration(db, id, async (_claim, options) => {
    options?.onMetering?.({ requestId: "lost-image", usage: { input_tokens: 31, output_tokens: 1078 }, model })
    throw Error("malformed WebP")
  })
  await runVisualGeneration(db, delivered, async () => ({
    providerRequestId: "success", providerAssetId: null, providerCostUsd: null, width: 1, height: 1, content: Buffer.from("fixture"),
    metadata: { returnedModel: model, usage: { input_tokens: 50, output_tokens: 120 } },
  }))
  const result = await db.query(`SELECT m.input_tokens, m.output_tokens, m.model, g.metadata->>'requestedModel' AS requested, m.outcome, g.provider_request_id
     FROM model_usage m JOIN visual_generations g ON g.id::text=m.id WHERE g.id IN ($1,$2) ORDER BY m.outcome`, [id, delivered])
  assert.deepEqual(result.rows, [
    { input_tokens: "31", output_tokens: "1078", model, requested, outcome: "failed", provider_request_id: "lost-image" },
    { input_tokens: "50", output_tokens: "120", model, requested, outcome: "ok", provider_request_id: "success" },
  ])
  assert.equal((await db.query("SELECT 1 FROM visual_credit_ledger WHERE generation_id=$1", [id])).rowCount, 0)
  const summary = await readImageCosts(db, { from: "2000-01-01", to: "2100-01-01" })
  assert.equal(summary.all.calls, 4)
  const brands = summary.byOwner[0]!.brands
  assert.equal(brands.length, 2)
  assert.equal(brands.find(b => b.label === "RODO")?.calls, 2)
  const valiko = brands.find(b => b.label === "RODO · ვალიკო")
  assert.equal(valiko?.calls, 2)
  assert.equal(valiko?.delivered, 1)
})
