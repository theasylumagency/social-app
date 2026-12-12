import { back, testingPayments } from "../../_server/sandbox"
import { currentSession } from "../../_server/auth"
import { selection } from "../../../lib/billing/orders"

export async function GET(request:Request) {
  if(!testingPayments()) return new Response(null,{status:404})
  const args=new URL(request.url).searchParams
  const q=selection(args.get("plan"),args.get("period"))
  if(!q) return Response.redirect("https://unda.pro/social/#pricing",303)
  const next=`/cabinet?plan=${q.plan}&period=${q.period}`
  return back((await currentSession())?.user.emailVerified ? next : "/register?next="+encodeURIComponent(next))
}
