import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { metaOrigin } from "../meta/pilot"

// Separate from Better Auth. A reviewer can never obtain an owner or admin session.
const cookie = "__Host-unda-review"
const ttl = 60 * 60
const hash = (raw:string) => createHash("sha256").update(raw).digest()
const fresh = (token:string, seconds:number) =>
  cookie+"="+token+"; Path=/; Max-Age="+seconds+"; Secure; HttpOnly; SameSite=Lax"
const account = "meta-review"
type Access = { expires:number; fingerprint:string }
export type ReviewStore = Map<string,Access>

export function createReviewSessions(store:ReviewStore, env:NodeJS.ProcessEnv, now=Date.now) {
  function enabled() {
    return env.UNDA_ACCESS_MODE === "closed-beta" && env.META_TRIAL_ENABLED === "true" &&
      env.BILLING_MODE === "flitt-sandbox" && (env.SOCIAL_PUBLISHING_ENABLED ?? "false")==="false" &&
      env.BETTER_AUTH_URL?.replace(/\/$/,"") === metaOrigin &&
      /^[a-f0-9]{64}$/.test(env.UNDA_REVIEW_DIGEST??"") &&
      /^\d{10}$/.test(env.UNDA_REVIEW_UNTIL??"") && Number(env.UNDA_REVIEW_UNTIL)*1000>now()
  }
  function authorized(req:Request) {
    if(!enabled())return null
    const all=(req.headers.get("cookie")??"").split(";").map(s=>s.trim()).filter(s=>s.startsWith(cookie+"="))
    if(all.length!==1)return null
    const token=all[0]!.slice(cookie.length+1)
    if(!/^[A-Za-z0-9_-]{43}$/.test(token))return null
    const id=hash(token).toString("hex")
    const hit=store.get(id)
    if(!hit||hit.expires<=now()||hit.fingerprint!==env.UNDA_REVIEW_DIGEST){
      store.delete(id)
      return null
    }
    return {id}
  }
  function login(username:string,password:string) {
    if(!enabled()||!timingSafeEqual(hash(password),Buffer.from(env.UNDA_REVIEW_DIGEST!,"hex"))||
      username!==account||!/^[A-Za-z0-9_-]{43}$/.test(password))return null
    for(const [id,v] of store)if(v.expires<=now())store.delete(id)
    if(store.size>=32)return null
    const token=randomBytes(32).toString("base64url")
    store.set(hash(token).toString("hex"),{fingerprint:env.UNDA_REVIEW_DIGEST!,expires:now()+ttl*1000})
    return fresh(token,ttl)
  }
  function logout(request:Request){
    const active=authorized(request)
    if(active)store.delete(active.id)
    return fresh("",0)
  }
  return {authorized,enabled,login,logout}
}
