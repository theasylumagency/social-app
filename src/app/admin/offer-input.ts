import { SUBSCRIPTION_PLANS } from "../../application/subscriptions/policy"

// Work in tetri throughout. 1.15 * 100, for example, is not an integer in JS.
export function toTetri(raw: string) {
  const match = /^(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(raw.trim())
  if (!match) return null
  const amount = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"))
  return amount <= 10_000_000 ? amount : null
}

export function offerPrice(amount: number) {
  return amount === 0 ? "უფასო" : (amount / 100).toLocaleString("ka-GE", { minimumFractionDigits: amount % 100 ? 2 : 0 }) + "\u00a0₾"
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
export function parseOfferForm(data: URLSearchParams) {
  if (new Set(data.keys()).size !== data.size) return null
  const action = data.get("action")
  if (action !== "create") {
    const id = data.get("id") ?? ""
    if (!uuid.test(id) || (action !== "approve" && action !== "reject" && action !== "revoke" && action !== "refund" && action !== "retryRefund" && action !== "refresh")) return null
    if ((action === "approve" || action === "refund" || action === "retryRefund") && data.get("confirm") !== id) return null
    return { action, id } as const
  }
  const plan = data.get("plan") ?? "", unit = data.get("unit")
  const amount = toTetri(data.get("price") ?? "")
  const duration = data.get("duration") ?? "", expiryDays = data.get("expiryDays") ?? ""
  const email = (data.get("email") ?? "").trim().toLowerCase(), note = (data.get("note") ?? "").trim()
  if (!Object.hasOwn(SUBSCRIPTION_PLANS, plan) || amount === null || (unit !== "days" && unit !== "months")
    || !/^[1-9]\d{0,2}$/.test(duration) || Number(duration) > (unit === "days" ? 365 : 12)
    || !/^[1-9]\d?$/.test(expiryDays) || Number(expiryDays) > 90
    || (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
    || note.length > 500 || note.includes("\0") || email.includes("\0")) return null
  return { action, input: { plan, unit, amount, duration: Number(duration), expiryDays: Number(expiryDays),
    ...(email ? { email } : {}), ...(note ? { note } : {}) } } as const
}
