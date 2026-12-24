import { safeReturnPath } from "./policy"
import { brandWebsite } from "../brand/website"
import { SUBSCRIPTION_PLANS } from "../../application/subscriptions/policy"

const plans = "/cabinet?tab=subscription"

/** Keep the selected service through OAuth, email confirmation and switching between entry forms. */
export function entryPaths(value: unknown, cabinet: boolean) {
  let next = safeReturnPath(value)
  if (!cabinet) return { next, newUserNext: next }
  const url = new URL(next, "https://app.unda.pro")
  const params = url.searchParams
  if (url.pathname === "/research") {
    // Only the public domain and the anonymous referral marker belong in a callback URL.
    const address = brandWebsite(params.get("website") ?? "")
    const query = new URLSearchParams()
    if (address) query.set("website", new URL(address).hostname)
    if (params.get("via") === "friend") query.set("via", "friend")
    next = query.size ? "/research?" + query.toString() : "/research"
  } else if ((url.pathname === "/sandbox" || url.pathname === "/sandbox/start" ||
              (url.pathname === "/cabinet" && !params.has("tab"))) && params.has("plan")) {
    const plan = params.get("plan"), period = params.get("period")
    next = plan && Object.hasOwn(SUBSCRIPTION_PLANS, plan) && (period === "month" || period === "year") &&
      params.getAll("plan").length === 1 && params.getAll("period").length === 1
      ? `/sandbox?plan=${plan}&period=${period}` : plans
  } else if (url.pathname === "/sandbox" && !params.has("result")) {
    next = plans
  }
  // Better Auth can create an account from either Google button. A returning user retains
  // their ordinary destination. Never override an explicit research or checkout choice.
  const direct = next === "/" || next === "/cabinet" || next === "/cabinet?tab=overview"
  return { next, newUserNext: direct ? "/research" : next }
}

export function verificationReturn(newUserNext: string) {
  return "/login?verified=1&next=" + encodeURIComponent(newUserNext)
}
