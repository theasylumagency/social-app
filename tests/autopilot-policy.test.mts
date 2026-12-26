import assert from "node:assert/strict"
import test from "node:test"
import { evaluateWeek, type WeeklySnapshot } from "../src/application/publishing/autopilot-policy"
import { preparationView, recordPreparation } from "../src/application/weekly-planning/preparation"
import { operatingRuleScope } from "../src/core/domain/operating-policy"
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

test("the owner can decide a single price or editorial question without putting the whole week on hold", () => {
  const run = fixture()
  const original = evaluate(run)
  run.batch.copies.p1!.variants[1]!.caption = "შაბათამდე კურსის ღირებულებაა 25 ₾."
  assert.equal(first(run).needsApproval, true)
  run.batch.review!.summary = "პირველი პოსტის ფასზე საჭიროა დამკვეთის დასტური."
  run.batch.review!.issues = [{ postKey: "p1", severity: "blocking", message: "ფასდაკლების ვადა დაადასტურე." }]
  const posts = evaluate(run)
  assert.equal(posts[0]!.needsApproval, true)
  assert.match(posts[0]!.reason!, /დასტურ/)
  assert.deepEqual(posts.slice(1), original.slice(1))
  run.batch.review!.summary = "P1 საჭიროებს დამკვეთის დასტურს, P2 და P3 მზადაა."
  assert.deepEqual(evaluate(run).slice(1), original.slice(1))
  run.batch.review!.issues[0]!.message = "ფასდაკლების ოდენობა დაადასტურე."
  assert.notEqual(first(run).version, posts[0]!.version)
  run.batch.review!.issues = []
  run.batch.review!.summary = "P2 საჭიროებს დამკვეთის თანხმობას."
  assert.equal(evaluate(run)[1]!.needsApproval, true)
  assert.deepEqual(evaluate(run)[2], original[2])
})

test("confirmation binds the scoped direction even if two questions render the same public message", () => {
  const run = fixture()
  const before = evaluate(run)
  run.payload.review!.concerns.push({ directionKeys: ["d2"], severity: "advisory", message: "დაადასტურე ფასი 100 ₾." })
  const v1 = evaluate(run)
  assert.equal(v1[1]!.needsApproval, true)
  assert.deepEqual(v1[0], before[0])
  assert.deepEqual(v1[2], before[2])
  run.payload.review!.concerns[0]!.message = "დაადასტურე ფასი 125 ₾."
  const v2 = evaluate(run)
  assert.equal(v1[1]!.reason, v2[1]!.reason)
  assert.notEqual(v1[1]!.version, v2[1]!.version)
  run.payload.review!.concerns.push({ directionKeys: ["d1"], severity: "blocking", message: "შეცვალე ტექსტი." })
  assert.deepEqual(evaluate(run)[1], v2[1])
  assert.ok(!first(run).needsApproval)
})

test("a confirmable offer cannot override independent blockers or missing evidence", () => {
  const hold = (run: WeeklySnapshot) => {
    const c = first(run)
    assert.ok(c.reason)
    assert.ok(!c.needsApproval)
  }
  const priced = () => {
    const run = fixture()
    run.batch.copies.p1!.variants[1]!.caption = "ფასდაკლება 20% · საფასური 100₾."
    return run
  }
  const unsafe = priced()
  const variant = unsafe.batch.copies.p1!.variants[1]!
  for (const detail of ["პირადი ნომერი 01010101010", "კლიენტის ფოტო", "თანხა დასაზუსტებელია", "{{date}}",
    "არჩევნებზე მიეცი ხმა", "#მეტი ".repeat(31), "x".repeat(2201)]) {
    variant.caption = "ფასდაკლება 20%. " + detail
    hold(unsafe)
  }
  const missing = priced()
  missing.assets.shift()
  hold(missing)
  assert.ok(!first(missing).awaitingMedia)
  const photo = priced()
  photo.batch.outline!.posts[0]!.visual.source = "client_original"
  hold(photo)
  const malformed = priced()
  malformed.batch.review!.issues.push({ postKey: "p1", severity: "advisory", message: "გადაამოწმე ფასი." })
  malformed.batch.review!.editorial!.posts[0]!.dimensions.pop()
  hold(malformed)
  const unavailable = priced()
  unavailable.reviewed = ["p2","p3"]
  hold(unavailable)
  const restricted = priced()
  restricted.batch.operatingRules = [{
    id: "price", revision: 1, status: "active", sourceNoteId: "n", supersededBy: null, activatedAt: now.toISOString(),
    deactivatedAt: null, kind: "price", effect: "forbid", parameter: null, directive: "ფასი არ მიუთითო.",
    scope: operatingRuleScope({ channel: "instagram" }),
  }]
  hold(restricted)
  const day = restricted.week
  const mourning = { id: "urgent", title: "გლოვის დღე", start: day, end: day, source: "https://example.test", regions: [] }
  for (const declarations of [[mourning], null]) {
    const post = evaluateWeek(priced(), since, now, declarations)[0]!
    assert.ok(post.reason)
    assert.ok(!post.needsApproval)
  }
})
