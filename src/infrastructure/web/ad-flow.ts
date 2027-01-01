import {adConfigId,adGrant} from "../meta/ad-config"
import {type AdAccount,listAdAccounts,listOwnedAdAccounts,PortfolioLookupUnavailable,verifyAdsRead} from "../meta/ad-accounts"
import {createMetaClient,MetaGraphError} from "../meta/graph"
import {callbackPath,metaOrigin,trialPath,type Pilot} from "../meta/pilot"
import {matchesStudioProof} from "../meta/studio-meta"
import type {AdAttempts} from "../postgres/ad-attempts"
import {adCookie,adResultCookie,selectedAd,summarizeAds,unlinkProof,type AdReceipt} from "./ad-view"

const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer",
  "X-Robots-Tag":"noindex, nofollow","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"}
const deny=()=>new Response(null,{status:403,headers})
export const adReturn=metaOrigin+"/cabinet?tab=connections#meta-ads"

type AdStore=Pick<AdAttempts,"start"|"consume"|"offer"|"bind"|"disconnect"|"connection"|"recheck">

function selectionCookie(request:Request){
  const prefix=adCookie+"="
  const values=request.headers.get("cookie")?.split(";").map(part=>part.trim()).filter(part=>part.startsWith(prefix))
  return values?.length===1?values[0]!.slice(prefix.length):undefined
}

export async function adFlow(request:Request,pilot:Pilot,sessionId:string,
  attempts:AdStore,fetchImpl:typeof fetch=fetch){
  const {pathname,searchParams:q}=new URL(request.url)
  const {ownerId,brandId,pageId,graph}=pilot
  const scope={ownerId,brandId,sessionId,review:false}
  const business=graph.businessId
  const grant=adGrant(pilot,sessionId)
  if(!business||!grant)return deny()
  function done(check:AdReceipt["check"],extra:Omit<AdReceipt,"check">={}){
    return new Response(null,{status:303,headers:{...headers,Location:adReturn,
      "Set-Cookie":adResultCookie(pilot,sessionId,check,extra)}})
  }
  const stale=()=>done(null,{notice:"stale"})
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
    if(!matchesStudioProof(form.get("csrf")??"",grant.csrf))return deny()
    const action=form.get("action")
    if(action==="ads_link"||action==="ads_unlink"){
      const proof=form.get("proof")??""
      if(form.size!==3||!/^[-\w]{43}$/.test(proof))return deny()
      try{
        if(action==="ads_link"){
          const choice=selectedAd(pilot,sessionId,selectionCookie(request),proof)
          if(!choice||!await attempts.bind(scope,pageId,business,choice.nonce,choice.account))return stale()
          return done(null,{notice:"saved"})
        }
        const linked=await attempts.connection(scope,pageId,business)
        if(!linked||!matchesStudioProof(proof,unlinkProof(pilot,sessionId,linked)))return stale()
        if(!await attempts.disconnect(scope,pageId,business,linked.revision))return stale()
        return done(null,{notice:"removed"})
      }catch{return done(null,{notice:"unavailable"})}
    }
    if(form.size!==2||action!=="ads_read")return deny()
    const state=await attempts.start(scope,pageId,business)
    if(!/^ad_[\w-]{40}$/.test(state))return deny()
    return Response.json({url:client.loginUrl(state)},{headers})
  }
  const state=q.get("state")??""
  if(pathname!==callbackPath||request.method!=="GET"||q.has("brand")||q.has("panel")||
     q.getAll("state").length!==1||!/^ad_[\w-]{40}$/.test(state)||
     !await attempts.consume(scope,state,pageId,business))return deny()
  if(q.has("error")||q.has("error_reason")||q.has("error_code")||q.has("error_description")){
    return done({kind:q.get("error_reason")==="user_denied"||q.get("error")==="access_denied"?"cancelled":"failed"})
  }
  if(q.getAll("code").length!==1||!q.get("code"))return done({kind:"failed"})
  try{
    const token=await client.exchange(q.get("code")!)
    const signal=AbortSignal.timeout(15000)
    let accounts:AdAccount[]
    let partial=false
    try{
      accounts=await listOwnedAdAccounts(graph,token,business,signal,fetchImpl)
      if(!accounts.length)await verifyAdsRead(graph,token,signal,fetchImpl)
    }catch(error){
      if(!(error instanceof PortfolioLookupUnavailable)){
        if(error instanceof MetaGraphError&&error.code==="permissions")return done({kind:"portfolioAccess"})
        throw error
      }
      // A partial profile lookup is evidence only for explicit matching owners.
      partial=true
      accounts=(await listAdAccounts(graph,token,signal,fetchImpl)).filter(a=>a.businessId===business)
      if(!accounts.length)return done({kind:"portfolioUnavailable"})
    }
    const linked=await attempts.connection(scope,pageId,business)
    if(linked){
      const match=accounts.find(a=>a.businessId===business&&a.id===linked.id&&a.status===1)
      if(!match)return partial?done({kind:"portfolioUnavailable"}):done(null,{notice:"changed"})
      const nonce=await attempts.offer(scope,pageId,business,state)
      if(!nonce||!await attempts.recheck(scope,pageId,business,nonce,linked.revision,{
        id:match.id,name:match.name,currency:match.currency,timezone:match.timezone,businessId:business,status:1
      }))return stale()
      return done(null,{notice:"verified"})
    }
    if(!accounts.length)return done({kind:"portfolioEmpty"})
    // Keep the visible sample and the signed IDs in exactly the same order.
    // An inactive row must not crowd a usable choice out of a limited preview.
    if(accounts.length>3)accounts.sort((a,b)=>Number(b.status===1)-Number(a.status===1))
    const result=summarizeAds(accounts,business)
    if(result.kind!=="matched")return done({kind:"portfolioUnavailable"})
    const check=partial?{...result,partial:true as const}:result
    if(!check.sample.some(item=>item.active))return done(check)
    const nonce=await attempts.offer(scope,pageId,business,state)
    if(!nonce)return stale()
    const ids=accounts.filter(a=>a.businessId===business).slice(0,check.sample.length).map(a=>a.id)
    return done(check,{offer:{nonce,ids}})
  }catch(error){
    return done({kind:error instanceof MetaGraphError&&["denied","permissions"].includes(error.code)?"permissions":"failed"})
  }
}
