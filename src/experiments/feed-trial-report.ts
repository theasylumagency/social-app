import { replayResponse, REPLAY_DIR } from "./replay-view"
import { readFile } from "node:fs/promises"
import type { Pool } from "pg"

export const trialSites = {rodo:"rodo.ge",agro:"agro-trade.ge",unda:"unda.pro"} as const
export type TrialId = keyof typeof trialSites

export function trialId(params: URLSearchParams): TrialId | undefined {
  const name=params.get("feedTrial")
  return params.size===1 && (name==="rodo"||name==="agro"||name==="unda") ? name : undefined
}

// No preview can enqueue a model call, affect approved plans, or read checkpoint files.
export function feedTrialResponse(params:URLSearchParams, owner:string|undefined, db:()=>Pool,
  read:(id:TrialId)=>Promise<string>=id=>readFile(REPLAY_DIR+"/feed-"+id+"-report.json","utf8")) {
  const id=trialId(params)
  return replayResponse(id ? owner : undefined,db,async()=>{
    if (!id)throw Error("TRIAL_SCOPE")
    const raw=await read(id)
    if(JSON.parse(raw)?.site!==trialSites[id])throw Error("TRIAL_SCOPE")
    return raw
  },id==="agro"?[trialSites.agro,"new.agro-trade.ge"]:id?[trialSites[id]]:undefined)
}
