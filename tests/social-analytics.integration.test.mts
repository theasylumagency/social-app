import assert from "node:assert/strict"
import test from "node:test"
import { attempt, prepareSchedule, socialDeliveryFixture } from "./social-delivery-fixture"
import { PostgresSocialPublishStore } from "../src/infrastructure/postgres/social-publish-store"
import { PostgresSocialAnalyticsStore } from "../src/infrastructure/postgres/social-analytics-store"
import { PostgresSocialConnectionsStore } from "../src/infrastructure/postgres/social-connections-store"
import { ingestSocialAnalytics } from "../src/application/analytics/ingest-social-analytics"
import { SocialAnalyticsCursorExpiredError, type NormalizedSocialAnalytics } from "../src/application/analytics/social-analytics-store"
import { createZernioAnalyticsSource } from "../src/infrastructure/zernio/analytics"

const metrics = (likes: number | null) => ({ impressions: 0, reach: null, likes, comments: 2, shares: null, saves: 0,
  clicks: null, views: 12, follows: null, engagementRate: null })
const observation = (updated: string, likes: number | null, provider = "zernio", profile = "provider-profile",
  account = "provider-account", publication = "provider-post"): NormalizedSocialAnalytics => ({ provider, providerProfileRef: profile,
  providerAccountRef: account, channel: "facebook", providerPublicationRef: publication, nativePublicationRef: "native-post",
  publicationUrl: "https://www.facebook.com/example/posts/native-post", providerUpdatedAt: updated,
  observedAt: "2026-09-09T13:00:00.000Z", metrics: metrics(likes), availability: { impressions: true, reach: false,
    likes: likes !== null, comments: true, shares: false, saves: true, clicks: false, views: true, follows: false, engagementRate: false },
  rawMetrics: Object.fromEntries(Object.entries(metrics(likes)).filter(([, value]) => value !== null)) as Record<string, number> })

test("v2 watermark precedes list pagination and analytics snapshots commit atomically with feed cursors", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const publishing = new PostgresSocialPublishStore(pool)
  const a = attempt("analytics")
  await prepareSchedule(pool, a)
  await publishing.claimAttempt(a)
  await publishing.transition(a.id, ["prepared"], "responseReceived", { httpStatus: 201, providerPublicationRef: "provider-post" })
  await publishing.recordResult({ id: "published-result" as never, attemptId: a.id, idempotencyKey: a.idempotencyKey,
    contentId: a.contentId, draftId: a.draftId, draftVersion: a.draftVersion, scheduleId: a.scheduleId,
    scheduleRevision: a.scheduleRevision, publishingAccountId: a.publishingAccountId, channel: a.channel,
    recordedAt: "2026-09-09T12:01:00.000Z", status: "published", providerPublicationRef: "provider-post",
    publishedAt: "2026-09-09T12:00:30.000Z" } as never)
  const store = new PostgresSocialAnalyticsStore(pool)
  const calls: string[] = []
  const source = {
    bootstrap: async (_profile: unknown, cursor: string | null) => {
      calls.push(`bootstrap:${cursor}`)
      return cursor === null
        ? { observations: [observation("2026-09-09T12:30:00.000Z", null)], nextCursor: "list-2", hasMore: true }
        : { observations: [observation("2026-09-09T12:40:00.000Z", 1, "zernio", "provider-profile", "provider-account", "untracked")], nextCursor: null, hasMore: false }
    },
    delta: async (_profile: unknown, cursor: string | null) => {
      calls.push(`delta:${cursor}`)
      if (cursor === null) return { observations: [], nextCursor: "cursor-0", hasMore: false }
      if (cursor === "cursor-0") return { observations: [], nextCursor: "cursor-1", hasMore: true }
      if (cursor === "cursor-1") return { observations: [observation("2026-09-09T12:45:00.000Z", 0)], nextCursor: "cursor-2", hasMore: false }
      return { observations: [], nextCursor: "cursor-3", hasMore: false }
    },
  }
  const [initial] = await ingestSocialAnalytics({ provider: "zernio", source, store })
  assert.equal(initial?.status === "fulfilled" && initial.observations, 2)
  await ingestSocialAnalytics({ provider: "zernio", source, store })
  assert.deepEqual(calls, ["delta:null", "bootstrap:null", "bootstrap:list-2", "delta:cursor-0", "delta:cursor-1", "delta:cursor-2"])
  assert.deepEqual(await store.readCursor({ provider: "zernio", providerProfileRef: "provider-profile" }), { cursor: "cursor-3", bootstrapped: true })
  const results = await store.listResults({ ownerId: "owner", brandId: "brand" })
  assert.equal(results.length, 2)
  assert.equal(results[0]!.metrics.likes, 0)
  assert.equal(results[1]!.metrics.likes, null)
  await store.commit({ provider: "zernio", providerProfileRef: "provider-profile" }, [observation("2026-09-09T12:45:00.000Z", 0)], "cursor-3")
  assert.equal((await store.listResults({ ownerId: "owner", brandId: "brand" })).length, 2)
  await assert.rejects(store.commit({ provider: "zernio", providerProfileRef: "provider-profile" },
    [{ ...observation("2026-09-09T12:50:00.000Z", 1), providerAccountRef: "wrong" }], "cursor-bad"), /not an UNDA publication/)
  assert.equal((await store.readCursor({ provider: "zernio", providerProfileRef: "provider-profile" }))?.cursor, "cursor-3")
})

test("analytics lineage survives a safe provider-binding replacement", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const publishing = new PostgresSocialPublishStore(pool)
  const oldAttempt = attempt("old-binding")
  await prepareSchedule(pool, oldAttempt)
  await publishing.claimAttempt(oldAttempt)
  await publishing.transition(oldAttempt.id, ["prepared"], "responseReceived", { httpStatus: 201, providerPublicationRef: "old-post" })
  await publishing.recordResult({ id: "old-result" as never, attemptId: oldAttempt.id, idempotencyKey: oldAttempt.idempotencyKey,
    contentId: oldAttempt.contentId, draftId: oldAttempt.draftId, draftVersion: 1, scheduleId: oldAttempt.scheduleId,
    scheduleRevision: 0, publishingAccountId: oldAttempt.publishingAccountId, channel: oldAttempt.channel,
    recordedAt: "2026-09-09T12:01:00.000Z", status: "published", providerPublicationRef: "old-post", publishedAt: "2026-09-09T12:00:30.000Z" } as never)
  const analytics = new PostgresSocialAnalyticsStore(pool)
  await analytics.commit({ provider: "zernio", providerProfileRef: "provider-profile" },
    [observation("2026-09-09T12:30:00.000Z", 4, "zernio", "provider-profile", "provider-account", "old-post")], null, { markBootstrapped: true })
  await pool.query("INSERT INTO social_provider_profiles(id,brand_id,provider,provider_profile_ref) VALUES('meta-profile','brand','meta','meta-profile-ref')")
  await new PostgresSocialConnectionsStore(pool).activateBinding({ ownerId: "owner", brandId: "brand" }, { id: "meta-binding",
    publishingAccountId: "account" as never, channel: "facebook", provider: "meta", providerProfileRef: "meta-profile-ref",
    providerAccountRef: "native-page", expectedActiveBindingId: "binding", verifiedNativeAccountRef: "native-page",
    connectionStatus: "connected", canPublish: true, canFetchAnalytics: true, capabilities: { publish: true, analytics: true } })
  const results = await analytics.listResults({ ownerId: "owner", brandId: "brand" })
  assert.equal(results[0]!.publishingAccountId, "account")
  assert.equal(results[0]!.providerBindingId, "binding")
  assert.equal((await pool.query("SELECT binding_status FROM social_provider_account_bindings WHERE id='binding'")).rows[0].binding_status, "retired")
  assert.deepEqual(await analytics.listResults({ ownerId: "owner", brandId: "missing" }), [])
})

test("an expired delta cursor is reset only if it is still current, then bootstrapped again", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const store = new PostgresSocialAnalyticsStore(pool)
  const profile = { provider: "zernio", providerProfileRef: "provider-profile" }
  await store.commit(profile, [], "expired-cursor", { markBootstrapped: true })
  const calls: string[] = []
  const source = {
    bootstrap: async () => {
      calls.push("bootstrap")
      return { observations: [], nextCursor: null, hasMore: false }
    },
    delta: async (_profile: unknown, cursor: string | null) => {
      calls.push(`delta:${cursor}`)
      if (cursor === "expired-cursor") throw new SocialAnalyticsCursorExpiredError()
      return { observations: [], nextCursor: "fresh-cursor", hasMore: false }
    },
  }
  assert.equal(await store.resetCursor(profile, "stale-cursor"), false)
  const [result] = await ingestSocialAnalytics({ provider: "zernio", source, store })
  assert.equal(result?.status, "fulfilled")
  assert.deepEqual(calls, ["delta:expired-cursor", "delta:null", "bootstrap", "delta:fresh-cursor"])
  assert.deepEqual(await store.readCursor(profile), { cursor: "fresh-cursor", bootstrapped: true })
})

const profile = { provider: "zernio", providerProfileRef: "profile" }
const identity = { accountId: "account", profileId: "profile", platform: "linkedin",
  externalPostId: "synced", platformPostId: "urn:li:share:901" }
const post = { ...identity, postId: "post", platformPostUrl: "https://www.linkedin.com/feed/update/urn:li:share:901",
  syncStatus: "synced", lastSyncedAt: "2026-09-09T12:00:00Z", metrics: { impressions: 0, likes: 3, engagementRate: 1.5 } }
const response = (data: unknown[], nextCursor: string | null, hasMore = false) => ({ status: 200, data: {
  data, pagination: { nextCursor, hasMore }, meta: { entity: "posts", missingIds: [], stale: false },
} })

test("v2 bootstrap uses a scoped cursor list and preserves measured zero and unavailable null", async () => {
  const source = createZernioAnalyticsSource({ async request({ method, path, query }) {
    assert.equal(method, "GET")
    assert.equal(path, "metrics/posts")
    assert.deepEqual(query, { profileId: "profile", origin: "zernio", syncStatus: "synced",
      sort: "published-asc", limit: "100", cursor: "list-1" })
    return response([post], "list-2", true)
  } })
  const page = await source.bootstrap(profile, "list-1")
  assert.equal(page.nextCursor, "list-2")
  assert.equal(page.hasMore, true)
  assert.equal(page.observations[0]!.channel, "linkedin")
  assert.equal(page.observations[0]!.providerPublicationRef, "post")
  assert.equal(page.observations[0]!.nativePublicationRef, "urn:li:share:901")
  assert.equal(page.observations[0]!.metrics.impressions, 0)
  assert.equal(page.observations[0]!.metrics.reach, null)
  assert.equal(page.observations[0]!.metrics.engagementRate, 1.5)
  assert.equal(page.observations[0]!.availability.impressions, true)
  assert.equal(page.observations[0]!.availability.reach, false)
})

test("v2 changes resolve external ids to the publication journal in one batch and retain measurements for each sync", async () => {
  const calls: unknown[] = []
  const change = { ...identity, syncedAt: "2026-09-09T12:01:00Z", deleted: false, metrics: { likes: 5 } }
  const source = createZernioAnalyticsSource({ async request({ method, path, query }) {
    assert.equal(method, "GET")
    assert.equal(path, "metrics/posts")
    calls.push(query)
    if (query?.changedSince === "now") return response([], "feed-start")
    if (query?.changedSince === "feed-start") return response([change,
      { ...change, syncedAt: "2026-09-09T12:30:00Z", metrics: { likes: 7 } },
      { ...change, platformPostId: "external", externalPostId: "other" }], "feed-next")
    return response([post, { ...post, platformPostId: "external", externalPostId: "other", postId: null, profileId: null }], null)
  } })
  const start = await source.delta(profile, null)
  const page = await source.delta(profile, start.nextCursor)
  assert.deepEqual(calls, [{ profileId: "profile", changedSince: "now", limit: "100" },
    { profileId: "profile", changedSince: "feed-start", limit: "100" }, { postId: "synced,other" }])
  assert.deepEqual(page.observations.map(o => [o.providerPublicationRef, o.providerUpdatedAt, o.metrics.likes]),
    [["post", "2026-09-09T12:01:00.000Z", 5], ["post", "2026-09-09T12:30:00.000Z", 7]])
  assert.equal(page.nextCursor, "feed-next")
  assert.equal(page.hasMore, false)
})

test("only explicit v2 cursor expiry can reset the feed, wrong scopes and incomplete responses fail closed", async () => {
  const source = (reason: string) => createZernioAnalyticsSource({ async request() {
    return { status: 400, data: { error: { code: "invalid_field_value", details: { reason } } } }
  } })
  await assert.rejects(source("cursor_expired").delta(profile, "stale"), SocialAnalyticsCursorExpiredError)
  await assert.rejects(source("other").delta(profile, "valid"), /Invalid analytics query/)
  for (const row of [{ ...post, profileId: "foreign" }, { ...post, platformPostUrl: "http://example.test" }]) {
    const api = createZernioAnalyticsSource({ async request() { return response([row], null) } })
    await assert.rejects(api.bootstrap(profile, null))
  }
  const incomplete = createZernioAnalyticsSource({ async request() { return response([], null) } })
  await assert.rejects(incomplete.delta(profile, "valid"), /Incomplete analytics page/)
  const mismatch = createZernioAnalyticsSource({ async request({query}) {
    if (query?.postId) return response([{ ...post, accountId: "other" }], null)
    return response([{ ...identity, syncedAt: "2026-09-09T12:30:00Z", metrics: {} }], "next")
  } })
  await assert.rejects(mismatch.delta(profile, "valid"), /Analytics publication mismatch/)
})

test("LinkedIn changes link to the original v2 request, never the external copy or another brand", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  await pool.query(`INSERT INTO social_publishing_accounts(id,brand_id,channel,native_account_ref,display_name)
    VALUES('li-account','brand','linkedin','urn:li:organization:901','Organization')`)
  await pool.query(`INSERT INTO social_provider_account_bindings(id,publishing_account_id,brand_id,channel,provider,
    provider_profile_ref,provider_account_ref,connection_status,can_publish,can_fetch_analytics,capabilities,connected_at)
    VALUES('li-binding','li-account','brand','linkedin','zernio','provider-profile','li-connected','connected',true,true,
      '{"publish":true,"analytics":true}',now())`)
  const publishing = new PostgresSocialPublishStore(pool)
  const a = { ...attempt("li-analytics"), publishingAccountId: "li-account", channel: "linkedin" } as ReturnType<typeof attempt>
  await prepareSchedule(pool, a)
  await publishing.claimAttempt(a)
  await publishing.transition(a.id, ["prepared"], "responseReceived", { httpStatus: 202, providerPublicationRef: "li-post" })
  const store = new PostgresSocialAnalyticsStore(pool)
  const li = { ...post, profileId: "provider-profile", accountId: "li-connected", postId: "li-post" }
  const source = createZernioAnalyticsSource({ async request({ query }) {
    if (query?.postId) {
      assert.equal(query.postId, li.externalPostId)
      return response([li], null)
    }
    assert.equal(query?.profileId, "provider-profile")
    if (query.changedSince === "now") return response([], "watermark")
    if (!query.changedSince) return response([], null)
    assert.equal(query.changedSince, "watermark")
    return response([{ ...identity, accountId: li.accountId, profileId: li.profileId,
      syncedAt: "2026-12-22T08:00:00.000Z", metrics: { impressions: 25, views: null }, deleted: false }], "after-linkedin")
  } })
  const [result] = await ingestSocialAnalytics({ source, store, provider: "zernio" })
  assert.equal(result?.status === "fulfilled" && result.observations, 1)
  const [entry] = await store.listResults({ ownerId: "owner", brandId: "brand" })
  assert.equal(entry?.channel, "linkedin")
  assert.equal(entry?.providerPublicationRef, "li-post")
  assert.equal(entry?.providerBindingId, "li-binding")
  assert.equal(entry?.metrics.impressions, 25)
  assert.equal(entry?.metrics.views, null)
  assert.deepEqual(await store.listResults({ ownerId: "someone-else", brandId: "brand" }), [])
})
