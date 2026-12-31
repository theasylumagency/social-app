import { SUBSCRIPTION_PLANS } from "../subscriptions/policy"
import { cacheEconomics, usageCost, validCacheCounts, type UsageCounts } from "./prices"

export const ADMIN_SECTIONS = ["today", "people", "money", "costs", "log"] as const
export type AdminSection = typeof ADMIN_SECTIONS[number]
export const adminSectionLabels: Record<AdminSection, string> = {
  today: "დღეს", people: "ადამიანები", money: "ფული", costs: "ხარჯი", log: "ჟურნალი",
}

/** The most one client should cost in model calls in a month. */
export const CLIENT_COST_LIMIT_USD = 20

// ---- Path from registration to payment -------------------------------------

export type Segment = "unverified" | "registered" | "studying" | "studyFailed" | "studied" | "paying" | "refund" | "former"
export const segmentLabels: Record<Segment, string> = {
  unverified: "ელფოსტა არ დაადასტურა",
  registered: "კვლევა არ დაუწყია",
  studying: "კვლევა მიდის",
  studyFailed: "კვლევა ჩავარდა",
  studied: "კვლევა აქვს, არ გადაუხდია",
  paying: "გამოწერა აქვს",
  refund: "თანხის დაბრუნებას ელოდება",
  former: "გამოწერა დასრულდა",
}

export type PathFacts = {
  emailVerified: boolean
  study: { status: "running" | "ready" | "failed"; stale: boolean } | null
  paying: boolean
  refundWaiting: boolean
  everPaid: boolean
}
export function segmentOf(p: PathFacts): Segment {
  if (p.refundWaiting) return "refund"
  if (p.paying) return "paying"
  if (p.everPaid) return "former"
  if (p.study) return p.study.status === "ready" ? "studied" : p.study.status === "failed" || p.study.stale ? "studyFailed" : "studying"
  return p.emailVerified ? "registered" : "unverified"
}

export const planName = (plan: string | null) =>
  plan && Object.hasOwn(SUBSCRIPTION_PLANS, plan) ? SUBSCRIPTION_PLANS[plan as keyof typeof SUBSCRIPTION_PLANS].name : plan ?? "—"

/** Monthly value of a plan in lari. An annual plan is spread over twelve months. */
export function monthlyGel(plan: string, period: string): number | null {
  if (!Object.hasOwn(SUBSCRIPTION_PLANS, plan)) return null
  const p = SUBSCRIPTION_PLANS[plan as keyof typeof SUBSCRIPTION_PLANS]
  return period === "year" ? p.annualPriceGel / 12 : p.monthlyPriceGel
}

// ---- What waits for a decision ----------------------------------------------

export const requestLabels: Record<string, string> = {
  site: "საინფორმაციო საიტი", campaign: "კამპანიის გვერდი",
  analytics: "ანალიტიკის გამართვა", estimate: "პროექტის შეფასება",
}
export const requestStatusLabels: Record<string, string> = {
  pending: "ახალი", working: "მიმდინარეობს", completed: "დასრულდა", withdrawn: "კლიენტმა გააუქმა", closed: "დაიხურა",
}

export type TodayItem = {
  key: string
  kind: "request" | "refund" | "payment" | "study" | "work" | "publish" | "cost"
  /** When this problem began, never when the client was last active. */
  since: string
  ownerId: string | null
  person: string
  title: string
  detail: string
  note?: string
  request?: { id: string; status: "pending" | "working"; label: string }
  event?: string
}
const rank: Record<TodayItem["kind"], number> = { payment: 0, refund: 1, publish: 2, study: 3, work: 3, request: 4, cost: 5 }
export function orderToday(items: TodayItem[]): TodayItem[] {
  const started = (i: TodayItem) => i.request?.status === "working" ? 1 : 0
  return [...items].sort((a, b) => started(a) - started(b) || rank[a.kind] - rank[b.kind] || a.since.localeCompare(b.since))
}

// ---- Model costs -------------------------------------------------------------

export const STAGES = ["study", "strategy", "week", "ideas", "posts", "notes", "images", "videos", "voice", "site"] as const
export type Stage = typeof STAGES[number]
export const stageLabels: Record<Stage, string> = {
  study: "ბრენდის კვლევა", strategy: "სტრატეგია", week: "კვირის გეგმა", ideas: "იდეები და რედაქტორი",
  posts: "პოსტები", notes: "შენიშვნები", images: "სურათები", videos: "ვიდეოები", voice: "ხმის ამოცნობა", site: "საიტის წაკითხვა",
}

export type UsageRow = UsageCounts & {
  ownerId: string | null; brandId: string | null; stage: Stage
  outcome: "ok" | "rejected" | "failed"
  freeStudy: boolean; metered: boolean; calls: number
  /** SQL keeps incomplete provider reports out of the cache comparison. */
  cacheReported?: boolean
  mediaReview?: boolean
}

function cacheTotals() {
  return { calls: 0, measuredCalls: 0, pricedCalls: 0, input: 0, cached: 0, written: 0,
    baselineUsd: 0, inputUsd: 0, readDiscountUsd: 0, writePremiumUsd: 0, netUsd: 0 }
}

type CacheTotals = ReturnType<typeof cacheTotals>

/** Compare token charges for text calls only. Local reuse is not a provider
 * cache hit. Neither skipped calls nor an assumed number of avoided tokens
 * enter the comparison. Unpriced counts can establish a hit, but no USD. */
export function summarizePromptCache(rows: readonly UsageRow[]) {
  const total = cacheTotals(), groups = new Map<string, CacheTotals & { model: string; stage: Stage }>()
  for (const row of rows) {
    if (row.mediaReview || row.stage === "images" || row.stage === "voice" || row.stage === "videos") continue
    const key = row.stage + "/" + row.model
    const group = groups.get(key) ?? { model: row.model, stage: row.stage, ...cacheTotals() }
    groups.set(key, group)
    const measured = row.metered && row.cacheReported !== false && validCacheCounts(row)
    const charges = measured ? cacheEconomics(row) : null
    for (const target of [group, total]) {
      target.calls += row.calls
      if (!measured) continue
      target.measuredCalls += row.calls
      target.input += row.input
      target.cached += row.cached
      target.written += row.cacheWrite
      if (!charges) continue
      target.pricedCalls += row.calls
      target.baselineUsd += charges.baselineUsd
      target.inputUsd += charges.inputUsd
      target.readDiscountUsd += charges.readDiscountUsd
      target.writePremiumUsd += charges.writePremiumUsd
      target.netUsd += charges.netUsd
    }
  }
  return { ...total, byStageModel: [...groups.values()].sort((a,b) => b.input-a.input || a.stage.localeCompare(b.stage) || a.model.localeCompare(b.model)) }
}

export type PromptCacheSummary = ReturnType<typeof summarizePromptCache>

type Slice = { key: string; usd: number; calls: number; missingCalls: number }
export type CostSummary = {
  usd: number; calls: number
  /** Answers that our own checks refused. They were paid for. */
  rejectedUsd: number; rejectedCalls: number
  freeStudyUsd: number
  /** Calls with no counts from the provider, so the real bill can be higher. */
  unmeteredCalls: number
  /** Models with usage and no price. Their cost is missing from the total. */
  unpriced: { model: string; calls: number }[]
  byDay: Slice[]; byStage: Slice[]; byModel: Slice[]; byOwner: Slice[]; byBrand: Slice[]
}

export const NO_OWNER = ""

export function summarizeCosts(rows: readonly UsageRow[]): CostSummary {
  const day = new Map<string, Slice>(), stage = new Map<string, Slice>(), model = new Map<string, Slice>()
  const owner = new Map<string, Slice>(), brand = new Map<string, Slice>(), unpriced = new Map<string, number>()
  const add = (map: Map<string, Slice>, key: string, cost: number | null, calls: number) => {
    const slice = map.get(key) ?? { key, usd: 0, calls: 0, missingCalls: 0 }
    if (cost === null) slice.missingCalls += calls
    else slice.usd += cost
    slice.calls += calls; map.set(key, slice)
  }
  const total: CostSummary = { usd: 0, calls: 0, rejectedUsd: 0, rejectedCalls: 0, freeStudyUsd: 0, unmeteredCalls: 0,
    unpriced: [], byDay: [], byStage: [], byModel: [], byOwner: [], byBrand: [] }
  for (const row of rows) {
    // A known web search charge may survive a missing token report.
    const cost = row.metered || row.searches || row.seconds ? usageCost(row) : null
    if (cost === null && row.metered) unpriced.set(row.model, (unpriced.get(row.model) ?? 0) + row.calls)
    const usd = cost ?? 0
    total.usd += usd; total.calls += row.calls
    if (!row.metered) total.unmeteredCalls += row.calls
    if (row.outcome === "rejected") { total.rejectedUsd += usd; total.rejectedCalls += row.calls }
    if (row.freeStudy) total.freeStudyUsd += usd
    add(day, row.day, cost, row.calls); add(stage, row.stage, cost, row.calls); add(model, row.model, cost, row.calls)
    add(owner, row.ownerId ?? NO_OWNER, cost, row.calls)
    if (row.brandId) add(brand, row.brandId, cost, row.calls)
  }
  const largest = (map: Map<string, Slice>) => [...map.values()].sort((a, b) => b.usd - a.usd || a.key.localeCompare(b.key))
  return { ...total, unpriced: [...unpriced].map(([name, calls]) => ({ model: name, calls })),
    byDay: [...day.values()].sort((a, b) => a.key.localeCompare(b.key)),
    byStage: largest(stage), byModel: largest(model), byOwner: largest(owner), byBrand: largest(brand) }
}

// ---- Tbilisi months ----------------------------------------------------------

export type Month = { key: string; from: string; to: string; days: number; previous: string; next: string }
/** Accepts YYYY-MM, else the current month. Tbilisi has had UTC+4 all year since 2005. */
export function monthRange(value: unknown, now = new Date()): Month {
  const current = tbilisiDay(now).slice(0, 7)
  const key = typeof value === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(value) && value <= current ? value : current
  const [y, m] = key.split("-").map(Number) as [number, number]
  const start = (year: number, month: number) => new Date(Date.UTC(year, month - 1, 1, -4)).toISOString()
  const name = (year: number, month: number) => new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 7)
  return { key, from: start(y, m), to: start(y, m + 1), days: new Date(Date.UTC(y, m, 0)).getUTCDate(), previous: name(y, m - 1), next: name(y, m + 1) }
}
export const tbilisiDay = (date: Date) => new Date(date.getTime() + 4 * 3_600_000).toISOString().slice(0, 10)
