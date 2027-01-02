import { orderMedia } from "../../../infrastructure/postgres/order-media"
import { limitedBody } from "../../_server/limited-body"
import { photoResponse } from "../../../infrastructure/postgres/editor-photos"
import { materialRequest } from "./materials"
import { getReels,postReels } from "./reels"
import { cabinetStudio } from "../../../infrastructure/postgres/cabinet-studio-store"
import { cabinetInsights } from "../../../infrastructure/postgres/cabinet-insights-store"
import {callback,handleSite} from "./analytics"
import {DiscussionConflict} from "../../../infrastructure/postgres/cabinet-discussion-store"
import { cabinetWeek, WeekInputError } from "../../../infrastructure/postgres/cabinet-week-store"
import { parseWeek } from "../../../lib/brand/week"
import { StrategyConflict } from "../../../infrastructure/postgres/cabinet-strategy-store"
import { after } from "next/server"
import { answerPortrait,portrait } from "../../../infrastructure/postgres/portrait-store"
import { homeState } from "../../../lib/preview/store"
import { originalFlow } from "../../../infrastructure/web/original-flow"
import { currentSession, authenticateAccountRequest } from "../../_server/auth"
import { back,testingPayments } from "../../_server/sandbox"
import { getDatabasePool } from "../../_server/database"
import { rememberBrand } from "../../_server/active-brand"
import { brandWebsite } from "../../../lib/brand/website"
import { editWorkspace } from "../../../lib/billing/workspace"

// These are authenticated cabinet operations and share the existing brand route's
// size limits, rate limits, session checks and origin policy.
import {feedTrialResponse} from "../../../experiments/feed-trial-report"
import {GET as weeklyExperiment} from "../experiment/route"
import {GET as visualList} from "../../api/visuals/route"
import {GET as visualAsset} from "../../api/visuals/assets/route"
import {POST as generate} from "../../api/visuals/generate/route"
import {POST as attach} from "../../api/visuals/attach/route"
export async function GET(request:Request){
  const params=new URL(request.url).searchParams
  if(params.has("feedTrial")) {
    const session=await currentSession()
    return feedTrialResponse(params,session?.user.emailVerified?session.user.id:undefined,getDatabasePool)
  }
  if(params.get("weeklyExperiment")==="1" && params.size===1)return weeklyExperiment()
  if(params.has("orderMovie") || params.has("orderAsset")){
    const session=await currentSession()
    if(!session?.user.emailVerified)return new Response(null,{status:403})
    return orderMedia(request,getDatabasePool(),session.user.id)
  }
  if(params.has("editorPhoto")){
    const session=await currentSession()
    if(!session?.user.emailVerified)return new Response(null,{status:403})
    return photoResponse(getDatabasePool(),session.user.id,params)
  }
  if(new URL(request.url).searchParams.has("materials"))return materialRequest(request)
  if(new URL(request.url).searchParams.has("original")){
    const session=await currentSession()
    if(!session?.user.emailVerified)return new Response(null,{status:403})
    return originalFlow(request,getDatabasePool(),session.user.id,session.session.id)
  }
  if(new URL(request.url).searchParams.has("reel"))return getReels(request)
  const op=new URL(request.url).searchParams.get("visual")
  if(op==="list")return visualList(request)
  if(op==="asset")return visualAsset(request)
  return callback(request)
}

export async function POST(request:Request){
  if(new URL(request.url).searchParams.has("materials"))return materialRequest(request)
  if(new URL(request.url).searchParams.has("original")){
    const access=await authenticateAccountRequest(request)
    if(access.error)return access.error
    const session=access.session
    if(!session?.user.emailVerified)return new Response(null,{status:403})
    return originalFlow(request,getDatabasePool(),session.user.id,session.session.id)
  }
  if(new URL(request.url).searchParams.has("reel"))return postReels(request)
  const op=new URL(request.url).searchParams.get("visual")
  if(op==="generate")return generate(request)
  if(op==="attach")return attach(request)
  const auth=await authenticateAccountRequest(request)
  if(auth.error)return auth.error
  let data:FormData
  try{
    const body=await limitedBody(request,8*1024*1024+65536)
    data=await new Response(body,{headers:{"content-type":request.headers.get("content-type")??""}}).formData()
  }catch{return Response.json({message:"შეამოწმე შევსებული ველები. ფოტოების საერთო ზომა 8 მბ-ს არ უნდა აღემატებოდეს."},{status:413})}
  const action=String(data.get("action"))
  if(action.startsWith("studio."))return cabinetStudio(getDatabasePool(),auth.session.user.id,data,after)
  if(action.startsWith("insights."))return cabinetInsights(getDatabasePool(),auth.session.user.id,data)
  if(action.startsWith("ga.")||action.startsWith("site."))
    return handleSite({owner:auth.session.user.id,session:auth.session.session.id},data,action)
  if(action==="weekly.read"){
    if(!testingPayments())return new Response(null,{status:403})
    const start=String(data.get("week")??""),now=new Date()
    const cmd=parseWeek(data,start,now)
    if(!cmd)return new Response(null,{status:400})
    try{
      const view=await cabinetWeek(getDatabasePool(),auth.session.user.id,String(data.get("id")??""),start,cmd,now)
      if(!view)return new Response(null,{status:403})
      return Response.json(view,{headers:{"Cache-Control":"private, no-store"}})
    }catch(error){
      if(error instanceof StrategyConflict||error instanceof DiscussionConflict)return new Response(null,{status:409})
      if(error instanceof WeekInputError)return new Response(null,{status:400})
      throw error
    }
  }
  // Old tabs must not approve an unrelated template after the switch to the director's proposal.
  if(action.startsWith("strategy.")||action==="strategy"||action.startsWith("weekly.")&&action!=="weekly.read")
    return new Response(null,{status:409})
  if(action==="answer"){
    if(!testingPayments())return new Response(null,{status:403})
    const owner=auth.session.user.id,pool=getDatabasePool()
    if(!await answerPortrait(pool,owner,data))return new Response(null,{status:409})
    const {list}=await homeState(pool,owner)
    const report=await portrait(pool,owner,String(data.get("id")),list)
    if(!report)return new Response(null,{status:403})
    return Response.json(report.evidence,{headers:{"Cache-Control":"private, no-store"}})
  }
  if(action==="save"&&brandWebsite(String(data.get("website")??""))===null)
    return back("/cabinet?tab=brand&issue=website"+(data.get("id")?"":"&add=1"))
  const creating=action==="save"&&!data.get("id")
  if(creating&&!String(data.get("website")??"").trim()&&String(data.get("notes")??"").trim().length<40)
    return back("/cabinet?tab=brand&add=1&issue=description")
  const next=data.get("next")
  const tab=["week","strategy","content"].includes(action)?action:
    typeof next==="string"&&["connections","overview","results","week","strategy","content"].includes(next)?next:"brand"
  const id=await editWorkspace(getDatabasePool(),auth.session.user.id,data)
  if(!id&&action==="save"&&!data.get("id"))return back("/cabinet?tab=brand&add=1&issue=create")
  if(id&&action!=="archive")await rememberBrand(id)
  // Saving a new brand only prepares the network selection.
  return back("/cabinet?tab="+tab+(id?action==="select"?"":"&saved=1":"&issue=brand"))
}
