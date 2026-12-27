import assert from "node:assert/strict"
import test from "node:test"
import { channelPlanningContext } from "../src/application/weekly-planning/channel-plan"
import { createPostSchedule, writePost } from "../src/application/weekly-planning/posts"
import { advanceTeam, startTeam } from "../src/application/weekly-planning/team"
import { planningProduction } from "../src/application/weekly-planning/production"
import { VIDEO_10S_CREDITS } from "../src/application/subscriptions/catalog.mjs"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { compileCreativeInput } from "../src/blueprints/social/creative/context"
import { canGenerateVideo, type ProductionCapabilities } from "../src/blueprints/social/weekly-planning/production"
import { emptyPosts, independentPostScheduleSchema, validatePostCopy, validatePostSchedule, type PostOutline } from "../src/blueprints/social/weekly-planning/posts"
import { compilePostGenerationContext } from "../src/blueprints/social/weekly-planning/post-context"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"

const production: ProductionCapabilities = {
  aiVideo: true, instagramVideoStory: true, availableCredits: 0,
  renewalAt: "2026-09-12T20:00:00.000Z", renewalConfirmed: false,
  deferred: [{ title: "private prior title", goal: "private goal", renewalAt: null, fallback: "private prior fallback" }],
}
const newVideo = (format: "reel" | "video" | "video_story"): PostOutline => {
  const p = scheduleFixture().posts[0]!
  return { ...p, format, channels: [p.channels[format === "video_story" ? 1 : 0]!],
    videoFallback: "დარჩენილი დროის განმავლობაში იგივე დეტალი არსებული ფოტოთი ვაჩვენოთ.",
    visual: { kind: "video", source: "illustrative", aspectRatio: "9:16",
      description: "წარმოსახვითი სცენა", frames: ["ხის სკამი იღვიძებს და სახელურს იფხანს."] } }
}
const checked = (respond: (call: BrandModelCall) => unknown): BrandReasoner => async <T,>(call: BrandModelCall) => {
  const result = respond(call)
  assert.deepEqual(validateSchema(result, call.schema), [])
  assert.deepEqual(call.validate?.(result) ?? [], [])
  return result as T
}

test("strategy can revisit a deferred video and plan beyond the current balance without a production request", async () => {
  const initial = await planningFixture()
  initial.payload.production = production
  const calls: BrandModelCall[] = []
  const run = await completePlanningFixture(initial, calls)
  assert.equal(calls.length, 1)
  assert.match(calls[0]!.prompt, /no video quota/)
  const ctx = channelPlanningContext(run)
  assert.deepEqual((calls[0]!.input as typeof ctx).production, ctx.production)
  assert.equal(ctx.production?.availableCredits, 0)
  assert.equal(ctx.production?.videoCredits, VIDEO_10S_CREDITS)
  assert.equal(ctx.production?.renewalConfirmed, false)
  assert.deepEqual(ctx.production?.deferred, production.deferred)
  const pending = emptyPosts()
  run.payload.cadence = { facebook: 10, instagram: 0 }
  let produced = 0
  pending.outline = await createPostSchedule(run, checked(call => {
    assert.equal(call.step, "post_schedule")
    assert.doesNotMatch(call.prompt, /A reel needs real filming|Prefer feasible text/)
    const input = call.input as { batchAdditions: { facebook: number }; production: { plannedVideoCredits: number } }
    assert.equal(input.production.plannedVideoCredits, VIDEO_10S_CREDITS * produced)
    const posts = Array.from({ length: input.batchAdditions.facebook }, () => {
      const p = newVideo(++produced % 2 ? "reel" : "video")
      p.title += " #" + produced
      p.brief.job += " #" + produced
      return p
    })
    return { ...scheduleFixture(), posts }
  }))
  assert.equal(produced, 10)
  assert.equal(pending.outline.posts.length, 10)
  assert.ok(pending.outline.posts.every(post => canGenerateVideo(post, production) && post.videoFallback))
  const report = planningProduction({ ...production, videoCredits: 42 }, pending.outline.posts)
  assert.equal(report.production?.plannedVideoCredits, 420)
  assert.equal(production.availableCredits, 0)
  const p = pending.outline.posts[0]!
  const silent = copyFixture().variants[0]!
  const written = await writePost(run, pending, "p1", checked(call => {
    const input = call.input as ReturnType<typeof compilePostGenerationContext>
    assert.equal(input.task.video?.seconds, 10)
    assert.equal(input.task.video?.mode, "illustrative")
    assert.doesNotMatch(JSON.stringify(call.input), /availableCredits|private prior|renewalAt/)
    assert.ok(!JSON.stringify(call.input).includes(p.videoFallback!))
    return { variants: [{ ...silent, script: "", onScreenText: [] }] }
  }))
  assert.equal(written.variants[0]!.script, "")
})

test("only eligible illustrative clips generate, preserving supplied footage, destination and caption contracts", () => {
  const p = newVideo("video")
  assert.ok(canGenerateVideo(p, production))
  assert.equal(canGenerateVideo(p, undefined), false)
  assert.equal(canGenerateVideo(p, { ...production, aiVideo: false }), false)
  p.visual.source = "client_original"
  p.visual.aspectRatio = "16:9"
  assert.equal(canGenerateVideo(p, production), false)
  assert.deepEqual(validatePostSchedule({ ...scheduleFixture(), posts: [p] }, ["d1"]), [])
  p.visual.source = "illustrative"
  assert.ok(validatePostSchedule({ ...scheduleFixture(), posts: [p] }, ["d1"]).length)
  assert.equal(canGenerateVideo(p, production), false)
  const story = newVideo("video_story")
  const outline = { ...scheduleFixture(), posts: [story] }
  assert.equal(canGenerateVideo(story, production), true)
  const off = { ...production, instagramVideoStory: false }
  assert.equal(canGenerateVideo(story, off), false)
  assert.deepEqual(validateSchema(outline, independentPostScheduleSchema(null, false, false, 1, production)), [])
  assert.ok(validateSchema(outline, independentPostScheduleSchema(null, false, false, 1, off)).length)
  assert.ok(validateSchema(outline, independentPostScheduleSchema()).length)
  assert.deepEqual(validateSchema(scheduleFixture(), independentPostScheduleSchema()).filter(x => /videoFallback/.test(x)), [])
  const copy = { variants: [{ ...copyFixture().variants[1]!, caption: "", frames: [], script: "გახსოვს ეს სკამი?" }] }
  assert.deepEqual(validatePostCopy(copy, story), [])
  copy.variants[0]!.caption = "ფოტო"
  assert.ok(validatePostCopy(copy, story).length)
  story.channels[0]!.channel = "facebook"
  assert.equal(canGenerateVideo(story, production), false)
  assert.ok(validatePostSchedule(outline, ["d1"]).length)
})

test("creative roles see the available medium without financial data or private deferred material", async () => {
  const run = await completePlanningFixture(await planningFixture())
  const input = compileCreativeInput(run.payload.basis, ["facebook"], { week: run.week }, undefined, production)
  assert.doesNotMatch(JSON.stringify(input), /availableCredits|private prior|renewalAt/)
  const state = emptyPosts()
  state.channelPlan = { channels: [{ channel: "facebook", count: 1, role: "გაცნობა", reason: "ამბავი", omissionReason: null }] }
  const work = startTeam(input, state)
  const ctx = { brandId: run.brandId, week: run.week, objective: run.payload.objective, directions: run.payload.directions, production }
  const steps: string[] = []
  for (let i = 0; i < 3; i++) await advanceTeam(work, ctx, stage => checked(call => {
    steps.push(stage)
    const projection = call.input as { motion: { aiVideo: boolean; clipSeconds: number } }
    assert.equal(projection.motion.aiVideo, true)
    assert.equal(projection.motion.clipSeconds, 10)
    assert.doesNotMatch(JSON.stringify(call.input), /availableCredits|private prior|renewalAt/)
    if (stage === "brief") return { c1: { subject: "s1", directionKey: "d1", purpose: "interest",
      reaction: "მკითხველმა დააკვირდეს სკამს", signal: "კომენტარების შინაარსი" } }
    if (stage === "director") return { concept: "ძველი სკამი ღამით ცოცხლდება.", followUp: null }
    return { details: ["სკამის აქერცლილი სახელური"] }
  }), async () => true)
  assert.deepEqual(steps, ["brief", "observer", "associator", "director"])
})
