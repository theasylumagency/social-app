import test from "node:test"
import assert from "node:assert/strict"
import { approvedWeeklyFixture } from "./publication-bundle-fixture"
import { materializeApprovedPost } from "../src/application/publishing/materialize-approved-post"
import { decodeSocialPublicationBundle } from "../src/application/publishing/publication-bundle-codec"
import { SOCIAL_CONTENT_MODES } from "../src/blueprints/social/tokens"
import { assembleContentBrief } from "../src/blueprints/social/content-brief-assembly"

function weekly(points: string[], approved = true) {
  const { run, posts } = approvedWeeklyFixture()
  posts.payload.outline!.posts[0]!.brief.points = points
  if (!approved) posts.approvedAt = null
  return materializeApprovedPost({ run, posts, postKey: "p1", channel: "facebook", contentMode: SOCIAL_CONTENT_MODES.educational })
}

test("an approved weekly brief preserves zero or one supporting point through publication assembly and decoding", () => {
  for (const points of [[], ["One observation"]]) {
    const { schema, version, bundle } = weekly(points)
    const { contentBrief, reviewDecision } = decodeSocialPublicationBundle(schema, version, bundle)
    assert.deepEqual(contentBrief.supportingPoints, points)
    assert.equal(contentBrief.keyTakeaway, "A clear takeaway")
    assert.equal(reviewDecision.decision, "approved")
    assert.throws(() => assembleContentBrief({
      ...contentBrief, proposal: { ...contentBrief, evidenceKeys: [] }, evidenceReferences: [],
    }), /must contain 2-5 items/)
  }
})

test("optional weekly points preserve approval, count and non-blank requirements", () => {
  assert.throws(() => weekly([], false), /Only an approved weekly post/)
  assert.throws(() => weekly([" "]), /non-empty string/)
  assert.throws(() => weekly(Array(6).fill("Too many")), /must contain 0-5 items/)
})
