import { withinStudio } from "../src/infrastructure/postgres/studio-access"
import { claimStrategy } from "../src/infrastructure/postgres/social-strategy-store"
import { strategyProposal } from "./social-strategy-fixture"
import { connectedFixture } from "./channel-study-fixture"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test, { type TestContext } from "node:test"
import { Pool } from "pg"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { readUsage } from "../src/infrastructure/postgres/admin-console-store"
import { cabinetStudio } from "../src/infrastructure/postgres/cabinet-studio-store"
import { startPilot } from "../src/lib/billing/orders"
import { queueFreeResearch, runFreeResearch } from "../src/lib/brand/free-research"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"
import { fixtureOutput } from "./brand-discovery-fixture"
import { note, provider } from "./short-study-fixture"
import { planningOutput } from "./weekly-planning-fixture"

const dir = new URL("../db/migrations/", import.meta.url)
const migration = "0044_paid_continuation.sql"
const options = { skip: !process.env.DATABASE_URL }
const applyFix = async (pool: Pool) => pool.query(await readFile(new URL(migration, dir), "utf8"))

async function database(t: TestContext, beforeFix = false) {
  const connectionString = process.env.DATABASE_URL
  const admin = new Pool({ connectionString })
  const schema = "continuation_" + randomUUID().replaceAll("-", "")
  const pool = new Pool({ connectionString, options: "-c search_path=" + schema })
  t.after(async () => {
    await pool.end()
    try { await admin.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE") }
    finally { await admin.end() }
  })
  await admin.query("CREATE SCHEMA " + schema)
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    if (beforeFix && file === migration) break
    await pool.query(await readFile(new URL(file, dir), "utf8"))
  }
  await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES('owner','owner','owner@example.test',true)`)
  return pool
}

test("the same discovery session continues into paid planning without inflating the free study", options, async t => {
  const pool = await database(t)
  for (const [key, value] of Object.entries({
    BILLING_MODE: "flitt-sandbox", UNDA_VISUAL_PILOT_EMAILS: "owner@example.test",
    OPENAI_API_KEY: "local-mock", SOCIAL_STUDIO_ENABLED: "true",
  })) {
    const previous = process.env[key]
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
    process.env[key] = value
  }
  const requests: Parameters<typeof provider>[0] = []
  const assess = () => ({summary:"დასკვნა",evidence:"წყაროები",advice:"რჩევა",unknown:"მონაცემები არ არის"})
  const mock = (step: string) => (r: { input: string }) => fixtureOutput({ step, input: JSON.parse(r.input) } as BrandModelCall)
  t.mock.method(globalThis, "fetch", provider(requests, {
    channel_research_facebook: assess, channel_research_instagram: assess, channel_research_linkedin: assess,
    market_review: () => ({local:[],international:[]}),
    audiences: mock("audiences"), profiles: mock("profiles"), envelope: mock("envelope"),
    buyer_decision: () => ({ decisions: [{
      offerKeys: ["o1"], priceIds: [], buyer: "ნივთის მფლობელი", question: "შევაკეთო თუ არა?",
      alternatives: ["ახლით ჩანაცვლება"], noPurchase: "ნივთის შენახვა", value: "ძველი ნივთის შენარჩუნება",
      priceReasoning: "ფასს ოსტატი აზუსტებს", trust: "ფაქტურის შემოწმება", timing: "როცა ნივთი დაზიანდა",
      marketComparison: "გამძლეობის და ფასის შედარება", firstTest: "შეკითხვები ფოტოებით", disconfirm: "არ არის დაინტერესება",
    }] }),
    weekly_strategy: () => planningOutput({ step: "weekly_strategy" } as BrandModelCall),
  }))

  const job = await queueFreeResearch(pool, "owner", "start", { name: "Workshop", website: "", notes: note, voice: "informal" })
  assert.ok(job?.short)
  await runFreeResearch(pool, job)
  const freeCalls = () => pool.query("SELECT * FROM model_usage WHERE free_study ORDER BY id").then(r => r.rows)
  const original = await freeCalls()
  assert.ok(original.length > 0)
  assert.equal(original.length, requests.length)
  assert.ok(original.some(r => r.search_calls > 0))
  const queue: Array<() => Promise<void>> = []
  async function studio(action: string, token = "", status = 200) {
    const form = new FormData()
    form.set("id", job!.brand)
    form.set("action", "studio." + action)
    form.set("expected", token)
    form.set("language","ka")
    const result = await cabinetStudio(pool, "owner", form, work => queue.push(work))
    assert.equal(result.status, status)
    return await result.json() as StudioSnapshot
  }
  await studio("read", "", 403)
  assert.equal(queue.length, 0)
  assert.equal(await startPilot(pool, "owner", "studio", "month"), true)
  let view = await studio("read")
  assert.deepEqual(view.intake?.active, [])
  await studio("start",view.token,409)
  await withinStudio("owner",job.brand,() => connectedFixture(pool,"owner",job.brand))
  await pool.query("UPDATE social_provider_account_bindings SET connection_status='disconnected' WHERE channel='instagram'")
  await studio("start",view.token,409)
  view = await studio("read")
  assert.deepEqual(view.intake?.active, ["facebook"])
  assert.equal(queue.length,0)
  assert.equal(requests.length,original.length)
  view = await studio("start",view.token)
  assert.equal(view.study?.id, job.id)
  assert.equal(view.study?.status, "queued")
  assert.equal(queue.length, 1)
  // A polling read sees only facts from persisted stages. Never include source
  // links with tokens, personal material or untrusted inline markup.
  const snapshot=(await pool.query("SELECT payload FROM brand_discovery_sessions WHERE id=$1",[job.id])).rows[0].payload
  const observed={...snapshot,marketReview:{checkedAt:"2026-12-29T02:00:00Z",international:[],local:[
    {name:"Sample",offer:"Observed item",price:"99 GEL",url:"https://valid.example/hidden?utm_source=campaign",contrast:"private"},
    {name:"Private",offer:"Internal",price:"0 GEL",url:"https://shop.example/?token=private"},
    {name:"Untrusted",offer:"<script>",price:"9 GEL",url:"https://other.example/"},
  ]},buyerResearch:{decisions:[{priceIds:[],question:"როგორ ავირჩიო?"}]}}
  await pool.query("UPDATE brand_discovery_sessions SET payload=$2 WHERE id=$1",[job.id,observed])
  const poll=new FormData()
  poll.set("action","studio.read")
  poll.set("id",job.brand)
  const inProgress=await (await cabinetStudio(pool,"owner",poll,()=>{})).json() as StudioSnapshot
  assert.deepEqual(inProgress.study?.progress?.preview,{offers:[
    {name:"Sample",offer:"Observed item",price:"99 GEL",source:"valid.example",capturedAt:"2026-12-29T02:00:00Z"},
  ],question:"როგორ ავირჩიო?"})
  await pool.query("UPDATE brand_discovery_sessions SET payload=$2 WHERE id=$1",[job.id,snapshot])
  await queue.shift()!()
  view = await studio("read")
  assert.equal(view.study?.status, "ready")
  assert.deepEqual(view.channelStudy?.reports.map(r=>[r.channel,r.connected]),[
    ["facebook",true],["instagram",false],["linkedin",false]])
  const firstScope=view.token
  const prior=view.study?.presentation
  assert.ok(prior)
  const baseline={revision:view.study.revision,active:["facebook"],reports:view.channelStudy!.reports}
  assert.equal(view.previousResearch,undefined)
  assert.ok(requests.some(r=>r.text.format.name==="brand_audiences" && JSON.parse(r.input).channelAssessments?.length===3))
  assert.ok(requests.some(r=>r.text.format.name==="brand_presentation" && JSON.parse(r.input).channelAssessments?.length===3))
  await pool.query("UPDATE social_provider_account_bindings SET connection_status='connected' WHERE channel='instagram'")
  await studio("confirm",firstScope,409)
  view=await studio("read")
  assert.deepEqual(view.intake,{previous:true,changed:true,active:["facebook","instagram"]})
  assert.deepEqual(view.previousResearch,{...baseline,document:prior})
  assert.equal(view.channelStudy,null)
  assert.equal(queue.length,0)
  view=await studio("start",view.token)
  assert.equal(view.study?.status,"queued")
  assert.equal(view.study?.revision,2)
  assert.equal(queue.length,1)
  await queue.shift()!()
  view=await studio("read")
  assert.equal(view.study?.status,"ready")
  assert.deepEqual(view.archive?.[0]?.document,prior)
  assert.deepEqual(view.previousResearch,baseline)
  assert.deepEqual(view.channelStudy?.reports.map(r=>r.connected),[true,true,false])
  view = await studio("confirm", view.token)
  assert.equal(view.study?.status,"confirmed")
  assert.equal(view.strategy,null)
  assert.equal(view.channelStudy?.status,"ready")
  assert.equal(queue.length,0)
  await studio("accept",view.token,409)
  view = await studio("strategy",view.token)
  assert.equal(view.strategy?.status,"queued")
  queue.shift()
  const id = view.strategy.id
  const claim = await withinStudio("owner",job.brand,()=>claimStrategy(pool,"owner",id))
  assert.ok(claim)
  assert.equal(claim.strategy.payload.previousProposal,null)
  const proposal = strategyProposal()
  proposal.channels.forEach(channel=>{ channel.action = "continue" })
  await pool.query("UPDATE social_strategies SET status='proposed',payload=$3,lease_token=NULL,lease_until=NULL WHERE id=$1 AND lease_token=$2",
    [id,claim.token,{...claim.strategy.payload,sources:[],proposal}])
  view = await studio("read")
  view = await studio("accept", view.token)
  assert.equal(view.strategy?.status, "approved")
  const previous = view.token
  view = await studio("week", previous)
  assert.equal(view.plan?.status, "queued")
  await studio("week", previous, 409)
  assert.equal(queue.length, 1)
  await queue.shift()!()
  view = await studio("read")
  assert.equal(view.plan?.status, "ready")
  assert.ok(view.plan.directions.length)
  assert.equal(view.posts, null)
  assert.deepEqual((await pool.query(`SELECT (SELECT count(*)::int FROM weekly_planning_runs) plans,
    (SELECT count(*)::int FROM weekly_post_batches) posts, (SELECT count(*)::int FROM social_content_schedules) schedules,
    (SELECT count(*)::int FROM social_publish_attempts) attempts`)).rows[0], { plans: 1, posts: 0, schedules: 0, attempts: 0 })
  assert.deepEqual(await freeCalls(), original)
  const paid = await readUsage(pool, { owner: "owner", freeStudy: false })
  assert.ok(paid.some(r => r.stage === "study" && r.brandId === job.brand))
  assert.ok(paid.some(r => r.stage === "week" && r.brandId === job.brand))
  assert.equal(paid.reduce((n, r) => n + r.calls, 0) + original.length, requests.length)
})

test("backfill only relabels proven post-completion work, preserving every usage measurement", options, async t => {
  const pool = await database(t, true)
  const flow = randomUUID()
  const other = randomUUID()
  const usage = { input_tokens: 100, output_tokens: 19, web_search_calls: 2,
    input_tokens_details: { cached_tokens: 11, cache_write_tokens: 3 } }
  await pool.query("INSERT INTO workspaces(id,owner_user_id) VALUES('w','owner')")
  await pool.query("INSERT INTO brands(id,workspace_id,created_at) VALUES('b','w',now())")
  await pool.query(`INSERT INTO free_studies(owner_id,workspace_id,brand_id,status,input,result,attempt_id,completed_at,attempts)
    VALUES('owner','w','b','ready',$1,'{}',gen_random_uuid(),now(),2)`, [{ flow: { id: flow } }])
  await pool.query(`INSERT INTO brand_discovery_sessions(id,owner_user_id,brand_id,payload) VALUES
    ($1,'owner','b','{}'),($2,'owner','b','{}')`, [flow, other])
  await pool.query(`INSERT INTO social_strategies(id,brand_id,owner_user_id,revision,status,payload)
    VALUES($1,'b','owner',1,'approved','{}')`, [flow])
  await pool.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
    VALUES($1,'owner','b','2026-12-21',1,'ready','ready','{}')`, [flow])
  async function discovery(offset: string, session = flow) {
    const id = randomUUID()
    await pool.query(`INSERT INTO brand_discovery_model_runs
      (id,session_id,revision,step,prompt_version,model,input_hash,duration_ms,usage,validation_errors,created_at)
      SELECT $1,$2,1,'audiences','v1','fixture','test',10,$3,'["retry"]',completed_at+$4::interval FROM free_studies`,
      [id, session, usage, offset])
    return id
  }
  const retry = await discovery("-2 seconds")
  const boundary = await discovery("0 seconds")
  const differentFlow = await discovery("1 second", other)
  await pool.query("UPDATE model_usage SET free_study=true WHERE id=$1", [differentFlow])
  const continuation = await discovery("1 microsecond")
  await pool.query(`INSERT INTO social_strategy_model_runs(id,strategy_id,payload)
    VALUES('strategy-call',$1,$2)`, [flow, { step: "social_strategy", model: "fixture", usage }])
  const weekly = randomUUID()
  await pool.query(`INSERT INTO weekly_planning_model_runs
    (id,run_id,step,prompt_version,model,input_hash,duration_ms,usage,validation_errors)
    VALUES($1,$2,'post_writer_p1','v1','fixture','test',10,$3,'[]')`, [weekly, flow, usage])
  await pool.query(`INSERT INTO model_usage(id,occurred_at,owner_id,brand_id,stage,step,model,outcome,free_study,metered)
    VALUES ('detached',now(),'owner','b','study','audiences','fixture','ok',true,false),
           ('intake',now(),'owner',NULL,'study','intake','fixture','ok',true,false)`)
  const ledger = async () => (await pool.query(`SELECT id,free_study,to_jsonb(u)-'free_study' AS fields
    FROM model_usage u ORDER BY id`)).rows
  const before = await ledger()
  assert.equal(before.length, 8)
  assert.ok(before.every(r => r.free_study))
  const corrected = new Set([continuation, "strategy-call", weekly])
  const expected = before.map(r => ({ ...r, free_study: !corrected.has(r.id) }))
  await applyFix(pool)
  assert.deepEqual(await ledger(), expected)
  await applyFix(pool)
  assert.deepEqual(await ledger(), expected)
  // A delayed insert uses the run's original timestamp, including the final transaction.
  const lateRetry = await discovery("-1 second")
  const lateBoundary = await discovery("0 seconds")
  const after = await discovery("1 microsecond")
  const free = (await ledger()).filter(r => r.free_study).map(r => r.id)
  for (const id of [retry, boundary, lateRetry, lateBoundary]) assert.ok(free.includes(id))
  assert.ok(!free.includes(after))
})
