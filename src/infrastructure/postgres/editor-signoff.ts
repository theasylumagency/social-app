import { createHash } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import type { PlanningRun, PreparationItem } from "../../blueprints/social/weekly-planning/model"
import type { PostsBatch } from "../../blueprints/social/weekly-planning/posts"
import type { EditorDesk } from "../../lib/brand/weekly-editor"

// Text acceptance concerns the words and their intended placement. It cannot
// approve a plan, purchase a render, replace a preparation receipt or publish.
export function textReview(run:PlanningRun,posts:PostsBatch,tasks:readonly PreparationItem[],accepted:Set<string>,held:readonly string[]=[] ){
  const outline=posts.payload.outline?.posts??[],review=posts.payload.review
  const ready=posts.runId===run.id && posts.status==="ready" && posts.step==="ready" && !!posts.payload.studioReview &&
    !posts.payload.studioPause && !posts.payload.outlineOnly && !posts.payload.heldConcepts?.length &&
    !!run.payload.review && !run.payload.review.concerns.some(c=>c.severity==="blocking") && !!review
  const receipts:{key:string;revision:string}[]=[]
  const approvedKeys:string[]=[]
  let waiting=0
  for(const [index,p] of outline.entries()){
    const key="p"+(index+1),variants=posts.payload.copies[key]?.variants
    const open=tasks.filter(t=>!t.answer && t.postKeys.includes(key))
    if(open.some(t=>t.owner==="production" && t.id===key+"-original"))waiting++
    if(posts.approvedAt){approvedKeys.push(key);continue}
    if(!ready || !variants?.length || variants.length!==p.channels.length ||
      !p.channels.every(c=>variants.filter(v=>v.channel===c.channel).length===1) ||
      review.issues.some(i=>i.severity==="blocking" && (i.postKey===key||!outline[Number(i.postKey.slice(1))-1])) ||
      open.some(t=>t.owner==="brand" || t.invalid))continue
    const revision=createHash("sha256").update(JSON.stringify([run.id,run.version,run.ownerId,run.brandId,run.week,
      key,p.dayOffset,p.format,p.title,variants.map(v=>[v.channel,v.caption,v.frames.map(f=>[f.heading,f.body]),v.script,v.onScreenText])])).digest("hex")
    if(accepted.has(revision))approvedKeys.push(key)
    else if(!held.includes(key))receipts.push({key,revision})
  }
  return {summary:{total:outline.length,approved:approvedKeys.length,available:receipts.length,waiting,approvedKeys,availableKeys:receipts.map(r=>r.key)},receipts}
}

export async function reviewTexts(db:Pool|PoolClient,run:PlanningRun,posts:PostsBatch,tasks:readonly PreparationItem[],turns:EditorDesk["turns"]){
  const accepted=await db.query<{revision:string}>(`SELECT item->>'revision' AS revision
    FROM weekly_planning_events e CROSS JOIN LATERAL jsonb_array_elements(e.payload->'receipts') item
    WHERE e.run_id=$1 AND e.kind='editor-texts' AND e.payload->>'by'=$2 AND NOT EXISTS(
      SELECT 1 FROM weekly_planning_events r WHERE r.run_id=e.run_id AND r.kind='studio-posts-reverted' AND r.id>e.id)`,
    [run.id,run.ownerId])
  return textReview(run,posts,tasks,new Set(accepted.rows.map(row=>row.revision)),
    turns.flatMap(t=>t.action==="apply" && t.material ? t.material.postKeys : []))
}

export async function completeDesk(db:Pool|PoolClient,run:PlanningRun,posts:PostsBatch|null,tasks:readonly PreparationItem[],desk:EditorDesk){
  for(const request of desk.requests){
    if(!request.photo)continue
    const answer=[...desk.turns].reverse().find(t=>t.material?.requestId===request.photo!.id && t.stage===desk.stage)
    if(answer && answer.status!=="failed")request.photo.turnId=answer.id
  }
  if(posts && desk.stage==="copy")desk.texts=(await reviewTexts(db,run,posts,tasks,desk.turns)).summary
  return desk
}
