import "server-only"
import { createMetaClient } from "../../infrastructure/meta/graph"
import { metaPilot, matchesCurrentPage, metaOrigin } from "../../infrastructure/meta/pilot"
import { MetaTrialStore } from "../../infrastructure/postgres/meta-trial-store"
import { metaTrialRequest, closedTrial } from "../../infrastructure/web/meta-trial"
import { getAuth } from "./auth"
import { getDatabasePool } from "./database"

export async function handleMetaTrial(request: Request) {
  if(request.method==="POST"&&request.headers.get("origin")!==metaOrigin)return closedTrial(403)
  const pilot=metaPilot()
  if(!pilot)return closedTrial()
  try {
    const pool=getDatabasePool()
    return await metaTrialRequest(request,{
      pilot, active:()=>matchesCurrentPage(pool,pilot),store:new MetaTrialStore(pool,pilot.key),
      graph:createMetaClient(pilot.graph),
      session:r=>getAuth().api.getSession({headers:r.headers}),
    })
  } catch { return closedTrial(503) }
}
