import { getDatabasePool } from "../../_server/database"
import { isTest } from "../../../lib/billing/payments"
import { beginBankPlan } from "../../../lib/billing/plan-checkout"
import { checkoutResponse } from "../../offer/[code]/paths"
import { authenticateAccountRequest } from "../../_server/auth"
import { orders,back,cabinetEnabled } from "../../_server/sandbox"
import { checkoutFields } from "../../../lib/auth/entry"
import { selection } from "../../../lib/billing/orders"

export async function POST(request: Request) {
  if(!cabinetEnabled()) return new Response(null,{status:404})
  const auth=await authenticateAccountRequest(request)
  if(auth.error) return auth.error
  const data=await request.formData().catch(()=>null)
  const plans="/cabinet?tab=subscription"
  if(!data)return back(plans+"&issue=changed")
  const pool=getDatabasePool(),owner=auth.session.user.id
  if(data.has("kind")){
    const q=selection(data.get("plan"),data.get("period"),data.get("extra"))
    const path=plans+(q?"&plan="+q.plan+"&period="+q.period+"&extra="+q.extra:"")
    try{
      const target=await beginBankPlan(pool,owner,data)
      return target?checkoutResponse(target,true):back(path+"&issue=changed#plans")
    }catch{
      return back(path+"&issue=bank#plans")
    }
  }
  // Stale Flitt forms cannot launch an order once a workspace uses BOG.
  if(!isTest())return back(plans+"&issue=changed#plans")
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
