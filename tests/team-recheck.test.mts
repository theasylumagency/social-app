import test from "node:test"
import assert from "node:assert/strict"
import { recheckTeamPosts } from "../src/application/weekly-planning/team-recheck"
import { buildIdeaBank, IDEA_CHECKS } from "../src/blueprints/social/ideas"
import type { PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { directedPostReview } from "../src/blueprints/social/weekly-planning/post-editorial"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { scheduleFixture } from "./weekly-posts-fixture"
import { creativeFixture } from "./creative-fixture"

const revised = { script: "რომელი დეტალი დაგამახსოვრდა?", onScreenText: ["ნაკერი ახლოდან"], treatment: "ქსოვილის ახლო ხედი." }
const target = ["p4", "p8"]
const defect = (observedText: string) => ({ kind: "fact" as const, observedText, basis: "private finding", repairInstruction: "გადაამოწმე მტკიცება." })
async function week() {
  const run = await completePlanningFixture(await planningFixture())
  const outline = scheduleFixture()
  const creative = creativeFixture()
  creative.mode = "directed"
  outline.posts = Array.from({ length: 9 }, (_, index) => {
    const p = scheduleFixture().posts[0]!
    p.channels = [p.channels[index === 3 ? 1 : 0]!]
    p.creativeDirectionKey = "c" + (index + 1)
    p.consideration = { readerInterest: "ნაკერი", purchaseStep: null, series: null,
      boost: { decision: "observe", reason: "კითხვა", signal: "საუბარი", study: null } }
    if (index === 3) {
      p.format = "reel"
      p.visual.kind = "video"
      p.visual.aspectRatio = "9:16"
    }
    return p
  })
  creative.directions = outline.posts.map(p => ({ key: p.creativeDirectionKey!, coreThought: p.brief.job,
    platforms: [p.channels[0]!.channel], commission: { channel: p.channels[0]!.channel, directionKey: p.directionKey,
      purpose: "interest", signal: "საუბარი", reaction: "შეამოწმებს ნაკერს" } }))
  const ideaBank = buildIdeaBank({ brandId: run.brandId, at: "2025-01-01T00:00:00Z", explorationId: creative.id,
    directions: creative.directions, reviews: creative.directions.map(({ key }) => ({
      key, checks: [...IDEA_CHECKS], signals: [], revisitOn: null, insightBasis: "assumed", measurementScope: "campaign",
      strategy: { priority: "use", purpose: "საუბარი", rationale: "კითხვები" }, findings: [],
      components: { insight: "ნაკერი", frame: "ფოტო", moment: null, audience: null,
        product: "ჩანთა", measurement: "კითხვები", cta: null, claims: [] },
    })) })
  const copies = Object.fromEntries(outline.posts.map((p, i) => ["p" + (i + 1), {
    variants: [{ channel: p.channels[0]!.channel, caption: "ძველი ტექსტი " + i, frames: [], script: i === 3 ? "ხმა" : "", onScreenText: [] }],
  }]))
  const review = directedPostReview({ summary: "შესასწორებელია.", posts: Object.keys(copies).map(postKey => ({
    postKey, issues: target.includes(postKey) ? [defect(copies[postKey]!.variants[0]!.caption)] : [],
  })) })
  review.issues.push({ postKey: "p2", severity: "advisory", message: "მასალა" })
  const payload: PostsPayload = { outline, copies, creative, ideaBank, studioReview: true, repairs: 1, review,
    editorial: { active: ["instagram", "facebook"], videoPaused: false, briefs: { channels: {}, creative: "ხედები" },
      first: {}, replies: {}, scripts: { p4: { ...revised, script: "ხმა", onScreenText: [] } } } }
  return { run, payload }
}
function mock(calls: BrandModelCall[], mode = "pass"): BrandReasoner {
  return async <T,>(call: BrandModelCall) => {
    calls.push(call)
    const data = call.input as { drafts: Record<string, unknown>; previousDraft: { variants: object[] } }
    if (call.step === "video_script_p4") return revised as T
    if (call.step === "weekly_editor_followup") return { question: "რომელი სამუშაო შედის მომსახურებაში?" } as T
    if (call.step === "post_writer_p4" || call.step === "post_writer_p8") {
      const reel = call.step === "post_writer_p4"
      if (!reel && mode === "same") return data.previousDraft as T
      return { variants: [{ ...data.previousDraft.variants[0],
        caption: reel ? "მოუსმინე." : mode === "repeat" ? "ძველი ტექსტი 0" : "კითხვა ნაკერზე.",
        ...(reel ? { script: mode === "mismatch" ? "" : revised.script, onScreenText: revised.onScreenText } : {}) }] } as T
    }
    if (call.step !== "post_review") throw Error("Unexpected call")
    const keys = Object.keys(data.drafts)
    const postKey = keys[0]!
    if (postKey === "p8" && mode === "fail") throw Error("private error")
    return { summary: "შემოწმებულია.", posts: [{ postKey: mode === "wrong" ? "p1" : postKey,
      issues: postKey === "p8" && mode === "blocked" ? [defect("კითხვა")] : [] }] } as T
  }
}

test("only assigned drafts return to their authors and independent readers, preserving seven other posts and their assessments", async () => {
  const { run, payload } = await week()
  const before = structuredClone(payload)
  const calls: BrandModelCall[] = []
  const result = await recheckTeamPosts(run, payload, target, mock(calls))
  assert.deepEqual(result.resolved, target, JSON.stringify(calls.map(c => c.step)))
  assert.deepEqual(payload, before)
  assert.deepEqual(calls.map(c => c.step).sort(), ["post_review", "post_review", "post_writer_p4", "post_writer_p8", "video_script_p4"])
  for (const c of calls.filter(c => c.step === "post_review")) {
    const data = c.input as { drafts: object; postContexts: { postKey: string; publicFacts: string[] }[] }
    assert.equal(data.postContexts.length, 1)
    assert.deepEqual(Object.keys(data.drafts), [data.postContexts[0]!.postKey])
    assert.deepEqual(data.postContexts[0]!.publicFacts, [])
  }
  const updated = result.payload
  assert.deepEqual(updated.editorial?.scripts?.p4, revised)
  assert.deepEqual(updated.outline, before.outline)
  assert.deepEqual(updated.ideaBank, before.ideaBank)
  assert.deepEqual(updated.review?.issues, before.review?.issues.slice(-1))
  for (const key of Object.keys(payload.copies).filter(key => !target.includes(key))) {
    assert.deepEqual(updated.copies[key], before.copies[key])
    assert.deepEqual(updated.review!.editorial!.posts.find(p => p.postKey === key), before.review!.editorial!.posts.find(p => p.postKey === key))
  }
})
for (const mode of ["same", "blocked", "fail", "repeat", "mismatch", "wrong"]) test("retain prior copy and blocker on " + mode, async () => {
  const { run, payload } = await week()
  const result = await recheckTeamPosts(run, payload, target, mock([], mode))
  const failedKey = mode === "mismatch" ? "p4" : "p8"
  assert.deepEqual(result.resolved, mode === "wrong" ? [] : failedKey === "p4" ? ["p8"] : ["p4"])
  assert.deepEqual(result.payload.copies[failedKey], payload.copies[failedKey])
  assert.ok(result.payload.review!.issues.some(i => i.postKey === failedKey && i.severity === "blocking"))
  if (mode === "blocked") assert.match(result.unresolved[0]!.question!, /სამუშაო/)
  if (mode === "mismatch") assert.deepEqual(result.payload.editorial?.scripts, payload.editorial?.scripts)
  if (mode === "fail") assert.deepEqual(result.failed, ["p8"])
  assert.doesNotMatch(JSON.stringify([result.failed, result.unresolved]), /private/)
})
test("reject unblocked, unknown, repeated and non-writing issues before model work", async () => {
  const { run, payload } = await week()
  const calls: BrandModelCall[] = []
  for (const keys of [["p2"], ["p0"], ["p4", "p4"]]) await assert.rejects(recheckTeamPosts(run, payload, keys, mock(calls)))
  payload.editorial!.confirmation = { result: "", comparison: "", unresolved: payload.review!.issues[0]!.message }
  await assert.rejects(recheckTeamPosts(run, payload, target, mock(calls)))
  assert.equal(calls.length, 0)
})
