import { back,testingPayments } from "../../_server/sandbox"
// Never consume payment data from the browser. The subsequent authenticated GET reconciles it.
function handle() {
  return testingPayments()?back("/sandbox?result=1"):new Response(null,{status:404})
}
export const GET=handle
export const POST=handle
