import { authenticateWorkRequest, currentSession, subscriptionRequired } from "../../../_server/auth"
import { getDatabasePool } from "../../../_server/database"
import { saveOwnerInsights, readOwnerInsights, ReviewConflict } from "../../../../infrastructure/postgres/social-strategy-store"

const headers = { "cache-control": "private, no-store" }
export async function GET(request: Request) {
  const session = await currentSession()
  if (!session?.user.emailVerified) return Response.json({ message: "შედით ანგარიშში." }, { status: 401 })
  const denied = await subscriptionRequired(session.user.id)
  if (denied) return denied
  const query = new URL(request.url).searchParams
  const brand = query.get("brand"), week = query.get("week")
  if (!brand || !week || brand.length > 160) return Response.json({ message: "გადაამოწმეთ ბრენდი და კვირა." }, { status: 422 })
  try {
    const data = await readOwnerInsights(getDatabasePool(), session.user.id, brand, week)
    return data ? Response.json(data, { headers }) : Response.json({ message: "ბრენდი ვერ მოიძებნა." }, { status: 404 })
  } catch {
    return Response.json({ message: "კვირის მონაცემები ვერ ჩაიტვირთა." }, { status: 422 })
  }
}

// Client-confirmed aggregate transcription only. API imports use the server-side store directly.
export async function POST(request: Request) {
  const access = await authenticateWorkRequest(request)
  if (access.error) return access.error
  try {
    const raw = await request.text()
    if (raw.length > 24000) return Response.json({ message: "მოთხოვნა ზედმეტად დიდია." }, { status: 413 })
    const input = JSON.parse(raw)
    if (!input || typeof input.brandId !== "string" || !input.brandId.trim() || input.brandId.length > 160 ||
        Object.keys(input).some(k => !["brandId", "week", "expectedReviewedAt", "followerLocations", "inquiries", "channelReviews"].includes(k))) throw Error()
    const reviewedAt = await saveOwnerInsights(getDatabasePool(), access.session.user.id, input.brandId, input)
    return Response.json({ saved: true, reviewedAt }, { headers })
  } catch (error) {
    if (error instanceof ReviewConflict) return Response.json({ message: error.message }, { status: 409 })
    const message = error instanceof Error && /[ა-ჰ]/u.test(error.message)
      ? error.message : "გადაამოწმეთ კვირისა და ანგარიშის მონაცემები."
    return Response.json({ message }, { status: 422 })
  }
}
