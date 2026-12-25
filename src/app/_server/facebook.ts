import "server-only"
import { createFacebook } from "../../infrastructure/meta/facebook"
import type { FBScope, FBVisual } from "../../infrastructure/meta/facebook-types"
import { metaPilot, metaOrigin } from "../../infrastructure/meta/pilot"
import { FacebookStore } from "../../infrastructure/postgres/facebook-store"
import { facebookFlow, fbReviewerCallback } from "../../infrastructure/web/facebook-flow"
import { betaEligible } from "../../lib/auth/beta"
import { subscribed } from "../../lib/brand/access"
import { currentWeek } from "../../application/dashboard/model"
import { getAuth } from "./auth"
import { getDatabasePool } from "./database"
import { betaResponse, reviewerSession } from "./beta"

export async function handleFacebook(request:Request,review:boolean){
  if(request.method==="POST"&&request.headers.get("origin")!==metaOrigin)return betaResponse(null,403)
  const pilot=metaPilot()
  if(!pilot?.graph.businessId||process.env.UNDA_ACCESS_MODE!=="closed-beta")return betaResponse(null,404)
  try {
    const pool=getDatabasePool()
    let scope:FBScope
    if(review){
      const active=await reviewerSession(request)
      if(!active)return betaResponse(null,404)
      scope={ownerId:"review",brandId:"review",sessionId:active.id,review:true}
    }else{
      const active=await getAuth().api.getSession({headers:request.headers})
      if(!active||active.user.id!==pilot.ownerId||!betaEligible(active.user))return betaResponse(null,403)
      scope={ownerId:pilot.ownerId,brandId:pilot.brandId,sessionId:active.session.id,review:false}
    }
    const store=new FacebookStore(pool,pilot.key)
    const assets={businessId:pilot.graph.businessId,pageId:pilot.pageId,review}
    const canPublish=review||await subscribed(pool,pilot.ownerId)
    const graph=createFacebook({...pilot.graph,configId:"1493160016340974"})
    const visualFilter=` FROM visual_assets a JOIN visual_generations g ON g.id=a.generation_id
      JOIN workspaces w ON w.id=g.workspace_id JOIN brands b ON b.id=g.brand_id AND b.workspace_id=w.id
      WHERE w.owner_user_id=$1 AND g.brand_id=$2 AND g.status='succeeded'
      AND NOT EXISTS(SELECT 1 FROM brand_profiles bp WHERE bp.brand_id=b.id AND bp.archived)`
    const gallery=review||!canPublish?{}:{
      visuals:async()=>(await pool.query<FBVisual>(`SELECT g.id,g.aspect_ratio AS ratio,
        coalesce(nullif(left(g.metadata->>'project',80),''),'UNDA') AS label`+visualFilter+
        " ORDER BY g.created_at DESC,g.id DESC LIMIT 24",[pilot.ownerId,pilot.brandId])).rows,
      asset:async(id:string)=>{
        const found=await pool.query<{content:Buffer}>("SELECT a.content"+visualFilter+" AND g.id=$3::uuid",
          [pilot.ownerId,pilot.brandId,id])
        return found.rows[0]?{bytes:found.rows[0].content,mime:"image/webp"}:null
      }
    }
    return await facebookFlow(request,{scope,assets,store,graph,key:pilot.key,canPublish,...gallery,seed:async()=>{
      if(review)return "A sample post from the UNDA Social review workspace."
      const result=await pool.query<{body:string}>("SELECT n.body FROM brand_work_notes n JOIN brands b ON b.id=n.brand_id JOIN workspaces w ON w.id=b.workspace_id WHERE w.owner_user_id=$1 AND n.brand_id=$2 AND n.period=$3 AND n.section='content' LIMIT 1",
        [pilot.ownerId,pilot.brandId,currentWeek(new Date())])
      return result.rows[0]?.body??""
    }})
  }catch{
    console.warn("UNDA_FACEBOOK entry unavailable")
    return betaResponse(null,503)
  }
}
export async function facebookCallback(request:Request){
  return handleFacebook(request,fbReviewerCallback(request))
}
export async function clearFacebookReview(id:string){
  const pilot=metaPilot()
  if(pilot)await new FacebookStore(getDatabasePool(),pilot.key).clearReview(id)
}
