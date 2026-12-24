import { authenticateAccountRequest } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { back, testingPayments } from "../../_server/sandbox"
import { creditAction } from "../../../lib/billing/credit-payments"
import { ensurePersonalWorkspace } from "../../../infrastructure/postgres/workspace-store"

export async function POST(request: Request) {
  if (!testingPayments()) return new Response(null, { status: 404 })
  const auth = await authenticateAccountRequest(request)
  if (auth.error) return auth.error
  const destination = "/cabinet?tab=usage&credit="
  try {
    const pool = getDatabasePool()
    const access = await ensurePersonalWorkspace(pool, auth.session.user.id)
    const result = await creditAction(pool, access, await request.formData())
    return "url" in result ? Response.redirect(result.url, 303) : back(destination + result.status)
  } catch { return back(destination + "gateway") }
}
