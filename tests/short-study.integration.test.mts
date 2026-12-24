import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { currentWeek } from "../src/application/dashboard/model"
import { cabinetStudio } from "../src/infrastructure/postgres/cabinet-studio-store"
import { cabinetWeek } from "../src/infrastructure/postgres/cabinet-week-store"
import { applyAdminAction, readPerson, readUsage, releaseClaim } from "../src/infrastructure/postgres/admin-console-store"
import { readDiscovery } from "../src/infrastructure/postgres/brand-discovery-store"
import { readStrategyView } from "../src/infrastructure/postgres/social-strategy-store"
import { readPlanningRun } from "../src/infrastructure/postgres/weekly-planning-store"
import { monthRange, summarizeCosts } from "../src/application/admin-console/model"
import { guaranteeUsed, ownerGuaranteeUsed, recordRefund, studyTaken } from "../src/lib/brand/claims"
import { sandboxStore } from "../src/lib/billing/orders"
import { queueFreeResearch, runFreeResearch } from "../src/lib/brand/free-research"
import { getFreeStudy } from "../src/lib/brand/free-study"
import { note, provider } from "./short-study-fixture"

test("the short study ends with a post, resumes without paying twice and leaves planning to the subscription", { skip: !process.env.DATABASE_URL }, async t => {
  const env = { BILLING_MODE: "flitt-sandbox", OPENAI_API_KEY: "test", SOCIAL_STUDIO_ENABLED: "true", BETTER_AUTH_SECRET: "test-secret-for-brand-claims-0123456789" }
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]])), realFetch = globalThis.fetch
  Object.assign(process.env, env)
  const admin = new Pool({ connectionString: process.env.DATABASE_URL }), schema = "test_short_study_" + randomUUID().replaceAll("-", "")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => {
    globalThis.fetch = realFetch
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value
    await pool.end(); await admin.query("DROP SCHEMA " + schema + " CASCADE"); await admin.end()
  })
  const path = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(path)).filter(s => s.endsWith(".sql")).sort()) await pool.query(await readFile(new URL(file, path), "utf8"))
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") SELECT id,id,id||'@example.test',true
    FROM unnest(ARRAY['first','second','third','buyer','again']) AS id`)
  const requests: Parameters<typeof provider>[0] = []
  const steps = () => requests.map(r => r.text.format.name.replace("brand_", ""))
  const input = { name: "Workshop", website: "", notes: note, voice: "informal" }

  await t.test("a failed stage keeps the finished ones and the retry pays only for the rest", async () => {
    globalThis.fetch = provider(requests, { study_post: () => undefined })
    const job = await queueFreeResearch(pool, "first", "start", input)
    assert.ok(job?.short)
    await runFreeResearch(pool, job)
    const failed = await getFreeStudy(pool, "first")
    assert.equal(failed?.status, "failed")
    assert.equal(failed.stage, "post")
    assert.equal("flow" in failed, false)
    assert.deepEqual(steps(), ["understanding", "study_market", "study_buyers", "social_strategy", "study_post"])
    requests.length = 0
    globalThis.fetch = provider(requests)
    const again = await queueFreeResearch(pool, "first", "retry", null)
    assert.ok(again)
    await runFreeResearch(pool, again)
    assert.deepEqual(steps(), ["study_post", "study_editor"])
    assert.deepEqual(requests.map(r => r.model), ["gpt-6.3-astra", "gpt-6.2-sol"])
  })
  await t.test("the report holds buyers, grounded competitors, a strategy and one edited post, without a week", async () => {
    const study = await getFreeStudy(pool, "first"), result = study?.result
    assert.equal(study?.status, "ready", study?.error)
    assert.equal(result?.engine, "short")
    assert.equal(result.short?.buyers.length, 2)
    assert.deepEqual(result.short.competitors.map(c => c.name), ["Second Life"])
    assert.match(result.short.post.caption, /მხოლოდ ძაფი შეიცვალა/)
    assert.equal(result.short.ideas.length, 2)
    assert.deepEqual(result.week.items, [])
    assert.ok(!JSON.stringify(result).includes("invented.ge"))
    const id = (await pool.query("SELECT input#>>'{flow,id}' AS id FROM free_studies WHERE owner_id='first'")).rows[0].id
    assert.equal(await readPlanningRun(pool, "first", id), null)
    const session = await readDiscovery(pool, "first", id)
    assert.deepEqual([session?.status, session?.step], ["queued", "audiences"])
    assert.equal((await readStrategyView(pool, "first", study.brandId!)).latest?.status, "proposed")
  })
  await t.test("the ledger knows every stage and the price of the searches", async () => {
    const usage = await readUsage(pool, { owner: "first" })
    assert.ok(usage.every(row => row.freeStudy))
    assert.equal(usage.reduce((sum, row) => sum + (row.searches ?? 0), 0), 2)
    const rows = await pool.query("SELECT step,model,search_calls FROM model_usage WHERE owner_id='first' AND outcome='ok' ORDER BY occurred_at")
    assert.deepEqual(rows.rows.map(r => r.step).sort(), ["social_strategy", "study_buyers", "study_editor", "study_market", "study_post", "understanding"])
    assert.ok(summarizeCosts(usage).usd > 0.02)
  })
  await t.test("without the search the study is still complete", async () => {
    requests.length = 0
    globalThis.fetch = provider(requests, { study_market: () => undefined, study_editor: () => undefined })
    const job = await queueFreeResearch(pool, "second", "start", input)
    await runFreeResearch(pool, job!)
    const done = await getFreeStudy(pool, "second")
    assert.equal(done?.status, "ready", done?.error)
    assert.deepEqual(done.result?.short?.competitors, [])
    assert.equal(done.result.short.searchedAt, "")
    assert.match(done.result.short.post.caption, /ძაფი შეიცვალა/)
  })
  await t.test("after payment the same discovery continues and the first week starts empty", async () => {
    const study = (await getFreeStudy(pool, "first"))!, workspace = (await pool.query("SELECT id FROM workspaces WHERE owner_user_id='first'")).rows[0].id
    await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period,checked_at)
      VALUES('paid',$1,'solo','month',24900,'approved',now(),now()+interval '1 month','solo','month',now())`, [workspace])
    const form = new FormData(); form.set("action", "studio.read"); form.set("id", study.brandId!)
    const work: (() => Promise<void>)[] = []
    requests.length = 0
    globalThis.fetch = provider(requests)
    const body = await (await cabinetStudio(pool, "first", form, job => { work.push(job) })).json()
    assert.equal(body.study.status, "queued")
    assert.equal(body.strategy.status, "proposed")
    assert.equal(work.length, 1)
    await work[0]!()
    assert.deepEqual(steps().slice(0, 1), ["audiences"])
    const week = await cabinetWeek(pool, "first", study.brandId!, currentWeek(), { action: "read" })
    assert.ok(week)
    assert.ok(week.plan)
  })

  const site = { name: "UNDA", website: "https://unda.example.com/", notes: note }
  await t.test("one free study per site, also for older studies, until an administrator allows another", async () => {
    assert.ok(await queueFreeResearch(pool, "third", "start", site))
    const buyer = (await pool.query("INSERT INTO workspaces(id,owner_user_id) VALUES('wbuyer','buyer') RETURNING id")).rows[0].id
    assert.equal(await studyTaken(pool, buyer, "https://www.unda.example.com/"), true)
    assert.equal(await queueFreeResearch(pool, "buyer", "start", site), null)
    assert.equal(await getFreeStudy(pool, "buyer"), null)
    // The rule outlives the account that used it.
    await pool.query("DELETE FROM free_studies WHERE owner_id='third'")
    await pool.query("UPDATE brand_claims SET workspace_id=NULL")
    assert.equal(await studyTaken(pool, buyer, site.website), true)
    assert.equal(await releaseClaim(pool, "admin@unda.pro", "study", { site: "other.example.com" }), false)
    assert.equal(await releaseClaim(pool, "admin@unda.pro", "study", { site: "unda.example.com" }), true)
    assert.ok(await queueFreeResearch(pool, "buyer", "start", site))
    assert.equal(await studyTaken(pool, null, site.website), true)
    // A study from before the rule has no claim of its own.
    await pool.query("DELETE FROM brand_claims")
    assert.equal(await studyTaken(pool, "another", site.website), true)
    assert.equal(await releaseClaim(pool, "admin@unda.pro", "study", { site: "https://unda.example.com" }), true)
    assert.equal(await studyTaken(pool, "another", site.website), false)
    assert.equal((await pool.query("SELECT count(*)::int n FROM admin_actions WHERE action='claim.study'")).rows[0].n, 2)
  })
  await t.test("a second account of a refunded brand sees that the guarantee is used", async () => {
    await pool.query(`INSERT INTO workspaces(id,owner_user_id) VALUES('wagain','again');
      INSERT INTO brands(id,workspace_id,created_at) VALUES('bagain','wagain',now());
      INSERT INTO brand_profiles(brand_id,name,website,notes,site_state) VALUES('bagain','UNDA','https://www.unda.example.com/','','existing')`)
    assert.equal(await ownerGuaranteeUsed(pool, "again", true), false)
    await recordRefund(pool, "wbuyer", true)
    assert.equal(await guaranteeUsed(pool, "wbuyer", true), false, "the account that was refunded keeps its own first-subscription rule")
    assert.equal(await guaranteeUsed(pool, "wagain", true), true)
    assert.equal(await guaranteeUsed(pool, "wagain", false), false, "a test refund never uses up a real guarantee")
    // The refund button is refused on the server too, not only hidden.
    await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period,checked_at)
      VALUES('again-paid','wagain','solo','month',24900,'approved',now(),now()+interval '1 month','solo','month',now())`)
    const store = sandboxStore(pool, { checkout: async () => { throw Error("unused") }, status: async () => "approved" })
    assert.equal(await store.manage("again", "again-paid", "refund"), false)
    const month = monthRange(null)
    assert.equal((await readPerson(pool, "again", month))?.guaranteeUsed, true)
    assert.equal(await releaseClaim(pool, "admin@unda.pro", "refund", { owner: "again" }), true)
    assert.equal((await readPerson(pool, "again", month))?.guaranteeUsed, false)
    assert.equal(await store.manage("again", "again-paid", "refund"), true)
    await recordRefund(pool, "wbuyer", false)
    assert.equal(await guaranteeUsed(pool, "wagain", false), true)
    // A connected page identifies a business that has no site.
    await pool.query(`UPDATE brand_profiles SET website='' WHERE brand_id='bagain'`)
    assert.equal(await guaranteeUsed(pool, "wagain", false), false)
    assert.equal(await applyAdminAction(pool, "admin@unda.pro", "payment.reviewed", "0".repeat(64)), false)
  })
})
