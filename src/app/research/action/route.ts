import { after } from "next/server"
import { researchStarted } from "../../../lib/measurement-receipts"
import { queueFreeResearch, runFreeResearch } from "../../../lib/brand/free-research"
import { prepareStudyIntake, revisePreview, studyPreview, validStudyPreview } from "../../../lib/brand/study-preview"
import { studioEnabled } from "../../../infrastructure/postgres/studio-access"
import { authOrigin } from "../../../lib/auth/environment"
import { claim } from "../../../lib/preview/store"
import { canStartStudy, getFreeStudy, validateStudy } from "../../../lib/brand/free-study"
import { admitStudy, recordFriendVisit, recordStudyShare } from "../../../lib/brand/study-metrics"
import { subscribed } from "../../../lib/brand/access"
import { studyTaken } from "../../../lib/brand/claims"
import { ensurePersonalWorkspace } from "../../../infrastructure/postgres/workspace-store"
import { currentSession } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { rememberBrand } from "../../_server/active-brand"
import { testingPayments } from "../../_server/sandbox"
import { visitor } from "../../_server/visitor"

export const runtime="nodejs"
const returnTo=(path:string)=>new Response(null,{status:303,headers:{
  Location:new URL(path,authOrigin()).href,"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"
}})
const issues={
  invalid:"გადაამოწმე ვებსაიტის მისამართი ან ბრენდის სახელი და მოკლე აღწერა.",
  confirm:"ხელახლა გადაამოწმე მონაცემები და დაადასტურე კვლევის დაწყება.",
  unavailable:"კვლევის დაწყება დროებით მიუწვდომელია. სცადე მოგვიანებით.",
  busy:"ამ ეტაპზე ბევრი კვლევა მიმდინარეობს. ცოტა ხანში სცადე ხელახლა.",
  taken:"ამ საიტისთვის უფასო კვლევა უკვე ჩატარებულია. თუ ეს შენი ბიზნესია, მოგვწერე hello@unda.pro. გაგრძელება ფასიანი ტარიფითაც შეგიძლია.",
  technical:"მოთხოვნა ვერ დამუშავდა. სცადე ხელახლა."
}
const json=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}})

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
  const interactive=request.headers.get("accept")?.includes("application/json")
  const go=(redirect:string)=>interactive?json({redirect}):returnTo(redirect)
  const fail=(issue:keyof typeof issues,status:number)=>interactive?
    json({issue,message:issues[issue]},status):returnTo("/research?issue="+issue)
  const session=await currentSession()
  if(!session?.user.emailVerified)return go("/login?next=%2Fresearch")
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
  if(paid)return go("/cabinet?tab=brand")
  if(action!=="start"&&action!=="intake"&&action!=="preview"&&action!=="retry"&&action!=="upgrade")return new Response(null,{status:400})
  try{
    const study=await getFreeStudy(pool,owner)
    const intake=action==="start"||action==="intake"||action==="preview"
    const input=intake?validateStudy({name:field("name"),website:field("website"),
      notes:field("notes"),topic:field("topic"),voice:field("voice")}):null
    if(intake&&study)return go("/cabinet?tab=overview")
    if(intake&&(!input||input.website&&/(^|\.)(linkedin\.com|tiktok\.com|x\.com|twitter\.com|youtube\.com)$/i.test(new URL(input.website).hostname)
      ||!(await canStartStudy(pool,owner))))return fail("invalid",400)
    const enabled=studioEnabled()
    // Say it before the owner fills in the answers, and once more at the start.
    if(intake&&input?.website&&await studyTaken(pool,(await ensurePersonalWorkspace(pool,owner)).workspaceId,input.website))
      return fail("taken",409)
    // No reservation, billing, study counters or launch on either review path.
    if(action==="intake")return input?await prepareStudyIntake(pool,owner,input,enabled):fail("invalid",400)
    if(action==="preview"){
      if(!input?.website)return fail("invalid",400)
      return data.has("intakeToken")?revisePreview(owner,input,data):await studyPreview(owner,input)
    }
    if(field("confirm")!=="yes"||input&&!validStudyPreview(owner,input,data))return fail("confirm",409)
    if(action==="retry"&&study?.status!=="failed"||action==="upgrade"&&(study?.status!=="ready"||study.result?.engine))
      return go("/research")
    if(!enabled)return fail("unavailable",503)
    if(!await admitStudy(pool,owner,await visitor(true)))return fail("busy",429)
    const job=await queueFreeResearch(pool,owner,action,input,action==="retry"?field("notes"):"")
    if(!job)return go("/research")
    after(()=>runFreeResearch(pool,job))
    await rememberBrand(job.brand)
    const noSite=action==="start"&&input?.website===""&&field("noSite")==="yes"
    const redirect=action==="upgrade"?"/research":"/cabinet?tab=overview"+(noSite?"&from=no-site":"")
    const response=interactive?json({started:true,redirect}):returnTo(redirect)
    if(action==="start")researchStarted(request,response,job.brand)
    return response
  }catch{
    return fail("technical",503)
  }
}
