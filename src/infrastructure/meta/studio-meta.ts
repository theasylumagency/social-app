import {createHmac, timingSafeEqual} from "node:crypto"
import type {FBScope} from "./facebook-types"
import {instagramConfig} from "./channel-config"
import {callbackPath, metaOrigin, metaPilot, trialPath, type Pilot} from "./pilot"

// A start grant can only enter OAuth. It cannot be used with the regular
// connection, content or publication forms. All return paths are local.
export function studioProof(scope:FBScope,key:string,platform:"facebook"|"instagram",pageId:string,step="start",code=""){
  return createHmac("sha256",Buffer.from(key,"base64"))
    .update(JSON.stringify(["studio.meta.v1",scope.ownerId,scope.brandId,scope.sessionId,scope.review,platform,pageId,step,code]))
    .digest("base64url")
}

export function matchesStudioProof(input:string,expected:string){
  return /^[a-zA-Z0-9_-]{43}$/.test(input)&&timingSafeEqual(Buffer.from(input),Buffer.from(expected))
}

export function studioMeta(pilot:Pilot,sessionId:string){
  const {ownerId,brandId,key,pageId}=pilot
  const scope={ownerId,brandId,sessionId,review:false}
  const brand="brand="+encodeURIComponent(brandId)
  const path=metaPilot()?.brandId===brandId?trialPath:trialPath+"?"+brand
  const username=pilot.instagram?.username??(pageId==="1549294398259662"?"unda_pro":"")
  const config=instagramConfig(pilot)
  const needsName=pilot.selectable===true&&!pilot.instagram
  const available=/^[1-9]\d{0,31}$/.test(config)&&!["1493160016340974","1133523323058693","1157543387094052"].includes(config)
  return {
    facebook:{url:path,csrf:studioProof(scope,key,"facebook",pageId)},
    instagram:available&&(needsName||username)?{url:trialPath+"?panel=channels&"+brand,
      csrf:studioProof(scope,key,"instagram",pageId),needsName}:null,
    page:pilot.connectedPage?.name??"",username,
  }
}
export type StudioMeta=ReturnType<typeof studioMeta>

export const studioReturn=metaOrigin+"/cabinet?tab=brand&connection="
export type StudioOutcome="connected"|"limited"|"cancelled"|"expired"|"permissions"|"mismatch"|"empty"|"failed"
export function studioDone(outcome:StudioOutcome){
  return new Response(null,{status:303,headers:{
    "Location":studioReturn+outcome,"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer",
    "X-Robots-Tag":"noindex, nofollow","X-Content-Type-Options":"nosniff",
  }})
}

export function studioLogin(url:string,state:string){
  const parsed=new URL(url)
  const q=parsed.searchParams
  if(parsed.origin!=="https://www.facebook.com"||parsed.username||parsed.password||parsed.hash||
    !/^\/v[1-9]\d*\.0\/dialog\/oauth$/.test(parsed.pathname)||q.size!==5||q.get("response_type")!=="code"||
    !/^\d+$/.test(q.get("client_id")??"")||!/^\d+$/.test(q.get("config_id")??"")||
    !/^(fb|ig)_[a-zA-Z0-9_-]{40}$/.test(state)||q.get("state")!==state||
    q.get("redirect_uri")!==metaOrigin+callbackPath)throw Error("unexpected Meta destination")
  return Response.json({url},{headers:{
    "Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","Cross-Origin-Resource-Policy":"same-origin",
    "X-Robots-Tag":"noindex, nofollow","X-Content-Type-Options":"nosniff",
  }})
}
