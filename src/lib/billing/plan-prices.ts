import {SUBSCRIPTION_PLANS, MANAGER_EXTRA_ANNUAL_GEL, MANAGER_EXTRA_MONTHLY_GEL, MANAGER_EXTRA_CREDITS} from "../../application/subscriptions/catalog.mjs"

// Prices throughout the booking and receipt path are integer tetri.
// A divisor is read only from the owner-bound database policy.
export type PriceRule = 1 | 100
type Period = "month" | "year"
type Plan = keyof typeof SUBSCRIPTION_PLANS
export type PaidTerm = {
  id: string; plan: string; period: string; extra: number; start: Date; end: Date
}

export function product(plan: string, period: string, extra: number) {
  if (!Object.hasOwn(SUBSCRIPTION_PLANS,plan) || (period!=="month" && period!=="year") ||
      !Number.isInteger(extra) || extra<0 || extra>6 || (plan!=="studio" && extra!==0)) return null
  const base = SUBSCRIPTION_PLANS[plan as Plan]
  const price = period==="year" ? base.annualPriceGel + extra * MANAGER_EXTRA_ANNUAL_GEL
    : base.monthlyPriceGel + extra * MANAGER_EXTRA_MONTHLY_GEL
  return {plan,period,extra,name:base.name,seats:base.brandLimit+extra,
    credits:base.visualCredits+extra*MANAGER_EXTRA_CREDITS, list:price*100}
}

export function planOptions(divisor: PriceRule, count: number, active: PaidTerm | null, now: number) {
  if (divisor!==1 && divisor!==100) throw Error("Invalid account pricing")
  const earlier = active && product(active.plan,active.period,active.extra)
  const days = active ? Math.ceil((+active.end- +active.start)/86400000) : 1
  const remaining = active ? Math.ceil((+active.end-now)/86400000) : 1
  if (active && (!earlier || +active.start>now || +active.end-now<=35*60000 ||
      days<1 || days>366 || remaining<1 || remaining>days)) return []
  const choices = []
  for (const period of ["month","year"] as Period[]) {
    if (active && period!==active.period) continue
    for (const plan of Object.keys(SUBSCRIPTION_PLANS)) {
      for (let extra=0; extra<=(plan==="studio"?6:0); extra++) {
        const {list,...item}=product(plan,period,extra)!
        if (earlier && (item.seats<=earlier.seats || list<=earlier.list)) continue
        const full=Math.round((list-(earlier?.list??0))*remaining/days)
        const amount=Math.round(full/divisor)
        if (!Number.isSafeInteger(amount) || amount<1) continue
        choices.push({...item,full,amount,current:active?.id??"",disabled:count>item.seats})
      }
    }
  }
  return choices
}

export function bankSelection(data: FormData, owner: string) {
  const fields = ["kind","actor","plan","period","extra","amount","current"]
  if (data.get("kind")!=="bank" || data.get("actor")!==owner ||
      Array.from(data.keys()).length!==fields.length ||
      fields.some(key=>data.getAll(key).length!==1 || typeof data.get(key)!=="string")) return null
  const plan=String(data.get("plan")), period=String(data.get("period")), extra=String(data.get("extra"))
  const current=String(data.get("current")), amount=String(data.get("amount"))
  if (!/^[0-6]$/.test(extra) || !product(plan,period,Number(extra)) || !/^[1-9]\d{0,8}$/.test(amount)) return null
  return {plan,period,extra:Number(extra),current,amount:Number(amount)}
}
