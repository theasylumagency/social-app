import { authenticateAccountRequest } from "../../_server/auth"
import { orders,back,testingPayments } from "../../_server/sandbox"
import { checkoutFields } from "../../../lib/auth/entry"
import { selection } from "../../../lib/billing/orders"

export async function POST(request: Request) {
  if(!testingPayments()) return new Response(null,{status:404})
  const auth=await authenticateAccountRequest(request)
  if(auth.error) return auth.error
  const data=await request.formData()
  const intent=checkoutFields(data)
  const amount=data.get("amount"),current=data.get("current")??""
  if(!intent || typeof current!=="string" || typeof amount!=="string" || !/^[1-9]\d{0,8}$/.test(amount) ||
     ["amount","current","renew"].some(k=>data.getAll(k).length>1) ||
     (data.has("renew")&&data.get("renew")!=="yes")) return back("/cabinet?tab=subscription&issue=stale")
  const q=selection(intent.plan,intent.period,intent.extra)
  if(!q) return back("/cabinet?tab=subscription&issue=stale")
  const retry="/sandbox?"+intent.query+"&issue="
  try {
    const target=await orders().begin(auth.session.user.id,q,{id:current,amount:Number(amount),save:data.get("renew")==="yes"})
    if(target==="limit") return back(retry+"limit")
    return target ? Response.redirect(target,303) : back("/cabinet?tab=subscription&issue=stale")
  } catch {return back(retry+"gateway")}
}
