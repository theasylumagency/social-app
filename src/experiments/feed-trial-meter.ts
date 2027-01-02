import { usageCost, validCacheCounts, LONG_CONTEXT_TOKENS } from "../application/admin-console/prices"
import type { BrandModelRun } from "../infrastructure/models/brand-reasoning"

function field(value:unknown, key:string):unknown {
  return value && typeof value==="object" ? (value as Record<string,unknown>)[key] : undefined
}
function count(n:unknown) {
  return typeof n==="number" && Number.isSafeInteger(n) && n>=0 ? n : NaN
}

// Estimate from observed usage, with the same price table as the admin console.
// Missing usage on any attempt means the total is unknown, never zero by default.
export function trialReceipt({model,step,durationMs,validationErrors,usage}:BrandModelRun, day:string) {
  const details=field(usage,"input_tokens_details")
  const ttl=field(details,"cache_write_tokens_details")
  const input=count(field(usage,"input_tokens")), output=count(field(usage,"output_tokens"))
  const item={model,day,input,output,long:input>LONG_CONTEXT_TOKENS,seconds:0,
    cached:count(field(details,"cached_tokens")??0),
    cacheWrite:count(field(details,"cache_write_tokens")??0),cacheWrite12h:count(field(ttl,"ttl_12h_tokens")??0)}
  const costUsd=validCacheCounts(item)&&Number.isFinite(output)?usageCost(item):null
  return {model,step,durationMs,valid:validationErrors.length===0,costUsd}
}
export type TrialReceipt=ReturnType<typeof trialReceipt>
export function trialMeter(rows:TrialReceipt[]) {
  return {models:[...new Set(rows.map(x=>x.model))],calls:rows.length,
    costUsd:rows.length && rows.every(x=>x.costUsd!==null)?rows.reduce((total,x)=>total+x.costUsd!,0):null}
}
