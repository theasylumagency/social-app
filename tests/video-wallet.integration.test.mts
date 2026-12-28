import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import { Pool } from "pg"
import { VIDEO_10S_CREDITS } from "../src/application/subscriptions/catalog.mjs"
import { parseVisualInput } from "../src/application/visuals/input"
import { readVisualPolicy } from "../src/application/visuals/policy"
import { reelTransaction } from "../src/infrastructure/postgres/reel-store"
import { readVideoBudget, reserveVideoCredits } from "../src/infrastructure/postgres/video-credit-store"
import { addVisualCredits, readVisualWallet } from "../src/infrastructure/postgres/visual-credit-store"
import { createPendingVisualGeneration } from "../src/infrastructure/postgres/visual-generation-store"

const dbOnly = { skip: !process.env.DATABASE_URL }
const access = { workspaceId: "shared", userId: "pilot" }
const first = randomUUID(), second = randomUUID()

async function fixture(t: TestContext) {
  const saved = process.env.BILLING_MODE
  process.env.BILLING_MODE = "flitt-sandbox"
  t.after(() => { if (saved === undefined) delete process.env.BILLING_MODE; else process.env.BILLING_MODE = saved })
  const schema = "video_wallet_" + randomUUID().replaceAll("-", "")
  const admin = new Pool({ connectionString: process.env.DATABASE_URL })
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => {
    await pool.end()
    try { await admin.query("DROP SCHEMA " + schema + " CASCADE") } finally { await admin.end() }
  })
  assert.equal((await pool.query("SELECT current_schema() AS name")).rows[0].name, schema)
  const dir = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort())
    await pool.query(await readFile(new URL(file, dir), "utf8"))
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
      ('pilot','Pilot','pilot@example.test',true),('other','Other','other@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('shared','pilot'),('elsewhere','other');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES ('order','shared','studio','year',699000,'approved',now()-interval '2 days',now()+interval '363 days','studio','year')`)
  await pool.query("INSERT INTO brands(id,workspace_id,created_at) VALUES ($1,'shared',now()),($2,'shared',now())", [first,second])
  await pool.query("INSERT INTO brand_profiles(brand_id,name) VALUES ($1,'A'),($2,'B')", [first,second])
  const wallet = () => readVisualWallet(pool,access)
  const reserve = (brand:string, id:string, owner="pilot") =>
    reelTransaction(pool, db => reserveVideoCredits(db,owner,brand,id))
  async function job(brand:string, state="render") {
    const id = randomUUID()
    await pool.query(`INSERT INTO reel_jobs(id,owner_id,brand_id,request_id,concept,goal,profile,state,
      direction,omni_prompt,rendered_request_at)
      VALUES($1,'pilot',$2,$3,'workshop','interest','{}',$4,'{}','demo',now())`,[id,brand,randomUUID(),state])
    return id
  }
  const finish = (id:string, bytes=128) => reelTransaction(pool,async db => {
    await db.query("UPDATE reel_jobs SET state='ready' WHERE id=$1",[id])
    await db.query("INSERT INTO reel_movies(job_id,content) VALUES($1,$2)",[id, Buffer.alloc(bytes)])
  })
  const leave = async (remaining:number) => {
    const {period,includedCredits} = await wallet()
    await pool.query(`INSERT INTO visual_credit_ledger(id,workspace_id,delta,reason,grant_key,fund,allowance_start)
      VALUES($1,'shared',$2,'manual_adjustment','prior-test-usage','allowance',$3)`,
      [randomUUID(),remaining-includedCredits,period!.start])
  }
  return { pool, wallet, job, reserve, finish, leave }
}

test("video reservations serialize across brands, honor image holds, and never spend future credits", dbOnly, async t => {
  const { pool, wallet, job, reserve, finish, leave } = await fixture(t)
  assert.equal(VIDEO_10S_CREDITS, 20)
  const budget = await readVideoBudget(pool, "pilot", first)
  assert.deepEqual(budget,{reserve:{total:0,forecast:0,planned:0,usingCurrent:false},availableCredits:600,includedCredits:600,purchasedCredits:0,quota:600,
    continues:true, periodEnd:(await wallet()).period!.end.toISOString()})
  assert.equal(await readVideoBudget(pool,"other",first),null)
  await leave(40)
  const image = () => createPendingVisualGeneration(pool, access,
    parseVisualInput({requestId:randomUUID(),prompt:"test"}),readVisualPolicy({VISUAL_MODE:"test"}))
  await image()
  const a = await job(first), b = await job(second)
  assert.equal(await reserve(first,a,"other"),false)
  assert.equal(await reserve(second,a),false)
  const race = await Promise.all([reserve(first,a),reserve(second,b)])
  assert.equal(race.filter(Boolean).length,1)
  const [brand,id] = race[0] ? [first,a] : [second,b]
  assert.equal(await reserve(brand,id),true)
  const held = await wallet()
  assert.equal(held.reservedCredits,21)
  assert.equal(held.availableCredits,19)
  assert.equal(held.history.filter(h=>h.reason==="video_success").length,0)
  await assert.rejects(finish(id,8))
  assert.equal((await wallet()).reservedCredits,21)
  await finish(id)
  await assert.rejects(finish(id))
  assert.equal(await reserve(brand,id),false)
  const paid = await wallet()
  assert.equal(paid.availableCredits,19)
  assert.equal(paid.reservedCredits,1)
  assert.deepEqual(paid.history.filter(h=>h.reason==="video_success").map(h=>h.delta),[-20])
  assert.equal((await pool.query("SELECT 1 FROM sandbox_credit_orders")).rowCount,0)
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()+interval '2 days' WHERE id='order'")
  assert.equal((await readVideoBudget(pool,"pilot",second))?.continues,false)
  await pool.query("UPDATE sandbox_checkouts SET cycle_end=now()-interval '1 day' WHERE id='order'")
  assert.equal(await readVideoBudget(pool,"pilot",second),null)
})

test("video combines funds once, keeps the original month, and excludes unreserved pilot work", dbOnly, async t => {
  const { pool, wallet, job, reserve, finish, leave } = await fixture(t)
  await leave(5)
  await addVisualCredits(pool,access,{reason:"credit_purchase",delta:10,grantKey:"sandbox:paid"})
  await addVisualCredits(pool,access,{reason:"credit_purchase",delta:22,grantKey:"purchased"})
  const id = await job(first,"queued")
  assert.equal(await reserve(first,id),true)
  const reserved = await wallet()
  assert.equal(reserved.includedCredits,0)
  assert.equal(reserved.purchasedCredits,17)
  assert.equal(reserved.reservedCredits,20)
  await pool.query("UPDATE sandbox_checkouts SET cycle_start=now()-interval '36 days' WHERE id='order'")
  assert.equal((await wallet()).availableCredits,617)
  await finish(id)
  const next = await wallet()
  assert.equal(next.includedCredits,600)
  assert.equal(next.purchasedCredits,17)
  assert.equal(next.reservedCredits,0)
  assert.deepEqual(next.history.filter(h=>h.reason==="video_success").map(h=>[h.brand,h.delta]),[["A",-20]])
  const parts = await pool.query("SELECT fund,delta FROM visual_credit_ledger WHERE video_job_id=$1 ORDER BY fund",[id])
  assert.deepEqual(parts.rows,[{fund:"allowance",delta:-5},{fund:"purchase",delta:-5},{fund:"sandbox",delta:-10}])
  await finish(await job(second))
  assert.equal((await wallet()).availableCredits,617)
})

test("a failed, superseded, deleted or timed-out video releases its hold without buying more", dbOnly, async t => {
  const { pool, wallet, job, reserve, leave } = await fixture(t)
  await leave(20)
  for (const outcome of ["failed","unknown","deleted"]) {
    const id = await job(first,"queued")
    assert.equal(await reserve(first,id),true)
    assert.equal((await wallet()).availableCredits,0)
    await assert.rejects(createPendingVisualGeneration(pool, access,
      parseVisualInput({requestId:randomUUID(),prompt:"test"}),readVisualPolicy({VISUAL_MODE:"test"})),
      (e:unknown)=>!!e&&typeof e==="object"&&"code" in e&&e.code==="no_credits")
    if (outcome === "deleted") await pool.query("DELETE FROM reel_jobs WHERE id=$1",[id])
    else await pool.query("UPDATE reel_jobs SET state=$2 WHERE id=$1",[id,outcome])
    assert.equal((await wallet()).availableCredits,20)
  }
  assert.equal((await wallet()).history.filter(h=>h.reason==="video_success").length,0)
  assert.equal((await pool.query("SELECT 1 FROM sandbox_credit_orders")).rowCount,0)
})

test("a planned image on a second brand protects the shared wallet while two renders race",dbOnly,async t=>{
  const {pool,job,reserve,wallet,leave}=await fixture(t)
  await pool.query(`INSERT INTO cabinet_week_versions(owner_id,brand_id,week_start,source,reason,body,accepted)
    SELECT 'pilot',$1,date_trunc('week',now() AT TIME ZONE 'Asia/Tbilisi')::date,'edited','test',
      jsonb_build_object('items',jsonb_build_array(jsonb_build_object('date',to_char(now() AT TIME ZONE 'Asia/Tbilisi','YYYY-MM-DD'),'format','image'))),true`,[second])
  const budget=await readVideoBudget(pool,"pilot",first)
  assert.equal(budget!.reserve.planned,1)
  const floor=budget!.reserve.total
  await leave(floor+VIDEO_10S_CREDITS)
  const [a,b]=await Promise.all([job(first),job(second)])
  const attempts=await Promise.all([reserve(first,a),reserve(second,b)])
  assert.equal(attempts.filter(Boolean).length,1)
  assert.equal((await wallet()).availableCredits,floor)
  assert.equal((await wallet()).reservedCredits,VIDEO_10S_CREDITS)
})
