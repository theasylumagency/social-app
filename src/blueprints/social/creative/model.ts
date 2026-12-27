import type { ProductionCapabilities } from "../weekly-planning/production"
import { SOCIAL_CHANNEL_NAMES } from "../../../core/domain/operating-policy"
import type { CommercialContext } from "../brand-discovery/commercial"
import type { AssortmentContext } from "../brand-discovery/assortment"
import { describeSituation, type AudienceSituation } from "./audience-research"
import type { culturalContext } from "../calendar"
import type { JsonSchema } from "../brand-discovery/schemas"
import { normalizeExcerpt, validateReferences } from "../brand-discovery/validation"
import type { PostChannel, PostCopy, PostOutline, PostsPayload, PostsReview } from "../weekly-planning/posts"

/** Ideas are private creative material, never facts, policy or publication authority. */
export type CreativeInput = CommercialContext & {
  business: string
  offers?: { name: string; description: string }[]
  observations?: string[]
  assortment?: AssortmentContext
  calendar?: ReturnType<typeof culturalContext>
  audiences: { name: string; situation: string }[]
  audienceHypotheses?: AudienceSituation[]
  platforms: PostChannel[]
  production?: Pick<ProductionCapabilities, "aiVideo" | "instagramVideoStory">
}
/** Index order is stable across a JSONB round trip. Never collapse different moments for the same buyer. */
export function creativeSituations(input: CreativeInput) {
  const seen = new Set<string>()
  const situations: (AudienceSituation | CreativeInput["audiences"][number])[] = [
    ...(input.audienceHypotheses ?? []).map(describeSituation),
    ...input.audiences.map(({ name, situation }) => ({ name, situation })),
  ]
  return situations.filter(s => {
    const identity = JSON.stringify(("moment" in s ? [s.name, s.moment, s.buyerDesire, s.kind, ...s.roles] : [s.name, s.situation]).map(normalizeExcerpt))
    if (seen.has(identity)) return false
    seen.add(identity)
    return true
  })
}
export type SituationWork = {
  input: CreativeInput
  results: Record<string, string[] | import("./f1").Pitch[]>
  /** Presence is a durable protocol choice. Old batches never switch mid-wave. */
  reflections?: Record<string, string>
}

export type CreativeConcept = {
  title: string
  coreThought: string
  whyAudienceCares: string
  mechanism: string
  manifestations: string[]
  platforms: PostChannel[]
}
export type CreativeProposal = { directions: CreativeConcept[] }
// Persisted v1 concepts still carry their channel mapping. New ideas are free text.
export type CreativeDirection = { commission?: import("./team").Commission; anchor?: string; series?: string | null; situationIndex?: number; key: string; coreThought: string; platforms: PostChannel[] } & Partial<CreativeConcept>
export type CreativeIdeas = { ideas: string[] }
export type CreativeExploration = {
  id: string
  mode?: "open" | "directed"
  input: CreativeInput
  directions: CreativeDirection[]
}
export type CreativeAssessment = {
  postKey: string
  channel: PostChannel
  assessment: "strong" | "acceptable" | "diluted" | "lost"
  reason: string
  repairDirection: string
}
export type CreativeReview = { posts: CreativeAssessment[] }
export type CreativeReviewInput = {
  postKey: string
  platform: PostChannel
  concept: CreativeDirection
  audiences: CreativeInput["audiences"]
  draft: PostCopy["variants"][number]
  plannedVisual: PostOutline["visual"]
}

const text = (maxLength = 650, minLength = 1) => ({ type: "string", minLength, maxLength })
const obj = (properties: Record<string, JsonSchema>): JsonSchema => ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) })
const list = (items: JsonSchema, minItems: number, maxItems: number) => ({ type: "array", items, minItems, maxItems })
const channel = { type: "string", enum: ["facebook", "instagram", "linkedin"] }
export const CREATIVE_EXPLORATION_SCHEMA = obj({
  ideas: { type: "array", items: { type: "string" } },
})
export const CREATIVE_REVIEW_SCHEMA = obj({ posts: list(obj({
  postKey: text(17), channel,
  assessment: { type: "string", enum: ["strong", "acceptable", "diluted", "lost"] },
  reason: text(), repairDirection: text(650, 0),
}), 1, 24) })

export function selectedCreativeDirection(payload: PostsPayload, post: PostOutline): CreativeDirection | null {
  if (!post.creativeDirectionKey) return null // Backward-compatible saved posts.
  const direction = payload.creative?.directions.find(d => d.key === post.creativeDirectionKey)
  if (!direction) throw Error("Missing selected creative direction")
  if (post.channels.some(c => !direction.platforms.includes(c.channel))) throw Error("Creative direction does not support the selected channels")
  return direction
}

export function validateCreativeSelection(posts: PostOutline[], exploration: CreativeExploration): string[] {
  return posts.flatMap(post => {
    if (exploration.mode === "open" && post.creativeDirectionKey === null) return []
    const direction = exploration.directions.find(d => d.key === post.creativeDirectionKey)
    if (!direction) return ["Select a supplied creative direction for every new post"]
    return post.channels.some(c => !direction.platforms.includes(c.channel)) ? ["Selected creative direction must support every post channel"] : []
  })
}

export function validateCreativeReview(value: CreativeReview, input: CreativeReviewInput[]): string[] {
  const pair = (key: string, channel: string) => `${key}:${channel}`
  const errors = validateReferences(value.posts.map(p => pair(p.postKey, p.channel)), input.map(p => pair(p.postKey, p.platform)), "creative review")
  if (value.posts.length !== input.length) errors.push("Assess every supplied post/channel exactly once")
  for (const post of value.posts) {
    if (needsCreativeRepair(post) !== !!post.repairDirection.trim()) errors.push("Only diluted/lost ideas require a concrete repair direction")
  }
  return errors
}

export const needsCreativeRepair = (post: CreativeAssessment) => post.assessment === "diluted" || post.assessment === "lost"

/** Creative feedback can request the shared repair pass, but cannot block approval. */
export function consolidateCreativeReview(review: PostsReview, creative: CreativeReview): PostsReview {
  return { ...review, creative, issues: [...review.issues, ...creative.posts.filter(needsCreativeRepair).map(p => ({
    postKey: p.postKey, severity: "advisory" as const, message: `${SOCIAL_CHANNEL_NAMES[p.channel]}: ${p.reason} — ${p.repairDirection}`,
  }))] }
}
