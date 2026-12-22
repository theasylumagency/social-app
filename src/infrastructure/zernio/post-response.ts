import type { SocialContentPublishReconciliationOutcome } from "../../blueprints/social"
import type { ProviderDeliveryRequest } from "../../application/publishing/delivery-store"
import { createIsoDateTime, isIsoDateTime } from "../../core/domain"

export const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null
export const reference = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/u.test(value) ? value : null

// Every UNDA attempt sends one destination. A roll-up alone cannot prove delivery.
export function readPost(value: unknown) {
  const post = object(value)
  const id = reference(post?.id)
  const leg = Array.isArray(post?.platforms) && post.platforms.length === 1 ? object(post.platforms[0]) : null
  const channel = leg?.platform
  const account = reference(leg?.accountId)
  if (!post || !id || !leg || !account || (channel !== "facebook" && channel !== "instagram" && channel !== "linkedin")) return null
  if (post.profileId != null && leg.profileId != null && post.profileId !== leg.profileId) return null
  return { id, channel, account, profile: leg.profileId ?? post.profileId, requestId: post.externalId,
    attempt: object(post.metadata)?.undaAttemptId, leg, status: post.status } as const
}

export type SinglePost = NonNullable<ReturnType<typeof readPost>>

export function matchesPost(post: SinglePost, request: ProviderDeliveryRequest) {
  return post.channel === request.channel && post.account === request.providerAccountRef
    && (post.profile == null || post.profile === request.providerProfileRef)
    && (post.requestId == null || post.requestId === request.requestId)
    && (post.attempt == null || post.attempt === request.attemptId)
}

export function postOutcome(post: SinglePost): SocialContentPublishReconciliationOutcome {
  if (post.status === "published" && post.leg.status === "published") {
    const at = post.leg.publishedAt
    if (typeof at !== "string" || !isIsoDateTime(at)) return { status: "inconclusive", reasonCode: "providerProtocolError" }
    return { status: "publicationFound", providerPublicationRef: post.id, publishedAt: createIsoDateTime(at) }
  }
  if ((post.status === "failed" || post.status === "cancelled") && (post.leg.status === "failed" || post.leg.status === "cancelled")) {
    return { status: "publicationFailed", failureType: "permanent", reasonCode: "providerRejectedContent" }
  }
  return { status: "inconclusive", reasonCode: "providerAcceptedPending" }
}
