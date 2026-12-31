import test from "node:test"
import assert from "node:assert/strict"
import { duplicateCopyIssues } from "../src/blueprints/social/weekly-planning/duplicate-hygiene"
import { recheckTeamPosts } from "../src/application/weekly-planning/team-recheck"
import { buildIdeaBank, IDEA_CHECKS } from "../src/blueprints/social/ideas"
import { applyPostReview, POST_SCHEDULE_SCHEMA, postRepairFeedback, type PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { directedPostReview, DIRECTED_POST_REVIEW_SCHEMA } from "../src/blueprints/social/weekly-planning/post-editorial"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { scheduleFixture } from "./weekly-posts-fixture"
import { creativeFixture } from "./creative-fixture"

const revised = { script: "რომელი დეტალი დაგამახსოვრდა?", onScreenText: ["ნაკერი ახლოდან"], treatment: "ქსოვილის ახლო ხედი.",
  segments: [{ seconds: 8, action: "ნაკერი ჩანს.", speech: "რომელი დეტალი დაგამახსოვრდა?" }], titleTimes: [{start: 2, end: 5}] }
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
      first: {}, replies: {}, scripts: { p4: { treatment: revised.treatment, script: "ხმა", onScreenText: [] } } } }
  return { run, payload }
}
function mock(calls: BrandModelCall[], mode = "pass"): BrandReasoner {
  return async <T,>(call: BrandModelCall) => {
    calls.push(call)
    const data = call.input as { drafts: Record<string, unknown>; previousDraft: { variants: object[] } }
    if (call.step === "video_script_p4") return revised as T
    if (call.step === "weekly_editor_followup") return { reason: "სახელოსნოს მომსახურების ზუსტი ჩამონათვალი ვერ დავადასტურეთ.", question: "რომელი სამუშაო შედის მომსახურებაში?" } as T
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

test("a single takeaway needs no supporting list, and optional readability never commissions repairs", async () => {
  const outline = scheduleFixture()
  outline.posts[0]!.brief.points = []
  assert.deepEqual(validateSchema(outline, POST_SCHEDULE_SCHEMA), [])
  const { payload } = await week()
  payload.repairs = 0
  const issue = { ...defect("ძველი ტექსტი 7"), kind: "readability" as const, repairInstruction: "აბზაცი შეიძლება დამოკლდეს." }
  const note = { summary: "წასაკითხად მზადაა.", posts: [{ postKey: "p8", issues: [issue] }] }
  assert.deepEqual(validateSchema(note, DIRECTED_POST_REVIEW_SCHEMA), [])
  const advice = directedPostReview(note)
  assert.equal(advice.issues[0]?.severity, "advisory")
  assert.deepEqual(advice.editorial?.posts[0]?.issues, [])
  assert.equal(applyPostReview(payload, advice), "ready")
  assert.equal(payload.repairs, 0)
  assert.deepEqual(postRepairFeedback(advice, "p8"), { issues: [], instructions: [] })
  for (const kind of ["fact", "permission", "safety", "language", "languageRule", "operatingRule", "commission", "visualMismatch"] as const) {
    const both = directedPostReview({ ...note, posts: [{ postKey: "p8", issues: [issue, { ...defect("ძველი ტექსტი 7"), kind }] }] })
    assert.equal(applyPostReview(structuredClone(payload), both), "writing", kind)
    assert.deepEqual(postRepairFeedback(both, "p8").issues.map(i => i.severity), ["blocking"])
    assert.deepEqual(postRepairFeedback(both, "p8").instructions, ["გადაამოწმე მტკიცება."])
  }
})

test("unambiguous caption language is corrected without a screenplay call and the saved script stays locked", async () => {
  const { run, payload } = await week()
  const variant = payload.copies.p4!.variants[0]!
  payload.review = directedPostReview({ summary: "წარწერა.", posts: [{ postKey: "p4",
    issues: [{ ...defect(variant.caption), kind: "language" }] }] })
  for (const overwrite of [false, true]) {
    const calls: BrandModelCall[] = []
    const fallback = mock(calls)
    const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
      if (call.step !== "post_writer_p4") return fallback<T>(call)
      calls.push(call)
      return { variants: [{ ...variant, caption: "შეხედე ნაკერს.", ...(overwrite ? { script: "ახალი ხმა" } : {}) }] } as T
    }
    const result = await recheckTeamPosts(run, payload, ["p4"], reason)
    assert.deepEqual(calls.map(c => c.step), overwrite ? ["post_writer_p4"] : ["post_writer_p4", "post_review"])
    assert.deepEqual(result.resolved, overwrite ? [] : ["p4"])
    assert.deepEqual(result.failed, overwrite ? ["p4"] : [])
    assert.deepEqual(result.payload.editorial?.scripts, payload.editorial?.scripts)
  }
  variant.caption += " ხმა"
  payload.review = directedPostReview({ summary: "ორივე.", posts: [{ postKey: "p4",
    issues: [{ ...defect("ხმა"), kind: "language" }] }] })
  const calls: BrandModelCall[] = []
  await recheckTeamPosts(run, payload, ["p4"], mock(calls))
  assert.equal(calls[0]?.step, "video_script_p4")
})

test("the same finding in changed copy keeps its hold without another automated exchange", async () => {
  const { run, payload } = await week()
  const issue = defect("ძველი ტექსტი 7")
  const calls: BrandModelCall[] = []
  const fallback = mock(calls)
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    if (call.step === "post_writer_p8") {
      calls.push(call)
      return { variants: [{ ...payload.copies.p8!.variants[0], caption: "აი, ძველი ტექსტი 7." }] } as T
    }
    if (call.step === "post_review") {
      calls.push(call)
      return { summary: "კვლავ შესასწორებელია.", posts: [{ postKey: "p8", issues: [issue] }] } as T
    }
    return fallback<T>(call)
  }
  const result = await recheckTeamPosts(run, payload, ["p8"], reason)
  assert.deepEqual(calls.map(c => c.step), ["post_writer_p8", "post_review", "weekly_editor_followup"])
  assert.deepEqual(result.payload, payload)
  assert.equal(result.unresolved[0]?.key, "p8")
  assert.equal(result.feedback?.p8?.copy.variants[0]!.caption, "აი, ძველი ტექსტი 7.")
})

test("the editor can compare the planned visual with the promise without asking the owner to do editorial work", async () => {
  const { run, payload } = await week()
  const post = payload.outline!.posts[7]!
  const calls: BrandModelCall[] = []
  const fallback = mock(calls)
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    if (call.step === "post_review") return {
      summary: "გადასამოწმებელია.", posts: [{ postKey: "p8", issues: [{ ...defect("კითხვა"), kind: "commission", basis: post.brief.job }] }],
    } as T
    return fallback<T>(call)
  }
  const result = await recheckTeamPosts(run, payload, ["p8"], reason)
  const data = calls.find(c => c.step === "weekly_editor_followup")!.input as {
    task: object; plannedVisual: object; ownerDecisionPossible: boolean
  }
  assert.deepEqual(data.task, { job: post.brief.job, takeaway: post.brief.takeaway })
  assert.deepEqual(data.plannedVisual, { format: post.format, description: post.visual.description, frames: post.visual.frames })
  assert.equal(data.ownerDecisionPossible, false)
  assert.equal(result.unresolved[0]?.question, undefined)
  assert.deepEqual(result.payload, payload)
})
test("a reviewed channel-author reprise is advisory and leaves the original intact", async () => {
  const { run, payload } = await week()
  const result = await recheckTeamPosts(run, payload, target, mock([], "repeat"))
  assert.deepEqual(result.resolved, target)
  assert.deepEqual(result.payload.copies.p8, payload.copies.p1)
  assert.deepEqual(result.payload.copies.p1, payload.copies.p1)
  assert.deepEqual(duplicateCopyIssues(result.payload).map(i => [i.postKey, i.severity]), [["p8", "advisory"]])
  assert.ok(!result.payload.review!.issues.some(i => i.postKey === "p8" && i.severity === "blocking"))
  const legacy = structuredClone(result.payload)
  delete legacy.editorial
  assert.deepEqual(duplicateCopyIssues(legacy).map(i => i.severity), ["blocking"])
})
for (const mode of ["same", "blocked", "fail", "mismatch", "wrong"]) test("retain prior copy and blocker on " + mode, async () => {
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

test("fresh findings return to their own screenwriter and author exactly once, followed by a fresh independent review", async () => {
  const { run, payload } = await week()
  const calls: BrandModelCall[] = []
  const fallback = mock([])
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    calls.push(call)
    const data = call.input as { heldDraft?: unknown; drafts?: Record<string, unknown> }
    if (call.step === "post_review" && data.drafts?.p4 && !data.heldDraft) return {
      summary: "შესასწორებელია.", posts: [{ postKey: "p4", issues: [{ ...defect("დეტალი"),
        kind: "language", repairInstruction: "სიტყვა კადრს შეუსაბამე." }] }],
    } as T
    if (call.step === "video_script_p4" && data.heldDraft) return { ...revised, script: "რა დაგამახსოვრდა?", segments: [{...revised.segments[0]!,speech:"რა დაგამახსოვრდა?"}] } as T
    if (call.step === "post_writer_p4" && data.heldDraft) return {
      variants: [{ channel: "instagram", caption: "მოუსმინე.", frames: [], script: "რა დაგამახსოვრდა?", onScreenText: revised.onScreenText }],
    } as T
    return fallback<T>(call)
  }
  const result = await recheckTeamPosts(run, payload, target, reason)
  assert.deepEqual(result.resolved, target)
  assert.equal(result.feedback, undefined)
  assert.equal(calls.filter(c => c.step === "post_review").length, 3)
  assert.equal(calls.filter(c => c.step === "post_writer_p8").length, 1)
  for (const role of ["video_script_p4", "post_writer_p4"]) {
    const steps = calls.filter(c => c.step === role)
    assert.equal(steps.length, 2)
    const returned = steps[1]!.input as { previousDraft: unknown; heldDraft: unknown; priorConcerns: unknown }
    assert.deepEqual(returned.heldDraft, payload.copies.p4)
    assert.match(JSON.stringify(returned.previousDraft), /რომელი დეტალი/)
    assert.match(JSON.stringify(returned.priorConcerns), /კადრს შეუსაბამე/)
    assert.doesNotMatch(JSON.stringify(returned), /ძველი ტექსტი 7/)
  }
  assert.equal(result.payload.editorial?.scripts?.p4?.script, "რა დაგამახსოვრდა?")
})

test("a persistent hold saves only its rejected draft and its own review, then reuses both on a later handoff", async () => {
  const { run, payload } = await week()
  const calls: BrandModelCall[] = []
  const result = await recheckTeamPosts(run, payload, target, mock(calls, "blocked"))
  assert.deepEqual(result.resolved, ["p4"])
  assert.equal(calls.filter(c => c.step === "post_writer_p8").length, 2)
  assert.equal(calls.filter(c => c.step === "post_review").length, 3)
  assert.equal(calls.filter(c => c.step === "weekly_editor_followup").length, 1)
  assert.deepEqual(Object.keys(result.feedback!), ["p8"])
  const held = result.feedback!.p8!
  assert.deepEqual(held.review.issues.map(i => i.postKey), ["p8"])
  assert.deepEqual(held.review.editorial?.posts.map(row => row.postKey), ["p8"])
  assert.notDeepEqual(held.copy, result.payload.copies.p8)
  assert.doesNotMatch(JSON.stringify(result.unresolved), /private|repairInstruction|გადაამოწმე მტკიცება/)
  const again: BrandModelCall[] = []
  const fallback = mock(again)
  const retry: BrandReasoner = async <T,>(call: BrandModelCall) => {
    if (call.step === "post_writer_p8") {
      again.push(call)
      return { variants: [{ ...held.copy.variants[0], caption: "რა დარჩა კადრს მიღმა?" }] } as T
    }
    return fallback<T>(call)
  }
  const recovered = await recheckTeamPosts(run, result.payload, ["p8"], retry, result.feedback)
  assert.deepEqual(recovered.resolved, ["p8"])
  assert.equal(recovered.feedback, undefined)
  const author = again[0]!.input as { previousDraft: unknown; reviewFeedback: unknown }
  assert.deepEqual(author.previousDraft, held.copy)
  assert.deepEqual(author.reviewFeedback, held.review.issues)
  assert.deepEqual(recovered.payload.copies.p4, result.payload.copies.p4)
  const previousUnchanged = await recheckTeamPosts(run, result.payload, ["p8"], mock([]), result.feedback)
  assert.deepEqual(previousUnchanged.resolved, [])
  assert.deepEqual(previousUnchanged.payload, result.payload)
  assert.deepEqual(previousUnchanged.feedback, result.feedback)
  const contaminated = structuredClone(result.feedback!)
  contaminated.p8!.review.issues.push({ postKey: "p4", severity: "blocking", message: "wrong key" })
  const noCalls: BrandModelCall[] = []
  const failed = await recheckTeamPosts(run, result.payload, ["p8"], mock(noCalls), contaminated)
  assert.deepEqual(failed.failed, ["p8"])
  assert.equal(noCalls.length, 0)
  assert.equal(failed.feedback, undefined)
})

test("when the second read fails, the preceding finding stays private and the original is held", async () => {
  const { run, payload } = await week()
  const fallback = mock([], "blocked")
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    if (call.step === "post_review" && (call.input as {heldDraft?: unknown}).heldDraft) throw Error("private failure")
    return fallback<T>(call)
  }
  const result = await recheckTeamPosts(run, payload, ["p8"], reason)
  assert.deepEqual(result.failed, ["p8"])
  assert.deepEqual(result.payload, payload)
  assert.deepEqual(Object.keys(result.feedback!), ["p8"])
  assert.match(result.feedback!.p8!.copy.variants[0]!.caption, /ნაკერზე/)
})

for (const unsafe of [false, true]) test("explain a non-factual hold without exposing internal notes · unsafe=" + unsafe, async () => {
  const { run, payload } = await week()
  const fallback = mock([])
  let decisions = 0
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    if (call.step === "post_review") return {
      summary: "შესასწორებელია.", posts: [{ postKey: "p8", issues: [{ ...defect("კითხვა"), kind: "language" }] }],
    } as T
    if (call.step === "weekly_editor_followup") {
      decisions++
      return { reason: unsafe ? "გადაამოწმე მტკიცება. private finding." : "შეკითხვაში გაუგებარია, ნაკერს ვგულისხმობთ თუ ქსოვილს.", question: null } as T
    }
    return fallback<T>(call)
  }
  const result = await recheckTeamPosts(run, payload, ["p8"], reason)
  assert.equal(decisions, 1)
  assert.equal(result.unresolved[0]!.question, undefined)
  assert.doesNotMatch(result.unresolved[0]!.reason, /private|გადაამოწმე მტკიცება/)
  if (!unsafe) assert.match(result.unresolved[0]!.reason, /ქსოვილს/)
})

test("a suggested example cannot become an owner obligation on a returned commission", async()=>{
  const {run,payload}=await week()
  const p=payload.outline!.posts[7]!
  p.brief.points=["old example only"]
  payload.editorial!.assignment={facebook:{mandatory:"preserve the owner choice",suggestion:null}}
  const issue={...defect("ძველი ტექსტი 7"),kind:"commission" as const,basis:"old example only"}
  payload.review=directedPostReview({summary:"ok",posts:[{postKey:"p8",issues:[issue]}]})
  const calls:BrandModelCall[]=[]
  const result=await recheckTeamPosts(run,payload,["p8"],mock(calls))
  assert.deepEqual(result.resolved,["p8"])
  const writer=calls.find(c=>c.step==="post_writer_p8")!
  const reader=calls.find(c=>c.step==="post_review")!
  assert.deepEqual((writer.input as {optionalIdeas:string[]}).optionalIdeas,p.brief.points)
  assert.doesNotMatch(JSON.stringify(reader.input),/old example only/)
  assert.match(JSON.stringify(reader.input),/preserve the owner choice/)
  const verdict=(basis:string)=>({summary:"ok",posts:[{postKey:"p8",issues:[{...issue,basis,observedText:"კითხვა"}]}]})
  assert.ok(reader.validate!(verdict("old example only")).length)
  assert.deepEqual(reader.validate!(verdict(p.brief.job)),[])
  assert.deepEqual(reader.validate!(verdict("preserve the owner choice")),[])
  assert.equal(result.payload.outline!.posts[7]!.brief.points[0],"old example only")
})
