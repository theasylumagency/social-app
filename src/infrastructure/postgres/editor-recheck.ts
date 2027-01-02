import { isDeepStrictEqual } from "node:util"
import type { Pool, PoolClient } from "pg"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import type { PostsBatch, PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { weeklyPostIndex } from "../../blueprints/social/weekly-planning/post-key"
import type { EditorDesk, TeamCheck } from "../../lib/brand/weekly-editor"
import type { TeamRecheck } from "../../application/weekly-planning/team-recheck"

// The responsible editor owns an open issue until the affected author returns a
// checked draft, a precise owner question, or an explicit unsuccessful result.
// Derive the scope on the server. A client cannot pick a replacement target.
// Preserve only the owner-facing decision and affected keys across the
// planning projection. Never send private editorial work or review progress.
export function recheckContext(posts:PostsBatch) {
  const {editorial,review,reviewProgress,retainedReview,studioReview,studioPause}=posts.payload
  const inReview=!!(reviewProgress || retainedReview)
  const message=editorial?.confirmation?.unresolved
  const visible=posts.status==="ready" && studioReview && !studioPause && !inReview && !posts.approvedAt
  const keys=message && visible ? [...new Set(review?.issues.filter(i=>
    i.severity==="blocking" && i.message===message).map(i=>i.postKey))] : []
  const impact=editorial?.confirmation?.impact
  const additional=visible && impact?.scope==="additional" && !impact.placements.length
  return {inReview,week:message && (keys.length || additional) ?
    {message,keys,...(additional?{additional:true}:{})} : undefined}
}

export function recheckKeys(posts:PostsBatch, texts:EditorDesk["texts"], context=recheckContext(posts)):string[] {
  const {review,outline,editorial,reviewProgress,retainedReview}=posts.payload
  if(!texts || !review || !outline || posts.approvedAt || reviewProgress || retainedReview || context.inReview)return []
  const blocked=review.issues.filter(i=>i.severity==="blocking")
  if(blocked.some(i=>!outline.posts[weeklyPostIndex(i.postKey)]))return []
  return Object.entries(texts.holds??{}).flatMap(([key,hold])=>
    ["review","wording","visual","evidence"].includes(hold) && blocked.some(i=>i.postKey===key) &&
    !context.week?.keys.includes(key) && !blocked.some(i=>i.postKey===key && i.message===editorial?.confirmation?.unresolved) ? [key] : [])
}

export const editingAllowed=`NOT EXISTS(SELECT 1 FROM weekly_planning_events x WHERE x.run_id=r.id AND x.kind='studio-order')
      AND NOT EXISTS(SELECT 1 FROM weekly_video_production v WHERE v.run_id=r.id)
      AND NOT EXISTS(SELECT 1 FROM weekly_post_assets a WHERE a.run_id=r.id)
      AND NOT EXISTS(SELECT 1 FROM visual_generations g WHERE g.brand_id=r.brand_id AND g.target->>'runId'=r.id::text
        AND g.status IN ('pending','succeeded'))
      AND NOT EXISTS(SELECT 1 FROM cabinet_week_versions v WHERE v.brand_id=r.brand_id AND v.week_start=r.week_start
        AND v.created_at>r.created_at)`

export async function teamStatus(db:Pool|PoolClient,run:PlanningRun,posts:PostsBatch,desk:EditorDesk,context=recheckContext(posts)){
  if(context.week)desk.weekDecision=context.week
  const keys=recheckKeys(posts,desk.texts,context)
  const last=desk.turns.findLast(t=>t.team && t.teamCheck && !t.restored)
  const check=last?.teamCheck
  if(!keys.length&&!check)return
  const canStart=desk.writable && run.status==="ready" && !!keys.length &&
    !desk.turns.some(t=>t.status==="pending" || t.action==="apply") &&
    !!(await db.query(`SELECT 1 FROM weekly_planning_runs r WHERE r.id=$1 AND ${editingAllowed}`,[run.id])).rowCount
  desk.recheck=check && last ? {...check,state:last.status,canStart} :
    {keys,resolved:[],unresolved:[],failed:[],state:"available",canStart}
}

// Compare everything outside the successful keys, including receipts, private
// inputs, instruction history, scripts, other review findings and all dates.
function outside(payload:PostsPayload,resolved:Set<string>){
  const snapshot=structuredClone(payload)
  for(const key of resolved){
    delete snapshot.copies[key]
    delete snapshot.editorial?.scripts?.[key]
  }
  if(snapshot.editorial?.scripts && !Object.keys(snapshot.editorial.scripts).length)delete snapshot.editorial.scripts
  const keep=(p:{postKey:string})=>!resolved.has(p.postKey)
  if(snapshot.review){
    const r=snapshot.review
    r.summary=""
    r.issues=r.issues.filter(keep)
    if(r.editorial){
      r.editorial.posts=r.editorial.posts.filter(keep)
      if(!r.editorial.posts.length)delete r.editorial
    }
    if(r.creative){
      r.creative.posts=r.creative.posts.filter(keep)
      if(!r.creative.posts.length)delete r.creative
    }
  }
  return snapshot
}

export function checkedScope(original:PostsPayload,keys:string[],result:TeamRecheck):TeamCheck{
  const {payload,resolved,unresolved,failed}=result
  for (const [key,entry] of Object.entries(result.feedback??{})){
    if(!unresolved.some(row=>row.key===key) && !failed.includes(key) ||
       !entry.copy?.variants?.length || !entry.review ||
       entry.review.issues.some(issue=>issue.postKey!==key) ||
       entry.review.editorial?.posts.some(row=>row.postKey!==key) ||
       entry.review.creative?.posts.some(row=>row.postKey!==key))
      throw Error("Invalid private team feedback")
  }
  const actual=[...resolved,...unresolved.map(row=>row.key),...failed]
  if(!keys.length || !isDeepStrictEqual([...keys].sort(),actual.sort()) || !payload.review ||
     resolved.some(key=>!payload.copies[key] || isDeepStrictEqual(original.copies[key],payload.copies[key]) ||
      payload.review!.issues.some(i=>i.postKey===key && i.severity==="blocking") ||
      !payload.review!.editorial?.posts.some(p=>p.postKey===key && !p.issues.length)) ||
     !isDeepStrictEqual(outside(original,new Set(resolved)),outside(payload,new Set(resolved))))
    throw Error("Invalid team recheck result")
  return {keys,resolved,unresolved,failed}
}
