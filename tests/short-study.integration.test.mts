import { fixtureOutput } from "./brand-discovery-fixture"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { currentWeek } from "../src/application/dashboard/model"
import { cabinetStudio } from "../src/infrastructure/postgres/cabinet-studio-store"
import { cabinetWeek } from "../src/infrastructure/postgres/cabinet-week-store"
import { readUsage } from "../src/infrastructure/postgres/admin-console-store"
import { readDiscovery } from "../src/infrastructure/postgres/brand-discovery-store"
import { readStrategyView } from "../src/infrastructure/postgres/social-strategy-store"
import { readPlanningRun } from "../src/infrastructure/postgres/weekly-planning-store"
import { summarizeCosts } from "../src/application/admin-console/model"
import { queueFreeResearch, runFreeResearch } from "../src/lib/brand/free-research"
import { getFreeStudy } from "../src/lib/brand/free-study"
import { note, provider } from "./short-study-fixture"

test("the short study ends with a diagnosis, resumes without paying twice and leaves planning to the subscription", { skip: !process.env.DATABASE_URL }, async t => {
  const env = { BILLING_MODE: "flitt-sandbox", OPENAI_API_KEY: "test", SOCIAL_STUDIO_ENABLED: "true" }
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
    FROM unnest(ARRAY['first','second','third','buyer']) AS id`)
  const requests: Parameters<typeof provider>[0] = []
  const steps = () => requests.map(r => r.text.format.name.replace("brand_", ""))
  const input = { name: "Workshop", website: "", notes: note, voice: "informal" }

  await t.test("a failed stage keeps the finished ones and the retry pays only for the rest", async () => {
    globalThis.fetch = provider(requests, { study_buyers: () => undefined })
    const job = await queueFreeResearch(pool, "first", "start", input)
    assert.ok(job?.diagnosis)
    await runFreeResearch(pool, job)
    const failed = await getFreeStudy(pool, "first")
    assert.equal(failed?.status, "failed")
    assert.equal(failed.stage, "buyer")
    assert.equal("flow" in failed, false)
    assert.deepEqual(steps(), ["understanding", "study_market", "study_buyers"])
    requests.length = 0
    globalThis.fetch = provider(requests)
    const again = await queueFreeResearch(pool, "first", "retry", null)
    assert.ok(again)
    await runFreeResearch(pool, again)
    assert.deepEqual(steps(), ["study_buyers", "presentation"])
    assert.deepEqual(requests.map(r => r.model), ["gpt-6.3-astra", "gpt-6.3-astra"])
  })
  await t.test("the report holds a director diagnosis and sourced peers without a strategy or post", async () => {
    const study = await getFreeStudy(pool, "first"), result = study?.result
    assert.equal(study?.status, "ready", study?.error)
    assert.equal(result?.engine, "diagnosis")
    assert.equal(result.presentation.origin, "director")
    assert.deepEqual(result.competitors.map(c => c.name), ["Second Life"])
    for (const key of ["plan","week","post","short"]) assert.ok(!(key in result))
    assert.equal((await pool.query("SELECT 1 FROM cabinet_strategy_events WHERE brand_id=$1",[study.brandId])).rowCount,0)
    assert.ok(!JSON.stringify(result).includes("invented.ge"))
    const id = (await pool.query("SELECT input#>>'{flow,id}' AS id FROM free_studies WHERE owner_id='first'")).rows[0].id
    assert.equal(await readPlanningRun(pool, "first", id), null)
    const session = await readDiscovery(pool, "first", id)
    assert.deepEqual([session?.status, session?.step], ["queued", "audiences"])
    assert.ok(!(await readStrategyView(pool, "first", study.brandId!)).latest)
  })
  await t.test("the ledger knows every stage and the price of the searches", async () => {
    const usage = await readUsage(pool, { owner: "first" })
    assert.ok(usage.every(row => row.freeStudy))
    assert.equal(usage.reduce((sum, row) => sum + (row.searches ?? 0), 0), 2)
    const rows = await pool.query("SELECT step,model,search_calls FROM model_usage WHERE owner_id='first' AND outcome='ok' ORDER BY occurred_at")
    assert.deepEqual(rows.rows.map(r => r.step).sort(), ["presentation", "study_buyers", "study_market", "understanding"])
    assert.ok(summarizeCosts(usage).usd > 0.02)
  })
  await t.test("without the search the study is still complete", async () => {
    requests.length = 0
    globalThis.fetch = provider(requests, { study_market: () => undefined, presentation: () => undefined })
    const job = await queueFreeResearch(pool, "second", "start", input)
    await runFreeResearch(pool, job!)
    const done = await getFreeStudy(pool, "second")
    assert.equal(done?.status, "ready", done?.error)
    assert.equal(done.result?.engine,"diagnosis")
    assert.deepEqual(done.result.competitors, [])
    assert.equal(done.result.presentation.origin,"research")
  })
  await t.test("after payment the same discovery continues and the first week starts empty", async () => {
    const study = (await getFreeStudy(pool, "first"))!, workspace = (await pool.query("SELECT id FROM workspaces WHERE owner_user_id='first'")).rows[0].id
    await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period,checked_at)
      VALUES('paid',$1,'solo','month',24900,'approved',now(),now()+interval '1 month','solo','month',now())`, [workspace])
    const form = new FormData(); form.set("action", "studio.read"); form.set("id", study.brandId!)
    const work: (() => Promise<void>)[] = []
    requests.length = 0
  const mock = (step: string) => (r: { input: string }) => fixtureOutput({ step, input: JSON.parse(r.input) } as BrandModelCall)
  globalThis.fetch = provider(requests, {
    market_review: () => ({local:[],international:[]}),
    audiences: mock("audiences"), profiles: mock("profiles"), envelope: mock("envelope"),
    buyer_decision: () => ({ decisions: [{
      offerKeys: ["o1"], priceIds: [], buyer: "ნივთის მფლობელი", question: "შევაკეთო თუ არა?",
      alternatives: ["ახლით ჩანაცვლება"], noPurchase: "ნივთის შენახვა", value: "ძველი ნივთის შენარჩუნება",
      priceReasoning: "ფასს ოსტატი აზუსტებს", trust: "ფაქტურის შემოწმება", timing: "როცა ნივთი დაზიანდა",
      marketComparison: "გამძლეობის და ფასის შედარება", firstTest: "შეკითხვები ფოტოებით", disconfirm: "არ არის დაინტერესება",
    }] }),
  })
    const body = await (await cabinetStudio(pool, "first", form, job => { work.push(job) })).json()
    assert.equal(body.study.status, "queued")
    assert.ok(!body.strategy)
    assert.equal(work.length, 1)
    await work[0]!()
    assert.deepEqual(steps(), ["market_review","audiences","buyer_decision","profiles","envelope","presentation"])
    const paid = await (await cabinetStudio(pool, "first", form, job => { work.push(job) })).json()
    assert.equal(paid.study.status, "ready")
    assert.equal(paid.study.presentation.origin, "director")
    assert.ok(!paid.strategy)
    assert.equal(work.length,1)
    assert.equal(requests[0]!.model,"gpt-6.3-astra")
    assert.equal(study.result?.engine, "diagnosis")
    assert.deepEqual(JSON.parse(requests[0]!.input).previousLeads,
      study.result.competitors.map(({name,url})=>({name,url})))
    const week = await cabinetWeek(pool, "first", study.brandId!, currentWeek(), { action: "read" })
    assert.ok(!week?.plan?.items?.length)
  })

  await t.test("another account may study the same site, because a stranger could have typed it first", async () => {
    const site = { name: "UNDA", website: "https://unda.example.com/", notes: note }
    assert.ok(await queueFreeResearch(pool, "third", "start", site))
    assert.ok(await queueFreeResearch(pool, "buyer", "start", site))
    assert.equal(await queueFreeResearch(pool, "buyer", "start", { ...site, website: "https://other.example.com/" }), null, "one study per account")
  })
})
