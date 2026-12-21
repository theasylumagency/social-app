import { buildIdeaBank, IDEA_CHECKS, type IdeaReview } from "../src/blueprints/social/ideas"
import type { PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { creativeFixture } from "./creative-fixture"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"

export function preparationFixture(brandId: string, production = false): PostsPayload {
  const creative = creativeFixture()
  creative.mode = "open"
  creative.directions = creative.directions.slice(0, 1)
  const review: IdeaReview = {
    key: "c1", checks: [...IDEA_CHECKS], signals: [], revisitOn: null, insightBasis: "assumed", measurementScope: "campaign",
    strategy: { priority: "use", purpose: "საუბარი", rationale: "კითხვები" },
    components: {
      insight: "დეტალის შენარჩუნება", frame: "ნაკერის ფოტო", moment: null, audience: null,
      product: "ჩანთა", measurement: "კვირის კითხვები", cta: null,
      claims: production ? [] : [{ kind: "explicit", text: "ვაფასებთ ფოტოთი.", type: "other", evidenceRef: null }],
    },
    findings: production ? [{ component: "frame", reason: "production_check", note: "მოიპოვეთ თანხმობა.", fix: null }] : [],
  }
  const ideaBank = buildIdeaBank({ brandId, reviews: [review], directions: creative.directions, explorationId: creative.id, at: "2026-01-01T00:00:00Z" })
  const outline = scheduleFixture()
  for (const post of outline.posts.slice(0, 2)) {
    post.creativeDirectionKey = "c1"
    post.preparationFallback = "შევცვალოთ თემა."
    post.dayOffset = 2
  }
  return { creative, ideaBank, outline, copies: { p1: copyFixture(), p2: copyFixture(), p3: copyFixture() }, repairs: 0, review: { summary: "მზადაა", issues: [] } }
}
