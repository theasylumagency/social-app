import { authenticateAccountRequest } from "../../_server/auth"
import { orders,back,testingPayments } from "../../_server/sandbox"
export async function POST(request:Request){
  if(!testingPayments())return new Response(null,{status:404})
  const access=await authenticateAccountRequest(request)
  if(access.error)return access.error
  const data=await request.formData()
  const action=String(data.get("action")),id=String(data.get("id"))
  const store=orders()
  const ok=await store.manage(access.session.user.id,id,action,{plan:String(data.get("plan")),period:String(data.get("period"))})
  if(ok&&action==="refund"){
    // The durable request remains queued even if the provider is unavailable.
    const first=await store.first(access.session.user.id)
    if(first&&first.id===id&&!first.demo_refund_at){
      try{await store.reconcileRefund(first.workspace_id)}catch{/* reconciler retries by the same id */}
    }
    return back("/cabinet?tab=subscription&saved=refund")
  }
  return back("/cabinet?tab=subscription"+(ok?"&saved=1":"&issue=stale"))
}
