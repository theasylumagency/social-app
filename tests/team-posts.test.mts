import test from "node:test"
import assert from "node:assert/strict"
import { createPostSchedule, reviewPosts, writePost } from "../src/application/weekly-planning/posts"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { applyPostReview, validatePostConsiderations, type PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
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

test("directed copy gets one evidence-based final read, with no critic or creative ratings", async () => {
  const run = await completePlanningFixture(await planningFixture())
  const payload = directed(run.brandId)
  payload.outline = planned()
  const copy = copyFixture()
  copy.variants.length = 1
  const issue = {
    kind: "fact", observedText: "დღეს ათასმა ადამიანმა გვესტუმრა.",
    basis: "ნახვების რიცხვი ვიზიტორთა რაოდენობას არ ადასტურებს.",
    repairInstruction: "ფეისბუქის ტექსტიდან ამოიღეთ დაუდასტურებელი რაოდენობა.",
  }
  copy.variants[0]!.caption += " " + issue.observedText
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
    assert.equal(call.version, "directed-review-v5")
    assert.match(call.prompt, /No new creative judgement/)
    assert.match(call.prompt, /Georgian case/)
    assert.match(call.prompt, /permissions/)
    assert.match(call.prompt, /outstanding conditions/)
    assert.doesNotMatch(call.prompt, /assessed separately|Rate brandFidelity/)
    assert.match(JSON.stringify(call.input), /გაიგოს, ვისი გვერდია/)
    assert.match(call.prompt, /channel author owns the final creative choice/)
    assert.match(call.prompt, /overlapping titles alone are never defects/)
    assert.doesNotMatch(call.prompt, /optional suggestion to shorten/)
    const input = call.input as { preparation: unknown[]; postContexts: { publicFacts: unknown[]; eligibleProof: unknown[] }[] }
    assert.ok(input.preparation.length)
    assert.deepEqual(input.postContexts[0]?.publicFacts, [])
    assert.deepEqual(input.postContexts[0]?.eligibleProof, [])
    const report = (patch: object = {}, postKey = "p1") => ({
      summary: "გადასამოწმებელია", posts: [{ postKey, issues: [{ ...issue, ...patch }] }],
    })
    assert.ok(validateSchema(report({ kind: "readability" }), call.schema).length)
    assert.ok(call.validate!(report({ kind: "commission", basis: commission.reaction })).length)
    assert.ok(validateSchema(report({ kind: "CTAQuality" }), call.schema).length)
    assert.ok(call.validate!(report({ observedText: "გამოგონილი ციტატა" })).length)
    assert.ok(call.validate!(report({ kind: "languageRule" })).length)
    assert.ok(call.validate!(report({ kind: "operatingRule" })).length)
    assert.ok(call.validate!(report({}, "p2")).length)
    assert.ok(call.validate!({ ...report(), posts: [] }).length)
    return report()
  }), async () => { throw Error("unexpected jury") })
  assert.deepEqual(seen, ["post_review"])
  assert.equal(reviewed.issues[0]?.severity, "blocking")
  assert.deepEqual(reviewed.editorial?.posts[0]?.dimensions, [])
  assert.deepEqual(reviewed.editorial?.posts[0]?.issues, [{ ...issue, dimension: "taskFit" }])
  assert.equal(reviewed.creative, undefined)
  assert.equal(applyPostReview(payload, reviewed), "writing")
  assert.deepEqual(payload.repairFeedback?.p1?.instructions, [issue.repairInstruction])
  assert.equal(payload.repairs, 1)
})

test("other workflows retain their independent safety and editorial records", async () => {
  const run = await completePlanningFixture(await planningFixture())
  const outline = scheduleFixture()
  outline.posts.length = 1
  const payload: PostsPayload = { outline, copies: { p1: copyFixture() }, review: null, repairs: 0 }
  const seen: string[] = []
  const review = await reviewPosts(run, payload, reason(call => {
    seen.push(call.step)
    return call.step === "post_review" ? { summary: "შემოწმებულია", issues: [] } : editorialFixture(["p1"])
  }))
  assert.deepEqual(seen, ["post_review", "post_editorial"])
  assert.deepEqual(review.editorial, editorialFixture(["p1"]))
})

test("resuming a held commission checks only the new draft and keeps earlier feedback and duplicate detection", async () => {
  const run = await completePlanningFixture(await planningFixture())
  const payload = directed(run.brandId)
  payload.outline = planned()
  const direction = { ...payload.creative!.directions[0]!, key: "c2", coreThought: "დაზიანების დეტალი" }
  payload.creative!.directions.push(direction)
  payload.ideaBank!.push({ ...payload.ideaBank![0]!, id: payload.creative!.id + "/c2", key: direction.key, raw: direction.coreThought })
  payload.outline.posts.push({ ...payload.outline.posts[0]!, creativeDirectionKey: "c2" })
  const copy = { variants: [copyFixture().variants[0]!] }
  payload.copies = { p2: structuredClone(copy), p1: copy }
  payload.retainedReview = {
    count: 1, review: { summary: "დასრულებულია", editorial: editorialFixture(["p1"]),
      issues: [{ postKey: "p1", severity: "advisory", message: "წინა შენიშვნა" }] },
  }
  const saved = structuredClone(payload.retainedReview)
  const seen: string[] = []
  const review = await reviewPosts(run, payload, reason(call => {
    seen.push(call.step)
    const input = call.input as { drafts: object; postContexts: { postKey: string }[]; preparation: { postKeys: string[] }[] }
    assert.deepEqual(Object.keys(input.drafts), ["p2"])
    assert.deepEqual(input.postContexts.map(p => p.postKey), ["p2"])
    assert.deepEqual(input.preparation.flatMap(t => t.postKeys), ["p2"])
    assert.ok(call.validate!({ summary: "შემოწმდა", posts: [{ postKey: "p1", issues: [] }] }).length)
    return { summary: "შემოწმდა", posts: [{ postKey: "p2", issues: [] }] }
  }))
  assert.deepEqual(seen, ["post_review"])
  assert.deepEqual(review.editorial?.posts.map(p => p.postKey), ["p1", "p2"])
  assert.deepEqual(review.issues[0], saved.review.issues[0])
  assert.ok(review.issues.some(i => i.postKey === "p2" && i.severity === "blocking"))
  assert.equal(applyPostReview(payload, review), "writing")
  assert.deepEqual(payload.copies, { p1: copy })
  assert.deepEqual(payload.retainedReview, saved)
})

test("a retry with no newly resolved commissions never reopens completed copy", async () => {
  const run = await completePlanningFixture(await planningFixture())
  const payload = directed(run.brandId)
  payload.outline = planned()
  payload.copies.p1 = { variants: [copyFixture().variants[0]!] }
  payload.retainedReview = { count: 1, review: { summary: "შემოწმებულია", issues: [] } }
  const noCall = async () => { throw Error("unexpected model call") }
  assert.deepEqual(await reviewPosts(run, payload, noCall), payload.retainedReview.review)
  payload.retainedReview.count = 2
  await assert.rejects(reviewPosts(run, payload, noCall), /Incomplete retained/)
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
