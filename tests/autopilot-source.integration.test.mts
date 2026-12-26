import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { verifyCandidate, weeklyCandidates } from "../src/infrastructure/postgres/autopilot-source"
import { copyFixture, editorialFixture, scheduleFixture } from "./weekly-posts-fixture"

test("autopilot rereads the owned, paid, current reviewed weekly run at dispatch", { skip: !process.env.DATABASE_URL }, async t => {
  const admin = new Pool({ connectionString: process.env.DATABASE_URL })
  const schema = "autopilot_source_" + randomUUID().replaceAll("-", "")
  await admin.query("CREATE SCHEMA " + schema)
  const db = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => { await db.end(); await admin.query("DROP SCHEMA " + schema + " CASCADE"); await admin.end() })
  const path = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(path)).filter(s => s.endsWith(".sql")).sort())
    await db.query(await readFile(new URL(file, path), "utf8"))

  const owner = "u", brand = "b", week = "2026-10-05"
  const since = new Date("2026-10-05T06:00:00Z")
  const now = new Date("2026-10-05T09:00:00Z")
  const run = randomUUID(), strategy = randomUUID(), session = randomUUID(), asset = randomUUID()
  await db.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('u','User','u@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('w','u');
    INSERT INTO brands(id,created_at,workspace_id) VALUES ('b','2026-01-01','w');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES ('c','w','studio','month',100,'approved','2026-10-01','2026-11-01','studio','month');
  `)
  await db.query("INSERT INTO brand_discovery_sessions(id,owner_user_id,brand_id,status,step,payload) VALUES ($1,'u','b','confirmed','ready','{}')", [session])
  await db.query("INSERT INTO brand_dossiers(brand_id,session_id,revision,payload,confirmed_by) VALUES ('b',$1,1,'{}','u')", [session])
  await db.query("INSERT INTO social_strategies(id,brand_id,owner_user_id,revision,status,payload) VALUES ($1,'b','u',1,'approved','{}')", [strategy])
  const plan = {
    founderPosts: true, manualPostDrafts: true, socialStrategy: { id: strategy },
    basis: { sessionId: session, revision: 1, payload: { understanding: { summary: "SaaS", offers: [] } } },
    plan: { brandId: brand, startsOn: week, state: "awaitingReview" }, review: { concerns: [] },
  }
  await db.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload,created_at)
    VALUES ($1,'u','b',$2,1,'ready','ready',$3,'2026-10-05T07:00:00Z')`, [run, week, plan])
  const batch = { outline: scheduleFixture(), copies: { p1: copyFixture(), p2: copyFixture(), p3: copyFixture() },
    review: { summary: "მზადაა", issues: [], editorial: editorialFixture() }, repairs: 0 }
  await db.query("INSERT INTO weekly_post_batches(run_id,status,step,payload) VALUES ($1,'ready','ready',$2)", [run, batch])
  const list = () => weeklyCandidates(db, owner, brand, since, now)
  const verify = () => verifyCandidate(db, owner, brand, since, new Date("2026-10-05T14:15:00Z"), run, "p1")
  assert.deepEqual(await list(), []) // Hand-entered copy and ready flag cannot authorize.
  const audit = (step: string) => db.query(`INSERT INTO weekly_planning_model_runs(id,run_id,step,prompt_version,model,input_hash,duration_ms,usage,validation_errors)
      VALUES ($1,$2,$3,'v1','offline','hash',10,'{}','[]')`, [randomUUID(), run, step])
  await audit("post_writer_p1")
  await audit("post_review")
  assert.ok((await list())[0]?.reason)
  await audit("post_editorial")
  assert.ok((await verify())!.awaitingMedia)
  await db.query(`INSERT INTO weekly_post_assets(id,run_id,post_key,slot,name,width,height,content)
     VALUES ($1,$2,'p1',0,'image.webp',1080,1350,$3)`, [asset, run, Buffer.from("fixture")])
  const rows = await list()
  assert.equal(rows.length, 1)
  const [candidate] = rows
  assert.ok(candidate)
  assert.equal(candidate.reason, null)
  assert.ok(!candidate.awaitingMedia)
  assert.deepEqual(candidate.assetIds, [asset])
  assert.equal(candidate.version, (await verify())?.version)
  assert.deepEqual(await weeklyCandidates(db, "other", brand, since, now), [])
  assert.deepEqual(await weeklyCandidates(db, owner, "other", since, now), [])
  assert.deepEqual(await weeklyCandidates(db, owner, brand, new Date("2026-10-05T07:01:00Z"), now), [])
  await db.query(`INSERT INTO free_studies(owner_id,workspace_id,brand_id,status,input,result,attempt_id,completed_at)
      VALUES ('u','w','b','ready',$1,'{}',$2,now())`, [{ flow: { id: run } }, randomUUID()])
  assert.equal(await verify(), null)
  await db.query("DELETE FROM free_studies WHERE owner_id='u'")
  await db.query("UPDATE weekly_post_assets SET content=$1 WHERE id=$2", [Buffer.from("updated"), asset])
  assert.notEqual((await verify())?.version, candidate.version)
  await db.query("UPDATE social_strategies SET status='superseded'")
  assert.equal(await verify(), null)
  await db.query("UPDATE social_strategies SET status='approved'")
  await db.query("UPDATE sandbox_checkouts SET demo_expired_at=now()")
  assert.equal(await verify(), null)
  await db.query("UPDATE sandbox_checkouts SET demo_expired_at=NULL")
  assert.equal((await verify())?.reason, null)
  await db.query(`INSERT INTO cabinet_week_versions(owner_id,brand_id,week_start,source,body,reason,created_at)
    VALUES ('u','b',$1,'edited','{}','updated','2026-10-05T08:00:00Z')`, [week])
  assert.match((await verify())!.reason!, /შეიცვალა/)
  await db.query("UPDATE weekly_planning_runs SET status='approved',payload=jsonb_set(payload,'{plan,state}','\"approved\"')")
  await db.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
    VALUES ($1,'u','b',$2,2,'queued','objective','{}')`, [randomUUID(), week])
  assert.equal(await verify(), null)
})
