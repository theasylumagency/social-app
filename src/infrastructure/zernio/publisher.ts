import type { SocialContentPublishProviderOutcome, SocialContentPublisher, SocialContentPublisherInput } from "../../blueprints/social"
import { createIsoDateTime, type IsoDateTime } from "../../core/domain"
import type { ProviderDeliveryStore, PublicationAssetSource, ProviderMediaUpload } from "../../application/publishing/delivery-store"
import { ZernioClientError, type createZernioClient } from "./client"
import type { createZernioMediaUploader } from "./media"
import { verifyLinkedInMember } from "./accounts"
import { matchesPost, object, postOutcome, readPost } from "./post-response"

const copy = (input: SocialContentPublisherInput) => input.draft.format === "staticPost" ? input.draft.text
  : input.draft.format === "carousel" || input.draft.format === "reel" ? input.draft.caption ?? "" : ""
function retryAfter(header: string | undefined): IsoDateTime | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  const instant = Number.isFinite(seconds) && seconds >= 0 ? Date.now() + seconds * 1000 : Date.parse(header)
  return Number.isFinite(instant) && instant > Date.now() ? createIsoDateTime(new Date(instant).toISOString()) : undefined
}
function mediaRequirement(input: SocialContentPublisherInput, assets: readonly { contentType: string }[]) {
  if (input.publishingAccount.channel === "instagram" && !assets.length) return "mediaManifestIncomplete"
  if (input.draft.format === "reel") return assets.length === 1 && assets[0]!.contentType.startsWith("video/") ? null : "mediaManifestIncomplete"
  // A Story accepts one media item. Refuse old multi-frame plans instead of silently dropping frames.
  if (input.draft.format === "story") return assets.length === 1 && input.draft.frames.length === 1 ? null : "mediaManifestIncomplete"
  if (input.draft.format === "carousel") return assets.length === input.draft.frames.length ? null : "mediaManifestIncomplete"
  return input.contentExecutionSpec.visualDependency === "essential" && assets.length < 1 ? "mediaManifestIncomplete" : null
}

/** Immediate-only adapter at the existing SocialContentPublisher boundary. */
export function createZernioPublisher(deps: { client: ReturnType<typeof createZernioClient>; journal: ProviderDeliveryStore;
  beforeDispatch?: (attempt: SocialContentPublisherInput["attempt"]) => Promise<string | null>
  assets: PublicationAssetSource; media: ReturnType<typeof createZernioMediaUploader>; now?: () => IsoDateTime }): SocialContentPublisher {
  const now = deps.now ?? (() => createIsoDateTime(new Date().toISOString()))
  return async (input): Promise<SocialContentPublishProviderOutcome> => {
    const request = await deps.journal.loadRequest(input.attempt.id)
    if (!request || request.provider !== "zernio" || request.publishingAccountId !== input.publishingAccount.id
      || request.providerAccountRef !== input.publishingAccount.providerAccountRef || request.channel !== input.publishingAccount.channel) {
      return { status: "permanentFailure", errorCode: "providerProtocolError" }
    }
    // An existing dispatch (including one started before migration) can only be reconciled.
    if (request.dispatchStartedAt !== null || request.state === "dispatchStarted" || request.state === "responseReceived") {
      return { status: "unknownOutcome", errorCode: "providerDuplicatePossible" }
    }
    if (request.bindingStatus !== "active") {
      return { status: "retryableFailure", errorCode: "providerUnavailableBeforeDispatch" }
    }
    if (request.connectionStatus === "disconnected") return { status: "permanentFailure", errorCode: "publishingAccountDisconnected" }
    if (request.profileStatus !== "active" || request.connectionStatus === "error" || !request.canPublish) {
      return { status: "permanentFailure", errorCode: "providerAuthenticationFailed" }
    }
    const platformOptions: Record<string, string> = {}
    if (request.channel === "linkedin") {
      // Organization posts must not follow a later change to the account's default.
      if (request.nativeAccountRef?.startsWith("urn:li:organization:")) platformOptions.organizationUrn = request.nativeAccountRef
      else if (!request.nativeAccountRef?.startsWith("urn:li:person:")) return { status: "permanentFailure", errorCode: "providerAuthenticationFailed" }
      if (input.draft.format === "story" || input.draft.format === "reel") return { status: "permanentFailure", errorCode: "providerRejectedContent" }
    }
    if (request.channel === "facebook") {
      if (!request.nativeAccountRef) return { status: "permanentFailure", errorCode: "providerAuthenticationFailed" }
      platformOptions.pageId = request.nativeAccountRef
      if (input.draft.format === "reel") platformOptions.contentType = "reel"
    }
    if (input.draft.format === "story") platformOptions.contentType = "story"
    await deps.journal.transition(input.attempt.id, ["prepared"], "preparingMedia")
    let assets
    try { assets = await deps.assets.load(input.attempt) }
    catch { return { status: "retryableFailure", errorCode: "mediaUploadFailed" } }
    const requirement = mediaRequirement(input, assets)
    if (requirement) return { status: "permanentFailure", errorCode: requirement }
    const uploads: ProviderMediaUpload[] = []
    const oldUploads = await deps.journal.listMedia(input.attempt.id)
    try {
      for (const [ordinal, asset] of assets.entries()) {
        const old = oldUploads.find((item) => item.ordinal === ordinal)
        const uploaded = old && new Date(old.expiresAt).getTime() > Date.now() + 60_000 ? old : await deps.media.upload(asset, `media-${request.requestId}-${ordinal}`)
        const record = { ...uploaded, attemptId: input.attempt.id, ordinal }
        if (!old) await deps.journal.recordMedia(record)
        uploads.push(record)
      }
    } catch {
      return { status: "retryableFailure", errorCode: "mediaUploadFailed" }
    }
    await deps.journal.transition(input.attempt.id, ["preparingMedia"], "readyToDispatch")
    const body = {
      ...(copy(input) ? { content: copy(input) } : {}),
      ...(uploads.length ? { mediaItems: uploads.map((item) => ({ type: item.mediaType, url: item.providerPublicUrl })) } : {}),
      platforms: [{ platform: request.channel, accountId: request.providerAccountRef,
        ...(Object.keys(platformOptions).length ? { platformOptions } : {}) }],
      publishNow: true,
      externalId: request.requestId,
    }
    if (request.channel === "linkedin" && request.nativeAccountRef?.startsWith("urn:li:person:")) {
      // v2 has no member override. A member post is safe only while that member is the default.
      try { await verifyLinkedInMember(deps.client, request.providerProfileRef, request.providerAccountRef, request.nativeAccountRef) }
      catch (error) {
        if (error instanceof ZernioClientError && (error.status === null || error.status >= 500 || error.status === 429)) {
          return { status: "retryableFailure", errorCode: "providerUnavailableBeforeDispatch" }
        }
        return { status: "permanentFailure", errorCode: "providerAuthenticationFailed" }
      }
    }
    if (deps.beforeDispatch) {
      try {
        const hold = await deps.beforeDispatch(input.attempt)
        if (hold) return { status: "retryableFailure", errorCode: "calendarReviewRequired", message: hold }
      } catch {
        return { status: "retryableFailure", errorCode: "calendarReviewUnavailable",
          retryAfter: createIsoDateTime(new Date(Date.parse(now()) + 300_000).toISOString()) }
      }
    }
    await deps.journal.transition(input.attempt.id, ["readyToDispatch"], "dispatchStarted")
    try {
      const response = await deps.client.request({ method: "POST", path: "posts", body, requestId: request.requestId,
        idempotencyKey: request.requestId,
        acceptedStatuses: [400, 401, 402, 403, 404, 409, 412, 413, 422, 429, 500, 502, 503, 504] })
      const httpStatus = response.status
      const error = object(object(response.data)?.error)
      const errorCode = error?.code
      const finish = async (outcome: SocialContentPublishProviderOutcome, providerPublicationRef?: string) => {
        await deps.journal.transition(input.attempt.id, ["dispatchStarted"], "responseReceived", { httpStatus,
          ...(providerPublicationRef ? { providerPublicationRef } : {}),
          ...(outcome.status !== "published" ? { errorCode: outcome.errorCode } : {}) })
        return outcome
      }
      if ((httpStatus === 409 && (!errorCode || errorCode === "idempotency_conflict" || errorCode === "duplicate_content"))
        || (httpStatus === 422 && errorCode === "idempotency_key_reused")) {
        return finish({ status: "unknownOutcome", errorCode: "providerDuplicatePossible" })
      }
      if (httpStatus === 429 && error?.retryable === true) {
        const retry = retryAfter(response.retryAfter)
        return finish({ status: "retryableFailure", errorCode: "providerRateLimited", ...(retry ? { retryAfter: retry } : {}) })
      }
      if (httpStatus >= 400 && httpStatus < 500) {
        const denied = [401, 403, 412].includes(httpStatus) || errorCode === "account_reconnect_required" || errorCode === "account_restricted"
        return finish({ status: "permanentFailure", errorCode: denied ? "providerAuthenticationFailed" : "providerRejectedContent" })
      }
      if (httpStatus >= 500) return finish({ status: "unknownOutcome", errorCode: "providerResponseMissing" })

      // v2 returns the post itself with 202, plus the publish job in Location.
      // The durable id allows the reconciliation worker to resume after a crash.
      const post = readPost(response.data)
      if ((httpStatus !== 201 && httpStatus !== 202) || !post || !matchesPost(post, request)) {
        return finish({ status: "unknownOutcome", errorCode: "providerProtocolError" })
      }
      if (httpStatus === 202) {
        const jobPath = `/v2/jobs/job_post_${post.id}`
        if (response.location && response.location !== jobPath && response.location !== `https://api.zernio.com${jobPath}`) {
          return finish({ status: "unknownOutcome", errorCode: "providerProtocolError" })
        }
        return finish({ status: "unknownOutcome", errorCode: "providerAcceptedPending" }, post.id)
      }
      const outcome = postOutcome(post)
      if (outcome.status === "publicationFound") return finish({ status: "published", providerPublicationRef: post.id, publishedAt: outcome.publishedAt }, post.id)
      if (outcome.status === "publicationFailed") return finish({ status: "permanentFailure", errorCode: "providerRejectedContent" }, post.id)
      return finish({ status: "unknownOutcome", errorCode: "providerAcceptedPending" }, post.id)
    } catch (error) {
      const code = error instanceof ZernioClientError && error.code === "invalidResponse" ? "providerProtocolError" : "providerResponseMissing"
      await deps.journal.transition(input.attempt.id, ["dispatchStarted"], "responseReceived", { httpStatus: error instanceof ZernioClientError ? error.status : null, errorCode: code })
      return { status: "unknownOutcome", errorCode: code }
    }
  }
}
