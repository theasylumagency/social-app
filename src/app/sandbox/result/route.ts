import { back } from "../../_server/sandbox"
// Legacy anonymous sessions never become authenticated purchases.
export function GET() { return back("/sandbox?result=1") }
