import type { StudioSnapshot } from "../../lib/brand/studio-model"
import type { PresentationDocument } from "../../blueprints/social/brand-discovery/presentation"
import { freshSource } from "./studio-fresh"
import type { Pool } from "pg"
import { shift } from "../../application/analytics/brand-overview"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import type { PostOutline, PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import type { PreviousOrder } from "../../lib/brand/studio-previous"
import { projection, type ProductionOrder } from "./order-record"

type Row = {
  version: number
  receipt: ProductionOrder
  posts: PostOutline[]
  copies: PostsPayload["copies"]
}

// The fork identifies its source explicitly. Production consent and plan
// approval are separate, so a later approval cannot hide the source receipt.
export async function previousOrder(pool:Pool, current:PlanningRun | null):Promise<PreviousOrder | undefined> {
  if (!current || current.version < 2) return
  const { ownerId, brandId, week, version } = current
  const result = await pool.query<Row>(`
    SELECT r.version, e.payload AS receipt, p.payload#>'{outline,posts}' AS posts, p.payload->'copies' AS copies
    FROM weekly_planning_runs r
    JOIN brands b ON b.id=r.brand_id
    JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=r.owner_user_id
    JOIN weekly_post_batches p ON p.run_id=r.id AND p.status='ready' AND p.step='ready'
    JOIN weekly_planning_events e ON e.run_id=r.id AND e.kind='studio-order'
    WHERE r.owner_user_id=$1 AND r.brand_id=$2 AND r.week_start=$3::date AND r.version<$4
      AND e.payload->>'state'='done' AND e.payload->>'workspace'=w.id::text
      AND EXISTS (
        SELECT 1 FROM weekly_planning_events e2 JOIN weekly_planning_runs n ON n.id=e2.run_id
        WHERE e2.run_id=$5 AND e2.kind='studio-start'
          AND n.owner_user_id=r.owner_user_id AND n.brand_id=r.brand_id
          AND n.week_start=r.week_start AND n.version=$4
          AND e2.payload#>>'{replanFrom,id}'=r.id::text
          AND e2.payload#>>'{replanFrom,version}'=r.version::text
      )
    ORDER BY e.id DESC LIMIT 1`, [ownerId, brandId, week, version, current.id])
  return orderExcerpt(result.rows[0],week)
}

// A fresh cycle can show the previous work to its owner. This projection is
// intentionally separate from the working plan, context cache and replan undo.
export async function earlierCycle(pool:Pool,owner:string,brand:string,sessionId:string):Promise<StudioSnapshot["earlierCycle"]>{
  const previous=await freshSource(pool,owner,brand,sessionId)
  if(!previous)return
  const {studyId,strategyId,runId,week,version}=previous
  const result=await pool.query<Row & {document:PresentationDocument|null;objective:string;rationale:string;goal:string}>(`
    SELECT d.payload->'presentation' document, s.payload#>>'{proposal,objective}' objective,
      s.payload#>>'{proposal,rationale}' rationale,r.payload#>>'{plan,objective,objective}' goal,
      r.version,e.payload receipt,p.payload#>'{outline,posts}' posts,p.payload->'copies' copies
    FROM weekly_planning_runs r
    JOIN brands b ON b.id=r.brand_id
    JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=r.owner_user_id
    JOIN social_strategies s ON s.brand_id=b.id AND s.owner_user_id=w.owner_user_id AND s.id=$4
    JOIN brand_dossiers d ON d.brand_id=b.id AND d.session_id=$3
    JOIN weekly_post_batches p ON p.run_id=r.id AND p.status='ready'
    JOIN weekly_planning_events e ON e.run_id=r.id AND e.kind='studio-order' AND e.payload->>'workspace'=w.id::text
    WHERE w.owner_user_id=$1 AND b.id=$2 AND r.id=$5 AND r.version=$6 AND r.status='superseded'
      AND r.week_start=$7::date AND r.payload#>>'{socialStrategy,id}'=s.id::text
      AND s.payload#>>'{basis,sessionId}'=d.session_id::text
    ORDER BY e.id DESC LIMIT 1`,[owner,brand,studyId,strategyId,runId,version,week])
  const row=result.rows[0]
  if(!row)return
  const order=orderExcerpt(row,week)
  return {week,...(row.document?{document:row.document}:{}),strategy:{objective:row.objective,rationale:row.rationale},
    weeklyGoal:row.goal,...(order?{order}:{})}
}

function orderExcerpt(row:Row|undefined,week:string):PreviousOrder|undefined {
  if (!row || row.receipt.state !== "done" || !row.posts?.length) return
  const { estimate } = row.receipt
  if (row.posts.length !== estimate.count || row.receipt.items.some(item => item.status !== "ready")) return
  const { media } = projection(row.receipt)
  const posts:PreviousOrder["posts"] = []
  for (const [i, post] of row.posts.entries()) {
    const key = "p" + (i + 1)
    const copy = row.copies[key]
    if (!copy?.variants.length) return
    const date = estimate.moves.find(move => move.postKey === key)?.to ?? shift(week, post.dayOffset)
    posts.push({
      title:post.title, date,
      variants:copy.variants.map(({ channel, caption, frames, script, onScreenText }) => ({
        channel, caption, frames:frames.map(({heading,body}) => ({heading,body})), script, onScreenText,
      })),
      media:media.filter(item => item.postKey === key),
    })
  }
  // All items settled successfully. Use the agreed historical prices even
  // if the rates for a newly commissioned image or movie have since changed.
  return {
    version:row.version, state:"done", spent:estimate.total, total:estimate.total,
    lines:estimate.lines.map(({label,count,credits}) => ({label,count,credits})),
    posts:posts.sort((a,b) => a.date.localeCompare(b.date)),
  }
}
