import { safeReturnPath } from "./policy"
import { brandWebsite } from "../brand/website"
import { SUBSCRIPTION_PLANS, MANAGER_EXTRA_MONTHLY_GEL, MANAGER_EXTRA_ANNUAL_GEL } from "../../application/subscriptions/catalog.mjs"

const plans = "/cabinet?tab=subscription"

// URL and form fields are strings; an omitted extra means the base plan.
// Never coerce a malformed or repeated quantity into a three-brand order.
export function checkoutIntent(plan:unknown, period:unknown, extra?:unknown) {
  if (typeof plan !== "string" || !Object.hasOwn(SUBSCRIPTION_PLANS,plan) ||
      (period !== "month" && period !== "year")) return null
  if (extra != null && (plan !== "studio" || typeof extra !== "string" || !/^[1-6]$/.test(extra))) return null
  const slots = extra == null ? 0 : Number(extra)
  const details=SUBSCRIPTION_PLANS[plan as keyof typeof SUBSCRIPTION_PLANS]
  // Only a public preview. The authenticated server computes the actual
  // contract price and remaining days, without trusting the preview.
  const standardPrice=period==="year"
    ? details.annualPriceGel+slots*MANAGER_EXTRA_ANNUAL_GEL
    : details.monthlyPriceGel+slots*MANAGER_EXTRA_MONTHLY_GEL
  return { plan, period, extra:slots, name:details.name, brands:details.brandLimit+slots,
    standardPrice, query:"plan="+plan+"&period="+period+(slots?"&extra="+slots:"") }
}

export function checkoutFields(fields:URLSearchParams | FormData) {
  if (fields.getAll("plan").length !== 1 || fields.getAll("period").length !== 1 ||
      fields.getAll("extra").length > 1) return null
  return checkoutIntent(fields.get("plan"),fields.get("period"),fields.get("extra"))
}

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
              (url.pathname === "/cabinet" && !params.has("tab"))) && (params.has("plan") || params.has("extra"))) {
    const intent=checkoutFields(params)
    next = intent ? "/sandbox?"+intent.query : plans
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
