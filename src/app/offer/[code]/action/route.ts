import { authenticateAccountRequest } from "../../../_server/auth"
import { getDatabasePool } from "../../../_server/database"
import { claimOffer, payOffer } from "../../../../lib/billing/offers"
import { checkoutResponse, entry, go, validId } from "../paths"

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  if (!validId(code)) return new Response(null, { status: 404 })
  const path = "/offer/" + code
  const auth = await authenticateAccountRequest(request)
  if (auth.error) return auth.error.status === 401 ? go(entry(path)) : auth.error

  const data = await request.formData().catch(() => null)
  if (!data || data.getAll("action").length !== 1) return new Response(null, { status: 400 })
  // Another tab may have switched accounts since this page was opened.
  const owner = auth.session.user.id
  if (data.get("actor") !== owner) return go(path + "?issue=account")
  const action = data.get("action")
  try {
    const pool = getDatabasePool()
    if (action === "claim") {
      await claimOffer(pool, code, owner)
      return go(path)
    }
    if (action === "pay") return checkoutResponse(await payOffer(pool, code, owner))
    return new Response(null, { status: 400 })
  } catch {
    return go(path + (action === "pay" ? "?issue=payment" : "?issue=claim"))
  }
}
