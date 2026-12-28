import { VIDEO_10S_CREDITS } from "./subscriptions/catalog.mjs"
import { isVideoFormat, type ProductionCapabilities } from "../blueprints/social/weekly-planning/production"
import type { Placement } from "../lib/brand/week"

export type VideoTask = {
  postKey: string; title: string; date: string; fallback: string; renewalAt: string | null; confirmed: boolean
  state: "pending" | "waiting" | "expired" | "linked"
  job: string | null; stage: string | null; referenceCount: number
}
export type VideoOverview = { production: ProductionCapabilities; tasks: VideoTask[] }

export function cabinetVideo(item: Placement, capability: ProductionCapabilities) {
  return capability.aiVideo && isVideoFormat(item.format) && item.videoSource !== "original"
    && (item.format !== "video_story" || capability.instagramVideoStory && item.channel === "instagram")
}

export function videoCost(count: number) { return count * VIDEO_10S_CREDITS }

export function renewalText(at: string | null, confirmed: boolean) {
  if (!at) return "ბალანსს გამოწერის განახლების შემდეგ გადავამოწმებთ."
  const date = new Intl.DateTimeFormat("ka-GE", {timeZone:"Asia/Tbilisi",day:"numeric",month:"long",hour:"2-digit",minute:"2-digit"}).format(new Date(at))
  return confirmed ? "კრედიტები განახლდება — " + date + "." : "შემდეგი პერიოდი იწყება გამოწერის გაგრძელების შემთხვევაში — " + date + "."
}
