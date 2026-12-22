import { SOCIAL_METRIC_NAMES, type AnalyticsProfile, type NormalizedSocialAnalytics,
  type SocialAnalyticsSource, SocialAnalyticsCursorExpiredError } from "../../application/analytics/social-analytics-store"
import type { createZernioClient } from "./client"

type Row = Record<string, unknown>
type Client = ReturnType<typeof createZernioClient>
const path = "metrics/posts"
function object(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Zernio analytics response")
  return value as Row
}
function ref(value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.:-]{1,300}$/u.test(value)) throw new Error("Invalid Zernio analytics reference")
  return value
}
function instant(value: unknown) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error("Invalid Zernio analytics timestamp")
  return new Date(value).toISOString()
}
function safeUrl(value: unknown) {
  if (value === null || value === undefined) return null
  if (typeof value !== "string" || value.length > 4000) throw new Error("Invalid analytics publication URL")
  const url = new URL(value)
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid analytics publication URL")
  return url.href
}
function metric(value: unknown, integer = true): number | null {
  if (value === null || value === undefined) return null
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || (integer && !Number.isSafeInteger(value))) throw new Error("Invalid analytics metric")
  return value
}
function supported(row: Row) {
  return row.platform === "facebook" || row.platform === "instagram" || row.platform === "linkedin"
}

function normalize(profile: AnalyticsProfile, row: Row, observedAt: string): NormalizedSocialAnalytics {
  const channel = row.platform
  if (row.profileId !== profile.providerProfileRef || (channel !== "facebook" && channel !== "instagram" && channel !== "linkedin")) {
    throw new Error("Analytics outside profile")
  }
  const analytics = object(row.metrics)
  const values = Object.fromEntries(SOCIAL_METRIC_NAMES.map((name) => [name, metric(analytics[name])])) as Record<typeof SOCIAL_METRIC_NAMES[number], number | null>
  const metrics = { ...values, engagementRate: metric(analytics.engagementRate, false) }
  const availability = Object.fromEntries(Object.entries(metrics).map(([key, value]) => [key, value !== null])) as NormalizedSocialAnalytics["availability"]
  const rawMetrics = Object.fromEntries(Object.entries(metrics).filter((pair): pair is [string, number] => pair[1] !== null))
  return { provider: profile.provider, providerProfileRef: profile.providerProfileRef, providerAccountRef: ref(row.accountId),
    channel, providerPublicationRef: ref(row.postId),
    nativePublicationRef: row.platformPostId == null ? null : ref(row.platformPostId),
    publicationUrl: safeUrl(row.platformPostUrl), providerUpdatedAt: instant(row.lastSyncedAt), observedAt,
    metrics, availability, rawMetrics }
}

function page(input: unknown, feed = false) {
  const data = object(input), { nextCursor, hasMore } = object(data.pagination), meta = object(data.meta)
  if (!Array.isArray(data.data) || data.data.length > 100 || typeof hasMore !== "boolean"
      || (nextCursor === null && (feed || hasMore))
      || (nextCursor !== null && (typeof nextCursor !== "string" || !nextCursor || nextCursor.length > (feed ? 600 : 8000)))
      || meta.entity !== "posts" || meta.stale === true) throw new Error("Incomplete analytics page")
  return { rows: data.data.map(object), nextCursor, hasMore, missing: meta.missingIds }
}

// changedSince gives an externalPostId (the synchronized copy), not the postId
// used by our publication journal. Resolve each unique external id once per page
// while retaining the feed's own measurements and timestamps for every sync.
async function resolveChanges(client: Client, profile: AnalyticsProfile, rows: Row[], observedAt: string) {
  const changes = rows.filter(row => row.deleted !== true && supported(row))
  if (!changes.length) return []
  const ids = new Set(changes.map(row => {
    if (row.profileId !== profile.providerProfileRef) throw new Error("Analytics change outside profile")
    return ref(row.externalPostId)
  }))
  const { data } = await client.request({ method: "GET", path, query: { postId: [...ids].join(",") } })
  const details = page(data)
  if (details.hasMore) throw new Error("Incomplete analytics lookup")
  const posts = new Map<string, Row>()
  for (const row of details.rows) {
    const id = ref(row.externalPostId)
    if (!ids.has(id) || posts.has(id) || (row.profileId !== profile.providerProfileRef && !(row.profileId === null && row.postId === null))) {
      throw new Error("Unexpected analytics lookup")
    }
    posts.set(id, row)
  }
  const missing = details.missing
  return changes.flatMap(change => {
    const id = ref(change.externalPostId), post = posts.get(id)
    if (!post && Array.isArray(missing) && missing.includes(id)) return []
    if (!post || post.accountId !== change.accountId || post.platform !== change.platform || post.platformPostId !== change.platformPostId) {
      throw new Error("Analytics publication mismatch")
    }
    if (post.postId === null) return [] // External posts have no UNDA publication.
    return [normalize(profile, { ...post, metrics: change.metrics, lastSyncedAt: change.syncedAt }, observedAt)]
  })
}

export function createZernioAnalyticsSource(client: Client, now = () => new Date().toISOString()): SocialAnalyticsSource {
  return {
    async bootstrap(profile, cursor) {
      const { data } = await client.request({ method: "GET", path, query: { profileId: ref(profile.providerProfileRef),
        origin: "zernio", syncStatus: "synced", sort: "published-asc", limit: "100", ...(cursor ? { cursor } : {}) } })
      const { rows, nextCursor, hasMore } = page(data)
      const observedAt = now()
      const observations = rows.filter(row => supported(row) && row.postId !== null && row.syncStatus === "synced")
        .map(row => normalize(profile, row, observedAt))
      return { observations, nextCursor, hasMore }
    },
    async delta(profile, cursor) {
      const { status, data } = await client.request({ method: "GET", path, query: { profileId: ref(profile.providerProfileRef),
        changedSince: cursor ?? "now", limit: "100" }, acceptedStatuses: [400] })
      if (status === 400) {
        const error = object(object(data).error)
        if (cursor && error.code === "invalid_field_value" && error.details && object(error.details).reason === "cursor_expired") {
          throw new SocialAnalyticsCursorExpiredError()
        }
        throw new Error("Invalid analytics query")
      }
      const { rows, nextCursor, hasMore } = page(data, true)
      if (cursor === null && rows.length) throw new Error("Unexpected analytics watermark rows")
      return { observations: await resolveChanges(client, profile, rows, now()), nextCursor, hasMore }
    },
  }
}
