import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import test from "node:test"
import type { Pool } from "pg"
import { monthRange } from "../src/application/admin-console/model"
import { applyAdminAction, listPeople, readLog, readMonthCosts, readToday, readUsage } from "../src/infrastructure/postgres/admin-console-store"
import { recordDirectUsage } from "../src/infrastructure/postgres/model-usage-store"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { socialDeliveryFixture } from "./social-delivery-fixture"

const terra = "gpt-5.6-terra", at = "2026-12-10T10:00:00Z", month = monthRange("2026-12", new Date("2026-12-22T00:00:00Z"))
const tokens = (input: number, output: number, cached = 0, written = 0) =>
  ({ input_tokens: input, output_tokens: output, input_tokens_details: { cached_tokens: cached, cache_write_tokens: written } })
const digest = (value: string) => createHash("sha256").update(value).digest("hex")

async function week(pool: Pool, owner = "owner", brand = "brand") {
  const id = randomUUID()
  await pool.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
    VALUES($1,$2,$3,'2026-12-07',1,'ready','ready','{}')`, [id, owner, brand])
  return id
}
const answer = (pool: Pool, run: string, step: string, usage: unknown, errors: unknown = [], when = at) =>
  pool.query("INSERT INTO weekly_planning_model_runs VALUES($1,$2,$3,'v1',$4,'h',1000,$5,$6,$7)", [randomUUID(), run, step, terra, JSON.stringify(usage), JSON.stringify(errors), when])
const ledger = async (pool: Pool) => (await pool.query(`SELECT stage,step,outcome,free_study,metered,input_tokens::int AS input,cached_tokens::int AS cached,
  cache_write_tokens::int AS written,output_tokens::int AS output,owner_id,brand_id FROM model_usage ORDER BY stage,step`)).rows

test("every new model answer enters the ledger once, with its stage and outcome", async t => {
  const { pool } = await socialDeliveryFixture(t)
  const run = await week(pool)
  await answer(pool, run, "weekly_strategy", tokens(1000, 200, 400, 100))
  await answer(pool, run, "post_writer", tokens(500, 50), ["ტექსტი ძალიან გრძელია"])
  await answer(pool, run, "idea_judge", null, [JSON.stringify({ kind: "timeout" })])
  const base = { free_study: false, owner_id: "owner", brand_id: "brand" }
  assert.deepEqual(await ledger(pool), [
    { ...base, stage: "ideas", step: "idea_judge", outcome: "failed", metered: false, input: 0, cached: 0, written: 0, output: 0 },
    { ...base, stage: "posts", step: "post_writer", outcome: "rejected", metered: true, input: 500, cached: 0, written: 0, output: 50 },
    { ...base, stage: "week", step: "weekly_strategy", outcome: "ok", metered: true, input: 1000, cached: 400, written: 100, output: 200 },
  ])
  // Malformed counts are not a reason to lose a paid answer.
  await answer(pool, run, "objective", { input_tokens: "many", output_tokens: -5 })
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM weekly_planning_model_runs")).rows[0].n, 4)
})

test("an accounting error never blocks the answer itself", async t => {
  const { pool } = await socialDeliveryFixture(t)
  const run = await week(pool)
  await pool.query("ALTER TABLE model_usage RENAME TO model_usage_missing")
  await answer(pool, run, "objective", tokens(10, 10))
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM weekly_planning_model_runs")).rows[0].n, 1)
})

test("the migration brings in the history, and marks what belonged to a free study", async t => {
  const { pool } = await socialDeliveryFixture(t)
  // Return to the state before 0036, add history, and apply it again.
  await pool.query(`DROP FUNCTION copy_model_usage() CASCADE; DROP TABLE model_usage, admin_actions;
    DROP FUNCTION model_token_count, model_outcome, weekly_model_stage, add_model_usage`)
  const free = await week(pool)
  await answer(pool, free, "directions", tokens(100, 10))
  const { rows: [w] } = await pool.query("SELECT id FROM workspaces WHERE owner_user_id='owner'")
  await pool.query(`INSERT INTO free_studies(owner_id,workspace_id,brand_id,status,error,input,created_at,attempt_id,attempts)
    VALUES('owner',$1,'brand','failed','technical',$2,$3,$4,1)`, [w.id, JSON.stringify({ flow: { id: free, stage: "week" } }), at, randomUUID()])
  await pool.query(`INSERT INTO visual_generations(id,workspace_id,brand_id,request_id,request_fingerprint,prompt,model,quality,aspect_ratio,request_kind,status,started_at,completed_at,metadata)
    VALUES($1,$2,'brand',$3,'f','p','gpt-image-2.5-sunburst','medium','4:5','generate','succeeded',$4,$4,$5)`, [randomUUID(), w.id, randomUUID(), at, JSON.stringify({ usage: tokens(80, 1500) })])
  await pool.query(await readFile(new URL("../db/migrations/0036_model_usage.sql", import.meta.url), "utf8"))
  assert.deepEqual((await ledger(pool)).map(r => [r.stage, r.step, r.free_study, r.output]), [["images", "image_medium", false, 1500], ["week", "directions", true, 10]])
})

test("costs stay in the total when an account is deleted, and follow Tbilisi days", async t => {
  const { pool } = await socialDeliveryFixture(t)
  await pool.query('INSERT INTO auth_user(id,name,email,"emailVerified") VALUES(\'second\',\'Second\',\'second@example.test\',true)')
  await ensurePersonalWorkspace(pool, "second")
  await recordDirectUsage(pool, "second", "voice", { model: "gpt-4o-mini-transcribe", usage: { type: "duration", seconds: 60 }, ok: true })
  await pool.query("UPDATE model_usage SET occurred_at=$1", [at])
  const run = await week(pool)
  await answer(pool, run, "objective", tokens(200_000, 0), [], "2026-12-31T19:59:59Z")
  await answer(pool, run, "objective", tokens(200_000, 0), [], "2026-12-31T20:00:00Z") // already January
  await answer(pool, run, "objective", tokens(200_000, 0), [], "2026-11-30T19:00:00Z") // still November
  let costs = await readMonthCosts(pool, month, monthRange("2026-11", new Date("2026-12-22T00:00:00Z")))
  assert.ok(Math.abs(costs.summary.usd - 0.403) < 1e-9, String(costs.summary.usd))
  assert.equal(costs.previousUsd, 0.4)
  assert.deepEqual(costs.summary.byDay.map(d => d.key), ["2026-12-10", "2026-12-31"])
  await pool.query("DELETE FROM workspaces WHERE owner_user_id='second'")
  await pool.query("DELETE FROM auth_user WHERE id='second'")
  costs = await readMonthCosts(pool, month, month)
  assert.ok(Math.abs(costs.summary.usd - 0.403) < 1e-9)
  assert.deepEqual((await readUsage(pool, { owner: "owner" })).reduce((n, r) => n + r.calls, 0), 3)
  assert.equal((await listPeople(pool, month)).find(p => p.id === "owner")?.monthUsd, 0.4)
})

test("an operator change applies once, is logged, and loses to a client who was faster", async t => {
  const { pool } = await socialDeliveryFixture(t)
  const { rows: [w] } = await pool.query("SELECT id FROM workspaces WHERE owner_user_id='owner'")
  const request = async (name: string, status = "pending") => {
    await pool.query(`INSERT INTO cabinet_site_requests(id,workspace_id,owner_id,brand_id,brand_name,site_state,site_host,plan,period,cycle_start,kind,note,status)
      VALUES($1,$2,'owner','brand','Brand','existing','brand.example','solo','year',$4,'analytics','',$3)`, [digest(name), w.id, status, at])
    return digest(name)
  }
  const status = async (id: string) => (await pool.query("SELECT status FROM cabinet_site_requests WHERE id=$1", [id])).rows[0].status
  const id = await request("one")
  assert.deepEqual((await readToday(pool, month)).map(i => [i.kind, i.request?.status]), [["request", "pending"]])
  assert.equal(await applyAdminAction(pool, "ops@unda.pro", "request.complete", id), false, "nothing is completed before it starts")
  assert.deepEqual(await Promise.all([1, 2].map(() => applyAdminAction(pool, "ops@unda.pro", "request.start", id))).then(r => r.sort()), [false, true])
  assert.equal(await applyAdminAction(pool, "ops@unda.pro", "request.complete", id), true)
  assert.equal(await status(id), "completed")
  assert.deepEqual(await readToday(pool, month), [])
  const withdrawn = await request("two", "withdrawn")
  assert.equal(await applyAdminAction(pool, "ops@unda.pro", "request.start", withdrawn), false)
  assert.equal(await status(withdrawn), "withdrawn")
  const actions = (await pool.query("SELECT actor_email,action,target,owner_id FROM admin_actions ORDER BY id")).rows
  assert.deepEqual(actions, ["request.start", "request.complete"].map(action => ({ actor_email: "ops@unda.pro", action, target: id, owner_id: "owner" })))
  assert.equal((await readLog(pool)).filter(e => e.kind === "admin").length, 2)
})

test("cache reporting separates absent details from zero hits and survives migration across all model ledgers", async t => {
  const { pool } = await socialDeliveryFixture(t)
  const id = await week(pool)
  const provider = { input_tokens: 100_000, output_tokens: 0, input_tokens_details: {
    cached_tokens: 40_000, cache_write_tokens: 30_000, cache_write_tokens_details: { ttl_30m_tokens: 10_000, ttl_12h_tokens: 20_000 },
  } }
  const model = "gpt-6.3-astra"
  await pool.query("INSERT INTO brand_discovery_sessions(id,owner_user_id,brand_id,payload) VALUES($1,'owner','brand','{}')",[id])
  await pool.query("INSERT INTO social_strategies(id,brand_id,owner_user_id,revision,status,payload) VALUES($1,'brand','owner',1,'approved','{}')",[id])
  const addCalls = async () => {
    await pool.query(`INSERT INTO brand_discovery_model_runs
      (id,session_id,revision,step,prompt_version,model,input_hash,duration_ms,usage,validation_errors,created_at)
      VALUES($1,$2,1,'audiences','v1',$3,'test',10,$4,'[]',$5)`,
      [randomUUID(),id,model,provider,"2026-12-24T01:00:00Z"])
    await pool.query(`INSERT INTO social_strategy_model_runs(id,strategy_id,payload,created_at)
      VALUES($1,$2,$3,$4)`,[randomUUID(),id,{ step: "social_strategy", model, usage:provider },"2026-12-24T01:00:00Z"])
    await answer(pool,id,"post_writer",tokens(1000,0,700,200))
    await answer(pool,id,"post_writer",tokens(2000,0))
    await answer(pool,id,"post_writer",{input_tokens:400,output_tokens:1})
    await answer(pool,id,"post_writer",tokens(100,0,100_000,100_000))
    await answer(pool,id,"post_writer",{...provider,input_tokens_details:{...provider.input_tokens_details,cache_write_tokens_details:{ttl_30m_tokens:1,ttl_12h_tokens:2}}})
  }
  await pool.query(await readFile(new URL("../db/migrations/0044_paid_continuation.sql", import.meta.url),"utf8"))
  await pool.query("ALTER TABLE model_usage DROP COLUMN cache_write_12h_tokens; DROP FUNCTION reported_cache_12h(jsonb)")
  await addCalls()
  await pool.query(await readFile(new URL("../db/migrations/0065_model_cache_reporting.sql", import.meta.url),"utf8"))
  await addCalls()

  const report = await readMonthCosts(pool,month,month)
  const cache = report.promptCache
  assert.deepEqual([report.summary.calls,cache.calls,cache.measuredCalls,cache.pricedCalls],[14,14,8,8])
  assert.deepEqual([cache.input,cache.cached,cache.written],[406_000,161_400,120_400])
  const observations = await readUsage(pool,{owner:"owner"})
  const source = observations.filter(r=>r.model===model)
  assert.deepEqual(source.map(r=>r.stage).sort(),["strategy","study"])
  assert.ok(source.every(r=>r.calls===2 && r.cacheWrite===60_000 && r.cacheWrite12h===40_000))
  // Each malformed receipt is bounded separately. No other request can
  // subsidize excessive claimed writes or appear to have a cache hit.
  const invalid = observations.find(r=>r.cacheReported===false && r.stage==="posts")!
  assert.deepEqual([invalid.calls,invalid.cached,invalid.cacheWrite],[6,80_000,60_200])
  assert.ok(Math.abs(cache.netUsd - (4 * (.304 - .26) + 2 * (.00126 - .0001))) < 1e-9)
})

test("direct provider accounting distinguishes unknown cache use from a reported miss", async t => {
  const {pool} = await socialDeliveryFixture(t)
  const model = "gpt-6.2-sol"
  await recordDirectUsage(pool,"owner","site",{model,ok:true,usage:tokens(1000,10)})
  await recordDirectUsage(pool,"owner","site",{model,ok:true,usage:{input_tokens:1000,output_tokens:10}})
  await recordDirectUsage(pool,"owner","site",{model,ok:true,usage:tokens(500,10,200,100)})
  await pool.query("UPDATE model_usage SET occurred_at=$1",[at])
  const cache = (await readMonthCosts(pool,month,month)).promptCache
  assert.deepEqual([cache.calls,cache.measuredCalls,cache.pricedCalls],[3,2,2])
  assert.deepEqual([cache.input,cache.cached,cache.written],[1500,200,100])
})
