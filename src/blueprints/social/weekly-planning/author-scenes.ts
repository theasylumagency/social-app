import type { PostOutline, PostsPayload } from "./posts"
import { isVideoFormat } from "./production"

// The schedule has six visual slots. A longer film can use a slot for
// adjacent beats, but one still or carousel card always has one scene.
function sceneSlots(frames:readonly string[]) {
  const count=Math.min(6,frames.length)
  return Array.from({length:count},(_,i)=>frames.slice(
    Math.floor(i*frames.length/count),Math.floor((i+1)*frames.length/count),
  ))
}

export function scheduleFrames(frames:readonly string[]):string[] {
  return sceneSlots(frames).map(group=>group.join("\n")).map(scene=>scene.length<=400 ? scene :
    scene.slice(0,199).replace(/[\uD800-\uDBFF]$/u,"")+"…"+scene.slice(-200).replace(/^[\uDC00-\uDFFF]/u,""))
}

// A placement belongs to one current batch and one author. Recheck the
// complete slot sequence before expanding any one frame. A changed visual
// must never inherit a detail from an older draft or a shared production.
export function authorScenes(payload:PostsPayload,post:PostOutline,brandId:string):string[]|undefined {
  const key=post.creativeDirectionKey
  if (!key || post.format==="text") return
  const selected=payload.editorial?.selections?.[key]
  const original=selected?.original
  if (!original || selected.format!==post.format || original.title!==post.title ||
      selected.directionKey!==post.directionKey || post.channels.length!==1 ||
      (payload.outline?.posts.filter(p=>p.creativeDirectionKey===key).length ?? 0)>1) return
  const channel=post.channels[0]!.channel
  if (payload.team && !payload.team.slots.some(s=>s.key===key && s.channel===channel)) return
  if (payload.ideaBank?.some(idea=>idea.key===key && idea.brandId!==brandId)) return
  const scenes=original.frames
  if (!Array.isArray(scenes) || !scenes.length || scenes.some(s=>typeof s!=="string" || !s.trim()) ||
      !isVideoFormat(post.format) && scenes.length>6) return
  const compact=scheduleFrames(scenes)
  if (compact.length!==post.visual.frames.length || compact.some((s,i)=>s!==post.visual.frames[i])) return
  return scenes.slice()
}

/** Use every beat for review. A grouped film slot has just one opening
 * still, never a montage or multiple billable reference images. */
export function productionVisual(payload:PostsPayload,post:PostOutline,brandId:string) {
  const scenes=authorScenes(payload,post,brandId)
  if (!scenes) return {post}
  const groups=sceneSlots(scenes)
  const frames=groups.map(group=>group.join("\n"))
  return {post:{...post,visual:{...post.visual,frames}},stills:groups.map(group=>group[0]!)}
}
