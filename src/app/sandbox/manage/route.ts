import { authenticateAccountRequest } from "../../_server/auth"
import { orders,back,testingPayments } from "../../_server/sandbox"
export async function POST(request:Request){
  if(!testingPayments())return new Response(null,{status:404})
  const access=await authenticateAccountRequest(request)
  if(access.error)return access.error
  const data=await request.formData()
  const action=String(data.get("action")),id=String(data.get("id"))
  const ok=await orders().simulate(access.session.user.id,id,action,{plan:String(data.get("plan")),period:String(data.get("period"))})
  return back("/cabinet?tab=subscription"+(ok?"&saved=1":"&issue=stale"))
}
