import { subscriptionRequired } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { ensurePersonalWorkspace } from "../../../infrastructure/postgres/workspace-store"
import { visualCreditPeriod } from "../../../infrastructure/postgres/visual-credit-store"

// Keep the legacy gate outside the cabinet. A free study, a pending order or
// an expired test subscription does not confer access to paid image requests.
export async function visualSubscriptionRequired(userId: string) {
  if (process.env.BILLING_MODE !== "flitt-sandbox") return subscriptionRequired(userId)
  const db = getDatabasePool()
  const access = await ensurePersonalWorkspace(db, userId)
  if (await visualCreditPeriod(db,access)) return null
  return Response.json({ message: "ვიზუალის შესაქმნელად საჭიროა აქტიური გამოწერა.", redirect: "/cabinet?tab=subscription" }, { status: 402 })
}
