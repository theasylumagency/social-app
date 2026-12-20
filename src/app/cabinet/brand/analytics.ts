import {cookies} from "next/headers"
import {currentSession} from "../../_server/auth"
import {getDatabasePool} from "../../_server/database"
import {rememberBrand} from "../../_server/active-brand"
import {back,testingPayments} from "../../_server/sandbox"
import {GAError} from "../../../lib/brand/ga-client"
import {beginGA,finishGA,chooseGA,disconnectGA,verifyGATag,gaReport,type Viewer} from "../../../lib/brand/ga-link"
import {processSiteRequest} from "../../../lib/brand/site-requests"

const target="/cabinet?tab=connections"
const pending="unda-ga-pick"
function redirect(status:string){
  const response=new Response(null,{status:303,headers:{
    Location:back(target+(status?"&ga="+status:"")+"#website").headers.get("Location")!,
    "Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"
  }})
  return response
}
async function cookie(value:string){
  const jar=await cookies()
  jar.set(pending,value,{maxAge:value?900:0,path:"/cabinet",secure:process.env.NODE_ENV==="production",httpOnly:true,sameSite:"lax"})
}
function issue(e:unknown){return e instanceof GAError?e.kind:"temporary"}

export async function callback(request:Request){
  const user=await currentSession()
  if(!user?.user.emailVerified||!user.user.id||!user.session.id)return redirect("access")
  const {searchParams:q}=new URL(request.url)
  try{
    const a={owner:user.user.id,session:user.session.id}
    const result=await finishGA(getDatabasePool(),a,q.get("state")??"",q.has("error")?"":q.get("code")??"")
    await rememberBrand(result.brand)
    await cookie(result.box)
    return redirect(result.box?"choose":"cancel")
  }catch(e){return redirect(issue(e))}
}

export async function handleSite(a:Viewer,data:FormData,action:string){
  // POST is authenticated and origin-checked in route.ts. GA operations
  // recheck the owner, active plan and brand in ga-link before data access.
  // Existing owners can disconnect after expiry without reading statistics.
  if(!a.owner||!a.session)return new Response(null,{status:403})
  if(action.startsWith("site.")&&!testingPayments())return new Response(null,{status:403})
  const pool=getDatabasePool()
  const field=(k:string)=>String(data.get(k)??"")
  const id=field("id")
  if(action.startsWith("site.")){
    if(!await processSiteRequest(pool,a.owner,data))return back(target+"&issue=site#website")
    await rememberBrand(id)
    return back(target+"#website")
  }
  try{
    if(action==="ga.verify"){
      const check=await verifyGATag(pool,a,id,field("link"))
      return Response.json(check,{headers:{"Cache-Control":"private, no-store"}})
    }
    if(action==="ga.report"){
      const report=await gaReport(pool,a,id,field("from"),field("to"))
      return Response.json(report,{headers:{"Cache-Control":"private, no-store"}})
    }
    if(action==="ga.start"){
      const url=await beginGA(pool,a,id,field("host"))
      await cookie("")
      return new Response(null,{status:303,headers:{Location:url,"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}})
    }
    let status=""
    if(action==="ga.disconnect"){
      await disconnectGA(pool,a,id,field("link"))
      status="removed"
    }else if(action==="ga.choose"){
      const choice=field("choice")
      await chooseGA(pool,a,id,field("version"),(await cookies()).get(pending)?.value??"",choice)
      status=choice==="more"?"choose":choice==="cancel"?"cancel":"linked"
    }else return new Response(null,{status:400})
    if(status!=="choose")await cookie("")
    await rememberBrand(id)
    return redirect(status)
  }catch(e){
    if(action==="ga.report"||action==="ga.verify")return new Response(null,{status:issue(e)==="access"?403:503})
    return redirect(issue(e))
  }
}
