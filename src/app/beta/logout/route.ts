import { betaResponse, reviewSessions } from "../../_server/beta"
import { metaOrigin } from "../../../infrastructure/meta/pilot"
import { forgetReview } from "../../../infrastructure/web/beta-review"

export const runtime="nodejs"
export const dynamic="force-dynamic"
export async function POST(request:Request){
  if(request.headers.get("origin")!==metaOrigin)return betaResponse(null,403)
  const active=reviewSessions.authorized(request)
  if(active)forgetReview(active.id)
  return betaResponse(null,303,"/beta/login",reviewSessions.logout(request))
}
