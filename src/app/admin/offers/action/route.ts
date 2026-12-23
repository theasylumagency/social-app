import { authenticateAccountRequest } from "../../../_server/auth"
import { getDatabasePool } from "../../../_server/database"
import { authOrigin } from "../../../../lib/auth/environment"
import { isInternalAdminEmail } from "../../../../lib/auth/internal-admin"
import { actOnOffer, createOffer } from "../../../../lib/billing/offers"
import { parseOfferForm } from "../../offer-input"

const back = (query: string) => Response.redirect(new URL("/admin/offers?" + query, authOrigin()), 303)
const headers = { "Cache-Control": "private, no-store" }

export async function POST(request: Request) {
  const access = await authenticateAccountRequest(request)
  if (access.error) return access.error
  const { user } = access.session
  if (!isInternalAdminEmail(user.email)) return new Response(null, { status: 404 })

  const json = request.headers.get("accept") === "application/json"
  const fail = (issue: string) => json
    ? Response.json({ issue }, { status: issue === "form" ? 400 : 409, headers }) : back("issue=" + issue)
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/x-www-form-urlencoded"
    || Number(request.headers.get("content-length")) > 16384) return fail("form")
  const raw = await request.text()
  const command = raw.length > 16384 ? null : parseOfferForm(new URLSearchParams(raw))
  if (!command) return fail("form")
  try {
    if (command.action === "create") {
      const code = await createOffer(getDatabasePool(), user.id, command.input)
      // Never redirect to a URL containing the invitation itself. It belongs to the recipient.
      if (json) return Response.json({ link: new URL("/offer/" + encodeURIComponent(code), authOrigin()).href }, { headers })
      return back("saved=create&show=open")
    }
    await actOnOffer(getDatabasePool(), user.id, command.id, command.action)
    return back("saved=" + command.action + "#offer-" + command.id)
  } catch {
    return fail("changed")
  }
}
