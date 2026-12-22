import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import test from "node:test"
import { createIsoDateTime } from "../src/core/domain/primitives"
import { processNextProviderWebhook } from "../src/application/publishing/process-provider-webhooks"
import { PostgresSocialPublishStore } from "../src/infrastructure/postgres/social-publish-store"
import { PostgresSocialReconciliationStore } from "../src/infrastructure/postgres/social-reconciliation-store"
import { PostgresSocialWebhookStore } from "../src/infrastructure/postgres/social-webhook-store"
import { createZernioWebhookHttp, interpretZernioWebhook, resolveZernioWebhook } from "../src/infrastructure/zernio/webhooks"
import { attempt, prepareSchedule, socialDeliveryFixture, unknownResult } from "./social-delivery-fixture"

const secret = "webhook-test-secret"
function signed(raw: string, eventId = "event-1", signature?: string, seconds = Math.floor(Date.now() / 1000)) {
  const digest = createHmac("sha256", secret).update(`${eventId}.${seconds}.${raw}`).digest("base64")
  return new Request("https://app.unda.pro/api/webhooks/zernio", { method: "POST", body: raw,
    headers: { "content-type": "application/json", "webhook-signature": signature ?? `v1,${digest}`,
      "webhook-id": eventId, "webhook-timestamp": String(seconds) } })
}
const payload = (id: string, type = "post.published") => {
  const status = type.includes("failed") ? "failed" : type.includes("scheduled") ? "scheduled" : "published"
  return { id, type, apiVersion: 2, createdAt: "2026-09-09T12:00:30.000Z",
    data: { object: { id: "provider-post", profileId: "provider-profile", status,
      platforms: [{ id: "leg", platform: "facebook", accountId: "provider-account", status,
        publishedAt: "2026-09-09T12:00:30.000Z" }] } } }
}

test("Zernio webhook receipt verifies the raw body and deduplicates durably", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const store = new PostgresSocialWebhookStore(pool)
  const receive = createZernioWebhookHttp({ secret, store, maxBodyBytes: 10_000 })
  const raw = JSON.stringify(payload("event-1"))
  assert.equal((await receive(signed(raw, "event-1"))).status, 204)
  assert.equal((await receive(signed(raw, "event-1"))).status, 204)
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM social_provider_webhook_events")).rows[0].count, 1)
  assert.equal((await receive(signed(raw, "other"))).status, 400)
  assert.equal((await receive(signed(raw, "event-1", undefined, 1))).status, 401)
  assert.equal((await receive(signed(raw, "event-1", undefined, Math.floor(Date.now() / 1000) + 1000))).status, 401)
  assert.equal((await receive(signed(JSON.stringify({ ...payload("test"), test: true }), "test"))).status, 204)
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM social_provider_webhook_events")).rows[0].count, 1)
  const encoded = createZernioWebhookHttp({ secret: "whsec_" + Buffer.from(secret).toString("base64"), store })
  const rotated = signed(raw)
  rotated.headers.set("webhook-signature", "v1,old " + rotated.headers.get("webhook-signature"))
  assert.equal((await encoded(rotated)).status, 204)
  const altered = signed(raw)
  assert.equal((await encoded(new Request(altered, { body: raw + " " }))).status, 400)
  const legacy = new Request("https://app.unda.pro/api/webhooks/zernio", { method: "POST", body: raw,
    headers: { "x-zernio-signature": createHmac("sha256", secret).update(raw).digest("hex") } })
  assert.equal((await encoded(legacy)).status, 401)
  assert.equal((await receive(signed(raw, "event-1", "0".repeat(64)))).status, 400)
  assert.equal((await receive(signed(JSON.stringify({ ...payload("event-1"), createdAt: "2026-09-09T13:00:00Z" }), "event-1"))).status, 409)
  assert.equal((await receive(signed("x".repeat(10_001)))).status, 413)
})

test("async webhook processing tolerates result races and never regresses a terminal reconciliation", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const publishes = new PostgresSocialPublishStore(pool)
  const reconciliations = new PostgresSocialReconciliationStore(pool)
  const inbox = new PostgresSocialWebhookStore(pool)
  const publication = attempt("webhook-attempt")
  await prepareSchedule(pool, publication)
  await publishes.claimAttempt(publication)
  await publishes.transition(publication.id, ["prepared"], "dispatchStarted")
  await publishes.transition(publication.id, ["dispatchStarted"], "responseReceived", { httpStatus: 202, providerPublicationRef: "provider-post" })
  const receive = createZernioWebhookHttp({ secret, store: inbox })
  const raw = JSON.stringify(payload("published-event"))
  assert.equal((await receive(signed(raw, "published-event"))).status, 204)
  // New events use PostgreSQL's clock for next_attempt_at. Keep the test
  // clock after receipt even when the historical provider event is replayed.
  const afterReceipt = async (minimum: number) => {
    const { rows } = await pool.query<{ instant: Date }>("SELECT clock_timestamp() AS instant")
    return new Date(Math.max(minimum, rows[0]!.instant.getTime() + 1)).toISOString()
  }
  let now = await afterReceipt(Date.parse("2026-09-09T12:02:00.000Z"))
  const process = () => processNextProviderWebhook({ inbox, reconciliations,
    interpret: (provider, body) => { assert.equal(provider, "zernio"); return interpretZernioWebhook(body) },
    now: () => createIsoDateTime(now), retryPolicy: { maxAttempts: 3 },
    handleAccount: async () => assert.fail("unexpected account event"), handleAnalytics: async () => assert.fail("unexpected analytics event") })
  assert.equal((await process()).status, "retryScheduled")
  await publishes.recordResult(unknownResult(publication))
  assert.equal((await process()).status, "idle")
  now = new Date(Date.parse(now) + 2_000).toISOString()
  assert.equal((await process()).status, "processed")
  assert.equal((await pool.query("SELECT status FROM social_publish_reconciliations")).rows[0].status, "publicationFound")

  const older = JSON.stringify(payload("scheduled-event", "post.scheduled"))
  assert.equal((await receive(signed(older, "scheduled-event"))).status, 204)
  now = await afterReceipt(Date.parse(now) + 1_000)
  assert.equal((await process()).status, "processed")
  const rows = await pool.query("SELECT status FROM social_publish_reconciliations ORDER BY created_at")
  assert.deepEqual(rows.rows.map((row) => row.status), ["publicationFound"])
})

test("truncated v2 post events refetch the right resource and verify the LinkedIn leg", async () => {
  const event = payload("truncated", "post.platform.published")
  event.data.object.platforms[0]!.platform = "linkedin"
  const truncated = { ...event, dataTruncated: true, data: { legId: "leg", object: { id: "provider-post", type: "post" } } }
  const result = await resolveZernioWebhook(truncated, { async request(call) {
    assert.equal(call.method, "GET")
    assert.equal(call.path, "posts/provider-post")
    return { status: 200, data: event.data.object }
  } })
  assert.ok(result.type === "reconciliation" && result.channel === "linkedin")
  assert.equal(result.outcome.status, "publicationFound")
  assert.throws(() => interpretZernioWebhook({ ...event, data: { ...event.data, legId: "unrelated" } }))
  assert.deepEqual(interpretZernioWebhook({ ...event, type: "account.disconnected", data: { object: { id: "account1" } } }),
    { type: "account", connected: false, providerAccountRef: "account1" })
  assert.deepEqual(interpretZernioWebhook({ ...event, type: "analytics.synced", data: { object: { accountId: "account1" } } }),
    { type: "analytics", providerProfileRef: null })
})

test("externalId recovers a lost response without accepting a different profile's event", async (t) => {
  const { pool } = await socialDeliveryFixture(t)
  const publishes = new PostgresSocialPublishStore(pool)
  const reconciliations = new PostgresSocialReconciliationStore(pool)
  const inbox = new PostgresSocialWebhookStore(pool)
  const publication = attempt("lost-response")
  await prepareSchedule(pool, publication)
  await publishes.claimAttempt(publication)
  const journal = await publishes.transition(publication.id, ["prepared"], "dispatchStarted")
  await publishes.recordResult(unknownResult(publication))
  const receive = createZernioWebhookHttp({ secret, store: inbox })
  const dispatch = async (id: string, profileId: string) => {
    const event = payload(id)
    const data = { object: { ...event.data.object, profileId, externalId: journal.requestId } }
    assert.equal((await receive(signed(JSON.stringify({ ...event, data }), id))).status, 204)
    return processNextProviderWebhook({ inbox, reconciliations, interpret: (_, body) => interpretZernioWebhook(body),
      now: () => createIsoDateTime(new Date(Date.now() + 100).toISOString()), retryPolicy: { maxAttempts: 3 },
      handleAccount: async () => assert.fail("unexpected account event"), handleAnalytics: async () => assert.fail("unexpected analytics event") })
  }
  assert.equal((await dispatch("unrelated", "different-profile")).status, "retryScheduled")
  assert.equal((await pool.query("SELECT * FROM social_publish_reconciliations")).rowCount, 0)
  assert.equal((await dispatch("correct", "provider-profile")).status, "processed")
  assert.equal((await pool.query("SELECT status FROM social_publish_reconciliations")).rows[0].status, "publicationFound")
})
