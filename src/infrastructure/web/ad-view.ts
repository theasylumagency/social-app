import type {AdAccount,AdManagementCheck} from "../meta/ad-accounts"
import {readAudienceRequest} from "../../application/team/audience-research"
import {adGrant,managementPilot} from "../meta/ad-config"
import type {Pilot} from "../meta/pilot"
import {matchesStudioProof,studioProof} from "../meta/studio-meta"
import type {AdAttempts,AdConnection} from "../postgres/ad-attempts"
import {createConnectionContextCipher} from "../zernio/connection-context"

export const adCookie="__Host-unda-ads-check"
type Sample={name:string;last:string;currency:string;timezone:string;active:boolean}
export type AdCheck={kind:"cancelled"|"failed"|"permissions"|"empty"|"unknown"|"different"|
  "portfolioEmpty"|"portfolioAccess"|"portfolioUnavailable"}
  |{kind:"matched";count:number;sample:Sample[];partial?:true}
export type AdNotice="saved"|"removed"|"stale"|"verified"|"changed"|"unavailable"
type Offer={nonce:string;ids:string[]}
export type ManagementOutcome=AdManagementCheck|"cancelled"
export type AudienceOutcome="cancelled"|"permissions"|"failed"|"portfolioUnavailable"|"checked"
export type AudiencePanel=NonNullable<ReturnType<typeof audienceView>>&{outcome?:AudienceOutcome}
export type AdReceipt={check:AdCheck|null;offer?:Offer;notice?:AdNotice;
  audience?:{revision:string;requestId:string;outcome:AudienceOutcome};
  management?:{revision:string;outcome:ManagementOutcome}}
function preview(a:Pick<AdAccount,"name"|"id"|"currency"|"timezone"|"status">):Sample{
  return {name:Array.from(a.name).slice(0,60).join(""),last:a.id.slice(-4),currency:a.currency,
    timezone:a.timezone,active:a.status===1}
}

// Only this Page's business is eligible. No provider credential is retained.
export function summarizeAds(accounts:AdAccount[],businessId:string):AdCheck{
  if(!accounts.length)return {kind:"empty"}
  const own=accounts.filter(account=>account.businessId===businessId)
  if(!own.length)return {kind:accounts.some(account=>!account.businessId)?"unknown":"different"}
  return {kind:"matched",count:own.length,sample:own.slice(0,3).map(preview)}
}
const binding=(p:Pilot,session:string)=>JSON.stringify(["ads.check.v1",p.ownerId,p.brandId,p.pageId,p.graph.businessId,session])
const ttl=180
export function adResultCookie(p:Pilot,session:string,check:AdCheck|null,extra:Omit<AdReceipt,"check">={}){
  const box=createConnectionContextCipher(p.key).seal(JSON.stringify({check,...extra,until:Date.now()+ttl*1000}),binding(p,session))
  const value=Buffer.concat([box.iv,box.tag,box.ciphertext]).toString("base64url")
  if(value.length>3500)throw new Error("Ad account receipt too large")
  return adCookie+"="+value+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age="+ttl
}
function readReceipt(p:Pilot,session:string,value?:string):AdReceipt|null{
  if(!value||!/^[\w-]{40,3500}$/.test(value))return null
  try{
    const raw=Buffer.from(value,"base64url")
    const box={iv:raw.subarray(0,12),tag:raw.subarray(12,28),ciphertext:raw.subarray(28)}
    const result=JSON.parse(createConnectionContextCipher(p.key).open(box,binding(p,session)))
    return Number.isSafeInteger(result.until)&&result.until>Date.now()?result:null
  }catch{return null}
}
export function readAdResult(p:Pilot,session:string,value?:string){
  return readReceipt(p,session,value)?.check??null
}

function sign(p:Pilot,sessionId:string,action:"ads_link"|"ads_unlink"|"ads_management",revision:string,id:string){
  return studioProof({ownerId:p.ownerId,brandId:p.brandId,sessionId,review:false},p.key,"facebook",p.pageId,action,
    JSON.stringify([p.graph.businessId,revision,id]))
}

// Decrypt only on the server. Forms submit a scoped proof, never an account
// number, name, status, page or business supplied by the browser.
function options(p:Pilot,session:string,result:AdReceipt|null){
  const offer=result?.offer
  if(!offer||result.check?.kind!=="matched"||!/^[-\w]{43}$/.test(offer.nonce)||
    offer.ids.length!==result.check.sample.length)return []
  return result.check.sample.map((item,index)=>{
    const id=offer.ids[index]!
    return {...item,proof:item.active&&/^[1-9]\d{0,31}$/.test(id)&&id.slice(-4)===item.last
      ?sign(p,session,"ads_link",offer.nonce,id):""}
  })
}
export function selectedAd(p:Pilot,session:string,value:string|undefined,proof:string){
  const result=readReceipt(p,session,value)
  const businessId=p.graph.businessId
  if(!businessId||!result?.offer||result.check?.kind!=="matched")return null
  const index=options(p,session,result).findIndex(item=>item.proof&&matchesStudioProof(proof,item.proof))
  const item=result.check.sample[index],id=result.offer.ids[index]
  if(!item?.active||!id)return null
  return {nonce:result.offer.nonce,account:{id,name:item.name,currency:item.currency,
    timezone:item.timezone,businessId,status:1 as const}}
}
export function unlinkProof(p:Pilot,session:string,account:AdConnection){
  return sign(p,session,"ads_unlink",account.revision,account.id)
}
export function managementProof(p:Pilot,session:string,linked:AdConnection|null){
  if(!linked||!managementPilot(p)||linked.status!==1||linked.businessId!==p.graph.businessId)return null
  return sign(p,session,"ads_management",linked.revision,linked.id)
}
export function audienceView(p:Pilot,session:string,linked:AdConnection|null){
  if(!linked||linked.status!==1||linked.businessId!==p.graph.businessId||!adGrant(p,session))return null
  const request=readAudienceRequest(linked.research)
  if(!request)return null
  const {plan,question,createdAt,evidence,review}=request
  const proof=studioProof({ownerId:p.ownerId,brandId:p.brandId,sessionId:session,review:false},
    p.key,"facebook",p.pageId,"ads_audience",JSON.stringify([p.graph.businessId,linked.revision,linked.id,request]))
  return {proof,question,plan,createdAt,...(evidence?{evidence}:{}),...(review?{review}:{})}
}
export async function adPanel(db:Pick<AdAttempts,"connection">,p:Pilot,session:string,value?:string,expired=false){
  const grant=adGrant(p,session),business=p.graph.businessId
  if(!grant||!business)return null
  const result=expired?null:readReceipt(p,session,value)
  const scope={ownerId:p.ownerId,brandId:p.brandId,sessionId:session,review:false}
  const linked=await db.connection(scope,p.pageId,business)
  const notice=result?.notice??null
  const proof=managementProof(p,session,linked)
  const research:AudiencePanel|null=audienceView(p,session,linked)
  if(research&&result?.audience&&result.audience.revision===linked?.revision&&
    result.audience.requestId===linked.research?.id)research.outcome=result.audience.outcome
  const outcome=result?.management&&result.management.revision===linked?.revision?result.management.outcome:null
  return {...grant,check:expired?{kind:"expired" as const}:result?.check??null,
    ...(research?{research}:{}),
    management:proof?{proof,outcome}:null,
    linked:linked?{...preview(linked),verifiedAt:linked.connectedAt,unlink:unlinkProof(p,session,linked)}:null,
    choices:linked?[]:options(p,session,result),
    notice:linked?notice==="removed"?null:notice:notice==="saved"||notice==="verified"||notice==="changed"?null:notice}
}
