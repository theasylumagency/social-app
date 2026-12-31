import { channelKey } from "../src/infrastructure/postgres/channel-study"
import { runWeeklyPosts } from "../src/worker/weekly-posts"
import assert from "node:assert/strict"
import test from "node:test"
import type { Pool } from "pg"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { WeeklyPostsClient } from "../src/app/workspace/weekly-posts-client"
import { beginWeeklyPosts } from "../src/infrastructure/postgres/weekly-posts-store"
import { finishTeam, pendingTeamTasks, reopenHeldConcepts, startTeam } from "../src/application/weekly-planning/team"
import { checkConcept } from "../src/application/weekly-planning/team-check"
import { createPostSchedule, postFacts, reviewPosts } from "../src/application/weekly-planning/posts"
import { channelPlanCadence, executableChannelPlan, POST_CHANNELS } from "../src/blueprints/social/weekly-planning/channel-plan"
import { emptyPosts, type PostsBatch } from "../src/blueprints/social/weekly-planning/posts"
import { IDEA_CHECKS } from "../src/blueprints/social/ideas"
import { effectiveRequest } from "./context-request-fixture"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { copyFixture, editorialFixture, scheduleFixture } from "./weekly-posts-fixture"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import type { Assignment, TeamWork } from "../src/blueprints/social/creative/team"

const run = await completePlanningFixture(await planningFixture())
function connectedRows(sql:string) {
  const basis=run.payload.basis
  const accounts=[{channel:"facebook"},{channel:"instagram"}]
  const key=channelKey(basis,accounts)
  if (sql.includes("AS studio FROM weekly_planning_runs")) return {rows:[{owner_user_id:run.ownerId,brand_id:run.brandId,studio:false}]}
  if (sql.includes("socialStrategy,payload,channelStudy,key")) return {rows:[{brand_id:run.brandId,key}]}
  if (sql.includes("FROM workspace_subscriptions")) return {rows:[{paid_at:new Date(0),expires_at:new Date(Date.now()+86400000)}]}
  if (sql.includes("FROM brand_dossiers")) return {rows:[{session_id:basis.sessionId,revision:basis.revision,confirmed_at:new Date(basis.confirmedAt),payload:basis.payload}]}
  if (sql.includes("FROM social_provider_account_bindings")) return {rows:accounts}
  if (sql.includes("FROM brand_discovery_events")) return {rows:[{payload:{key,status:"ready"}}]}
}
const job: Assignment = { subject: "brand", directionKey: "d1", purpose: "interest",
  reaction: "ნივთს უკეთ დააკვირდეს", signal: "გვერდის ნახვები მომდევნო დღეს" }
const noCall = async () => { throw Error("Unexpected paid call") }
const ctx = { brandId: run.brandId, week: run.week, directions: run.payload.directions, objective: run.payload.objective }
async function record(work: TeamWork, key: string, fails: boolean, repaired: boolean) {
  const slot = work.slots.find(s => s.key === key)!
  const concept = (fails ? "შეუსაბამო ნომერი" : "სკამის სახელური") + " " + key.slice(1)
  const response = { claims: [], checks: [...IDEA_CHECKS], findings: fails
    ? [{ component: "frame", reason: "privacy", note: "ტელეფონის ნომერი ჩანს", fix: "დამალე ნომერი" }] : [] }
  const check = await checkConcept(async <T,>() => response as T, ctx, work, key, concept, { ...job, channel: slot.channel }, {})
  work.records[(repaired ? "repair:" : "director:") + key] = { concept, followUp: null }
  work.records[(repaired ? "recheck:" : "check:") + key] = check
}

async function fixture(blocked: string[], declined: string[] = [], facebook = 4, instagram = 4) {
  const p = emptyPosts()
  const cadence = { facebook, instagram, linkedin: 0 }
  const plan = { ...run, payload: { ...run.payload, cadence } }
  p.channelPlan = { channels: POST_CHANNELS.map(channel => ({ channel, count: cadence[channel],
    role: "ინტერესი", reason: "შემეცნება", omissionReason: cadence[channel] ? null : "ამ კვირაში არ ვიყენებთ" })) }
  const team = p.team = startTeam({ business: "სახელოსნო", audiences: [], platforms: ["facebook", "instagram"] }, p)
  const brief: Record<string, Assignment> = {}
  for (const { key } of team.slots) {
    brief[key] = job
    team.records["observer:" + key] = { details: ["სკამის მარცხენა მხარე"] }
    team.records["associator:" + key] = { details: ["კვალი"] }
    if (declined.includes(key)) {
      team.pilot ??= {}
      team.pilot[key] = { arm: "pair", first: "observer" }
      team.records["observer:" + key] = { concept: "პირველი უარყოფილი ვარიანტი" }
      team.records["associator:" + key] = { concept: "მეორე უარყოფილი ვარიანტი" }
      team.records["director:" + key] = { concept: "", followUp: null,
        selection: { choice: "neither", selected: null, reason: "ამოცანას აცდენილია" } }
      continue
    }
    await record(team, key, blocked.includes(key), false)
    if (blocked.includes(key)) await record(team, key, true, true)
  }
  team.records["brief:c1"] = brief
  return { p, team, plan }
}

function planAdditions(keys: string[]): BrandReasoner {
  return async <T,>(call: BrandModelCall) => {
    assert.equal(call.step, "post_schedule")
    const input = call.input as { creativeDirections: { key: string; platforms: ("facebook"|"instagram")[] }[] }
    assert.deepEqual(input.creativeDirections.map(d => d.key), keys)
    assert.doesNotMatch(JSON.stringify(input), /შეუსაბამო ნომერი|უარყოფილი ვარიანტი/)
    const result = scheduleFixture()
    result.posts = input.creativeDirections.map(d => {
      const post = scheduleFixture().posts[0]!
      post.title += " #" + d.key.slice(1)
      post.brief.job += " #" + d.key.slice(1)
      post.channels = post.channels.filter(c => d.platforms.some(v => v === c.channel))
      post.creativeDirectionKey = d.key
      post.consideration = { readerInterest: "ძველი სკამის ამბავი", purchaseStep: null, series: null,
        boost: { decision: "observe", reason: "დავაკვირდეთ ინტერესს", signal: job.signal, study: null } }
      return post
    })
    assert.deepEqual(validateSchema(result, call.schema), [])
    assert.deepEqual(call.validate?.(result), [])
    return result as T
  }
}

async function ready(f: Awaited<ReturnType<typeof fixture>>) {
  const { team, p, plan } = f
  finishTeam(team, p, true)
  p.outline = await createPostSchedule(plan, planAdditions(p.creative!.directions.map(d => d.key)), p)
  const keys = p.outline.posts.map((post, i) => {
    const key = "p" + (i + 1)
    const variant = copyFixture().variants.find(v => v.channel === post.channels[0]?.channel)!
    p.copies[key] = { variants: [{ ...variant, caption: post.title }] }
    return key
  })
  p.review = { summary: "შემოწმებულია", issues: [], editorial: editorialFixture(keys) }
  return p
}

test("one exhausted correction among eight keeps the exact seven, including the other channel", async () => {
  const f = await fixture(["c1"])
  const p = await ready(f)
  assert.deepEqual(p.heldConcepts, [{ key: "c1", channel: "facebook", reason: "correction" }])
  assert.equal(p.ideaBank?.length, 7)
  assert.equal(p.outline!.posts.length, 7)
  assert.deepEqual(channelPlanCadence(p.channelPlan!), { facebook: 4, instagram: 4, linkedin: 0 })
  assert.deepEqual(channelPlanCadence(executableChannelPlan(p.channelPlan!, p.heldConcepts)), { facebook: 3, instagram: 4, linkedin: 0 })
  assert.throws(() => executableChannelPlan(p.channelPlan!, [...p.heldConcepts!, ...p.heldConcepts!]))
  const broken = structuredClone(p)
  broken.ideaBank!.pop()
  await assert.rejects(createPostSchedule(f.plan, noCall, broken), /unreviewed/)
})

test("owner recovery reuses the original brief and every completed copy, key, day and receipt", async () => {
  const f = await fixture(["c6"])
  const p = await ready(f)
  p.preparationEvidence = { a: { text: "შემოწმებულია", at: "2026-12-26", revision: "accepted", by: "owner" } }
  const before = structuredClone(p)
  reopenHeldConcepts(p)
  assert.deepEqual(pendingTeamTasks(f.team), [{ stage: "repair", key: "c6" }])
  assert.equal(f.team.previousRepairs?.c6?.length, 1)
  await record(f.team, "c6", false, true)
  finishTeam(f.team, p, true)
  assert.equal(p.heldConcepts, undefined)
  p.outline = await createPostSchedule(f.plan, planAdditions(["c6"]), p)
  assert.deepEqual(p.outline.posts.slice(0, 7), before.outline!.posts)
  assert.equal(p.outline.posts[7]?.creativeDirectionKey, "c6")
  assert.deepEqual(p.copies, before.copies)
  assert.deepEqual(p.preparationEvidence, before.preparationEvidence)
  assert.equal(p.ideaBank?.length, 8)
  assert.throws(() => reopenHeldConcepts(p))
})

test("another failed attempt spends nothing on existing plan, writers or reviewer", async () => {
  const f = await fixture(["c3"])
  const p = await ready(f)
  const kept = structuredClone(p.outline)
  reopenHeldConcepts(p)
  await record(f.team, "c3", true, true)
  finishTeam(f.team, p, true)
  assert.deepEqual(await createPostSchedule(f.plan, noCall, p), kept)
  assert.equal((await reviewPosts(f.plan, p, noCall, noCall)).editorial?.posts.length, 7)
  assert.equal(p.heldConcepts?.length, 1)
})

test("all held skips the planner, preserves both reasons and reopens no other tasks", async () => {
  const f = await fixture(["c2"], ["c1"], 1, 1)
  const { team, p, plan } = f
  finishTeam(team, p, true)
  assert.equal(p.heldConcepts?.length, 2)
  p.outline = await createPostSchedule(plan, noCall, p)
  assert.deepEqual(p.outline.posts, [])
  p.review = { issues: [], summary: "გადადებულია" }
  reopenHeldConcepts(p)
  assert.deepEqual(pendingTeamTasks(team), [
    { stage: "observer", key: "c1" }, { stage: "associator", key: "c1" }, { stage: "repair", key: "c2" },
  ])
  assert.equal(team.previousPairs?.c1?.length, 1)
  assert.equal(team.previousRepairs?.c2?.length, 1)
})

test("the client displays a held-only action before approval, never showing rejected material", async () => {
  const payload = await ready(await fixture(["c1"], ["c2"]))
  const batch: PostsBatch = { runId: run.id, status: "ready", step: "ready", payload, error: null, leaseUntil: null,
    approvedAt: null, updatedAt: "2026-12-26T10:00:00.000Z" }
  const html = () => renderToStaticMarkup(createElement(WeeklyPostsClient, { run, batch, assets: [], onAssets: noCall,
    onStart: noCall, onRetry: noCall, onRetryHeld: noCall, busy: false }))
  assert.match(html(), /გადადებულია 2 ჩანაფიქრი/)
  assert.match(html(), /მხოლოდ გადადებულ/)
  assert.doesNotMatch(html(), /შეუსაბამო ნომერი|უარყოფილი ვარიანტი/)
  batch.approvedAt = batch.updatedAt
  assert.doesNotMatch(html(), /მხოლოდ გადადებულ/)
})

test("explicit retry locks a ready unapproved version and rejects stale or repeated clicks", async () => {
  const payload = await ready(await fixture(["c3"]))
  const version = new Date("2026-12-26T10:00:00.000Z")
  let queued = false
  const pool = { connect: async () => ({
    release: () => {},
    query: async (sql: string, values: string[]) => {
      const connected=connectedRows(sql)
      if (connected) return connected
      if (sql.includes("SELECT count")) return { rows: [{ n: 0 }] }
      if (sql.includes("SELECT * FROM weekly_post_batches")) {
        assert.match(sql, /status='ready'[\s\S]*approved_at IS NULL FOR UPDATE/)
        return { rows: queued ? [] : [{ updated_at: version, payload: structuredClone(payload) }] }
      }
      if (sql.includes("UPDATE weekly_post_batches")) {
        const p = JSON.parse(values[1]!)
        assert.deepEqual(Object.keys(p.copies), Object.keys(payload.copies))
        assert.deepEqual(p.team.slots.map((s: {key: string}) => s.key), ["c3"])
        queued = true
      }
      return { rowCount: 1, rows: [] }
    },
  }) } as unknown as Pool
  const retry = (heldAt: string) => beginWeeklyPosts(pool, run.ownerId, run.id, run.version, { heldAt })
  await assert.rejects(retry("old"))
  assert.equal(queued, false)
  await retry(version.toISOString())
  assert.equal(queued, true)
  await assert.rejects(retry(version.toISOString()))
})

test("only scoped, verified evidence covering the planned day reaches the copy context", async () => {
  const f = await fixture([])
  const p = await ready(f)
  const day = new Date(f.plan.week + "T00:00:00+04:00").getTime()
  const at = new Date().toISOString()
  const proof = { ref: "receipt", brandId: run.brandId, type: "price" as const,
    text: "სკამის ფასი 99 ლარია.", source: "private-source", verifiedAt: at,
    validUntil: new Date(Math.max(Date.parse(at), day) + 86400000 * 8).toISOString(), result: "verified" as const }
  const selected = p.outline!.posts[0]!
  const other = p.outline!.posts[1]!
  assert.deepEqual(postFacts(run, p, selected, at).publicFacts, [])
  const claims = p.ideaBank![0]!.components.claims
  claims.push({ id: "claim-1", type: "price", kind: "explicit", text: proof.text, evidenceRef: proof.ref, verification: "verified", evidence: proof })
  const facts = postFacts(run, p, selected, at)
  assert.deepEqual(facts.publicFacts, [proof.text])
  assert.doesNotMatch(JSON.stringify(facts), /private-source/)
  assert.deepEqual(postFacts(run, p, other, at).publicFacts, [])
  proof.brandId = "other"
  assert.deepEqual(postFacts(run, p, selected, at).publicFacts, [])
  proof.brandId = run.brandId
  proof.validUntil = new Date(Date.parse(at) + 3600000).toISOString()
  const future = { ...run, week: new Date(Date.parse(at) + 86400000).toISOString().slice(0, 10) }
  assert.deepEqual(postFacts(future, p, selected, at).publicFacts, [])
  proof.validUntil = at
  assert.deepEqual(postFacts(run, p, selected, at).publicFacts, [])
})

test("worker checkpoints seven, writes only seven and makes a single final review", async t => {
  const { p, plan } = await fixture(["c6"])
  p.audienceResearch = { situations: [] }
  const schedule = (await ready(await fixture(["c6"]))).outline!
  const calls: string[] = []
  const env = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, SOCIAL_CREATIVE_ENABLED: process.env.SOCIAL_CREATIVE_ENABLED }
  t.after(() => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.OPENAI_API_KEY = "test-only"
  process.env.SOCIAL_CREATIVE_ENABLED = "true"
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = effectiveRequest(String(init.body))
    const step = body.text.format.name.slice("brand_".length)
    calls.push(step)
    const input = JSON.parse(body.input)
    assert.doesNotMatch(body.input, /შეუსაბამო ნომერი/)
    const output = step === "post_schedule" ? schedule
      : step === "post_review" ? { summary: "დასრულებულია", posts: Object.keys(input.drafts).map(postKey => ({ postKey, issues: [] })) }
      : { variants: [{ ...copyFixture().variants[0]!, channel: input.task.channels[0], caption: input.task.brief.job }] }
    return Response.json({ status: "completed", output: [{ content: [{ type: "output_text", text: JSON.stringify(output) }] }] })
  })
  const batch = { run_id: plan.id, payload: p, status: "queued", step: "outline", updated_at: new Date() }
  const pool = { query: async (sql: string, args: string[]) => {
    const connected=connectedRows(sql)
    if (connected) return connected
    if (sql.includes("AS remarks FROM social_strategies")) return {rows:[{remarks:[]}]}
    if (sql.includes("LEFT JOIN team_context_cache")) return {rowCount:1,rows:[{slot:null}]}
    if (sql.includes("INSERT INTO team_context_cache")) return {rowCount:1}
    if (sql.startsWith("SELECT s.*")) return { rows: [{ paid_at: new Date(0), expires_at: new Date(Date.now() + 86400000) }] }
    if (sql.startsWith("UPDATE weekly_post_batches p SET status='running'") || sql.startsWith("SELECT p.*"))
      return { rows: [structuredClone(batch)] }
    if (sql.startsWith("SELECT r.*")) return { rows: [{ ...plan, brand_id: plan.brandId, owner_user_id: plan.ownerId,
      created_at: new Date(), updated_at: new Date() }] }
    if (sql.startsWith("INSERT INTO weekly_planning_model_runs")) return { rowCount: 1 }
    if (sql.startsWith("UPDATE weekly_post_batches SET payload=jsonb_set(payload,ARRAY['copies'")) {
      batch.payload.copies[args[2]!] = JSON.parse(args[3]!)
      return { rowCount: 1 }
    }
    if (sql.startsWith("UPDATE weekly_post_batches SET payload=$3")) {
      batch.payload = JSON.parse(args[2]!)
      batch.step = args[3]!
      batch.status = args[4]!
      return { rowCount: 1 }
    }
    throw Error("Unexpected batch failure or operation: " + sql.slice(0, 90))
  } } as unknown as Pool
  await runWeeklyPosts(pool, run.ownerId, plan.id)
  assert.equal(batch.status, "ready")
  assert.deepEqual(batch.payload.heldConcepts?.map(h => h.key), ["c6"])
  assert.equal(Object.keys(batch.payload.copies).length, 7)
  assert.deepEqual(calls.sort(), ["post_schedule", "post_review", ...Array.from({ length: 7 }, (_, i) => "post_writer_p" + (i + 1))].sort())
})

test("automatic copy repair revisits only the affected draft and preserves earlier feedback", async () => {
  const f = await fixture([])
  const p = await ready(f)
  p.repairs = 1
  p.review!.issues = [
    { postKey: "p2", severity: "blocking", message: "სახელი არასწორად წერია" },
    { postKey: "p6", severity: "advisory", message: "შეინახეთ ორიგინალი" },
  ]
  const updated = await reviewPosts(f.plan, p, async <T,>(call: BrandModelCall) => {
    const input = call.input as { drafts: object; postContexts: { postKey: string }[] }
    assert.deepEqual(Object.keys(input.drafts), ["p2"])
    assert.deepEqual(input.postContexts.map(c => c.postKey), ["p2"])
    return { summary: "სახელი გასწორებულია", posts: [{ postKey: "p2", issues: [] }] } as T
  }, noCall)
  assert.equal(updated.editorial?.posts.length, 8)
  assert.equal(updated.editorial?.posts[1]?.postKey, "p2")
  assert.deepEqual(updated.issues, [p.review!.issues[1]])
})
