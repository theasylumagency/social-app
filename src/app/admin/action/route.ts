import { isInternalAdminEmail } from "../../../lib/auth/internal-admin"
import { applyAdminAction, isAdminAction, releaseClaim } from "../../../infrastructure/postgres/admin-console-store"
import { authenticateAccountRequest } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { back } from "../../_server/sandbox"

// The authenticator checks the origin and a verified session. The allowlist is
// checked here again, because hiding a button protects nothing.
export async function POST(request: Request) {
  const access = await authenticateAccountRequest(request)
  if (access.error) return access.error
  const email = access.session.user.email
  if (!isInternalAdminEmail(email)) return new Response(null, { status: 404 })
  const form = await request.formData()
  const actor = email.trim().toLowerCase(), claim = String(form.get("claim") ?? "")
  if (claim === "study" || claim === "refund") {
    const owner = String(form.get("owner") ?? "")
    const released = await releaseClaim(getDatabasePool(), actor, claim, owner ? { owner } : { site: String(form.get("site") ?? "").trim().slice(0, 260) })
    return back("/admin/people" + (owner ? "/" + encodeURIComponent(owner) : "") + "?" + (released ? "saved=1" : "issue=claim"))
  }
  const action = String(form.get("action") ?? ""), target = String(form.get("target") ?? "")
  if (!isAdminAction(action) || !/^[a-f0-9]{64}$/.test(target)) return new Response(null, { status: 400 })
  const done = await applyAdminAction(getDatabasePool(), actor, action, target)
  return back("/admin?" + (done ? "saved=1" : "issue=changed"))
}
