import "server-only"
import { notFound,redirect } from "next/navigation"
import { getDatabasePool } from "./database"
import { sandboxStore } from "../../lib/billing/orders"
import { currentSession } from "./auth"
import { authOrigin } from "../../lib/auth/environment"

// Legacy application generation flag. The server payment policy controls
// actual mode and bank independently, including when this cabinet is live.
export const cabinetEnabled = () => process.env.BILLING_MODE === "flitt-sandbox"
export const testingPayments = cabinetEnabled
export function orders() {
  if (!testingPayments()) notFound()
  return sandboxStore(getDatabasePool())
}
export async function verified(next:string, register=false) {
  if (!testingPayments()) notFound()
  const session = await currentSession()
  if (!session?.user.emailVerified) redirect(`/${register?"register":"login"}?next=${encodeURIComponent(next)}`)
  return session.user
}
export const back = (path:string) => Response.redirect(new URL(path,authOrigin()),303)
