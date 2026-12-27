import { weekDecisionFixture } from "./week-editorial-fixture"
import test from "node:test"
import assert from "node:assert/strict"
import { createChannelPlan } from "../src/application/weekly-planning/channel-plan"
import { advancePostSchedule, advancePostReview, writePost, createPostSchedule, reviewPosts } from "../src/application/weekly-planning/posts"
import { emptyPosts, isPostCadence, applyPostReview, countPostChannels, type PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { copyFixture, editorialFixture, scheduleFixture } from "./weekly-posts-fixture"
import { preparationFixture } from "./weekly-preparation-fixture"

function checked(reply: (call: BrandModelCall) => unknown): BrandReasoner {
  return async <T,>(call: BrandModelCall) => {
    const value = reply(call)
    assert.deepEqual(validateSchema(value, call.schema), [])
    assert.deepEqual(call.validate?.(value) ?? [], [])
    return value as T
  }
}
const signal = "კვირის განმავლობაში მიღებული კითხვები"
const reload = (p: PostsPayload): PostsPayload => JSON.parse(JSON.stringify(p))
const post = (n: number) => {
  const p = scheduleFixture().posts[0]!
  p.title += " #" + n
  p.brief.job += " #" + n
  p.channels = [p.channels[0]!]
  return p
}
const copy = (n: number) => ({ variants: [{ ...copyFixture().variants[0]!, caption: "სკამის დეტალი " + n }] })

test("the strategist can choose 100 posts on one network and the whole week survives checkpoints", async () => {
  const run = await completePlanningFixture(await planningFixture())
  assert.equal(run.payload.cadence, undefined)
  let state = emptyPosts()
  state.channelPlan = await createChannelPlan(run, checked(call => {
    assert.equal(call.step, "post_channel_plan")
    assert.doesNotMatch(call.prompt, /0–5|up to 15/)
    return { editorial: weekDecisionFixture(), channels: ["facebook", "instagram", "linkedin"].map((channel, i) => ({
      channel, count: i ? 0 : 100, role: "გაცნობა", reason: "სხვადასხვა დეტალის ჩვენება",
      omissionReason: i ? "ამ კვირაში აქ დამატებითი ამოცანა არ გვაქვს." : null,
    })) }
  }))
  assert.equal(isPostCadence({ facebook: 100, instagram: 200, linkedin: 300 }), true)
  const source = preparationFixture(run.brandId, true)
  const creative = source.creative!, direction = creative.directions[0]!, row = source.ideaBank![0]!
  const keys = Array.from({ length: 100 }, (_, i) => "c" + (i + 1))
  state.creative = { ...creative, mode: "directed", directions: keys.map(key => ({
    ...direction, key, coreThought: "სკამის დეტალი " + key.slice(1),
    commission: { channel: "facebook", directionKey: "d1", purpose: "interest", reaction: "დეტალის დანახვა", signal },
  })) }
  state.ideaBank = state.creative.directions.map(d => ({ ...row, key: d.key, id: creative.id + "/" + d.key, raw: d.coreThought }))
  const seen: string[] = []
  const chosenDays: number[] = []
  const scheduler = checked(call => {
    assert.equal(call.step, "post_schedule")
    const input = call.input as { creativeDirections: {key: string}[]; batchAdditions: { facebook: number }; retainedPosts: {dayOffset: number}[] }
    assert.equal(input.batchAdditions.facebook, input.creativeDirections.length)
    assert.ok(input.creativeDirections.length < keys.length)
    assert.ok(input.retainedPosts.every(p => Number.isInteger(p.dayOffset)))
    const posts = input.creativeDirections.map(({key}, i) => {
      seen.push(key)
      const p = post(Number(key.slice(1)))
      p.dayOffset = Math.min(i, 6)
      chosenDays.push(p.dayOffset)
      p.creativeDirectionKey = key
      p.preparationFallback = "გადავდოთ გამოქვეყნება."
      p.consideration = { readerInterest: "ნივთის ისტორია", purchaseStep: null, series: null,
        boost: { decision: "observe", reason: "დავაკვირდეთ ინტერესს", signal, study: null } }
      return p
    })
    return { ...scheduleFixture(), posts }
  })
  for (let i = 0; i < 100 && !state.outline; i++) {
    const result = await advancePostSchedule(run, scheduler, state)
    if (result) state.outline = result
    else assert.equal(state.scheduleProgress!.posts.length, seen.length)
    state = reload(state)
  }
  assert.deepEqual(seen, keys)
  assert.equal(state.scheduleProgress, undefined)
  assert.deepEqual(state.outline!.posts.map(p => p.dayOffset), chosenDays)
  assert.deepEqual(countPostChannels(state.outline!.posts), { facebook: 100, instagram: 0, linkedin: 0 })
  const reviewed: string[] = []
  const postKeys = keys.map(key => "p" + key.slice(1))
  for (const key of postKeys) {
    state.copies[key] = await writePost(run, state, key, checked(call => {
      assert.equal(call.step, "post_writer_" + key)
      return copy(Number(key.slice(1)))
    }))
  }
  const reviewer = checked(call => {
    assert.equal(call.step, "post_review")
    const pending = Object.keys((call.input as { drafts: object }).drafts)
    reviewed.push(...pending)
    return { summary: "შემოწმებულია", posts: pending.map(postKey => ({postKey, issues: []})) }
  })
  for (let i = 0; i < 100 && !state.review; i++) {
    const result = await advancePostReview(run, state, reviewer)
    if (result) assert.equal(applyPostReview(state, result), "ready")
    else assert.equal(state.reviewProgress?.completed, reviewed.length)
    state = reload(state)
  }
  assert.deepEqual(reviewed, postKeys)
  assert.equal(state.reviewProgress, undefined)
  assert.deepEqual(state.review?.editorial?.posts.map(p => p.postKey), postKeys)
  assert.deepEqual(state.review?.issues, [])
})

test("a legacy week remains complete and identical copy across review batches is caught", async () => {
  const run = await completePlanningFixture(await planningFixture())
  run.payload.cadence = { facebook: 20, instagram: 0 }
  const payload = emptyPosts()
  let n = 0
  payload.outline = await createPostSchedule(run, checked(call => {
    const {batchAdditions} = call.input as {batchAdditions: {facebook: number}}
    return { ...scheduleFixture(), posts: Array.from({ length: batchAdditions.facebook }, () => post(++n)) }
  }))
  assert.equal(n, 20)
  payload.outline.posts.forEach((_, i) => { payload.copies["p" + (i + 1)] = copy(i === 19 ? 1 : i + 1) })
  const review = await reviewPosts(run, payload, checked(call => {
    if (call.step === "post_review") return { summary: "შემოწმებულია", issues: [] }
    assert.equal(call.step, "post_editorial")
    return editorialFixture((call.input as { posts: { postKey: string }[] }).posts.map(p => p.postKey))
  }))
  assert.equal(review.editorial?.posts.length, 20)
  assert.deepEqual(review.issues.map(i => i.postKey), ["p20"])
})
