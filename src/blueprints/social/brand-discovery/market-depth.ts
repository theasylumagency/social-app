import { marketObject, nullableText } from "./market-position"
import { publicSourceUrl } from "./public-source-url"

const levels = ["overview", "comparison", "deep"] as const
type Depth = typeof levels[number]
export const depthNames: Record<Depth, string> = {
  overview: "მიმოხილვა", comparison: "შედარებითი კვლევა", deep: "სიღრმისეული კვლევა",
}
export const coverageNames = {
  unverified: "ადგილობრივი ალტერნატივა ვერ გადამოწმდა",
  partial: "საჭირო წყაროების მხოლოდ ნაწილი მოიძებნა",
  supported: "შედარებისთვის წყაროები მოიძებნა",
}
export const factorNames = {
  commercial: "კომერციული მნიშვნელობა", strategic: "სტრატეგიული მნიშვნელობა",
  potential: "ზრდის შესაძლებლობა", timing: "აქტუალურობა", errorRisk: "შეცდომის ფასი",
}
type MarketPlan = {
  key: string; name: string; need: string; offers: string[]; supports: string[]
  plannedDepth: Depth; factors: Record<keyof typeof factorNames, string | null>
  why: string; nextCheck: string; affects: string[]; evidence: string[]
}
type Investigation = {
  marketKey: string; trendUrl: string; trend: string; unmetNeed: string
  hypothesis: string; counterEvidence: string
}
export type ResearchMarket = MarketPlan & {
  depth: Depth; coverage: keyof typeof coverageNames; investigation?: Investigation
}
export type ResearchDraft = { markets: MarketPlan[]; investigations: Investigation[] }

const text = (maxLength: number) => ({ type:"string", minLength:1, maxLength })
const ids = (minItems = 0) => ({ type:"array", minItems, items:text(16) })
const plan = marketObject({
  key:text(16), name:text(100), need:text(210), offers:ids(1), supports:ids(),
  plannedDepth:{ type:"string", enum:levels },
  factors:marketObject(Object.fromEntries(Object.keys(factorNames).map(key => [key, nullableText(140)]))),
  why:text(240), nextCheck:text(200), affects:ids(), evidence:ids(),
})
const investigation = marketObject({
  marketKey:text(16), trendUrl:text(600), trend:text(250), unmetNeed:text(200),
  hypothesis:text(210), counterEvidence:text(210),
})
export const researchProperties = {
  markets:{ type:"array", minItems:1, items:plan },
  investigations:{ type:"array", minItems:0, items:investigation },
}

export const DEPTH_RULES = `Your job is to allocate research effort. The director makes the business choice separately.
Map BEFORE searching. Group by real buyer task and plausible substitutes, never simply one row per product or one generic sector. Use keys m1,m2,... Use o1,o2,... for the supplied offers in order. Cover EVERY offer at least once. Put independently chosen offers in offers, bundled conditions and enabling services in supports for the needs they serve. If an item has both roles, explain it. Each market needs a core offer. Affects lists OTHER market keys where this market changes purchase or trust, even if its own turnover may be small.
Use one shared limit of ten web calls. Start wide: check each distinct need for a relevant local alternative or hiring, using combined searches where economical. Do this before tracing a second channel of a seller. Then spend remaining effort only where an answer could change a specific decision. Stop if another search adds nothing actionable. No per-market quota. Missing evidence stays visible.
For each row give the buyer, job and alternative in need. Set five factors independently: commercial importance (actual economics, null if unknown), strategic value including dependencies, growth opportunity, timing/seasonality as of the study date, and cost of being wrong. Use null for missing information, label hypotheses explicitly. Never score from catalog prominence, number of pages, price or listings. In why name the decision at stake and why the chosen depth is worth it. In nextCheck give the smallest decision-changing check or a stopping condition. Exhaust public evidence before asking for qualitative owner priorities, capacity or constraints. Never require financial figures.
plannedDepth: overview for every identified need by default; comparison when a meaningful risk or opportunity merits testing a local offer against this business (scope, positioning, access, service and price); deep only for a consequential hypothesis requiring trend evidence, international practice, unmet need, buyer logic and a potential disproof. Use evidence to list only relevant local1, international1 etc. Missing alternatives are [], not proof of no competition. Record investigations only for deep rows with a directly inspected trendUrl, dated trend with geography and limits, unmetNeed, hypothesis and counterEvidence that would reverse it. Otherwise use []. Avoid spending extra calls on a single SKU while other needs remain unchecked. Keep each field brief.`

// Only the model groups offers. A dropped listing must never leave an assessment
// referring to a different row, or turn an intended investigation into a finding.
export function groundResearch(input: ResearchDraft, refs: ReadonlyMap<string,string>, visited: readonly string[]): ResearchMarket[] {
  const urls = new Set(visited.map(publicSourceUrl).filter(Boolean))
  return input.markets.map(row => {
    const evidence = [...new Set(row.evidence.flatMap(ref => refs.get(ref) ?? []))]
    const local = evidence.some(ref => ref.startsWith("local"))
    const foreign = evidence.some(ref => ref.startsWith("international"))
    const detail = input.investigations.find(item => item.marketKey === row.key)
    const source = detail && publicSourceUrl(detail.trendUrl)
    const investigation = row.plannedDepth === "deep" && local && foreign && detail && source && urls.has(source)
      ? { ...detail, trendUrl:source } : undefined
    const depth = investigation ? "deep" : local && row.plannedDepth !== "overview" ? "comparison" : "overview"
    const coverage = !local ? "unverified"
      : depth !== row.plannedDepth || row.evidence.some(key => !refs.has(key)) ? "partial" : "supported"
    return { ...row, evidence, depth, coverage, ...(investigation ? {investigation} : {}) }
  })
}

// A revision uses the recorded search trace. It cannot buy a second web search.
export function researchIssues(rows: ResearchMarket[] | undefined, offerCount: number) {
  if (!rows?.length) return ["Provide the buyer markets for all supplied offers."]
  const valid = new Set(Array.from({length:offerCount}, (_,i) => "o" + (i+1)))
  const seen = new Set<string>(), ids = new Set(rows.map(r => r.key))
  const problems = new Set<string>()
  if (ids.size !== rows.length) problems.add("Use unique market keys.")
  for (const row of rows) {
    if (!/^m[1-9]\d*$/.test(row.key)) problems.add("Use market keys m1, m2, ...")
    if (!row.offers.length) problems.add("Each market needs an independently chosen offer.")
    for (const id of [...row.offers,...row.supports]) {
      if (!valid.has(id)) problems.add("Unknown offer: "+id)
      else seen.add(id)
    }
    if (row.supports.some(id => row.offers.includes(id))) problems.add("Choose one role per offer within the same market.")
    if (row.affects.some(id => id === row.key || !ids.has(id))) problems.add("Link only other listed markets.")
  }
  const missing = [...valid].filter(id => !seen.has(id))
  if (missing.length) problems.add("Assign missing offers to their markets: "+missing.join(", "))
  return [...problems]
}
