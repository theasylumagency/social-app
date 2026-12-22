import assert from "node:assert/strict"
import test from "node:test"
import { SOCIAL_CHANNELS } from "../src/blueprints/social/tokens"
import { createIsoDateTime } from "../src/core/domain/primitives"
import { reconcileSocialContentPublish, recoverOrphanedPublishAttempts } from "../src/application/publishing/run-publish-reconciliation"
import { PostgresSocialPublishStore } from "../src/infrastructure/postgres/social-publish-store"
import { readAdminAudit, readAdminCustomerDetail } from "../src/infrastructure/postgres/admin-console-store"
import { overviewActions } from "../src/infrastructure/postgres/overview-store"
import { PostgresSocialConnectionsStore } from "../src/infrastructure/postgres/social-connections-store"
import { PostgresSocialReconciliationStore } from "../src/infrastructure/postgres/social-reconciliation-store"
import { createZernioReconciler } from "../src/infrastructure/zernio/reconciliation"
import type { createZernioClient } from "../src/infrastructure/zernio/client"
import { attempt, prepareSchedule, socialDeliveryFixture, unknownResult } from "./social-delivery-fixture"

test("orphan recovery distinguishes pre-dispatch work from ambiguous dispatch", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const publishes = new PostgresSocialPublishStore(pool)
  const reconciliations = new PostgresSocialReconciliationStore(pool)
  const prepared = attempt("orphan-prepared")
  const dispatched = attempt("orphan-dispatched")
  await prepareSchedule(pool, prepared)
  await prepareSchedule(pool, dispatched)
  await publishes.claimAttempt(prepared)
  await publishes.claimAttempt(dispatched)
  await publishes.transition(dispatched.id, ["prepared"], "dispatchStarted")
  assert.deepEqual(await recoverOrphanedPublishAttempts({ reconciliations, publishes, graceMs: 60_000,
    now: () => createIsoDateTime("2026-09-09T12:10:00.000Z") }), { inspected: 2, recorded: 2 })
  const rows = await pool.query("SELECT a.id,r.status,r.error_code FROM social_publish_attempts a JOIN social_publish_results r ON r.attempt_id=a.id ORDER BY a.id")
  assert.deepEqual(rows.rows, [
    { id: "orphan-dispatched", status: "unknownOutcome", error_code: "providerResponseMissing" },
    { id: "orphan-prepared", status: "retryableFailure", error_code: "providerRequestNotDispatched" },
  ])
  assert.deepEqual(await recoverOrphanedPublishAttempts({ reconciliations, publishes, graceMs: 60_000,
    now: () => createIsoDateTime("2026-09-09T12:11:00.000Z") }), { inspected: 0, recorded: 0 })
})

test("terminal reconciliation is append-only and drives retry decisions", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const publishes = new PostgresSocialPublishStore(pool)
  const store = new PostgresSocialReconciliationStore(pool)
  const publication = attempt("terminal")
  await prepareSchedule(pool, publication)
  await publishes.claimAttempt(publication)
  await publishes.transition(publication.id, ["prepared"], "dispatchStarted")
  await publishes.recordResult(unknownResult(publication))
  const correlation = await store.findCorrelation({ provider: "zernio", attemptId: publication.id })
  assert.ok(correlation)
  const first = await reconcileSocialContentPublish({ correlation, reconciliationId: "terminal-failure",
    checkedAt: createIsoDateTime("2026-09-09T12:02:00.000Z"), retryPolicy: { maxAttempts: 3 },
    outcome: { status: "publicationFailed", failureType: "retryable", reasonCode: "providerTemporaryFailure" } }, store)
  assert.deepEqual(first.decision, { decision: "retryAllowed", nextAttemptNumber: 2 })
  const duplicate = await reconcileSocialContentPublish({ correlation, reconciliationId: "late-success",
    checkedAt: createIsoDateTime("2026-09-09T12:03:00.000Z"), retryPolicy: { maxAttempts: 3 },
    outcome: { status: "publicationFound", providerPublicationRef: "post", publishedAt: createIsoDateTime("2026-09-09T12:02:30.000Z") } }, store)
  assert.equal(duplicate.persisted, "alreadyRecorded")
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM social_publish_reconciliations")).rows[0].count, 1)
})

test("Zernio polling never treats one 404 as confirmed absence", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const publishes = new PostgresSocialPublishStore(pool)
  const store = new PostgresSocialReconciliationStore(pool)
  const publication = attempt("polling")
  await prepareSchedule(pool, publication)
  await publishes.claimAttempt(publication)
  await publishes.transition(publication.id, ["prepared"], "dispatchStarted")
  await publishes.transition(publication.id, ["dispatchStarted"], "responseReceived", { providerPublicationRef: "post-missing", httpStatus: 201 })
  await publishes.recordResult(unknownResult(publication))
  const correlation = await store.findCorrelation({ provider: "zernio", attemptId: publication.id })
  assert.ok(correlation)
  const client = { async request() { return { status: 404, data: { error: "Not found" } } } } as ReturnType<typeof createZernioClient>
  assert.deepEqual(await createZernioReconciler(client)(correlation), { status: "inconclusive", reasonCode: "providerPublicationNotFound" })
})

test("v2 publish jobs require a matching published leg, including LinkedIn organizations", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const store = new PostgresSocialReconciliationStore(pool)
  const publishes = new PostgresSocialPublishStore(pool)
  await pool.query(`INSERT INTO social_publishing_accounts(id,brand_id,channel,native_account_ref,display_name)
    VALUES('li-account','brand','linkedin','urn:li:organization:123','Organization')`)
  await pool.query(`INSERT INTO social_provider_account_bindings(id,publishing_account_id,brand_id,channel,provider,
    provider_profile_ref,provider_account_ref,connection_status,can_publish,can_fetch_analytics,capabilities,connected_at)
    VALUES('li-binding','li-account','brand','linkedin','zernio','provider-profile','li-provider','connected',true,true,'{}',now())`)
  const publication = { ...attempt("li-polling"), channel: SOCIAL_CHANNELS.linkedin, publishingAccountId: "li-account" as ReturnType<typeof attempt>["publishingAccountId"] }
  await prepareSchedule(pool, publication)
  await publishes.claimAttempt(publication)
  await publishes.transition(publication.id, ["prepared"], "dispatchStarted")
  const journal = await publishes.transition(publication.id, ["dispatchStarted"], "responseReceived", { providerPublicationRef: "p1", httpStatus: 202 })
  assert.equal(journal.nativeAccountRef, "urn:li:organization:123")
  await publishes.recordResult(unknownResult(publication))
  const correlation = await store.findCorrelation({ provider: "zernio", attemptId: publication.id })
  assert.ok(correlation)
  const calls: string[] = []
  let status = "running"
  const post = { id: "p1", profileId: "provider-profile", externalId: journal.requestId, status: "published", platforms: [
    { platform: "linkedin", status: "published", publishedAt: "2026-09-09T12:00:30.000Z", accountId: "li-provider" }] }
  const reconcile = createZernioReconciler({ async request(call) {
    assert.equal(call.method, "GET")
    calls.push(call.path)
    if (call.path === "jobs/job_post_p1") return { status: 200, data: { id: "job_post_p1", type: "post_publish", status,
      result: status === "succeeded" ? { postId: "p1" } : null } }
    return { status: 200, data: post }
  } })
  assert.deepEqual(await reconcile(correlation), { status: "inconclusive", reasonCode: "providerAcceptedPending" })
  status = "succeeded"
  assert.deepEqual(await reconcile(correlation), { status: "publicationFound", providerPublicationRef: "p1", publishedAt: "2026-09-09T12:00:30.000Z" })
  assert.deepEqual(calls, ["jobs/job_post_p1", "jobs/job_post_p1", "posts/p1"])
  post.platforms[0]!.accountId = "other"
  assert.deepEqual(await reconcile(correlation), { status: "inconclusive", reasonCode: "providerProtocolError" })
  status = "failed"
  post.platforms[0]!.accountId = "li-provider"
  post.status = post.platforms[0]!.status = "failed"
  assert.deepEqual(await reconcile(correlation), { status: "publicationFailed", failureType: "permanent", reasonCode: "providerRejectedContent" })
})

test("lost v2 POST response polls by externalId across cursor pages, never by caption or a write", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const store = new PostgresSocialReconciliationStore(pool)
  const publishes = new PostgresSocialPublishStore(pool)
  const publication = attempt("timeout")
  await prepareSchedule(pool, publication)
  await publishes.claimAttempt(publication)
  const journal = await publishes.transition(publication.id, ["prepared"], "dispatchStarted")
  await publishes.recordResult(unknownResult(publication))
  const correlation = await store.findCorrelation({ provider: "zernio", requestId: journal.requestId })
  assert.ok(correlation)
  const post = { id: "p2", externalId: journal.requestId, status: "published", platforms: [
    { platform: "facebook", accountId: "provider-account", status: "published", publishedAt: "2026-09-09T12:00:30.000Z" }] }
  const reconcile = createZernioReconciler({ async request(call) {
    assert.equal(call.path, "posts")
    assert.equal(call.method, "GET")
    assert.equal(call.query?.externalId, journal.requestId)
    assert.equal(call.query?.accountId, journal.providerAccountRef)
    return { status: 200, data: call.query?.cursor === "next"
      ? { data: [post], pagination: { hasMore: false, nextCursor: null } }
      : { data: [], pagination: { hasMore: true, nextCursor: "next" } } }
  } })
  assert.deepEqual(await reconcile(correlation), { status: "publicationFound", providerPublicationRef: "p2", publishedAt: "2026-09-09T12:00:30.000Z" })
  post.externalId = "unrelated"
  assert.deepEqual(await reconcile(correlation), { status: "inconclusive", reasonCode: "providerProtocolError" })
})

test("a durable dispatch cannot be acquired twice and pending jobs back off without blocking new results", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const store = new PostgresSocialReconciliationStore(pool)
  const publishes = new PostgresSocialPublishStore(pool)
  for (const id of ["pending-job", "new-job"]) {
    const publication = attempt(id)
    await prepareSchedule(pool, publication)
    await publishes.claimAttempt(publication)
    const dispatch = () => publishes.transition(publication.id, ["prepared"], "dispatchStarted")
    const claims = await Promise.allSettled([dispatch(), dispatch()])
    assert.equal(claims.filter(c => c.status === "fulfilled").length, 1)
    await publishes.recordResult(unknownResult(publication))
  }
  const pending = await store.findUnknown("zernio", 10)
  assert.equal(pending.length, 2)
  const correlation = pending.find(c => c.attempt.id === "pending-job")!
  await reconcileSocialContentPublish({ correlation, reconciliationId: "waiting",
    checkedAt: createIsoDateTime(new Date().toISOString()), retryPolicy: { maxAttempts: 3 },
    outcome: { status: "inconclusive", reasonCode: "providerAcceptedPending" } }, store)
  assert.deepEqual((await store.findUnknown("zernio", 10)).map(c => c.attempt.id), ["new-job"])
})

test("accepted jobs are not instant failures, and terminal reconciliation updates reports and unblocks rebinding", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const store = new PostgresSocialReconciliationStore(pool)
  const publishes = new PostgresSocialPublishStore(pool)
  const connections = new PostgresSocialConnectionsStore(pool)
  const scope = { ownerId: "owner", brandId: "brand" }
  const rebind = () => connections.activateBinding(scope, { id: "replacement", publishingAccountId: "account" as never,
    channel: "facebook", provider: "zernio", providerProfileRef: "provider-profile", providerAccountRef: "new-account",
    expectedActiveBindingId: "binding", verifiedNativeAccountRef: "native-page", connectionStatus: "connected", canPublish: true,
    canFetchAnalytics: true, capabilities: { publish: true, analytics: true } })
  const overview = () => overviewActions(pool, "owner", "brand", "2026-09-07")
  const detail = () => readAdminCustomerDetail(pool, "owner")
  const now = () => createIsoDateTime(new Date().toISOString())
  for (const id of ["pending-success", "pending-failure"]) {
    const publication = attempt(id)
    await prepareSchedule(pool, publication)
    await publishes.claimAttempt(publication)
    await publishes.transition(publication.id, ["prepared"], "dispatchStarted")
    await publishes.transition(publication.id, ["dispatchStarted"], "responseReceived", { httpStatus: 202, providerPublicationRef: id })
    const result = unknownResult(publication)
    assert.equal(result.status, "unknownOutcome")
    await publishes.recordResult({ ...result, recordedAt: now(), errorCode: "providerAcceptedPending" })
  }
  assert.equal((await overview()).failed, 0)
  assert.deepEqual((await detail())?.publishing, { scheduled: 2, published: 0, failed: 0, unresolved: 0 })
  await assert.rejects(rebind(), /Unresolved publication attempt/)
  for (const id of ["pending-success", "pending-failure"]) {
    const correlation = await store.findCorrelation({ provider: "zernio", providerPublicationRef: id })
    assert.ok(correlation)
    await reconcileSocialContentPublish({ correlation, reconciliationId: "checked-" + id, checkedAt: now(), retryPolicy: { maxAttempts: 3 },
      outcome: id === "pending-success"
        ? { status: "publicationFound", providerPublicationRef: id, publishedAt: createIsoDateTime("2026-09-09T12:00:30.000Z") }
        : { status: "publicationFailed", failureType: "permanent", reasonCode: "providerRejectedContent" } }, store)
  }
  assert.equal((await overview()).failed, 1)
  const summary = await detail()
  assert.deepEqual(summary?.publishing, { scheduled: 0, published: 1, failed: 1, unresolved: 0 })
  assert.equal(summary?.customer.unknownOutcomeCount, 0)
  assert.equal(summary?.customer.failedPublicationCount, 1)
  const audit = (await readAdminAudit(pool)).filter(row => row.category === "publishing")
  assert.equal(audit.length, 2)
  assert.ok(audit.some(row => row.title === "პუბლიკაცია გამოქვეყნდა"))
  assert.equal((await rebind()).id, "replacement")
})
