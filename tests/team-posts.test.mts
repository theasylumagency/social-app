import test from "node:test"
import assert from "node:assert/strict"
import { createPostSchedule, reviewPosts, writePost } from "../src/application/weekly-planning/posts"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { validatePostConsiderations, type PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { resizePostSchedule } from "../src/blueprints/social/weekly-planning/cadence"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { copyFixture, editorialFixture, scheduleFixture } from "./weekly-posts-fixture"
import { preparationFixture } from "./weekly-preparation-fixture"

const signal = "რამდენი ადამიანი ეწვევა გვერდს კვირის განმავლობაში?"
const commission = { channel: "facebook", directionKey: "d1", purpose: "interest", reaction: "გაიგოს, ვისი გვერდია", signal } as const
function directed(brand: string): PostsPayload {
  const payload = preparationFixture(brand, true)
  payload.creative!.mode = "directed"
  payload.creative!.directions[0]!.commission = commission
  payload.outline = null
  payload.copies = {}
  return payload
}
function planned() {
  const result = scheduleFixture()
  result.posts = result.posts.slice(0, 1)
  const first = result.posts[0]!
  first.channels = [first.channels[0]!]
  first.creativeDirectionKey = "c1"
  first.preparationFallback = "გადავდოთ გამოქვეყნება."
  first.consideration = {
    readerInterest: "ძველი ნივთის ისტორია", purchaseStep: null, series: null,
    boost: { decision: "observe", reason: "დავაკვირდეთ ინტერესს", signal, study: null },
  }
  return result
}
const reason = (reply: (call: BrandModelCall) => unknown): BrandReasoner => async <T,>(call: BrandModelCall) => {
  const value = reply(call)
  assert.deepEqual(validateSchema(value, call.schema), [])
  assert.deepEqual(call.validate?.(value), [])
  return value as T
}

test("the planner cannot discard or reassign an interest commission or silently introduce sales pressure", async () => {
  const run = await completePlanningFixture(await planningFixture())
  run.payload.cadence = { facebook: 1, instagram: 0 }
  const payload = directed(run.brandId)
  await createPostSchedule(run, reason(call => {
    assert.doesNotMatch(call.prompt, /minimumNewPurchaseSteps|independent raw ideas|Use null only/)
    assert.equal("minimumNewPurchaseSteps" in (call.input as object), false)
    const original = planned()
    const p = original.posts[0]!
    for (const patch of [{ creativeDirectionKey: null }, { directionKey: "d2" }, { preparationFallback: null },
      { consideration: { ...p.consideration!, purchaseStep: "მოითხოვეთ ფასი" } },
      { consideration: { ...p.consideration!, boost: { ...p.consideration!.boost, signal: "შეკვეთები" } } }])
      assert.ok(call.validate!({ ...original, posts: [{ ...p, ...patch }] }).length)
    assert.ok(validatePostConsiderations([], [p, p], payload.creative!).length)
    assert.ok(validatePostConsiderations([], [{ ...p, channels: [{ channel: "instagram", reason: "ტესტი" }] }], payload.creative!).length)
    assert.ok(validatePostConsiderations([], [], payload.creative!).length)
    const sale = structuredClone(payload.creative!)
    sale.directions[0]!.commission!.purpose = "sale"
    assert.deepEqual(validatePostConsiderations([], [{ ...p, consideration: { ...p.consideration!, purchaseStep: "მოითხოვეთ ფასი" } }], sale), [])
    return original
  }), payload)
  payload.ideaBank = []
  await assert.rejects(createPostSchedule(run, async () => { throw Error("unexpected model call") }, payload), /unreviewed/)
})

test("directed copy preserves the concept and goes through safety and editorial checks without a second jury", async () => {
  const run = await completePlanningFixture(await planningFixture())
  const payload = directed(run.brandId)
  payload.outline = planned()
  const copy = copyFixture()
  copy.variants.length = 1
  payload.copies.p1 = await writePost(run, payload, "p1", reason(call => {
    assert.deepEqual((call.input as { creativeDirection: { commission: unknown } }).creativeDirection.commission,
      {channel: commission.channel, reaction: commission.reaction, purpose: commission.purpose})
    assert.doesNotMatch(call.prompt, /80–180/)
    assert.match(call.prompt, /non-sales/)
    return copy
  }))
  const seen: string[] = []
  const reviewed = await reviewPosts(run, payload, reason(call => {
    seen.push(call.step)
    assert.match(call.prompt, /No new creative judgement/)
    assert.match(JSON.stringify(call.input), /გაიგოს, ვისი გვერდია/)
    return call.step === "post_editorial" ? editorialFixture(["p1"]) : {
      summary: "გადასამოწმებელია", issues: [{ postKey: "p1", severity: "blocking", message: "დაუდასტურებელი ფაქტი" }],
    }
  }), async () => { throw Error("unexpected jury") })
  assert.deepEqual(seen, ["post_review", "post_editorial"])
  assert.equal(reviewed.issues[0]?.severity, "blocking")
  assert.equal(reviewed.creative, undefined)
})

test("cadence preserves commissioned copy and commissions only new placements", () => {
  const payload = directed("brand")
  payload.outline = planned()
  payload.copies.p1 = { variants: [copyFixture().variants[0]!] }
  const grown = resizePostSchedule(payload, { facebook: 1, instagram: 1 })
  assert.ok(grown.payload.needsCommissions)
  assert.deepEqual(grown.payload.copies, payload.copies)
  assert.deepEqual(grown.payload.creative, payload.creative)
  const shrunk = resizePostSchedule(payload, { facebook: 0, instagram: 0 })
  assert.equal(shrunk.payload.needsCommissions, undefined)
  assert.deepEqual(shrunk.payload.creative!.directions, [])
  assert.deepEqual(shrunk.payload.ideaBank, [])
  assert.equal(payload.ideaBank!.length, 1)
})

test("a larger week commissions only the missing slot and keeps earlier work intact", async () => {
  const run = await completePlanningFixture(await planningFixture())
  run.payload.cadence = { facebook: 2, instagram: 0 }
  const previous = directed(run.brandId)
  previous.outline = planned()
  previous.copies.p1 = { variants: [copyFixture().variants[0]!] }
  const { payload } = resizePostSchedule(previous, run.payload.cadence)
  await assert.rejects(createPostSchedule(run, async () => { throw Error("early planner") }, payload), /unreviewed/)
  // Simulate a second independently checked commission added by finishTeam.
  const second = { ...payload.creative!.directions[0]!, key: "c2", coreThought: "მეორე ხედის ჩანაფიქრი" }
  payload.creative!.directions.push(second)
  payload.ideaBank!.push({ ...payload.ideaBank![0]!, id: payload.creative!.id + "/c2", key: second.key, raw: second.coreThought })
  delete payload.needsCommissions
  const scheduled = await createPostSchedule(run, reason(call => {
    const data = call.input as { creativeDirections: { key: string }[] }
    assert.deepEqual(data.creativeDirections.map(d => d.key), ["c2"])
    const addition = planned()
    const p = addition.posts[0]!
    p.creativeDirectionKey = "c2"
    p.brief = scheduleFixture().posts[1]!.brief
    p.title = "მეორე ხედი"
    assert.ok(call.validate!({ ...addition, posts: [{ ...p, creativeDirectionKey: "c1" }] }).length)
    return addition
  }), payload)
  assert.deepEqual(scheduled.posts.map(p => p.creativeDirectionKey), ["c1", "c2"])
  assert.deepEqual(scheduled.posts[0]!.brief, previous.outline.posts[0]!.brief)
  assert.deepEqual(payload.copies.p1, previous.copies.p1)
})

test("a missing CTA or unconventional structure cannot trigger another writing cycle", async () => {
  const { consolidatePostReviews } = await import("../src/blueprints/social/weekly-planning/post-editorial")
  const { applyPostReview } = await import("../src/blueprints/social/weekly-planning/posts")
  const payload = directed("brand")
  const editorial = editorialFixture(["p1"])
  for (const dimension of ["structure", "CTAQuality", "nonGenericity"] as const) {
    editorial.posts[0]!.issues.push({ dimension, observedText: "ფინალი", basis: "გემოვნება", repairInstruction: "შეცვლა" })
  }
  const review = consolidatePostReviews({ summary: "შემოწმდა", issues: [] }, editorial, true)
  assert.equal(review.issues.length, 3)
  assert.ok(review.issues.every(i => i.severity === "advisory"))
  assert.equal(applyPostReview(payload, review), "ready")
  assert.equal(payload.repairs, 0)
})

test("saved commissions are rechecked when a draft is prepared", async () => {
  const { preparationTasks } = await import("../src/blueprints/social/ideas/preparation")
  const payload = directed("brand")
  payload.outline = planned()
  const invalid = () => preparationTasks(payload, "2026-12-21", "brand", "2026-12-21T12:00:00Z").some(t => t.invalid)
  assert.equal(invalid(), false)
  payload.outline.posts[0]!.consideration!.purchaseStep = "გაყიდვა"
  assert.equal(invalid(), true)
  payload.outline.posts[0]!.consideration!.purchaseStep = null
  payload.outline.posts[0]!.creativeDirectionKey = null
  assert.equal(invalid(), true)
})
