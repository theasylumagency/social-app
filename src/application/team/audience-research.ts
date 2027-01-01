import { validAudiencePlan, type AudiencePlan, type AudienceEvidence } from "../../infrastructure/meta/audience-research"

export type AudienceReview = { recommendation:string; measure:string; reconsiderIf:string }
export type AudienceRequest = {
  id:string; strategyId?:string; createdAt:string; question:string; plan:AudiencePlan
  evidence?:AudienceEvidence; review?:AudienceReview
}
export const audienceLifetimeMs = 7 * 86400000
const key = (s:string) => s.normalize("NFKC").toLowerCase().replace(/ +/g," ")
const record = (v:unknown, fields:string):v is Record<string,unknown> =>
  !!v && typeof v==="object" && !Array.isArray(v) && Object.keys(v).every(k=>fields.split(" ").includes(k))
const uuid = (v:unknown) => typeof v==="string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v)
const time = (v:unknown):v is string => typeof v==="string" && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString()===v && Date.parse(v)<=Date.now()+60000
function prose(v:unknown,max:number) {
  return typeof v==="string" && !!v.trim() && v.length<=max &&
    !/[\p{Cc}\p{Cf}<>@]|https?:|www\.|\d(?:[ ()-]*\d){8}|access_token|appsecret_proof|\bbearer\b/iu.test(v)
}
function validEvidence(e:unknown,plan:AudiencePlan,createdAt:string):e is AudienceEvidence {
  if (!record(e,"source checkedAt country ageMin placement advantageAudienceRequested metric searches estimates") ||
    e.source!=="Meta" || !time(e.checkedAt) || e.checkedAt<createdAt || e.country!==plan.country ||
    e.ageMin!==18 || e.placement!=="unspecified" || e.advantageAudienceRequested!==false ||
    e.metric!=="monthly_active_people" || !Array.isArray(e.searches) || !Array.isArray(e.estimates)) return false
  const terms = new Map<string,string>()
  for(const term of plan.groups.flatMap(g=>g.terms)) if(!terms.has(key(term))) terms.set(key(term),term)
  const unique=[...terms.values()], matched=new Set<string>()
  if (e.searches.length!==unique.length || e.estimates.length!==plan.groups.length) return false
  for(const [i,s] of e.searches.entries()){
    if(!record(s,"term status interests") || s.term!==unique[i] || typeof s.term!=="string" ||
      typeof s.status!=="string" || !["matched","ambiguous","not_found","expired","denied","unavailable"].includes(s.status) ||
      !Array.isArray(s.interests) || s.interests.some(v=>!prose(v,150))) return false
    if(s.status==="matched"){
      if(s.interests.length!==1) return false
      const label=key(s.interests[0])
      if(label!==key(s.term) && label.replace(/ \([^()]+\)$/u,"")!==key(s.term)) return false
      matched.add(key(s.term))
    }else if(s.status==="ambiguous" ? !s.interests.length || s.interests.length>3 : s.interests.length) return false
  }
  return e.estimates.every((s:unknown,i:number)=>{
    const g=plan.groups[i]!
    if(!record(s,"mode terms status lower upper") || s.mode!==g.mode ||
      JSON.stringify(s.terms)!==JSON.stringify(g.terms))return false
    if(s.status==="ready")return g.terms.every(t=>matched.has(key(t))) && typeof s.lower==="number" &&
      typeof s.upper==="number" && Number.isSafeInteger(s.lower) && Number.isSafeInteger(s.upper) &&
      s.lower>=0 && s.upper>=s.lower
    return typeof s.status==="string" && ["unresolved","expired","denied","unavailable"].includes(s.status) &&
      !("lower" in s || "upper" in s)
  })
}

// Link revisions, consent proofs and Meta credentials never belong in a model's context.
export function readAudienceRequest(v:unknown):AudienceRequest|null {
  if(!record(v,"id strategyId createdAt question plan evidence review") || !uuid(v.id) ||
    ("strategyId" in v && !uuid(v.strategyId)) || !time(v.createdAt) || Date.now()-Date.parse(v.createdAt)>=audienceLifetimeMs ||
    !prose(v.question,300) || !validAudiencePlan(v.plan)) return null
  if("evidence" in v && !validEvidence(v.evidence,v.plan,v.createdAt))return null
  if("review" in v && (!v.evidence || !record(v.review,"recommendation measure reconsiderIf") ||
    !prose(v.review.recommendation,900) || !prose(v.review.measure,500) || !prose(v.review.reconsiderIf,500)))return null
  return v as AudienceRequest
}
