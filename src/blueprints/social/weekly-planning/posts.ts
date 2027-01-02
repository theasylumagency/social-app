import { regularFeedPilot } from "../regular-feed"
import { isVideoFormat, type ProductionCapabilities } from "./production"
import { imageActivity } from "./visual-source"
import { PRODUCT_CONTRAST_SCHEMA, type ProductContrast } from "./product-contrast"
import type { JsonSchema } from "../brand-discovery/schemas"
import type { PostEditorialReview } from "./post-editorial"
import type { SequenceReview } from "./sequence"
import { SOCIAL_CHANNELS, type SocialChannel, type OperatingRule } from "../../../core/domain/operating-policy"
import { needsCreativeRepair, type CreativeExploration, type CreativeReview } from "../creative/model"
import type { WeeklyChannelPlan } from "./channel-plan"

export type PostChannel = SocialChannel
// Plans saved before LinkedIn had no linkedin count. Missing means zero, never an implicit placement.
export type PostCadence = { facebook: number; instagram: number; linkedin?: number }
export function cadenceTotal(counts: PostCadence) {
  return SOCIAL_CHANNELS.reduce((sum, channel) => sum + (counts[channel] ?? 0), 0)
}
export function isPostCadence(value: unknown): value is PostCadence {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return Object.keys(v).every(key => SOCIAL_CHANNELS.some(channel => channel === key))
    && [v.facebook, v.instagram, ...("linkedin" in v ? [v.linkedin] : [])].every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)
    && Number.isSafeInteger(cadenceTotal(v as PostCadence))
}
export function countPostChannels(posts: PostOutline[]): PostCadence {
  return posts.reduce<Record<PostChannel, number>>((n, p) => { for (const c of p.channels) n[c.channel]++; return n }, { facebook: 0, instagram: 0, linkedin: 0 })
}
export type PostFormat = "text" | "image" | "carousel" | "story" | "reel" | "video" | "video_story"
/** Private owner guidance only. These fields are never campaign settings. */
export type PostConsideration = {
  readerInterest: string
  purchaseStep: string | null
  boost: {
    decision: "test" | "observe" | "skip"
    reason: string
    signal: string
    study: { audience: string; question: string; stopRule: string } | null
  }
  series: { next: string; continueWhen: string; closeWhen: string } | null
}
export type PostOutline = {
  consideration?: PostConsideration
  creativeDirectionKey?: string | null
  /** Private contingency for a provisional plan. A substitute must itself be reviewed. */
  preparationFallback?: string | null
  /** Private same-goal alternative when the clip is deferred. */
  videoFallback?: string | null
  contrast?: ProductContrast | null
  directionKey: string; dayOffset: number; title: string; why: string; format: PostFormat
  channels: { channel: PostChannel; reason: string }[]
  brief: { job: string; takeaway: string; points: string[]; mustNotSay: string[] }
  visual: { producer?: import("./editorial").VisualTeam; source?: import("./visual-source").VisualSource; kind: "none" | "graphic" | "photo" | "slides" | "video"; description: string; aspectRatio: "none" | "1:1" | "4:5" | "9:16" | "16:9"; frames: string[] }
}
export type PostVariant = { channel: PostChannel; caption: string; frames: { heading: string; body: string }[]; script: string; onScreenText: string[] }
export type PostCopy = { variants: PostVariant[] }
export type PostSchedule = { summary: string; cadenceReason: string; channelReason: string; posts: PostOutline[] }
export type PostsReview = { summary: string; issues: { postKey: string; severity: "blocking" | "advisory"; message: string }[]; editorial?: PostEditorialReview; creative?: CreativeReview }
export type PostRepairFeedback = { issues: PostsReview["issues"]; instructions: string[] }
export type PostsPayload = { studioReview?: boolean;studioPause?:boolean;studioReviewed?:boolean; outline: PostSchedule | null; copies: Record<string, PostCopy>; repairDrafts?: Record<string, PostCopy>; review: PostsReview | null; repairs: number; cadence?: PostCadence
  editorial?: import("./editorial").EditorialWeek
  editorialDecisions?: string[]
  /** Private checkpoints. Neither is an executable schedule or a completed review. */
  scheduleProgress?: PostSchedule
  reviewProgress?: { completed: number; review: PostsReview }
  /** Creative selection and schedule finished. Explicit paid action required before writing. */
  outlineOnly?: boolean
  channelPlan?: WeeklyChannelPlan
  audienceResearch?: import("../creative/audience-research").AudienceResearch
  /** Undefined: not explored; null: disabled for this batch. Stored outside factual knowledge. */
  creative?: CreativeExploration | null
  team?: import("../creative/team").TeamWork
  /** The public projection contains no private alternatives or rejected claims. */
  heldConcepts?: { key: string; channel: PostChannel; reason: "neither" | "correction" }[]
  /** A held-only retry keeps the already written prefix and its review immutable. */
  retainedReview?: { count: number; review: PostsReview }
  /** A cadence revision has retained work and needs new commissions for the remaining slots. */
  needsCommissions?: boolean
  situationWork?: import("../creative/model").SituationWork
  f1?: import("../creative/f1").F1State
  ideaShortlist?: { key: string; reason: string }[]
  pendingFactReview?: boolean
  /** Routing only. No evidence, owner response, verification or publication consent. */
  finalQuestions?: {version:1;decisions:{id:string;revision:string;disposition:"retain"|"not_used"}[]}
  outlineFacts?: {version:1;reviewedAt:string;decisions:{
    key:string;ideaId:string;claimId:string;text:string;disposition:"verified"|"internal"|"omit"|"ask";question?:string;ref?:string;advice?:string
  }[]}
  ideaBank?: import("../ideas").BankIdea[]
  ideaQueue?: import("../ideas").IdeaQueue
  preparationEvidence?: Record<string, { text: string; by: string; at: string; revision: string }>
  /** Current rules captured whenever an existing batch is directly revised. */
  operatingRules?: OperatingRule[]
  /** Decision evidence paired with repairDrafts; final review replaces review. */
  repairFeedback?: Record<string, PostRepairFeedback>
  sequenceReview?: SequenceReview
  sequenceRepairs?: number
  sequenceRetainedCount?: number
  sequenceFeedback?: { rejectedPosts: PostOutline[]; review: SequenceReview }
}
export type PostsBatch = { runId: string; status: "queued" | "running" | "ready" | "failed"; step: "outline" | "writing" | "review" | "ready"; payload: PostsPayload; error: string | null; leaseUntil: string | null; approvedAt: string | null; approvedByUserId?: string | null; updatedAt: string }
export type PostAsset = { id: string; postKey: string; slot: number; width: number; height: number; name: string }
export const emptyPosts = (): PostsPayload => ({ outline: null, copies: {}, review: null, repairs: 0 })

export function postRepairFeedback(review: PostsReview, postKey: string): PostRepairFeedback {
  return {
    issues: review.issues.filter((issue) => issue.postKey === postKey && issue.severity === "blocking").map((issue) => ({ ...issue })),
    instructions: [...(review.editorial?.posts.find((post) => post.postKey === postKey)?.issues.map((issue) => issue.repairInstruction) ?? []), ...(review.creative?.posts.filter(post => post.postKey === postKey && needsCreativeRepair(post)).map(post => post.repairDirection) ?? [])],
  }
}

/** One consolidated automatic Writer repair; unresolved issues remain approval blockers. */
export function applyPostReview(payload: PostsPayload, review: PostsReview): "writing" | "ready" {
  payload.review = review
  const repairKeys = new Set([...review.issues.filter(i => i.severity === "blocking").map(i => i.postKey), ...(review.creative?.posts.filter(needsCreativeRepair).map(p => p.postKey) ?? [])])
  for (let i = 1; i <= (payload.retainedReview?.count ?? 0); i++) repairKeys.delete("p" + i)
  if (!repairKeys.size || payload.repairs >= 1) return "ready"
  payload.repairDrafts ??= {}
  for (const key of repairKeys) {
    const previous = payload.copies[key]
    if (previous) {
      payload.repairDrafts[key] = previous
      payload.repairFeedback ??= {}
      payload.repairFeedback[key] = postRepairFeedback(review, key)
    }
    delete payload.copies[key]
  }
  payload.repairs++
  return "writing"
}

const str = (maxLength = 1000, minLength = 1) => ({ type: "string", minLength, maxLength })
const list = (items: JsonSchema, minItems = 0, maxItems = 6) => ({ type: "array", items, minItems, maxItems })
const obj = (properties: Record<string, JsonSchema>): JsonSchema => ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) })
const enumeration = (...values: string[]) => ({ type: "string", enum: values })
export const POST_SCHEDULE_SCHEMA = obj({ summary: str(250), cadenceReason: str(650), channelReason: str(650), posts: { type: "array", minItems: 1, items: obj({
  contrast: PRODUCT_CONTRAST_SCHEMA, directionKey: str(10), dayOffset: { type: "integer", minimum: 0, maximum: 6 }, title: str(130), why: str(500), format: enumeration("text", "image", "carousel", "story", "reel"),
  channels: list(obj({ channel: enumeration(...SOCIAL_CHANNELS), reason: str(350) }), 1, 3),
  brief: obj({ job: str(400), takeaway: str(400), points: list(str(400), 0, 5), mustNotSay: list(str(350), 0, 6) }),
  visual: obj({ source: enumeration("none", "client_original", "illustrative"), kind: enumeration("none", "graphic", "photo", "slides", "video"), description: str(900), aspectRatio: enumeration("none", "1:1", "4:5", "9:16"), frames: list(str(400), 0, 6) }),
}) } })
export const POST_COPY_SCHEMA = obj({ variants: list(obj({ channel: enumeration(...SOCIAL_CHANNELS), caption: str(3000, 0), frames: list(obj({ heading: str(160, 0), body: str(500) }), 0, 6), script: str(1800, 0), onScreenText: list(str(180), 0, 6) }), 1, 3) })

/** Keep the broad saved-draft schema for reads. A new answer has exactly
 * the shape of the chosen placement, including zero copy frames on images. */
export function postCopySchema(post: PostOutline, authored = false): JsonSchema {
  const channels = post.channels.map(c => c.channel)
  if (!channels.length || channels.length > 3 || new Set(channels).size !== channels.length)
    throw Error("Invalid copy channels")
  const frames = post.format === "carousel" || post.format === "story" ? post.visual.frames.length : 0
  const video = isVideoFormat(post.format)
  const story = post.format === "story" || post.format === "video_story"
  const length = channels.length === 1 && channels[0] === "instagram" ? 2200 : 3000
  return obj({ variants: list(obj({
    channel: enumeration(...channels),
    caption: story ? { ...enumeration(""), minLength: 0 } : str(length),
    frames: list(obj({ heading: str(160, 0), body: str(500, authored && post.format === "carousel" ? 0 : 1) }), frames, frames),
    script: video ? str(1800, 0) : { ...enumeration(""), minLength: 0 },
    onScreenText: list(str(180), 0, video ? 6 : 0),
  }), channels.length, channels.length) })
}

/** A planner may set aside every new idea. Preserve existing selection contracts. */
export function creativePostScheduleSchema(directions: CreativeExploration["directions"], open = false): JsonSchema {
  const schema = structuredClone(POST_SCHEDULE_SCHEMA)
  const properties = schema.properties as Record<string, JsonSchema>
  const post = properties.posts!.items as { properties: Record<string, JsonSchema>; required: string[] }
  post.properties.creativeDirectionKey = open
    ? { type: ["string", "null"], enum: [...directions.map(d => d.key), null] }
    : enumeration(...directions.map(d => d.key))
  post.required.push("creativeDirectionKey")
  return schema
}
const note = str(280, 4)
const considerationSchema = obj({
  readerInterest: note,
  purchaseStep: { ...note, type: ["string", "null"] },
  boost: obj({
    decision: enumeration("test", "observe", "skip"), reason: note, signal: note,
    study: { ...obj({ audience: note, question: note, stopRule: note }), type: ["object", "null"] },
  }),
  series: { ...obj({ next: note, continueWhen: note, closeWhen: note }), type: ["object", "null"] },
})

function distinctSteps(posts: readonly PostOutline[]) {
  const steps = posts.map(p => p.consideration?.purchaseStep?.normalize("NFKC").toLowerCase()
    .replace(/[\p{P}\p{Z}\s]+/gu, " ").trim()).filter(Boolean)
  return new Set(steps).size
}

// A revision cannot require an immutable legacy post to acquire new metadata.
export function minimumPurchaseSteps(kept: readonly PostOutline[], additions: number) {
  return regularFeedPilot ? 0 : Math.min(additions, Math.max(0, 2 - distinctSteps(kept)))
}

export function validatePostConsiderations(kept: readonly PostOutline[], additions: readonly PostOutline[], directed?: CreativeExploration) {
  const errors: string[] = []
  const pending = directed && new Map(directed.directions.map(d => [d.key, d.commission]))
  additions.forEach(({ consideration }, i) => {
    if (!consideration?.boost) errors.push("posts[" + i + "]: specify private planning guidance")
    else if ((consideration.boost.decision === "test") !== !!consideration.boost.study)
      errors.push("posts[" + i + "]: give a bounded study only for a paid test recommendation")
    if (!pending) {
      if (regularFeedPilot && consideration?.purchaseStep != null)
        errors.push("Leave purchaseStep null for regular feed posts.")
      return
    }
    const post = additions[i]!
    const key = post.creativeDirectionKey
    const job = key && pending.get(key)
    if (!key || !job || !pending.delete(key)) {
      errors.push("Each new post needs a distinct commissioned creative direction")
      return
    }
    if (post.channels.length !== 1 || post.channels[0]?.channel !== job.channel || post.directionKey !== job.directionKey)
      errors.push("Use the assigned channel and strategic direction for each commission")
    if (job.purpose !== "sale" && consideration?.purchaseStep !== null)
      errors.push("Only a sales commission may have a purchaseStep")
    if (consideration?.boost?.signal !== job.signal)
      errors.push("Copy the commissioned signal exactly into consideration.boost.signal")
  })
  if (pending) {
    if (pending.size) errors.push("Include every outstanding commission once")
    return errors
  }
  if (regularFeedPilot) return errors
  const needed = minimumPurchaseSteps(kept, additions.length)
  if (distinctSteps([...kept, ...additions]) - distinctSteps(kept) < needed)
    errors.push("Add " + needed + " distinct purchase steps, different from retained paths. Do not rewrite retained posts.")
  return errors
}

export function independentPostScheduleSchema(creative?: CreativeExploration | null, hasConditions = false, f1 = false, additions?: number, production?: ProductionCapabilities, channelAuthor=false): JsonSchema {
  const schema = creative ? creativePostScheduleSchema(creative.directions, creative.mode === "open") : structuredClone(POST_SCHEDULE_SCHEMA)
  const properties = schema.properties as Record<string, JsonSchema>
  const post = properties.posts!.items as { properties: Record<string, JsonSchema>; required: string[] }
  if (f1 || creative?.mode === "directed") {
    post.properties.consideration = channelAuthor ? obj({
      ...considerationSchema.properties as Record<string,JsonSchema>,
      boost: { ...obj({
        decision:enumeration("test","observe","skip"), reason:note,
        study:{...obj({ audience:note,question:note,stopRule:note }),type:["object","null"]},
      }),type:["object","null"] },
    }) : structuredClone(considerationSchema)
    if (regularFeedPilot && !creative?.directions.some(d=>d.commission?.purpose==="sale")) {
      const fields = post.properties.consideration.properties as Record<string, JsonSchema>
      fields.purchaseStep = {type:"null",enum:[null]}
    }
    post.required.push("consideration")
  }
  if (hasConditions) {
    post.properties.preparationFallback = { type: ["string", "null"], maxLength: 650 }
    post.required.push("preparationFallback")
  }
  if (production) {
    post.properties.format = enumeration("text", "image", "carousel", "story", "reel", "video", ...(production.instagramVideoStory ? ["video_story"] : []))
    const visual = post.properties.visual!.properties as Record<string, JsonSchema>
    visual.aspectRatio = enumeration("none", "1:1", "4:5", "9:16", "16:9")
    if (production.aiVideo) {
      post.properties.videoFallback = { type: ["string", "null"], minLength: 1, maxLength: 500 }
      post.required.push("videoFallback")
    }
  }
  if (additions !== undefined) Object.assign(properties.posts!, { minItems: additions, maxItems: additions })
  post.properties.channels = { ...post.properties.channels, minItems: 1, maxItems: 1 }
  return schema
}
export const POSTS_REVIEW_SCHEMA = obj({ summary: str(600), issues: list(obj({ postKey: str(17), severity: enumeration("blocking", "advisory"), message: str(650) }), 0, 10) })

/** Normalize the transport label of a new, schema-checked still Story.
 * The selected artist, source, frame content and any saved posts stay intact.
 * A wrong crop, missing frame or motion brief still requires a real repair. */
export function normalizeStorySlides(schedule: PostSchedule): PostSchedule {
  return { ...schedule, posts: schedule.posts.map(post => {
    const { visual } = post
    if (post.format !== "story" || visual.aspectRatio !== "9:16" || visual.frames.length !== 1 ||
        (visual.kind !== "graphic" && visual.kind !== "photo")) return post
    return { ...post, visual: { ...visual, kind: "slides" } }
  }) }
}

export function validatePostSchedule(value: PostSchedule, directions: string[]): string[] {
  const errors: string[] = []
  value.posts.forEach((p, i) => {
    if (!directions.includes(p.directionKey)) errors.push(`posts[${i}]: unknown direction`)
    if (new Set(p.channels.map((c) => c.channel)).size !== p.channels.length) errors.push(`posts[${i}]: duplicate channels`)
    if (i && p.dayOffset < value.posts[i - 1]!.dayOffset) errors.push("Posts must follow the proposed week order")
    if (p.format === "text" && (p.channels.some((c) => c.channel === "instagram") || p.visual.kind !== "none" || p.visual.frames.length || p.visual.aspectRatio !== "none")) errors.push("Text-only posts require Facebook or LinkedIn and no visual")
    if (p.channels.some(c => c.channel === "linkedin") && (p.format === "story" || p.format === "reel")) errors.push("LinkedIn does not support stories or reels")
    if (p.format === "image" && (!["graphic", "photo"].includes(p.visual.kind) || p.visual.frames.length !== 1 || p.visual.aspectRatio === "none")) errors.push("Image post requires one graphic/photo brief and an aspect ratio")
    if (p.format === "carousel" && (p.visual.kind !== "slides" || p.visual.frames.length < 2 || p.visual.aspectRatio === "none")) errors.push("Carousel requires 2–6 visual frame briefs")
    if (p.format === "story") {
      if (p.visual.kind !== "slides") errors.push(`posts[${i}]: story requires visual.kind slides even for a single photo or illustration`)
      if (p.visual.frames.length !== 1) errors.push(`posts[${i}]: story requires exactly one entry in visual.frames`)
      if (p.visual.aspectRatio !== "9:16") errors.push(`posts[${i}]: story requires visual.aspectRatio 9:16`)
    }
    if (p.visual.aspectRatio === "16:9" && p.format !== "video") errors.push("Use 16:9 only for a regular video post")
    if (p.format === "video_story" && p.channels.some(c => c.channel !== "instagram")) errors.push("Video stories require Instagram")
    if (isVideoFormat(p.format)) {
      if (p.visual.kind !== "video" || p.visual.aspectRatio === "none" || !p.visual.frames.length)
        errors.push("Video needs an aspect ratio and a scene brief")
      if ((p.format !== "video" || p.visual.source === "illustrative") && p.visual.aspectRatio !== "9:16")
        errors.push("Reels, video stories and generated clips need a vertical 9:16 brief")
    }
  })
  const normalize = (v: string) => v.normalize("NFKC").trim().toLocaleLowerCase().replace(/\s+/gu, " ")
  value.posts.forEach((post, i) => {
    const sameChannel = value.posts.slice(0, i).filter(other => other.channels.some(c => post.channels.some(p => p.channel === c.channel)))
    if (sameChannel.some(other => normalize(other.title) === normalize(post.title))) errors.push("Posts on the same channel must have distinct titles")
    if (sameChannel.some(other => normalize(other.brief.job) === normalize(post.brief.job) && normalize(other.brief.takeaway) === normalize(post.brief.takeaway))) errors.push("Duplicate post job and takeaway on the same channel; change reader value, not the title or format")
  })
  return errors
}
export function validatePostCopy(value: PostCopy, post: PostOutline): string[] {
  const errors: string[] = []
  if (value.variants.length !== post.channels.length || new Set(value.variants.map((v) => v.channel)).size !== value.variants.length || value.variants.some((v) => !post.channels.some((c) => c.channel === v.channel))) errors.push("Return exactly one variant per selected channel")
  for (const v of value.variants) {
    if (post.format === "text" && imageActivity(v.caption)) errors.push("An in-image activity needs the actual image in the post. Revise the text-only execution.")
    if (v.channel === "linkedin" && v.caption.length > 3000) errors.push("LinkedIn caption exceeds 3000 characters")
    if (v.channel === "instagram" && v.caption.length > 2200) errors.push("Instagram caption exceeds 2200 characters")
    const story = post.format === "story" || post.format === "video_story"
    if (!story && !v.caption.trim()) errors.push("A complete caption is required")
    if (["carousel", "story"].includes(post.format) ? v.frames.length !== post.visual.frames.length : v.frames.length !== 0) errors.push("Copy frames must exactly match the selected format and visual frame count")
    if (!isVideoFormat(post.format) && (v.script || v.onScreenText.length)) errors.push("Use script and on-screen text only for a video")
    if (story && v.caption) errors.push("Stories have no feed caption")
  }
  return errors
}
