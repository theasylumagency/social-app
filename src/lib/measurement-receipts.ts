import { createHash } from "node:crypto"

// These are short-lived, host-only flags for the first page after a redirect.
// Never attach an email, account ID, OAuth token or query string.
const options = { path: "/", secure: true, sameSite: "lax", maxAge: 300 } as const
const optedIn = (choice: string | null | undefined) => choice === "10" || choice === "01" || choice === "11"
type ReceiptWriter = {
  getCookie(name: string): string | null
  setCookie(name: string, value: string, attributes: typeof options): unknown
}

export function registered(ctx: ReceiptWriter, method: "social" | "email") {
  try {
    if (!optedIn(ctx.getCookie("unda_choice_v1"))) return
    ctx.setCookie("unda_pending_signup", "sign_up", options)
    if (method === "email") ctx.setCookie("unda_pending_verified", "email_verified", options)
  } catch {
    // Optional measurement must never interrupt sign-in or verification.
  }
}

// A browser-local comparison key prevents another account's saved report from
// satisfying this start. It is never included in any measurement event.
export const studyKey = (brand: string) =>
  createHash("sha256").update("study-result:" + brand).digest("hex").slice(0, 24)

export function researchStarted(request: Request, response: Response, brand: string) {
  try {
    const choice = request.headers.get("cookie")?.match(/(?:^|;\s*)unda_choice_v1=([^;]*)/)?.[1]
    if (!optedIn(choice)) return
    const scope = "; Path=/; Secure; SameSite=Lax"
    response.headers.append("Set-Cookie", "unda_pending_research=research_start; Max-Age=300" + scope)
    response.headers.append("Set-Cookie", "unda_study_stage=p." + studyKey(brand) + "; Max-Age=1800" + scope)
  } catch {
    // The research job is already queued. Keep the original redirect.
  }
}
