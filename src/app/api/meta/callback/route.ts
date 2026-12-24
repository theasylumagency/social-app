import { handleMetaTrial } from "../../../_server/meta-trial"
import { handleReview } from "../../../_server/meta-review"
import { reviewerSession } from "../../../_server/beta"

export const runtime="nodejs"
export const dynamic="force-dynamic"

export async function GET(request:Request){
  const state=new URL(request.url).searchParams.get("state")
  if(state?.startsWith("rv_") && await reviewerSession(request))return handleReview(request)
  return handleMetaTrial(request)
}
