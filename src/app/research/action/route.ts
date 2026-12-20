import { authOrigin } from "../../../lib/auth/environment"
import { claim } from "../../../lib/preview/store"
import { canStartStudy, getFreeStudy, retryFreeStudy, startFreeStudy, validateStudy } from "../../../lib/brand/free-study"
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
  if(action!=="start"&&action!=="retry")return new Response(null,{status:400})
  if(field("confirm")!=="yes")return returnTo("/research?issue=confirm")
  try{
    const study=await getFreeStudy(pool,owner)
    if(study&&study.status!=="failed")return returnTo("/research")
    const input=action==="start"?validateStudy({name:field("name"),website:field("website"),
      notes:field("notes"),topic:field("topic"),voice:field("voice")}):null
    if(action==="start"&&(!input||study||!(await canStartStudy(pool,owner))))return returnTo("/research?issue=invalid")
    if(action==="retry"&&(!study||study.status!=="failed"))return returnTo("/research")
    if(!await admitStudy(pool,owner,await visitor(true)))return returnTo("/research?issue=busy")
    const result=input?await startFreeStudy(pool,owner,input):await retryFreeStudy(pool,owner,field("notes"))
    if(!result)return returnTo("/research?issue=invalid")
    if(result.brandId)await rememberBrand(result.brandId)
    return returnTo("/research")
  }catch{
    return returnTo("/research?issue=technical")
  }
}
