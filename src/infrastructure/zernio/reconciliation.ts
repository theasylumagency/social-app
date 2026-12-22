import type { SocialContentPublishReconciler } from "../../application/publishing/run-publish-reconciliation"
import type { createZernioClient } from "./client"
import { matchesPost, object, postOutcome, readPost, reference } from "./post-response"

const invalid = { status: "inconclusive", reasonCode: "providerProtocolError" } as const
const missing = { status: "inconclusive", reasonCode: "providerPublicationNotFound" } as const

/** Read-only. A timeout, a missing post and a queued job never authorize another send. */
export function createZernioReconciler(client: ReturnType<typeof createZernioClient>): SocialContentPublishReconciler {
  return async ({ request }) => {
    const id = request.providerPublicationRef
    if (id) {
      if (!reference(id)) return invalid
      // The v2 publish job is derived from the durable post id. Never follow a provider URL.
      const jobId = `job_post_${id}`
      const response = await client.request({ method: "GET", path: `jobs/${jobId}`, acceptedStatuses: [404] })
      if (response.status !== 404) {
        const job = object(response.data)
        if (!job || job.type !== "post_publish" || job.id !== jobId) return invalid
        if (job.status === "running" || job.status === "queued") return { status: "inconclusive", reasonCode: "providerAcceptedPending" }
        if (job.status !== "succeeded" && job.status !== "failed") return invalid
        if (job.result != null && object(job.result)?.postId !== id) return invalid
      }
      // Even a terminal job does not identify the account and publish instant. Inspect the leg.
      const result = await client.request({ method: "GET", path: `posts/${id}`, acceptedStatuses: [404] })
      if (result.status === 404) return missing
      const post = readPost(result.data)
      return post && post.id === id && matchesPost(post, request) ? postOutcome(post) : invalid
    }

    // A dropped POST response leaves no id. Query only our durable externalId, never
    // infer success from another post with the same text (including duplicate_content).
    let cursor: string | undefined
    const seen = new Set<string>()
    let found: ReturnType<typeof readPost> = null
    do {
      const response = await client.request({ method: "GET", path: "posts", query: {
        accountId: request.providerAccountRef, externalId: request.requestId, limit: "2",
        ...(cursor ? { cursor } : {}),
      } })
      const page = object(response.data)
      const pagination = object(page?.pagination)
      if (!Array.isArray(page?.data) || typeof pagination?.hasMore !== "boolean") return invalid
      for (const row of page.data) {
        const post = readPost(row)
        if (!post || post.requestId !== request.requestId || !matchesPost(post, request)) return invalid
        if (found) return { status: "inconclusive", reasonCode: "providerDuplicatePossible" }
        found = post
      }
      if (!pagination.hasMore) break
      const next = pagination.nextCursor
      if (typeof next !== "string" || !next || seen.has(next) || seen.size >= 9) return invalid
      cursor = next
      seen.add(next)
    } while (cursor)
    return found ? postOutcome(found) : { status: "inconclusive", reasonCode: "providerRequestNotLocated" }
  }
}
