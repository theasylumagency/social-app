import { weeklyPostIndex } from "../../blueprints/social/weekly-planning/post-key"
import { needsClientOriginal, visualProductBrand, type VisualBrand } from "../../blueprints/social/weekly-planning/visual-source"
import type { PostAsset, PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { preparationView } from "../weekly-planning/preparation"

export type VisualReviewSnapshot = {
  run: { id: string; brandId: string; ownerId: string; version: number; week: string; visualBrand: VisualBrand }
  key: string
  payload: PostsPayload | null
  assets: PostAsset[]
}

const hold = "გაგზავნა შეჩერებულია. კონტენტის გვერდზე დაადასტურეთ დაგეგმილი ორიგინალი და მისი გამოყენების უფლება."

/** Recheck only this post's original-media receipt. Never authorize an old
 * schedule from a replacement attachment, another frame or a different post. */
export function scheduledVisualHold(snapshot: VisualReviewSnapshot | null, ids: readonly string[], at: string) {
  if (!snapshot) return null
  const { key, payload, run, assets } = snapshot
  const post = payload?.outline?.posts[weeklyPostIndex(key)]
  if (!post || !payload) return ids.length && visualProductBrand(run.visualBrand) ? hold : null
  if (!needsClientOriginal(post, run.visualBrand)) return null
  if (!ids.length || ids.length !== assets.length || new Set(ids).size !== ids.length ||
    assets.some((a, i) => a.id !== ids[i] || a.slot !== i || a.postKey !== key)) return hold
  const receipt = preparationView(run, payload, assets, at).find(t => t.id === key + "-original")
  return receipt?.answer ? null : hold
}
