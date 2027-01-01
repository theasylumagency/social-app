import { currentSession } from "../../../_server/auth"
import { getDatabasePool } from "../../../_server/database"
import { entry, go, validId } from "../../../offer/[code]/paths"
import { creditReturn } from "../../../../lib/billing/live-credits"
import { getPayment } from "../../../../lib/billing/offers"
import { studioReturnCookie } from "../../../../lib/billing/studio-receipt"

type Context = { params: Promise<{ id: string }> }

// Never accept payment data from a browser. A POST first becomes a same-site GET
// so a Lax session cookie also works after cross-site form returns from the bank.
export async function POST(_request: Request, { params }: Context) {
  const { id } = await params
  if (!validId(id)) return new Response(null, { status: 404 })
  return go("/payment/bog/" + id)
}

export async function GET(_request: Request, { params }: Context) {
  const { id } = await params
  if (!validId(id)) return new Response(null, { status: 404 })
  const session = await currentSession()
  if (!session?.user.emailVerified) return go(entry("/payment/bog/" + id))
  try {
    const pool = getDatabasePool()
    const credit = await creditReturn(pool,session.user.id,id)
    if (credit) return go(credit)
    const offer = await getPayment(pool, id, session.user.id)
    if (offer?.catalog) {
      const receipt = await studioReturnCookie(pool, session.user.id, id, offer)
      if (receipt) {
        const response = go("/cabinet?tab=brand&from=payment")
        response.headers.append("Set-Cookie", receipt)
        return response
      }
      const issue=offer.status==="active"?"paid":offer.status==="processing"?"pending":"failed"
      return go("/cabinet?tab=subscription&plan="+offer.plan+"&extra="+(offer.extra??0)+
        "&period="+(offer.duration===12?"year":"month")+"&issue="+issue+"#plans")
    }
    if (offer && validId(offer.code)) {
      return go("/offer/" + offer.code + (offer.status === "approved" ? "?issue=retry" : ""))
    }
  } catch {
    // No payment failure is inferred from a connection error.
  }
  return go("/cabinet?tab=subscription&issue=bog")
}
