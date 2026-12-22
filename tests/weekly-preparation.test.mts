import assert from "node:assert/strict"
import test from "node:test"
import { preparationView, recordPreparation, requirePostPreparation } from "../src/application/weekly-planning/preparation"
import { preparationFixture } from "./weekly-preparation-fixture"
import { planningFixture } from "./weekly-planning-fixture"

const run = { id: "run", brandId: "brand", ownerId: "owner", version: 1, week: "2026-12-21" }
const asset = { id: "asset", postKey: "p1", slot: 0, width: 100, height: 100, name: "test.webp" }
const note = "მომსახურების პირობები გადამოწმებულია მენეჯერთან."

test("same-day checks and originals use the saved planning day and retain the exact dispatch receipt", async () => {
  const planned = { ...run, payload: (await planningFixture()).payload, visualBrand: null }
  planned.payload.plannedOn = "2026-12-22"
  const payload = preparationFixture(run.brandId)
  const posts = payload.outline!.posts
  posts[0]!.dayOffset = posts[1]!.dayOffset = 1
  posts[0]!.visual.source = posts[2]!.visual.source = "client_original"
  const at = "2026-12-22T09:00:00Z", later = "2027-01-01T00:00:00Z"
  const tasks = preparationView(planned, payload, [asset], at)
  assert.deepEqual(tasks.map(t => t.deadline), ["2026-12-22", "2026-12-22", "2026-12-24"])
  assert.deepEqual(tasks[0]!.postKeys, ["p1", "p2"])
  assert.deepEqual(preparationView(planned, payload, [asset], later), tasks)
  assert.deepEqual(preparationView(run, payload, [asset], at).map(t => t.revision), tasks.map(t => t.revision))
  for (const task of tasks.filter(t => t.postKeys.includes("p1"))) {
    payload.preparationEvidence = recordPreparation(planned, payload, [asset], task.revision, note, at)!
  }
  const receipt = preparationView(run, payload, [asset], later).find(t => t.id === "p1-original")
  assert.equal(receipt?.answer, note)
  assert.equal(preparationView(run, payload, [], later).find(t => t.id === "p1-original")?.answer, null)
  planned.payload.plannedOn = "2026-12-26"
  assert.deepEqual(preparationView(planned, payload, [asset], later).map(t => t.deadline),
    ["2026-12-22", "2026-12-22", "2026-12-25"])
})

test("one private answer covers identical checks and only the current selected posts", () => {
  const payload = preparationFixture(run.brandId)
  const tasks = preparationView(run, payload, [])
  assert.equal(tasks.length, 1)
  const task = tasks[0]!
  assert.deepEqual(task.postKeys, ["p1", "p2"])
  assert.throws(() => requirePostPreparation(run, payload, [], "p1"))
  requirePostPreparation(run, payload, [], "p3")
  assert.equal(recordPreparation(run, payload, [], task.revision, "   "), null)
  payload.preparationEvidence = recordPreparation(run, payload, [], task.revision, note)!
  requirePostPreparation(run, payload, [], "p2")
  assert.equal(preparationView(run, payload, [asset])[0]?.answer, null)
  assert.equal(preparationView({ ...run, version: 2 }, payload, [])[0]?.answer, null)
  assert.equal(preparationView({ ...run, ownerId: "other" }, payload, [])[0]?.answer, null)
  const otherBrand = preparationView({ ...run, brandId: "other" }, payload, [])[0]!
  assert.equal(otherBrand.invalid, true)
  assert.equal(recordPreparation({ ...run, brandId: "other" }, payload, [], otherBrand.revision, note), null)
  payload.copies.p3!.variants[0]!.caption = "unrelated"
  requirePostPreparation(run, payload, [], "p1")
  payload.copies.p2!.variants[0]!.caption = "changed"
  assert.throws(() => requirePostPreparation(run, payload, [], "p1"))
  assert.equal(recordPreparation(run, payload, [], task.revision, note), null)
})

test("production evidence is attached to individual media, revocable and cannot override a hard stop", () => {
  const payload = preparationFixture(run.brandId, true)
  const tasks = preparationView(run, payload, [])
  assert.equal(tasks.length, 2)
  assert.ok(tasks[0]?.needsMedia)
  assert.equal(recordPreparation(run, payload, [], tasks[0]!.revision, note), null)
  const { revision } = preparationView(run, payload, [asset])[0]!
  payload.preparationEvidence = recordPreparation(run, payload, [asset], revision, note)!
  requirePostPreparation(run, payload, [asset], "p1")
  assert.throws(() => requirePostPreparation(run, payload, [asset], "p2"))
  assert.throws(() => requirePostPreparation(run, payload, [{ ...asset, id: "replaced" }], "p1"))
  assert.deepEqual(recordPreparation(run, payload, [asset], revision, null), {})
  payload.ideaBank![0]!.verdict.state = "blocked"
  const blocked = preparationView(run, payload, [asset])[0]!
  assert.ok(blocked.invalid)
  assert.equal(recordPreparation(run, payload, [asset], blocked.revision, note), null)
  assert.throws(() => requirePostPreparation(run, payload, [asset], "p1"))
})
