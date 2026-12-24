import { back, testingPayments } from "../../../_server/sandbox"

// Ignore browser-supplied payment fields. The signed-in usage page only polls
// a pending order belonging to the current user's own workspace.
function handle() {
  return testingPayments() ? back("/cabinet?tab=usage&credit=result") : new Response(null, { status: 404 })
}
export const GET = handle
export const POST = handle
