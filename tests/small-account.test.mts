import assert from "node:assert/strict"
import test from "node:test"
import { type WeekEvidence } from "../src/blueprints/social/strategy/model"
import { ACCOUNT_RULES, accountModes, modelWeeks, validateCaseReview, type InquiryCase, type ChannelReview } from "../src/blueprints/social/strategy/small-account"
import { planningEvidenceSnapshot } from "../src/blueprints/social/weekly-planning/account-evidence"
import { SOCIAL_STRATEGY_PROMPT } from "../src/blueprints/social/strategy/prompt"
import { channelPlanningContext } from "../src/application/weekly-planning/channel-plan"
import { postsContext } from "../src/application/weekly-planning/posts"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"

const planningWeek = "2026-12-21"
const inquiry: InquiryCase = {
  channel: "instagram", caseRef: "case-1a2b3c4d", contactRef: "contact-1122aabb",
  product: "PRIVATE_WORK", question: "size", privateSummary: "PRIVATE_DETAIL",
  source: "collaboration", followUp: "pending",
}
const cohort: ChannelReview = { channel: "instagram", comparable: true, source: "client_log", uniqueProspects: 40, qualifiedProspects: 20 }
const week = (extra: Partial<WeekEvidence> = {}): WeekEvidence => ({
  week: "2026-12-14", reviewedAt: "2026-12-21T10:00:00.000Z", availability: "available",
  execution: [], unknowns: [], observations: [], businessContext: "", ...extra,
})
test("public comments inform a case-based review on their own channel, never a rate or spending decision", () => {
  const [ig, fb] = accountModes([], [{channel: "instagram", comments: {
    first: "2025-12-15", last: "2026-10-24",
    counts: {ka: 1, en: 0, other: 0, unknown: 27, georgianScript: 0, latinScript: 0},
  }}], planningWeek)
  assert.equal(ig!.mode, "caseReview")
  assert.equal(ig!.loggedCases, null)
  assert.equal(ig!.cohort, null)
  assert.equal(fb!.mode, "unknown")
  assert.equal(ig!.allowAutomaticSpend, false)
  assert(SOCIAL_STRATEGY_PROMPT.includes(ACCOUNT_RULES))
  assert.match(ACCOUNT_RULES,/Without any organic minimum/)
})
test("each inquiry keeps one latest status. No raw case, contact, work or reader text reaches planning", async () => {
  const earlier = week({ week: "2026-12-07", inquiries: [inquiry] })
  const later = week({ inquiries: [{ ...inquiry, followUp: "assetShared" }] })
  const reviews = [earlier, later]
  const modes = accountModes(reviews, [], planningWeek)
  assert.equal(modes[0]!.loggedCases, 1)
  assert.deepEqual(modes[0]!.followUp, {assetShared: 1})
  assert.deepEqual(modes[0]!.origins, {collaboration: 1})
  assert.deepEqual(modes[0]!.topics, {size: 1})
  const original = await planningFixture()
  original.week = planningWeek
  original.payload.evidence = reviews
  const calls: BrandModelCall[] = []
  const run = await completePlanningFixture(original, calls)
  const snapshot = planningEvidenceSnapshot(original.payload.socialStrategy!, reviews, "2026-12-21", planningWeek)
  const ctx = [modelWeeks(reviews), calls[0]!.input, channelPlanningContext(run), postsContext(run), snapshot]
  assert(calls[0]!.prompt.includes(ACCOUNT_RULES))
  assert.match(run.payload.review!.progressSignals[0]!, /^Instagram · თითოეული მომართვა/u)
  assert.deepEqual(snapshot.accountModes, modes)
  assert.deepEqual(channelPlanningContext(run).accountModes, modes)
  assert.deepEqual(postsContext(run).accountModes, modes)
  assert.doesNotMatch(JSON.stringify(ctx),/PRIVATE_WORK|PRIVATE_DETAIL|case-1a2b3c4d|contact-1122aabb/)
  assert.equal(earlier.inquiries![0]!.privateSummary, "PRIVATE_DETAIL")
})
test("only a comparable tracked cohort stable to one record can support a descriptive rate", () => {
  const mode = (patch: Partial<ChannelReview>) => accountModes([week({channelReviews:[{...cohort, ...patch}]})], [], planningWeek)[0]!
  assert.equal(mode({qualifiedProspects: 1}).mode, "caseReview")
  assert.equal(mode({qualifiedProspects: 39}).mode, "caseReview")
  assert.equal(mode({comparable: false}).mode, "caseReview")
  assert.equal(mode({}).mode, "descriptive")
  assert.equal(mode({}).allowAutomaticSpend, false)
  assert.equal(accountModes([week({channelReviews:[cohort], availability:"unavailable"})], [], planningWeek)[0]!.mode,"unknown")
  const latestSparse = week({channelReviews: [{...cohort,qualifiedProspects:1}]})
  const earlierDense = week({week:"2026-12-07",channelReviews:[cohort]})
  assert.equal(accountModes([earlierDense,latestSparse],[],planningWeek)[0]!.mode, "caseReview")
})
test("newer cases supersede a descriptive group immediately and prior cohorts expire after one week", () => {
  const before = week({channelReviews:[cohort]})
  const next = week({week:planningWeek, inquiries:[inquiry]})
  const newer = accountModes([before,next],[],planningWeek)[0]!
  assert.equal(newer.mode,"caseReview")
  assert.equal(newer.cohort,null)
  assert.equal(accountModes([before],[],planningWeek)[0]!.mode,"descriptive")
  assert.equal(accountModes([before],[],"2026-12-28")[0]!.mode,"unknown")
  assert.equal(accountModes([next],[],"2026-12-14")[0]!.mode,"unknown")
})
test("inquiry validation rejects identifiers, duplicate rows, private extra fields, and incompatible counts", () => {
  for (const bad of [{contactRef:"alice"}, {privateSummary:"write @alice"}, {privateSummary:"555 11 11 11"},
    {channel:"any"}, {realName:"Alice"}, {source:"other"}]) {
    assert.throws(() => validateCaseReview(week({inquiries:[{...inquiry,...bad} as InquiryCase]})))
  }
  assert.throws(() => validateCaseReview(week({inquiries:[inquiry,inquiry]})))
  assert.throws(() => validateCaseReview(week({channelReviews:[cohort,cohort]})))
  assert.throws(() => validateCaseReview(week({channelReviews:[{...cohort,qualifiedProspects:41}]})))
  assert.doesNotThrow(() => validateCaseReview(week({inquiries:[inquiry],channelReviews:[cohort]})))
})
test("new city summary can reach weekly planning after approval without altering old dates or inventing results", async () => {
  const run = await planningFixture()
  const original = run.payload.socialStrategy!
  original.payload.sources = [{ channel:"instagram", url:"https://www.instagram.com/example/", capturedAt:"2026-09-06", availability:"unknown", text:"" }]
  const updated = week({followerLocations: [{channel:"instagram", profileUrl:"https://instagram.com/example",
    confirmed:true, source:"client_screenshot", asOf:"2026-12-20", unit:"count", countries:[], cities:[{name:"Tbilisi",value:30}]}]})
  const snapshot = planningEvidenceSnapshot(original,[updated],"2026-12-21", planningWeek)
  assert.equal(snapshot.socialStrategy.payload.proposal!.channels[1]!.languageEvidence?.followerLocations?.cities[0]!.name,"Tbilisi")
  assert.equal(snapshot.socialStrategy.payload.sources![0]!.capturedAt,"2026-09-06")
  assert.equal(original.payload.proposal!.channels[1]!.languageEvidence,undefined)
  assert.equal(snapshot.accountModes[0]!.mode,"unknown")
  assert.equal(snapshot.evidence[0]!.availability,"unavailable")
  assert(!JSON.stringify(snapshot.evidence).includes("profileUrl"))
})
