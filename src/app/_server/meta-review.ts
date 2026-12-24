import "server-only"
import { reviewerSession } from "./beta"
import { metaPilot } from "../../infrastructure/meta/pilot"
import { reviewGraph } from "../../infrastructure/meta/review"
import { reviewRequest } from "../../infrastructure/web/beta-review"
import { closedTrial } from "../../infrastructure/web/meta-trial"

export async function handleReview(request: Request) {
  try {
    const session = await reviewerSession(request)
    const pilot = metaPilot()
    if (!session?.id || !pilot) return closedTrial()
    return await reviewRequest(request, {
      sessionId: session.id, graph: reviewGraph(pilot.graph, pilot.pageId), encryptionKey: pilot.key,
    })
  } catch {
    return closedTrial(503)
  }
}
