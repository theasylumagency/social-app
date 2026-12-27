import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { currentWeek } from "../src/application/dashboard/model"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"
import { cabinetStudio } from "../src/infrastructure/postgres/cabinet-studio-store"
import { withinStudio } from "../src/infrastructure/postgres/studio-access"
import { claimDiscovery, finishDiscoveryStep, readBrandDossier } from "../src/infrastructure/postgres/brand-discovery-store"
import { claimStrategy } from "../src/infrastructure/postgres/social-strategy-store"
import { claimPlanningRun, finishPlanningStep } from "../src/infrastructure/postgres/weekly-planning-store"
import { claimWeeklyPosts, failWeeklyPosts, saveWeeklyPosts } from "../src/infrastructure/postgres/weekly-posts-store"
import { completeFixture, note, understanding } from "./brand-discovery-fixture"
import { strategyProposal } from "./social-strategy-fixture"
import { completePlanningFixture } from "./weekly-planning-fixture"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"
import { weekDecisionFixture } from "./week-editorial-fixture"

test("paid cabinet studio requires explicit decisions from research to drafts, with checkout isolation and no publishing",
  { skip: !process.env.DATABASE_URL }, async t => {
  const original = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, BILLING_MODE: process.env.BILLING_MODE,
    SOCIAL_STUDIO_ENABLED: process.env.SOCIAL_STUDIO_ENABLED }
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.BILLING_MODE = "flitt-sandbox"
  process.env.SOCIAL_STUDIO_ENABLED = "true"
  delete process.env.OPENAI_API_KEY
  const admin = new Pool({ connectionString: process.env.DATABASE_URL })
  const schema = "test_studio_" + randomUUID().replaceAll("-", "")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => { await pool.end(); await admin.query("DROP SCHEMA " + schema + " CASCADE"); await admin.end() })
  const path = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(path)).filter(s => s.endsWith(".sql")).sort())
    await pool.query(await readFile(new URL(file, path), "utf8"))
  await pool.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('u','User','u@example.test',true), ('v','Other','v@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('w','u'), ('other','v');
    INSERT INTO brands(id,created_at,workspace_id) VALUES ('a','2026-01-02 12:34:56.123456+00','w'), ('b',now(),'w'), ('foreign',now(),'other');
    INSERT INTO brand_work_notes VALUES ('a','strategy','all','original strategy notes',now());
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES ('c','w','studio','month',100,'approved',now(),now()+interval '1 month','studio','month'),
             ('d','other','studio','month',100,'approved',now(),now()+interval '1 month','studio','month');
  `)
  await pool.query(`INSERT INTO brand_profiles(brand_id,name,website,notes,site_state)
    SELECT id,'Original '||id,'https://example.com/',$1,'existing' FROM brands`, [note])
  const profiles = async () => (await pool.query("SELECT * FROM brand_profiles ORDER BY brand_id")).rows
  const before = await profiles()
  // Record dispatches without executing any provider call. Worker fixtures
  // advance the same rows and use the same checkout scope as the studio.
  let dispatches = 0
  const request = (action: string, fields: Record<string, string | string[]> = {}, brand = "a", user = "u") => {
    const form = new FormData()
    form.set("action", "studio." + action)
    form.set("id", brand)
    for (const [key, values] of Object.entries(fields))
      for (const value of [values].flat()) form.append(key, value)
    return cabinetStudio(pool, user, form, () => { dispatches++ })
  }
  const snapshot = async (response: Response): Promise<StudioSnapshot> => {
    const body = await response.json()
    assert.equal(response.status, 200, body.message)
    assert.match(response.headers.get("cache-control") ?? "", /no-store/)
    assert.equal(body.week, currentWeek())
    assert.ok(body.token)
    return body
  }
  const read = async () => snapshot(await request("read"))
  const advance = async (action: string, view: StudioSnapshot, fields: Record<string, string | string[]> = {}) =>
    snapshot(await request(action, { expected: view.token, ...fields }))
  const start = { language: "ka" }

  const initial = await read()
  assert.deepEqual([initial.study, initial.strategy, initial.plan, initial.posts], [null, null, null, null])
  assert.equal((await request("start", start, "b")).status, 503)
  assert.equal((await pool.query("SELECT * FROM brand_discovery_sessions")).rowCount, 0)
  process.env.OPENAI_API_KEY = "test-only-studio-no-provider"
  assert.deepEqual(await read(), initial)
  assert.equal((await request("read", {}, "a", "v")).status, 403)
  assert.equal((await request("start", start, "foreign")).status, 403)
  await pool.query("UPDATE brand_profiles SET archived=true WHERE brand_id='b'")
  assert.equal((await request("start", start, "b")).status, 403)
  await pool.query("UPDATE brand_profiles SET archived=false WHERE brand_id='b'")
  assert.equal(dispatches, 0)

  const race = await Promise.all([request("start", start), request("start", start)])
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409])
  const queued = await snapshot(race.find(r => r.ok)!)
  assert.equal(queued.study?.status, "queued")
  assert.equal((await pool.query("SELECT * FROM brand_discovery_sessions")).rowCount, 1)
  assert.equal(dispatches, 1)
  const discovery = await claimDiscovery(pool, "u", queued.study.id)
  assert.ok(discovery)
  assert.equal(discovery.session.brandId, "a")
  assert.equal(discovery.session.payload.input.language, "ka")
  assert.equal(discovery.session.payload.input.website, "https://example.com/")
  assert.ok(discovery.session.payload.input.notes.includes(note))
  const research = await completeFixture(discovery.session)
  assert.equal(await finishDiscoveryStep(pool, discovery.session, discovery.token, research.payload, "ready"), true)
  const ready = await read()
  assert.equal(ready.study?.summary, understanding.summary)
  assert.deepEqual(ready.study.goals.map(g => g.id), research.payload.goals.map(g => g.id))
  const goal = ready.study.goals.map(g => g.id)
  assert.equal((await request("confirm", { expected: queued.token, goal })).status, 409)
  assert.equal((await request("confirm", { expected: ready.token, goal: "missing-goal" })).status, 409)
  assert.equal(await readBrandDossier(pool, "u", "a"), null)
  const confirmed = await advance("confirm", ready, { goal })
  assert.equal(confirmed.study?.status, "confirmed")
  assert.equal(confirmed.strategy, null)
  assert.equal(dispatches, 1)
  assert.deepEqual((await readBrandDossier(pool, "u", "a"))?.payload.feedback.selectedGoalIds, goal)
  assert.deepEqual(await profiles(), before)
  assert.equal((await pool.query("SELECT count(*)::int n FROM brands")).rows[0].n, 3)
  assert.equal((await pool.query("SELECT created_at='2026-01-02 12:34:56.123456+00' AS preserved FROM brands WHERE id='a'")).rows[0].preserved, true)

  const strategy = await advance("strategy", confirmed)
  assert.equal(strategy.strategy?.status, "queued")
  assert.equal(dispatches, 2)
  const strategyId = strategy.strategy.id
  assert.equal(await claimStrategy(pool, "u", strategyId), null)
  assert.equal(await withinStudio("u", "b", () => claimStrategy(pool, "u", strategyId)), null)
  const claimed = await withinStudio("u", "a", () => claimStrategy(pool, "u", strategyId))
  assert.ok(claimed)
  const proposal = strategyProposal()
  await pool.query(`UPDATE social_strategies SET status='proposed',payload=$3,lease_token=NULL,lease_until=NULL,updated_at=now()
    WHERE id=$1 AND lease_token=$2`, [strategyId, claimed.token, { ...claimed.strategy.payload, sources: [], proposal }])
  const proposed = await read()
  assert.equal(proposed.strategy?.objective, proposal.objective)
  assert.equal((await request("week", { expected: proposed.token })).status, 409)
  const accepted = await advance("accept", proposed)
  assert.equal(accepted.strategy?.status, "approved")
  assert.equal(accepted.plan, null)
  assert.equal(dispatches, 2)

  const priority = "ნივთის შეფასების პროცესი"
  const planning = await advance("week", accepted, { priority })
  assert.equal(planning.plan?.status, "queued")
  assert.equal(dispatches, 3)
  const runId = planning.plan.id
  assert.equal(await claimPlanningRun(pool, "u", runId), null)
  assert.equal(await withinStudio("u", "b", () => claimPlanningRun(pool, "u", runId)), null)
  const run = await withinStudio("u", "a", () => claimPlanningRun(pool, "u", runId))
  assert.ok(run)
  assert.equal(run.run.payload.priority, priority)
  const plan = await completePlanningFixture(run.run)
  assert.equal(await finishPlanningStep(pool, run.run, run.token, plan.payload, "ready"), true)
  const planned = await read()
  assert.equal(planned.plan?.status, "ready")
  assert.ok(planned.plan.directions.length)
  assert.equal(planned.posts, null)
  assert.equal(dispatches, 3)

  const writing = await advance("posts", planned)
  assert.equal(writing.posts?.status, "queued")
  assert.equal(dispatches, 4)
  const claimPosts = () => withinStudio("u", "a", () => claimWeeklyPosts(pool, "u", runId))
  assert.equal(await claimWeeklyPosts(pool, "u", runId), null)
  assert.equal(await withinStudio("u", "b", () => claimWeeklyPosts(pool, "u", runId)), null)
  await pool.query("UPDATE sandbox_checkouts SET demo_refund_at=now() WHERE id='c'")
  assert.equal(await claimPosts(), null)
  await pool.query("UPDATE sandbox_checkouts SET demo_refund_at=NULL WHERE id='c'")
  const first = await claimPosts()
  assert.ok(first)
  const decision = weekDecisionFixture()
  const saved = { ...decision, privatePrompt:"hidden", commercial:{ ...decision.commercial, candidate:"hidden" },
    promotion:{ ...decision.promotion, internalSignal:"hidden" } }
  first.batch.payload.channelPlan = { channels: [], editorial:saved }
  assert.equal(await saveWeeklyPosts(pool, runId, first.token, first.batch.payload, "outline"), true)
  const again = await claimPosts()
  assert.ok(again)
  await failWeeklyPosts(pool, runId, again.token)
  const failed = await read()
  assert.equal(failed.posts?.status, "failed")
  assert.equal(failed.posts.editorial, undefined)
  const resumed = await advance("retry", failed)
  assert.equal(resumed.posts?.status, "queued")
  assert.equal(dispatches, 5)
  const batch = await claimPosts()
  assert.ok(batch)
  assert.deepEqual(batch.batch.payload.channelPlan?.editorial, saved)
  const payload = { ...batch.batch.payload, outline: scheduleFixture(),
    copies: { p1: copyFixture(), p2: copyFixture(), p3: copyFixture() }, review: { summary: "შემოწმდა", issues: [] } }
  assert.equal(await saveWeeklyPosts(pool, runId, batch.token, payload, "ready"), true)
  delete process.env.OPENAI_API_KEY
  const finished = await read()
  assert.equal(finished.posts?.status, "ready")
  assert.deepEqual(finished.posts.editorial, decision)
  assert.doesNotMatch(JSON.stringify(finished.posts), /hidden/)
  assert.equal(finished.posts.items.length, 6)
  assert.equal(finished.posts.items[0]?.copy, copyFixture().variants[0]!.caption)
  assert.equal((await snapshot(await request("read", {}, "b"))).study, null)
  assert.deepEqual(await profiles(), before)
  assert.equal((await pool.query("SELECT body FROM brand_work_notes")).rows[0].body, "original strategy notes")
  for (const table of ["workspace_subscriptions", "brand_discovery_model_runs", "social_content_schedules", "social_publication_inputs"])
    assert.equal((await pool.query("SELECT 1 FROM " + table)).rowCount, 0, table)
  await pool.query("UPDATE sandbox_checkouts SET demo_refund_at=now() WHERE id='c'")
  process.env.OPENAI_API_KEY = "test-only-studio-no-provider"
  assert.equal((await request("read")).status, 403)
  assert.equal((await request("start", start, "b")).status, 403)
  assert.equal(dispatches, 5)
})
