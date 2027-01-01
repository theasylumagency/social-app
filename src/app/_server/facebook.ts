import "server-only"
import { after } from "next/server"
import { reviewAudience } from "../../infrastructure/postgres/audience-research"
import { createFacebook } from "../../infrastructure/meta/facebook"
import type { FBScope, FBVisual } from "../../infrastructure/meta/facebook-types"
import { metaPilots, metaOrigin, callbackPath } from "../../infrastructure/meta/pilot"
import { ChannelStore } from "../../infrastructure/postgres/channel-store"
import { channelFlow } from "../../infrastructure/web/channel-flow"
import { AdAttempts } from "../../infrastructure/postgres/ad-attempts"
import { isAdsCallback } from "../../infrastructure/meta/ad-config"
import { adFlow, adReturn } from "../../infrastructure/web/ad-flow"
import { facebookExclusions, memberPilot, instagramConfig, requestPilot, shareInstagram } from "../../infrastructure/meta/channel-config"
import { FacebookStore } from "../../infrastructure/postgres/facebook-store"
import { facebookFlow, fbReviewerCallback } from "../../infrastructure/web/facebook-flow"
import { betaEligible } from "../../lib/auth/beta"
import { subscribed } from "../../lib/brand/access"
import { currentWeek } from "../../application/dashboard/model"
import { getAuth } from "./auth"
import { getDatabasePool } from "./database"
import { betaResponse, reviewerSession } from "./beta"
import { rememberBrand } from "./active-brand"
import { studioReturn } from "../../infrastructure/meta/studio-meta"

export async function handleFacebook(request:Request,review:boolean){
  if(request.method==="POST"&&request.headers.get("origin")!==metaOrigin)return betaResponse(null,403)
  const pilots=metaPilots()
  const primary=pilots[0]
  if(!primary?.graph.businessId||process.env.UNDA_ACCESS_MODE!=="closed-beta")return betaResponse(null,404)
  try {
    const pool=getDatabasePool()
    const url=new URL(request.url), q=url.searchParams
    const channels=url.pathname===callbackPath?q.get("state")?.startsWith("ig_"):q.get("panel")==="channels"
    const ads=url.pathname===callbackPath?isAdsCallback(q.get("state")??""):q.get("panel")==="ads"
    if(review&&(channels||ads||q.has("panel")||q.has("brand")))return betaResponse(null,404)
    let selected=primary
    let scope:FBScope
    if(review){
      const active=await reviewerSession(request)
      if(!active)return betaResponse(null,404)
      scope={ownerId:"review",brandId:"review",sessionId:active.id,review:true}
    }else{
      const active=await getAuth().api.getSession({headers:request.headers})
      if(!active||!betaEligible(active.user))return betaResponse(null,403)
      if(ads){
        const db=new AdAttempts(pool)
        const callback=url.pathname===callbackPath
        const id=callback?await db.resolve(q.get("state")??"",active.session.id,active.user.id):q.get("brand")
        const pilot=id?await memberPilot(pool,active.user.id,id):null
        if(!pilot||pilot.ownerId!==active.user.id||!pilot.connectedPage){
          return callback?betaResponse(null,303,"/cabinet?tab=connections&adcheck=expired#meta-ads"):betaResponse(null,403)
        }
        const result=await adFlow(request,pilot,active.session.id,db,fetch,undefined,
          (owner,brand,revision,question)=>after(async()=>{
            try { await reviewAudience(pool,owner,brand,revision,question) }
            catch { console.warn("Audience review unavailable. Observation preserved.") }
          }))
        if(result.status===303&&result.headers.get("location")===adReturn)await rememberBrand(pilot.brandId)
        return result
      }
      const chosen=await requestPilot(url,pilots,pool,active.session.id,active.user.id)
      if(!chosen||chosen.ownerId!==active.user.id)return betaResponse(null,403)
      selected=chosen
      scope={ownerId:chosen.ownerId,brandId:chosen.brandId,sessionId:active.session.id,review:false}
    }
    const pilot=selected
    async function finish(result:Response){
      // Only the flow can construct this location, after the OAuth state or
      // page choice has resolved to the authenticated owner's exact brand.
      if(!review&&result.status===303&&result.headers.get("location")?.startsWith(studioReturn)){
        await rememberBrand(pilot.brandId)
      }
      return result
    }
    const choosing=!review&&pilot.selectable===true&&!pilot.pageId
    if(!pilot.graph.businessId&&(!choosing||channels))return betaResponse(null,404)
    const store=new FacebookStore(pool,pilot.key,true)
    const assets={businessId:pilot.graph.businessId??"",pageId:pilot.pageId,review,
      ...(choosing?{choosing:true as const}:{})}
    const canPublish=review||await subscribed(pool,pilot.ownerId)
    const graph=createFacebook({...pilot.graph,configId:"1493160016340974"})
    const visualFilter=` FROM visual_assets a JOIN visual_generations g ON g.id=a.generation_id
      JOIN workspaces w ON w.id=g.workspace_id JOIN brands b ON b.id=g.brand_id AND b.workspace_id=w.id
      WHERE w.owner_user_id=$1 AND g.brand_id=$2 AND g.status='succeeded'
      AND NOT EXISTS(SELECT 1 FROM brand_profiles bp WHERE bp.brand_id=b.id AND bp.archived)`
    const gallery=review||!canPublish?{}:{
      visuals:async()=>(await pool.query<FBVisual>(`SELECT g.id,g.aspect_ratio AS ratio,
        coalesce(nullif(left(g.metadata->>'project',80),''),'ვიზუალი') AS label`+visualFilter+
        " ORDER BY g.created_at DESC,g.id DESC LIMIT 24",[pilot.ownerId,pilot.brandId])).rows,
      asset:async(id:string)=>{
        const found=await pool.query<{content:Buffer}>("SELECT a.content"+visualFilter+" AND g.id=$3::uuid",
          [pilot.ownerId,pilot.brandId,id])
        return found.rows[0]?{bytes:found.rows[0].content,mime:"image/webp"}:null
      }
    }
    if(channels){
      if(review||!canPublish||!gallery.visuals||!gallery.asset)return betaResponse(null,403)
      return await finish(await channelFlow(request,{db:new ChannelStore(pool,pilot.key,scope,true),scope,store,pilot,
        configId:instagramConfig(pilot),sharing:shareInstagram(),asset:gallery.asset,visuals:gallery.visuals,
        reels:async()=>(await pool.query<{id:string;label:string}>(`SELECT r.id,
          to_char(r.created_at AT TIME ZONE 'Asia/Tbilisi','DD.MM.YYYY HH24:MI')||' · '||left(r.concept,90) AS label
          FROM reel_jobs r JOIN reel_movies m ON m.job_id=r.id WHERE r.owner_id=$1 AND r.brand_id=$2 AND r.state='ready'
          ORDER BY r.created_at DESC LIMIT 24`,[pilot.ownerId,pilot.brandId])).rows}))
    }
    const routing=pilot.brandId===primary.brandId?{}:{brandRoute:pilot.brandId}
    const excluded=review||choosing?await facebookExclusions(pool,pilots,review,pilot.brandId):[]
    const allowCards=!review&&pilot.brandId===primary.brandId&&pilot.pageId===primary.pageId&&
      pilot.graph.businessId===primary.graph.businessId
    return await finish(await facebookFlow(request,{scope,assets,store,graph,key:pilot.key,canPublish,...(!review&&pilot.brandName?{brandName:pilot.brandName}:{}),...routing,excluded,allowCards,...gallery,seed:async()=>{
      if(review)return "A sample post from the UNDA Social review workspace."
      const result=await pool.query<{body:string}>("SELECT n.body FROM brand_work_notes n JOIN brands b ON b.id=n.brand_id JOIN workspaces w ON w.id=b.workspace_id WHERE w.owner_user_id=$1 AND n.brand_id=$2 AND n.period=$3 AND n.section='content' LIMIT 1",
        [pilot.ownerId,pilot.brandId,currentWeek(new Date())])
      return result.rows[0]?.body??""
    }}))
  }catch{
    console.warn("UNDA_FACEBOOK entry unavailable")
    return betaResponse(null,503)
  }
}
export async function facebookCallback(request:Request){
  const state=new URL(request.url).searchParams.get("state")??""
  return handleFacebook(request,!state.startsWith("ig_")&&!isAdsCallback(state)&&fbReviewerCallback(request))
}
export async function clearFacebookReview(id:string){
  const pilot=metaPilots()[0]
  if(pilot)await new FacebookStore(getDatabasePool(),pilot.key).clearReview(id)
}
