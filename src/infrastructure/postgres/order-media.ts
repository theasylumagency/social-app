import type { Pool } from "pg"
import { visualUuid } from "../../application/visuals/input"
import { movieResponse } from "../web/reel-video"
import { studioProfile } from "./studio-access"

// Resolve private order assets only through the authenticated owner's workspace.
export async function orderMedia(request:Request,db:Pool,owner:string){
  const params=new URL(request.url).searchParams
  const video=params.has("orderMovie")
  const id=params.get(video?"orderMovie":"orderAsset")
  const missing=()=>new Response(null,{status:404,headers:{"Cache-Control":"private, no-store"}})
  if(!visualUuid(id))return missing()
  const row=(await db.query<{brand:string;content:Buffer}>(video?`
    SELECT j.brand_id brand,m.content FROM reel_jobs j JOIN reel_movies m ON m.job_id=j.id
    JOIN brands b ON b.id=j.brand_id JOIN workspaces w ON b.workspace_id=w.id AND w.owner_user_id=j.owner_id
    WHERE j.id=$1 AND j.owner_id=$2 AND j.state='ready' AND j.profile->>'studioOrder'='true'`:`
    SELECT r.brand_id brand,a.content FROM weekly_post_assets a JOIN weekly_planning_runs r ON a.run_id=r.id
    JOIN brands b ON b.id=r.brand_id JOIN workspaces w ON b.workspace_id=w.id AND w.owner_user_id=r.owner_user_id
    WHERE a.id=$1 AND r.owner_user_id=$2 AND EXISTS(SELECT 1 FROM weekly_planning_events e
      WHERE e.run_id=r.id AND e.kind='studio-order' AND e.payload->'attached' @> jsonb_build_array(jsonb_build_object('id',a.id::text)))`,
    [id,owner])).rows[0]
  if(!row || !await studioProfile(db,owner,row.brand))return missing()
  if(video)return movieResponse(request,row.content)
  const type=row.content[0]===0xff?"image/jpeg":row.content[0]===0x89?"image/png":"image/webp"
  return new Response(new Uint8Array(row.content),{headers:{"Content-Type":type,"Cache-Control":"private, no-store",
    "X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"}})
}
