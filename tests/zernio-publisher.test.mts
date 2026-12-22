import assert from "node:assert/strict"
import test from "node:test"
import { SOCIAL_CHANNELS } from "../src/blueprints/social/tokens"
import type { SocialContentPublisherInput } from "../src/blueprints/social"
import type { ProviderDeliveryRequest, ProviderDeliveryStore, ProviderRequestState } from "../src/application/publishing/delivery-store"
import { createIsoDateTime } from "../src/core/domain/primitives"
import { ZernioClientError, type createZernioClient } from "../src/infrastructure/zernio/client"
import { createZernioPublisher } from "../src/infrastructure/zernio/publisher"
import { createZernioMediaUploader } from "../src/infrastructure/zernio/media"

const input = { attempt: { id: "attempt", idempotencyKey: "intent", attemptNumber: 1, contentId: "content", draftId: "draft",
  draftVersion: 1, scheduleId: "schedule", scheduleRevision: 0, publishingAccountId: "account", channel: "facebook",
  publishAt: "2026-09-09T11:00:00.000Z", attemptedAt: "2026-09-09T12:00:00.000Z" },
draft: { format: "staticPost", text: "Hello from UNDA" }, contentExecutionSpec: { visualDependency: "supportive" },
publishingAccount: { id: "account", channel: "facebook", providerAccountRef: "provider-account", connected: true } } as unknown as SocialContentPublisherInput

const requestId = "c04d6a5e-f8ae-4d4f-94d7-c945641d3c30"
function setup(response: { status: number; data: unknown; retryAfter?: string; location?: string } | Error,
  channel: ProviderDeliveryRequest["channel"] = "facebook", nativeAccountRef = "native-page", memberDefault = true, images = 0) {
  let request: ProviderDeliveryRequest = { attemptId: input.attempt.id, providerBindingId: "binding", provider: "zernio",
    requestId, nativeAccountRef, requestFingerprint: "a".repeat(64), state: "prepared",
    dispatchStartedAt: null, providerPublicationRef: null, duplicatePublicationRef: null, providerProfileRef: "profile",
    providerAccountRef: "provider-account", publishingAccountId: "account", channel, bindingStatus: "active",
    connectionStatus: "connected", canPublish: true, profileStatus: "active" }
  const transitions: ProviderRequestState[] = []
  const journal: ProviderDeliveryStore = { async loadRequest() { return request }, async transition(_id, _expected, state, details) {
    transitions.push(state)
    request = { ...request, state, dispatchStartedAt: state === "dispatchStarted" ? "2026-09-09T12:00:00.000Z" : request.dispatchStartedAt,
      providerPublicationRef: details?.providerPublicationRef ?? request.providerPublicationRef,
      duplicatePublicationRef: details?.duplicatePublicationRef ?? request.duplicatePublicationRef }; return request
  }, async recordMedia() {}, async listMedia() { return [] } }
  const calls: Parameters<ReturnType<typeof createZernioClient>["request"]>[0][] = []
  const client = { async request(request: Parameters<ReturnType<typeof createZernioClient>["request"]>[0]) {
    calls.push(request)
    if (request.path === "accounts/provider-account") return { status: 200, data: { id: "provider-account", profileId: "profile",
      platform: "linkedin", isActive: true, isEnabled: true, platformStatus: "active", status: "connected",
      needsReconnection: false, platformUserId: "user1" } }
    if (request.path === "accounts/provider-account/destinations") return { status: 200, data: {
      data: [{ id: "personal", kind: "member", isDefault: memberDefault }, { id: "123", kind: "organization", isDefault: !memberDefault }],
      pagination: { hasMore: false, nextCursor: null } } }
    if (response instanceof Error) throw response
    return response
  } } as ReturnType<typeof createZernioClient>
  const media: ReturnType<typeof createZernioMediaUploader> = { async upload(asset) {
    return { sourceAssetId: asset.sourceAssetId, contentSha256: "b".repeat(64), mediaType: "image",
      providerPublicUrl: "https://media.zernio.com/asset.png", expiresAt: "2030-01-01T00:00:00Z" }
  } }
  const publisher = createZernioPublisher({ client, journal, assets: { async load() {
    return Array.from({ length: images }, (_, i) => ({ sourceAssetId: String(i), filename: "story.png",
      contentType: "image/png" as const, bytes: new Uint8Array([1]) }))
  } }, media,
    now: () => createIsoDateTime("2026-09-09T12:00:30.000Z") })
  return { publisher, calls, transitions, journal }
}

const post = (platform = "facebook", status = "publishing", accountId = "provider-account") => ({
  id: "post-1", profileId: "profile", externalId: requestId, status,
  platforms: [{ platform, accountId, status: status === "published" ? "published" : "pending",
    publishedAt: status === "published" ? "2026-09-09T12:00:01.000Z" : null }],
})

test("v2 publishes with the durable request UUID and records a pending 202 for the reconciler", async () => {
  const fixture = setup({ status: 202, location: "/v2/jobs/job_post_post-1", data: post() })
  assert.deepEqual(await fixture.publisher(input), { status: "unknownOutcome", errorCode: "providerAcceptedPending" })
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0]?.requestId, requestId)
  assert.equal(fixture.calls[0]?.idempotencyKey, requestId)
  assert.deepEqual(fixture.calls[0]?.body, { content: "Hello from UNDA", platforms: [
    { platform: "facebook", accountId: "provider-account", platformOptions: { pageId: "native-page" } }],
    publishNow: true, externalId: requestId })
  assert.equal((await fixture.journal.loadRequest(input.attempt.id))?.providerPublicationRef, "post-1")
  assert.deepEqual(await fixture.publisher(input), { status: "unknownOutcome", errorCode: "providerDuplicatePossible" })
  assert.equal(fixture.calls.length, 1)
  assert.deepEqual(fixture.transitions, ["preparingMedia", "readyToDispatch", "dispatchStarted", "responseReceived"])
})

test("v2 never treats a 202 as published and uses provider leg timestamps on confirmed delivery", async () => {
  assert.deepEqual(await setup({ status: 202, data: post("facebook", "published") }).publisher(input),
    { status: "unknownOutcome", errorCode: "providerAcceptedPending" })
  assert.deepEqual(await setup({ status: 201, data: post("facebook", "published") }).publisher(input),
    { status: "published", providerPublicationRef: "post-1", publishedAt: "2026-09-09T12:00:01.000Z" })
})

test("LinkedIn organization publishing explicitly binds the URN, member posts verify the default before sending", async () => {
  const member = { ...input, publishingAccount: { ...input.publishingAccount, channel: SOCIAL_CHANNELS.linkedin },
    attempt: { ...input.attempt, channel: SOCIAL_CHANNELS.linkedin } }
  const response = { status: 202, data: post("linkedin") }
  const org = setup(response, "linkedin", "urn:li:organization:123")
  assert.equal((await org.publisher(member)).status, "unknownOutcome")
  assert.deepEqual(org.calls[0]?.body, { content: "Hello from UNDA", publishNow: true, externalId: requestId,
    platforms: [{ platform: "linkedin", accountId: "provider-account", platformOptions: { organizationUrn: "urn:li:organization:123" } }] })
  const person = setup(response, "linkedin", "urn:li:person:user1")
  await person.publisher(member)
  assert.deepEqual(person.calls.map(c => c.path), ["accounts/provider-account", "accounts/provider-account/destinations", "posts"])
  const switched = setup(response, "linkedin", "urn:li:person:user1", false)
  assert.equal((await switched.publisher(member)).status, "permanentFailure")
  assert.ok(switched.calls.every(c => c.method === "GET"))
  const wrong = setup(response, "linkedin", "urn:li:person:user2")
  assert.equal((await wrong.publisher(member)).status, "permanentFailure")
  assert.ok(wrong.calls.every(c => c.method === "GET"))
})

test("Zernio publisher maps accepted, duplicate, throttled, and ambiguous outcomes safely", async (t) => {
  const cases = [
    [{ status: 201, data: post() }, { status: "unknownOutcome", errorCode: "providerAcceptedPending" }],
    [{ status: 202, data: post("facebook", "publishing", "unrelated") }, { status: "unknownOutcome", errorCode: "providerProtocolError" }],
    [{ status: 202, data: post(), location: "https://wrong.example/jobs" }, { status: "unknownOutcome", errorCode: "providerProtocolError" }],
    [{ status: 409, data: { error: { code: "duplicate_content" } } }, { status: "unknownOutcome", errorCode: "providerDuplicatePossible" }],
    [{ status: 409, data: { error: { code: "idempotency_conflict", retryable: true } } }, { status: "unknownOutcome", errorCode: "providerDuplicatePossible" }],
    [{ status: 422, data: { error: { code: "account_restricted" } } }, { status: "permanentFailure", errorCode: "providerAuthenticationFailed" }],
    [{ status: 429, data: { error: { code: "rate_limited", retryable: true } }, retryAfter: "60" }, { status: "retryableFailure", errorCode: "providerRateLimited" }],
    [{ status: 429, data: { error: { code: "rate_limited", retryable: false } } }, { status: "permanentFailure", errorCode: "providerRejectedContent" }],
    [new ZernioClientError("timeout"), { status: "unknownOutcome", errorCode: "providerResponseMissing" }],
    [{ status: 207, data: { post: { _id: "post-1" } } }, { status: "unknownOutcome", errorCode: "providerProtocolError" }],
  ] as const
  for (const [response, expected] of cases) await t.test(expected.errorCode, async () => {
    const fixture = setup(response)
    const outcome = await fixture.publisher(input)
    assert.equal(outcome.status, expected.status); assert.equal("errorCode" in outcome ? outcome.errorCode : null, expected.errorCode)
    if (expected.errorCode === "providerRateLimited") assert.ok("retryAfter" in outcome)
    if (expected.errorCode === "providerProtocolError") assert.equal((await fixture.journal.loadRequest(input.attempt.id))?.providerPublicationRef, null)
    assert.equal(fixture.calls.length, 1)
  })
})

test("v2 presigned uploads complete before the public URL can be used", async () => {
  const url = "https://media.zernio.com/image-1.png"
  const events: string[] = []
  let mismatch = false
  const client: ReturnType<typeof createZernioClient> = { async request(call) {
    events.push(call.path)
    if (call.path === "media/uploads") {
      assert.equal(call.idempotencyKey, "media-request-0")
      return { status: 201, data: { id: "upload-1", uploadUrl: "https://storage.example/put", url, expiresIn: 900 } }
    }
    assert.equal(call.method, "POST")
    return { status: 200, data: { id: mismatch ? "wrong" : "upload-1", status: "completed", url } }
  } }
  const media = createZernioMediaUploader(client, { fetch: async (_url, options) => {
    assert.equal(options?.method, "PUT")
    const headers = new Headers(options?.headers)
    assert.equal(headers.get("Content-Type"), "image/png")
    assert.equal(headers.has("Authorization"), false)
    events.push("PUT")
    return new Response(null, { status: 200 })
  } })
  const asset = { filename: "hello.png", sourceAssetId: "source", contentType: "image/png" as const, bytes: new Uint8Array([1, 2, 3]) }
  assert.equal((await media.upload(asset, "media-request-0")).providerPublicUrl, url)
  assert.deepEqual(events, ["media/uploads", "PUT", "media/uploads/upload-1/complete"])
  mismatch = true
  await assert.rejects(media.upload(asset, "media-request-0"))
})

test("binding mismatch never calls Zernio", async () => {
  const fixture = setup({ status: 201, data: {} })
  const wrong = { ...input, publishingAccount: { ...input.publishingAccount, providerAccountRef: "other" } }
  assert.deepEqual(await fixture.publisher(wrong), { status: "permanentFailure", errorCode: "providerProtocolError" })
  assert.equal(fixture.calls.length, 0)
})

test("Facebook and Instagram Stories include one media item and never drop extra frames", async () => {
  for (const channel of ["facebook", "instagram"] as const) {
    const story = (frames: number): SocialContentPublisherInput => ({ ...input, publishingAccount: { ...input.publishingAccount, channel: SOCIAL_CHANNELS[channel] },
      attempt: { ...input.attempt, channel: SOCIAL_CHANNELS[channel] },
      draft: { ...input.draft, format: "story", frames: Array.from({ length: frames }, (_, order) => ({ order, body: "Story" })) } })
    const response = { status: 202, data: post(channel) }
    const single = setup(response, channel, "native", true, 1)
    assert.deepEqual(await single.publisher(story(1)), { status: "unknownOutcome", errorCode: "providerAcceptedPending" })
    assert.deepEqual(single.calls[0]?.body, { publishNow: true, externalId: requestId,
      mediaItems: [{ type: "image", url: "https://media.zernio.com/asset.png" }], platforms: [{ platform: channel,
        accountId: "provider-account", platformOptions: { ...(channel === "facebook" ? { pageId: "native" } : {}), contentType: "story" } }] })
    const multi = setup(response, channel, "native", true, 2)
    assert.deepEqual(await multi.publisher(story(2)), { status: "permanentFailure", errorCode: "mediaManifestIncomplete" })
    assert.equal(multi.calls.length, 0)
  }
})
