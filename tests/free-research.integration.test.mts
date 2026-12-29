import { channelReasoner, connectedFixture } from "./channel-study-fixture"
import { researchChannels } from "../src/infrastructure/postgres/channel-study"
import {reviewFirstPartyPrices} from "../src/worker/first-party-price-review"
import type {BrandReasoner} from "../src/infrastructure/models/brand-reasoning"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { queueFreeResearch, runFreeResearch } from "../src/lib/brand/free-research"
import { canStartStudy, getFreeStudy, startFreeStudy, type StudyInput } from "../src/lib/brand/free-study"
import { subscribed } from "../src/lib/brand/access"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"
import { cabinetStudio } from "../src/infrastructure/postgres/cabinet-studio-store"
import { hasSubscription } from "../src/infrastructure/postgres/subscription-store"
import { hasDraftSubscription, studioProfile, withinFreeStudy, withinStudio } from "../src/infrastructure/postgres/studio-access"
import { claimDiscovery, failDiscoveryStep, finishDiscoveryStep, readBrandDossier, readDiscovery } from "../src/infrastructure/postgres/brand-discovery-store"
import { claimStrategy, readStrategyView } from "../src/infrastructure/postgres/social-strategy-store"
import { claimPlanningRun, finishPlanningStep, readPlanningRun } from "../src/infrastructure/postgres/weekly-planning-store"
import { claimWeeklyPosts, failWeeklyPosts, readWeeklyPosts, saveWeeklyPosts } from "../src/infrastructure/postgres/weekly-posts-store"
import { runWeeklyPosts } from "../src/worker/weekly-posts"
import { completeFixture, note, understanding } from "./brand-discovery-fixture"
import { strategyProposal } from "./social-strategy-fixture"
import { completePlanningFixture } from "./weekly-planning-fixture"
import { scheduleFixture } from "./weekly-posts-fixture"

const input: StudyInput = { name: "Workshop", website: "https://example.com/", notes: note }
const inspect = async () => ({ url: input.website, name: input.name, description: note, topics: ["Repairs"], contact: true })

// Replace the network and the models only. Use real ownership checks, worker leases,
// proposed strategy, plan, schedule and the worker's stopping point before copywriting.
const workers = {
  inspect,
  async runBrandDiscovery(pool: Pool, owner: string, id: string) {
    const claim = await claimDiscovery(pool, owner, id)
    assert.ok(claim)
    assert.equal((await getFreeStudy(pool, owner))?.stage, "discovery-sources")
    const result = await completeFixture(claim.session)
    assert.ok(await finishDiscoveryStep(pool, claim.session, claim.token, result.payload, "ready"))
  },
  async runSocialStrategy(pool: Pool, owner: string, id: string) {
    const claim = await claimStrategy(pool, owner, id)
    assert.ok(claim)
    const payload = { ...claim.strategy.payload, sources: [], proposal: strategyProposal() }
    const saved = await pool.query(`UPDATE social_strategies SET status='proposed',payload=$3,
      lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2`, [id, claim.token, payload])
    assert.equal(saved.rowCount, 1)
  },
  async runWeeklyPlanning(pool: Pool, owner: string, id: string) {
    const claim = await claimPlanningRun(pool, owner, id)
    assert.ok(claim)
    const result = await completePlanningFixture(claim.run)
    assert.ok(await finishPlanningStep(pool, claim.run, claim.token, result.payload, "ready"))
  },
  async runWeeklyPosts(pool: Pool, owner: string, id: string) {
    const claim = await claimWeeklyPosts(pool, owner, id)
    assert.ok(claim)
    if (owner === "legacy") {
      // Simulate durable, partial waves. Only counts and labels reach the view.
      const marker = "private-observation"
      const checkpoint = async (data: object, expected: string) => {
        await pool.query("UPDATE weekly_post_batches SET payload=$2 WHERE run_id=$1 AND lease_token=$3",
          [id, { ...claim.batch.payload, ...data }, claim.token])
        const current = await getFreeStudy(pool, owner)
        assert.equal(current?.stage, expected)
        assert.ok(!JSON.stringify(current).includes(marker))
      }
      await checkpoint({}, "channels")
      await checkpoint({ channelPlan: {} }, "situations")
      await checkpoint({ situationWork: { results: {}, reflections: { 0: marker, 1: marker } } }, "observations/2")
      await checkpoint({ situationWork: { results: { 1: [marker] }, reflections: { 0: marker, 1: marker } } }, "ideas/1")
      await checkpoint({ f1: { scores: [marker, marker] } }, "assessment/2")
      await checkpoint({ f1: { reader: [marker] } }, "commercial")
      await checkpoint({ f1: { owner: [marker] } }, "selection")
      await checkpoint({ ideaQueue: { reviewed: [marker] } }, "editor/1")
      await checkpoint({ ideaBank: [marker] }, "schedule")
    }
    const payload = { ...claim.batch.payload, outline: scheduleFixture() }
    assert.ok(await saveWeeklyPosts(pool, id, claim.token, payload, "writing"))
    await runWeeklyPosts(pool, owner, id)
  },
}

test("free research runs once, without granting paid access or producing posts", { skip: !process.env.DATABASE_URL }, async t => {
  const original = { BILLING_MODE: process.env.BILLING_MODE, OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    SOCIAL_STUDIO_ENABLED: process.env.SOCIAL_STUDIO_ENABLED,
    SOCIAL_F1_ENABLED: process.env.SOCIAL_F1_ENABLED, SOCIAL_CREATIVE_ENABLED: process.env.SOCIAL_CREATIVE_ENABLED }
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.BILLING_MODE = "flitt-sandbox"
  process.env.SOCIAL_F1_ENABLED = process.env.SOCIAL_CREATIVE_ENABLED = process.env.SOCIAL_STUDIO_ENABLED = "true"
  delete process.env.OPENAI_API_KEY
  const admin = new Pool({ connectionString: process.env.DATABASE_URL })
  const schema = "test_free_research_" + randomUUID().replaceAll("-", "")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => { await pool.end(); await admin.query("DROP SCHEMA " + schema + " CASCADE"); await admin.end() })
  const path = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(path)).filter(s => s.endsWith(".sql")).sort())
    await pool.query(await readFile(new URL(file, path), "utf8"))
  await pool.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified")
      SELECT id,id,id||'@example.test',id<>'unverified'
      FROM unnest(ARRAY['legacy','other','unverified','paid','stale','retry','converted','offline']) AS id;
    INSERT INTO workspaces(id,owner_user_id) VALUES ('wpaid','paid');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES ('paid','wpaid','solo','month',24900,'approved',now(),now()+interval '1 month','solo','month');
  `)
  // New studies are short. A longer study that was running before the release has no kind
  // and must still finish on its own path. short-study.integration.test.mts covers the new one.
  const long = async (owner: string, queued: ReturnType<typeof queueFreeResearch>) => {
    const job = await queued
    if (!job) return null
    assert.equal(job.short, true)
    await pool.query("UPDATE free_studies SET input=input#-'{flow,kind}' WHERE owner_id=$1", [owner])
    return { ...job, short: false, diagnosis:false }
  }
  const site = (owner: string) => ({ ...input, website: "https://" + owner + ".example.com/" })
  const start = (owner: string, value: StudyInput = site(owner)) => long(owner, queueFreeResearch(pool, owner, "start", value, ""))
  const upgrade = (owner: string) => long(owner, queueFreeResearch(pool, owner, "upgrade", null, ""))
  const retry = (owner: string) => queueFreeResearch(pool, owner, "retry", null, "")

  await t.test("unverified and paying accounts cannot reserve or replace a study", async () => {
    for (const owner of ["unverified", "paid"]) {
      assert.equal(await start(owner), null)
      assert.equal(await getFreeStudy(pool, owner), null)
    }
    const original = await startFreeStudy(pool, "converted", input, inspect)
    assert.equal(original?.status, "ready")
    await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      SELECT 'converted',id,'solo','month',24900,'approved',now(),now()+interval '1 month','solo','month'
      FROM workspaces WHERE owner_user_id='converted'`)
    assert.equal(await upgrade("converted"), null)
    assert.deepEqual(await getFreeStudy(pool, "converted"), original)
  })

  await t.test("one concurrent upgrade wins, reuses the original profile and leaves all approvals to the owner", async () => {
    const owner = "legacy"
    const old = await startFreeStudy(pool, owner, input, inspect)
    assert.ok(old?.brandId && old.result)
    const profile = async () => (await pool.query("SELECT * FROM brand_profiles WHERE brand_id=$1", [old.brandId])).rows
    const before = await profile()
    assert.equal(await start(owner), null)
    assert.equal(await upgrade("other"), null)
    const race = await Promise.all([upgrade(owner), upgrade(owner)])
    assert.equal(race.filter(Boolean).length, 1)
    const job = race.find(Boolean)
    assert.ok(job)
    assert.equal(job.brand, old.brandId)
    assert.equal(job.input.website, input.website)
    const running = await getFreeStudy(pool, owner)
    assert.equal(running?.status, "running")
    assert.deepEqual(running.previous, old.result)
    assert.equal("flow" in running, false)
    assert.equal(await retry(owner), null)
    assert.equal(await upgrade(owner), null)
    assert.equal(await hasDraftSubscription(pool, owner, job.brand), false)
    await withinFreeStudy(owner, job.brand, job, async () => {
      assert.equal(await hasDraftSubscription(pool, owner, job.brand), true)
      assert.equal(await hasDraftSubscription(pool, owner, "another-brand"), false)
      assert.equal(await hasDraftSubscription(pool, "other", job.brand), false)
      assert.equal(await hasSubscription(pool, owner), false)
      assert.equal(await subscribed(pool, owner), false)
      assert.equal(await studioProfile(pool, owner, job.brand), null)
    })
    await runFreeResearch(pool, job, workers)
    const done = await getFreeStudy(pool, owner)
    assert.equal(done?.status, "ready", done?.error)
    assert.equal(done.stage, "report")
    assert.equal(done.brandId, old.brandId)
    assert.equal(done.result?.engine, "f1")
    assert.equal(done.result.summary, understanding.summary)
    assert.equal(done.result.plan.objective, strategyProposal().objective)
    assert.deepEqual(done.result.week.items.map(i => i.title), scheduleFixture().posts.map(p => p.title))
    assert.deepEqual(await profile(), before)
    assert.equal((await pool.query("SELECT 1 FROM brands WHERE workspace_id=$1", [job.workspace])).rowCount, 1)
    assert.equal((await readDiscovery(pool, owner, job.id))?.payload.understanding?.summary, understanding.summary)
    assert.equal(await readBrandDossier(pool, owner, job.brand), null)
    const strategy = await readStrategyView(pool, owner, job.brand)
    assert.equal(strategy.latest?.status, "proposed")
    assert.equal(strategy.active, null)
    assert.equal((await readPlanningRun(pool, owner, job.id))?.status, "ready")
    const posts = await readWeeklyPosts(pool, owner, job.id)
    assert.equal(posts?.status, "ready")
    assert.equal(posts.payload.outlineOnly, true)
    assert.deepEqual(posts.payload.outline, scheduleFixture())
    assert.deepEqual(posts.payload.copies, {})
    assert.equal(posts.approvedAt, null)
    assert.equal(await getFreeStudy(pool, "other"), null)
    assert.equal(await readDiscovery(pool, "other", job.id), null)
    assert.equal(await readPlanningRun(pool, "other", job.id), null)
    assert.equal(await readWeeklyPosts(pool, "other", job.id), null)
    assert.equal(await withinFreeStudy(owner, job.brand, job, () => hasDraftSubscription(pool, owner)), false)
    assert.equal(await start(owner), null)
    assert.equal(await upgrade(owner), null)
    assert.equal(await retry(owner), null)
    assert.deepEqual(await getFreeStudy(pool, owner), done)
  })

  await t.test("expired leases lose their grant and a stale callback cannot consume the replacement", async () => {
    const owner = "stale"
    const job = await start(owner, { ...input, website: "" })
    assert.ok(job)
    assert.equal(await canStartStudy(pool, owner), false)
    assert.equal(await start(owner), null)
    await pool.query("UPDATE free_studies SET lease_until=now()-interval '1 minute' WHERE owner_id=$1", [owner])
    assert.equal((await getFreeStudy(pool, owner))?.status, "failed")
    const race = await Promise.all([retry(owner), retry(owner)])
    assert.equal(race.filter(Boolean).length, 1)
    const next = race.find(Boolean)
    assert.ok(next)
    assert.equal(next.brand, job.brand)
    assert.equal(next.id, job.id)
    assert.notEqual(next.token, job.token)
    assert.equal(await withinFreeStudy(owner, job.brand, job, () => hasDraftSubscription(pool, owner)), false)
    let staleCalls = 0
    await runFreeResearch(pool, job, { ...workers, runBrandDiscovery: async () => { staleCalls++ } })
    assert.equal(staleCalls, 0)
    assert.equal((await getFreeStudy(pool, owner))?.status, "running")
    await runFreeResearch(pool, next, workers)
    assert.equal((await getFreeStudy(pool, owner))?.status, "ready")
  })

  await t.test("unavailable sources allow adding context on retry but never replacing the website", async () => {
    const owner = "offline"
    const job = await start(owner, { ...site(owner), notes: "" })
    assert.ok(job)
    await runFreeResearch(pool, job, { ...workers, async runBrandDiscovery(pool, owner, id) {
      const claim = await claimDiscovery(pool, owner, id)
      assert.ok(claim)
      await failDiscoveryStep(pool, claim.session, claim.token, "SOURCE_UNAVAILABLE")
    } })
    assert.equal((await getFreeStudy(pool, owner))?.error, "unavailable")
    assert.equal(await queueFreeResearch(pool, owner, "retry", { ...input, website: "https://other.example/" }, ""), null)
    assert.equal(await queueFreeResearch(pool, owner, "retry", null, "short"), null)
    const next = await queueFreeResearch(pool, owner, "retry", null, note)
    assert.ok(next)
    assert.equal(next.id, job.id)
    assert.equal(next.brand, job.brand)
    await runFreeResearch(pool, next, workers)
    const done = await getFreeStudy(pool, owner)
    assert.equal(done?.status, "ready")
    assert.equal(done.website, site(owner).website)
    assert.equal(done.notes, note)
    assert.ok((await readDiscovery(pool, owner, job.id))?.payload.input.notes.includes(note))
  })

  await t.test("failed outline is retryable without rerunning the completed stages or changing the brand", async () => {
    const owner = "retry"
    const job = await start(owner)
    assert.ok(job)
    await runFreeResearch(pool, job, { ...workers, async runWeeklyPosts(pool, owner, id) {
      const claim = await claimWeeklyPosts(pool, owner, id)
      assert.ok(claim)
      await failWeeklyPosts(pool, id, claim.token)
    } })
    assert.equal((await readWeeklyPosts(pool, owner, job.id))?.status, "failed")
    const failed = await getFreeStudy(pool, owner)
    assert.equal(failed?.status, "failed")
    assert.equal(failed.stage, "creative")
    assert.equal(failed.result, null)
    assert.equal(await upgrade(owner), null)
    const next = await retry(owner)
    assert.ok(next)
    assert.equal(next.id, job.id)
    assert.equal(next.brand, job.brand)
    assert.equal(next.input.website, site(owner).website)
    const repeated: string[] = []
    await runFreeResearch(pool, next, { ...workers,
      runBrandDiscovery: async () => { repeated.push("discovery") },
      runSocialStrategy: async () => { repeated.push("strategy") },
      runWeeklyPlanning: async () => { repeated.push("planning") },
    })
    assert.deepEqual(repeated, [])
    assert.equal((await getFreeStudy(pool, owner))?.status, "ready")
    assert.equal(await retry(owner), null)
  })

  assert.equal((await pool.query("SELECT 1 FROM brand_dossiers")).rowCount, 0)
  assert.equal((await pool.query("SELECT 1 FROM sandbox_checkouts")).rowCount, 2)

  await t.test("a verified calculator update affects only its eligible study once, preserving the work and original report", async () => {
    const owner="first-party"
    const site={...input,name:"UNDA",website:"https://unda.pro/"}
    const initial={...await inspect(),url:site.website}
    await pool.query(`INSERT INTO auth_user(id,name,email,"emailVerified") VALUES($1,'User','first-party@example.test',true)`,[owner])
    const original=await startFreeStudy(pool,owner,site,async()=>initial)
    const job=await upgrade(owner)
    assert.ok(job)
    await runFreeResearch(pool,job,{...workers,inspect:async()=>initial})
    const before=await getFreeStudy(pool,owner)
    assert.ok(before?.result?.engine==="f1")
    assert.ok(before.result.research)
    assert.equal((await pool.query("SELECT 1 FROM weekly_video_production WHERE owner_id=$1",[owner])).rowCount,0)
    assert.equal((await pool.query("SELECT 1 FROM reel_jobs WHERE owner_id=$1",[owner])).rowCount,0)
    assert.equal((await pool.query("SELECT 1 FROM reel_credit_reservations")).rowCount,0)
    await pool.query("UPDATE brand_discovery_sessions SET payload=jsonb_set(payload,'{buyerResearch}',$2) WHERE id=$1",[job.id,{decisions:[]}])
    const rates="349,3490,699,6990,2099,20990"
    let calls=0
    const reason:BrandReasoner=async <T,>()=>{
      calls++
      return {decisions:[{offerKeys:understanding.offers.map((o,i)=>"o"+(i+1)),priceIds:["p1","p2"],
        buyer:"Owner",question:"How much?",priceReasoning:"Compare terms",alternatives:[],trust:"",value:"",
        noPurchase:"",timing:"",marketComparison:"",firstTest:"",disconfirm:""}]} as T
    }
    assert.equal(await reviewFirstPartyPrices(pool,"wrong",reason),false)
    assert.equal(calls,0)
    await assert.rejects(reviewFirstPartyPrices(pool,rates,async()=>{throw Error("interrupted")}))
    assert.deepEqual(await getFreeStudy(pool,owner),before)
    assert.equal(await reviewFirstPartyPrices(pool,rates,reason),true)
    const after=await getFreeStudy(pool,owner)
    assert.ok(after?.result?.engine==="f1")
    assert.deepEqual(after?.previous,original?.result)
    assert.deepEqual(after?.result?.week,before.result.week)
    assert.deepEqual(after?.result?.plan,before.result.plan)
    assert.equal(after?.result?.research?.priceReview?.prices.length,6)
    assert.deepEqual(after?.result?.research?.buyers[0]?.prices.map(p=>p.amount),["349","3490"])
    assert.equal(await reviewFirstPartyPrices(pool,rates,reason),false)
    assert.equal(calls,1)
  })

  await t.test("a paid conversion preserves the archived preview, researches current connections and starts a fresh plan", async () => {
    const owner = "legacy"
    const study = await getFreeStudy(pool, owner)
    assert.ok(study?.brandId)
    const brand = study.brandId
    let dispatches = 0
    const request = (action: string, state?: StudioSnapshot) => {
      const form = new FormData()
      form.set("id", brand)
      form.set("action", "studio." + action)
      if (state) form.set("expected", state.token)
      if (action === "start") form.set("language", "ka")
      if (action === "confirm") for (const goal of state?.study?.goals ?? []) form.append("goal", goal.id)
      return cabinetStudio(pool, owner, form, () => { dispatches++ })
    }
    const advance = async (action: string, state?: StudioSnapshot): Promise<StudioSnapshot> => {
      const response = await request(action, state)
      const body = await response.json()
      assert.equal(response.status, 200, action + " " + body.message)
      return body
    }
    assert.equal((await request("read")).status, 403)
    await pool.query(`INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      SELECT 'legacy',id,'solo','month',24900,'approved',now(),now()+interval '1 month','solo','month'
      FROM workspaces WHERE owner_user_id=$1`, [owner])
    // Enable the cabinet UI, recording dispatches without executing any callback.
    process.env.OPENAI_API_KEY = "test-only-no-provider"
    const initial = await advance("read")
    assert.equal(initial.study, null)
    assert.deepEqual(initial.intake?.active, [])
    assert.equal(initial.strategy, null)
    assert.equal(initial.plan, null)
    assert.equal(initial.posts, null)
    const preview = await readDiscovery(pool, owner, undefined, brand)
    assert.equal(preview?.status, "ready")
    const id = preview.id
    const before = await readWeeklyPosts(pool, owner, id)
    assert.ok(before?.payload.outlineOnly && before.payload.outline)
    assert.equal((await request("accept", initial)).status, 409)
    assert.equal((await request("posts", initial)).status, 409)
    assert.equal((await request("confirm", initial)).status, 409)
    assert.equal(dispatches, 0)
    await withinStudio(owner,brand,()=>connectedFixture(pool,owner,brand))
    const selected = await advance("read")
    assert.deepEqual(selected.intake?.active, ["facebook","instagram"])
    assert.equal(dispatches, 0)
    const started = await advance("start", selected)
    assert.equal(started.study?.status, "queued")
    const discovery = await withinStudio(owner,brand,()=>claimDiscovery(pool,owner,started.study!.id))
    assert.ok(discovery)
    const completed = await completeFixture(discovery.session)
    completed.payload.paidResearch = await withinStudio(owner,brand,()=>researchChannels(pool,owner,brand,completed,channelReasoner()))
    assert.ok(await finishDiscoveryStep(pool,discovery.session,discovery.token,completed.payload,"ready"))
    const ready = await advance("read")
    assert.equal(ready.channelStudy?.status, "ready")
    assert.deepEqual(ready.channelStudy.reports.map(r => r.connected), [true,true,false])
    const confirmed = await advance("confirm", ready)
    assert.equal(confirmed.study?.status, "confirmed")
    assert.equal(confirmed.plan, null)
    assert.equal((await request("posts", confirmed)).status, 409)
    assert.equal(confirmed.channelStudy?.status,"ready")
    assert.deepEqual(confirmed.channelStudy.reports, ready.channelStudy.reports)
    assert.equal((await request("accept", confirmed)).status,409)
    const fresh=await advance("strategy",confirmed)
    assert.equal(fresh.strategy?.status,"queued")
    assert.notEqual(fresh.strategy.id,id)
    const claim=await withinStudio(owner,brand,()=>claimStrategy(pool,owner,fresh.strategy!.id))
    assert.ok(claim)
    assert.equal(claim.strategy.payload.previousProposal,null)
    const proposal=strategyProposal()
    proposal.channels.forEach(c=>{c.action="continue"})
    await pool.query("UPDATE social_strategies SET status='proposed',payload=$3,lease_token=NULL,lease_until=NULL WHERE id=$1 AND lease_token=$2",
      [fresh.strategy.id,claim.token,{...claim.strategy.payload,sources:[],proposal}])
    const accepted = await advance("accept",await advance("read"))
    assert.equal(accepted.strategy?.status, "approved")
    assert.equal(accepted.plan,null)
    const current=await advance("week",accepted)
    assert.equal(current.plan?.status,"queued")
    assert.notEqual(current.plan.id,id)
    assert.equal(dispatches,3)
    const archived = await readWeeklyPosts(pool,owner,id)
    assert.equal(archived?.payload.outlineOnly,true)
    assert.deepEqual(archived.payload.outline,before.payload.outline)
    assert.equal(await withinStudio(owner,brand,()=>claimWeeklyPosts(pool,owner,id)),null)
    assert.deepEqual(await getFreeStudy(pool, owner), study)
  })
  for (const table of ["workspace_subscriptions", "weekly_post_assets", "social_content_schedules", "social_publication_inputs"])
    assert.equal((await pool.query("SELECT 1 FROM " + table)).rowCount, 0, table)
})
