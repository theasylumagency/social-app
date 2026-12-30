import { IMAGE_CREDITS, VIDEO_10S_CREDITS } from "../subscriptions/catalog.mjs"
import { canGenerateVideo, type ProductionCapabilities } from "../../blueprints/social/weekly-planning/production"
import type { PostOutline } from "../../blueprints/social/weekly-planning/posts"

/** Administrative estimates only. No model receives the wallet. */
export function planningProduction(snapshot?: ProductionCapabilities, retained: readonly PostOutline[] = []) {
  if (!snapshot) return {}
  const { aiVideo, instagramVideoStory, availableCredits, renewalAt, renewalConfirmed, deferred } = snapshot
  const videoCredits = snapshot.videoCredits ?? VIDEO_10S_CREDITS
  return { production: {
    aiVideo, instagramVideoStory, availableCredits, renewalAt, renewalConfirmed: !!renewalAt && renewalConfirmed,
    illustrationCredits: IMAGE_CREDITS, videoCredits, estimateBasisSeconds: 10, aspectRatio: "9:16",
    plannedVideoCredits: retained.filter(post => canGenerateVideo(post, snapshot)).length * videoCredits,
    deferred: deferred ?? [],
  } }
}

/** The only financial outcome visible to a creative role is a weekly pause. */
export function productionBrief(snapshot?: ProductionCapabilities) {
  if (!snapshot) return {}
  if (snapshot.videoPaused) return { production:{aiVideo:false,instagramVideoStory:false,notice:"ამ კვირაში ვიდეოს არ ვაკეთებთ."} }
  return { production:{aiVideo:snapshot.aiVideo,instagramVideoStory:snapshot.instagramVideoStory,aspectRatio:"9:16"} }
}

export const PRODUCTION_GUIDANCE = `
Choose the work the objective needs. There is no video quota or ceiling. When production.notice pauses video this week choose a non-video format. A missing file may be commissioned. The author chooses photography, illustration, both or the video team. Video posts and reels are distinct choices. An idea is enough to plan a clip. The film editor coauthors the plan and chooses runtime and cuts. A film can combine several clips. The director chooses footage, shooting, generation, animation, motion graphics, editing or a combination. The video team selects or prepares one to three approved reference images before each Omni generation. Do not require them during planning. Real demonstrations and customer evidence require genuine material. No planning decision grants permission to render or publish.`
