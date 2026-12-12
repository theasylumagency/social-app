import { authenticateAccountRequest } from "../../_server/auth"
import { orders,back,testingPayments } from "../../_server/sandbox"
import { selection } from "../../../lib/billing/orders"

export async function POST(request: Request) {
  if(!testingPayments()) return new Response(null,{status:404})
  const auth=await authenticateAccountRequest(request)
  if(auth.error) return auth.error
  const data=await request.formData()
  const q=selection(data.get("plan"),data.get("period"))
  if(!q) return back("/sandbox")
  const retry=`/sandbox?plan=${q.plan}&period=${q.period}&issue=`
  try {
    const target=await orders().begin(auth.session.user.id,q,{id:String(data.get("current")??""),amount:Number(data.get("amount")),save:data.get("renew")==="yes"})
    if(target==="limit") return back(retry+"limit")
    return target ? Response.redirect(target,303) : back("/cabinet?tab=subscription&issue=stale")
  } catch {return back(retry+"gateway")}
}
