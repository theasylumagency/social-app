import { SocialAnalyticsCursorExpiredError, type AnalyticsProfile, type SocialAnalyticsSource, type SocialAnalyticsStore } from "./social-analytics-store"

async function ingestProfile(profile: AnalyticsProfile, source: SocialAnalyticsSource, store: SocialAnalyticsStore, mayReset = true): Promise<number> {
  const state = await store.readCursor(profile)
  let observations = 0
  let cursor = state?.cursor ?? null
  if (!state?.bootstrapped || !cursor) {
    // Capture a watermark before paging the baseline. Otherwise a sync between
    // two list requests can be lost. List cursors never enter the change feed.
    const start = await source.delta(profile, null)
    if (!start.nextCursor || start.hasMore || start.observations.length) throw new Error("Invalid analytics watermark")
    let position: string | null = null
    for (let page = 1; page <= 100; page++) {
      const baseline = await source.bootstrap(profile, position)
      if (baseline.hasMore && (!baseline.nextCursor || baseline.nextCursor === position)) throw new Error("Analytics list did not advance")
      observations += await store.commit(profile, baseline.observations, baseline.hasMore ? null : start.nextCursor,
        { expectedCursor: cursor, markBootstrapped: !baseline.hasMore, skipUntracked: true })
      if (!baseline.hasMore) break
      if (page === 100) throw new Error("Analytics bootstrap page limit exceeded")
      position = baseline.nextCursor
    }
    cursor = start.nextCursor
  }
  try {
    for (let page = 1; page <= 100; page++) {
      const delta = await source.delta(profile, cursor)
      if (!delta.nextCursor || (delta.hasMore && delta.nextCursor === cursor)) throw new Error("Analytics cursor did not advance")
      // V2 returns a durable watermark even on empty pages and pages containing
      // only posts published outside UNDA. Save it with the matching snapshots.
      observations += await store.commit(profile, delta.observations, delta.nextCursor, { expectedCursor: cursor, skipUntracked: true })
      cursor = delta.nextCursor
      if (!delta.hasMore) break
      if (page === 100) throw new Error("Analytics delta page limit exceeded")
    }
  } catch (error) {
    if (mayReset && error instanceof SocialAnalyticsCursorExpiredError) {
      const reset = await store.resetCursor(profile, cursor)
      if (!reset) return observations
      return observations + await ingestProfile(profile, source, store, false)
    }
    throw error
  }
  return observations
}

export async function ingestSocialAnalytics(deps: { readonly provider: string; readonly source: SocialAnalyticsSource; readonly store: SocialAnalyticsStore }) {
  const profiles = await deps.store.listProfiles(deps.provider)
  const results = []
  for (const profile of profiles) {
    try { results.push({ profile, status: "fulfilled" as const, observations: await ingestProfile(profile, deps.source, deps.store) }) }
    catch (error) { results.push({ profile, status: "rejected" as const, error: error instanceof Error ? error.name : "unknown" }) }
  }
  return results
}
