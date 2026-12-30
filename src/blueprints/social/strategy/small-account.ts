import type { LanguageEvidence } from "./language"
import type { SocialStrategyProposal, WeekEvidence } from "./model"

const channels = ["instagram", "facebook", "linkedin"] as const
const sources = ["directMessage", "comment", "collaboration", "event", "privateLink", "unknown"] as const
const topics = ["price", "size", "viewing", "availability", "shipping", "order", "other"] as const
const actions = ["pending", "answered", "assetShared", "meeting", "purchased", "closed"] as const
type Channel = typeof channels[number]

/** The studio keeps the identity lookup. Reuse caseRef on a follow-up.
 * Product label and paraphrase are private, even when they look public. */
export type InquiryCase = {
  caseRef: string; contactRef: string; channel: Channel
  product: string; question: typeof topics[number]; privateSummary: string
  source: typeof sources[number]; followUp: typeof actions[number]
}

/** Optional single-week, deduplicated cohort. Qualified prospects are a
 * subset of tracked prospects, never a ratio to followers, likes or reach. */
export type ChannelReview = {
  channel: Channel; source: "client_log"
  uniqueProspects: number; qualifiedProspects: number; comparable: boolean
}

function exact(value: object, keys: string) {
  return Object.keys(value).sort().join(" ") === keys
}
function privateLabel(value: string, size: number) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= size &&
    !/[@\p{Cc}]|https?:|(?:\d[ -]*){8}/iu.test(value)
}
export function validateCaseReview({ inquiries = [], channelReviews = [] }: WeekEvidence) {
  if (!Array.isArray(inquiries) || inquiries.length > 500 || !Array.isArray(channelReviews) || channelReviews.length > channels.length)
    throw Error("შეამოწმეთ კვირის მომართვები და არხები.")
  const ids = new Set<string>(), seen = new Set<Channel>()
  for (const row of inquiries) {
    if (!row || !exact(row, "caseRef channel contactRef followUp privateSummary product question source") ||
      typeof row.caseRef !== "string" || !/^case-[a-f0-9]{8,32}$/.test(row.caseRef) || ids.has(row.caseRef) ||
      typeof row.contactRef !== "string" || !/^contact-[a-f0-9]{8,32}$/.test(row.contactRef) ||
      !channels.includes(row.channel) || !sources.includes(row.source) || !topics.includes(row.question) ||
      !actions.includes(row.followUp) || !privateLabel(row.product, 160) || !privateLabel(row.privateSummary, 360))
      throw Error("თითოეულ მომართვას საკუთარი კოდი სჭირდება. გამოიყენეთ პირობითი კოდები და მოკლე ჩანაწერი პირადი მონაცემების გარეშე.")
    ids.add(row.caseRef)
  }
  for (const row of channelReviews) {
    if (!row || !exact(row, "channel comparable qualifiedProspects source uniqueProspects") ||
      !channels.includes(row.channel) || seen.has(row.channel) || row.source !== "client_log" ||
      typeof row.comparable !== "boolean" || !Number.isSafeInteger(row.uniqueProspects) ||
      !Number.isSafeInteger(row.qualifiedProspects) || row.qualifiedProspects < 0 || row.qualifiedProspects > row.uniqueProspects)
      throw Error("ერთი არხისა და კვირის მონაცემები ერთხელ მიუთითეთ. ორივე რაოდენობა ერთსა და იმავე ჯგუფს უნდა ეხებოდეს.")
    seen.add(row.channel)
  }
}

// Positive projection. No raw case, location snapshot, legacy follower-language
// claims, or new unreviewed keys should travel with a model call or plan.
export function modelWeeks(weeks: WeekEvidence[]): WeekEvidence[] {
  return weeks.map(({ week, reviewedAt, availability, observations, execution, unknowns, businessContext, followerLocations, inquiries, channelReviews }) => ({
    week, reviewedAt, execution, unknowns, businessContext,
    availability: followerLocations?.length && !observations.length && !inquiries?.length && !channelReviews?.length
      ? "unavailable" : availability,
    observations: observations.map(({ level, observation, source }) => ({ level, observation, source })),
  }))
}

type Signals = { channel: string; comments?: LanguageEvidence["comments"] }
function counts<T extends string>(values: T[]) {
  return values.reduce<Partial<Record<T, number>>>((out, v) => {
    out[v] = (out[v] ?? 0) + 1
    return out
  }, {})
}

export function accountModes(weeks: WeekEvidence[], signals: Signals[], planningWeek: string) {
  // Input is owner/brand scoped by readPrivatePlanningReviews. Only the latest state
  // of a case counts, even if its question reappears in a later follow-up.
  const byCase = new Map<string, InquiryCase>()
  const latestCaseWeek = new Map<Channel, string>()
  const latest = new Map<Channel, { week: string; review: ChannelReview }>()
  for (const week of [...weeks].sort((a,b) => b.week.localeCompare(a.week))) {
    if (week.availability !== "available" || week.week > planningWeek) continue
    try { validateCaseReview(week) } catch { continue }
    for (const row of week.inquiries ?? []) {
      if (!latestCaseWeek.has(row.channel)) latestCaseWeek.set(row.channel, week.week)
      if (!byCase.has(row.caseRef)) byCase.set(row.caseRef, row)
    }
    for (const review of week.channelReviews ?? []) {
      if (!latest.has(review.channel)) latest.set(review.channel, { week: week.week, review })
    }
  }
  return channels.map(channel => {
    const cases = [...byCase.values()].filter(row => row.channel === channel)
    const previous = latest.get(channel)
    // Do not carry an old descriptive cohort into a newer sparse week.
    // A week missing any measurement is not a zero, even after a strong period.
    const age = previous ? Date.parse(planningWeek) - Date.parse(previous.week) : NaN
    const recent = previous && (age === 0 || age === 7 * 86400000)
    const snapshot = recent && previous.week >= (latestCaseWeek.get(channel) ?? "") ? previous : undefined
    const sample = snapshot?.review
    // Reporting heuristic only. Reclassifying one prospect must change
    // neither group's count by more than 10%. No significance or lift claim.
    const stable = sample?.comparable && Math.min(sample.qualifiedProspects, sample.uniqueProspects - sample.qualifiedProspects) >= 10
    const comments = signals.some(s => s.channel === channel && s.comments)
    const mode = stable ? "descriptive" : sample || cases.length || comments ? "caseReview" : "unknown"
    return {
      channel, mode,
      loggedCases: cases.length || null,
      topics: counts(cases.map(c => c.question)), origins: counts(cases.map(c => c.source)),
      followUp: counts(cases.map(c => c.followUp)),
      cohort: snapshot ? { week: snapshot.week, ...snapshot.review } : null,
      paidAction: "recommendationOnly", allowAutomaticSpend: false,
    } as const
  })
}

export type AccountModes = ReturnType<typeof accountModes>

export function planningModes(weeks: WeekEvidence[], proposal: SocialStrategyProposal | null, planningWeek: string) {
  return accountModes(weeks, proposal?.channels.map(c => ({ channel: c.channel, comments: c.languageEvidence?.comments ?? null })) ?? [], planningWeek)
}

const accountEvidence = `Use accountModes independently for each channel. Unknown means insufficient information, never zero or a diagnosis of account size. For unknown or caseReview, review enquiries individually: private studio reference, product, question, route and follow-up. Track what moved each conversation forward. Never extrapolate a percentage, automated winner, language share, attribution or trend from sparse responses or a fixed number of weeks. Keep partner posts separate from solo posts. A collaboration is a hypothesis, not proof. `
const accountBoundaries = `Never assume a relationship or initiate outreach. A descriptive cohort covers only that tracked group and week. No mode authorizes paid activity. Without any organic minimum, a learning test may be recommended only with a relevant asset, audience, one question, observable outcome, explicit client approval before execution, budget cap, end date and stop rule. Missing terms remain decisions for the client. No invented approval, spend, sales or material in public copy.`
export const ACCOUNT_EVIDENCE_RULES = accountEvidence + accountBoundaries
export const ACCOUNT_RULES = accountEvidence +
  "Prefer a relevant partner or event and one asset the studio can share in an existing interested conversation where useful. For art consider galleries, venues and exhibitions. " + accountBoundaries
