import { createHash } from "node:crypto"
import type { DiscoveryPayload, DiscoverySession } from "../../blueprints/social/brand-discovery/model"
import { ownerHint } from "../../blueprints/social/brand-discovery/market-position"
import { compareMarkets, MARKET_REVIEW_VERSION } from "../../blueprints/social/brand-discovery/markets"
import type { StudyCompetitor } from "../../blueprints/social/study/model"
import type { BrandReasoner } from "../../infrastructure/models/brand-reasoning"

export function studyDay(at: string) {
  return new Date(at).toLocaleDateString("sv-SE",{timeZone:"Asia/Tbilisi"})
}

export function studyKey(session: DiscoverySession, data: unknown) {
  // JSONB rewrites object key order. Preserve array order, including the
  // association between each account and its own measurements.
  const content=JSON.stringify([session.ownerId,session.brandId,session.id,data],(_,value:unknown)=>
    value && typeof value==="object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0))
      : value)
  return createHash("sha256").update(content).digest("hex")
}

// Keep the original observation date. Refresh failed, empty or old searches and
// any comparison whose business or public lead list changed.
export async function currentMarket(session: DiscoverySession, p: DiscoveryPayload, reason: BrandReasoner,
  leads: StudyCompetitor[], at: string, ownerComparisons?: unknown) {
  const hint = ownerHint(ownerComparisons)
  const memo=p.researchMemo??={}
  const key=studyKey(session,[MARKET_REVIEW_VERSION,studyDay(at), p.input,p.understanding,leads,hint])
  const previous=memo.previous?.market
  if (previous && memo.marketKey===key && studyDay(previous.checkedAt)===studyDay(at) &&
      (previous.local.length || previous.international.length)) return previous
  delete memo.previous
  memo.marketKey=key
  return compareMarkets(p,reason,leads,at,hint)
}
