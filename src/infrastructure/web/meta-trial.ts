import type { MetaTrialStore, TrialScope } from "../postgres/meta-trial-store"
import { MetaGraphError, type createMetaClient } from "../meta/graph"
import { callbackPath, metaOrigin, trialPath, type Pilot } from "../meta/pilot"
import { trialHtml, type TrialView } from "./meta-trial-view"

type Session = {user: {id: string; emailVerified: boolean}; session:{id: string}}
export type MetaTrialDeps = {
  pilot: Pilot
  session: (request: Request)=>Promise<Session|null>
  active: ()=>Promise<boolean>
  store: Pick<MetaTrialStore,"start"|"consume"|"save"|"take"|"peek">
  graph: ReturnType<typeof createMetaClient>
}
const ident = /^[a-zA-Z0-9_-]{43}$/
const cookieName = "__Secure-unda-meta-trial"
const headers = {
  "cache-control":"private, no-store", "referrer-policy":"no-referrer", "x-robots-tag":"noindex, nofollow",
  "x-content-type-options":"nosniff", "x-frame-options":"DENY",
  "content-security-policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
}
const cookie = (value="")=>cookieName+"="+value+"; Secure; HttpOnly; SameSite=Lax; Path="+trialPath+"; Max-Age="+(value?300:0)
function selection(r: Request) {
  const entries=(r.headers.get("cookie")||"").split(";").map(x=>x.trim()).filter(x=>x.startsWith(cookieName+"="))
  if(entries.length!==1)return ""
  const value=entries[0]!.slice(cookieName.length+1)
  return ident.test(value)?value:""
}
export const closedTrial = (status = 404)=>new Response(null,{status,headers})
function render(view:TrialView, status=200, clear=false) {
  return new Response(trialHtml(view),{status,headers:{...headers,
    "content-type":"text/html; charset=utf-8",
    "referrer-policy":view.step==="intro"||view.step==="confirm"?"same-origin":"no-referrer",
    ...(clear?{"set-cookie":cookie()}:{}),
  }})
}
type Reason=Extract<TrialView,{step:"error"}>["reason"]
const fail=(reason:Reason,status=400)=>render({step:"error",reason},status,true)
function back(reason?:Reason,id?:string) {
  return new Response(null,{status:303,headers:{...headers,location:metaOrigin+trialPath+(reason?"?issue="+reason:""),
    "set-cookie":cookie(id)}})
}

async function form(request:Request) {
  if(request.headers.get("content-type")?.split(";")[0]?.trim()!=="application/x-www-form-urlencoded")return null
  const reader=request.body?.getReader()
  if(!reader)return null
  const decoder=new TextDecoder("utf-8",{fatal:true})
  let data="", total=0
  for(;;){
    const {value,done}=await reader.read()
    if(done)break
    total+=value.byteLength
    if(total>512){await reader.cancel();return null}
    data+=decoder.decode(value,{stream:true})
  }
  const values=new URLSearchParams(data+decoder.decode())
  for(const k of values.keys())if(!["trial","action"].includes(k)||values.getAll(k).length!==1)return null
  return values
}

async function callback(q: URLSearchParams, scope:TrialScope, deps:MetaTrialDeps) {
  for(const key of q.keys())if(q.getAll(key).length!==1)return back("expired")
  const state=q.get("state")??""
  if(!ident.test(state))return back("expired")
  const receipt=await deps.store.consume(scope.ownerId,scope.sessionId,state)
  if(!receipt || receipt.brandId!==scope.brandId)return back("expired")
  if(q.has("error") || q.has("error_code"))return back(q.get("error")==="access_denied"?"cancelled":"unavailable")
  const code=q.get("code")
  if(!code)return back("expired")
  const token=await deps.graph.exchange(code)
  return back(undefined,await deps.store.save(receipt,token))
}

export async function metaTrialRequest(r:Request,d:MetaTrialDeps) {
  const url=new URL(r.url)
  const isCallback=url.pathname===callbackPath
  if((!isCallback&&url.pathname!==trialPath)||r.url.length>20_000)return closedTrial()
  if(r.method!=="GET"&&(r.method!=="POST"||isCallback))return closedTrial(405)
  if(r.method==="POST"&&(r.headers.get("origin")!==metaOrigin||url.search))return closedTrial(403)
  try {
    const session=await d.session(r)
    if(!session?.user.emailVerified || !session.session.id || session.user.id!==d.pilot.ownerId || !await d.active())return closedTrial()
    const scope={ownerId:session.user.id,brandId:d.pilot.brandId,sessionId:session.session.id}
    if(isCallback)return await callback(url.searchParams,scope,d)
    const trial=selection(r)
    if(r.method==="GET"){
      const issue=url.searchParams.get("issue")
      if(issue==="cancelled"||issue==="expired"||issue==="unavailable")return fail(issue,issue==="cancelled"?200:400)
      if(!trial)return render({step:"intro"})
      const token=await d.store.peek(scope,trial)
      if(!token)return fail("expired")
      const page=await d.graph.trialPage(token,d.pilot.pageId).catch(async error=>{
        await d.store.take(scope,trial)
        throw error
      })
      if(!page || page.id!==d.pilot.pageId){
        console.warn("UNDA_META_TRIAL selection different")
        await d.store.take(scope,trial)
        return fail("missing")
      }
      return render({step:"confirm",name:page.name,trial})
    }
    const data=await form(r)
    if(!data)return closedTrial(400)
    const action=data.get("action")
    if(action==="start" && !data.has("trial")){
      if(trial)await d.store.take(scope,trial)
      const state=await d.store.start(scope)
      return render({step:"login",url:d.graph.loginUrl(state)},200,true)
    }
    if(!trial || data.get("trial")!==trial || (action!=="confirm"&&action!=="cancel"))return closedTrial(400)
    const token=await d.store.take(scope,trial)
    if(!token)return fail("expired")
    if(action==="cancel")return fail("cancelled",200)
    const page=await d.graph.verifyPage(token,d.pilot.pageId)
    if(page.id!==d.pilot.pageId || !await d.active())return fail("missing")
    console.info("UNDA_META_TRIAL business page verified")
    return render({step:"success",name:page.name},200,true)
  } catch(error) {
    // Only fixed labels can reach service logs. Callback URLs, provider text and IDs stay private.
    const stage=isCallback?"callback":r.method==="GET"?"selection":"form"
    const kind=error instanceof MetaGraphError?error.code:"request"
    console.warn("UNDA_META_TRIAL",stage,kind)
    if(isCallback)return back("unavailable")
    if(error instanceof MetaGraphError && (error.code==="permissions"||error.code==="empty"))return fail(error.code)
    if(error instanceof MetaGraphError && error.code==="mismatch")return fail("missing")
    if(error instanceof Error && error.message==="Meta trial rate limited")return fail("limited",429)
    return fail("unavailable",503)
  }
}
