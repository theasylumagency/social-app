import { randomUUID } from "node:crypto"
import { verificationReturn } from "../../lib/auth/entry"
import { safeReturnPath } from "../../lib/auth/policy"

// A brief, non-authorizing UI receipt, issued only on the verification redirect.
// No identity, verification token, password or sign-in session goes in the receipt.
export const verificationCookie = "unda.verify_notice"
export function addVerificationNotice(request: Request, response: Response, origin: string) {
  if (request.method !== "GET" || response.status !== 302) return
  const from = new URL(request.url)
  if (from.pathname !== "/api/auth/verify-email" || !from.searchParams.get("token")) return
  const location = response.headers.get("Location")
  if (!location) return
  const dest = new URL(location, origin)
  if (dest.origin !== origin) return

  // Sign-up and manual resend use /login?verified=1. Better Auth's automatic
  // resend on an unverified sign-in uses the original destination, often "/".
  const signup = dest.pathname === "/login" && dest.searchParams.get("verified") === "1"
  if (!signup && !["/", "/research", "/cabinet", "/sandbox"].includes(dest.pathname)) return
  const failed = dest.searchParams.has("error")
  dest.searchParams.delete("error")
  const next = safeReturnPath(signup ? dest.searchParams.get("next") : dest.pathname + dest.search + dest.hash)
  const back = verificationReturn(next)
  if (failed) {
    response.headers.set("Location", back + "&error=INVALID_TOKEN")
    return
  }
  const receipt = randomUUID()
  const secure = origin.startsWith("https:") ? "; Secure" : ""
  response.headers.append("Set-Cookie", verificationCookie + "=" + receipt + "; Path=/login; Max-Age=300; HttpOnly; SameSite=Lax" + secure)
  response.headers.set("Location", back + "&receipt=" + receipt)
}

export function verificationState(params: Record<string, unknown>, receipt?: string) {
  if (params.verified !== "1") return null
  if (params.error !== undefined) return "error"
  return receipt && params.receipt === receipt ? "success" : null
}
