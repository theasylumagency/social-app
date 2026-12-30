import type { PostOutline } from "./posts"
import { needsClientOriginal, type VisualBrand } from "./visual-source"

/** A planning snapshot only. Rendering always checks live eligibility and funds. */
export type ProductionCapabilities = {
  videoPaused?: boolean
  aiVideo: boolean
  instagramVideoStory: boolean
  illustrationReserve?: number
  forecastFromPlan?: boolean
  availableCredits: number | null
  videoCredits?: number
  renewalAt: string | null
  renewalConfirmed: boolean
  deferred?: { title: string; goal: string; renewalAt: string | null; fallback: string | null }[]
}

export function isVideoFormat(format: string): format is "reel" | "video" | "video_story" {
  return format === "reel" || format === "video" || format === "video_story"
}

/** The balance may change and must never decide whether a concept is worth planning. */
export function canGenerateVideo(post: PostOutline, production?: ProductionCapabilities, brand?: VisualBrand) {
  if (!production?.aiVideo || !isVideoFormat(post.format) || post.visual.kind !== "video" ||
      post.visual.source !== "illustrative" || post.visual.aspectRatio !== "9:16" ||
      !post.visual.frames.length || needsClientOriginal(post, brand) || !post.channels.length) return false
  if (post.format === "video_story") return production.instagramVideoStory && post.channels.every(c => c.channel === "instagram")
  return post.format === "video" || post.channels.every(c => c.channel === "facebook" || c.channel === "instagram")
}

// No wallet, pending requests, history or approval state travels to creative roles.
export function creativeProduction(production?: Pick<ProductionCapabilities, "aiVideo" | "instagramVideoStory" | "videoPaused">) {
  if (!production) return {}
  if (production.videoPaused) return { motion: { aiVideo:false, instagramVideoStory:false, brief:"ამ კვირაში ვიდეოს არ ვაკეთებთ." } }
  return { motion: {
    aiVideo: production.aiVideo,
    instagramVideoStory: production.instagramVideoStory,
    ...(production.aiVideo ? { aspectRatio: "9:16",
      brief: "Planning can start from an idea alone. The film editor chooses the duration and can assemble multiple clips. The video team prepares or selects 1–3 approved reference images before each Omni generation. Use it when movement helps the idea. Real demonstrations and customer evidence require genuine material." } : {}),
  } }
}
