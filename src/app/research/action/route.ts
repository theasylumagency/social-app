import { after } from "next/server"
import { researchStarted } from "../../../lib/measurement-receipts"
import { queueFreeResearch, runFreeResearch } from "../../../lib/brand/free-research"
import { studyPreview, validStudyPreview } from "../../../lib/brand/study-preview"
import { studioEnabled } from "../../../infrastructure/postgres/studio-access"
import { creativeExplorationEnabled } from "../../../infrastructure/models/runtime-policy"
import { authOrigin } from "../../../lib/auth/environment"
import { claim } from "../../../lib/preview/store"
import { canStartStudy, getFreeStudy, validateStudy } from "../../../lib/brand/free-study"
import { admitStudy, recordFriendVisit, recordStudyShare } from "../../../lib/brand/study-metrics"
import { subscribed } from "../../../lib/brand/access"
import { currentSession } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { rememberBrand } from "../../_server/active-brand"
import { testingPayments } from "../../_server/sandbox"
import { visitor } from "../../_server/visitor"

export const runtime="nodejs"
const returnTo=(path:string)=>new Response(null,{status:303,headers:{
  Location:new URL(path,authOrigin()).href,"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"
}})

export async function GET(request:Request){
  if(!testingPayments()||new URL(request.url).searchParams.get("via")!=="friend")
    return new Response(null,{status:404})
  if(!request.headers.has("next-router-prefetch")&&!request.headers.has("purpose")){
    await recordFriendVisit(getDatabasePool(),await visitor(true))
  }
  return returnTo("/research?via=friend")
}

export async function POST(request:Request){
  if(!testingPayments())return new Response(null,{status:404})
  if(request.headers.get("origin")!==authOrigin())return new Response(null,{status:403})
  if(!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded"))
    return new Response(null,{status:415})
  const session=await currentSession()
  if(!session?.user.emailVerified)return returnTo("/login?next=%2Fresearch")
  const owner=session.user.id
  const data=await request.formData()
  const field=(key:string)=>String(data.get(key)??"").trim()
  const action=field("action")
  const pool=getDatabasePool()
  const paid=await subscribed(pool,owner)
  const archive="/cabinet?tab=brand&library=1"
  // Existing anonymous reports may still be claimed during their original
  // expiry window. No visitor can create more legacy reports.
  if(field("save")){
    try{
      const id=await claim(pool,owner,(await visitor()).browser,field("save"))
      return returnTo(paid?archive+"#research":"/research?view="+encodeURIComponent(id))
    }catch{return returnTo(paid?archive+"&issue=claim#research":"/research?issue=stale")}
  }
  if(action==="invite"){
    const kind=field("kind")
    if(paid||!(kind==="copy"||kind==="click"||kind==="share"))return new Response(null,{status:403})
    return new Response(null,{status:await recordStudyShare(pool,owner,kind)?204:403})
  }
  if(paid)return returnTo("/cabinet?tab=brand")
  if(action!=="start"&&action!=="preview"&&action!=="retry"&&action!=="upgrade")return new Response(null,{status:400})
  try{
    const study=await getFreeStudy(pool,owner)
    const intake=action==="start"||action==="preview"
    const input=intake?validateStudy({name:field("name"),website:field("website"),
      notes:field("notes"),topic:field("topic"),voice:field("voice")}):null
    if(intake&&(!input||study||!(await canStartStudy(pool,owner))))return returnTo("/research?issue=invalid")
    if(action==="preview")return input?studyPreview(owner,input):new Response(null,{status:400})
    if(field("confirm")!=="yes"||input&&!validStudyPreview(owner,input,data))return returnTo("/research?issue=confirm")
    if(action==="retry"&&study?.status!=="failed"||action==="upgrade"&&(study?.status!=="ready"||study.result?.engine))
      return returnTo("/research")
    if(!studioEnabled()||!creativeExplorationEnabled()||process.env.SOCIAL_F1_ENABLED?.trim().toLowerCase()==="false")
      return returnTo("/research?issue=unavailable")
    if(!await admitStudy(pool,owner,await visitor(true)))return returnTo("/research?issue=busy")
    const job=await queueFreeResearch(pool,owner,action,input,action==="retry"?field("notes"):"")
    if(!job)return returnTo("/research")
    after(()=>runFreeResearch(pool,job))
    await rememberBrand(job.brand)
    const response=returnTo("/research")
    if(action==="start")researchStarted(request,response,job.brand)
    return response
  }catch{
    return returnTo("/research?issue=technical")
  }
}
