import assert from "node:assert/strict"
import test from "node:test"
import { createPostSchedule, writePost } from "../src/application/weekly-planning/posts"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import {
  independentPostScheduleSchema, minimumPurchaseSteps, validatePostConsiderations,
  type PostConsideration, type PostOutline, type PostsPayload,
} from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { preparationFixture } from "./weekly-preparation-fixture"
import { scheduleFixture, copyFixture } from "./weekly-posts-fixture"

const job = (purchaseStep: string | null, i = 0): PostOutline => {
  const post = scheduleFixture().posts[i]!
  return { ...post, channels: [post.channels[0]!], consideration: {
    readerInterest: "რა დარჩა ნაკერის მიღმა?", purchaseStep,
    boost: { decision: "observe", reason: "ჯერ შევაფასოთ პასუხები", signal: "შეკეთების შესახებ კითხვები", study: null },
    series: null,
  } }
}
const study: NonNullable<PostConsideration["boost"]["study"]> = {
  audience: "ჩანთის მფლობელები", question: "გვეკითხებიან თუ არა ვადებს?", stopRule: "შეჩერება შეთანხმებულ ვადაზე ან ხარჯის ზღვარზე.",
}
const reasoner = (respond: (request: BrandModelCall) => unknown): BrandReasoner => async <T,>(request: BrandModelCall) => {
  const result = respond(request)
  assert.deepEqual(validateSchema(result, request.schema), [])
  assert.deepEqual(request.validate?.(result), [])
  return result as T
}

test("F1 separates attention from two purchase paths without changing cadence or immutable posts", () => {
  const a = job("Ask about price"), b = job("Ask about lead time", 1), c = job(null, 2)
  const repeat = job(" ask   ABOUT price! ")
  assert.equal(minimumPurchaseSteps([], 0), 0)
  assert.equal(minimumPurchaseSteps([], 1), 1)
  assert.equal(minimumPurchaseSteps([], 7), 2)
  assert.equal(minimumPurchaseSteps([a, b], 4), 0)
  assert.equal(minimumPurchaseSteps([a, repeat], 2), 1)
  assert.deepEqual(validatePostConsiderations([], [a, b, c]), [])
  assert.deepEqual(validatePostConsiderations([], [a]), [])
  assert.ok(validatePostConsiderations([], [c]).length)
  assert.ok(validatePostConsiderations([], [a, repeat, c]).length)
  assert.ok(validatePostConsiderations([a], [repeat]).length)
  assert.deepEqual(validatePostConsiderations([a, b], [c]), [])
  const kept = scheduleFixture().posts
  assert.equal(minimumPurchaseSteps(kept, 1), 1)
  assert.deepEqual(validatePostConsiderations(kept, [a]), [])
  assert.ok(validatePostConsiderations([], kept).length)
})

test("F1 schema requires bounded advice and a series decision, never campaign authority", () => {
  const schema = independentPostScheduleSchema(null, false, true)
  const a = job("მოითხოვოს დათვალიერება")
  const outline = { ...scheduleFixture(), posts: [a] }
  const guidance = a.consideration!
  guidance.boost.decision = "test"
  assert.ok(validatePostConsiderations([], [a]).length)
  guidance.boost.study = study
  guidance.series = { next: "ნაკერის უკანა მხარე", continueWhen: "დამატებითი სახის კვალს იკითხავენ", closeWhen: "კითხვას სრულად ვუპასუხებთ" }
  assert.deepEqual(validatePostConsiderations([], [a]), [])
  assert.deepEqual(validateSchema(outline, schema), [])
  assert.ok(validateSchema(outline, independentPostScheduleSchema()).length)
  assert.ok(validateSchema({ ...outline, posts: [{ ...a, consideration: { ...guidance, approved: true } }] }, schema).length)
  guidance.series.closeWhen = ""
  assert.ok(validateSchema(outline, schema).length)
  guidance.boost.decision = "skip"
  assert.ok(validatePostConsiderations([], [a]).length)
  const legacy = { ...a }
  delete legacy.consideration
  assert.deepEqual(validateSchema({ ...outline, posts: [legacy] }, independentPostScheduleSchema()), [])
  assert.ok(validateSchema({ ...outline, posts: [legacy] }, schema).length)
})

test("F1 passes only eligible pitch evaluations to planning and keeps guidance out of the public writer", async () => {
  const run = await completePlanningFixture(await planningFixture())
  run.payload.cadence = { facebook: 1, instagram: 0 }
  const payload = preparationFixture(run.brandId)
  payload.outline = null
  const assessment = { human: 5, commercial: 3, anchor: "შიდა ნაკერი", strength: 2, series: null }
  // Stand-in for a previously persisted, independently sealed decision.
  const saved = {
    scores: [{ key: "c1", ...assessment }, { key: "c2", ...assessment, anchor: "INELIGIBLE" }],
    strategyAudit: [], jury: "SEALED",
  }
  payload.f1 = saved as unknown as NonNullable<PostsPayload["f1"]>
  const post = job("PRIVATE_PATH")
  post.creativeDirectionKey = "c1"
  post.preparationFallback = "დავტოვოთ მხოლოდ ზოგადი ამოცანა."
  post.consideration!.boost = { decision: "test", signal: "PRIVATE_SIGNAL", reason: "PRIVATE_REASON", study }
  const output = { ...scheduleFixture(), posts: [post] }
  payload.outline = await createPostSchedule(run, reasoner(request => {
    const input = request.input as { minimumNewPurchaseSteps: number; strategicReasons: { assessment: unknown }[] }
    assert.equal(input.minimumNewPurchaseSteps, 1)
    assert.deepEqual(input.strategicReasons[0]?.assessment, assessment)
    assert.doesNotMatch(JSON.stringify(input), /INELIGIBLE|SEALED/)
    assert.match(request.prompt, /Do not require an organic threshold/)
    assert.ok(request.validate!({ ...output, posts: [{ ...post, consideration: { ...post.consideration, purchaseStep: null } }] }).length)
    return output
  }), payload)
  await writePost(run, payload, "p1", reasoner(request => {
    assert.doesNotMatch(JSON.stringify(request.input), /PRIVATE_|INELIGIBLE|SEALED|stopRule/)
    return { variants: copyFixture().variants.slice(0, 1) }
  }))
  const previous = { ...payload }
  run.payload.cadence = { facebook: 2, instagram: 0 }
  const revised = await createPostSchedule(run, reasoner(request => {
    assert.equal((request.input as { minimumNewPurchaseSteps: number }).minimumNewPurchaseSteps, 1)
    return { ...output, posts: [{ ...job("ახალი ნივთის დათვალიერება", 1), creativeDirectionKey: null, preparationFallback: null }] }
  }), previous)
  assert.deepEqual(revised.posts[0]!.consideration, post.consideration)
})
