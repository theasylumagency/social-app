import assert from "node:assert/strict"
import test from "node:test"
import { emptyPosts } from "../src/blueprints/social/weekly-planning/posts"
import { preparationView, recordPreparation } from "../src/application/weekly-planning/preparation"
import { scheduledVisualHold, type VisualReviewSnapshot } from "../src/application/publishing/visual-review"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"

const at = "2026-12-21T14:12:00.000Z"
function fixture(): VisualReviewSnapshot {
  const outline = scheduleFixture()
  delete outline.posts[0]!.visual.source
  return {
    run: { id: "run", brandId: "brand", ownerId: "owner", version: 1, week: "2026-12-21",
      visualBrand: { summary: "მხატვრის ნამუშევრები", offers: [] } },
    key: "p1", payload: { ...emptyPosts(), outline, copies: { p1: copyFixture() } },
    assets: [{ id: "frozen", name: "original.webp", width: 800, height: 1000, postKey: "p1", slot: 0 }],
  }
}
test("a queued legacy art post is held until the exact scheduled original is confirmed", () => {
  const snapshot = fixture()
  const { run, assets } = snapshot
  const payload = snapshot.payload!
  const ids = ["frozen"]
  assert.ok(scheduledVisualHold(snapshot, ids, at))
  const revision = preparationView(run, payload, assets, at)[0]!.revision
  payload.preparationEvidence = recordPreparation(run, payload, assets, revision, "ავტორმა დაადასტურა.", at)!
  assert.equal(scheduledVisualHold(snapshot, ids, at), null)
  assert.ok(scheduledVisualHold(snapshot, [], at))
  assert.ok(scheduledVisualHold(snapshot, ["different"], at))
  assert.ok(scheduledVisualHold({ ...snapshot, assets: [] }, ids, at))
  assert.ok(scheduledVisualHold({ ...snapshot, assets: [{ ...assets[0]!, slot: 1 }] }, ids, at))
  assert.ok(scheduledVisualHold({ ...snapshot, assets: [{ ...assets[0]!, postKey: "p2" }] }, ids, at))
  assert.ok(scheduledVisualHold({ ...snapshot, assets: [{ ...assets[0]!, name: "AI-0123abcd.webp" }] }, ids, at))
  assert.ok(scheduledVisualHold({ ...snapshot, assets: [{ ...assets[0]!, id: "new" }] }, ["new"], at))
})
test("ordinary illustrative posts and text do not inherit original-media holds", () => {
  const snapshot = fixture()
  snapshot.run.visualBrand = { summary: "აგროტექნიკა", offers: [] }
  assert.equal(scheduledVisualHold(snapshot, ["frozen"], at), null)
  snapshot.payload!.outline!.posts[0]!.visual.source = "client_original"
  assert.ok(scheduledVisualHold(snapshot, ["frozen"], at))
  snapshot.payload!.outline!.posts[0]!.format = "text"
  assert.equal(scheduledVisualHold(snapshot, [], at), null)
})
test("dispatch projects the selected copy only without inheriting another idea's approval", () => {
  const { run, assets, key, payload } = fixture()
  payload!.ideaBank = []
  payload!.copies.p2 = copyFixture()
  const revision = preparationView(run, payload!, assets, at).find(t => t.id === "p1-original")!.revision
  const evidence = recordPreparation(run, payload!, assets, revision, "ავტორმა დაადასტურა.", at)!
  const projected = { run, assets, key, payload: { ...emptyPosts(), ideaBank: [], outline: payload!.outline,
    preparationEvidence: evidence, copies: { p1: payload!.copies.p1! } } }
  assert.equal(scheduledVisualHold(projected, ["frozen"], at), null)
  projected.payload.copies.p1.variants[0]!.caption = "changed"
  assert.ok(scheduledVisualHold(projected, ["frozen"], at))
})
