import { MANAGER_EXTRA_CREDITS, SUBSCRIPTION_PLANS } from "../subscriptions/catalog.mjs"

export type VisualCreditPeriod = { start: Date; end: Date; quota: number; plan: string }

// The billing calendar is Georgian local time. Always clamp against the
// original day of the subscription, so Jan 31 → Feb 28 → Mar 31.
export function creditMonth(plan: string, anchor: Date, until: Date, at: Date, managerExtra = 0): VisualCreditPeriod | null {
  if (!Object.hasOwn(SUBSCRIPTION_PLANS, plan) || at < anchor || at >= until) return null
  const shift = 4 * 3_600_000
  const local = new Date(anchor.getTime() + shift)
  const current = new Date(at.getTime() + shift)
  const boundary = (index: number) => {
    const d = new Date(local)
    d.setUTCDate(1)
    d.setUTCMonth(local.getUTCMonth() + index)
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
    d.setUTCDate(Math.min(local.getUTCDate(), last))
    return new Date(d.getTime() - shift)
  }
  let i = (current.getUTCFullYear() - local.getUTCFullYear()) * 12 + current.getUTCMonth() - local.getUTCMonth()
  if (boundary(i) > at) i--
  // Slots are shared across the workspace. A replacement brand and a future
  // cancellation must not change the paid allowance for the current month.
  const base = SUBSCRIPTION_PLANS[plan as keyof typeof SUBSCRIPTION_PLANS].visualCredits
  const quota = plan === "studio" && Number.isInteger(managerExtra) && managerExtra > 0 && managerExtra <= 6
    ? base + managerExtra * MANAGER_EXTRA_CREDITS
    : base
  return { plan, quota, start: boundary(i), end: new Date(Math.min(+until, +boundary(i + 1))) }
}
