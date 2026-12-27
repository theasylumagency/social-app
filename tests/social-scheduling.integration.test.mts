import { preparationFixture } from "./weekly-preparation-fixture"
import { preparationView, recordPreparation } from "../src/application/weekly-planning/preparation"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { socialDeliveryFixture } from "./social-delivery-fixture"
import { approvedPublicationFixture, approvedWeeklyFixture } from "./publication-bundle-fixture"
import { listPostAssets, mutatePostAsset, readPostAsset } from "../src/infrastructure/postgres/weekly-posts-store"
import { scheduleApprovedPost } from "../src/application/publishing/schedule-approved-post"
import { PostgresSocialPublicationStore } from "../src/infrastructure/postgres/social-publication-store"
import { SOCIAL_CONTENT_MODES } from "../src/blueprints/social/tokens"
import { cancelSocialContentSchedule, rescheduleSocialContent } from "../src/blueprints/social/content-schedule-lifecycle"
import { createIsoDateTime } from "../src/core/domain/primitives"
import type { PlanningRun } from "../src/blueprints/social/weekly-planning/model"
import type { PostsBatch } from "../src/blueprints/social/weekly-planning/posts"

test("approved weekly post fans out to independent canonical-account schedules with lifecycle events", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  await pool.query(`INSERT INTO social_publishing_accounts(id,brand_id,channel,native_account_ref,display_name)
    VALUES('instagram-account','brand','instagram','native-instagram','Instagram')`)
  await pool.query(`INSERT INTO social_provider_account_bindings(id,publishing_account_id,brand_id,channel,provider,provider_profile_ref,
    provider_account_ref,connection_status,can_publish,can_fetch_analytics,capabilities,connected_at)
    VALUES('instagram-binding','instagram-account','brand','instagram','zernio','provider-profile','provider-instagram','connected',true,true,'{"publish":true,"analytics":true}',now())`)
  await pool.query(`INSERT INTO social_publishing_accounts(id,brand_id,channel,native_account_ref,display_name)
    VALUES('linkedin-account','brand','linkedin','urn:li:organization:42','LinkedIn')`)
  await pool.query(`INSERT INTO social_provider_account_bindings(id,publishing_account_id,brand_id,channel,provider,provider_profile_ref,
    provider_account_ref,connection_status,can_publish,can_fetch_analytics,capabilities,connected_at)
    VALUES('linkedin-binding','linkedin-account','brand','linkedin','zernio','provider-profile','provider-linkedin','connected',true,true,'{"publish":true,"analytics":true}',now())`)
  const fixture = approvedPublicationFixture()
  const createdAt = "2026-09-09T10:00:00.000Z"
  const planning = { id: fixture.sourceWeeklyRunId, ownerId: "owner", brandId: "brand", week: "2026-09-07", version: 1,
    status: "approved", step: "ready", error: null, leaseUntil: null, createdAt, updatedAt: createdAt,
    payload: { basis: { payload: { input: { language: "ka" } } }, plan: { id: "weekly-plan", state: "approved",
      contentDirections: [{ id: "direction", audienceDirection: { primaryAudience: { source: "brand", id: "audience" }, secondaryAudiences: [], bias: "balanced" } }] } } } as unknown as PlanningRun
  const post = { directionKey: "d1", dayOffset: 1, title: "Post", why: "A useful reason", format: "image",
    channels: [{ channel: "facebook", reason: "Facebook fit" }, { channel: "instagram", reason: "Instagram fit" }, { channel: "linkedin", reason: "Professional context" }],
    brief: { job: "Explain", takeaway: "A clear takeaway", points: ["First point", "Second point"], mustNotSay: ["Unsupported"] },
    visual: { kind: "photo", description: "Product image", aspectRatio: "1:1", frames: ["Product"] } }
  const posts = { runId: planning.id, status: "ready", step: "ready", error: null, leaseUntil: null, approvedAt: createdAt,
    approvedByUserId: "owner", updatedAt: createdAt, payload: { outline: { summary: "Summary", cadenceReason: "Reason", channelReason: "Reason", posts: [post] },
      copies: { p1: { variants: [{ channel: "facebook", caption: "Facebook copy", frames: [], script: "", onScreenText: [] },
        { channel: "linkedin", caption: "LinkedIn copy", frames: [], script: "", onScreenText: [] },
        { channel: "instagram", caption: "Instagram copy", frames: [], script: "", onScreenText: [] }] } }, review: { summary: "Approved", issues: [] }, repairs: 0 } } as unknown as PostsBatch
  const approvedPosts = posts
  await pool.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
    VALUES($1,'owner','brand','2026-09-07',1,'approved','ready',$2::jsonb)`, [planning.id, JSON.stringify(planning.payload)])
  await pool.query(`INSERT INTO weekly_post_batches(run_id,status,step,payload,approved_at,approved_by_user_id)
    VALUES($1,'ready','ready',$2::jsonb,$3,'owner')`, [planning.id, JSON.stringify(posts.payload), createdAt])
  const assetId = randomUUID()
  await pool.query(`INSERT INTO weekly_post_assets(id,run_id,post_key,slot,name,width,height,content)
    VALUES($1,$2,'p1',0,'image.webp',10,10,$3)`, [assetId, planning.id, Buffer.from("image")])
  const store = new PostgresSocialPublicationStore(pool)
  // A previously loaded browser snapshot must not bypass a newer media revision.
  const conditional = preparationFixture(planning.brandId, true)
  const pending = { ...posts, payload: conditional }
  const assets = [{ id: assetId, postKey: "p1", slot: 0, width: 10, height: 10, name: "image.webp" }]
  const attempt = () => scheduleApprovedPost({ ownerId: "owner", actorId: "owner", run: planning, posts: pending,
    assets, postKey: "p1", destinations: [{ channel: "facebook", publishingAccountId: "account",
      publishAt: "2026-09-09T11:00:00.000Z", contentMode: SOCIAL_CONTENT_MODES.educational }], now: createdAt }, store)
  await assert.rejects(attempt, /მოსამზადებელი/)
  const revision = preparationView(planning, conditional, assets)[0]!.revision
  conditional.preparationEvidence = recordPreparation(planning, conditional, assets, revision, "თანხმობა მიღებულია.")!
  await pool.query("UPDATE weekly_post_batches SET payload=$2::jsonb WHERE run_id=$1", [planning.id, JSON.stringify(conditional)])
  await pool.query("UPDATE weekly_post_assets SET id=$2 WHERE run_id=$1", [planning.id, randomUUID()])
  await assert.rejects(attempt, /პირობები შეიცვალა/)
  assert.equal((await pool.query("SELECT 1 FROM social_content_schedules")).rowCount, 0)
  await pool.query("UPDATE weekly_post_assets SET id=$2 WHERE run_id=$1", [planning.id, assetId])
  await pool.query("UPDATE weekly_post_batches SET payload=$2::jsonb WHERE run_id=$1", [planning.id, JSON.stringify(posts.payload)])
  const schedules = await scheduleApprovedPost({ ownerId: "owner", actorId: "owner", run: planning, posts: approvedPosts,
    assets: [{ id: assetId, postKey: "p1", slot: 0, width: 10, height: 10, name: "image.webp" }], postKey: "p1",
    destinations: [{ channel: "facebook", publishingAccountId: "account", publishAt: "2026-09-09T11:00:00.000Z", contentMode: SOCIAL_CONTENT_MODES.educational },
      { channel: "linkedin", publishingAccountId: "linkedin-account", publishAt: "2026-09-09T11:10:00.000Z", contentMode: SOCIAL_CONTENT_MODES.educational },
      { channel: "instagram", publishingAccountId: "instagram-account", publishAt: "2026-09-09T11:05:00.000Z", contentMode: SOCIAL_CONTENT_MODES.educational }], now: createdAt }, store)
  assert.equal(schedules.length, 3)
  assert.equal(new Set(schedules.map((item) => item.schedule.id)).size, 3)
  assert.deepEqual(new Set(schedules.map((item) => item.publishingAccountId)), new Set(["account", "instagram-account", "linkedin-account"]))
  assert.equal((await pool.query("SELECT count(*)::int n FROM social_provider_publish_requests")).rows[0].n, 0)

  const first = schedules[0]!
  const changed = rescheduleSocialContent({ id: `event:${randomUUID()}` as never, schedule: first.schedule, currentState: first.lifecycle,
    publishAt: createIsoDateTime("2026-09-09T11:30:00.000Z"), changedBy: "owner" as never,
    changedAt: createIsoDateTime("2026-09-09T10:05:00.000Z") })
  await store.appendScheduleEvent({ ownerId: "owner", brandId: "brand" }, changed.event)
  const cancelled = cancelSocialContentSchedule({ id: `event:${randomUUID()}` as never, schedule: first.schedule, currentState: changed.state,
    reason: "Changed plan", changedBy: "owner" as never, changedAt: createIsoDateTime("2026-09-09T10:06:00.000Z") })
  await store.appendScheduleEvent({ ownerId: "owner", brandId: "brand" }, cancelled.event)
  const loaded = (await store.listSchedules({ ownerId: "owner", brandId: "brand", sourceRunId: planning.id })).find((item) => item.schedule.id === first.schedule.id)
  assert.equal(loaded?.lifecycle.status, "cancelled")
  assert.equal(loaded?.lifecycle.revision, 2)
})

test("scheduling rejects missing media and invalid exact times", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const store = new PostgresSocialPublicationStore(pool)
  const fixture = approvedPublicationFixture()
  const planning = { id: fixture.sourceWeeklyRunId, brandId: "brand", status: "approved", payload: { plan: { state: "approved" } } } as unknown as PlanningRun
  const posts = { status: "ready", approvedAt: "2026-09-09T10:00:00.000Z", approvedByUserId: "owner", payload: { outline: { posts: [{ format: "image", visual: { frames: [{}] } }] } } } as unknown as PostsBatch
  await assert.rejects(scheduleApprovedPost({ ownerId: "owner", actorId: "owner", run: planning, posts, assets: [], postKey: "p1",
    destinations: [{ channel: "facebook", publishingAccountId: "account", publishAt: "2026-09-09T09:00:00.000Z", contentMode: SOCIAL_CONTENT_MODES.educational }],
    now: "2026-09-09T10:00:00.000Z" }, store))
})

test("p100 attaches and schedules only for an existing post of the authorized week", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const { run, posts } = approvedWeeklyFixture()
  const outline = posts.payload.outline!
  const copy = posts.payload.copies.p1!
  outline.posts = Array.from({ length: 100 }, () => outline.posts[0]!)
  posts.payload.copies = Object.fromEntries(outline.posts.map((_, i) => ["p" + (i + 1), {
    ...copy, variants: copy.variants.map(v => ({ ...v, caption: "Caption " + (i + 1) })),
  }]))
  await pool.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
    VALUES($1,'owner','brand',$2,1,'approved','ready',$3::jsonb)`, [run.id, run.week, run.payload])
  await pool.query(`INSERT INTO weekly_post_batches(run_id,status,step,payload,approved_at,approved_by_user_id)
    VALUES($1,'ready','ready',$2::jsonb,$3,'owner')`, [run.id, posts.payload, posts.approvedAt])

  const upload = { content: Buffer.from("image"), width: 10, height: 10, name: "image.webp" }
  await assert.rejects(mutatePostAsset(pool, "other", run.id, "p100", 0, upload))
  await assert.rejects(mutatePostAsset(pool, "owner", run.id, "p100", 1, upload))
  await mutatePostAsset(pool, "owner", run.id, "p100", 0, upload)
  await assert.rejects(mutatePostAsset(pool, "other", run.id, "p100", 0, null))
  const assets = await listPostAssets(pool, "owner", run.id)
  assert.deepEqual(assets.map(a => a.postKey), ["p100"])
  assert.equal(await readPostAsset(pool, "other", assets[0]!.id), null)
  assert.deepEqual(await readPostAsset(pool, "owner", assets[0]!.id), upload.content)

  const store = new PostgresSocialPublicationStore(pool)
  const schedule = (postKey: string, ownerId = "owner") => scheduleApprovedPost({
    ownerId, actorId: ownerId, run, posts, assets, postKey, now: posts.approvedAt!,
    destinations: [{ channel: "facebook", publishingAccountId: "account", publishAt: "2026-09-09T11:00:00.000Z",
      contentMode: SOCIAL_CONTENT_MODES.educational }],
  }, store)
  await assert.rejects(schedule("p100", "other"), /access denied/i)
  for (const key of ["p101", "p0100", "p1e2", "q100", "p9007199254740992"]) {
    await assert.rejects(mutatePostAsset(pool, "owner", run.id, key, 0, upload))
    await assert.rejects(schedule(key), /Approved weekly post not found/)
  }
  // The browser's earlier snapshot still contains p100. Recheck the approved row under the lock.
  await pool.query("UPDATE weekly_post_batches SET payload=payload #- '{outline,posts,99}' WHERE run_id=$1", [run.id])
  await assert.rejects(schedule("p100"), /Approved weekly post not found/)
  assert.equal((await pool.query("SELECT 1 FROM social_publication_inputs")).rowCount, 0)
  await pool.query("UPDATE weekly_post_batches SET payload=$2 WHERE run_id=$1", [run.id, posts.payload])
  const scheduled = await schedule("p100")
  assert.equal(scheduled[0]?.postKey, "p100")
  const saved = await pool.query(`SELECT i.post_key, i.bundle, a.weekly_post_asset_id FROM social_publication_inputs i
    JOIN social_publication_input_assets a ON i.id=a.publication_input_id`)
  assert.equal(saved.rowCount, 1)
  assert.equal(saved.rows[0].post_key, "p100")
  assert.equal(saved.rows[0].bundle.draft.text, "Caption 100")
  assert.equal(saved.rows[0].weekly_post_asset_id, assets[0]!.id)

  for (const table of ["weekly_post_assets", "social_publication_inputs"]) {
    for (const invalid of ["p0", "p01", "p1e2", "p100\n", "p9007199254740992", "p10000000000000000"]) {
      await assert.rejects(pool.query(`UPDATE ${table} SET post_key=$1`, [invalid]),
        { code: "23514", constraint: table + "_post_key_check" })
    }
  }
})
