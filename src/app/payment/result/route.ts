// Accept legacy redirect addresses but never infer payment status from return parameters.
import { GET as subscription } from "../../sandbox/return/route"
import { GET as credits } from "../../sandbox/credits/return/route"
function result(request:Request) {
  return new URL(request.url).searchParams.get("section")==="credits" ? credits() : subscription()
}
export const GET=result
export const POST=result
