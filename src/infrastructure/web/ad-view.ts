import type {AdAccount} from "../meta/ad-accounts"
import type {Pilot} from "../meta/pilot"
import {createConnectionContextCipher} from "../zernio/connection-context"

export const adCookie="__Host-unda-ads-check"
type Sample={name:string;last:string;currency:string;timezone:string;active:boolean}
export type AdCheck={kind:"cancelled"|"failed"|"permissions"|"empty"|"unknown"|"different"|
  "portfolioEmpty"|"portfolioAccess"|"portfolioUnavailable"}
  |{kind:"matched";count:number;sample:Sample[];partial?:true}

// The credential and identities of unrelated accounts never leave the request.
// A short-lived, encrypted result lets us redirect away from the callback URL.
export function summarizeAds(accounts:AdAccount[],businessId:string):AdCheck{
  if(!accounts.length)return {kind:"empty"}
  const own=accounts.filter(account=>account.businessId===businessId)
  if(!own.length)return {kind:accounts.some(account=>!account.businessId)?"unknown":"different"}
  return {kind:"matched",count:own.length,sample:own.slice(0,3).map(a=>({
    name:Array.from(a.name).slice(0,60).join(""),last:a.id.slice(-4),currency:a.currency,
    timezone:a.timezone,active:a.status===1
  }))}
}
const binding=(p:Pilot,session:string)=>JSON.stringify(["ads.check.v1",p.ownerId,p.brandId,p.pageId,p.graph.businessId,session])
const ttl=180
export function adResultCookie(p:Pilot,session:string,check:AdCheck){
  const box=createConnectionContextCipher(p.key).seal(JSON.stringify({check,until:Date.now()+ttl*1000}),binding(p,session))
  const value=Buffer.concat([box.iv,box.tag,box.ciphertext]).toString("base64url")
  return adCookie+"="+value+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age="+ttl
}
export function readAdResult(p:Pilot,session:string,value?:string):AdCheck|null{
  if(!value||!/^[\w-]{40,3500}$/.test(value))return null
  try{
    const raw=Buffer.from(value,"base64url")
    const box={iv:raw.subarray(0,12),tag:raw.subarray(12,28),ciphertext:raw.subarray(28)}
    const result=JSON.parse(createConnectionContextCipher(p.key).open(box,binding(p,session)))
    return result.until>Date.now()?result.check:null
  }catch{return null}
}
