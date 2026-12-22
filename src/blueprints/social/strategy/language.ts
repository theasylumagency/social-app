import type { ReconSource, SocialStrategyProposal, WeekEvidence } from "./model"

export type LanguageCounts = { ka: number; en: number; other: number; unknown: number }
export type LocationRow = { name: string; value: number }
export type LocationSummary = {
  source: "authorized_api" | "client_screenshot"
  asOf: string
  unit: "count" | "percent"
  countries: LocationRow[]
  cities: LocationRow[]
}
export type FollowerLocations = LocationSummary & {
  channel: "facebook" | "instagram" | "linkedin"
  profileUrl: string
  confirmed: true
}
export type PublicSample = {
  first: string
  last: string
  counts: LanguageCounts & { georgianScript: number; latinScript: number }
}
export type PublicLanguages = { captions: PublicSample | null; comments: PublicSample | null }
export type LanguageEvidence = PublicLanguages & {
  contentLanguage: "ka" | "en"
  followerLocations: LocationSummary | null
  // This describes evidence about language only. A city is not a language.
  audienceEvidence: "unknown" | "commentsOnly"
}

export function socialProfile(href: string | null) {
  if (typeof href !== "string" || !href) return null
  try {
    const url = new URL(href)
    const host = url.hostname.replace(/^(?:www|m)\./, "")
    if (host === "linkedin.com" && url.protocol === "https:" && !url.port && !url.username && !url.password) {
      const path = /^\/((?:company|in)\/[a-z0-9_.-]+)\/?$/i.exec(url.pathname)?.[1]
      return path ? { channel: "linkedin", handle: path.toLowerCase() } : null
    }
    const handle = /^\/([a-z0-9_.-]+)\/?$/i.exec(url.pathname)?.[1]?.toLowerCase()
    if (url.protocol !== "https:" || url.port || url.username || url.password || !handle ||
        !["instagram.com", "facebook.com"].includes(host) ||
        /^(?:p|reel|reels|explore|login|accounts|stories|profile\.php|share|sharer\.php|groups|pages|watch|marketplace|videos|posts|search)$/.test(handle)) return null
    return { channel: host.split(".")[0]!, handle }
  } catch { return null }
}

export function isoDay(value: string): boolean {
  return typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0,10) === value
}

// Top locations are partial. City and country lists overlap. Never add them
// together or divide them by a public follower total to invent a percentage.
function locationRows(rows: LocationRow[], unit: LocationSummary["unit"]): LocationRow[] | null {
  if (!Array.isArray(rows) || rows.length > 100) return null
  const result: LocationRow[] = []
  const seen = new Set<string>()
  let sum = 0
  for (const row of rows) {
    if (!row || typeof row.name !== "string" || !Number.isFinite(row.value) || row.value <= 0) return null
    const name = row.name.normalize("NFC").trim().replace(/ +/gu, " ")
    const key = name.toLowerCase()
    if (!/^[\p{L}][\p{L}\p{M} .()'’,–-]{0,79}$/u.test(name) || seen.has(key)) return null
    seen.add(key)
    sum += row.value
    if (unit === "count" ? !Number.isSafeInteger(sum) || !Number.isSafeInteger(row.value)
      : row.value > 100 || sum > 100 + 1e-8) return null
    result.push({ name, value: row.value })
  }
  return result
}

function locationSummary(sample: LocationSummary): LocationSummary | null {
  if (!sample || (sample.source !== "client_screenshot" && sample.source !== "authorized_api") ||
      !isoDay(sample.asOf) || (sample.unit !== "count" && sample.unit !== "percent")) return null
  const countries = locationRows(sample.countries, sample.unit)
  const cities = locationRows(sample.cities, sample.unit)
  if (!countries || !cities || (!countries.length && !cities.length)) return null
  return { source: sample.source, asOf: sample.asOf, unit: sample.unit, countries, cities }
}

function snapshot(sample: FollowerLocations, today: string): FollowerLocations | null {
  if (!sample || sample.confirmed !== true || !isoDay(today) || sample.asOf > today ||
      typeof sample.profileUrl !== "string" || sample.profileUrl.length > 400) return null
  const summary = locationSummary(sample)
  const profile = socialProfile(sample.profileUrl)
  if (!summary || !profile || profile.channel !== sample.channel) return null
  const profileUrl = "https://" + profile.channel + ".com/" + profile.handle
  return { ...summary, channel: sample.channel, profileUrl, confirmed: true }
}

// The trusted server chooses the intake path. Never accept a client-supplied
// assertion that its data was fetched through an authorized API.
export function intakeLocations(rows: FollowerLocations[] | undefined, today: string,
  origin: LocationSummary["source"] = "client_screenshot"): FollowerLocations[] {
  if (rows === undefined) return []
  const invalid = () => new Error("გადაამოწმეთ ანგარიშის ბმული, თარიღი, თანხმობა და აუდიტორიის მდებარეობის მონაცემები.")
  if (!Array.isArray(rows) || rows.length > 20) throw invalid()
  const seen = new Set<string>()
  return rows.map(row => {
    const data = snapshot(row, today)
    if (!data || data.source !== origin || seen.has(data.profileUrl)) throw invalid()
    seen.add(data.profileUrl)
    return data
  })
}

function locationSnapshot(source: ReconSource, weeks: WeekEvidence[]): LocationSummary | null {
  const account = socialProfile(source.url)
  if ((source.url && account?.channel !== source.channel) || !isoDay(source.capturedAt.slice(0,10))) return null
  // The owner may be the only source of a profile URL. Without a linked
  // profile, one explicitly confirmed account is usable; never combine two.
  let handle = account?.handle
  let latest: LocationSummary | null = null
  let conflict = false
  for (const week of weeks) {
    if (week.availability !== "available" || !Array.isArray(week.followerLocations) ||
        typeof week.reviewedAt !== "string" || !isoDay(week.reviewedAt.slice(0,10))) continue
    for (const row of week.followerLocations) {
      const sample = snapshot(row, week.reviewedAt.slice(0,10))
      if (!sample || sample.channel !== source.channel || sample.asOf > source.capturedAt.slice(0,10)) continue
      const observed = socialProfile(sample.profileUrl)!.handle
      if (account && account.handle !== observed) continue
      if (handle && observed !== handle) return null
      handle = observed
      if (latest && latest.asOf > sample.asOf) continue
      const summary = locationSummary(sample)!
      if (latest && latest.asOf === sample.asOf) {
        if (JSON.stringify(latest) !== JSON.stringify(summary)) conflict = true
        continue
      }
      latest = summary
      conflict = false
    }
  }
  return conflict ? null : latest
}

function observation(samples: PublicLanguages | undefined, contentLanguage: "ka" | "en",
  followerLocations: LocationSummary | null): LanguageEvidence {
  const counts = samples?.comments?.counts
  const hasComments = !!counts && counts.ka + counts.en + counts.other + counts.georgianScript + counts.latinScript > 0
  return { contentLanguage, followerLocations, comments: samples?.comments ?? null, captions: samples?.captions ?? null,
    audienceEvidence: hasComments ? "commentsOnly" : "unknown" }
}

export function languageEvidence(sources: ReconSource[], weeks: WeekEvidence[], contentLanguage: "ka" | "en") {
  return sources.filter(s => ["facebook", "instagram", "linkedin"].includes(s.channel)).map(source => {
    const samples = source.availability === "accessible" && socialProfile(source.url)?.channel === source.channel
      ? source.publicLanguages : undefined
    return { channel: source.channel, ...observation(samples, contentLanguage, locationSnapshot(source, weeks)) }
  })
}

// Old strategies can contain follower-language estimates. Project the
// supported fields explicitly, including for drafts resumed after upgrade.
export function currentProposal(proposal: SocialStrategyProposal | null | undefined): SocialStrategyProposal | null {
  if (!proposal) return null
  return { ...proposal, channels: proposal.channels.map(row => {
    const previous = row.languageEvidence
    if (!previous) return row
    return { ...row, languageEvidence: observation(previous, previous.contentLanguage,
      previous.followerLocations ? locationSummary(previous.followerLocations) : null) }
  }) }
}

export function attachLanguageEvidence(proposal: SocialStrategyProposal, evidence: ReturnType<typeof languageEvidence>): SocialStrategyProposal {
  return { ...proposal, channels: proposal.channels.map(row => {
    const entry = evidence.find(e => e.channel === row.channel)
    if (!entry) return row
    const { channel, ...data } = entry
    return { ...row, channel, languageEvidence: data }
  }) }
}
