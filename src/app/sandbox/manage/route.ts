import { authenticateAccountRequest } from "../../_server/auth"
import { orders,back,testingPayments } from "../../_server/sandbox"
import { getDatabasePool } from "../../_server/database"
import { startPilot, convertPilotAnnual, addPilotSlots, selection } from "../../../lib/billing/orders"
import { POST as manageCredits } from "../credits/route"
export async function POST(request:Request){
  if(new URL(request.url).searchParams.get("section")==="credits")return manageCredits(request)
  if(!testingPayments())return new Response(null,{status:404})
  const access=await authenticateAccountRequest(request)
  if(access.error)return access.error
  const data=await request.formData()
  const action=String(data.get("action")),id=String(data.get("id"))
  const extra=data.get("extra")
  if(data.getAll("extra").length>1)return new Response(null,{status:400})
  if(action==="pilot-slots"||action==="reduce"){
    const q=selection(data.get("plan"),data.get("period"),extra)
    if(!q||extra===null||!(/^[0-6]$/.test(String(data.get("previous"))))||
      data.get("confirm")!==action)return new Response(null,{status:400})
    const previous=Number(data.get("previous")),end=String(data.get("end"))
    if(action==="reduce"){
      const ok=await orders().manage(access.session.user.id,id,action,{...q,previous,end})
      return back("/cabinet?tab=subscription"+(ok?"&saved=reduced":"&issue=stale")+"#manager-seats")
    }
    if(data.get("actor")!==access.session.user.id||!/^[1-9][0-9]{0,8}$/.test(String(data.get("amount"))))
      return new Response(null,{status:400})
    const ok=await addPilotSlots(getDatabasePool(),access.session.user.id,{
      ...q,id,previous,end,start:String(data.get("start")),amount:Number(data.get("amount")),renew:data.get("renew")==="yes"
    })
    return back(ok?"/cabinet?tab=subscription&saved=slots":"/cabinet?tab=subscription&issue=stale")
  }
  if(action==="pilot-year"){
    if(data.get("confirm")!=="year" || data.get("actor")!==access.session.user.id ||
      !/^[1-9][0-9]{0,8}$/.test(String(data.get("amount"))))return new Response(null,{status:400})
    const ok=await convertPilotAnnual(getDatabasePool(),access.session.user.id,{
      id,plan:String(data.get("plan")),amount:Number(data.get("amount")),start:String(data.get("start")),
      end:String(data.get("end")),through:String(data.get("through")),renew:data.get("renew")==="yes"
    })
    return back("/cabinet?tab=subscription"+(ok?"&saved=year":"&issue=stale"))
  }
  if(action==="pilot"){
    if(data.get("confirm")!=="pilot"||data.get("actor")!==access.session.user.id)return new Response(null,{status:400})
    const ok=await startPilot(getDatabasePool(),access.session.user.id,String(data.get("plan")),String(data.get("period")),data.get("renew")==="yes",extra)
    return back(ok?"/cabinet?tab=usage&credit=pilot":"/cabinet?tab=subscription&issue=stale")
  }
  const store=orders()
  const choice=selection(data.get("plan"),data.get("period"),extra)
  if(action==="schedule"&&!choice)return new Response(null,{status:400})
  const ok=await store.manage(access.session.user.id,id,action,choice??undefined)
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
