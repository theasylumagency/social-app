import { after } from "next/server"
import { answerPortrait,observeSite,portrait } from "../../../infrastructure/postgres/portrait-store"
import { homeState } from "../../../lib/preview/store"
import { authenticateAccountRequest } from "../../_server/auth"
import { back,testingPayments } from "../../_server/sandbox"
import { getDatabasePool } from "../../_server/database"
import { rememberBrand } from "../../_server/active-brand"
import { brandWebsite } from "../../../lib/brand/website"
import { editWorkspace } from "../../../lib/billing/workspace"

export async function POST(request:Request){
  const auth=await authenticateAccountRequest(request)
  if(auth.error)return auth.error
  const data=await request.formData()
  const action=String(data.get("action"))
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
  const next=data.get("next")
  const tab=["week","strategy","content"].includes(action)?action:
    typeof next==="string"&&["connections","overview","results","week","strategy","content"].includes(next)?next:"brand"
  const id=await editWorkspace(getDatabasePool(),auth.session.user.id,data)
  if(id&&action!=="archive")await rememberBrand(id)
  if(id&&action==="save"&&testingPayments())after(()=>observeSite(getDatabasePool(),auth.session.user.id,id).catch(()=>console.warn("Brand site check deferred")))
  return back("/cabinet?tab="+tab+(id?action==="select"?"":"&saved=1":"&issue=brand"))
}
