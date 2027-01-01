import { back, cabinetEnabled } from "../../_server/sandbox"
import { isTest } from "../../../lib/billing/payments"
import { currentSession } from "../../_server/auth"
import { checkoutFields } from "../../../lib/auth/entry"
import { selection } from "../../../lib/billing/orders"

export async function GET(request:Request) {
  if(!cabinetEnabled()) return new Response(null,{status:404})
  const intent=checkoutFields(new URL(request.url).searchParams)
  if(!intent||!selection(intent.plan,intent.period,intent.extra)) return back("/cabinet?tab=subscription")
  const next=(isTest()?"/sandbox?":"/cabinet?tab=subscription&")+intent.query
  return back((await currentSession())?.user.emailVerified ? next : "/register?next="+encodeURIComponent(next))
}
