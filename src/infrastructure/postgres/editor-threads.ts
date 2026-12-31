import type { Pool, PoolClient } from "pg"
import type { EditorDesk, EditorStage, EditorTurn } from "../../lib/brand/weekly-editor"
import type { PlanningRun, PlanningPayload } from "../../blueprints/social/weekly-planning/model"
import type { PostsBatch, PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { studioBrand, freeGrant } from "./studio-access"

export type DraftVersion={posts?:PostsPayload; plan?:PlanningPayload}
export type EditorRecord={
  turn:EditorTurn; batchAt:string|null; planAt:string
  /** The owner-visible question selected on this revision, never a receipt. */
  answerTo?:{text:string;postKeys:string[]}
  proposal?:DraftVersion; previous?:DraftVersion; instruction?:string
  // Never part of EditorTurn, the client, or another planning cycle.
  rejected?:import("../../application/weekly-planning/team-recheck").TeamFeedback
  lease?:string; expires?:number
}

export function editorStage(run:PlanningRun,posts:PostsBatch|null):EditorStage|undefined {
  if(!run.payload.plan || !["ready","approved"].includes(run.status) || studioBrand()!==run.brandId || freeGrant())return
  if(!posts)return "plan"
  if(!posts.payload.studioReview||!posts.payload.outline)return
  if(posts.payload.studioPause)return "outline"
  if(posts.status==="ready"&&posts.step==="ready")return "copy"
}

// A new outline after a rewind has its own p1, p2, etc. An abandoned draft's
// notes must not resurface as instructions on a different post with the same index.
const currentThread=`e.kind='weekly-editor' AND e.run_id=$1 AND NOT EXISTS(
    SELECT 1 FROM weekly_planning_events z WHERE z.run_id=e.run_id AND z.id>e.id
    AND z.kind='studio-posts-reverted' AND e.payload#>>'{turn,stage}'<>'plan'
    AND (z.payload->>'studioPause'='true' OR e.payload#>>'{turn,stage}'='copy'))`

type Db=Pool|PoolClient

export async function editorHistory(db:Db,run:PlanningRun,batch:PostsBatch|null,stage:EditorStage,writable:boolean):Promise<EditorDesk["turns"]>{
  const result=await db.query<{turn:EditorTurn;current:boolean;proposal:boolean;previous:boolean}>(`
    SELECT e.payload->'turn' turn,(e.payload->>'batchAt' IS NOT DISTINCT FROM $2::text
      AND e.payload->>'planAt'=$3) AS current,e.payload?'proposal' AS proposal,e.payload?'previous' AS previous
    FROM weekly_planning_events e WHERE ${currentThread} ORDER BY e.id`,[run.id,batch?.updatedAt??null,run.updatedAt])
  return result.rows.map(({turn,current,proposal,previous})=>{
    if(turn.team && (!current || turn.restored)){
      delete turn.teamCheck
      delete turn.teamCarried
      delete turn.teamBefore
    }
    if(!current && turn.status==="pending")return {...turn,status:"failed"}
    if(!current || turn.stage!==stage || !writable || turn.dismissed || turn.restored)return turn
    if(previous&&turn.applied)return {...turn,action:"restore"}
    if(proposal&&!turn.applied)return {...turn,action:"apply"}
    return turn
  })
}

export async function editorRecord(c:PoolClient,runId:string,id:string){
  const rows=await c.query<{id:string;payload:EditorRecord}>(`SELECT e.id,e.payload FROM weekly_planning_events e
    WHERE ${currentThread} AND e.payload#>>'{turn,id}'=$2 FOR UPDATE`,[runId,id])
  return rows.rows[0]
}

export async function editorRules(db:Db,owner:string,brand:string):Promise<string[]>{
  if(studioBrand()!==brand || freeGrant())return []
  const rules=await db.query<{rule:string}>(`SELECT e.payload->>'instruction' AS rule FROM weekly_planning_events e
    JOIN weekly_planning_runs r ON r.id=e.run_id WHERE r.owner_user_id=$1 AND r.brand_id=$2
    AND e.kind='weekly-editor' AND e.payload#>>'{turn,permanent}'='true' AND e.payload#>>'{turn,applied}'='true'
    AND e.payload#>>'{turn,restored}' IS DISTINCT FROM 'true' AND e.payload ? 'instruction' ORDER BY e.id DESC LIMIT 30`,[owner,brand])
  return rules.rows.reverse().map(r=>r.rule)
}

// Serialize studio advances and questions with the same lock used by the editor.
// No outstanding reply or unaccepted proposal may be published by an old tab.
export async function assertEditorSettled(c:PoolClient,runId:string){
  const outstanding=await c.query(`SELECT 1 FROM weekly_planning_events e JOIN weekly_planning_runs r ON r.id=e.run_id
    LEFT JOIN weekly_post_batches p ON p.run_id=r.id
    WHERE ${currentThread} AND date_trunc('milliseconds',r.updated_at)=(e.payload->>'planAt')::timestamptz
    AND date_trunc('milliseconds',p.updated_at) IS NOT DISTINCT FROM (e.payload->>'batchAt')::timestamptz
    AND (e.payload#>>'{turn,status}'='pending' OR e.payload?'proposal') LIMIT 1`,[runId])
  if(outstanding.rows.length)throw Error("Unfinished editor request")
}
