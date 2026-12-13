import { subscribed } from "../../../lib/brand/access"
import { authOrigin } from "../../../lib/auth/environment"
import { preview,claim } from "../../../lib/preview/store"
import { currentSession } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { back,testingPayments } from "../../_server/sandbox"
import { selection } from "../../../lib/billing/orders"
import { visitor } from "../../_server/visitor"

export const runtime="nodejs"
export async function POST(request:Request){
  if(!testingPayments())return new Response(null,{status:404})
  if(request.headers.get("origin")!==authOrigin())return new Response(null,{status:403})
  if(!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded"))return new Response(null,{status:415})
  const session=await currentSession()
  const user=session?.user.emailVerified?session.user.id:null
  const data=await request.formData()
  const save=data.get("save")
  if((save||data.get("scope")==="user")&&!user)return back("/login?next=%2Fresearch")
  if(!save&&user&&data.get("scope")!=="user")return back("/research")
  const plan=selection(data.get("plan"),data.get("period"))
  const choice=plan?"&plan="+plan.plan+"&period="+plan.period:""
  const v=await visitor(!user)
  const pool=getDatabasePool()
  if(user&&!save&&await subscribed(pool,user))return back("/cabinet?tab=brand&library=1#research")
  try{
    const id=user&&typeof save==="string"?await claim(pool,user,v.browser,save):
      await preview(pool,user,v,String(data.get("website")??""))
    if(user&&save&&await subscribed(pool,user))return back("/cabinet?tab=brand&library=1#research")
    return back(user?"/research?view="+id+choice:"/research")
  }catch(e){
    if(user&&await subscribed(pool,user))return back("/cabinet?tab=brand&library=1&issue=claim#research")
    const reason=e instanceof Error&&["quota","stale","invalid","insufficient","busy"].includes(e.message)?e.message:"unavailable"
    return back("/research?issue="+reason+choice)
  }
}
