import { effectiveRequest } from "./context-request-fixture"
import { connectedFixture } from "./channel-study-fixture"
import { creativeSituations } from "../src/blueprints/social/creative/model"
import { preparationFixture } from "./weekly-preparation-fixture"
import { IDEA_CHECKS } from "../src/blueprints/social/ideas"
import { subscribeFixture, strategicBrandFixture } from "./strategic-integration-fixture"
import { currentWeek, shiftWeek } from "../src/application/dashboard/model"
import { approveStrategy, proposeStrategy } from "../src/infrastructure/postgres/social-strategy-store"
import { strategyProposal } from "./social-strategy-fixture"
import assert from "node:assert/strict"
import test from "node:test"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { Pool } from "pg"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { saveDiscoveryDraft, startDiscovery, claimDiscovery, finishDiscoveryStep, confirmDiscovery } from "../src/infrastructure/postgres/brand-discovery-store"
import { confirmedBasis } from "../src/infrastructure/postgres/outline-sources"
import { saveSourceRefresh, resolvePreparation, readPlanningRun, readPlanningView, beginWeeklyPlanning, claimPlanningRun, finishPlanningStep, failPlanningStep, retryPlanningRun, approvePlanningRun, changeWeeklyCadence } from "../src/infrastructure/postgres/weekly-planning-store"
import { readWeeklyBrief } from "../src/infrastructure/postgres/dashboard-store"
import { completePlanningFixture, discoveryFixture } from "./weekly-planning-fixture"
import { beginWeeklyPosts, claimWeeklyPosts, readWeeklyPosts, saveWeeklyPosts, savePostCopy, failWeeklyPosts, mutatePostAsset, readPostAsset, listPostAssets } from "../src/infrastructure/postgres/weekly-posts-store"
import { scheduleFixture, copyFixture, editorialFixture } from "./weekly-posts-fixture"
import sharp from "sharp"
import { repairWeeklyPosts } from "../src/infrastructure/postgres/weekly-posts-repair"
import { MODEL_CALL_MAX_MS, OPERATOR_LEASE_MS, MODEL_STAGE_RESERVE_MS } from "../src/infrastructure/models/runtime-policy"
import { runWeeklyPosts } from "../src/worker/weekly-posts"
import { audienceResearchFixture, creativeProposal, creativeReviewFixture } from "./creative-fixture"

test("weekly planning is owner-scoped, durable, revisioned, foundation-bound and atomically approved", { skip: !process.env.DATABASE_URL }, async (t) => {
  const admin = new Pool({ connectionString: process.env.DATABASE_URL })
  const schema = `planning_test_${randomUUID().replaceAll("-", "")}`
  assert.match(schema, /^planning_test_[a-f0-9]{32}$/)
  await admin.query(`CREATE SCHEMA "${schema}"`)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}` })
  t.after(async () => { await pool.end(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end() })
  for (const file of (await readdir(new URL("../db/migrations/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort()) await pool.query(await readFile(new URL(`../db/migrations/${file}`, import.meta.url), "utf8"))
  for (const id of ["owner", "other"]) { await pool.query('INSERT INTO auth_user(id,name,email,"emailVerified") VALUES($1,$1,$2,true)', [id, `${id}@example.test`]); await ensurePersonalWorkspace(pool, id) }
  await subscribeFixture(pool, "owner")
  const discovery = await discoveryFixture()
  await saveDiscoveryDraft(pool, "owner", discovery.id, discovery.payload.input, null)
  await startDiscovery(pool, "owner", discovery.id, 1, discovery.payload.input)
  const d = (await claimDiscovery(pool, "owner", discovery.id))!
  assert.ok(Date.parse(d.session.leaseUntil!) - Date.now() > MODEL_CALL_MAX_MS)
  await finishDiscoveryStep(pool, d.session, d.token, discovery.payload, "ready")
  const brandId = await confirmDiscovery(pool, "owner", discovery.id, 1, [], "ka")
  await connectedFixture(pool,"owner",brandId)
  const strategy = await proposeStrategy(pool, "owner", { id: randomUUID(), brandId })
  strategy.payload.proposal = strategyProposal(); strategy.payload.sources = []
  await pool.query("UPDATE social_strategies SET status='proposed',payload=$2::jsonb WHERE id=$1", [strategy.id, JSON.stringify(strategy.payload)])
  await approveStrategy(pool, "owner", brandId, strategy.id, 1)
  const originalBrand = (await pool.query("SELECT payload FROM brand_dossiers WHERE brand_id=$1", [brandId])).rows[0].payload
  const input = { id: randomUUID(), brandId, week: currentWeek(), priority: "" }
  await assert.rejects(() => beginWeeklyPlanning(pool, "other", input))
  await assert.rejects(() => beginWeeklyPlanning(pool, "owner", { ...input, week: "2026-09-08" }))
  const [first, duplicate] = await Promise.all([beginWeeklyPlanning(pool, "owner", input), beginWeeklyPlanning(pool, "owner", { ...input, id: randomUUID() })])
  assert.equal(first.id, duplicate.id)
  assert.equal(await readPlanningRun(pool, "other", first.id), null)
  assert.equal((await readPlanningView(pool, "other", brandId, input.week)).run, null)
  assert.equal(await readWeeklyBrief(pool, "owner", brandId, input.week), null)
  const claims = await Promise.all([claimPlanningRun(pool, "owner", first.id), claimPlanningRun(pool, "owner", first.id)])
  assert.equal(claims.filter(Boolean).length, 1)
  const one = claims.find(Boolean)!
  assert.ok(Date.parse(one.run.leaseUntil!) - Date.now() > MODEL_CALL_MAX_MS)
  const check = {checkedAt:new Date().toISOString(),unchanged:[],changed:[],unavailable:["https://private.example/"],skipped:0}
  assert.equal((await confirmedBasis(pool,one.run)).sessionId,one.run.payload.basis.sessionId)
  await assert.rejects(confirmedBasis(pool,{...one.run,ownerId:"other"}))
  assert.equal(await saveSourceRefresh(pool,one.run,randomUUID(),check),false)
  assert.equal(await saveSourceRefresh(pool,one.run,one.token,check),true)
  assert.equal(await saveSourceRefresh(pool,one.run,one.token,check),false)
  assert.equal((await readPlanningView(pool,"owner",brandId,input.week)).run?.payload.sourceRefresh,undefined)
  await failPlanningStep(pool, one.run, one.token, "Test outage before model completion")
  await retryPlanningRun(pool, "owner", first.id, 1)
  const recovered = (await claimPlanningRun(pool, "owner", first.id))!
  assert.equal(recovered.run.step, "objective")
  assert.deepEqual(recovered.run.payload.sourceRefresh,check)
  assert.equal(await finishPlanningStep(pool, one.run, one.token, one.run.payload, "focus"), false)
  const ready = await completePlanningFixture(recovered.run)
  await finishPlanningStep(pool, recovered.run, recovered.token, ready.payload, "ready")
  await assert.rejects(() => approvePlanningRun(pool, "owner", first.id, 1), /პოსტების/)
  assert.equal((await readWeeklyPosts(pool, "owner", first.id))?.step, "outline")
  assert.equal(await readWeeklyPosts(pool, "other", first.id), null)
  await assert.rejects(() => beginWeeklyPosts(pool, "other", first.id, 1))
  const postClaims = await Promise.all([claimWeeklyPosts(pool, "owner", first.id), claimWeeklyPosts(pool, "owner", first.id)])
  assert.equal(postClaims.filter(Boolean).length, 1)
  const pc = postClaims.find(Boolean)!
  assert.ok(Date.parse(pc.batch.leaseUntil!) - Date.now() > MODEL_CALL_MAX_MS)
  // Simulate the end of the longest legitimate call; a second worker still cannot claim it.
  await pool.query("UPDATE weekly_post_batches SET lease_until=now()+($2 * interval '1 millisecond') WHERE run_id=$1", [first.id, OPERATOR_LEASE_MS - MODEL_CALL_MAX_MS])
  assert.equal(await claimWeeklyPosts(pool, "owner", first.id), null)
  const postPayload = { ...pc.batch.payload, outline: scheduleFixture() }
  await saveWeeklyPosts(pool, first.id, pc.token, postPayload, "writing")
  const wc = (await claimWeeklyPosts(pool, "owner", first.id))!
  await Promise.all([savePostCopy(pool, first.id, wc.token, "p1", copyFixture()), savePostCopy(pool, first.id, wc.token, "p2", copyFixture())])
  await failWeeklyPosts(pool, first.id, wc.token)
  await beginWeeklyPosts(pool, "owner", first.id, 1, true)
  assert.equal(Object.keys((await readWeeklyPosts(pool, "owner", first.id))!.payload.copies).length, 2)
  const resumed = (await claimWeeklyPosts(pool, "owner", first.id))!
  assert.equal(await savePostCopy(pool, first.id, wc.token, "p3", copyFixture()), false)
  const completePosts = { ...resumed.batch.payload, copies: { p1: copyFixture(), p2: copyFixture(), p3: copyFixture() }, review: { summary: "ტექსტები შემოწმებულია", issues: [] } }
  await saveWeeklyPosts(pool, first.id, resumed.token, { ...completePosts, review: { summary: "მეორე პოსტში მაგალითი უნდა მოინიშნოს", issues: [{ postKey: "p2", severity: "blocking", message: "დაამატეთ: მაგალითად" }] } }, "ready")
  await assert.rejects(() => approvePlanningRun(pool, "owner", first.id, 1), /პოსტების/)
  await assert.rejects(() => repairWeeklyPosts(pool, "other", first.id, 1))
  await repairWeeklyPosts(pool, "owner", first.id, 1)
  const repair = (await claimWeeklyPosts(pool, "owner", first.id))!
  assert.deepEqual(Object.keys(repair.batch.payload.copies), ["p1", "p3"])
  assert.deepEqual(repair.batch.payload.repairDrafts?.p2, copyFixture())
  assert.deepEqual(repair.batch.payload.repairFeedback?.p2?.issues, [{ postKey: "p2", severity: "blocking", message: "დაამატეთ: მაგალითად" }])
  await saveWeeklyPosts(pool, first.id, repair.token, { ...repair.batch.payload, copies: completePosts.copies, review: completePosts.review }, "ready")
  const repairedReady = (await readWeeklyPosts(pool, "owner", first.id))!
  assert.deepEqual(repairedReady.payload.repairDrafts?.p2, copyFixture())
  assert.equal(repairedReady.payload.repairFeedback?.p2?.issues[0]?.message, "დაამატეთ: მაგალითად")
  assert.deepEqual(repairedReady.payload.review?.issues, [])
  const content = await sharp({ create: { width: 20, height: 25, channels: 3, background: "#46754a" } }).webp().toBuffer()
  await assert.rejects(() => mutatePostAsset(pool, "other", first.id, "p1", 0, { content, width: 20, height: 25, name: "qa.webp" }))
  await assert.rejects(() => mutatePostAsset(pool, "owner", first.id, "p1", 4, { content, width: 20, height: 25, name: "qa.webp" }))
  await mutatePostAsset(pool, "owner", first.id, "p1", 0, { content, width: 20, height: 25, name: "qa.webp" })
  const asset = (await listPostAssets(pool, "owner", first.id))[0]!
  assert.deepEqual(await readPostAsset(pool, "owner", asset.id), content)
  assert.equal(await readPostAsset(pool, "other", asset.id), null)
  await mutatePostAsset(pool, "owner", first.id, "p1", 0, null)
  assert.equal((await listPostAssets(pool, "owner", first.id)).length, 0)
  await assert.rejects(() => approvePlanningRun(pool, "other", first.id, 1))
  await assert.rejects(() => approvePlanningRun(pool, "owner", first.id, 2))
  const conditional = preparationFixture(brandId)
  await pool.query("UPDATE weekly_post_batches SET payload=$2::jsonb WHERE run_id=$1", [first.id, JSON.stringify(conditional)])
  const checks = async () => (await readPlanningView(pool, "owner", brandId, input.week)).preparation!
  const receipt = (await checks())[0]!
  assert.deepEqual(receipt.postKeys, ["p1", "p2"])
  const proof = "სამუშაოს პირობები გადავამოწმეთ კონსულტანტთან."
  await assert.rejects(() => approvePlanningRun(pool, "owner", first.id, 1), /მოსამზადებელი/)
  await assert.rejects(() => resolvePreparation(pool, "other", first.id, 1, receipt.revision, proof))
  await assert.rejects(() => resolvePreparation(pool, "owner", first.id, 2, receipt.revision, proof))
  await assert.rejects(() => resolvePreparation(pool, "owner", first.id, 1, receipt.revision, "   "))
  await resolvePreparation(pool, "owner", first.id, 1, receipt.revision, proof)
  assert.equal((await checks())[0]?.answer, proof)
  await mutatePostAsset(pool, "owner", first.id, "p1", 0, { content, width: 20, height: 25, name: "revised.webp" })
  assert.equal((await checks())[0]?.answer, null)
  await assert.rejects(() => approvePlanningRun(pool, "owner", first.id, 1), /მოსამზადებელი/)
  await assert.rejects(() => resolvePreparation(pool, "owner", first.id, 1, receipt.revision, proof))
  await resolvePreparation(pool, "owner", first.id, 1, (await checks())[0]!.revision, proof)
  await Promise.all([approvePlanningRun(pool, "owner", first.id, 1), approvePlanningRun(pool, "owner", first.id, 1)])
  assert.equal((await readPlanningView(pool, "owner", brandId, input.week)).approved?.id, first.id)
  assert.ok((await readWeeklyPosts(pool, "owner", first.id))?.approvedAt)
  await assert.rejects(() => repairWeeklyPosts(pool, "owner", first.id, 1))
  assert.equal((await pool.query("SELECT count(*)::int n FROM weekly_planning_events WHERE run_id=$1 AND kind='approved'", [first.id])).rows[0].n, 1)
  assert.deepEqual((await pool.query("SELECT payload FROM brand_dossiers WHERE brand_id=$1", [brandId])).rows[0].payload, originalBrand)

  const revision = await beginWeeklyPlanning(pool, "owner", { ...input, id: randomUUID(), parentId: first.id, parentVersion: 1, revisionNote: "ჯერ მხოლოდ ფოტოების შეფასების შესაძლებლობა ავხსნათ", priority: "დაზიანების ფოტოების მომზადება" })
  assert.equal(revision.version, 2)
  assert.deepEqual(revision.payload.sourceRefresh,check)
  assert.equal(revision.payload.previousVersion?.objective, ready.payload.objective!.objective)
  assert.match(revision.payload.revisionNote, /ფოტოების/)
  assert.equal((await readPlanningView(pool, "owner", brandId, input.week)).approved?.id, first.id)
  assert.equal((await readWeeklyBrief(pool, "owner", brandId, input.week))?.objective, revision.payload.priority)
  await assert.rejects(() => beginWeeklyPlanning(pool, "owner", { ...input, id: randomUUID(), parentId: first.id, parentVersion: 1, revisionNote: "Obsolete revision from another tab" }))
  const two = (await claimPlanningRun(pool, "owner", revision.id))!
  const ready2 = await completePlanningFixture(two.run)
  ready2.payload.review!.concerns = [{ severity: "blocking", message: "Test contradictory priority", directionKeys: ["d1"] }]
  await finishPlanningStep(pool, two.run, two.token, ready2.payload, "ready")
  await assert.rejects(() => approvePlanningRun(pool, "owner", revision.id, 2))
  ready2.payload.review!.concerns = []
  await pool.query("UPDATE weekly_planning_runs SET payload=$2::jsonb WHERE id=$1", [revision.id, JSON.stringify(ready2.payload)])
  await beginWeeklyPosts(pool, "owner", revision.id, 2)
  const secondPosts = (await claimWeeklyPosts(pool, "owner", revision.id))!
  await saveWeeklyPosts(pool, revision.id, secondPosts.token, completePosts, "ready")
  // A forced failure during the new approval must also roll back superseding the old one.
  await pool.query("CREATE FUNCTION reject_test_approval() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='approved' THEN RAISE EXCEPTION 'test approval failure'; END IF; RETURN NEW; END $$")
  await pool.query("CREATE TRIGGER test_approval_failure BEFORE UPDATE ON weekly_planning_runs FOR EACH ROW EXECUTE FUNCTION reject_test_approval()")
  await assert.rejects(() => approvePlanningRun(pool, "owner", revision.id, 2))
  assert.equal((await readPlanningRun(pool, "owner", first.id))?.status, "approved")
  assert.equal((await readPlanningRun(pool, "owner", revision.id))?.status, "ready")
  await pool.query("DROP TRIGGER test_approval_failure ON weekly_planning_runs")
  await approvePlanningRun(pool, "owner", revision.id, 2)
  assert.equal((await readPlanningRun(pool, "owner", first.id))?.payload.plan?.state, "superseded")
  assert.equal((await readPlanningView(pool, "owner", brandId, input.week)).approved?.id, revision.id)
  await assert.rejects(() => beginWeeklyPlanning(pool, "owner", { ...input, id: randomUUID(), week: shiftWeek(currentWeek(), 1) }), /მიმდინარე კვირისთვის/)
  // Quantity changes operate on a separate brand's current week, never speculative future weeks.
  const cadenceBrand = await strategicBrandFixture(pool)
  const cadenceBase = await beginWeeklyPlanning(pool, "owner", { ...input, id: randomUUID(), brandId: cadenceBrand })
  const cc = (await claimPlanningRun(pool, "owner", cadenceBase.id))!
  const cadenceReady = await completePlanningFixture(cc.run)
  await finishPlanningStep(pool, cc.run, cc.token, cadenceReady.payload, "ready")
  const cb = (await claimWeeklyPosts(pool, "owner", cadenceBase.id))!
  await saveWeeklyPosts(pool, cadenceBase.id, cb.token, completePosts, "ready")
  await mutatePostAsset(pool, "owner", cadenceBase.id, "p1", 0, { content, width: 20, height: 25, name: "kept.webp" })
  await approvePlanningRun(pool, "owner", cadenceBase.id, 1)
  await assert.rejects(() => changeWeeklyCadence(pool, "other", randomUUID(), cadenceBase.id, 1, { facebook: 1, instagram: 0 }))
  await assert.rejects(() => changeWeeklyCadence(pool, "owner", randomUUID(), cadenceBase.id, 1, { facebook: -1, instagram: 0 }))
  assert.equal((await changeWeeklyCadence(pool, "owner", randomUUID(), cadenceBase.id, 1, { facebook: 3, instagram: 3 })).id, cadenceBase.id)
  const reducedId = randomUUID()
  const reductions = await Promise.all([changeWeeklyCadence(pool, "owner", reducedId, cadenceBase.id, 1, { facebook: 1, instagram: 0 }), changeWeeklyCadence(pool, "owner", reducedId, cadenceBase.id, 1, { facebook: 1, instagram: 0 })])
  const reduced = reductions[0]!
  assert.equal(reductions[1]!.id, reduced.id)
  assert.equal(reduced.version, 2)
  assert.deepEqual(reduced.payload.objective, cadenceReady.payload.objective)
  assert.deepEqual(reduced.payload.review, cadenceReady.payload.review)
  assert.notEqual(reduced.payload.plan!.id, cadenceReady.payload.plan!.id)
  const reducedBatch = (await readWeeklyPosts(pool, "owner", reduced.id))!
  assert.equal(reducedBatch.step, "review")
  assert.equal(reducedBatch.payload.copies.p1!.variants.length, 1)
  assert.deepEqual(reducedBatch.payload.copies.p1!.variants[0], completePosts.copies.p1.variants[0])
  const keptAsset = (await listPostAssets(pool, "owner", reduced.id))[0]!
  assert.deepEqual(await readPostAsset(pool, "owner", keptAsset.id), content)
  assert.equal((await listPostAssets(pool, "owner", cadenceBase.id)).length, 1)
  assert.equal((await readPlanningView(pool, "owner", cadenceBrand, cadenceBase.week)).approved?.id, cadenceBase.id)
  await assert.rejects(() => approvePlanningRun(pool, "owner", reduced.id, reduced.version))
  const oldLease = (await claimWeeklyPosts(pool, "owner", reduced.id))!
  const grown = await changeWeeklyCadence(pool, "owner", randomUUID(), reduced.id, 2, { facebook: 100, instagram: 2 })
  assert.equal((await readWeeklyPosts(pool, "owner", grown.id))?.step, "outline")
  assert.equal(await savePostCopy(pool, reduced.id, oldLease.token, "p1", copyFixture()), false)
  assert.equal(await claimWeeklyPosts(pool, "owner", reduced.id), null)
  await assert.rejects(() => changeWeeklyCadence(pool, "owner", randomUUID(), reduced.id, 2, { facebook: 2, instagram: 1 }))
  const paused = await changeWeeklyCadence(pool, "owner", randomUUID(), grown.id, 3, { facebook: 0, instagram: 0 })
  const pauseBatch = (await readWeeklyPosts(pool, "owner", paused.id))!
  assert.equal(pauseBatch.status, "ready")
  assert.deepEqual(pauseBatch.payload.outline!.posts, [])
  assert.deepEqual(pauseBatch.payload.channelPlan?.channels.map(c => c.count), [0, 0, 0])
  assert.ok(pauseBatch.payload.channelPlan?.channels.every(c => c.omissionReason))
  assert.equal(await claimWeeklyPosts(pool, "owner", paused.id), null)
  await approvePlanningRun(pool, "owner", paused.id, 4)
  assert.equal((await pool.query("SELECT count(*)::int n FROM weekly_planning_model_runs WHERE run_id IN ($1,$2,$3)", [reduced.id, grown.id, paused.id])).rows[0].n, 0)
  const restart = await changeWeeklyCadence(pool, "owner", randomUUID(), paused.id, 4, { facebook: 5, instagram: 5 })
  const restartBatch = (await claimWeeklyPosts(pool, "owner", restart.id))!
  const ten = scheduleFixture()
  ten.posts = Array.from({ length: 10 }, (_, i) => ({ ...ten.posts[0]!, title: `სხვადასხვა პოსტი ${i + 1}`, channels: [ten.posts[0]!.channels[i % 2]!] }))
  await saveWeeklyPosts(pool, restart.id, restartBatch.token, { ...restartBatch.batch.payload, outline: ten }, "writing")
  await mutatePostAsset(pool, "owner", restart.id, "p10", 0, { content, width: 20, height: 25, name: "tenth.webp" })
  assert.equal((await listPostAssets(pool, "owner", restart.id))[0]!.postKey, "p10")
  await assert.rejects(() => mutatePostAsset(pool, "owner", restart.id, "p16", 0, { content, width: 20, height: 25, name: "invalid.webp" }))
  // Exercise the real worker + model adapter with fake HTTP, including one saved sibling.
  const runtimeBrand = await strategicBrandFixture(pool)
  const runtime = await beginWeeklyPlanning(pool, "owner", { ...input, id: randomUUID(), brandId: runtimeBrand })
  const runtimeClaim = (await claimPlanningRun(pool, "owner", runtime.id))!
  const runtimePlan = await completePlanningFixture(runtimeClaim.run)
  await finishPlanningStep(pool, runtimeClaim.run, runtimeClaim.token, runtimePlan.payload, "ready")
  await runWeeklyPosts(pool, "owner", runtime.id, MODEL_STAGE_RESERVE_MS - 1)
  assert.equal((await readWeeklyPosts(pool, "owner", runtime.id))?.status, "queued", "insufficient execution budget must not claim")
  const runtimePosts = (await claimWeeklyPosts(pool, "owner", runtime.id))!
  await saveWeeklyPosts(pool, runtime.id, runtimePosts.token, { ...runtimePosts.batch.payload, outline: scheduleFixture(), copies: { p1: copyFixture() } }, "writing")
  const envKeys = ["OPENAI_API_KEY", "OPENAI_POST_WRITER_MODEL", "OPENAI_POST_REVIEW_MODEL", "OPENAI_CREATIVE_MODEL", "OPENAI_CREATIVE_CRITIC_MODEL", "SOCIAL_CREATIVE_TEAM_ENABLED", "SOCIAL_CREATIVE_ENABLED", "SOCIAL_F1_ENABLED"]
  const savedEnv = envKeys.map((key) => process.env[key])
  t.after(() => { envKeys.forEach((key, i) => { if (savedEnv[i] === undefined) delete process.env[key]; else process.env[key] = savedEnv[i] }) })
  process.env.SOCIAL_CREATIVE_TEAM_ENABLED = "false" // This provider fixture implements the legacy and F1 protocols.
  process.env.SOCIAL_F1_ENABLED = "false" // legacy queue compatibility
  process.env.OPENAI_API_KEY = "test-only"
  process.env.OPENAI_POST_WRITER_MODEL = "test-writer"
  process.env.OPENAI_POST_REVIEW_MODEL = "test-reviewer"
  process.env.OPENAI_CREATIVE_MODEL = "test-creative"
  process.env.OPENAI_CREATIVE_CRITIC_MODEL = "test-critic"
  process.env.SOCIAL_CREATIVE_ENABLED = "true"
  const requests: { step: string; model: string }[] = []
  let providerDown = true
  let plannerDown = true
  let explorationDown = false
  const reviewed: string[][] = []
  const seenSituations: string[] = []
  let pauseChannels = false
  let explanationDown = false
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.openai.com/v1/responses")
    const body = effectiveRequest(String(init.body)); const step = body.text.format.name.replace(/^brand_/, "")
    requests.push({ step, model: body.model })
    if (providerDown && step === "post_writer_p3") return new Response("temporary provider failure", { status: 503 })
    if (step === "post_schedule" && JSON.parse(body.input).creativeDirections) {
      const scheduled = JSON.parse(body.input)
      assert.deepEqual(scheduled.creativeDirections.map((d: {key: string}) => d.key), ["c1","c2","c3"])
      assert.equal(scheduled.creativeDirections[0].buyerHypothesis.moment, audienceResearchFixture().situations[0]!.moment)
      assert.equal(scheduled.strategicReasons[0].shortlistRationale, "ასახავს მყიდველის საჭიროებას")
    }
    if (step.startsWith("post_writer_") && JSON.parse(body.input).creativeDirection)
      assert.ok(JSON.parse(body.input).creativeDirection.buyerHypothesis.buyerDesire)
    if (step === "creative_critic") assert.ok(JSON.parse(body.input).posts[0].concept.buyerHypothesis.moment)
    if (step === "post_schedule" && plannerDown) return new Response("planner unavailable", { status: 400 })
    if (step === "creative_exploration") {
      const { situation } = JSON.parse(body.input)
      assert.equal(Object.keys(JSON.parse(body.input)).at(-1), "situation")
      seenSituations.push(situation.name)
      if (explorationDown && situation.name === audienceResearchFixture().situations[1]!.name)
        return new Response("exploration unavailable", { status: 400 })
    }
    if (step === "idea_review") reviewed.push(JSON.parse(body.input).directions.map((d: {key: string}) => d.key))
    const schedule = scheduleFixture(); schedule.posts.forEach((p, i) => { p.creativeDirectionKey = `c${i + 1}`; p.channels = [p.channels[i % 2]!] })
    if (process.env.SOCIAL_F1_ENABLED === "true") {
      type Row = {key:string;idea:string}
      const input = JSON.parse(body.input)
      const reply = (value: unknown) => Response.json({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify(value)}]}]})
      if (step === "creative_exploration") {
        if (!input.optionalReflection) return reply({observation:"შეკეთებამდე ერთი ნაბიჯი."})
        return reply({ideas:[0,1,2].map(n=>({anchor:"ნაკერი",idea:input.situation.name+" #"+n,series:null}))})
      }
      if (step === "idea_axes") return reply({scores:input.pitches.map(({key}:Row)=>({key,human:4,commercial:3,anchor:"ნაკერი",strength:2,series:null}))})
      if (step.startsWith("jury_")) return reply(Object.fromEntries(Object.entries(input as Record<string,Row[]>).map(([g,rows])=>[g,
        {key:rows.find(row=>row.idea.endsWith("#0"))!.key,reason:"sealed vote"}])))
      if (step === "idea_shortlist") {
        const rows = input.directions as {key:string;coreThought:string;situationIndex:number}[]
        assert.doesNotMatch(JSON.stringify(rows),/sealed vote/)
        return reply({selected:[0,1,2].map(n=>({
          key:rows.find(r=>r.situationIndex===0 && r.coreThought.endsWith("#"+n))!.key,reason:"ასახავს მყიდველის საჭიროებას",
        })),reserve:[{key:rows.find(r=>r.situationIndex===1)!.key,reason:"გასაგრძელებელი",trigger:"დამატებითი კითხვა"}]})
      }
      if (step.startsWith("why_")) {
        if (step === "why_planner" && explanationDown) return new Response("audit unavailable",{status:400})
        return reply({decisions:input.unplaced.map(({key}:Row)=>({key,preferred:input.fixedChoice[0].key,reason:"ავირჩიეთ სხვა მომენტი",action:"defer",revisit:"მასალის მიღება"}))})
      }
      schedule.posts.forEach((p,i)=>{p.consideration={
        readerInterest:"კერვის სირთულე",purchaseStep:process.env.UNDA_REGULAR_FEED_MODEL==="legacy" ? ["იკითხოს ფასი","იკითხოს ვადა"][i] ?? null : null,
        boost:{decision:"observe",signal:"ფასის კითხვები",reason:"ვნახოთ რეაქცია",study:null},series:null,
      }})
    }
    const channelPlan = { channels: [{ channel: "facebook", count: 2, role: "სამუშაო პროცესის ამბები", reason: "ორი განსხვავებული საკითხი", omissionReason: null }, { channel: "instagram", count: 1, role: "თვალსაჩინო მაგალითი", reason: "ერთი ვიზუალური კითხვა", omissionReason: null }, { channel: "linkedin", count: 0, role: "საქმიანი გამოცდილება", reason: "მეტი ინფორმაცია გვჭირდება", omissionReason: "ამ კვირაში შესაბამისი მაგალითი არ გვაქვს" }] }
    const critic = creativeReviewFixture(); critic.posts = critic.posts.filter(p => schedule.posts[Number(p.postKey.slice(1)) - 1]!.channels.some(c => c.channel === p.channel))
    const result = step === "idea_shortlist" ? {
      selected: ["c1","c2","c3"].map(key => ({ key, reason: "ასახავს მყიდველის საჭიროებას" })),
    } : step === "audience_research" ? audienceResearchFixture() : step === "idea_review" ? { reviews: JSON.parse(body.input).directions.map(({key}:{key:string}) => ({
      key,components:{insight:null,product:null,moment:null,audience:null,frame:null,claims:[],cta:null,measurement:"მოთხოვნები ერთ კვირაში"},
      strategy:{priority:"use",purpose:"გაცნობა",rationale:"ასახავს მომსახურებას"},insightBasis:null,measurementScope:"campaign",
      checks:IDEA_CHECKS,findings:[],signals:[],revisitOn:null,
    })) } : step === "post_channel_plan" ? pauseChannels ? { channels: channelPlan.channels.map(c => ({ ...c, count: 0, omissionReason: "თქვენი მითითებით ამ კვირაში მასალების მომზადებას ვუთმობთ დროს." })) } : channelPlan : step === "creative_exploration" ? { ideas: creativeProposal().directions.slice(0, 2).map(d => JSON.parse(body.input).situation.name + " — " + d.coreThought) } : step === "creative_critic" ? critic : step === "post_schedule" ? schedule : step === "post_review" ? { summary: "ტექსტები შემოწმებულია", issues: [] } : step === "post_editorial" ? editorialFixture() : copyFixture()
    if (step.startsWith("post_writer_") && "variants" in result) {
      const input = JSON.parse(body.input)
      result.variants = result.variants.filter(v => input.task.channels.includes(v.channel))
      for (const v of result.variants) v.caption = step === "post_writer_p1" ? "რა ჩანს ფოტოზე და რა უნდა შეფასდეს ადგილზე? დაზიანების დეტალი შეფასებაში გვეხმარება." : step === "post_writer_p2" ? "რა გამოგვიგზავნოთ? გადაიღეთ ნივთის სრული ხედი და დაზიანება ახლოდან." : "რომელი კვალი უნდა შევინარჩუნოთ? წინასწარ გამიჯნეთ ძველი ფაქტურა და ახალი დაზიანება."
    }
    return new Response(JSON.stringify({ status: "completed", output: [{ content: [{ type: "output_text", text: JSON.stringify(result) }] }] }))
  })
  await runWeeklyPosts(pool, "owner", runtime.id)
  const failedRuntime = (await readWeeklyPosts(pool, "owner", runtime.id))!
  assert.equal(failedRuntime.status, "failed")
  assert.deepEqual(Object.keys(failedRuntime.payload.copies).sort(), ["p1", "p2"])
  assert.equal(requests.filter((r) => r.step === "post_writer_p3").length, 2)
  providerDown = false
  await beginWeeklyPosts(pool, "owner", runtime.id, 1, true)
  await runWeeklyPosts(pool, "owner", runtime.id)
  assert.equal((await readWeeklyPosts(pool, "owner", runtime.id))?.status, "ready")
  assert.equal(requests.filter((r) => r.step === "post_writer_p1").length, 0)
  assert.equal(requests.filter((r) => r.step === "post_writer_p2").length, 1)
  assert.equal(requests.filter((r) => r.step === "post_writer_p3").length, 3)
  assert.ok(requests.filter((r) => r.step.startsWith("post_writer_")).every((r) => r.model === "test-writer"))
  assert.deepEqual(requests.filter((r) => r.step === "post_review"), [{ step: "post_review", model: "test-reviewer" }])
  assert.deepEqual(requests.filter((r) => r.step === "post_editorial"), [{ step: "post_editorial", model: "test-reviewer" }])
  assert.equal((await readWeeklyPosts(pool, "owner", runtime.id))?.payload.review?.editorial?.posts.length, 3)
  assert.deepEqual(requests.filter((r) => r.step === "post_sequence"), [], "semantic sequence review is removed")
  // Exploration has its own durable checkpoint: a planner outage must not buy it twice.
  const creativeBrand = await strategicBrandFixture(pool)
  const creativeRun = await beginWeeklyPlanning(pool, "owner", { ...input, id: randomUUID(), brandId: creativeBrand })
  const creativeClaim = (await claimPlanningRun(pool, "owner", creativeRun.id))!
  const creativePlan = await completePlanningFixture(creativeClaim.run)
  await finishPlanningStep(pool, creativeClaim.run, creativeClaim.token, creativePlan.payload, "ready")
  for (let i = 0; i < 5; i++) {
    await runWeeklyPosts(pool, "owner", creativeRun.id)
    if ((await readWeeklyPosts(pool, "owner", creativeRun.id))?.status === "failed") break
  }
  const checkpoint = (await readWeeklyPosts(pool, "owner", creativeRun.id))!
  assert.equal(checkpoint.status, "failed")
  assert.equal(checkpoint.step, "outline")
  assert.deepEqual(checkpoint.payload.audienceResearch, audienceResearchFixture())
  assert.equal(checkpoint.payload.creative?.input.audienceHypotheses?.[1]?.buyerDesire, audienceResearchFixture().situations[1]!.buyerDesire)
  const situations = creativeSituations(checkpoint.payload.creative!.input)
  assert.ok(situations.length >= 2)
  assert.equal(checkpoint.payload.creative?.directions.length, situations.length * 2)
  assert.equal(checkpoint.payload.situationWork, undefined)
  assert.deepEqual(checkpoint.payload.ideaShortlist?.map(s => s.key), ["c1", "c2", "c3"])
  assert.deepEqual(checkpoint.payload.ideaBank?.map(s => s.key), ["c1", "c2", "c3"])
  assert.deepEqual(reviewed, [["c1", "c2", "c3"]])
  assert.deepEqual(checkpoint.payload.channelPlan?.channels.map(c => c.count), [2, 1, 0])
  assert.equal(checkpoint.payload.outline, null)
  assert.ok(requests.filter(r => r.step === "creative_exploration").every(r => r.model === "test-creative"))
  assert.deepEqual([...seenSituations].sort(), situations.map(s => s.name).sort())
  plannerDown = false
  await beginWeeklyPosts(pool, "owner", creativeRun.id, 1, true)
  for (let i = 0; i < 6; i++) {
    await runWeeklyPosts(pool, "owner", creativeRun.id)
    if ((await readWeeklyPosts(pool, "owner", creativeRun.id))?.status === "ready") break
  }
  const creativeReady = (await readWeeklyPosts(pool, "owner", creativeRun.id))!
  assert.equal(creativeReady.status, "ready")
  assert.deepEqual(creativeReady.payload.creative, checkpoint.payload.creative)
  assert.deepEqual(creativeReady.payload.channelPlan, checkpoint.payload.channelPlan)
  assert.ok(creativeReady.payload.outline!.posts.every(p => p.channels.length === 1))
  assert.equal(creativeReady.payload.outline!.posts[0]!.creativeDirectionKey, "c1")
  assert.equal(creativeReady.payload.review?.creative?.posts.length, 3)
  assert.equal(requests.filter(r => r.step === "post_channel_plan").length, 1)
  assert.deepEqual(requests.filter(r => r.step === "audience_research"), [{ step: "audience_research", model: "test-creative" }])
  assert.ok(requests.findIndex(r => r.step === "post_channel_plan") < requests.findIndex(r => r.step === "audience_research"))
  assert.ok(requests.findIndex(r => r.step === "audience_research") < requests.findIndex(r => r.step === "creative_exploration"))
  assert.equal(requests.filter(r => r.step === "creative_exploration").length, situations.length)
  assert.equal(requests.filter(r => r.step === "idea_shortlist").length, 1)
  assert.deepEqual(reviewed, [["c1", "c2", "c3"]])
  assert.ok(requests.filter(r => r.step === "creative_critic").every(r => r.model === "test-critic"))
  // Simulate a new confirmed foundation version, leaving the run's captured basis untouched.
  await pool.query("UPDATE brand_dossiers SET revision=revision+1 WHERE brand_id=ANY($1::text[])", [[runtimeBrand, cadenceBrand]])
  assert.equal((await readPlanningView(pool, "owner", runtimeBrand, input.week)).stale, true)
  await assert.rejects(() => approvePlanningRun(pool, "owner", runtime.id, 1))
  await assert.rejects(() => changeWeeklyCadence(pool, "owner", randomUUID(), restart.id, restart.version, { facebook: 1, instagram: 1 }), /საფუძველი/)
  assert.equal((await readPlanningRun(pool, "owner", runtime.id))?.payload.basis.revision, 1)
  // A deliberate full pause must finish without buying concepts/copy, but allow later additions.
  pauseChannels = true
  const pauseStart = requests.length
  const pauseBrand = await strategicBrandFixture(pool)
  const automaticPause = await beginWeeklyPlanning(pool, "owner", { ...input, id: randomUUID(), brandId: pauseBrand, priority: "ამ კვირაში მხოლოდ მასალები მოვამზადოთ; პოსტები შემდეგ კვირას." })
  const automaticPauseClaim = (await claimPlanningRun(pool, "owner", automaticPause.id))!
  const automaticPausePlan = await completePlanningFixture(automaticPauseClaim.run)
  await finishPlanningStep(pool, automaticPauseClaim.run, automaticPauseClaim.token, automaticPausePlan.payload, "ready")
  await runWeeklyPosts(pool, "owner", automaticPause.id)
  const automaticPauseBatch = (await readWeeklyPosts(pool, "owner", automaticPause.id))!
  assert.equal(automaticPauseBatch.status, "ready")
  assert.deepEqual(automaticPauseBatch.payload.outline!.posts, [])
  assert.equal(automaticPauseBatch.payload.creative, undefined)
  assert.deepEqual(requests.slice(pauseStart).map(r => r.step), ["post_channel_plan"])
  pauseChannels = false
  const resumedPause = await changeWeeklyCadence(pool, "owner", randomUUID(), automaticPause.id, 1, { facebook: 2, instagram: 1 })
  // With exploration disabled an active saved channel plan goes directly to scheduling.
  process.env.SOCIAL_CREATIVE_ENABLED = "false"
  plannerDown = true
  const disabledStart = requests.length
  await runWeeklyPosts(pool, "owner", resumedPause.id)
  assert.deepEqual(requests.slice(disabledStart).map(r => r.step), ["post_schedule"])
  const disabledBatch = (await readWeeklyPosts(pool, "owner", resumedPause.id))!
  assert.equal(disabledBatch.payload.audienceResearch, undefined)
  assert.equal(disabledBatch.status, "failed")
  plannerDown = false
  process.env.SOCIAL_CREATIVE_ENABLED = "true"
  await beginWeeklyPosts(pool, "owner", resumedPause.id, resumedPause.version, true)
  // An unavailable creative director must not cause a second audience research purchase.
  explorationDown = true
  await runWeeklyPosts(pool, "owner", resumedPause.id)
  const interrupted = (await readWeeklyPosts(pool, "owner", resumedPause.id))!
  assert.equal(interrupted.status, "failed")
  assert.deepEqual(interrupted.payload.audienceResearch, audienceResearchFixture())
  assert.equal(interrupted.payload.creative, undefined)
  const saved = interrupted.payload.situationWork!
  assert.equal(saved.results[0]?.length, 2)
  assert.equal(saved.results[1], undefined)
  for (let i=2; i<Math.min(4, creativeSituations(saved.input).length); i++) assert.equal(saved.results[i]?.length, 2)
  assert.equal(interrupted.payload.ideaQueue, undefined)
  explorationDown = false
  process.env.SOCIAL_CREATIVE_ENABLED = "false"
  const beforeDisable = requests.length
  await beginWeeklyPosts(pool, "owner", resumedPause.id, resumedPause.version, true)
  await runWeeklyPosts(pool, "owner", resumedPause.id)
  assert.equal(requests.length, beforeDisable)
  assert.deepEqual((await readWeeklyPosts(pool, "owner", resumedPause.id))?.payload.situationWork, saved)
  process.env.SOCIAL_CREATIVE_ENABLED = "true"
  await beginWeeklyPosts(pool, "owner", resumedPause.id, resumedPause.version, true)
  await runWeeklyPosts(pool, "owner", resumedPause.id)
  assert.equal((await readWeeklyPosts(pool, "owner", resumedPause.id))?.status, "ready")
  assert.equal(requests.slice(pauseStart).filter(r => r.step === "audience_research").length, 1)
  assert.equal(requests.slice(pauseStart).filter(r => r.step === "creative_exploration").length, creativeSituations(saved.input).length + 1)
  assert.equal(requests.slice(pauseStart).filter(r => r.step === "post_channel_plan").length, 1)

  // Fresh F1 run. The post-selection audits cannot influence the shortlist
  // and a failed second audit cannot buy a new schedule or skip to writing.
  process.env.SOCIAL_F1_ENABLED = "true"
  const f1Start = requests.length
  await subscribeFixture(pool,"other")
  const trial = await beginWeeklyPlanning(pool, "other", {...input, id:randomUUID(), brandId:await strategicBrandFixture(pool,"other")})
  const trialClaim = (await claimPlanningRun(pool,"other",trial.id))!
  const trialPlan = await completePlanningFixture(trialClaim.run)
  await finishPlanningStep(pool,trialClaim.run,trialClaim.token,trialPlan.payload,"ready")
  explanationDown = true
  await runWeeklyPosts(pool,"other",trial.id)
  const blocked = (await readWeeklyPosts(pool,"other",trial.id))!
  assert.equal(blocked.status,"failed")
  assert.equal(blocked.step,"writing")
  const total = creativeSituations(blocked.payload.creative!.input).length
  assert.equal(blocked.payload.f1!.joint!.length,total)
  assert.equal(blocked.payload.f1!.strategyAudit!.length,total-1)
  assert.equal(blocked.payload.f1!.reserve!.length,1)
  assert.equal(blocked.payload.f1!.plannerAudit,undefined)
  assert.deepEqual(blocked.payload.copies,{})
  explanationDown = false
  const frozen = requests.length
  process.env.SOCIAL_CREATIVE_ENABLED = "false"
  await beginWeeklyPosts(pool,"other",trial.id,trial.version,true)
  await runWeeklyPosts(pool,"other",trial.id)
  assert.equal(requests.length,frozen)
  process.env.SOCIAL_CREATIVE_ENABLED = "true"
  await beginWeeklyPosts(pool,"other",trial.id,trial.version,true)
  await runWeeklyPosts(pool,"other",trial.id)
  const done = (await readWeeklyPosts(pool,"other",trial.id))!
  assert.equal(done.status,"ready")
  assert.deepEqual(done.payload.outline,blocked.payload.outline)
  assert.equal(done.payload.f1!.plannerAudit!.length,total-1)
  assert.equal(done.payload.outline!.posts[0]!.consideration!.boost.decision,"observe")
  const paid = requests.slice(f1Start).map(r=>r.step)
  assert.equal(paid.filter(step=>step==="creative_exploration").length,total*2)
  for (const step of ["idea_shortlist","why_strategist","post_schedule","post_writer_p1"])
    assert.equal(paid.filter(s=>s===step).length,1,step)
  assert.equal(paid.filter(step=>step==="why_planner").length,2)
})
