import {adConfigId,adGrant} from "../meta/ad-config"
import {listAdAccounts,listOwnedAdAccounts,PortfolioLookupUnavailable,verifyAdsRead} from "../meta/ad-accounts"
import {createMetaClient,MetaGraphError} from "../meta/graph"
import {callbackPath,metaOrigin,trialPath,type Pilot} from "../meta/pilot"
import {matchesStudioProof} from "../meta/studio-meta"
import type {AdAttempts} from "../postgres/ad-attempts"
import {adResultCookie,summarizeAds,type AdCheck} from "./ad-view"

const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer",
  "X-Robots-Tag":"noindex, nofollow","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"}
const deny=()=>new Response(null,{status:403,headers})
export const adReturn=metaOrigin+"/cabinet?tab=connections#meta-ads"

export async function adFlow(request:Request,pilot:Pilot,sessionId:string,
  attempts:Pick<AdAttempts,"start"|"consume">,fetchImpl:typeof fetch=fetch){
  const {pathname,searchParams:q}=new URL(request.url)
  const {ownerId,brandId,pageId,graph}=pilot
  const scope={ownerId,brandId,sessionId,review:false}
  const business=graph.businessId
  const grant=adGrant(pilot,sessionId)
  if(!business||!grant)return deny()
  const client=createMetaClient({...graph,configId:adConfigId},fetchImpl)
  if(pathname===trialPath){
    if(request.method!=="POST"||request.headers.get("origin")!==metaOrigin||
      q.size!==2||q.get("panel")!=="ads"||q.get("brand")!==brandId||
      !/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get("content-type")??"")||
      Number(request.headers.get("content-length"))>256)return deny()
    const reader=request.body?.getReader()
    if(!reader)return deny()
    const chunks:Uint8Array[]=[]
    let size=0
    for(;;){
      const part=await reader.read()
      if(part.done)break
      size+=part.value.byteLength
      if(size>256){await reader.cancel();return deny()}
      chunks.push(part.value)
    }
    const form=new URLSearchParams(Buffer.concat(chunks).toString("utf8"))
    if(form.size!==2||form.get("action")!=="ads_read"||!matchesStudioProof(form.get("csrf")??"",grant.csrf))return deny()
    const state=await attempts.start(scope,pageId,business)
    if(!/^ad_[\w-]{40}$/.test(state))return deny()
    return Response.json({url:client.loginUrl(state)},{headers})
  }
  const state=q.get("state")??""
  if(pathname!==callbackPath||request.method!=="GET"||q.has("brand")||q.has("panel")||
     q.getAll("state").length!==1||!/^ad_[\w-]{40}$/.test(state)||
     !await attempts.consume(scope,state,pageId,business))return deny()
  function done(result:AdCheck){
    return new Response(null,{status:303,headers:{...headers,Location:adReturn,"Set-Cookie":adResultCookie(pilot,sessionId,result)}})
  }
  if(q.has("error")||q.has("error_reason")||q.has("error_code")||q.has("error_description")){
    return done({kind:q.get("error_reason")==="user_denied"||q.get("error")==="access_denied"?"cancelled":"failed"})
  }
  if(q.getAll("code").length!==1||!q.get("code"))return done({kind:"failed"})
  try{
    const token=await client.exchange(q.get("code")!)
    const signal=AbortSignal.timeout(15000)
    try{
      const accounts=await listOwnedAdAccounts(graph,token,business,signal,fetchImpl)
      if(accounts.length)return done(summarizeAds(accounts,business))
      await verifyAdsRead(graph,token,signal,fetchImpl)
      return done({kind:"portfolioEmpty"})
    }catch(error){
      if(error instanceof PortfolioLookupUnavailable){
        // Keep the original discovery path for positive matches only. A profile
        // inventory cannot establish that the portfolio is empty.
        const result=summarizeAds(await listAdAccounts(graph,token,signal,fetchImpl),business)
        return done(result.kind==="matched"?{...result,partial:true}:{kind:"portfolioUnavailable"})
      }
      if(error instanceof MetaGraphError&&error.code==="permissions")return done({kind:"portfolioAccess"})
      throw error
    }
  }catch(error){
    return done({kind:error instanceof MetaGraphError&&["denied","permissions"].includes(error.code)?"permissions":"failed"})
  }
}
