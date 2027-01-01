import { authenticateAccountRequest } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { back, cabinetEnabled } from "../../_server/sandbox"
import { checkoutResponse } from "../../offer/[code]/paths"
import { creditAction } from "../../../lib/billing/credit-payments"
import { ensurePersonalWorkspace } from "../../../infrastructure/postgres/workspace-store"

export async function POST(request: Request) {
  if (!cabinetEnabled()) return new Response(null, { status: 404 })
  const auth = await authenticateAccountRequest(request)
  if (auth.error) return auth.error
  const destination = "/cabinet?tab=usage&credit="
  try {
    const pool = getDatabasePool()
    const access = await ensurePersonalWorkspace(pool, auth.session.user.id)
    const data = await request.formData()
    const result = await creditAction(pool, access, data)
    if ("status" in result) return back(destination + result.status)
    return data.has("mode") ? checkoutResponse(result.url, true) : Response.redirect(result.url, 303)
  } catch { return back(destination + "gateway") }
}
