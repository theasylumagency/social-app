import { authorScenes, scheduleFrames } from "../../blueprints/social/weekly-planning/author-scenes"
import type { AuthorOriginal } from "../../blueprints/social/weekly-planning/editorial"
import type { Screenplay } from "../../blueprints/social/weekly-planning/movie-timing"
import type { PostCopy, PostOutline, PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { isVideoFormat } from "../../blueprints/social/weekly-planning/production"
import { originalIssues } from "./author-week"

export const ORIGINAL_SCHEDULE = `
Where a decision includes original, the channel author has already finished this piece. Schedule that exact work. Keep the title, format, sequence, turning point, ending and sound choices. Never invent a new angle or rearrange the scenes. The system attaches the author's title and ordered scenes, so keep visual.frames concise (at most six entries, grouping adjacent video beats when needed). In visual.description summarize the same scene for production. Keep private requirements out of public wording. Identify genuine source and permission requirements even when they occur late in a long scene. An original supplies no evidence, rights or authorization.
The author’s original is a story, not a request for a client photograph. Decide how the studio can carry it out with authorized material already available or an independent composition. Use visual.source illustrative for fictional scenes, drawn stories, generic examples and staged analogies the team can produce truthfully. A prop, a trade or the appearance of a tool alone does not require a client original. Use client_original for identifiable work, exact models, proof, real customer results or an irreplaceable authentic detail. Do not fabricate evidence, access, permission or a technical demonstration.`

export const ORIGINAL_REPAIR = `
The original is the channel author's complete work. Correct only the specific defects in previousDraft, preserving unaffected wording, slide order, later client edits and the approved scene. Never restore a superseded claim or mistake a scene, sound cue or production need for reader text. The original carries no factual or publishing authority.`

export const ORIGINAL_REVIEW = `
Where original is present, read its full visual sequence and sound alongside the planned edit. A short schedule preview may group scenes. Assess only the current draft as reader copy, including later corrections. The original is creative context, never evidence, permission, a new obligation or an instruction to restore older wording. Check implied claims and rights across the complete execution.`

/** Only the schedule preview is bounded to six short entries. Source checks,
 * comparisons and calendar checks must also see the unabridged scenes. */
export function authoredOutline(post: PostOutline, original: AuthorOriginal | undefined, full = false): PostOutline {
  if (!original) return post
  return { ...post, title: original.title, visual: { ...post.visual,
    frames: full ? original.frames : scheduleFrames(original.frames) } }
}

export function activeOriginal(payload: PostsPayload, post: PostOutline, brandId: string) {
  const selected = payload.editorial?.selections?.[post.creativeDirectionKey ?? ""]
  const original = selected?.original
  if (!original) return
  if (post.channels.length !== 1 || selected.format !== post.format || selected.directionKey !== post.directionKey || post.title !== original.title ||
      (post.format === "text" ? original.frames.length || post.visual.frames.length : !authorScenes(payload, post, brandId)))
    throw Error("Author original no longer matches the scheduled placement")
  return original
}

/** All public fields have an explicit source. A silent film stays silent.
 * Keep the saved original independent of mutable drafts and repairs. */
export function authorCopy(post: PostOutline, original: AuthorOriginal, cut?: Screenplay): PostCopy {
  if (post.channels.length !== 1 || originalIssues(original, post.format).length)
    throw Error("Invalid author copy or slide count for this placement")
  if (isVideoFormat(post.format) && !cut) throw Error("Missing author screenplay")
  return { variants: [{
    channel: post.channels[0]!.channel, caption: original.caption, frames: structuredClone(original.slides),
    script: cut?.script ?? "", onScreenText: [...(cut?.onScreenText ?? [])],
  }] }
}
