import assert from "node:assert/strict"
import test from "node:test"
import { evaluateWeek, type WeeklySnapshot } from "../src/application/publishing/autopilot-policy"
import { preparationView, recordPreparation } from "../src/application/weekly-planning/preparation"
import { preparationFixture } from "./weekly-preparation-fixture"
import { copyFixture, editorialFixture, scheduleFixture } from "./weekly-posts-fixture"

const since = new Date("2026-10-05T07:00:00Z")
const now = new Date("2026-10-05T08:00:00Z")

function fixture(): WeeklySnapshot {
  const week = "2026-10-05"
  return {
    id: "run", brandId: "brand", ownerId: "owner", version: 1, week, changed: false,
    payload: {
      founderPosts: true, manualPostDrafts: true, plannedOn: week, socialStrategy: { id: "strategy" },
      basis: { sessionId: "session", revision: 2, payload: { understanding: { summary: "SaaS", offers: [] } } },
      plan: { brandId: "brand", startsOn: week, state: "awaitingReview" }, review: { concerns: [] },
    } as unknown as WeeklySnapshot["payload"],
    batch: { outline: scheduleFixture(), copies: { p1: copyFixture(), p2: copyFixture(), p3: copyFixture() }, repairs: 0,
      review: { summary: "შემოწმებულია", issues: [], editorial: editorialFixture() } },
    written: ["p1", "p2", "p3"], reviewed: ["p1", "p2", "p3"], scheduled: [],
    assets: ["p1", "p2", "p3"].map(postKey => ({
      id: postKey + "-asset", postKey, slot: 0, width: 1080, height: 1350, name: "photo.webp", digest: "hash",
    })),
  }
}

const evaluate = (run: WeeklySnapshot) => evaluateWeek(run, since, now, [])
const first = (run: WeeklySnapshot) => evaluate(run).find(c => c.key === "p1")!
test("reviewed Instagram placements follow the weekly dates and exclude other channels, old, free or already scheduled posts", () => {
  const run = fixture()
  assert.deepEqual(evaluate(run).map(c => c.reason), [null, null, null])
  assert.equal(first(run).due.toISOString(), "2026-10-05T14:00:00.000Z")
  assert.equal(evaluateWeek(run, first(run).due, first(run).due, []).length, 2)
  run.batch.outline!.posts[0]!.channels.pop()
  run.scheduled = ["p2"]
  assert.deepEqual(evaluate(run).map(c => c.key), ["p3"])
  run.written = []
  assert.deepEqual(evaluate(run), [])
  run.written = ["p3"]
  run.batch.outlineOnly = true
  assert.deepEqual(evaluate(run), [])
})

test("hold absent, incomplete or disputed checks, without censoring unrelated posts or taste advice", () => {
  const run = fixture()
  run.batch.review!.issues = [{ postKey: "p1", severity: "advisory", message: "მეტი იუმორი მოუხდებოდა" }]
  assert.equal(first(run).reason, null)
  run.batch.review!.issues[0]!.message = "საჭიროა ბრენდის მფლობელის თანხმობა"
  assert.match(first(run).reason!, /გუნდმა/)
  assert.equal(evaluate(run)[1]!.reason, null)
  run.batch.review!.issues = [{ postKey: "p1", severity: "blocking", message: "ფაქტი" }]
  assert.ok(first(run).reason)
  run.batch.review!.issues = []
  run.batch.review!.summary = "ბიზნესის მფლობელისთვის გასაგები ტექსტია"
  assert.equal(first(run).reason, null)
  run.batch.review!.editorial!.posts[0]!.dimensions[0]!.note = "საჭიროა თანხმობა"
  assert.ok(first(run).reason)
  run.batch.review!.editorial = editorialFixture()
  run.batch.review!.editorial!.posts[0]!.dimensions.pop()
  assert.ok(first(run).reason)
  run.batch.review!.editorial = editorialFixture()
  run.reviewed = []
  assert.ok(first(run).reason)
  run.reviewed = run.written
  run.changed = true
  assert.ok(first(run).reason)
  run.changed = false
  run.batch.review = null
  assert.ok(first(run).reason)
})

test("public promises, money, sensitive topics, personal data and unverifiable facts require owner attention", () => {
  const run = fixture()
  const copy = run.batch.copies.p1!.variants[1]!
  for (const caption of ["ფასდაკლება 20%", "შედეგს გარანტირებულად მიიღებთ", "კურსი ღირს 20₾", "დაგიბრუნებთ თანხას",
    "არჩევნებზე მიეცი ხმა", "პირადი ნომერი 01010101010", "კლიენტის ფოტო", "მომხმარებლის ამბავი",
    "აქცია მხოლოდ დღეს", "დასაზუსტებელია", "We guarantee delivery"]) {
    copy.caption = caption
    assert.ok(first(run).reason, caption)
  }
  copy.caption = "ლეღვის მურაბა და ლურჯი ყველი. წესრიგი ქაოსში. შენი რეაქცია?"
  assert.equal(first(run).reason, null)
  const day = run.week
  const mourning = { id: "urgent", title: "გლოვის დღე", start: day, end: day, source: "https://example.test", regions: [] }
  assert.ok(evaluateWeek(run, since, now, [mourning])[0]!.reason)
  assert.ok(evaluateWeek(run, since, now, null)[0]!.reason)
})

test("media, captions, destination and risk signals bind the version, with no dependence on polling time", () => {
  const run = fixture()
  const baseline = first(run)
  assert.equal(baseline.version, evaluateWeek(run, since, new Date(+now + 900000), [])[0]!.version)
  run.batch.copies.p1!.variants[1]!.caption = "სხვა ტექსტი"
  const revised = first(run)
  assert.notEqual(revised.version, baseline.version)
  run.assets[0]!.digest = "changed"
  assert.notEqual(first(run).version, revised.version)
  run.assets.shift()
  assert.ok(first(run).reason)
  assert.ok(first(run).awaitingMedia)
  run.batch.review!.issues.push({ postKey: "p1", severity: "blocking", message: "შეჩერდეს" })
  assert.ok(first(run).reason)
  assert.ok(!first(run).awaitingMedia)
  run.batch.outline!.posts[1]!.format = "reel"
  assert.match(evaluate(run)[1]!.reason!, /ხელით/)
})

test("conditional creative concepts need revision-bound evidence, including original media permissions", () => {
  const run = fixture()
  run.batch = preparationFixture(run.brandId)
  run.batch.review!.editorial = editorialFixture()
  assert.ok(first(run).reason)
  const tasks = preparationView(run, run.batch, run.assets, now.toISOString())
  for (const task of tasks) {
    const receipt = recordPreparation(run, run.batch, run.assets, task.revision, "წყარო შემოწმებულია", now.toISOString())
    assert.ok(receipt)
    run.batch.preparationEvidence = receipt
  }
  assert.equal(first(run).reason, null)
  run.assets[0]!.id = "replacement"
  assert.ok(first(run).reason)
  const photo = fixture()
  photo.batch.outline!.posts[0]!.visual.source = "client_original"
  assert.match(first(photo).reason!, /ორიგინალი/)
})

test("a carousel needs ordered, complete attachments and reviewed copy for every slide", () => {
  const run = fixture()
  const post = run.batch.outline!.posts[0]!
  post.format = "carousel"
  post.visual.frames.push("მეორე")
  for (const variant of run.batch.copies.p1!.variants) {
    variant.frames = ["პირველი", "მეორე"].map(heading => ({ heading, body: "" }))
  }
  assert.ok(first(run).reason)
  assert.ok(first(run).awaitingMedia)
  run.assets.unshift({ ...run.assets[0]!, id: "second", slot: 1 })
  assert.equal(first(run).reason, null)
  assert.deepEqual(first(run).assetIds, ["p1-asset", "second"])
  run.batch.copies.p1!.variants[1]!.frames[1]!.body = "20% ფასდაკლება"
  assert.ok(first(run).reason)
})
